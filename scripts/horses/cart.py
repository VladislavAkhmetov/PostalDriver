"""Build the cart GLB with Blender: blender -b --python scripts/horses/cart.py."""

from dataclasses import dataclass
from collections import defaultdict
from math import acos, atan2, cos, pi, radians, sin, sqrt, tau
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / ".ai-work/source/telega.glb"
OUTPUT = ROOT / "public/horses/cart.glb"
SCRATCH = ROOT / ".ai-work/cart-review"
METRES = 3.94
ORIGIN = Vector((0, -.240, 0))
SHAFT_EXTENSION = .295
DRIVER_SEAT = Vector((.465, 2.2583, .916))
FPS = 120
FRAMES = 144
SPEED = 1.35
DUTY = 82 / FRAMES


def position(source):
    return (Vector(source) - ORIGIN) * METRES


def smooth(lo, hi, value):
    t = np.clip((value - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


@dataclass(frozen=True)
class Leg:
    suffix: str
    phase: float
    points: tuple
    names: tuple
    bind_sole: np.ndarray

    @property
    def hind(self):
        return self.suffix.startswith("H")


@dataclass(frozen=True)
class Wheel:
    name: str
    side: int
    y: float
    z: float
    radius: float


WHEELS = [
    Wheel(f"Wheel_{axle}{side_name}", side, y, z, radius)
    for axle, y, z, radius in (("F", .0926, .0825, .080), ("R", .4229, .0903, .087))
    for side_name, side in (("L", -1), ("R", 1))
]


def classify(points):
    """Classify faces in the original scan coordinate system."""
    x, y, z = points.T
    ax = abs(x)
    labels = np.zeros(len(points), dtype=int)
    shaft = (ax > .107) & (abs(z - (.136 - .56 * y)) < .027) & (y > -.420)
    bow_height = .442 - .135 * (ax / .114) ** 2.65
    bow = ((abs(y - (-.374 + .235 * (z - .31))) < .021)
           & (abs(z - bow_height) < .029) & (z > .298))
    tie = (ax > .096) & (y > -.390) & (y < -.326) & (z > .286) & (z < .366)
    outer_traces = ((y > -.280) & (z > .174) & (z < .319)
                    & (ax > np.interp(y, [-.280, -.090, -.066, -.02], [.087, .086, .077, .075])))
    labels[(y > .014) | shaft | bow | tie | outer_traces] = 1

    for i, wheel in enumerate(WHEELS, 2):
        radius = np.hypot(y - wheel.y, z - wheel.z)
        cut = .150 if wheel.name.startswith("Wheel_F") else .149
        mask = (wheel.side * x > cut) & (radius < wheel.radius + .007)
        labels[mask] = i

    # The original reins run from the bridle to the shaft tips. The preview
    # supplies this span, while the collar, bow, shafts and aft traces stay.
    station = [-.562, -.553, -.540, -.529, -.509, -.489, -.470, -.453,
               -.435, -.423, -.411, -.399, -.389, -.379, -.371]
    rein_x = np.where(
        x < 0, np.interp(y, station, [.021, .021, .023, .025, .031, .037, .046, .054,
                                     .063, .068, .073, .079, .086, .093, .101]),
        np.interp(y, station, [.021, .021, .022, .024, .029, .034, .043, .050,
                               .058, .062, .066, .073, .081, .088, .096]),
    )
    rein_z = np.where(
        x < 0, np.interp(y, station, [.339, .344, .343, .341, .340, .340, .342, .345,
                                     .342, .338, .332, .327, .324, .321, .319]),
        np.interp(y, station, [.339, .344, .343, .342, .340, .341, .345, .347,
                               .345, .342, .339, .334, .330, .326, .323]),
    )
    rein = ((y > -.561) & (y < -.3705) & (abs(ax - rein_x) < .0061)
            & (abs(z - rein_z) < .0055))
    labels[rein] = -1
    return labels


def build_mesh(name, source, normals, triangles, uv, material, pivot=None):
    original, mapping = np.unique(triangles, return_inverse=True)
    # Weld coincident scan vertices but keep UVs and normals on each corner.
    rounded = np.round(source[original], 6)
    _, first, weld = np.unique(rounded, axis=0, return_index=True, return_inverse=True)
    mesh = bpy.data.meshes.new(name)
    vertices = source[original[first]]
    if pivot is not None:
        vertices = vertices - np.array(pivot)
    mesh.from_pydata(vertices, [], weld[mapping].reshape(-1, 3))
    mesh.update()
    mesh.materials.append(material)
    mesh.polygons.foreach_set("use_smooth", np.ones(len(triangles), dtype=bool))
    layer = mesh.uv_layers.new(name="UVMap")
    layer.uv.foreach_set("vector", uv.reshape(-1, 2).ravel())
    mesh.normals_split_custom_set(normals[triangles.flatten()])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if pivot is not None:
        obj.location = pivot
    return obj, original[first]


def cut_rims(source, triangles, labels):
    _, canonical = np.unique(np.round(source, 6), axis=0, return_inverse=True)
    edges = defaultdict(list)
    for fi, face in enumerate(canonical[triangles]):
        for i, j in ((0, 1), (1, 2), (2, 0)):
            if face[i] != face[j]:
                edges[tuple(sorted((face[i], face[j])))].append((fi, i, j))
    rims = defaultdict(list)
    for shared in edges.values():
        if len(shared) != 2:
            continue
        for (fi, i, j), (other, _, _) in (shared, shared[::-1]):
            a, b = labels[fi], labels[other]
            if (a >= 0 and b == -1) or (a >= 2 and b == 1) or (a == 1 and b >= 2):
                rims[a, b].append((fi, i, j))
    return rims, canonical


def separate_tack(source, triangles, labels):
    """Collect fragments of the bow that the spatial cut leaves detached."""
    _, canonical = np.unique(np.round(source, 6), axis=0, return_inverse=True)
    faces = canonical[triangles]
    candidates = np.flatnonzero(labels == 0)
    by_vertex = defaultdict(list)
    for fi in candidates:
        for v in faces[fi]:
            by_vertex[v].append(fi)
    pieces = []
    while by_vertex:
        piece, pending = set(), [next(iter(by_vertex))]
        while pending:
            for face in by_vertex.pop(pending.pop(), ()):
                if face not in piece:
                    piece.add(face)
                    pending.extend(faces[face])
        pieces.append(np.array(sorted(piece)))
    for piece in sorted(pieces, key=len)[:-1]:
        labels[piece] = 1


def seal_rims(source, normals, triangles, uv, mask, edges, canonical, shrink_x=None):
    """Close exposed cuts using their existing seam positions and atlas UVs."""
    points, ns = list(source), list(normals)
    extra_triangles, extra_uv = [], []
    adjacency = defaultdict(set)
    for edge_id, (fi, i, j) in enumerate(edges):
        for vertex in canonical[triangles[fi, [i, j]]]:
            adjacency[vertex].add(edge_id)
    while adjacency:
        ring, pending = set(), [next(iter(adjacency))]
        while pending:
            for edge_id in adjacency.pop(pending.pop(), ()):
                if edge_id not in ring:
                    ring.add(edge_id)
                    fi, i, j = edges[edge_id]
                    pending.extend(canonical[triangles[fi, [i, j]]])
        ring = [edges[i] for i in sorted(ring)]
        ring_ids = np.unique([triangles[fi, i] for fi, i, j in ring])
        center = source[ring_ids].mean(axis=0)
        if shrink_x is not None:
            center[0] = shrink_x
        texture = np.mean([uv[fi, i] for fi, i, j in ring], axis=0)
        cap_normal = Vector((0, 0, 0))
        for fi, i, j in ring:
            a, b = triangles[fi, [j, i]]
            cap_normal += Vector(source[b] - source[a]).cross(Vector(center - source[a]))
            extra_triangles.append((a, b, len(points)))
            extra_uv.append((uv[fi, j], uv[fi, i], texture))
        points.append(center)
        ns.append(cap_normal.normalized())
    if not extra_triangles:
        return source, normals, triangles[mask], uv[mask]
    return (np.array(points), np.array(ns), np.vstack([triangles[mask], extra_triangles]),
            np.concatenate([uv[mask], extra_uv]))


def axle_join(wheel, source, normals, triangles, uv, texture):
    """Fill the original fused axle/wheel join with a stationary spindle."""
    side = wheel.side
    n = 16
    angles = np.arange(n) * tau / n
    pts, ns = [], []
    for x, radius in ((.137, .0135), (.1515, .0135), (.164, .009)):
        pts.extend(np.stack([np.full(n, side * x),
                             wheel.y + radius * np.cos(angles),
                             wheel.radius + radius * np.sin(angles)], axis=1))
        ns.extend(np.stack([np.zeros(n), np.cos(angles), np.sin(angles)], axis=1))
    faces = []
    for ring in (0, n):
        for i in range(n):
            j = (i + 1) % n
            faces.extend([(ring + i, ring + j, ring + n + j),
                          (ring + i, ring + n + j, ring + n + i)])
    faces = np.array(faces)
    if side < 0:
        faces = faces[:, ::-1]
    cap_uv = np.broadcast_to(texture, (len(faces), 3, 2))
    return (np.vstack((source, pts)), np.vstack((normals, ns)),
            np.vstack((triangles, faces + len(source))), np.concatenate((uv, cap_uv)))


def build_wheel(wheel, source, normals, triangles, uv, material):
    part = source.copy()
    side = wheel.side
    cx = side * .175
    offset_y = part[:, 1] - wheel.y
    offset_z = part[:, 2] - wheel.z
    distance = np.hypot(offset_y, offset_z)
    angle = np.arctan2(offset_z, offset_y)
    sample = np.unique(triangles)
    # The scan has different radii around its tread. True it about the hub,
    # blending from the unchanged sidewall to the corrected rolling surface.
    centers = np.linspace(-pi, pi, 49)
    envelope = np.array([
        max(distance[sample][abs(np.angle(np.exp(1j * (angle[sample] - a)))) < pi / 24])
        for a in centers
    ])
    envelope = (np.roll(envelope[:-1], 1) + 2 * envelope[:-1]
                + np.roll(envelope[:-1], -1)) / 4
    radius_at_angle = np.interp(angle, centers, np.r_[envelope, envelope[0]])
    tread = smooth(wheel.radius * .69, wheel.radius * .97, distance)
    adjusted = np.minimum(wheel.radius, distance * (1 + tread * (wheel.radius / radius_at_angle - 1)))
    part[:, 1] = wheel.y + np.cos(angle) * adjusted
    part[:, 2] = wheel.radius + np.sin(angle) * adjusted
    obj, _ = build_mesh(wheel.name, (part - np.array(ORIGIN)) * METRES, normals,
                        triangles, uv, material, position((cx, wheel.y, wheel.radius)))
    obj["radius"] = wheel.radius * METRES
    return obj


def stretch_shafts(source, normals):
    # Start behind the last shared harness vertices and finish ahead of the
    # front axle. The exposed span stretches linearly with eased joins.
    start, end = -.156, .051
    shoulder = .14
    t = np.clip((source[:, 1] - start) / (end - start), 0, 1)
    entry = np.maximum(shoulder - t, 0)
    departure = np.maximum(t - (1 - shoulder), 0)
    blend = (t - shoulder / 2 + (entry ** 2 - departure ** 2) / (2 * shoulder)) / (1 - shoulder)
    extension = SHAFT_EXTENSION / METRES
    stretched = source.copy()
    stretched[:, 1] += extension * blend

    corrected_normals = normals.copy()
    derivative = (1 - (entry + departure) / shoulder) / (1 - shoulder)
    corrected_normals[:, 1] /= 1 + extension * derivative / (end - start)
    lengths = np.linalg.norm(corrected_normals, axis=1)
    corrected_normals /= np.where(lengths > 0, lengths, 1)[:, None]
    return stretched, corrected_normals


def fair_fore_pasterns(points, normals, source, triangles):
    # The scan has narrow, uneven triangles around the fore coronets. Fair
    # that strip on the welded surface so it stays continuous when folded.
    _, first, weld = np.unique(np.round(source, 6), axis=0, return_index=True, return_inverse=True)
    welded = points[first].copy()
    x, y, z = source[first].T
    fore = (abs(x) > .012) & (abs(x) < .075) & (y > -.415) & (y < -.310)
    fade = fore * smooth(.031, .043, z) * (1 - smooth(.077, .102, z))
    faces = weld[triangles]
    edges = np.unique(np.sort(np.concatenate((faces[:, :2], faces[:, 1:], faces[:, ::2])), axis=1), axis=0)
    a, b = np.r_[edges[:, 0], edges[:, 1]], np.r_[edges[:, 1], edges[:, 0]]
    degree = np.bincount(a, minlength=len(welded)).clip(1)
    for factor in (.55, -.52) * 4:
        average = np.zeros_like(welded)
        np.add.at(average, a, welded[b])
        welded += factor * fade[:, None] * (average / degree[:, None] - welded)
    v0, v1, v2 = welded[faces].transpose(1, 0, 2)
    face_normals = np.cross(v1 - v0, v2 - v0)
    vertex_normals = np.zeros_like(welded)
    np.add.at(vertex_normals, faces.ravel(), np.repeat(face_normals, 3, axis=0))
    length = np.linalg.norm(vertex_normals, axis=1).clip(1e-12)
    affected = fade[weld] > 0
    points[affected] = welded[weld[affected]]
    group = weld[affected]
    adjusted = normals[affected] * (1 - fade[group, None]) + vertex_normals[group] * (fade[group] / length[group])[:, None]
    normals[affected] = adjusted / np.linalg.norm(adjusted, axis=1)[:, None]


def correct_hooves(source, normals, triangles):
    corrected = source.copy()
    corrected_normals = normals.copy()
    x, y, z = source.T
    legs = []
    for suffix, phase in (("HL", 0), ("FL", .25), ("HR", .50), ("FR", .75)):
        hind = suffix.startswith("H")
        side = -1 if suffix.endswith("L") else 1
        lower = (side * x > .012) & (abs(x) < .075) & (z < .060)
        lower &= (y > -.155) & (y < -.028) if hind else (y > -.415) & (y < -.310)
        sole = float(min(z[lower]))
        corrected[lower, 2] -= sole * (1 - smooth(.033, .060, z[lower]))
        sole_verts = lower & (z < sole + .0016)
        corrected[sole_verts, 2] = 0

        # Center the lower limb over its own sole without narrowing the stance.
        xc = side * (.039 if hind else .038)
        level = lower & (z > .030) & (z < .049)
        center = np.mean(np.quantile(x[level], [.12, .88]))
        corrected[lower, 0] += (xc - center) * (1 - smooth(.043, .060, z[lower]))
        if hind:
            yz = ((-.101, .323), (-.131, .224), (-.051, .115),
                  (-.052, .036), (-.082, .013))
            names = ("Thigh", "Gaskin", "HindCannon", "HindHoof")
        else:
            # Bring the scan's loaded fetlock toward a neutral bind angle so
            # it has room to fold without pinching at the coronet.
            pastern = (side * x > .012) & (abs(x) < .075) & (y > -.415) & (y < -.310)
            pastern &= (z > .032) & (z < .095)
            height = z[pastern]
            rise = np.clip((height - .032) / (.049 - .032), 0, 1)
            fall = np.clip((height - .049) / (.095 - .049), 0, 1)
            profile = smooth(.032, .049, height) * (1 - smooth(.049, .095, height))
            slope = 6 * rise * (1 - rise) / (.049 - .032) - 6 * fall * (1 - fall) / (.095 - .049)
            corrected[pastern, 1] -= .006 * profile
            corrected[pastern, 2] += .003 * profile
            adjusted = corrected_normals[pastern]
            adjusted[:, 2] = (adjusted[:, 2] + .006 * slope * adjusted[:, 1]) / (1 + .003 * slope)
            corrected_normals[pastern] = adjusted / np.linalg.norm(adjusted, axis=1)[:, None]
            yz = ((-.355, .306), (-.344, .217), (-.351, .124),
                  (-.349, .052), (-.358, .026), (-.371, .015))
            names = ("UpperFore", "Forearm", "ForeCannon", "ForePastern", "ForeHoof")
        xs = (side * .054, side * .047, side * .038) + (xc,) * (len(yz) - 3)
        points = tuple(position((lx, ly, lz)) for lx, (ly, lz) in zip(xs, yz))
        bind_sole = (corrected[lower & (z < .032)] - np.array(ORIGIN)) * METRES
        legs.append(Leg(suffix, phase, points, tuple(f"{n}_{suffix}" for n in names), bind_sole))
    fair_fore_pasterns(corrected, corrected_normals, source, triangles)
    return corrected, corrected_normals, legs


def add_bone(armature, name, head, tail, parent=None):
    bone = armature.edit_bones.new(name)
    bone.head = head
    bone.tail = tail
    bone.align_roll(Vector((1, 0, 0)))
    if parent:
        bone.parent = armature.edit_bones[parent]


def make_rig(legs):
    data = bpy.data.armatures.new("DraftSkeleton")
    obj = bpy.data.objects.new("DraftRig", data)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    for name, head, tail, parent in (
        ("Root", (0, -.240, 0), (0, -.240, .10), None),
        ("Barrel", (0, -.199, .285), (0, -.307, .312), "Root"),
        ("Pelvis", (0, -.126, .31), (0, -.070, .325), "Barrel"),
        ("Chest", (0, -.308, .319), (0, -.378, .355), "Barrel"),
        ("Neck", (0, -.385, .335), (0, -.498, .419), "Chest"),
        ("Head", (0, -.505, .421), (0, -.586, .343), "Neck"),
        ("Tail", (0, -.087, .349), (0, -.031, .237), "Pelvis"),
        ("TailTip", (0, -.031, .237), (0, -.024, .069), "Tail"),
    ):
        add_bone(data, name, position(head), position(tail), parent)
    for leg in legs:
        parent = "Pelvis" if leg.hind else "Chest"
        for i, name in enumerate(leg.names):
            add_bone(data, name, *leg.points[i:i + 2], parent)
            parent = name
    bpy.ops.object.mode_set(mode="OBJECT")
    for bone in obj.pose.bones:
        bone.rotation_mode = "QUATERNION"
    return obj


def limb_component(neighbors, points, seed, height):
    """Follow the scan surface below a joint without crossing to another limb."""
    below = points[:, 2] < height
    start = np.argmin(np.where(below, np.sum((points - seed) ** 2, axis=1), np.inf))
    visited = np.zeros(len(points), dtype=bool)
    pending = [start]
    while pending:
        index = pending.pop()
        if below[index] and not visited[index]:
            visited[index] = True
            pending.extend(neighbors[index])
    return visited


def weight_horse(obj, rig, points, legs, locked):
    x, y, z = points.T
    ax = abs(x)
    weights = {bone.name: np.zeros(len(points)) for bone in rig.data.bones}

    neighbors = defaultdict(list)
    for edge in obj.data.edges:
        a, b = edge.vertices
        neighbors[a].append(b)
        neighbors[b].append(a)
    tail_line = np.interp(z, [.20, .25, .31, .35], [-.040, -.054, -.067, -.087])
    tail_region = smooth(tail_line - .008, tail_line + .007, y) * (1 - smooth(.022, .034, ax))
    tail_region *= 1 - smooth(.337, .371, z)
    tail_mesh = limb_component(neighbors, points, (0, -.021, .078), .274)
    tail_blend = smooth(.231, .272, z)
    tail = (1 - tail_blend) * tail_mesh + tail_blend * tail_region
    tail_tip = 1 - smooth(.208, .257, z)
    weights["TailTip"] = tail * tail_tip
    weights["Tail"] = tail * (1 - tail_tip)

    for leg in legs:
        side = -1 if leg.suffix.endswith("L") else 1
        upper, middle, cannon = leg.names[:3]
        hoof = leg.names[-1]
        side_gate = smooth(.006, .035, x * side)
        if leg.hind:
            region = smooth(-.242, -.148, y) * (1 - smooth(.008, .030, y))
            blend = 1 - smooth(.189, .319, z)
            hock = 1 - smooth(.096, .136, z)
            stifle = 1 - smooth(.191, .237, z)
            foot = 1 - smooth(.032, .049, z)
        else:
            chest = .030 * smooth(.161, .209, z)
            chest_gate = smooth(-.422 + chest, -.374 + chest, y)
            rear = .024 * smooth(.20, .292, z)
            region = chest_gate * (1 - smooth(-.321 + rear, -.277 + rear, y))
            blend = 1 - smooth(.182, .317, z)
            hock = 1 - smooth(.109, .140, z)
            stifle = 1 - smooth(.173, .222, z)
            # Follow the sloped coronet around the scan while keeping the
            # entire ground-contact surface in the rigid hoof group.
            coronet = z + .48 * (y + .358) * smooth(.032, .048, z)
            foot = 1 - smooth(.032, .050, coronet)
        # Limit upper-leg influence across the chest and inside the thighs.
        side_gate *= 1 - smooth(.18, .31, z) * (1 - smooth(.018, .062, ax)) * .78
        amount = region * side_gate * blend * (1 - tail)
        seed = np.array(leg.points[-1]) / METRES + np.array(ORIGIN)
        lower = limb_component(neighbors, points, seed, .207 if leg.hind else .194)
        full = lower * (1 - smooth(.155, .197 if leg.hind else .193, z))
        amount = full + (1 - full) * amount
        weights[upper] = amount * (1 - stifle)
        weights[middle] = amount * stifle * (1 - hock)
        weights[cannon] = amount * hock * (1 - foot)
        weights[hoof] = amount * hock * foot
        if not leg.hind:
            # Keep the wall and sole rigid. Blend across the coronet and MCP
            # joint, with the short pastern surface moving with its own bone.
            fetlock = z + .20 * (y + .343)
            distal = 1 - smooth(.041, .070, fetlock)
            weights[leg.names[3]] = weights[cannon] * distal
            weights[cannon] *= 1 - distal

    remaining = np.maximum(0, 1 - sum(weights.values()))
    # Separate head and neck along diagonals that follow the mane and jaw.
    neck = 1 - smooth(-.431, -.380, y - .43 * (z - .347))
    head = 1 - smooth(-.532, -.485, y - .43 * (z - .377))
    pelvis = smooth(-.221, -.116, y)
    chest = 1 - smooth(-.354, -.251, y)
    weights["Head"] = remaining * head
    weights["Neck"] = remaining * (1 - head) * neck
    trunk = remaining * (1 - head) * (1 - neck)
    weights["Pelvis"] = trunk * pelvis
    weights["Chest"] = trunk * chest
    weights["Barrel"] = trunk * (1 - pelvis - chest)

    # The fused source has common seam vertices at the tack. Share their rigid
    # transform exactly and ease the motion into the adjacent body surface.
    if len(locked):
        from mathutils.kdtree import KDTree
        tree = KDTree(len(locked))
        for i, point in enumerate(locked):
            tree.insert(point, i)
        tree.balance()
        fade = smooth(2e-6, .019, np.array([tree.find(point)[2] for point in points]))
        for name in weights:
            weights[name] *= fade
        weights["Root"] = 1 - fade

    names = list(weights)
    W = np.stack(list(weights.values()), axis=1)
    # Only relax the soft tissue. Rigid contacts, the soles, and the isolated
    # tail stay at their authored weights.
    stiffness = smooth(.146, .204, z) * (1 - smooth(.293, .357, z)) * (1 - tail)
    stiffness[W[:, names.index("Root")] > .999] = 0
    a, b = np.array([edge.vertices[:] for edge in obj.data.edges]).T
    first, second = np.r_[a, b], np.r_[b, a]
    degree = np.bincount(first, minlength=len(W)).clip(1)
    for _ in range(3):
        averaged = np.zeros_like(W)
        np.add.at(averaged, first, W[second])
        W += .43 * stiffness[:, None] * (averaged / degree[:, None] - W)
    top = np.argsort(W, axis=1)[:, -4:]
    groups = [obj.vertex_groups.new(name=name) for name in names]
    for i, selected in enumerate(top):
        values = W[i, selected]
        for j, w in zip(selected, values / sum(values)):
            if w > 1e-5:
                groups[j].add([i], float(w), "REPLACE")
    modifier = obj.modifiers.new("Draft skeleton", "ARMATURE")
    modifier.object = rig
    obj.parent = rig


def bend(start, end, a, b, direction):
    axis = (end - start).normalized()
    normal = (direction - direction.dot(axis) * axis).normalized()
    distance = (end - start).length
    along = (a * a - b * b + distance * distance) / (2 * distance)
    height = sqrt(max(0, a * a - along * along))
    return start + along * axis + height * normal


def set_span(bone, origin, end):
    rest = bone.bone.matrix_local.to_quaternion()
    direction = (bone.bone.tail_local - bone.bone.head_local).normalized()
    delta = direction.rotation_difference((end - origin).normalized())
    bone.matrix = Matrix.Translation(origin) @ (delta @ rest).to_matrix().to_4x4()


def hoof_target(leg, phase):
    stride = SPEED * FRAMES / FPS
    ground_travel = stride * DUTY
    release = 1
    if phase <= DUTY:
        forward = ground_travel / 2 - stride * phase
        lift = pitch = lateral = 0
    else:
        t = (phase - DUTY) / (1 - DUTY)
        # Hermite tangents match stance speed at toe-off and touchdown.
        eased = t * t * (3 - 2 * t)
        forward = ground_travel * (eased - .5) + stride * (1 - DUTY) * t * (1 - t) * (2 * t - 1)
        window = sin(pi * t) ** 2
        forward += .048 * window
        # Lift early, then reach low. The squared envelope joins the planted
        # sole with zero vertical and angular velocity at both contacts.
        lift_phase = t + .34 * t * (1 - t)
        lift = (.096 if leg.hind else .108) * sin(pi * lift_phase) ** 2
        pitch = radians(25 * (1 - t)) * sin(tau * t) * window
        lateral = (-1 if leg.suffix.endswith("L") else 1) * .009 * window
        if not leg.hind:
            # Roll onto the actual leading sole vertex before releasing the
            # toe into the original low swing trajectory.
            pitch += radians(18) * smooth(0, .15, t) * (1 - smooth(.15, .44, t))
            pitch += radians(48) * window
            release = smooth(.085, .23, t)
            lift *= release
            lateral *= release
    # Rotation is in Blender's source space. The definition of lift is the
    # lowest vertex of the actual scanned hoof, including its pitched toe.
    ankle = leg.points[-2]
    turn = Quaternion((1, 0, 0), pitch)
    offset = leg.bind_sole - np.array(ankle)
    min_height = min(offset[:, 1] * sin(pitch) + offset[:, 2] * cos(pitch))
    hoof_y = ankle.y - forward - (.017 if leg.hind else 0)
    if release < 1:
        toe = min((vertex for vertex in leg.bind_sole if vertex[2] == 0), key=lambda vertex: vertex[1])
        fixed_toe_y = toe[1] + stride * phase - ground_travel / 2
        roll_y = fixed_toe_y - (turn @ (Vector(toe) - ankle)).y
        hoof_y = (1 - release) * roll_y + release * hoof_y
        forward = ankle.y - hoof_y
    return Vector((ankle.x + lateral, hoof_y, lift - min_height)), turn, forward


def fore_fetlock_angle(phase):
    # Signed sagittal rotation from descending cannon to descending pastern.
    # Loaded extension peaks at 34% and swing flexion at 81% of each stride
    # (Hodson, Clayton and Lanovaz, Equine Vet J 2000, PMID 10952376).
    keys = ((0, 24), (.34, 57), (.59, 43), (.66, 6), (.81, -24), (1, 24))
    for (start, initial), (end, final) in zip(keys, keys[1:]):
        if phase <= end:
            return radians(initial + (final - initial) * smooth(start, end, phase))


def fore_carpus_angle(phase):
    # Keep the loaded carpus extended. Flex through breakover and peak at
    # 76% of the stride, then finish opening before the next strike.
    load = smooth(0, .10, phase) * (1 - smooth(.12, .28, phase))
    flex = smooth(.48, .76, phase) * (1 - smooth(.76, .974, phase))
    return radians(3 + 2 * load + 50 * flex)


def fore_joints(start, hoof, lengths, phase):
    upper, radius, cannon, pastern = lengths
    carpus = fore_carpus_angle(phase)
    fetlock = carpus - fore_fetlock_angle(phase)
    # Collapse the three angled segments to an elbow–coronet chord, solve
    # the elbow behind that limb axis, then recover the two distal hinges.
    across = cannon * sin(carpus) + pastern * sin(fetlock)
    down = radius + cannon * cos(carpus) + pastern * cos(fetlock)
    chord = sqrt(across * across + down * down)
    pole = Vector((0, 1, 0))
    elbow = bend(start, hoof, upper, chord, pole)
    lateral = (hoof - start).cross(pole).normalized()
    axis = (hoof - elbow).normalized()
    forearm = Quaternion(lateral, -atan2(across, down)) @ axis
    knee = elbow + radius * forearm
    fetlock_joint = knee + cannon * (Quaternion(lateral, carpus) @ forearm)
    return elbow, knee, fetlock_joint, (hoof - start).length / (upper + chord)


def pose_leg(rig, leg, phase):
    hoof, turn, forward = hoof_target(leg, phase)
    bones = rig.pose.bones
    upper, middle, cannon = (bones[name] for name in leg.names[:3])
    foot = bones[leg.names[-1]]
    rest = leg.points
    lengths = tuple((end - origin).length for origin, end in zip(rest[:-2], rest[1:-1]))
    reach = forward / (SPEED * FRAMES / FPS * DUTY / 2)
    start = upper.parent.matrix @ upper.parent.bone.matrix_local.inverted() @ rest[0]
    if leg.hind:
        a, b, c = lengths
        start.y -= .023 * METRES * reach
        start.z -= .008 * METRES
        axis = (hoof - start).normalized()
        distance = (hoof - start).length
        reach_limit = (a * a + distance * distance - (.989 * (b + c)) ** 2) / (2 * a * distance)
        bias = -min(radians(21), acos(float(np.clip(reach_limit, -1, 1))))
        upper_end = start + a * (Quaternion((1, 0, 0), bias) @ axis)
        joint = bend(upper_end, hoof, b, c, Vector((0, 1, 0)))
        fetlock = hoof
        extension = (hoof - upper_end).length / (b + c)
    else:
        swing = sin(pi * max(0, phase - DUTY) / (1 - DUTY)) ** 2
        start.y -= .185 * reach + .022 * swing
        start.z += .045 * swing - .045 - .012 * reach ** 2
        upper_end, joint, fetlock, extension = fore_joints(start, hoof, lengths, phase)
    set_span(upper, start, upper_end)
    bpy.context.view_layer.update()
    set_span(middle, upper_end, joint)
    bpy.context.view_layer.update()
    set_span(cannon, joint, fetlock)
    bpy.context.view_layer.update()
    if not leg.hind:
        set_span(bones[leg.names[3]], fetlock, hoof)
        bpy.context.view_layer.update()
    set_span(foot, hoof, hoof + turn @ (rest[-1] - rest[-2]))
    return extension


def animate(rig, legs):
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 0, FRAMES
    bones = rig.pose.bones
    barrel_rest = bones["Barrel"].bone.matrix_local.to_quaternion().inverted()
    last_rotation = {}
    max_extension = {leg.suffix: 0 for leg in legs}
    for frame in range(FRAMES + 1):
        t = frame % FRAMES / FRAMES
        beat = tau * t
        # Move the trunk over the loaded foreleg around mid-stance while
        # drawing the hips forward over the planted feet on each weight transfer.
        load = beat - .22
        shift = Vector((.026 * cos(load), -.022 * sin(2 * load), .011 * cos(2 * load + .6)))
        bones["Barrel"].location = barrel_rest @ shift
        for name, angle in (
            ("Barrel", .68 * sin(2 * load)),
            ("Chest", .64 * sin(2 * load + .8)),
            ("Pelvis", .94 * sin(2 * load - .5)),
            ("Neck", 2.75 * sin(2 * beat - 1.4)),
            ("Head", 1.16 * sin(2 * beat - 2.7)),
        ):
            local_axis = bones[name].bone.matrix_local.to_quaternion().inverted() @ Vector((1, 0, 0))
            bones[name].rotation_quaternion = Quaternion(local_axis, radians(angle))
        for name, amount, lag in (("Tail", 2, .7), ("TailTip", 3, 1.4)):
            local_axis = bones[name].bone.matrix_local.to_quaternion().inverted() @ Vector((0, 1, 0))
            bones[name].rotation_quaternion = Quaternion(local_axis, radians(amount * sin(beat - lag)))
        bpy.context.view_layer.update()
        for leg in legs:
            extension = pose_leg(rig, leg, (t - leg.phase) % 1)
            max_extension[leg.suffix] = max(max_extension[leg.suffix], extension)
        for bone in bones:
            if bone.name == "Root":
                continue
            q = bone.rotation_quaternion
            if bone.name in last_rotation:
                q.make_compatible(last_rotation[bone.name])
            last_rotation[bone.name] = q.copy()
            bone.keyframe_insert("location", frame=frame, group=bone.name)
            bone.keyframe_insert("rotation_quaternion", frame=frame, group=bone.name)
    print("Maximum two-link extension:", max_extension)
    action = rig.animation_data.action
    action.name = "Walk"
    for layer in action.layers:
        for strip in layer.strips:
            for channel in strip.channelbags:
                for curve in channel.fcurves:
                    for key in curve.keyframe_points:
                        key.interpolation = "LINEAR"
    scene.frame_set(0)


def anchor(name, source, parent=None, joint=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.empty_display_size = .055
    if joint:
        obj.parent = parent
        obj.parent_type = "BONE"
        obj.parent_bone = joint
        rest = parent.data.bones[joint]
        tail = rest.matrix_local @ Matrix.Translation((0, rest.length, 0))
        obj.matrix_parent_inverse = tail.inverted()
    else:
        obj.parent = parent
    obj.location = position(source)
    return obj


def seat_end_grain(wood):
    """Texture the sawn ends with curved growth rings and sampled cart wood."""
    atlas = wood.node_tree.nodes["Image Texture"].image
    atlas_width, atlas_height = atlas.size
    width, height = 256, 64
    # These coordinates lie wholly inside the same side-board island as the seat.
    x0, x1 = round(atlas_width * .116), round(atlas_width * .157)
    rows = np.linspace(.636, .649, height)
    columns = np.linspace(0, x1 - x0 - 1, width).astype(int)
    samples = []
    for v in rows:
        offset = (round(v * atlas_height) * atlas_width + x0) * 4
        row = np.array(atlas.pixels[offset:offset + (x1 - x0) * 4]).reshape(-1, 4)
        samples.append(row[columns, :3])
    y, z = np.meshgrid(np.linspace(0, 1, width), np.linspace(0, 1, height))
    radius = np.hypot(y - .43, (z + 1.9) * .26) + .009 * np.sin(17 * y + 2 * z)
    rings = (.5 + .5 * np.sin(tau * (22 * radius + .16 * np.sin(43 * radius)))) ** 6
    texture = np.ones((height, width, 4), dtype=np.float32)
    texture[:, :, :3] = np.clip(np.array(samples) * (.99 - .20 * rings[:, :, None]), 0, 1)
    image = bpy.data.images.new("Cart plank end grain", width=width, height=height, alpha=False)
    image.pixels.foreach_set(texture.ravel())
    image.pack()

    material = bpy.data.materials.new("Cart plank end grain")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = nodes["Principled BSDF"]
    shader.inputs["Roughness"].default_value = .88
    color = nodes.new("ShaderNodeTexImage")
    color.image = image
    material.node_tree.links.new(color.outputs["Color"], shader.inputs["Base Color"])
    return material


def build_seat_plank(cart, wood):
    # Each rail has a raised inner lip and an outward-rising bearing face.
    # These world-space sections follow their slight taper across the seat.
    # Rail stations are (forward X magnitude, aft X magnitude, underside Z).
    left = (
        (.589, .580, .8782), (.601, .592, .8930), (.6052, .5981, .8931),
        (.6060, .5991, .8712), (.6260, .6220, .8804), (.6285, .6245, .8832),
    )
    right = (
        (.583, .576, .8782), (.596, .589, .8932), (.5995, .5930, .8932),
        (.6003, .5940, .8708), (.6215, .6178, .8805), (.6242, .6205, .8832),
    )
    top = DRIVER_SEAT.z
    half_width = .135
    bevel = .003
    sections = (
        (-half_width, True), (-half_width + bevel, False),
        (half_width - bevel, False), (half_width, True),
    )
    vertices = []
    for dy, edge in sections:
        t = (dy + half_width) / (2 * half_width)
        left_end, right_end = [
            [(side * (fore + t * (aft - fore)), z) for fore, aft, z in rail]
            for side, rail in ((-1, left), (1, right))
        ]
        x_left, x_right = left_end[-1][0], right_end[-1][0]
        underside = left_end[::-1] + [(0, .8782)] + right_end
        upper = [(x_right, top - bevel), (x_right - bevel, top),
                 (x_left + bevel, top), (x_left, top - bevel)]
        profile = underside + upper
        # Clip the long edges into the end chamfers and lift the underside
        # slightly at the rim, leaving the bearing surface intact.
        if edge:
            profile = [(max(x_left + .0015, min(x, x_right - .0015)),
                        z + (.0012 if z < .900 else -.0025)) for x, z in profile]
        vertices.extend((x, DRIVER_SEAT.y + dy, z) for x, z in profile)

    faces = []
    count = len(profile)
    for ring in range(len(sections) - 1):
        start, end = ring * count, (ring + 1) * count
        for i in range(count):
            j = (i + 1) % count
            faces.append((start + i, end + i, end + j, start + j))
    faces.extend((tuple(range(count)), tuple(reversed(range(len(vertices) - count, len(vertices))))))
    mesh = bpy.data.meshes.new("CartSeatPlank")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    mesh.materials.append(wood)
    mesh.materials.append(seat_end_grain(wood))
    layer = mesh.uv_layers.new(name="UVMap")
    for face in mesh.polygons:
        end_grain = abs(face.normal.x) > .65 and abs(face.center.x) > .615
        face.material_index = int(end_grain)
        for corner in face.loop_indices:
            x, y, z = vertices[mesh.loops[corner].vertex_index]
            across = (y - DRIVER_SEAT.y + half_width) / (2 * half_width)
            along = (x + .629) / 1.254
            if end_grain:
                across = across if face.normal.x > 0 else 1 - across
                texcoord = (.025 + .95 * across, .06 + .88 * (z - .870) / .046)
            elif abs(face.normal.y) > .65:
                # A narrow strip of the cart's inside side-board island.
                texcoord = (.040 + .207 * along, .640 + .16 * (z - .870))
            else:
                # Turn the same inside side-board grain across the wagon.
                texcoord = (.040 + .207 * along, .626 + .043 * across)
            layer.uv[corner].vector = texcoord

    obj = bpy.data.objects.new(mesh.name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = cart


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE))
    source_obj, = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    mesh = source_obj.data
    source = np.array([source_obj.matrix_world @ vertex.co for vertex in mesh.vertices])
    normals = np.array([source_obj.matrix_world.to_3x3() @ vertex.normal for vertex in mesh.vertices])
    triangles = np.array([polygon.vertices[:] for polygon in mesh.polygons])
    uv = np.array([layer.vector[:] for layer in mesh.uv_layers.active.uv]).reshape(-1, 3, 2)
    material = mesh.materials[0]
    labels = classify(source[triangles].mean(axis=1))
    separate_tack(source, triangles, labels)
    if "--diagnostic" in sys.argv:
        SCRATCH.mkdir(parents=True, exist_ok=True)
        np.savez(SCRATCH / "partition.npz", source=source, triangles=triangles, labels=labels)
    rims, canonical = cut_rims(source, triangles, labels)
    cart_source, cart_normals, cart_faces, cart_uv = seal_rims(
        source, normals, triangles, uv, labels == 1,
        [edge for i in (-1, 2, 3, 4, 5) for edge in rims[1, i]], canonical,
    )
    for i, wheel in enumerate(WHEELS, 2):
        edge = rims[i, 1]
        wheel_source = source.copy()
        ring_ids = np.unique([canonical[triangles[fi, [a, b]]] for fi, a, b in edge])
        wheel_source[np.isin(canonical, ring_ids), 0] = wheel.side * .1515
        wheel_data = seal_rims(wheel_source, normals, triangles, uv, labels == i,
                               edge, canonical, shrink_x=wheel.side * .1515)
        wheel_obj = build_wheel(wheel, *wheel_data, material)
        wheel_obj.location.y += SHAFT_EXTENSION
        fi, j, _ = edge[len(edge) // 2]
        cart_source, cart_normals, cart_faces, cart_uv = axle_join(
            wheel, cart_source, cart_normals, cart_faces, cart_uv, uv[fi, j],
        )
    cart_source, cart_normals = stretch_shafts(cart_source, cart_normals)
    cart, _ = build_mesh("CartChassis", (cart_source - np.array(ORIGIN)) * METRES, cart_normals,
                         cart_faces, cart_uv, material)
    horse_source, horse_normals, horse_faces, horse_uv = seal_rims(
        source, normals, triangles, uv, labels == 0, rims[0, -1], canonical,
    )
    corrected, horse_normals, legs = correct_hooves(horse_source, horse_normals, horse_faces)
    world = (corrected - np.array(ORIGIN)) * METRES
    horse, source_indices = build_mesh("DraftHorse", world, horse_normals, horse_faces, horse_uv, material)
    rigid_points = np.unique(np.round(source[triangles[labels == 1].flatten()], 6), axis=0)
    locked = np.intersect1d(
        np.ascontiguousarray(np.round(horse_source[source_indices], 6), dtype=np.float32).view("V12").ravel(),
        np.ascontiguousarray(rigid_points, dtype=np.float32).view("V12").ravel(),
        return_indices=True,
    )[1]
    rig = make_rig(legs)
    weight_horse(horse, rig, horse_source[source_indices], legs, horse_source[source_indices[locked]])
    animate(rig, legs)
    build_seat_plank(cart, material)
    anchor("DriverSeat", DRIVER_SEAT / METRES + ORIGIN, cart)
    anchor("BitL", (-.023, -.564, .341), rig, "Head")
    anchor("BitR", (.022, -.564, .341), rig, "Head")
    bpy.data.objects.remove(source_obj, do_unlink=True)
    if "--diagnostic" in sys.argv:
        bpy.ops.wm.save_as_mainfile(filepath=str(SCRATCH / "cart.blend"))
    bpy.ops.export_scene.gltf(
        filepath=str(OUTPUT), export_format="GLB", export_extras=True,
        export_animations=True, export_animation_mode="ACTIONS", export_force_sampling=False,
        export_frame_range=True, export_anim_slide_to_zero=True,
    )


if __name__ == "__main__":
    main()
