#!/usr/bin/env python3
"""Repair the Village Post Ural and write a standalone, Y-up/+Z-forward GLB.

Run from any directory with a Python that has NumPy and Pillow:
    python3 prepare-sidecar.py [--blender /path/to/Blender] [--review]
Blender simplifies the motorcycle body and optionally renders a CPU review sheet.
"""

import argparse
from collections import defaultdict
from copy import deepcopy
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

import numpy as np


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCE = ROOT / "asset-library/urmanly/ural-bike.glb"
DEFAULT_BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender"
LENGTH = 2.45
MAX_TRIANGLES = 19_500
DONOR_CENTER = np.array([.216, .154, .432])
SIDECAR_CENTER = np.array([-.393, .154, -.008])


def load_glb(path):
    data = path.read_bytes()
    magic, version, total, json_length = struct.unpack_from("<4sIII", data)
    if (magic, version, total) != (b"glTF", 2, len(data)):
        raise ValueError(f"Unsupported GLB: {path}")
    return json.loads(data[20:20 + json_length]), data[28 + json_length:]


def read_source():
    doc, binary = load_glb(SOURCE)

    def view(index):
        entry = doc["bufferViews"][index]
        offset = entry.get("byteOffset", 0)
        return binary[offset:offset + entry["byteLength"]]

    def accessor(index):
        entry = doc["accessors"][index]
        dtype = {5123: "<u2", 5125: "<u4", 5126: "<f4"}[entry["componentType"]]
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[entry["type"]]
        return np.frombuffer(view(entry["bufferView"]), dtype, width * entry["count"],
                             offset=entry.get("byteOffset", 0)).reshape(-1, width)

    primitive, = doc["meshes"][0]["primitives"]
    attributes = primitive["attributes"]
    vertices = np.column_stack([accessor(attributes[key]) for key in
                                ("POSITION", "NORMAL", "TEXCOORD_0")])
    faces = accessor(primitive["indices"]).reshape(-1, 3)
    images = [view(image["bufferView"]) for image in doc["images"]]
    return vertices.astype(float), faces, doc, images


def compact(vertices, faces):
    used, remap = np.unique(faces, return_inverse=True)
    return vertices[used], remap.reshape(faces.shape)


def merge(*meshes):
    vertices, faces = [], []
    offset = 0
    for part_vertices, part_faces in meshes:
        vertices.append(part_vertices)
        faces.append(part_faces + offset)
        offset += len(part_vertices)
    return np.concatenate(vertices), np.concatenate(faces)


def weld_positions(vertices):
    # The input repeats positions at UV and normal seams.
    _, indices = np.unique(np.round(vertices[:, :3], 5), axis=0, return_inverse=True)
    return indices


def shell_ids(welded, faces):
    parent = np.arange(welded.max() + 1)

    def root(index):
        while index != parent[index]:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    corners = welded[faces]
    for a, b, c in corners:
        leader = root(a)
        parent[root(b)] = leader
        parent[root(c)] = leader
    return np.array([root(a) for a in corners[:, 0]])


def directed_edges(faces):
    return faces[:, ((0, 1), (1, 2), (2, 0))].reshape(-1, 2)


def boundary_edges(vertices, faces, removed=None):
    edges = directed_edges(faces)
    keys = np.sort(weld_positions(vertices)[edges], axis=1)
    if removed is None:
        _, inverse, counts = np.unique(keys, axis=0, return_inverse=True, return_counts=True)
        return edges[counts[inverse] == 1]

    keep = np.repeat(~removed, 3)
    removed_edges = {tuple(edge) for edge in keys[~keep]}
    common = [keep[index] and tuple(edge) in removed_edges
              for index, edge in enumerate(keys)]
    return edges[common]


def edge_loops(vertices, edges):
    welded = weld_positions(vertices)
    points = {welded[a]: (a, b) for a, b in edges}
    if len(points) != len(edges) or set(points) != set(welded[edges[:, 1]]):
        raise ValueError("Expected simple, oriented boundary loops")
    while points:
        start = next(iter(points))
        index = start
        loop = []
        while index in points:
            edge = points.pop(index)
            loop.append(edge)
            index = welded[edge[1]]
        if index != start:
            raise ValueError("Open path in cut boundary")
        yield np.array(loop)


