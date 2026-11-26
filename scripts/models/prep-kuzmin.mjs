/** node scripts/models/prep-kuzmin.mjs "kuzmin new Salute.fbx" "kuzmin new Walking.fbx" */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCharacter, writeCharacter } from './prep-mixamo-character.mjs';

const [salutePath, walkPath] = process.argv.slice(2);
if (process.argv.length !== 4) throw new Error('Pass the Kuzmin Salute and Walking FBXs in that order');

const body = await loadCharacter(salutePath);
const walking = await loadCharacter(walkPath);
const hipsTrack = 'mixamorigHips.position';
const walkBones = new Map(walking.mesh.skeleton.bones.map((bone, index) => [bone.name, index]));
const { bones, boneInverses } = body.mesh.skeleton;
if (walkBones.size !== bones.length || bones.some((bone, index) => {
  const walkIndex = walkBones.get(bone.name);
  const walkBone = walking.mesh.skeleton.bones[walkIndex];
  return !walkBone || walkBone.parent.name !== bone.parent.name ||
    bone.position.distanceTo(walkBone.position) > 1e-6 ||
    bone.quaternion.angleTo(walkBone.quaternion) > 1e-6 ||
    boneInverses[index].elements.some((value, i) =>
      Math.abs(value - walking.mesh.skeleton.boneInverses[walkIndex].elements[i]) > 1e-6);
})) throw new Error('The Kuzmin FBXs have different bind skeletons');

function makeClip(character, name) {
  const [source] = character.rig.animations;
  if (character.rig.animations.length !== 1 || !source.duration) {
    throw new Error(`Expected one animated ${name} take`);
  }
  const clip = source.clone();
  const hips = clip.tracks.find((track) => track.name === hipsTrack);
  if (!hips) throw new Error(`Missing hips translation in ${name}`);
  clip.name = name;
  if (name === 'Walk') {
    const { values } = hips;
    // Officer supplies world movement. Keep the stride and hip bob in the loop.
    for (let i = 0; i < values.length; i += 3) {
      values[i] = values[0];
      values[i + 2] = values[2];
    }
  }
  return clip.optimize();
}

const animations = [makeClip(walking, 'Walk'), makeClip(body, 'Salute')];
const work = fileURLToPath(new URL('../../.ai-work/kuzmin/', import.meta.url));
mkdirSync(work, { recursive: true });
const scratch = mkdtempSync(join(work, 'convert-'));
try {
  await writeCharacter(body, {
    name: 'gai', height: 1.86, output: new URL('../../src/assets/people/gai-mx.glb', import.meta.url),
    scratch, triangles: 8500, resolution: 1024, animations,
  });
  console.log(animations.map((clip) => `${clip.name} ${clip.duration.toFixed(3)}s`).join(', '));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
