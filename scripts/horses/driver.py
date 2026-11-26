"""Build the seated driver with Blender in background mode.

blender -b --python-exit-code 1 --python scripts/horses/driver.py
"""
from dataclasses import dataclass
from math import radians, sin, sqrt, tau
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / ".ai-work/source/telega driver.glb"
OUTPUT = ROOT / "public/horses/driver.glb"
HEIGHT = 1.7
FPS = 30
WALK_FRAMES = 36
UP = Vector((0, 0, 1))
BACK = Vector((0, 1, 0))
# In the posed mesh, this point meets the top of the cross seat.
SEAT_ORIGIN = Vector((0, .080, .675))


@dataclass
class Joint:
    name: str
    head: Vector
    tail: Vector
    posed_head: Vector
    rotation: Quaternion
    parent: str | None

    def point(self, rest_point):
        return self.posed_head + self.rotation @ (Vector(rest_point) - self.head)

    def transform(self):
        return self.rotation.to_matrix().to_4x4() @ Matrix.Translation(-self.head)


def frame(direction, across):
    along = Vector(direction).normalized()
    side = (Vector(across) - along * along.dot(across)).normalized()
    return Matrix((along, side, along.cross(side))).transposed()


def orient(rest_direction, posed_direction, rest_across, posed_across):
    return (frame(posed_direction, posed_across) @ frame(rest_direction, rest_across).transposed()).to_quaternion()


def along(start, length, direction):
    return start + Vector(direction).normalized() * length


def solve_knee(hip, ankle, thigh_length, shin_length, knee_hint):
    # The two limb lengths fix a circle of solutions. The hint picks the bend plane.
    reach = ankle - hip
    span = reach.length
    axis = reach / span
    advance = (span * span + thigh_length * thigh_length - shin_length * shin_length) / (2 * span)
    bend = knee_hint - hip
    bend -= axis * bend.dot(axis)
    radius = sqrt(thigh_length * thigh_length - advance * advance)
    return hip + advance * axis + radius * bend.normalized()


def smooth(start, end, value):
    t = min(1.0, max(0.0, (value - start) / (end - start)))
    return t * t * (3.0 - 2.0 * t)


def make_skeleton():
    # Blender uses X across, -Y forward, Z up. The exporter converts to y-up.
    joints = {}

    def add(name, head, tail, posed_head, rotation, parent=None):
        joints[name] = Joint(name, Vector(head), Vector(tail), Vector(posed_head), rotation, parent)
        return joints[name]

    pelvis = Vector((0, .045, .813))
    waist = Vector((0, .039, .977))
    neck = Vector((0, .027, 1.427))
    pelvis_yaw = Quaternion(UP, radians(30))
    chest_rotation = Quaternion(UP, radians(11)) @ Quaternion((1, 0, 0), radians(6))
    pelvis_joint = add("Pelvis", pelvis, waist, pelvis, pelvis_yaw)
    # Keep the shoulders and rein grips at their original offsets from DriverSeat.
    chest_pose = SEAT_ORIGIN + Vector((.000314, -.053992, .269))
    chest = add("Chest", waist, neck, chest_pose, chest_rotation, "Pelvis")
    add("Head", neck, (0, .019, 1.663), chest.point(neck),
        Quaternion(UP, radians(1)) @ Quaternion((1, 0, 0), radians(2)), "Chest")

    grips = {}
    for tag, side in (("L", -1), ("R", 1)):
        cross = Vector((side, 0, 0))
        hip = Vector((side * .103, .033, .816))
        knee = Vector((side * .137, .020, .463))
        ankle = Vector((side * .152, .060, .098))
        toe = Vector((side * .154, -.154, .047))
        hip_pose = pelvis_joint.point(hip)
        # In DriverSeat space, the left sole is on the bed and the right
        # shin drops alongside the rail, just forward of the plank.
        ankle_target = (-.2295, -.295, -.199) if side < 0 else (.301, -.198, -.281)
        knee_hint = (-.115, -.40, .174) if side < 0 else (.261, -.312, .148)
        ankle_pose = SEAT_ORIGIN + Vector(ankle_target)
        knee_pose = solve_knee(hip_pose, ankle_pose, (knee - hip).length,
                               (ankle - knee).length, SEAT_ORIGIN + Vector(knee_hint))
        thigh_direction = knee_pose - hip_pose
        shin_direction = ankle_pose - knee_pose
        # Keep the trouser cuff aligned with the knee hinge on both sides of the bend.
        hinge = side * thigh_direction.cross(shin_direction).normalized()
        thigh_rot = orient(knee - hip, thigh_direction, cross, hinge)
        shin_rot = orient(ankle - knee, shin_direction, cross, hinge)
        foot_rot = Quaternion(UP, radians(-4 if side < 0 else 19))
        foot_rot @= Quaternion((1, 0, 0), radians(-.35 if side < 0 else 11))
        add("Thigh." + tag, hip, knee, hip_pose, thigh_rot, "Pelvis")
        add("Shin." + tag, knee, ankle, knee_pose, shin_rot, "Thigh." + tag)
        add("Boot." + tag, ankle, toe, ankle_pose, foot_rot, "Shin." + tag)

        hem = Vector((side * .121, -.062, .859))
        drape = Quaternion((1, 0, 0), radians(-30)) @ pelvis_yaw
        hem_lift = .070 if side < 0 else .028
        add("Coat." + tag, hem, (side * .137, -.12, .785),
            pelvis_joint.point(hem) + Vector((side * .013, -.008, hem_lift)), drape, "Pelvis")

        shoulder = Vector((side * .196, .042, 1.321))
        elbow = Vector((side * .369, .047, 1.102))
        wrist = Vector((side * .521, -.012, .974))
        palm = Vector((side * .563, -.032, .905))
        shoulder_pose = chest.point(shoulder)
        upper_direction = (-.053, -.078, -.263) if side < 0 else (.061, -.101, -.253)
        lower_direction = (.042, -.201, -.016) if side < 0 else (-.052, -.184, -.079)
        elbow_pose = along(shoulder_pose, (elbow - shoulder).length, upper_direction)
        wrist_pose = along(elbow_pose, (wrist - elbow).length, lower_direction)
        upper_rot = orient(elbow - shoulder, upper_direction, BACK, BACK)
        lower_rot = orient(wrist - elbow, lower_direction, BACK, -UP)
        palm_direction = (side * -.10, -.93, -.24 if side < 0 else -.34)
        palm_rot = orient(palm - wrist, palm_direction, BACK, Vector((side * .46, 0, -.89)))
        add("UpperArm." + tag, shoulder, elbow, shoulder_pose, upper_rot, "Chest")
        add("Forearm." + tag, elbow, wrist, elbow_pose, lower_rot, "UpperArm." + tag)
        hand = add("Palm." + tag, wrist, palm, wrist_pose, palm_rot, "Forearm." + tag)

        knuckle = Vector((side * .571, -.031, .891))
        fingertip = Vector((side * .581, -.041, .821))
        curl = Quaternion(BACK, radians(side * 67))
        add("Fingers." + tag, knuckle, fingertip, hand.point(knuckle), palm_rot @ curl, "Palm." + tag)
        grips[tag] = hand.point((side * .556, -.050, .864))
    return joints, grips