def clipped(vertices, faces, axis, cutoff):
    """Clip triangles at a plane and interpolate both UVs and normals."""
    out_vertices, out_faces = [], []
    for corners in vertices[faces]:
        polygon = []
        for index, end in enumerate(corners):
            start = corners[index - 1]
            start_inside = start[axis] <= cutoff
            end_inside = end[axis] <= cutoff
            if start_inside != end_inside:
                weight = (cutoff - start[axis]) / (end[axis] - start[axis])
                crossing = start + weight * (end - start)
                crossing[axis] = cutoff
                polygon.append(crossing)
            if end_inside:
                polygon.append(end)
        first = len(out_vertices)
        out_faces.extend((first, first + i, first + i + 1)
                         for i in range(1, len(polygon) - 1))
        out_vertices.extend(polygon)
    return np.asarray(out_vertices), np.asarray(out_faces)


def reflected(vertices, faces, axis, center):
    mirrored = vertices.copy()
    mirrored[:, axis] = 2 * center - vertices[:, axis]
    mirrored[:, axis + 3] *= -1
    return mirrored, faces[:, ::-1]


def flat_faces(positions, uv):
    positions = np.asarray(positions)
    normals = np.cross(positions[:, 1] - positions[:, 0], positions[:, 2] - positions[:, 0])
    vertices = np.concatenate((positions, np.repeat(normals[:, None], 3, axis=1), uv), axis=2)
    return vertices.reshape(-1, 8), np.arange(positions.shape[0] * 3).reshape(-1, 3)


def close_link_end(vertices, edges, steel_uv):
    outside = vertices[edges[:, ::-1], :3]
    center = outside.mean(axis=(0, 1))
    positions = np.concatenate((outside, np.broadcast_to(center, (len(edges), 1, 3))), axis=1)
    offsets = np.array([[0, 0], [.001, 0], [0, .001]])
    return flat_faces(positions, np.broadcast_to(steel_uv + offsets, (len(edges), 3, 2)))


