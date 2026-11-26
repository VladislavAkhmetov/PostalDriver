/**
 * Run with Node and macOS sips after installing the game's dependencies:
 * node scripts/models/prep-twins.mjs <Mars Neutral Idle.fbx> <Mars Forward Pointing.fbx> \
 *   <Mars Arm Stretching.fbx> <Snickers Angry Point.fbx> <Snickers Angry Gesture.fbx>
 *
 * Use the same FBXLoader bind axes and bone names as the shared game clips.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  AnimationMixer, Box3, BufferAttribute, DoubleSide, LoopOnce,
  MeshStandardMaterial, Quaternion,
} from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'meshoptimizer';

const sources = process.argv.slice(2);
if (sources.length !== 5) {
  throw new Error('Pass Mars Neutral Idle, Forward Pointing, Arm Stretching, Snickers Angry Point and Angry Gesture FBXs.');
}

const HIPS = 'mixamorigHips';
const loader = new FBXLoader();
const exporter = new GLTFExporter();

// Capture FBXLoader's embedded bytes for sips instead of decoding them in a browser.
const images = new Map();
URL.createObjectURL = (blob) => {
  const url = 'blob:embedded/' + images.size;
  images.set(url, blob);
  return url;
};
globalThis.window = globalThis;
globalThis.document = {
  createElementNS: () => ({ addEventListener() {}, removeEventListener() {} }),
};
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => {
      this.result = result;
      this.onloadend?.();
    });
  }
};

function load(source) {
  images.clear();
  const root = loader.parse(Uint8Array.from(readFileSync(source)).buffer, '');
  root.updateMatrixWorld(true);
  const skinned = [];
  root.traverse((object) => { if (object.isSkinnedMesh) skinned.push(object); });
  const [mesh] = skinned;
  const [clip] = root.animations;
  const texture = images.get(mesh?.material.map?.image?.src) ?? images.values().next().value;
  if (skinned.length !== 1 || !mesh.material.map || images.size !== 1 || !texture ||
      root.animations.length !== 1 || !root.getObjectByName(HIPS) || !clip.duration) {
    throw new Error('Expected one textured Mixamo skin with an animation in ' + source);
  }

  const bones = new Map(mesh.skeleton.bones.map((bone) => [bone.name, {
    position: bone.position.clone(),
    worldRotation: bone.getWorldQuaternion(new Quaternion()),
    parentRotation: bone.parent.getWorldQuaternion(new Quaternion()),
  }]));
  return { root, mesh, clip, texture, flipY: mesh.material.map.flipY, bones };
}

function simplify(mesh) {
  // Welding includes UV, normal and skin attributes, so seams survive simplification.
  const geometry = mergeVertices(mesh.geometry, 1e-6);
  const [indices] = MeshoptSimplifier.simplify(
    Uint32Array.from(geometry.index.array), geometry.attributes.position.array, 3, 6500 * 3, 0.015,
  );
  const [remap, count] = MeshoptSimplifier.compactMesh(indices);
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const { array, itemSize, normalized } = attribute;
    const packed = new array.constructor(count * itemSize);
    remap.forEach((index, source) => {
      if (index < count) packed.set(array.subarray(source * itemSize, (source + 1) * itemSize), index * itemSize);
    });
    geometry.setAttribute(name, new BufferAttribute(packed, itemSize, normalized));
  }
  geometry.setIndex(Array.from(indices));
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
  mesh.geometry = geometry;
  mesh.normalizeSkinWeights();
  return indices.length / 3;
}

function makeClip(source, target, name) {
  const clip = source.clip.clone();
  clip.name = name;
  if (name === 'Idle' && source !== target) {
    const rotation = new Quaternion();
    for (const track of clip.tracks) {
      const [bone, channel] = track.name.split('.');
      const from = source.bones.get(bone);
      const to = target.bones.get(bone);
      if (!from || !to) throw new Error('Missing Mixamo bone ' + bone);
      if (channel === 'quaternion') {
        // Express the rotation relative to both rigs' bind frames. The rest-frame
        // changes on the left and right also account for the parent's axes.
        const left = to.parentRotation.clone().invert().multiply(from.parentRotation);
        const right = from.worldRotation.clone().invert().multiply(to.worldRotation);
        for (let i = 0; i < track.values.length; i += 4) {
          rotation.fromArray(track.values, i).premultiply(left).multiply(right).normalize().toArray(track.values, i);
        }
      } else if (bone === HIPS && channel === 'position') {
        const scale = to.position.y / from.position.y;
        for (let i = 0; i < track.values.length; i++) {
          const axis = i % 3;
          track.values[i] = to.position.getComponent(axis) + scale * (track.values[i] - from.position.getComponent(axis));
        }
      } else {
        throw new Error('Unexpected retarget channel ' + track.name);
      }
    }
  }
  const hips = clip.tracks.find((track) => track.name === HIPS + '.position');
  if (!hips) throw new Error('No hips translation in ' + name);
  // Align standing clips to the sole height in their opening pose. Keep the
  // original motion around that height and restore the bind pose for export.
  const mixer = new AnimationMixer(target.root);
  mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  mixer.setTime(0);
  target.root.updateMatrixWorld(true);
  const sole = new Box3().setFromObject(target.root, true).min.y;
  mixer.stopAllAction();
  target.root.updateMatrixWorld(true);
  for (let i = 1; i < hips.values.length; i += 3) hips.values[i] -= sole;
  return clip.optimize();
}

async function compressTexture(body, scratch) {
  const original = join(scratch, 'source.png');
  const texture = join(scratch, 'color.jpg');
  writeFileSync(original, Buffer.from(await body.texture.arrayBuffer()));
  const flip = body.flipY ? ['-f', 'vertical'] : [];
  execFileSync('sips', [...flip, '-Z', '768', '-s', 'format', 'jpeg',
    '-s', 'formatOptions', '88', original, '--out', texture]);
  return readFileSync(texture);
}

// Append the encoded color map to GLTFExporter's binary buffer. The FBX uses
// opaque color and the game reads the glTF base color texture for its lighting.
function embedTexture(glb, jpeg) {
  const jsonEnd = 20 + glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, jsonEnd));
  const original = glb.subarray(jsonEnd + 8);
  const bin = Buffer.alloc(Math.ceil((original.length + jpeg.length) / 4) * 4);
  original.copy(bin);
  jpeg.copy(bin, original.length);
  const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: original.length, byteLength: jpeg.length }) - 1;
  json.buffers[0].byteLength = bin.length;
  json.images = [{ bufferView, mimeType: 'image/jpeg' }];
  json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
  json.textures = [{ sampler: 0, source: 0 }];
  json.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };

  const jsonBytes = Buffer.from(JSON.stringify(json));
  const jsonChunk = Buffer.alloc(Math.ceil(jsonBytes.length / 4) * 4, 0x20);
  jsonBytes.copy(jsonChunk);
  const header = Buffer.from(glb.subarray(0, 20));
  header.writeUInt32LE(28 + jsonChunk.length + bin.length, 8);
  header.writeUInt32LE(jsonChunk.length, 12);
  const binHeader = Buffer.from(glb.subarray(jsonEnd, jsonEnd + 8));
  binHeader.writeUInt32LE(bin.length, 0);
  return Buffer.concat([header, jsonChunk, binHeader, bin]);
}

const scratch = mkdtempSync(join(tmpdir(), 'village-post-twins-'));
try {
  await MeshoptSimplifier.ready;
  const [mars, marsPoint, marsGesture, snickers, snickersAngry] = sources.map(load);
  for (const [name, body, height, sourceClips] of [
    ['mars', mars, 1.78, { Idle: mars, Point: marsPoint, Gesture: marsGesture }],
    ['snickers', snickers, 1.77, { Idle: mars, Point: snickers, Angry: snickersAngry }],
  ]) {
    const { root, mesh } = body;
    const triangles = simplify(mesh);
    const animations = Object.entries(sourceClips).map(([label, source]) => makeClip(source, body, label));
    root.scale.multiplyScalar(height / new Box3().setFromObject(root, true).max.y);
    mesh.name = name;
    mesh.material = new MeshStandardMaterial({ name, side: DoubleSide, roughness: 1, metalness: 0 });
    const bare = Buffer.from(await exporter.parseAsync(root, { binary: true, animations }));
    const glb = embedTexture(bare, await compressTexture(body, scratch));
    const output = new URL('../../src/assets/people/' + name + '-mx.glb', import.meta.url);
    writeFileSync(output, glb);
    console.log(name + ': ' + triangles + ' triangles, ' + mesh.skeleton.bones.length +
      ' joints, ' + Math.round(glb.length / 1024) + ' KiB; ' +
      animations.map(({ name, duration }) => name + ' ' + duration.toFixed(2) + 's').join(', '));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
