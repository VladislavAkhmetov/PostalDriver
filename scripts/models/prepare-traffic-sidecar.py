"""Bake the traffic Ural from the repaired playtest 37 GLB and the standard man.

Run with Blender, for example:
    blender -b --factory-startup --python-exit-code 1 -P scripts/models/prepare-traffic-sidecar.py
"""
import json
import math
from pathlib import Path
import struct
from tempfile import TemporaryDirectory

import bpy
from mathutils import Matrix, Quaternion, Vector
import numpy as np


ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / 'public/models/residents'
SOURCE = MODELS / 'sidecar.glb'
OUTPUT = MODELS / 'traffic-sidecar.glb'
# Centre the measured footprint on the traffic collider. The source floor is already zero.
ORIGIN = np.array([(-1.0278327 + .8984243) / 2, 0, (-1.0717211 + 1.3782789) / 2])
RADIUS = .35815
WHEELS = (
    ('Wheel_Rear', (.502, RADIUS, -.59)),
    ('Wheel_Front', (.502, RADIUS, 1.003)),
    ('Wheel_Sidecar', (-.91277, RADIUS, -.01858)),
)
SEAT = (.502, .955, -.230)
GRIPS = ((.182, 1.145, .473), (.852, 1.154, .428))
PEG_TOPS = ((.292, .331, .015), (.744, .310, -.011))


def read_glb(path):
    data = path.read_bytes()
    size = struct.unpack_from('<I', data, 12)[0]
    return json.loads(data[20:20 + size]), data[28 + size:]


def write_glb(path, doc, binary):
    doc['buffers'] = [{'byteLength': len(binary)}]
    encoded = json.dumps(doc, separators=(',', ':')).encode()
    encoded += b' ' * (-len(encoded) % 4)
    binary += b'\0' * (-len(binary) % 4)
    path.write_bytes(
        struct.pack('<4sII', b'glTF', 2, 28 + len(encoded) + len(binary)) +
        struct.pack('<I4s', len(encoded), b'JSON') + encoded +
        struct.pack('<I4s', len(binary), b'BIN\0') + binary
    )


def accessor(doc, binary, index):
    item = doc['accessors'][index]
    view = doc['bufferViews'][item['bufferView']]
    dtype = {5120: 'i1', 5123: '<u2', 5126: '<f4'}[item['componentType']]
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[item['type']]
    return np.ndarray(
        (item['count'], width), dtype=dtype, buffer=binary,
        offset=view.get('byteOffset', 0) + item.get('byteOffset', 0),
        strides=(view.get('byteStride', np.dtype(dtype).itemsize * width), np.dtype(dtype).itemsize),
    )


def put(doc, binary, data, **view):
    binary.extend(b'\0' * (-len(binary) % 4))
    offset = len(binary)
    binary.extend(data)
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(data), **view})
    return len(doc['bufferViews']) - 1


def put_accessor(doc, binary, data, kind, component, target, **properties):
    stride = {'byteStride': 4} if component == 5120 else {}
    view = put(doc, binary, data.tobytes(), target=target, **stride)
    doc['accessors'].append({
        'bufferView': view, 'componentType': component, 'count': data.size if kind == 'SCALAR' else len(data),
        'type': kind, **properties,
    })
    return len(doc['accessors']) - 1


def add_part(doc, binary, name, source, faces, offset, pivot=None):
    points, normals, uv = source
    used, remap = np.unique(faces, return_inverse=True)
    pos = (points[used] - offset).astype('<f4')
    norm = np.zeros((len(used), 4), np.int8)
    norm[:, :3] = normals[used]
    attributes = {
        'POSITION': put_accessor(doc, binary, pos, 'VEC3', 5126, 34962,
                                 min=pos.min(0).tolist(), max=pos.max(0).tolist()),
        'NORMAL': put_accessor(doc, binary, norm, 'VEC3', 5120, 34962, normalized=True),
        'TEXCOORD_0': put_accessor(doc, binary, uv[used], 'VEC2', 5123, 34962, normalized=True),
    }
    indices = put_accessor(doc, binary, remap.astype('<u2'), 'SCALAR', 5123, 34963)
    node = {'name': name, 'mesh': len(doc['meshes'])}
    if pivot is not None:
        node.update(translation=(np.asarray(pivot) - ORIGIN).tolist(), extras={'radius': RADIUS})
    doc['nodes'].append(node)
    doc['meshes'].append({'name': name, 'primitives': [{
        'attributes': attributes, 'indices': indices, 'material': 0,
    }]})


