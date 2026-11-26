import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PropertyBinding, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';
import { loadCharacter, writeCharacter } from './prep-mixamo-character.mjs';

const transformTracks = new Map([
  ['position', VectorKeyframeTrack],
  ['quaternion', QuaternionKeyframeTrack],
  ['scale', VectorKeyframeTrack],
]);

const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a - b) <= 1e-4 + 1e-5 * Math.max(Math.abs(a), Math.abs(b));
const sameMatrix = (a, b) => a.elements.every((value, i) => near(value, b.elements[i]));

function matchRig(source, target) {
  const pairs = new Map();
  const matched = new Set();
  const match = (from, to) => {
    if (pairs.has(from) && pairs.get(from) === to) return;
    if (!from || !to || pairs.has(from) || matched.has(to) ||
        from.type !== to.type || (from.isBone && from.name !== to.name) ||
        (from === source.rig) !== (to === target.rig)) {
      throw new Error(`Incompatible hierarchy at ${from?.name || to?.name || 'rig root'}`);
    }
    pairs.set(from, to);
    matched.add(to);
    if (from !== source.rig) match(from.parent, to.parent);
  };

  const sourceSkin = source.mesh.skeleton;
  const targetSkin = target.mesh.skeleton;
  const targets = new Map(targetSkin.bones.map((bone, i) => [bone.name, i]));
  if (sourceSkin.bones.length !== targetSkin.bones.length || targets.size !== targetSkin.bones.length ||
      !sameMatrix(source.mesh.bindMatrix, target.mesh.bindMatrix)) {
    throw new Error('Incompatible skeleton or mesh bind transform');
  }
  match(source.mesh, target.mesh);
  // The node defaults can contain the take's pose. The inverse binds describe its rest rig.
  for (const [i, bone] of sourceSkin.bones.entries()) {
    const j = targets.get(bone.name);
    if (j === undefined || !sameMatrix(sourceSkin.boneInverses[i], targetSkin.boneInverses[j])) {
      throw new Error(`Incompatible rest transform at ${bone.name}`);
    }
    match(bone, targetSkin.bones[j]);
  }
  return { pairs, match };
}

function findTrackNode(rig, name) {
  const nodes = rig.getObjectsByProperty('name', name ?? '');
  return nodes.length === 1 ? nodes[0] : undefined;
}

function makeClip(source, target, name, seconds) {
  const [take] = source.rig.animations;
  // FBX takes can end one sampled frame before the nominal duration.
  if (source.rig.animations.length !== 1 || !Number.isFinite(take.duration) ||
      Math.abs(take.duration - seconds) > 1 / 24 + 1e-4) {
    throw new Error(`Expected one ${name} take of approximately ${seconds} seconds`);
  }

  const { pairs, match } = matchRig(source, target);
  const clip = take.clone();
  clip.name = name;
  const bindings = new Set();
  let hasMotion = false;
  for (const track of clip.tracks) {
    const { nodeName, objectName, propertyName, propertyIndex } = PropertyBinding.parseTrackName(track.name);
    const node = findTrackNode(source.rig, nodeName);
    const Track = transformTracks.get(propertyName);
    const stride = track.getValueSize();
    if (!node || objectName || propertyIndex !== undefined || !Track || !(track instanceof Track) ||
        stride !== (propertyName === 'quaternion' ? 4 : 3) || !track.validate() ||
        !track.values.every(Number.isFinite) ||
        !track.times.every((time, i, all) => Number.isFinite(time) && (i === 0 ? time >= 0 : time > all[i - 1]))) {
      throw new Error(`Unusable ${name} track: ${track.name}`);
    }
    if (!pairs.has(node)) match(node, findTrackNode(target.rig, nodeName));
    track.name = `${pairs.get(node).uuid}.${propertyName}`;
    if (bindings.has(track.name)) throw new Error(`Duplicate ${name} track for ${nodeName}.${propertyName}`);
    bindings.add(track.name);
    hasMotion ||= track.values.some((value, i, values) => value !== values[i % stride]);
  }
  if (!hasMotion) throw new Error(`${name} has no animated transforms`);

  // An unkeyed component uses its own take's node default, even on a shared rig.
  for (const [from, to] of pairs) {
    for (const [property, Track] of transformTracks) {
      const binding = `${to.uuid}.${property}`;
      if (!bindings.has(binding) && !from[property].equals(to[property])) {
        clip.tracks.push(new Track(binding, [0], from[property].toArray()));
      }
    }
  }
  return clip;
}

const args = process.argv.slice(2);
if (args.length !== 2) {
  throw new Error('Usage: node scripts/models/prep-rashit-apiary.mjs <looking FBX> <sitting FBX>');
}

const looking = await loadCharacter(args[0]);
const sitting = await loadCharacter(args[1]);
const animations = [makeClip(looking, looking, 'Looking', 8), makeClip(sitting, looking, 'Sitting', 7)];
const output = fileURLToPath(new URL('../../src/assets/people/rashit-apiary.glb', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'vp-rashit-apiary-'));
try {
  await writeCharacter(looking, {
    name: 'rashit-apiary', height: 1.70, triangles: 10000, resolution: 1024, simplificationError: 0.003,
    output, scratch, animations,
  });
  for (const clip of animations) console.log(`${clip.name}: ${clip.duration.toFixed(3)}s, ${clip.tracks.length} tracks`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
