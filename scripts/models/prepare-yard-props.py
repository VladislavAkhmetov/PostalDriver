#!/usr/bin/env python3
"""Build stand-alone yard GLBs. Run with Python + NumPy/Pillow and Blender.

Optional arguments: --blender PATH and --source-dir PATH.
Game assets are written to public/models/residents.
"""

import argparse
from copy import deepcopy
from io import BytesIO
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DIRECTORY = ROOT / "public/models/residents"
DEFAULT_BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender"
SOURCES = ("womanvedra.glb", "tachka.glb", "stog sena.glb")
FLOAT = 5126
USHORT = 5123
UBYTE = 5121
STRIDE_SECONDS = 0.94
CARRIER_HEIGHT = 1.625
CART_LENGTH = 1.65
HAY_HEIGHT = 3.6


class Source:
    def __init__(self, path):
        raw = path.read_bytes()
        length, = struct.unpack_from("<I", raw, 12)
        self.document = json.loads(raw[20:20 + length])
        self.binary = raw[28 + length:]
        primitive = self.document["meshes"][0]["primitives"][0]
        attrs = primitive["attributes"]
        self.position = self.array(attrs["POSITION"], "<f4", 3)
        self.normal = self.array(attrs["NORMAL"], "<f4", 3)
        self.uv = self.array(attrs["TEXCOORD_0"], "<f4", 2)
        self.faces = self.array(primitive["indices"], "<u4", 1).reshape(-1, 3)

    def view(self, index):
        view = self.document["bufferViews"][index]
        start = view.get("byteOffset", 0)
        return self.binary[start:start + view["byteLength"]]

    def array(self, index, dtype, width):
        accessor = self.document["accessors"][index]
        return np.frombuffer(
            self.view(accessor["bufferView"]), dtype,
            accessor["count"] * width, accessor.get("byteOffset", 0),
        ).reshape(-1, width)