def remove_defect(vertices, faces):
    corners = vertices[faces, :3]
    x, y, z = corners.mean(1).T
    shells = shell_ids(weld_positions(vertices), faces)
    # The independent fender shell includes both lamps and the rear mud flap.
    fender = shells == shells[np.argmin(corners[:, :, 0].min(1))]
    if fender.sum() != 3_106:
        raise ValueError("Source fender shell differs from the inspected Ural")
    defect = ~fender & (x < -.352) & (z > -.265) & (z < .22) & (y < .33)
    defect &= ~((z > .195) & (y > .122) & (y < .161) & (x > -.390))

    # The wheel is fused to the suspension link at the ends of the source mesh.
    # The cut leaves two small loops on the link and no cuts around the fender.
    loops = list(edge_loops(vertices, boundary_edges(vertices, faces, defect)))
    if sorted(map(len, loops)) != [15, 25]:
        raise ValueError("Unexpected cut boundaries around the sidecar suspension")
    link = (x > -.348) & (x < -.328) & (y > .138) & (y < .156) & (abs(z) < .03)
    link_triangles = np.flatnonzero(link)
    steel_uv = vertices[faces[link_triangles[len(link_triangles) // 2]], 6:].mean(0)
    caps = [close_link_end(vertices, loop, steel_uv) for loop in loops]
    body = merge(compact(vertices, faces[~defect & ~fender]), *caps)
    return trim_link_ends(body, steel_uv), compact(vertices, faces[fender]), steel_uv, int(defect.sum())


def trim_link_ends(body, steel_uv):
    """Square off the two ends where tread and spokes merged into the link."""
    vertices, faces = body
    corners = vertices[faces, :3]
    _, y, z = corners.mean(1).T
    cuts = [
        (-.368, (z > .180) & (z < .260) & (y < .181), 24),  # Front frame tube
        (-.345, (z > -.135) & (z < -.064) & (y < .181), 28),  # Former rear axle
    ]
    removed = np.zeros(len(faces), dtype=bool)
    sections = []
    for plane, region, edge_count in cuts:
        cut = region & (corners[:, :, 0].min(1) < plane)
        removed |= cut
        crossing = faces[cut & (corners[:, :, 0].max(1) > plane)]
        reversed_x = vertices.copy()
        reversed_x[:, 0] *= -1
        section, cut_faces = clipped(reversed_x, crossing, 0, -plane)
        section[:, 0] *= -1
        edges = boundary_edges(section, cut_faces)
        plane_edges = edges[np.isclose(section[edges, 0], plane).all(1)]
        loop, = edge_loops(section, plane_edges)
        if len(loop) != edge_count:
            raise ValueError("Unexpected cross-section on the original suspension link")
        sections.extend(((section, cut_faces), close_link_end(section, loop, steel_uv)))
    return merge(compact(vertices, faces[~removed]), *sections)


def hub_caps(vertices, faces, corners):
    # The donor's brake drum is fused to both fork legs. The round, undamaged
    # outer plate of the original sidecar's rear hub is a better cap for this drum.
    cap_center = np.array([.1494, -.0968])
    radius = np.linalg.norm(corners[:, :, 1:3] - cap_center, axis=2)
    cutoff = -.406
    selected = (radius.max(1) < .055) & (corners[:, :, 0].min(1) < cutoff)
    cap, cap_faces = clipped(vertices, faces[selected], 0, cutoff)
    loop, = edge_loops(cap, boundary_edges(cap, cap_faces))
    if len(loop) != 86 or not np.allclose(cap[loop.ravel(), 0], cutoff):
        raise ValueError("Expected one planar cut under the sidecar hub flange")

    # Resize the flange to the front donor's spoke roots, then close the hub
    # with a sleeve joining both matching flange boundaries.
    cap[:, 0] += DONOR_CENTER[0] - .021 - cutoff
    cap[:, 1:3] = DONOR_CENTER[1:3] + (cap[:, 1:3] - cap_center) * 1.27
    cap[:, 4:6] /= 1.27
    inner, inner_faces = reflected(cap, cap_faces, 0, DONOR_CENTER[0])
    span = np.linalg.norm(cap[loop[:, 0], 1:3] - cap[loop[:, 1], 1:3], axis=1)
    # This rectangle lies in the bare metal of the original round hub plate.
    u = .2115 + .004 * np.r_[0, np.cumsum(span)] / span.sum()
    sleeve = []
    for index, (a, b) in enumerate(loop):
        quad = np.array([cap[b], cap[a], inner[a], inner[b]])
        quad[:, 3] = 0
        quad[:, 4:6] = quad[:, 1:3] - DONOR_CENTER[1:3]
        quad[:, 6:] = [[u[index + 1], .132], [u[index], .132],
                       [u[index], .135], [u[index + 1], .135]]
        sleeve.append(quad)
    quads = np.arange(len(loop) * 4).reshape(-1, 4)
    sleeve_faces = quads[:, ((0, 1, 2), (0, 2, 3))].reshape(-1, 3)
    return merge((cap, cap_faces), (inner, inner_faces),
                 (np.concatenate(sleeve), sleeve_faces))


def copy_front_wheel(vertices, faces):
    corners = vertices[faces, :3]
    x = corners[:, :, 0].mean(1)
    r = np.linalg.norm(corners[:, :, 1:3] - DONOR_CENTER[1:3], axis=2)
    wheel = (x > .174) & (x < .261) & (r.max(1) < .179)
    # Keep the original crossed lacing through the whole wheel. Its triangles
    # run between the rim and hub near the middle plane, inside the fork legs.
    spokes = (r.min(1) < .115) & (r.max(1) > .051) & (x > .199) & (x < .233)
    # The lower tire/rim is clean. Clip it at axle height and mirror it to
    # replace the upper arc, where the donor touches the fork and fender.
    tire = wheel & ~spokes & (r.min(1) > .100) & (corners[:, :, 1].min(1) < DONOR_CENTER[1])
    lower, lower_faces = clipped(vertices, faces[tire], 1, DONOR_CENTER[1])
    lower[np.isclose(lower[:, 1], DONOR_CENTER[1], atol=1e-8, rtol=0), 4] = 0
    upper = reflected(lower, lower_faces, 1, DONOR_CENTER[1])
    donor, donor_faces = merge((lower, lower_faces), upper, compact(vertices, faces[wheel & spokes]),
                               hub_caps(vertices, faces, corners))
    # Compensate for the slight longitudinal oval in the scanned front wheel.
    donor[:, 2] = DONOR_CENTER[2] + (donor[:, 2] - DONOR_CENTER[2]) * .96
    donor[:, 5] /= .96
    donor[:, :3] += SIDECAR_CENTER - DONOR_CENTER
    return donor, donor_faces


def axle_stub(steel_uv):
    # Span the gap between the inboard hub and the original suspension link.
    angles = np.arange(16) * (2 * np.pi / 16)
    yz = np.column_stack((np.cos(angles), np.sin(angles))) * .012
    yz += SIDECAR_CENTER[1:3]
    start, end = -.374, -.326
    outer = np.column_stack((np.full(len(yz), start), yz))
    inner = np.column_stack((np.full(len(yz), end), yz))
    points = []
    for index in range(len(yz)):
        next_index = (index + 1) % len(yz)
        a, b, c, d = outer[index], outer[next_index], inner[next_index], inner[index]
        points.extend(([a, b, c], [a, c, d], [[start, *SIDECAR_CENTER[1:3]], b, a],
                       [[end, *SIDECAR_CENTER[1:3]], d, c]))
    # Keep the ends inside each adjoining shell.
    points = np.array(points)
    uv = steel_uv + np.array([[0, 0], [.001, 0], [0, .001]])
    return flat_faces(points, np.broadcast_to(uv, (len(points), 3, 2)))


def blender_command(blender, action, *args):
    subprocess.run([blender, "--background", "--factory-startup", "--threads", "6",
                    "--python-exit-code", "1", "--python", str(Path(__file__).resolve()),
                    "--", action, *map(str, args)], check=True)


def simplify_in_blender(source, result, target):
    import bpy

    data = np.load(source)
    vertices, faces = data["vertices"], data["faces"]
    # Weld only the positions. UVs and source normals remain per corner.
    _, unique, remap = np.unique(np.round(vertices[:, :3], 6), axis=0,
                                  return_index=True, return_inverse=True)
    geometry = vertices[unique, :3]
    mapped = remap[faces]
    good = ((mapped[:, 0] != mapped[:, 1]) & (mapped[:, 1] != mapped[:, 2]) &
            (mapped[:, 2] != mapped[:, 0]))
    faces, mapped = faces[good], mapped[good]
    mesh = bpy.data.meshes.new("Source motorcycle")
    mesh.from_pydata(geometry, [], mapped)
    mesh.update()
    bpy.data.objects.new("Motorcycle", mesh)
    obj = bpy.data.objects["Motorcycle"]
    bpy.context.collection.objects.link(obj)
    for poly in mesh.polygons:
        poly.use_smooth = True
    uv_layer = mesh.uv_layers.new(name="Source atlas")
    uv_layer.data.foreach_set("uv", vertices[faces.ravel(), 6:].astype(np.float32).ravel())
    mesh.normals_split_custom_set(vertices[faces.ravel(), 3:6])

    x, y, z = geometry.T
    front = (abs(x - .216) < .015) & (z > .316) & (z < .556) & (y < .270)
    rear = (abs(x - .216) < .015) & (z > -.373) & (z < -.113) & (y < .270)
    spare = (x < -.03) & (z < -.281) & (y > .360)
    link = (x < -.310) & (y > .110) & (y < .181) & (z > -.117) & (z < .230)
    detail = front | rear | spare | link | (y < .004)
    group = obj.vertex_groups.new(name="Simplify outer surfaces")
    group.add(np.flatnonzero(~detail).tolist(), 1.0, "REPLACE")
    decimate = obj.modifiers.new("Body triangle budget", "DECIMATE")
    decimate.ratio = min(int(target) / len(faces), 1)
    decimate.use_collapse_triangulate = True
    decimate.vertex_group = group.name
    decimate.vertex_group_factor = 10
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    reduced = evaluated.to_mesh()
    reduced.calc_loop_triangles()
    positions = np.empty((len(reduced.vertices), 3), np.float32)
    reduced.vertices.foreach_get("co", positions.ravel())
    normals = np.empty((len(reduced.loops), 3), np.float32)
    reduced.corner_normals.foreach_get("vector", normals.ravel())
    uvs = np.empty((len(reduced.loops), 2), np.float32)
    reduced.uv_layers["Source atlas"].data.foreach_get("uv", uvs.ravel())
    loop_indices = np.empty(len(reduced.loops), np.int32)
    reduced.loops.foreach_get("vertex_index", loop_indices)
    triangles = np.array([tri.loops[:] for tri in reduced.loop_triangles])
    np.savez(result, vertices=np.column_stack((positions[loop_indices], normals, uvs)), faces=triangles)
    evaluated.to_mesh_clear()


def clean(vertices, faces):
    corners = vertices[faces, :3]
    area = np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0],
                                   corners[:, 2] - corners[:, 0]), axis=1)
    faces = faces[area > 1e-12]
    vertices, faces = compact(vertices, faces)
    length = np.linalg.norm(vertices[:, 3:6], axis=1)
    vertices[length < 1e-9, 4] = 1
    vertices[:, 3:6] /= np.linalg.norm(vertices[:, 3:6], axis=1)[:, None]
    # Merge repeated clip vertices while maintaining distinct UVs and normals.
    _, unique, remap = np.unique(np.round(vertices, 7), axis=0, return_index=True,
                                  return_inverse=True)
    return vertices[unique], remap[faces]