def weights_for(position, joints):
    x, y, z = position
    side = abs(x)
    tag = "L" if x < 0 else "R"
    weights = {}

    # The slanted armpit plane follows the boundary between the sleeve and coat.
    arm = smooth(.187, .272, side + .25 * (1.303 - z))
    arm *= smooth(.203, .257, side) * smooth(.757, .798, z)
    arm *= 1 - smooth(1.351, 1.429, z)
    if arm > 0:
        shoulder = joints["UpperArm." + tag].head
        elbow = joints["Forearm." + tag].head
        wrist = joints["Palm." + tag].head
        along_arm = (wrist - shoulder).normalized()
        at_elbow = (position - elbow).dot(along_arm)
        at_wrist = (position - wrist).dot((wrist - elbow).normalized())
        below_elbow = smooth(-.101, .105, at_elbow)
        hand = smooth(-.031, .032, at_wrist)
        fingers = smooth(.536, .573, side) * (1 - smooth(.861, .909, z))
        weights["UpperArm." + tag] = arm * (1 - below_elbow)
        weights["Forearm." + tag] = arm * below_elbow * (1 - hand)
        weights["Palm." + tag] = arm * below_elbow * hand * (1 - fingers)
        weights["Fingers." + tag] = arm * below_elbow * hand * fingers

    # At the crotch, each thigh influences its own side and blends into the seat.
    legs = (1 - smooth(.668, .779, z)) * (1 - arm)
    if legs > 0:
        crotch_blend = .002 + .060 * smooth(.565, .699, z)
        right = smooth(-crotch_blend, crotch_blend, x)
        shin = 1 - smooth(.381, .547, z)
        boot = 1 - smooth(.069, .142, z)
        for suffix, share in (("L", 1 - right), ("R", right)):
            weights["Thigh." + suffix] = legs * share * (1 - shin)
            weights["Shin." + suffix] = legs * share * shin * (1 - boot)
            weights["Boot." + suffix] = legs * share * shin * boot

    body = 1 - arm - legs
    chest = smooth(.914, 1.221, z)
    head = smooth(1.413, 1.501, z) * (1 - smooth(-.025, .10, y) * (1 - smooth(1.465, 1.516, z)))
    drape = smooth(.739, .781, z) * (1 - smooth(.813, .966, z))
    drape *= (1 - smooth(-.055, .115, y))
    right = smooth(-.07, .07, x)
    weights["Coat.L"] = body * (1 - chest) * drape * (1 - right)
    weights["Coat.R"] = body * (1 - chest) * drape * right
    weights["Pelvis"] = body * (1 - chest) * (1 - drape)
    weights["Chest"] = body * chest * (1 - head)
    weights["Head"] = body * chest * head

    # glTF carries up to four influences per vertex.
    strongest = sorted(weights.items(), key=lambda pair: pair[1], reverse=True)[:4]
    total = sum(value for _, value in strongest)
    return [(name, value / total) for name, value in strongest if value > 0]