class Glb:
    def __init__(self, source):
        self.source = source
        self.binary = bytearray()
        self.doc = {
            "asset": {"version": "2.0", "generator": "Village Post yard props"},
            "scene": 0,
            "scenes": [{"nodes": []}],
            "nodes": [],
            "meshes": [],
            "accessors": [],
            "bufferViews": [],
            "buffers": [],
            "materials": deepcopy(source.document["materials"]),
            "textures": deepcopy(source.document["textures"]),
            "samplers": deepcopy(source.document["samplers"]),
        }

    def view(self, data, target=None):
        self.binary.extend(b"\0" * (-len(self.binary) % 4))
        view = {"buffer": 0, "byteOffset": len(self.binary), "byteLength": len(data)}
        if target is not None:
            view["target"] = target
        self.binary.extend(data)
        self.doc["bufferViews"].append(view)
        return len(self.doc["bufferViews"]) - 1

    def array(self, data, kind, component=FLOAT, target=None, bounds=False, normalized=False):
        dtype = {FLOAT: "<f4", USHORT: "<u2", UBYTE: "u1"}[component]
        data = np.asarray(data, dtype=dtype)
        accessor = {
            "bufferView": self.view(data.tobytes(), target),
            "componentType": component, "count": len(data), "type": kind,
        }
        if bounds:
            accessor["min"] = data.min(axis=0).reshape(-1).tolist()
            accessor["max"] = data.max(axis=0).reshape(-1).tolist()
        if normalized:
            accessor["normalized"] = True
        self.doc["accessors"].append(accessor)
        return len(self.doc["accessors"]) - 1

    def node(self, name, parent=None, **properties):
        index = len(self.doc["nodes"])
        self.doc["nodes"].append({"name": name, **properties})
        if parent is None:
            self.doc["scenes"][0]["nodes"].append(index)
        else:
            self.doc["nodes"][parent].setdefault("children", []).append(index)
        return index

    def mesh(self, geometry, origin=None, skin=None):
        position, normal, uv, faces = geometry
        if origin is not None:
            position = position - origin
        if len(position) > 65536:
            raise ValueError("Mesh exceeds 16-bit indices")
        if not np.all((uv >= 0) & (uv <= 1)):
            raise ValueError("Source UVs exceed the unit atlas")
        attrs = {
            "POSITION": self.array(position, "VEC3", target=34962, bounds=True),
            "NORMAL": self.array(normal, "VEC3", target=34962),
            "TEXCOORD_0": self.array(
                np.rint(uv * 65535), "VEC2", USHORT, target=34962, normalized=True,
            ),
        }
        if skin is not None:
            joints, weights = skin
            attrs["JOINTS_0"] = self.array(joints, "VEC4", UBYTE, target=34962)
            attrs["WEIGHTS_0"] = self.array(weights, "VEC4", UBYTE, target=34962, normalized=True)
        indices = self.array(faces.reshape(-1), "SCALAR", USHORT, target=34963)
        self.doc["meshes"].append({"primitives": [{
            "attributes": attrs, "indices": indices, "material": 0,
        }]})
        return len(self.doc["meshes"]) - 1

    def animation(self, name, times, tracks):
        clock = self.array(times, "SCALAR", bounds=True)
        clip = {"name": name, "samplers": [], "channels": []}
        for (node, path), values in tracks.items():
            if np.max(np.abs(values - values[0])) < 1e-7:
                continue
            kind = "VEC4" if path == "rotation" else "VEC3"
            index = len(clip["samplers"])
            clip["samplers"].append({
                "input": clock, "output": self.array(values, kind), "interpolation": "LINEAR",
            })
            clip["channels"].append({"sampler": index, "target": {"node": node, "path": path}})
        self.doc.setdefault("animations", []).append(clip)

    def write(self, path):
        from PIL import Image

        maps = []
        for image in self.source.document["images"]:
            atlas = Image.open(BytesIO(self.source.view(image["bufferView"]))).convert("RGB")
            atlas.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            maps.append(atlas)
        # Keep all three original maps and all their texture/material bindings.
        base_length, base_views = len(self.binary), len(self.doc["bufferViews"])
        for quality in (89, 85, 81, 77, 73):
            del self.binary[base_length:]
            del self.doc["bufferViews"][base_views:]
            self.doc["images"] = []
            for atlas in maps:
                with BytesIO() as jpeg:
                    atlas.save(jpeg, "JPEG", quality=quality, optimize=True, subsampling=0)
                    self.doc["images"].append({
                        "bufferView": self.view(jpeg.getvalue()), "mimeType": "image/jpeg",
                    })
            self.binary.extend(b"\0" * (-len(self.binary) % 4))
            self.doc["buffers"] = [{"byteLength": len(self.binary)}]
            document = json.dumps(self.doc, separators=(",", ":")).encode()
            document += b" " * (-len(document) % 4)
            length = 28 + len(document) + len(self.binary)
            if length < 1_000_000:
                break
        with path.open("wb") as out:
            out.write(struct.pack("<4sII", b"glTF", 2, length))
            out.write(struct.pack("<I4s", len(document), b"JSON"))
            out.write(document)
            out.write(struct.pack("<I4s", len(self.binary), b"BIN\0"))
            out.write(self.binary)
        print(f"{path.name}: {length:,} bytes, JPEG quality {quality}", flush=True)


