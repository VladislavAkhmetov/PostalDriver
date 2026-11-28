"""Build the five batch 37 resident GLBs.

Run from the repository root with Blender 5.3:
  blender -b --python-exit-code 1 --python scripts/models/prepare-village-residents.py
Add `-- woman guy` to rebuild selected residents.
"""
import json
import math
import struct
import sys
from pathlib import Path
from zipfile import ZipFile

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector


ROOT = Path(__file__).resolve().parents[2]
URMANLY = ROOT / "asset-library/urmanly"
KLYUCHEVSK = ROOT / "asset-library/klyuchevsk"
WORK = ROOT / ".ai-work/actor-prep"
OUT = ROOT / "public/models/residents"
SHARED = ROOT / "src/assets/people/mixamo-clips.glb"
FPS = 30
IN_PLACE = {"Walk", "Run", "Push", "Dribble", "Start", "WalkBag"}
BONE_UP = Vector((0, 1, 0))
X = Vector((1, 0, 0))


def unpack(archive, member, folder):
    output = WORK / folder / member
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(archive) as source:
        output.write_bytes(source.read(member))
    return output


def scene_objects():
    return set(bpy.context.scene.objects)


def import_fbx(path):
    existing = scene_objects()
    bpy.ops.import_scene.fbx(filepath=str(path), use_image_search=False)
    imported = scene_objects() - existing
    rig, = (obj for obj in imported if obj.type == "ARMATURE")
    return rig, imported


def remove_objects(objects):
    for obj in objects:
        bpy.data.objects.remove(obj, do_unlink=True)


def bone_key(name):
    return name.removeprefix("mixamorig").lstrip(":")


def snapshot(matrices):
    return {key: (matrix.translation.copy(), matrix.to_quaternion()) for key, matrix in matrices.items()}


def samples(start, end, read_pose):
    # Full frame rate on quick gestures, half rate on long idle/dialog takes.
    step = 2 if end - start > 6 * FPS else 1
    frames = list(range(round(start), round(end), step)) + [round(end)]
    poses = []
    for frame in frames:
        bpy.context.scene.frame_set(frame)
        poses.append(read_pose())
    return [frame - frames[0] for frame in frames], poses


def fbx_take(rig, repair=False):
    action = rig.animation_data.action
    bones = {bone_key(b.name): b for b in rig.pose.bones}
    world = rig.matrix_world.copy()

    def read_pose():
        return snapshot({key: world @ bone.matrix for key, bone in bones.items()})

    hips_rest = (world @ bones["Hips"].bone.head_local)
    if repair:
        # This section of Under Hood has independent motion in both hands.
        # Its leg and torso motion is a kneel, so sample a separate planted stance.
        bpy.context.scene.frame_set(1)
        stance = read_pose()
        frames, poses = samples(116, 184, read_pose)
        return frames, poses, hips_rest, stance
    frames, poses = samples(*action.frame_range, read_pose)
    return frames, poses, hips_rest, None


def shared_take(name):
    existing = scene_objects()
    bpy.ops.import_scene.gltf(filepath=str(SHARED))
    imported = scene_objects() - existing
    nodes = {bone_key(obj.name.split(".")[0]): obj for obj in imported
             if obj.name.startswith("mixamorig")}
    time_range = None
    for node in nodes.values():
        animation = node.animation_data
        if animation is None:
            continue
        animation.action = None
        for track in animation.nla_tracks:
            track.mute = track.name != name
            if not track.mute:
                strip, = track.strips
                time_range = (strip.frame_start, strip.frame_end)

    # This library is an unskinned glTF. Blender imports its bones as empties
    # with local +Z along the joint instead of an armature bone's local +Y.
    empty_to_bone = Quaternion(X, math.pi / 2)

    def read_pose():
        return {key: (node.matrix_world.translation.copy(), node.matrix_world.to_quaternion() @ empty_to_bone)
                for key, node in nodes.items()}

    # Use the same source hip height as People.fitClips in the game.
    raw = SHARED.read_bytes()
    size, = struct.unpack_from("<I", raw, 12)
    document = json.loads(raw[20:20 + size])
    pool = next(node for node in document["nodes"] if node["name"] == "mixamo-clips")
    hips_rest = Vector((0, 0, pool["extras"]["clipHips"][name]))
    frames, poses = samples(*time_range, read_pose)
    remove_objects(imported)
    return frames, poses, hips_rest, None