def unpack_parts(doc, binary):
    for mesh in doc['meshes']:
        primitive, = mesh['primitives']
        attributes = primitive['attributes']
        yield (
            tuple(accessor(doc, binary, attributes[key]) for key in ('POSITION', 'NORMAL', 'TEXCOORD_0')),
            accessor(doc, binary, primitive['indices']).reshape(-1, 3),
        )


def motorcycle():
    src, data = read_glb(SOURCE)
    (body, faces), (fender, fender_faces), (repaired, repaired_faces) = unpack_parts(src, data)
    doc = {key: src[key] for key in ('asset', 'extensionsUsed', 'extensionsRequired', 'materials',
                                      'textures', 'images', 'samplers') if key in src}
    doc.update(bufferViews=[], accessors=[], meshes=[], nodes=[], scene=0)
    binary = bytearray()
    for image in doc['images']:
        view = src['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        image['bufferView'] = put(doc, binary, data[start:start + view['byteLength']])

    # The last 64 triangles are the stationary axle stub built in prepare-sidecar.py.
    tire, axle = repaired_faces[:-64], repaired_faces[-64:]
    centers = body[0][faces].mean(1)
    rolling = np.zeros(len(faces), dtype=bool)
    for _, (x, y, z) in WHEELS[:2]:
        radial = np.linalg.norm(centers[:, 1:] - [y, z], axis=1)
        # The brake housings and fork/swingarm sit outboard of the tire and spokes.
        outer_tread = (centers[:, 1] < .51) | (abs(centers[:, 2] - z) > .29)
        rolling |= (abs(centers[:, 0] - x) < .086) & (radial < np.where(outer_tread, .389, .373))
    add_part(doc, binary, 'Motorcycle and sidecar body', body, faces[~rolling], ORIGIN)
    add_part(doc, binary, 'Original sidecar fender', fender, fender_faces, ORIGIN)
    add_part(doc, binary, 'Fixed sidecar axle', repaired, axle, ORIGIN)
    # Reuse the repaired, full-round wheel for all three interchangeable Ural road wheels.
    name, pivot = WHEELS[2]
    add_part(doc, binary, name, repaired, tire, pivot, pivot)
    for name, pivot in WHEELS[:2]:
        doc['nodes'].append({**doc['nodes'][-1], 'name': name, 'translation': (pivot - ORIGIN).tolist()})
    return doc, binary


def gl(vector):
    """Convert glTF's +Z forward/Y up to Blender's -Y forward/Z up."""
    x, y, z = vector
    return Vector((x, -z, y))


def update():
    bpy.context.view_layer.update()


def pose_driver():
    bpy.ops.import_scene.gltf(filepath=str(ROOT / 'src/assets/people/man.glb'))
    mesh = bpy.data.objects['BaseHuman']
    rig = bpy.data.objects['HumanArmature']
    rig.animation_data_clear()
    bones = rig.pose.bones
    for bone in bones:
        bone.matrix_basis = Matrix.Identity(4)
    # Use the same 1.78 m scale as the standard game resident.
    rig.scale *= 1.78 / 4.844611138
    update()

    def frame(name):
        return rig.matrix_world @ bones[name].matrix

    def place(name, transform):
        bones[name].matrix = rig.matrix_world.inverted() @ transform
        update()

    def rotate(name, rotation):
        transform = frame(name)
        translation = transform.translation
        transform = rotation.to_matrix().to_4x4() @ transform
        transform.translation = translation
        place(name, transform)

    stand = {bone.name: frame(bone.name) for bone in bones}
    body = stand['Body'].copy()
    body.translation += gl(SEAT) + gl((0, .018, 0)) - (stand['UpperLeg.L'].translation + stand['UpperLeg.R'].translation) / 2
    place('Body', body)

    # Lean at the waist, then bring the head back upright and aimed along the road.
    rotate('Hips', Quaternion((1, 0, 0), .35))
    rotate('Abdomen', Quaternion((1, 0, 0), .18))
    rotate('Head', Quaternion((1, 0, 0), -.53))

    def aim(bone, rest_joint, target, ref_axis, ref_direction):
        transform = frame(bone)
        direction = (target - transform.translation).normalized()
        current = transform.to_3x3() @ (stand[bone].inverted() @ rest_joint)
        rotation = current.rotation_difference(direction)
        # Align the limb twist against a second direction so elbows/knees hinge naturally.
        def in_plane(vector):
            return (vector - direction * vector.dot(direction)).normalized()
        reference = in_plane(rotation @ (transform.to_3x3() @ ref_axis))
        wanted = in_plane(ref_direction)
        twist = math.atan2(direction.dot(reference.cross(wanted)), reference.dot(wanted))
        rotate(bone, Quaternion(direction, twist) @ rotation)

    def bend(root, middle, end, target, pole, rest_side, side_direction):
        start = frame(root).translation
        joint = stand[middle].translation
        a = (joint - stand[root].translation).length
        b = (end - joint).length
        reach = target - start
        d = reach.length
        if not abs(a - b) < d < a + b:
            raise ValueError(f'{root}: {d:.3f} m target outside {a + b:.3f} m reach')
        along = reach / d
        across = (pole - along * along.dot(pole)).normalized()
        span = (a*a - b*b + d*d) / (2*d)
        elbow = start + along * span + across * math.sqrt(a*a - span*span)
        aim(root, joint, elbow, stand[root].to_3x3().inverted() @ rest_side, side_direction)
        aim(middle, end, target, stand[middle].to_3x3().inverted() @ rest_side, side_direction)

    for side, grip_point, peg_point in zip(('R', 'L'), GRIPS, PEG_TOPS):
        sign = -1 if side == 'R' else 1
        upper, lower, foot = (f'{part}.{side}' for part in ('UpperLeg', 'LowerLeg', 'Foot'))
        ankle = gl(peg_point) + gl((0, .019, -.059))
        outward = Vector((sign, 0, 0))
        bend(upper, lower, stand[foot].translation, ankle, gl((sign*.35, 0, 1)), outward, outward)
        transform = stand[foot].copy()
        transform.translation = ankle
        place(foot, transform)

        upper, lower, palm, knuckles, fingers = (f'{part}.{side}' for part in
            ('UpperArm', 'LowerArm', 'Palm', 'MiddleHand', 'Fingers'))
        grip = gl(grip_point)
        wrist = grip + gl((sign*.008, .031, -.060))
        bend(upper, lower, stand[palm].translation, wrist, gl((sign*.75, -1, -.05)),
             gl((0, 0, -1)), outward)
        hand = stand[palm] @ Matrix.Scale(.84, 4)
        hand.translation = wrist
        place(palm, hand)
        aim(palm, stand[knuckles].translation, grip + gl((0, .026, 0)),
            stand[palm].to_3x3().inverted() @ gl((0, 1, 0)), gl((0, 1, 0)))
        rotate(knuckles, Quaternion((1, 0, 0), 1.39))
        rotate(fingers, Quaternion((1, 0, 0), 1.32))

    # Give the standard resident's shorts matching trouser legs for the rider.
    skin, pants, socks, shoes = (mesh.data.materials.find(name) for name in ('Skin', 'Pants', 'Socks', 'Eyes'))
    for polygon in mesh.data.polygons:
        if polygon.material_index == skin and (mesh.matrix_world @ polygon.center).z < .69:
            polygon.material_index = pants
        elif polygon.material_index == socks:
            polygon.material_index = shoes
    depsgraph = bpy.context.evaluated_depsgraph_get()
    baked = bpy.data.meshes.new_from_object(mesh.evaluated_get(depsgraph))
    baked.transform(Matrix.Translation(-gl(ORIGIN)) @ mesh.matrix_world)
    rider = bpy.data.objects.new('Rider', baked)
    bpy.context.collection.objects.link(rider)
    for material in baked.materials:
        material.metallic = 0
        material.roughness = .87
        shader = material.node_tree.nodes.get('Principled BSDF')
        shader.inputs['Metallic'].default_value = 0
        shader.inputs['Roughness'].default_value = .87
    # Head coordinates in bind pose, transformed by the final, upright head bone.
    head = frame('Head') @ stand['Head'].inverted()
    return rider, head @ gl((0, 1.663, -.035)) - gl(ORIGIN)


def helmet(center):
    def material(name, color, roughness):
        mat = bpy.data.materials.new(name)
        if mat.node_tree is None:
            mat.use_nodes = True
        shader = mat.node_tree.nodes.get('Principled BSDF')
        shader.inputs['Base Color'].default_value = (*color, 1)
        shader.inputs['Roughness'].default_value = roughness
        return mat

    shell = material('Ivory painted shell', (.55, .48, .32), .56)
    rim = material('Black edge binding', (.018, .015, .012), .82)
    leather = material('Brown leather', (.075, .041, .024), .93)
    steel = material('Fastener', (.29, .25, .19), .53)
    vertices, faces, slots = [], [], []
    steps = 28

    def surface(rings, index):
        start = len(vertices)
        for ring in rings:
            vertices.extend(ring)
        width = len(rings[0])
        for row in range(len(rings) - 1):
            low, high = start + row * width, start + (row + 1) * width
            for i in range(width):
                j = (i + 1) % width
                faces.append((low+i, high+i, high+j, low+j))
                slots.append(index)

    def contour(radius, height, padding=0):
        for i in range(steps):
            theta = i * math.tau / steps
            c, s = math.cos(theta), math.sin(theta)
            # The brow leaves the face open. The back drops over the nape.
            yield (.116 + padding)*radius*c, height + .021*s*radius, (.153 + padding)*radius*s

    surface([list(contour(math.cos(a), .148*math.sin(a))) for a in
             (i * math.pi / 16 for i in range(8))], 0)
    apex = len(vertices)
    vertices.append((0, .148, 0))
    for i in range(steps):
        faces.append((apex - steps + i, apex, apex - steps + (i + 1) % steps))
        slots.append(0)
    surface([list(contour(1, -.012, .001)), list(contour(1, -.010, .005)),
             list(contour(1, .000, .004)), list(contour(1, .004))], 1)

    # Ear covers taper toward the jaw. Below them a narrow strap wraps under the chin.
    for sign in (-1, 1):
        start = len(vertices)
        vertices.extend([(sign*x, y, z + .024) for x, y, z in [
            (.096, -.023, -.057), (.113, -.011, -.027), (.105, -.005, .039),
            (.107, -.050, .035), (.083, -.108, .024), (.064, -.127, .008),
            (.080, -.107, -.047), (.103, -.060, -.058), (.113, -.053, -.013),
        ]])
        for i in range(8):
            indices = (start + 8, start + i, start + (i+1) % 8)
            faces.append(indices if sign < 0 else indices[::-1])
            slots.append(2)

    strap = [(-.078, -.107, .021), (-.060, -.147, .045), (-.028, -.159, .053),
             (.031, -.158, .053), (.067, -.144, .041), (.083, -.105, .021)]
    for (x, y, z), (xx, yy, zz) in zip(strap, strap[1:]):
        start = len(vertices)
        vertices.extend([(x, y, z), (xx, yy, zz), (xx, yy + .013, zz + .004), (x, y + .013, z + .004)])
        faces.append(tuple(range(start, start+4)))
        slots.append(2)
    start = len(vertices)
    vertices.extend([(.063, -.145, .044), (.078, -.127, .036), (.080, -.129, .020), (.069, -.150, .038)])
    faces.append(tuple(range(start, start+4)))
    slots.append(3)

    mesh = bpy.data.meshes.new('Open-face helmet')
    mesh.from_pydata([center + gl(p) for p in vertices], [], faces)
    mesh.update()
    for mat in (shell, rim, leather, steel):
        mesh.materials.append(mat)
    for polygon, slot in zip(mesh.polygons, slots):
        polygon.material_index = slot
        polygon.use_smooth = slot < 2
    obj = bpy.data.objects.new('Helmet', mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def append_rider(doc, binary, path):
    src, data = read_glb(path)
    offset = {key: len(doc[key]) for key in ('bufferViews', 'accessors', 'materials', 'meshes')}
    binary.extend(b'\0' * (-len(binary) % 4))
    start = len(binary)
    binary.extend(data)
    for view in src['bufferViews']:
        view['byteOffset'] = start + view.get('byteOffset', 0)
    for item in src['accessors']:
        item['bufferView'] += offset['bufferViews']
    for mesh in src['meshes']:
        for primitive in mesh['primitives']:
            primitive['indices'] += offset['accessors']
            primitive['attributes'] = {key: value + offset['accessors']
                                       for key, value in primitive['attributes'].items()}
            primitive['material'] += offset['materials']
    for node in src['nodes']:
        node['mesh'] += offset['meshes']
    for key in (*offset, 'nodes'):
        doc[key].extend(src[key])


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    doc, binary = motorcycle()
    rider, center = pose_driver()
    cap = helmet(center)
    bpy.ops.object.select_all(action='DESELECT')
    rider.select_set(True)
    cap.select_set(True)
    with TemporaryDirectory(prefix='traffic-ural-') as tmp:
        path = Path(tmp) / 'rider.glb'
        bpy.ops.export_scene.gltf(filepath=str(path), use_selection=True, export_animations=False)
        append_rider(doc, binary, path)
    doc['scenes'] = [{'nodes': list(range(len(doc['nodes'])))}]
    write_glb(OUTPUT, doc, binary)
    print(f'{OUTPUT.name}: {OUTPUT.stat().st_size:,} bytes')


if __name__ == '__main__':
    main()
