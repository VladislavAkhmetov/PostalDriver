"""Build public/horses/rider.glb from the original textured mounted mesh.

Run from any directory with Blender:
  Blender -b -t 6 --python-exit-code 1 --python scripts/horses/rider.py
"""
from math import atan2, cos, pi, radians, sin, sqrt
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector


REPO = Path(__file__).resolve().parents[2]
SOURCE = REPO / ".ai-work/source/vsadnik.glb"
OUTPUT = REPO / "public/horses/rider.glb"
METRES = 2.45
DURATION = 1.20
SPEED = 1.35
DUTY = 0.625
FPS = 480
STEPS = round(DURATION * FPS)
ACROSS = Vector((1, 0, 0))
TOE_ROLL = .39
HEEL_ROLL = -.12
FORE_HOOF_TOP = .050

# Surveyed mesh coordinates: lateral, forward, height before scaling.
FORE = {
    "Scapula": (.046, .107, .566),
    "ForeHumerus": (.064, .242, .478),
    "ForeUpper": (.064, .170, .435),
    "ForeCannon": (.056, .154, .226),
    "ForePastern": (.053, .140, .079),
    "ForeHoof": (.053, .168, .052),
    "contact": (.054, .182, 0),
}
HIND = {
    "HindThigh": (.052, -.317, .496),
    "HindGaskin": (.066, -.269, .335),
    "HindCannon": (.058, -.350, .218),
    "HindHoof": (.061, -.357, .081),
    "contact": (.066, -.323, 0),
}
LEGS = (
    ("Hind", "L", 1, 0, HIND),
    ("Fore", "L", 1, .25, FORE),
    ("Hind", "R", -1, .50, HIND),
    ("Fore", "R", -1, .75, FORE),
)