def compress_images(images):
    from PIL import Image

    result = []
    for data, size, quality in zip(images, (1152, 512, 768), (84, 78, 82)):
        image = Image.open(io.BytesIO(data)).convert("RGB")
        image.thumbnail((size, size), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=quality, optimize=True, subsampling=0)
        result.append(buffer.getvalue())
    return result


def write_glb(path, meshes, doc_source, images):
    doc = {
        "asset": {"version": "2.0", "generator": "Village Post Ural repair"},
        "bufferViews": [], "accessors": [], "images": [], "meshes": [], "nodes": [],
        "materials": deepcopy(doc_source["materials"]), "samplers": doc_source["samplers"],
        "textures": doc_source["textures"], "scene": 0, "scenes": [{"nodes": list(range(len(meshes)))}],
        "extensionsUsed": ["KHR_mesh_quantization"],
        "extensionsRequired": ["KHR_mesh_quantization"],
    }
    binary = bytearray()

    def put(data, target=None):
        index = len(doc["bufferViews"])
        view = {"buffer": 0, "byteOffset": len(binary), "byteLength": len(data)}
        if target:
            view["target"] = target
        doc["bufferViews"].append(view)
        binary.extend(data)
        binary.extend(b"\0" * (-len(binary) % 4))
        return index

    def accessor(array, component, kind, target, bounds=False, normalized=False, stride=None):
        index = len(doc["accessors"])
        size = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[kind]
        entry = {"bufferView": put(array.tobytes(), target), "componentType": component,
                 "count": array.size // size, "type": kind}
        if stride:
            doc["bufferViews"][entry["bufferView"]]["byteStride"] = stride
            entry["count"] = len(array)
        if normalized:
            entry["normalized"] = True
        if bounds:
            entry.update(min=array.min(0).tolist(), max=array.max(0).tolist())
        doc["accessors"].append(entry)
        return index

    for index, (name, (vertices, faces)) in enumerate(meshes):
        if len(vertices) >= 65536:
            raise ValueError(f"Too many vertices for uint16 indices in {name}")
        # A padded byte normal and normalized short UV save space while
        # retaining float positions, including the exact plane of contact.
        normals = np.zeros((len(vertices), 4), dtype=np.int8)
        normals[:, :3] = np.rint(vertices[:, 3:6] * 127).astype(np.int8)
        uvs = np.rint(np.clip(vertices[:, 6:], 0, 1) * 65535).astype("<u2")
        attributes = {
            "POSITION": accessor(vertices[:, :3].astype("<f4"), 5126, "VEC3", 34962, True),
            "NORMAL": accessor(normals, 5120, "VEC3", 34962, normalized=True, stride=4),
            "TEXCOORD_0": accessor(uvs, 5123, "VEC2", 34962, normalized=True),
        }
        indices = accessor(faces.astype("<u2"), 5123, "SCALAR", 34963)
        primitive = {"attributes": attributes, "indices": indices, "material": 0, "mode": 4}
        doc["meshes"].append({"name": name, "primitives": [primitive]})
        doc["nodes"].append({"name": name, "mesh": index})

    for data in images:
        doc["images"].append({"mimeType": "image/jpeg", "bufferView": put(data)})
    doc["buffers"] = [{"byteLength": len(binary)}]
    encoded = json.dumps(doc, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(encoded) + len(binary)) +
                     struct.pack("<I4s", len(encoded), b"JSON") + encoded +
                     struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def cpu_render(model, directory):
    import bpy
    from mathutils import Vector

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=model)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 36
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "AgX"
    world = bpy.data.worlds.new("Studio world")
    scene.world = world
    if not world.node_tree:
        world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (.57, .62, .64, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = .50

    def orient(obj, center):
        obj.rotation_euler = (Vector(center) - obj.location).to_track_quat("-Z", "Y").to_euler()

    def light(name, position, energy, size):
        lamp = bpy.data.lights.new(name, "AREA")
        lamp.energy, lamp.shape, lamp.size = energy, "DISK", size
        obj = bpy.data.objects.new(name, lamp)
        scene.collection.objects.link(obj)
        obj.location = position
        orient(obj, (0, 0, .35))

    light("Key", (-3, -3, 5), 450, 4.0)
    light("Fill", (3, 2, 3), 250, 3.0)
    light("Rim", (-1, 3, 4), 250, 2.7)
    cam = bpy.data.cameras.new("Review camera")
    cam.type = "ORTHO"
    camera = bpy.data.objects.new("Review camera", cam)
    scene.collection.objects.link(camera)
    scene.camera = camera
    scene.render.image_settings.file_format = "PNG"
    scene.render.resolution_percentage = 100
    views = [
        ("outside", (-.05, .58, .275), (-1, .38, .35), 2.96),
        ("motorcycle", (-.05, .58, .275), (1, .38, .34), 2.96),
        ("hub", (-.85, .38, .025), (-1, .08, .13), 1.32),
        ("under", (-.85, .36, .025), (.62, -1, -.25), 1.33),
    ]
    for filename, gltf_center, direction, ortho in views:
        x, y, z = gltf_center
        center = Vector((x, -z, y))
        dx, dy, dz = direction
        camera.location = center + Vector((dx, -dz, dy)).normalized() * 4
        orient(camera, center)
        cam.ortho_scale = ortho
        scene.render.resolution_x = 1000
        scene.render.resolution_y = 680
        scene.render.filepath = str(Path(directory) / f"{filename}.png")
        bpy.ops.render.render(write_still=True)


def review_sheet(directory):
    from PIL import Image, ImageDraw, ImageFont

    sheet = Image.new("RGB", (1524, 1098), "#f4f4f1")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=18)
    panels = [("outside", "Sidecar side"), ("motorcycle", "Motorcycle side"),
              ("hub", "Wheel and fender detail"), ("under", "Inboard axle and fender")]
    for index, (filename, label) in enumerate(panels):
        x, y = 12 + index % 2 * 756, 12 + index // 2 * 546
        frame = Image.open(directory / f"{filename}.png").convert("RGB")
        frame = frame.resize((744, 506), Image.Resampling.LANCZOS)
        sheet.paste(frame, (x, y))
        draw.text((x, y + 512), label, font=font, fill="#25302c")
    review = ROOT / ".ai-work/sidecar-review.jpg"
    review.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(review, quality=92, optimize=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--blender", default=DEFAULT_BLENDER)
    cli.add_argument("--review", action="store_true", help="render PNG views on CPU and create review.jpg")
    args = cli.parse_args()
    vertices, faces, source, images = read_source()
    body, fender, steel_uv, removed = remove_defect(vertices, faces)
    wheel = merge(copy_front_wheel(vertices, faces), axle_stub(steel_uv))
    total_other = len(fender[1]) + len(wheel[1])
    output = ROOT / "public/models/residents/sidecar.glb"
    output.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="build-") as scratch:
        scratch = Path(scratch)
        raw_body, reduced = scratch / "body.npz", scratch / "reduced.npz"
        np.savez(raw_body, vertices=body[0], faces=body[1])
        blender_command(args.blender, "simplify", raw_body, reduced, MAX_TRIANGLES - total_other)
        with np.load(reduced) as data:
            body = clean(data["vertices"], data["faces"])

        fender, wheel = clean(*fender), clean(*wheel)
        parts = [("Motorcycle and sidecar body", body), ("Original sidecar fender", fender),
                 ("Repaired sidecar wheel and axle", wheel)]
        low = np.min([part[1][0][:, :3].min(0) for part in parts], axis=0)
        high = np.max([part[1][0][:, :3].max(0) for part in parts], axis=0)
        scale = LENGTH / (high[2] - low[2])
        for _, (points, _) in parts:
            points[:, 1] -= low[1]
            points[:, :3] *= scale
        counts = [len(part[1][1]) for part in parts]
        final_min = np.min([part[1][0][:, :3].min(0) for part in parts], axis=0)
        final_max = np.max([part[1][0][:, :3].max(0) for part in parts], axis=0)
        if sum(counts) >= 20_000 or abs(final_min[1]) > 1e-6 or not np.isclose(final_max[2] - final_min[2], LENGTH):
            raise ValueError(f"Unexpected mesh limits: {counts}, bounds {final_min}, {final_max}")
        write_glb(output, parts, source, compress_images(images))
        print(f"Removed {removed} fused-wheel triangles. Exported {sum(counts)} triangles "
              f"{counts} and {output.stat().st_size:,} bytes. Bounds {final_min} to {final_max}.")
        if args.review:
            blender_command(args.blender, "render", output, scratch)
            review_sheet(scratch)


if __name__ == "__main__":
    if "--" in sys.argv:
        action, *arguments = sys.argv[sys.argv.index("--") + 1:]
        {"simplify": simplify_in_blender, "render": cpu_render}[action](*arguments)
    else:
        main()