def simplify_in_blender(job_dir):
    import bpy

    bpy.ops.wm.read_factory_settings(use_empty=True)
    for path in sorted(job_dir.glob("input-*.npz")):
        source = np.load(path)
        position, faces = source["position"], source["faces"]
        # Weld the original glTF's UV and split-normal duplicates for edge
        # collapse. Keep both attributes on face corners through simplification.
        _, first, inverse = np.unique(
            np.round(position, 6), axis=0, return_index=True, return_inverse=True,
        )
        welded = inverse[faces]
        canonical = np.sort(welded, axis=1)
        valid = np.flatnonzero(
            (canonical[:, 0] != canonical[:, 1]) & (canonical[:, 1] != canonical[:, 2]),
        )
        _, distinct = np.unique(canonical[valid], axis=0, return_index=True)
        retained = np.sort(valid[distinct])
        faces = faces[retained]
        welded = welded[retained]
        mesh = bpy.data.meshes.new(path.stem)
        mesh.from_pydata(position[first], [], welded.tolist())
        mesh.update()
        if len(mesh.polygons) != len(faces):
            raise ValueError(f"Invalid original triangles: {path.stem}")
        uv_layer = mesh.uv_layers.new(name="Original UV")
        uv_layer.uv.foreach_set("vector", source["uv"][faces].astype("<f4").reshape(-1))
        mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=np.bool_))
        mesh.normals_split_custom_set(source["normal"][faces].reshape(-1, 3))
        obj = bpy.data.objects.new(path.stem, mesh)
        bpy.context.collection.objects.link(obj)
        bpy.context.view_layer.objects.active = obj
        reducer = obj.modifiers.new("Triangle budget", "DECIMATE")
        reducer.ratio = min(1.0, int(source["budget"]) / len(faces))
        bpy.ops.object.modifier_apply(modifier=reducer.name)
        mesh = obj.data
        mesh.calc_loop_triangles()
        loops = np.empty(len(mesh.loop_triangles) * 3, dtype=np.int32)
        mesh.loop_triangles.foreach_get("loops", loops)
        vertex = np.empty(len(mesh.loops), dtype=np.int32)
        mesh.loops.foreach_get("vertex_index", vertex)
        position = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
        mesh.vertices.foreach_get("co", position)
        position = position.reshape(-1, 3)
        normal = np.empty(len(mesh.loops) * 3, dtype=np.float32)
        mesh.corner_normals.foreach_get("vector", normal)
        normal = normal.reshape(-1, 3)
        uv = np.empty(len(mesh.loops) * 2, dtype=np.float32)
        mesh.uv_layers.active.uv.foreach_get("vector", uv)

        triangles = loops.reshape(-1, 3)
        a, b, c = position[vertex[triangles]].transpose(1, 0, 2)
        face_normals = np.cross(b - a, c - a)
        area = np.linalg.norm(face_normals, axis=1)
        good = area > 1e-13
        loops = triangles[good].reshape(-1)
        lengths = np.linalg.norm(normal, axis=1)
        normal[loops] = np.where(
            (lengths[loops] > 1e-5)[:, None],
            normal[loops] / np.maximum(lengths[loops, None], 1e-5),
            np.repeat(face_normals[good] / area[good, None], 3, axis=0),
        )
        # Re-index the corners for glTF while preserving seams.
        corners = np.column_stack((
            vertex[loops],
            np.rint(uv.reshape(-1, 2)[loops] * 65535),
            np.round(normal[loops], 5),
        ))
        _, indices, triangles = np.unique(
            corners, axis=0, return_index=True, return_inverse=True,
        )
        corners = loops[indices]
        pos = position[vertex[corners]]
        nrm = normal[corners]
        tex = uv.reshape(-1, 2)[corners]
        np.savez(path.with_name(path.name.replace("input-", "mesh-")),
                 position=pos, normal=nrm, uv=tex, faces=triangles.reshape(-1, 3))
        bpy.data.objects.remove(obj, do_unlink=True)


def wheel_faces(source):
    center = source.position[source.faces].mean(axis=1)
    # The two outboard bands contain the tires, spokes and hub ends.
    # The intervening through-axle and timber supports remain on the body.
    return (center[:, 2] < -.2145) | (center[:, 2] > .2315)


def simplify(sources, blender):
    carrier, cart, hay = sources
    is_wheel = wheel_faces(cart)
    jobs = {
        "carrier": (carrier, carrier.faces, 12_800),
        "body": (cart, cart.faces[~is_wheel], 6_200),
        "wheel": (cart, cart.faces[is_wheel], 6_000),
        "hay": (hay, hay.faces, 8_600),
    }
    with tempfile.TemporaryDirectory(prefix="geometry-", dir=None) as scratch:
        job_dir = Path(scratch)
        for name, (source, faces, budget) in jobs.items():
            np.savez(job_dir / f"input-{name}.npz", position=source.position,
                     normal=source.normal, uv=source.uv, faces=faces, budget=budget)
        subprocess.run([
            blender, "-b", "-t", "4", "--python-exit-code", "1",
            "--python", str(Path(__file__).resolve()), "--", "--simplify", str(job_dir),
        ], check=True)
        simplified = {}
        for name in jobs:
            with np.load(job_dir / f"mesh-{name}.npz") as mesh:
                simplified[name] = tuple(mesh[key] for key in ("position", "normal", "uv", "faces"))
            print(f"{name}: {len(jobs[name][1]):,} → {len(simplified[name][-1]):,} triangles", flush=True)
        return simplified


def normalize(vector):
    return vector / np.linalg.norm(vector)


def smooth(start, end, value):
    t = np.clip((value - start) / (end - start), 0, 1)
    return t * t * (3 - 2 * t)


