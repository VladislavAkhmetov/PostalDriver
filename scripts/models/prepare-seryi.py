"""Build Seryi's runtime model with Blender 5.3.

From the repository root:
  blender -b --python-exit-code 1 --python scripts/models/prepare-seryi.py
"""

import math
import runpy
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "asset-library/characters/seryi/mutny_tip Look Away Gesture.fbx"
OUTPUT = ROOT / "src/assets/people/seryi-mx.glb"
WORK = ROOT / ".ai-work/seryi"


def idle_take(look, idle):
    """Use Standing Idle's upper-body motion without changing the actor's footing."""
    _, look_poses, hips, _ = look
    frames, source, _, _ = idle
    stance = look_poses[0]
    joints = [name for name in stance if name.startswith(("Spine", "Neck", "Head"))
              or name.endswith(("Shoulder", "Arm", "Hand"))]
    neutral = {name: source[0][name][1].inverted() for name in joints}
    poses = []
    for sample in source:
        pose = stance.copy()
        for name in joints:
            position, rotation = stance[name]
            pose[name] = position, sample[name][1] @ neutral[name] @ rotation
        poses.append(pose)
    return frames, poses, hips, None


def draw_in(rig, grip, amount):
    """Move the two wrists together, preserving their span and palm rotations."""
    pose = grip.copy()
    # In Blender, +Y is toward the body and +Z is up.
    retreat = Vector((0, 0.145, -0.105)) * amount
    for side in ("Left", "Right"):
        upper, lower, hand = (f"{side}{joint}" for joint in ("Arm", "ForeArm", "Hand"))
        upper_bone, lower_bone, hand_bone = (
            rig.data.bones[f"mixamorig{key}"] for key in (upper, lower, hand)
        )
        up = upper_bone.matrix_local.inverted() @ lower_bone.head_local
        lo = lower_bone.matrix_local.inverted() @ hand_bone.head_local
        elbow = grip[upper][1] @ up
        forearm = grip[lower][1] @ lo
        wrist = elbow + forearm
        reach = wrist.normalized()
        pole = (elbow - reach * elbow.dot(reach)).normalized()

        target = wrist + retreat
        direction = target.normalized()
        distance = target.length
        along = (distance**2 + up.length_squared - lo.length_squared) / (2 * distance)
        bend = (pole - direction * pole.dot(direction)).normalized()
        new_elbow = direction * along + bend * math.sqrt(max(0, up.length_squared - along**2))
        for key, current, desired in ((upper, elbow, new_elbow), (lower, forearm, target - new_elbow)):
            pose[key] = grip[key][0], current.rotation_difference(desired) @ grip[key][1]
    return pose


def receive_take(rig, look, talking):
    """Fit Talking's reaching arm to both sides of Seryi's planted stance."""
    _, look_poses, hips, _ = look
    _, talk_poses, _, _ = talking
    stance = look_poses[0]
    mirror = Matrix.Diagonal((-1, 1, 1))
    rest = {bone.name.removeprefix("mixamorig"): bone.matrix_local.to_quaternion()
            for bone in rig.data.bones}

    poses = []
    for i, frame in enumerate(range(8, 28)):
        pose = stance.copy()
        mix = min(i / 10, 1)
        mix = mix * mix * (3 - 2 * mix)
        for joint in ("Arm", "ForeArm", "Hand"):
            right, left = "Right" + joint, "Left" + joint
            rotation = talk_poses[frame][right][1]
            reflected = (mirror @ (rotation @ rest[right].inverted()).to_matrix() @ mirror).to_quaternion()
            pose[right] = stance[right][0], stance[right][1].slerp(rotation, mix)
            pose[left] = stance[left][0], stance[left][1].slerp(reflected @ rest[left], mix)
        point, rotation = stance["Head"]
        pose["Head"] = point, Quaternion((1, 0, 0), -0.14 * mix) @ rotation
        poses.append(pose)
    # Frame 19 is the first frame with the parcel (see Seryi.ts). Hold the
    # reach briefly, then ease into a waist-high grip without changing the span.
    grip = poses[-1]
    for frame in range(28, 53):
        t = (frame - 28) / 24
        poses.append(draw_in(rig, grip, t * t * (3 - 2 * t)))
    # The source is stationary. Leave the pelvis and all leg joints planted.
    return [*range(20), *range(28, 53)], poses, hips, None


def main():
    # Share the resident rig conversion, skin budget, floor fitting and sparse key writer.
    prep = runpy.run_path(str(Path(__file__).with_name("prepare-village-residents.py")))
    prep["prepare_skin"].__globals__["WORK"] = WORK
    WORK.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = prep["FPS"]
    rig, objects = prep["import_fbx"](SOURCE)
    mesh, = (obj for obj in objects if obj.type == "MESH")
    look = prep["fbx_take"](rig)
    idle = idle_take(look, prep["shared_take"]("Idle"))
    talking = prep["shared_take"]("Talking")
    images = prep["prepare_skin"]("seryi", 1.78, rig, mesh)
    receive = receive_take(rig, look, talking)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)

    for name, take in (("Idle", idle), ("LookAway", look), ("ReceiveBox", receive)):
        frames, tracks, pelvis = prep["fit_take"](rig, name, take)
        prep["calibrate_floor"](mesh, rig, name, tracks, pelvis)
        prep["add_action"](rig, name, frames, tracks, pelvis)

    bpy.context.scene.frame_set(0)
    bpy.ops.export_scene.gltf(
        filepath=str(OUTPUT), export_format="GLB", export_yup=True,
        export_image_format=images, export_jpeg_quality=85,
        export_animation_mode="ACTIONS", export_force_sampling=False,
        export_anim_slide_to_zero=True,
        export_optimize_animation_size=True, export_optimize_animation_keep_anim_armature=False,
        export_leaf_bone=False, export_influence_nb=4,
    )


if __name__ == "__main__":
    main()