def deformed_floor(mesh):
    evaluated = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    world = evaluated.matrix_world
    return min((world @ vertex.co).z for vertex in evaluated.data.vertices)


def prepare_skin(name, height, rig, mesh):
    rig.animation_data_clear()
    rig.name = f"{name}-rig"
    mesh.name = name
    mesh.data.name = name
    for bone in rig.pose.bones:
        bone.matrix_basis = Matrix.Identity(4)
        bone.name = f"mixamorig{bone_key(bone.name)}"
        bone.rotation_mode = "QUATERNION"
    bpy.context.view_layer.update()

    # Simplify the bind mesh once. Its author UVs and armature modifier are
    # retained. Applying Decimate before export keeps the skinning editable.
    decimate = mesh.modifiers.new("Resident triangle budget", "DECIMATE")
    decimate.ratio = min(1, 10_000 / len(mesh.data.polygons))
    mesh.modifiers.move(len(mesh.modifiers) - 1, 0)
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.object.modifier_apply(modifier=decimate.name)
    active_groups = {group.index: group for group in mesh.vertex_groups
                     if group.name in rig.data.bones}
    for vertex in mesh.data.vertices:
        weights = sorted(((g.group, g.weight) for g in vertex.groups
                          if g.group in active_groups and g.weight > 0.0001),
                         key=lambda pair: -pair[1])
        if not weights:
            raise ValueError(f"{name}: vertex {vertex.index} has no deform weights")
        for index, _ in weights[4:]:
            active_groups[index].remove([vertex.index])
        kept = weights[:4]
        total = sum(weight for _, weight in kept)
        for index, weight in kept:
            active_groups[index].add([vertex.index], weight / total, "REPLACE")

    bpy.context.view_layer.update()
    raw_skin = [mesh.matrix_world @ vertex.co for vertex in mesh.data.vertices]
    low = min(point.z for point in raw_skin)
    high = max(point.z for point in raw_skin)
    raw_hips = rig.matrix_world @ rig.data.bones["mixamorigHips"].head_local
    scale = height / (high - low)
    center = Vector((raw_hips.x, raw_hips.y, low))
    # Bake the FBX basis and its centimetre import scale into the bind data.
    # The exported root is identity and grip offsets are in metres.
    normalize = Matrix.Scale(scale, 4) @ Matrix.Translation(-center)
    rig.data.transform(normalize @ rig.matrix_world)
    mesh.data.transform(normalize @ mesh.matrix_world)
    rig.matrix_basis = Matrix.Identity(4)
    mesh.matrix_parent_inverse = Matrix.Identity(4)
    mesh.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()

    material, = mesh.data.materials
    shader = next(node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    source = shader.inputs["Base Color"].links[0].from_node.image
    width, height = source.size
    if max(width, height) > 1024:
        scale = 1024 / max(width, height)
        source.scale(round(width * scale), round(height * scale))
    pixels = np.empty(len(source.pixels), dtype=np.float32)
    source.pixels.foreach_get(pixels)
    transparent = source.channels == 4 and np.min(pixels[3::4]) < 0.995

    # Store the resized pixels in the scratch directory, then export one base
    # map. PNG keeps any authored alpha and opaque maps use JPEG.
    texture = WORK / f"{name}-base.png"
    source.file_format = "PNG"
    source.save(filepath=str(texture))
    image = bpy.data.images.load(str(texture))
    image.name = f"{name}-base"
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    nodes.clear()
    color = nodes.new("ShaderNodeTexImage")
    color.image = image
    shader = nodes.new("ShaderNodeBsdfPrincipled")
    shader.inputs["Metallic"].default_value = 0
    shader.inputs["Roughness"].default_value = 0.95
    output = nodes.new("ShaderNodeOutputMaterial")
    links.new(color.outputs["Color"], shader.inputs["Base Color"])
    if transparent:
        links.new(color.outputs["Alpha"], shader.inputs["Alpha"])
    links.new(shader.outputs["BSDF"], output.inputs["Surface"])
    material.name = name
    material.use_backface_culling = False
    return "AUTO" if transparent else "JPEG"


def aim(rotation, direction):
    return (rotation @ BONE_UP).rotation_difference(direction.normalized()) @ rotation


def repair_keys(poses, stance):
    """Raise the original hand performance to the engine with planted feet."""
    hands = {side: sum((p[f"{side}Hand"][0] for p in poses), Vector()) / len(poses)
             for side in ("Left", "Right")}
    # Blend the seam of the sampled gestures over eight frames.
    blend_frames = 8
    for index, pose in enumerate(poses):
        edge = max(0, index - (len(poses) - 1 - blend_frames)) / blend_frames
        phase = math.tau * index / (len(poses) - 1)
        breath = math.sin(phase)
        goals = {key: rotation.copy() for key, (_, rotation) in stance.items()}
        angles = {"Spine": 20, "Spine1": 31, "Spine2": 43, "Neck": 45,
                  "Head": 52, "LeftShoulder": 43, "RightShoulder": 43}
        for key, angle in angles.items():
            goals[key] = Quaternion(X, math.radians(angle + 1.2 * breath)) @ goals[key]

        wrist_targets = {}
        for side, sign in (("Left", 1), ("Right", -1)):
            key = f"{side}Hand"
            position = pose[key][0].lerp(poses[0][key][0], edge)
            delta = (position - hands[side]) * 140
            wrist_targets[side] = Vector((
                sign * 0.16 + delta.x * 0.35,
                -0.61 + delta.y * 0.48,
                0.96 + delta.z * 0.48,
            ))
        yield goals, wrist_targets


def fit_arm(plan, side, wrist_goal, shoulder, rotations):
    """Solve the elbow by two segment lengths, leaving the shoulder fixed."""
    upper, lower, hand = (f"{side}{suffix}" for suffix in ("Arm", "ForeArm", "Hand"))
    upper_length = plan[lower][2].length
    lower_length = plan[hand][2].length
    direction = (wrist_goal - shoulder).normalized()
    distance = min((wrist_goal - shoulder).length, upper_length + lower_length - 0.003)
    along = (distance * distance + upper_length * upper_length - lower_length * lower_length) / (2 * distance)
    outward = 1 if side == "Left" else -1
    pole = Vector((0.65 * outward, 0.05, -1))
    bend = (pole - direction * pole.dot(direction)).normalized()
    elbow = shoulder + along * direction + math.sqrt(max(0, upper_length**2 - along**2)) * bend
    wrist = shoulder + direction * distance
    rotations[upper] = aim(rotations[upper], elbow - shoulder)
    rotations[lower] = aim(rotations[lower], wrist - elbow)
    rotations[hand] = aim(rotations[lower], Vector((-0.15 * outward, -1, -0.30)))


def fit_take(rig, name, take):
    frames, source, source_hips, stance = take
    target = {bone_key(bone.name): bone for bone in rig.pose.bones}
    rest = {key: bone.bone.matrix_local.copy() for key, bone in target.items()}
    hips = rest["Hips"].translation
    ratio = hips.z / source_hips.z
    plan = {}
    for key, bone in target.items():
        parent = bone_key(bone.parent.name) if bone.parent else None
        relative = rest[parent].inverted() @ rest[key] if parent else rest[key]
        plan[key] = parent, relative.to_quaternion(), relative.translation.copy()

    tracks = {key: [] for key in plan}
    pelvis = []
    repairs = repair_keys(source, stance) if stance else None
    rest_hips_inverse = rest["Hips"].inverted()
    for pose in source:
        source_root = stance["Hips"][0] if stance else pose["Hips"][0]
        center = hips + (source_root - source_hips) * ratio
        if name in IN_PLACE:
            center.x, center.y = hips.x, hips.y

        if repairs:
            rotations, wrists = next(repairs)
        else:
            rotations = {key: quat for key, (_, quat) in pose.items()}
        positions = {}
        for key, (parent, local, link) in plan.items():
            rotation = rotations[key]
            if parent:
                positions[key] = positions[parent] + rotations[parent] @ link
                if repairs and key in ("LeftArm", "RightArm"):
                    side = key.removesuffix("Arm")
                    fit_arm(plan, side, wrists[side], positions[key], rotations)
                    rotation = rotations[key]
                relative = rotations[parent].inverted() @ rotation
            else:
                positions[key] = center
                relative = rotation
            value = (local.inverted() @ relative).normalized()
            if tracks[key]:
                value.make_compatible(tracks[key][-1])
            tracks[key].append(value)
        pelvis.append(rest_hips_inverse @ center)
    return frames, tracks, pelvis


def calibrate_floor(mesh, rig, name, tracks, pelvis):
    bones = {bone_key(bone.name): bone for bone in rig.pose.bones}
    hips = bones["Hips"]
    floors = []
    sample_count = min(len(pelvis), 25)
    for index in np.linspace(0, len(pelvis) - 1, sample_count).round().astype(int):
        for key, bone in bones.items():
            bone.rotation_quaternion = tracks[key][index]
        hips.location = pelvis[index]
        bpy.context.view_layer.update()
        floors.append(deformed_floor(mesh))

    # Shift the clip as a whole to preserve vertical hip motion and flight.
    low = float(np.quantile(floors, 0.10 if name in IN_PLACE or name == "Kick" else 0.50))
    offset = hips.bone.matrix_local.inverted().to_3x3() @ Vector((0, 0, low))
    for position in pelvis:
        position -= offset
    for bone in bones.values():
        bone.matrix_basis = Matrix.Identity(4)
    print(f"  {name}: {len(pelvis)} samples, ground correction {low:+.3f} m", flush=True)


def sparse_keys(frames, values, rotation, tolerance):
    """Retain keys until interpolation reproduces the samples within tolerance."""
    if all((1 - abs(values[0].dot(v)) if rotation else (values[0] - v).length) < tolerance
           for v in values[1:]):
        return [0, len(values) - 1]

    keep = {0, len(values) - 1}
    pending = [(0, len(values) - 1)]
    while pending:
        start, end = pending.pop()
        worst, split = tolerance, None
        for index in range(start + 1, end):
            t = (frames[index] - frames[start]) / (frames[end] - frames[start])
            if rotation:
                approx = values[start].slerp(values[end], t)
                error = 1 - abs(approx.dot(values[index]))
            else:
                error = (values[start].lerp(values[end], t) - values[index]).length
            if error > worst:
                worst, split = error, index
        if split is not None:
            keep.add(split)
            pending.extend(((start, split), (split, end)))
    return sorted(keep)


def add_action(rig, name, frames, tracks, pelvis):
    action = bpy.data.actions.new(name)
    slot = action.slots.new(id_type="OBJECT", name=rig.name)
    layer = action.layers.new("Resident")
    channels = layer.strips.new(type="KEYFRAME").channelbag(slot, ensure=True)

    def write_curves(key, property_name, values, is_rotation, tolerance):
        bone = rig.pose.bones[f"mixamorig{key}"]
        data_path = bone.path_from_id(property_name)
        indices = sparse_keys(frames, values, is_rotation, tolerance)
        for component in range(len(values[0])):
            curve = channels.fcurves.new(data_path, index=component)
            curve.keyframe_points.add(len(indices))
            coordinates = [v for i in indices for v in (frames[i], values[i][component])]
            curve.keyframe_points.foreach_set("co", coordinates)
            for point in curve.keyframe_points:
                point.interpolation = "LINEAR"
            curve.update()

    angular_error = 1 - math.cos(math.radians(0.6) / 2)
    for key, values in tracks.items():
        write_curves(key, "rotation_quaternion", values, True, angular_error)
    write_curves("Hips", "location", pelvis, False, 0.0015)
    track = rig.animation_data_create().nla_tracks.new()
    track.name = name
    track.strips.new(name, 0, action).action_slot = slot
    track.mute = True


def build(name, height, body, clips):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = FPS
    rig, imported = import_fbx(body)
    mesh, = (obj for obj in imported if obj.type == "MESH")
    takes = {}
    for clip, source in clips.items():
        if isinstance(source, str):
            takes[clip] = shared_take(source)
        elif source == body:
            takes[clip] = fbx_take(rig)
        else:
            actor, objects = import_fbx(source)
            takes[clip] = fbx_take(actor, repair=clip == "Repair")
            remove_objects(objects)

    images = prepare_skin(name, height, rig, mesh)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    print(name, flush=True)
    for clip, take in takes.items():
        frames, tracks, pelvis = fit_take(rig, clip, take)
        calibrate_floor(mesh, rig, clip, tracks, pelvis)
        add_action(rig, clip, frames, tracks, pelvis)

    bpy.context.scene.frame_set(0)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT / f"{name}.glb"), export_format="GLB", export_yup=True,
        export_image_format=images, export_jpeg_quality=88,
        export_animation_mode="ACTIONS", export_force_sampling=False,
        export_anim_slide_to_zero=True,
        export_optimize_animation_size=True, export_optimize_animation_keep_anim_armature=False,
        export_leaf_bone=False, export_influence_nb=4,
    )