def quaternion(axis, angle):
    return np.r_[np.asarray(axis) * math.sin(angle / 2), math.cos(angle / 2)]


def conjugate(q):
    return q * [-1, -1, -1, 1]


def multiply(a, b):
    av, bv = a[:3], b[:3]
    return np.r_[a[3] * bv + b[3] * av + np.cross(av, bv), a[3] * b[3] - av @ bv]


def align(source, goal):
    start, end = normalize(source), normalize(goal)
    return normalize(np.r_[np.cross(start, end), 1 + start @ end])


X, Y, Z = np.eye(3)


def carrier_weights(position):
    x, y, _ = position.T
    weights = np.zeros((len(position), 10))
    # Upper body, arms and the scanned wooden yoke share one rigid transform.
    upper = smooth(.43, .58, y)
    # The hangers are fused to the scanned hands. The transition follows the
    # hanger as it meets the wood, leaving each pail and exposed handle rigid.
    hanger = np.where(x < 0, 1 - smooth(.620, .640, y), 1 - smooth(.642, .671, y))
    bucket = hanger * smooth(.196, .215, abs(x))
    # All leg influence ends below the hip and inside the hanging equipment.
    legs = (1 - smooth(.255, .375, y)) * (1 - smooth(.190, .207, abs(x)))
    calf = 1 - smooth(.206, .293, y)
    shoe = 1 - smooth(.072, .120, y)
    weights[:, 0] = (1 - upper) * (1 - bucket) * (1 - legs)
    weights[:, 1] = upper * (1 - bucket) * (1 - legs)
    hem_blend = .038 + .054 * smooth(.238, .282, y)
    right = smooth(-hem_blend, hem_blend, x)
    for side, start, bin_index in ((1 - right, 3, 2), (right, 6, 9)):
        weights[:, bin_index] = bucket * side
        influence = side * legs * (1 - bucket)
        weights[:, start] = influence * (1 - calf)
        weights[:, start + 1] = influence * calf * (1 - shoe)
        weights[:, start + 2] = influence * calf * shoe
    order = np.argsort(-weights, axis=1, kind="stable")[:, :4]
    weights = np.take_along_axis(weights, order, axis=1)
    weights = np.rint(weights / weights.sum(axis=1, keepdims=True) * 255).astype(int)
    weights[:, 0] += 255 - weights.sum(axis=1)
    return order, weights


def foot_cycle(phase):
    stance = .55
    advance = .252
    if phase < stance:
        t = phase / stance
        pitch = -.14 * (1 - smooth(0, .23, t)) + .23 * smooth(.72, 1, t)
        return advance * (1 - 2 * t), 0, pitch
    t = (phase - stance) / (1 - stance)
    # Hermite tangents continue the stance velocity across both contacts.
    # A soft toe-off and heel-first touchdown give the swing a shallow arc.
    travel = float(smooth(0, 1, t))
    tangent = -2 * advance * (1 - stance) / stance
    forward = advance * (2 * travel - 1) + tangent * t * (1 - t) * (1 - 2 * t)
    lift = .091 * math.sin(math.pi * t) ** 1.35
    pitch = .23 * (1 - travel) - .14 * travel
    return forward, lift, pitch


def walk_track(phase, pivots, soles):
    angle = math.tau * phase
    pelvis = np.array([.012 * math.cos(angle), -.044 - .013 * math.cos(2 * angle), 0])
    goals = []
    for i, start in enumerate((3, 6)):
        hip, knee, ankle = pivots[start:start + 3]
        front, lift, pitch = foot_cycle((phase + i / 2) % 1)
        relative_sole = soles[i] - ankle
        floor = (ankle[1] + relative_sole[:, 1] * math.cos(pitch)
                 - relative_sole[:, 2] * math.sin(pitch)).min()
        target = ankle + [0, lift - floor, front]
        femur = np.linalg.norm(knee - hip)
        shin = np.linalg.norm(ankle - knee)
        delta = target - hip - pelvis
        extension = math.sqrt((femur + shin - .007) ** 2 - delta[0] ** 2 - delta[2] ** 2)
        pelvis[1] = min(pelvis[1], target[1] - hip[1] + extension)
        goals.append((hip, knee, ankle, target, femur, shin, pitch))
    rotations = {}
    for start, (hip, knee, ankle, target, femur, shin, pitch) in zip((3, 6), goals):
        origin = hip + pelvis
        delta = target - origin
        length = np.linalg.norm(delta)
        direction = delta / length
        ahead = normalize(Z - direction * (Z @ direction))
        projection = (femur ** 2 - shin ** 2 + length ** 2) / (2 * length)
        bend = math.sqrt(max(0, femur ** 2 - projection ** 2))
        knee_pos = origin + projection * direction + bend * ahead
        thigh = align(knee - hip, knee_pos - origin)
        calf = align(ankle - knee, target - knee_pos)
        rotations[start] = thigh
        rotations[start + 1] = multiply(conjugate(thigh), calf)
        rotations[start + 2] = multiply(conjugate(calf), quaternion(X, pitch))
    return pelvis, rotations