def smooth(a, b, value):
    t = np.clip((value - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def ease(a, b, value):
    t = min(1, max(0, (value - a) / (b - a)))
    return t ** 3 * (10 + t * (-15 + 6 * t))


def point(x, s, h):
    """Blender's -Y becomes glTF's +Z; Blender's +Z becomes glTF's +Y."""
    return METRES * Vector((x, -s, h))


def leg_mask(x, s, h, fore, sign):
    # Distinct legs below the belly share the chest and rump higher up.
    width = .014 + .056 * smooth(.274, .470, h)
    if fore:
        # The breastbone between the forelegs stays on Body. Each shoulder
        # fades independently into it so opposing legs cannot pull its skin.
        lateral = smooth(0, .020 + .070 * smooth(.266, .432, h), sign * x)
        flank = smooth(.050, .084, np.abs(x))
        lower = smooth(.094, .119, s)
        upper = smooth(.073 + .039 * flank, .155 + .034 * flank, s)
        attachment = smooth(.310, .416, h)
        return lateral * (lower * (1 - attachment) + upper * attachment)
    # The tail drops between and behind the gaskins.
    lateral = smooth(-width, width, sign * x)
    rump = smooth(.371, .491, h)
    toward_belly = 1 - smooth(-.212 - .023 * rump, -.150 - .025 * rump, s)
    return lateral * toward_belly * smooth(-.401, -.380, s)


def import_and_align():
    bpy.ops.import_scene.gltf(filepath=str(SOURCE), merge_vertices=True)
    mesh = next(obj for obj in bpy.context.scene.objects if obj.type == "MESH")
    mesh.name = "Mounted horse"
    world = np.array([tuple(mesh.matrix_world @ v.co) for v in mesh.data.vertices])
    mesh.matrix_world = Matrix.Identity(4)
    x, s, h = -world[:, 1], -world[:, 0], world[:, 2]
    # Work from each sole separately. The fore pair sits 11 mm higher in the
    # supplied mesh. The slight lateral offset differs per limb and height.
    center = -.0008
    x = x - center
    rest = np.column_stack((x, s, h))
    toes = {}
    for kind, side, sign, _, guide in LEGS:
        fore = kind == "Fore"
        select = (sign * x > .016) & ((s > .1) if fore else ((s < -.26) & (s > -.39)))
        sole = select & (h < .026)
        floor = h[sole].min()
        low = select & (h < .169)
        # Measure the lateral center of the fetlock and the hoof independently
        # to avoid translating the horse, rider and tack along with a leg.
        sole_center = (x[sole].min() + x[sole].max()) / 2
        ankle = low & (h > .067) & (h < .092)
        ankle_center = (x[ankle].min() + x[ankle].max()) / 2
        fetlock_x = guide["ForePastern" if fore else "HindHoof"][0]
        name = f"{kind}Hoof.{side}"
        correction = np.interp(h, [0, .045, .08, .16],
                               [sign * guide["contact"][0] - sole_center,
                                sign * guide["contact"][0] - sole_center,
                                sign * fetlock_x - ankle_center, 0])
        influence = leg_mask(x, s, h, fore, sign) * (1 - smooth(.070, .285, h))
        # Sole correction must be uniform across the rigid hoof.
        influence[select & (h < .070)] = 1
        forward_min, forward_max = s[sole].min(), s[sole].max()
        forward_delta = guide["contact"][1] - (forward_min + forward_max) / 2
        rest[:, 0] += correction * influence
        rest[:, 1] += forward_delta * influence
        rest[:, 2] -= floor * influence
        # Whole rigid hoof, including the heel bevel, for swing clearance.
        if fore:
            height = rest[:, 2]
            # Move the rounded fetlock palmar while retaining the scanned
            # coronet and sole profile. Fade into the straight cannon above it.
            fetlock = smooth(.050, .076, height) * (1 - smooth(.081, .127, height))
            rest[select, 1] -= .005 * fetlock[select]
            toes[name] = np.where(select & (height <= FORE_HOOF_TOP))[0]
        else:
            toes[name] = np.where(select & (h < .055))[0]
    coordinates = rest * np.array([METRES, -METRES, METRES])
    mesh.data.vertices.foreach_set("co", coordinates.astype("f").ravel())
    mesh.data.update()
    return mesh, rest, {name: coordinates[indices] for name, indices in toes.items()}


def make_rig():
    data = bpy.data.armatures.new("Mounted horse skeleton")
    rig = bpy.data.objects.new("HorseRig", data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")

    def add(name, head, tail, parent=None, deform=True):
        bone = data.edit_bones.new(name)
        bone.head, bone.tail = head, tail
        bone.use_deform = deform
        if parent:
            bone.parent = data.edit_bones[parent]
            bone.use_connect = (bone.head - bone.parent.tail).length < 1e-5
        return bone

    add("Root", point(0, 0, 0), point(0, 0, .12), deform=False)
    add("Body", point(0, -.08, .47), point(0, .142, .525), "Root")
    add("Neck", point(0, .142, .525), point(0, .345, .738), "Body")
    add("Head", point(0, .345, .738), point(0, .435, .605), "Neck")
    add("Croup", point(0, -.168, .517), point(0, -.351, .555), "Body")
    add("TailBase", point(0, -.351, .555), point(0, -.420, .424), "Croup")
    add("TailTip", point(0, -.420, .424), point(0, -.471, .223), "TailBase")
    add("RiderSeat", point(0, -.022, .590), point(0, -.021, .703), "Body")
    add("RiderChest", point(0, -.021, .703), point(0, -.022, .935), "RiderSeat")

    paths = {}
    contacts = {}
    for kind, side, sign, _, guide in LEGS:
        key = kind, side
        joints = [point(sign * x, s, h) for x, s, h in guide.values()]
        names = [f"{name}.{side}" for name in guide if name != "contact"]
        parent = "Body" if kind == "Fore" else "Croup"
        for name, head, tail in zip(names, joints, joints[1:]):
            add(name, head, tail, parent)
            parent = name
        paths[key] = names
        contacts[key] = joints[-1]

    bpy.ops.object.mode_set(mode="OBJECT")
    return rig, paths, contacts


def bind(mesh, rig, coordinates):
    x, s, h = coordinates.T
    weights = {"Body": np.ones(len(x))}

    def blend(name, amount, parent="Body"):
        weights[parent] -= amount
        weights[name] = amount

    # Soft transitions along horse anatomy, with full rigid weights across
    # each hoof and explicit spatial separation from the saddle and boots.
    for kind, side, sign, _, _ in LEGS:
        fore = kind == "Fore"
        mask = leg_mask(x, s, h, fore, sign)
        mask[(sign * x > .015) & (h < .13)
             & ((s > .10) if fore else ((s < -.25) & (s > -.39)))] = 1
        if fore:
            # Anchor the breastbone and the skin behind the arm while the
            # shoulder glides. The medial chest spans both front legs.
            chest_front = smooth(.171, .258, s)
            chest_back = 1 - smooth(.095, .175, s)
            mask *= 1 - .94 * np.maximum(chest_front, chest_back) * smooth(.317, .415, h)
            chain = (("Scapula", .326, .528), ("ForeHumerus", .382, .464),
                     ("ForeUpper", .230, .385),
                     ("ForeCannon", .192, .259), ("ForePastern", .065, .112),
                     ("ForeHoof", FORE_HOOF_TOP, .071))
        else:
            chain = (("HindThigh", .315, .513), ("HindGaskin", .305, .379),
                     ("HindCannon", .186, .251), ("HindHoof", .055, .106))
        parent = "Body"
        for joint, full, zero in chain:
            # A cumulative window passes strength toward the next joint.
            amount = mask * (1 - smooth(full, zero, h))
            name = f"{joint}.{side}"
            blend(name, amount, parent)
            parent = name

    rider = (1 - smooth(.105, .147, s)) * smooth(.613, .687, h)
    blend("RiderSeat", rider)
    blend("RiderChest", rider * smooth(.674, .805, h), "RiderSeat")

    croup = (1 - smooth(-.299, -.161, s)) * smooth(.356, .489, h)
    blend("Croup", croup * np.maximum(0, weights["Body"]))
    tail_front = -.405 + .055 * smooth(.381, .537, h)
    tail = (1 - smooth(.023, .044, np.abs(x))) * (
        1 - smooth(tail_front - .022, tail_front + .008, s))
    tail *= smooth(.185, .209, h) * (1 - smooth(.528, .565, h))
    tail_on_croup = np.minimum(tail, weights["Croup"])
    weights["Croup"] -= tail_on_croup
    weights["Body"] -= tail - tail_on_croup
    weights["TailBase"] = tail
    blend("TailTip", tail * (1 - smooth(.350, .474, h)), "TailBase")

    front = smooth(.107, .218, s)
    neck = front * smooth(.474, .591, h)
    head = smooth(.277, .386, s) * smooth(.590, .684, h)
    muzzle = smooth(.360, .416, s) * smooth(.528, .562, h)
    head = np.maximum(head, muzzle)
    neck = np.maximum(neck, head)
    # Body, flank, tack and rider can meet on the fused source mesh.
    neck = np.minimum(neck, np.maximum(0, weights["Body"]))
    blend("Neck", neck)
    blend("Head", np.minimum(head, neck), "Neck")

    # The rein span interpolates between the rider's grip and the bit;
    # skin on the intervening neck uses the horse's own articulation.
    samples = [.076, .09, .10, .15, .20, .25, .30, .35, .39, .425]
    rein_x = np.interp(s, samples, [.077, .076, .076, .077, .075, .069, .059, .048, .039, .036])
    rein_h = np.interp(s, samples, [.648, .626, .613, .592, .579, .569, .568, .578, .590, .615])
    rein_dist = np.hypot(np.abs(x) - rein_x, h - rein_h)
    rein = (1 - smooth(.008, .015, rein_dist)) * smooth(.074, .096, s)
    rein *= 1 - smooth(.411, .432, s)
    follow_bit = smooth(.095, .422, s)
    for weight in weights.values():
        weight *= 1 - rein
    weights["RiderSeat"] += rein * (1 - follow_bit)
    weights["Head"] += rein * follow_bit

    names = list(weights)
    values = np.column_stack([weights[name] for name in names])
    values = np.maximum(values, 0)
    # Keep up to four normalized influences per vertex for glTF.
    keep = np.argsort(values, axis=1)[:, -4:]
    top = np.take_along_axis(values, keep, axis=1)
    top[top < .0005] = 0
    top /= top.sum(axis=1, keepdims=True)
    groups = [mesh.vertex_groups.new(name=name) for name in names]
    for row in range(len(x)):
        for index, weight in zip(keep[row], top[row]):
            if weight:
                groups[index].add([row], float(weight), "REPLACE")
    mesh.parent = rig
    modifier = mesh.modifiers.new("Horse skin", "ARMATURE")
    modifier.object = rig


def solve_hinge(start, end, first, second):
    link = end - start
    length = link.length
    direction = link / length
    pole = Vector((0, 1, 0))
    pole = (pole - pole.dot(direction) * direction).normalized()
    along = (first * first - second * second + length * length) / (2 * length)
    bend = sqrt(max(0, first * first - along * along))
    return start + along * direction + bend * pole


def softened_drop(gap, softness=.014):
    if gap <= -softness:
        return gap
    if gap >= softness:
        return 0
    return -(softness - gap) ** 2 / (4 * softness)


def fore_angles(phase):
    # Positive opens the pastern forward relative to the cannon. Use the
    # forelimb's own strike as phase zero (Hodson et al., PMID 10952376).
    if phase <= DUTY:
        return .25 + .86 * ease(0, .34, phase) - .24 * ease(.34, DUTY, phase), 0
    bend = .87 - 1.24 * ease(DUTY, .81, phase) + .62 * ease(.81, 1, phase)
    toe_down = .96 * ease(DUTY, .80, phase) * (1 - ease(.81, .974, phase))
    return bend, toe_down


def carpus_flexion(phase):
    # Stay open through weight acceptance. Breakover starts flexion, which
    # peaks in early swing at 76% of the stride (Hodson et al., PMID 10952376).
    if phase <= DUTY:
        return radians(2.2 + 1.8 * ease(0, .055, phase) + 12 * ease(.44, DUTY, phase))
    return radians(16 + 38 * ease(DUTY, .76, phase) - 51.8 * ease(.76, .965, phase))


def solve_fore(shoulder, coronet, elbow_x, lengths, flexion, extension):
    humerus_length, radius_length, cannon_length, pastern_length = lengths
    lateral = coronet.x - elbow_x
    radius_x = lateral * radius_length / (radius_length + cannon_length)
    cannon_x = lateral - radius_x

    # Fold the radius, cannon and pastern into a chain with fixed joint angles.
    # Solve its reach against the humerus in profile, with the elbow caudal
    # to the shoulder. Keep each segment's full length across the lateral lean.
    radius = Vector((radius_x, 0, -sqrt(radius_length ** 2 - radius_x ** 2)))
    cannon = Quaternion(ACROSS, flexion) @ Vector(
        (cannon_x, 0, -sqrt(cannon_length ** 2 - cannon_x ** 2))
    )
    pastern = Quaternion(ACROSS, flexion - extension) @ Vector((0, 0, -pastern_length))
    reach = radius + cannon + pastern
    shoulder_side = Vector((elbow_x, shoulder.y, shoulder.z))
    coronet_side = Vector((elbow_x, coronet.y, coronet.z))
    humerus_side = sqrt(humerus_length ** 2 - (shoulder.x - elbow_x) ** 2)
    reach_side = sqrt(reach.y ** 2 + reach.z ** 2)
    elbow = solve_hinge(shoulder_side, coronet_side, humerus_side, reach_side)
    aim = coronet - elbow
    rotation = Quaternion(ACROSS, atan2(aim.y, -aim.z) - atan2(reach.y, -reach.z))
    carpus = elbow + rotation @ radius
    fetlock = coronet - rotation @ pastern
    return elbow, carpus, fetlock


def stride(phase, fore):
    travel = SPEED * DURATION
    toe = TOE_ROLL * (.85 if fore else 1)
    heel = HEEL_ROLL * (1 if fore else .75)
    if phase <= DUTY:
        pitch = heel * (1 - ease(0, .086, phase))
        pitch += toe * ease(.530 if fore else .515, DUTY, phase)
        return travel * (DUTY / 2 - phase), 0, pitch
    u = (phase - DUTY) / (1 - DUTY)
    advance = ease(0, 1, u)
    lift = (.126 if fore else .103) * sin(pi * u) ** 2 * (1.13 - .34 * u)
    pitch = toe * (1 - ease(0, .65, u)) + heel * ease(.47, 1, u)
    return travel * (DUTY / 2 - phase + advance), lift, pitch


def roll_profile(sole):
    angles = np.linspace(HEEL_ROLL, TOE_ROLL, 257)
    y, z = sole[:, 1], sole[:, 2]
    floor = np.min(np.sin(angles[:, None]) * y + np.cos(angles[:, None]) * z, axis=1)
    # Rolling without slip requires the fore-aft velocity of the contact
    # vertex to vanish. Integrate its height to get the matching excursion.
    travel = np.r_[0, np.cumsum(np.diff(angles) * (floor[1:] + floor[:-1]) / 2)]
    return angles, floor, travel - np.interp(0, angles, travel)


def moved(rest, rotation, head):
    result = (rotation.to_matrix() @ rest.to_3x3()).to_4x4()
    result.translation = head
    return result


def relative(rest, posed, native):
    return posed @ native.inverted() @ rest


def aiming(rest, rest_tail, head, tail):
    rotation = (rest_tail - rest.translation).rotation_difference(tail - head)
    return moved(rest, rotation, head)


def animate(rig, paths, contacts, toes):
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 0, STEPS
    rest = {bone.name: bone.matrix_local.copy() for bone in rig.data.bones}
    tail = {bone.name: bone.tail_local.copy() for bone in rig.data.bones}
    length = {name: (tail[name] - matrix.translation).length for name, matrix in rest.items()}
    soles = {key: toes[names[-1]] - np.array(contacts[key]) for key, names in paths.items()}
    rolls = {key: roll_profile(sole) for key, sole in soles.items()}
    previous = {}

    def articulated(poses, name, parent, pitch, roll=0):
        inherited = relative(rest[name], poses[parent], rest[parent])
        rotation = Quaternion(ACROSS, pitch) @ Quaternion(Vector((0, 1, 0)), roll)
        poses[name] = moved(inherited, rotation, inherited.translation)

    for frame in range(STEPS + 1):
        t = frame % STEPS / STEPS
        cycle = 2 * pi * t
        # The neck lowers after each fore hoof takes the load.
        nod = 2 * cycle - 4 * pi * .30
        poses = {"Root": rest["Root"]}
        rotation = (Quaternion(ACROSS, .020 * cos(nod - .40))
                    @ Quaternion(Vector((0, 1, 0)), .027 * sin(cycle - .60)))
        height = -.018 - .016 * cos(nod - .66)
        shift = Vector((.022 * sin(cycle - .70), .008 * sin(nod), height))
        poses["Body"] = moved(rest["Body"], rotation, rest["Body"].translation + shift)
        articulated(poses, "Croup", "Body", .018 * cos(nod + 1.8), .028 * sin(cycle + .22))
        articulated(poses, "Neck", "Body", .055 * cos(nod + .23))
        articulated(poses, "Head", "Neck", .047 * cos(nod - .55), .008 * sin(cycle))
        articulated(poses, "TailBase", "Croup", .037 * sin(2 * cycle - 1), .103 * sin(cycle - .9))
        articulated(poses, "TailTip", "TailBase", .058 * sin(2 * cycle - 1.6), .075 * sin(cycle - 1.65))
        articulated(poses, "RiderSeat", "Body", .012 * sin(nod - .54), .011 * sin(cycle - .95))
        articulated(poses, "RiderChest", "RiderSeat", -.034 * cos(nod - .75), -.026 * sin(cycle - .91))

        for kind, side, _, offset, _ in LEGS:
            key = kind, side
            names = paths[key]
            foot = names[-1]
            fore = kind == "Fore"
            phase = (t - offset) % 1
            step, lift, pitch = stride(phase, fore)
            contact = contacts[key]
            extension, swing_roll = fore_angles(phase) if fore else (0, 0)
            hoof_pitch = pitch + swing_roll
            hoof_rotation = Quaternion(ACROSS, hoof_pitch)
            angles, floor, travel = rolls[key]
            rolled_z = np.interp(pitch, angles, floor)
            if swing_roll:
                sole = soles[key]
                rolled_z = np.min(sin(hoof_pitch) * sole[:, 1] + cos(hoof_pitch) * sole[:, 2])
            target = contact + Vector((0, -step + np.interp(pitch, angles, travel), lift - rolled_z))
            ankle = target + hoof_rotation @ (rest[foot].translation - contact)
            anchor = "Body" if fore else "Croup"
            base = [relative(rest[name], poses[anchor], rest[anchor]).translation for name in names]

            if fore:
                # The scapula protracts the shoulder. The hoof target and
                # prescribed carpus angle determine the elbow position.
                scapula = base[0] + Vector((0, -.03 * step, 0))
                shoulder = scapula + Quaternion(ACROSS, -.25 * step) @ (base[1] - base[0])
                elbow, carpus, fetlock = solve_fore(
                    shoulder, ankle, base[2].x, [length[name] for name in names[1:-1]],
                    carpus_flexion(phase), extension,
                )
                positions = [scapula, shoulder, elbow, carpus, fetlock, ankle]
            else:
                thigh, gaskin, cannon, _ = names
                hip = base[0] + Vector((0, -.14 * step, 0))
                thigh_vector = rest[gaskin].translation - rest[thigh].translation
                stifle = hip + Quaternion(ACROSS, -.58 * step - .88 * lift) @ thigh_vector
                horizontal = (stifle.xy - ankle.xy).length
                trailing = ease(.37, DUTY, phase) * (1 - ease(DUTY, .77, phase))
                reach = length[gaskin] + length[cannon] - .010 - .009 * trailing
                max_height = ankle.z + sqrt(max(0, reach * reach - horizontal * horizontal))
                drop = softened_drop(max_height - stifle.z)
                hip.z += drop
                stifle.z += drop
                hock = solve_hinge(stifle, ankle, length[gaskin], length[cannon])
                positions = [hip, stifle, hock, ankle]

            for name, head, end in zip(names, positions, positions[1:]):
                poses[name] = aiming(rest[name], tail[name], head, end)
            poses[foot] = moved(rest[foot], hoof_rotation, ankle)

        for bone in rig.pose.bones:
            if bone.name == "Root":
                continue
            basis = bone.bone.convert_local_to_pose(
                poses[bone.name], rest[bone.name], parent_matrix=poses[bone.parent.name],
                parent_matrix_local=rest[bone.parent.name], invert=True,
            )
            location, orientation, _ = basis.decompose()
            if bone.name in previous and orientation.dot(previous[bone.name]) < 0:
                orientation.negate()
            previous[bone.name] = orientation.copy()
            bone.location = location
            bone.rotation_quaternion = orientation
            bone.keyframe_insert("location", frame=frame, group=bone.name)
            bone.keyframe_insert("rotation_quaternion", frame=frame, group=bone.name)

    action = rig.animation_data.action
    action.name = "Walk"
    for strip in action.layers[0].strips:
        for channel in strip.channelbag(rig.animation_data.action_slot).fcurves:
            for key in channel.keyframe_points:
                key.interpolation = "LINEAR"
    scene.frame_set(0)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mesh, coordinates, toes = import_and_align()
    rig, paths, contacts = make_rig()
    bind(mesh, rig, coordinates)
    animate(rig, paths, contacts, toes)
    bpy.ops.export_scene.gltf(
        filepath=str(OUTPUT),
        export_format="GLB",
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_force_sampling=True,
        export_optimize_animation_size=True,
        export_optimize_animation_keep_anim_armature=False,
        export_image_format="AUTO",
        export_yup=True,
    )


if __name__ == "__main__":
    main()