def main():
    WORK.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    woman = URMANLY / "woman Idle.fbx"
    sitting = URMANLY / "womanSitting Talking.fbx"
    granny = URMANLY / "babka2 Holding Idle.fbx"
    boy = URMANLY / "boy/boy Running.fbx"
    footballer = KLYUCHEVSK / "boy-2/boy 2 Dribble.fbx"
    guy = KLYUCHEVSK / "guy/guy Start Walking.fbx"
    names = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    requested = set(names or ("woman", "granny", "boy", "footballer", "guy"))
    if requested - {"woman", "granny", "boy", "footballer", "guy"}:
        raise ValueError(f"Unknown resident in {names!r}")
    if "woman" in requested:
        build("woman", 1.63, woman, {
            "Idle": woman, "Milk": URMANLY / "woman Cow Milking.fbx",
            "Push": URMANLY / "woman Wheelbarrow Walk.fbx", "Sit": sitting, "Walk": "Walk",
        })
    if "granny" in requested:
        build("granny", 1.55, granny, {"Idle": granny, "Sit": sitting, "Walk": "Walk"})
    if "boy" in requested:
        archive = URMANLY / "boy/boy Locomotion Pack.zip"
        build("boy", 1.32, boy, {
            "Walk": unpack(archive, "walking.fbx", "boy"), "Run": boy,
            "Sit": URMANLY / "boy/boy Sitting Idle.fbx",
            "Idle": unpack(archive, "idle.fbx", "boy"),
        })
    if "footballer" in requested:
        archive = KLYUCHEVSK / "boy-2/boy 2 Soccer Game Pack.zip"
        build("footballer", 1.38, footballer, {
            "Dribble": footballer, "Kick": unpack(archive, "kick soccerball.fbx", "footballer"),
            "Idle": unpack(archive, "offensive idle.fbx", "footballer"),
        })
    if "guy" in requested:
        build("guy", 1.75, guy, {
            "Start": guy, "WalkBag": KLYUCHEVSK / "guy/guy Walk With Briefcase.fbx",
            "Repair": KLYUCHEVSK / "guy/guy Under Hood.fbx", "Idle": "Idle",
        })


if __name__ == "__main__":
    main()