def add_carrier_clip(glb, name, nodes, pivots, soles, duration, frames):
    walking = name == "Walk"
    tracks = {(nodes[0], "translation"): []}
    tracks.update({(node, "rotation"): [] for node in nodes[1:]})
    for frame in range(frames + 1):
        phase = (frame % frames) / frames
        theta = math.tau * phase
        if walking:
            shift, rotations = walk_track(phase, pivots, soles)
            roll = .057 * math.cos(theta - .12)
            turn = .035 * math.sin(theta + .25)
            pitch = .027 + .012 * math.sin(2 * theta - .45)
        else:
            shift, rotations = np.zeros(3), {}
            roll = .011 * math.sin(theta)
            turn = .010 * math.sin(theta)
            pitch = .008 * math.sin(2 * theta)
        tracks[nodes[0], "translation"].append(pivots[0] + shift)
        rotations[1] = multiply(quaternion(Z, roll), multiply(quaternion(Y, turn), quaternion(X, pitch)))
        for joint, sign in ((2, -1), (9, 1)):
            amplitude = .078 if walking else .019
            fore = amplitude * math.sin(theta + .5 + sign * .63)
            lateral = -.72 * roll + sign * amplitude * .30 * math.sin(theta - .66)
            rotations[joint] = multiply(quaternion(X, fore), quaternion(Z, lateral))
        for joint in range(1, len(nodes)):
            tracks[nodes[joint], "rotation"].append(rotations.get(joint, [0, 0, 0, 1]))
    glb.animation(name, np.linspace(0, duration, frames + 1),
                  {key: np.asarray(values) for key, values in tracks.items()})


def build_carrier(source, geometry):
    glb = Glb(source)
    raw, normal, uv, faces = geometry
    scale = CARRIER_HEIGHT / (raw[:, 1].max() - raw[:, 1].min())
    offset = np.array([0, raw[:, 1].min(), 0])
    position = (raw - offset) * scale
    names = ["Pelvis", "Yoke", "BucketLeft", "ThighLeft", "CalfLeft", "FootLeft",
             "ThighRight", "CalfRight", "FootRight", "BucketRight"]
    # Bucket pivots run through the top of the thin scanned hangers.
    # Leg pivots use the centres of the visible ankles and calves.
    pivots = (np.array([
        [0, .515, -.026], [0, .955, -.043], [-.357, .642, .052],
        [-.089, .515, -.025], [-.088, .250, -.004], [-.086, .068, -.020],
        [.089, .515, -.025], [.088, .250, -.004], [.086, .068, -.020],
        [.367, .668, .014],
    ]) - offset) * scale
    parents = [-1, 0, 1, 0, 3, 4, 0, 6, 7, 1]
    nodes = []
    root = glb.node("WaterCarrier")
    for name, pivot, parent in zip(names, pivots, parents):
        local = pivot if parent < 0 else pivot - pivots[parent]
        nodes.append(glb.node(name, root if parent < 0 else nodes[parent], translation=local.tolist()))
    inverse = np.repeat(np.eye(4)[None, :, :], len(nodes), axis=0)
    inverse[:, 3, :3] = -pivots  # glTF matrices are column-major.
    glb.doc["skins"] = [{
        "joints": nodes, "skeleton": nodes[0],
        "inverseBindMatrices": glb.array(inverse.reshape(-1, 16), "MAT4"),
    }]
    skin = carrier_weights(raw)
    glb.node("CarrierMesh", root, skin=0, mesh=glb.mesh((position, normal, uv, faces), skin=skin))
    soles = [position[(raw[:, 0] * sign > 0) & (raw[:, 1] <= .070)] for sign in (-1, 1)]
    add_carrier_clip(glb, "Idle", nodes, pivots, soles, duration=3.6, frames=48)
    add_carrier_clip(glb, "Walk", nodes, pivots, soles, duration=STRIDE_SECONDS, frames=48)
    glb.write(DIRECTORY / "water-carrier.glb")