def create_armature(mesh, joints):
    data = bpy.data.armatures.new("DriverSkeleton")
    rig = bpy.data.objects.new("DriverRig", data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for joint in joints.values():
        bone = data.edit_bones.new(joint.name)
        bone.head, bone.tail = joint.head, joint.tail
        if joint.parent:
            bone.parent = data.edit_bones[joint.parent]
    bpy.ops.object.mode_set(mode="OBJECT")

    groups = {name: mesh.vertex_groups.new(name=name) for name in joints}
    for vertex in mesh.data.vertices:
        for name, weight in weights_for(vertex.co, joints):
            groups[name].add((vertex.index,), weight, "REPLACE")
    mesh.parent = rig
    modifier = mesh.modifiers.new("Seated pose", "ARMATURE")
    modifier.object = rig
    modifier.use_deform_preserve_volume = True
    return rig, modifier


def pose_armature(rig, joints, offset):
    poses = {}
    for joint in joints.values():
        bone = rig.pose.bones[joint.name]
        rest = bone.bone.matrix_local
        transform = Matrix.Translation(joint.posed_head - offset) @ joint.transform()
        pose = transform @ rest
        poses[joint.name] = pose
        if bone.parent:
            parent_rest = bone.parent.bone.matrix_local
            bone.matrix_basis = rest.inverted() @ parent_rest @ poses[joint.parent].inverted() @ pose
        else:
            bone.matrix_basis = rest.inverted() @ pose


def animate(rig):
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 0, WALK_FRAMES
    bones = rig.pose.bones
    # Use the seated bind axes to apply small vehicle-space rotations at each joint.
    animated = ["Chest", "Head"] + [
        f"{joint}.{side}" for side in ("L", "R") for joint in ("UpperArm", "Forearm", "Palm")
    ]
    basis = {name: bones[name].bone.matrix_local.to_quaternion() for name in animated}

    for frame in range(WALK_FRAMES + 1):
        beat = tau * (frame % WALK_FRAMES) / WALK_FRAMES
        tip = sin(beat) + .18 * sin(2 * beat)
        sway = sin(beat - .45) + sin(.45)
        angles = {
            "Chest": (4 * tip, .9 * sway, 1.2 * sway),
            "Head": (-2.4 * tip + .4 * sin(2 * beat), -.65 * sway, -.9 * sway),
        }
        # Let each shoulder and elbow give slightly as the gripped reins pull.
        for side, lag in (("L", -.5), ("R", .5)):
            tug = .68 * (sin(beat - lag) + sin(lag)) + .32 * sin(2 * beat)
            angles[f"UpperArm.{side}"] = (2 * tug, lag * tug, 0)
            angles[f"Forearm.{side}"] = (-2.7 * tip - .7 * tug, 0, 0)
            angles[f"Palm.{side}"] = (1.1 * tip - 1.3 * tug, 0, 0)

        for name, rotation in angles.items():
            delta = Euler(tuple(radians(angle) for angle in rotation)).to_quaternion()
            bone = bones[name]
            bone.rotation_quaternion = basis[name].inverted() @ delta @ basis[name]
            bone.keyframe_insert("rotation_quaternion", frame=frame, group=name)

    action = rig.animation_data.action
    action.name = "DriverWalk"
    for layer in action.layers:
        for strip in layer.strips:
            for channel in strip.channelbags:
                for curve in channel.fcurves:
                    for key in curve.keyframe_points:
                        key.interpolation = "LINEAR"
    scene.frame_set(0)


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE), merge_vertices=True)
    mesh = next(obj for obj in bpy.context.scene.objects if obj.type == "MESH")
    mesh.name = "Driver"
    mesh.data.transform(mesh.matrix_world.copy())
    mesh.matrix_world = Matrix.Identity(4)
    low = min(v.co.z for v in mesh.data.vertices)
    high = max(v.co.z for v in mesh.data.vertices)
    mesh.data.transform(Matrix.Diagonal((HEIGHT / (high - low),) * 3 + (1,)) @ Matrix.Translation((0, 0, -low)))

    joints, grips = make_skeleton()
    rig, modifier = create_armature(mesh, joints)
    pose_armature(rig, joints, SEAT_ORIGIN)

    # Bake the volume-preserving bends into the seated bind pose while keeping the rig usable.
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    if mesh.data.has_custom_normals:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.armature_apply()
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh.modifiers.new("Seated driver skin", "ARMATURE").object = rig

    for suffix, point in grips.items():
        anchor = bpy.data.objects.new("Hand" + suffix, None)
        bpy.context.collection.objects.link(anchor)
        anchor.parent = rig
        anchor.parent_type = "BONE"
        anchor.parent_bone = "Palm." + suffix
        anchor.matrix_world = Matrix.Translation(point - SEAT_ORIGIN)

    animate(rig)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUTPUT), export_format="GLB", export_yup=True,
        export_animation_mode="ACTIONS", export_force_sampling=False,
        export_frame_range=True, export_anim_slide_to_zero=True,
    )
    print("Hand positions (Blender metres):", {tag: tuple(point - SEAT_ORIGIN) for tag, point in grips.items()})


if __name__ == "__main__":
    build()
