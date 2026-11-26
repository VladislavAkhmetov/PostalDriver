import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnimationMixer, Box3, BufferAttribute } from 'three';
import { loadCharacter, writeCharacter } from './prep-mixamo-character.mjs';

const takes = {
  Idle: 'Idle',
  Talking: 'Talking',
  Walk: 'Walk',
  WalkStop: 'Catwalk Walk Stop',
  HandRaise: 'Hand Raising',
  Sitting: 'Female Sitting Pose',
};
const hipsChannel = 'mixamorigHips.position';
const resolution = 2048;
const defaultOutput = fileURLToPath(new URL('../../src/assets/people/alia-mx.glb', import.meta.url));
const scratchRoot = fileURLToPath(new URL('../../.ai-work/aliaconvert/', import.meta.url));

function findSources() {
  const uploads = process.env.ALIA_UPLOADS ?? join(homedir(), '.paseo', 'uploads');
  const folders = readdirSync(uploads, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('upload_'));
  return Object.fromEntries(Object.entries(takes).map(([name, take]) => {
    const filename = `aliya ${take}.fbx`;
    const matches = folders.map(({ name }) => join(uploads, name, filename)).filter(existsSync);
    if (matches.length !== 1) throw new Error(`Expected one ${filename} under ${uploads}; found ${matches.length}`);
    return [name, matches[0]];
  }));
}

function readAtlas(path) {
  const png = readFileSync(path);
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  if (png.length < 24 || !png.subarray(0, 8).equals(signature) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(`Expected a PNG atlas at ${path}`);
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width !== height || width < resolution) throw new Error(`Expected a square atlas at least ${resolution}px wide`);
  return png;
}

function removeTriangles(mesh, path) {
  const geometry = mesh.geometry;
  const vertices = geometry.getAttribute('position').count;
  if (geometry.index || vertices % 3 !== 0) throw new Error('Expected a non-indexed triangle mesh from FBXLoader');
  const triangles = vertices / 3;
  const mask = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(mask) || mask.some((index) => !Number.isInteger(index) || index < 0 || index >= triangles)) {
    throw new Error(`Expected a JSON array of zero-based triangle indices (0–${triangles - 1}) in ${path}`);
  }
  const removed = new Set(mask);
  if (removed.size === triangles) throw new Error('The triangle mask removes the entire mesh');
  if (removed.size === 0) return 0;

  // Each ID refers to three consecutive corners in the original FBXLoader arrays.
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const { array, itemSize, normalized } = attribute;
    const stride = 3 * itemSize;
    const kept = new array.constructor((triangles - removed.size) * stride);
    let dest = 0;
    for (let triangle = 0; triangle < triangles; triangle++) {
      if (removed.has(triangle)) continue;
      const start = triangle * stride;
      kept.set(array.subarray(start, start + stride), dest);
      dest += stride;
    }
    geometry.setAttribute(name, new BufferAttribute(kept, itemSize, normalized));
  }
  geometry.clearGroups();
  return removed.size;
}

function makeClip(source, body, name) {
  const from = source.mesh.skeleton;
  const to = body.mesh.skeleton;
  const bones = new Set(to.bones.map((bone) => bone.name));
  if (!source.mesh.bindMatrix.equals(body.mesh.bindMatrix) || from.bones.length !== to.bones.length ||
      from.bones.some((bone, i) => {
        const target = to.bones[i];
        return bone.name !== target.name || bone.parent.name !== target.parent.name ||
          !bone.matrix.equals(target.matrix) || !from.boneInverses[i].equals(to.boneInverses[i]);
      })) {
    throw new Error(`Incompatible Mixamo bind rig for ${name}`);
  }
  const [take] = source.rig.animations;
  if (source.rig.animations.length !== 1 || !(take.duration > 0) || !take.validate()) {
    throw new Error(`Expected one valid animation in the ${name} FBX`);
  }
  const clip = take.clone();
  clip.name = name;
  for (const track of clip.tracks) {
    const [bone, property] = track.name.split('.');
    if (!bones.has(bone) || (property !== 'quaternion' && track.name !== hipsChannel)) {
      throw new Error(`Unexpected track in ${name}: ${track.name}`);
    }
  }
  const hips = clip.tracks.find((track) => track.name === hipsChannel);
  if (!hips) throw new Error(`Missing hips translation in ${name}`);
  const { values } = hips;
  if (name === 'Walk' || name === 'WalkStop') {
    // The game moves the character along the road. Keep the authored vertical motion.
    for (let i = 0; i < values.length; i += 3) {
      values[i] = values[0];
      values[i + 2] = values[2];
    }
  }

  // Fit the sole of the opening pose to the bind-pose floor, retaining the
  // seated hip height relative to the feet for People.seat().
  const floor = new Box3().setFromBufferAttribute(body.mesh.geometry.getAttribute('position'))
    .applyMatrix4(body.mesh.bindMatrix).min.y;
  const mixer = new AnimationMixer(body.rig);
  mixer.clipAction(clip).play();
  mixer.update(0);
  body.rig.updateMatrixWorld(true);
  const sole = new Box3().setFromObject(body.rig, true).min.y;
  mixer.stopAllAction();
  body.rig.updateMatrixWorld(true);
  for (let i = 1; i < values.length; i += 3) values[i] += floor - sole;
  return clip.optimize();
}

const [atlasPath, maskPath, output = defaultOutput, ...extra] = process.argv.slice(2);
if (!atlasPath || !maskPath || extra.length) {
  throw new Error('Usage: node scripts/models/prep-alia.mjs <painted.png> <remove.json> [output.glb]');
}

const image = readAtlas(atlasPath);
const sources = findSources();
const body = await loadCharacter(sources.Idle);
const removed = removeTriangles(body.mesh, maskPath);
const animations = [];
for (const [name, path] of Object.entries(sources)) {
  const source = name === 'Idle' ? body : await loadCharacter(path);
  animations.push(makeClip(source, body, name));
}

mkdirSync(scratchRoot, { recursive: true });
const scratch = mkdtempSync(join(scratchRoot, 'export-'));
try {
  await writeCharacter({ ...body, image }, {
    name: 'alia', height: 1.64, output, scratch, resolution,
    triangles: 10000, simplificationError: 0.003, animations,
  });
  console.log(`Removed ${removed} original triangles. Clips: ${animations.map((clip) =>
    `${clip.name} (${clip.duration.toFixed(3)}s)`).join(', ')}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