def cart_coordinates(position, scale, floor):
    return np.column_stack((
        position[:, 2] - .0118, position[:, 1] - floor,
        .212 - position[:, 0],
    )) * scale


def true_cart_rims(position, center):
    # Remove the scan's small radial wobble so the shared +X pivot can roll
    # with a single contact radius. Keep the scan's hubs, UVs and tire width.
    adjusted = position.copy()
    count = 96
    for side in (-1, 1):
        mask = (position[:, 2] - center[2]) * side > 0
        radial = position[mask, :2] - center[:2]
        radius = np.linalg.norm(radial, axis=1)
        angle = (np.arctan2(radial[:, 1], radial[:, 0]) / math.tau) % 1 * count
        slots = np.floor(angle).astype(int) % count
        envelope = np.zeros(count)
        np.maximum.at(envelope, slots, radius)
        outer = np.flatnonzero(envelope > .84 * center[1])
        envelope = np.interp(np.arange(count) + .5, outer + .5, envelope[outer], period=count)
        envelope = (4 * envelope + np.roll(envelope, 1) + np.roll(envelope, -1)) / 6
        target = center[1] / np.interp(angle, np.arange(count) + .5, envelope, period=count)
        factor = 1 + (target - 1) * smooth(.044, .176, radius)
        factor = np.minimum(factor, center[1] / np.maximum(radius, 1e-8))
        adjusted[mask, :2] = center[:2] + radial * factor[:, None]
    return adjusted


def build_cart(source, body, wheel):
    glb = Glb(source)
    center = np.array([-.0535, .1982, .0118])
    wheel_raw = true_cart_rims(wheel[0], center)
    wheel = (wheel_raw, *wheel[1:])
    floor = wheel_raw[:, 1].min()
    scale = CART_LENGTH / np.ptp(source.position[:, 0])
    axis = cart_coordinates(center[None, :], scale, floor)[0]
    for name, geometry, pivot in (("Body", body, None), ("Wheel", wheel, axis)):
        position, normal, uv, faces = geometry
        meters = cart_coordinates(position, scale, floor)
        normal = normal[:, [2, 1, 0]] * [1, 1, -1]
        props = {"mesh": glb.mesh((meters, normal, uv, faces), origin=pivot)}
        if pivot is not None:
            props["translation"] = pivot.tolist()
        glb.node(name, **props)

    # Centres of the two handle cross-sections, about 8 cm from their ends.
    grips = np.array([[.674, .2578, -.1530], [.674, .2578, .1798]])
    for name, grip in zip(("GripLeft", "GripRight"), cart_coordinates(grips, scale, floor)):
        glb.node(name, translation=grip.tolist())
    glb.write(DIRECTORY / "barrow.glb")


def build_hay(source, geometry):
    glb = Glb(source)
    raw, normal, uv, faces = geometry
    low, high = raw.min(axis=0), raw.max(axis=0)
    origin = (low + high) / 2
    origin[1] = low[1]
    position = (raw - origin) * (HAY_HEIGHT / (high[1] - low[1]))
    glb.node("Hay", mesh=glb.mesh((position, normal, uv, faces)))
    glb.write(DIRECTORY / "hay.glb")


def main():
    blender_args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if blender_args[:1] == ["--simplify"]:
        simplify_in_blender(Path(blender_args[1]))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--blender", default=DEFAULT_BLENDER)
    parser.add_argument("--source-dir", type=Path, default=ROOT / "asset-library/urmanly")
    args = parser.parse_args()
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    sources = [Source(args.source_dir / name) for name in SOURCES]
    geometry = simplify(sources, args.blender)
    build_cart(sources[1], geometry["body"], geometry["wheel"])
    build_hay(sources[2], geometry["hay"])
    build_carrier(sources[0], geometry["carrier"])


if __name__ == "__main__":
    main()
