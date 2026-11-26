import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { MeshoptSimplifier } from 'meshoptimizer';

const images = new Map();
URL.createObjectURL = (blob) => {
  const url = `embedded:${images.size}`;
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

// FBXLoader supplies one vertex per triangle corner. Weld only identical UV
// and skin data, so remaining vertices retain their original texture and rig.
function reduce(mesh, targetTriangles, targetError) {
  const attributes = Object.entries(mesh.geometry.attributes);
  const keys = new Map();
  const corners = [];
  const count = mesh.geometry.attributes.position.count;
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const key = attributes.map(([, attr]) =>
      attr.array.subarray(i * attr.itemSize, (i + 1) * attr.itemSize).join(',')).join('|');
    if (!keys.has(key)) {
      keys.set(key, corners.length);
      corners.push(i);
    }
    indices[i] = keys.get(key);
  }

  const copy = (attr, vertices) => {
    const { array, itemSize, normalized } = attr;
    const data = new array.constructor(vertices.length * itemSize);
    vertices.forEach((i, dst) => data.set(array.subarray(i * itemSize, (i + 1) * itemSize), dst * itemSize));
    return new THREE.BufferAttribute(data, itemSize, normalized);
  };
  const positions = copy(mesh.geometry.attributes.position, corners);
  const [simplified] = MeshoptSimplifier.simplify(indices, positions.array, 3, targetTriangles * 3, targetError);
  const used = [...new Set(simplified)];
  const remap = new Map(used.map((i, dst) => [i, dst]));
  const kept = used.map((i) => corners[i]);
  const geometry = new THREE.BufferGeometry();
  for (const [name, attr] of attributes) geometry.setAttribute(name, copy(attr, kept));
  geometry.setIndex(Array.from(simplified, (i) => remap.get(i)));
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
  mesh.geometry = geometry;
  mesh.normalizeSkinWeights();
  return simplified.length / 3;
}

// Add sips' encoded JPEG as an embedded GLB image without a browser canvas.
function embedTexture(glb, jpeg) {
  const jsonEnd = 20 + glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, jsonEnd));
  const oldBin = glb.subarray(jsonEnd + 8);
  const bin = Buffer.alloc(Math.ceil((oldBin.length + jpeg.length) / 4) * 4);
  oldBin.copy(bin);
  jpeg.copy(bin, oldBin.length);
  const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: oldBin.length, byteLength: jpeg.length }) - 1;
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


/** Read a textured, single-mesh Mixamo FBX on its original bind skeleton. */
export async function loadCharacter(source) {
  images.clear();
  const data = readFileSync(source);
  const rig = new FBXLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const meshes = [];
  rig.traverse(o => { if (o.isMesh) meshes.push(o); });
  const mesh = meshes[0];
  const map = mesh?.material.map;
  if (meshes.length !== 1 || !mesh?.isSkinnedMesh || !rig.getObjectByName('mixamorigHips') || !map || images.size !== 1) {
    throw new Error(`Expected a single textured, Mixamo-skinned mesh in ${source}`);
  }
  const image = Buffer.from(await images.values().next().value.arrayBuffer());
  return { rig, mesh, image, flipY: map.flipY };
}

function normalizeAnimatedRig(rig, mesh, height) {
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  const positions = mesh.geometry.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    bounds.expandByPoint(point.fromBufferAttribute(positions, i).applyMatrix4(mesh.bindMatrix));
  }
  const span = bounds.max.y - bounds.min.y;
  if (!Number.isFinite(span) || span <= 0) throw new Error('Invalid bind-pose character height');
  const root = new THREE.Group();
  const scale = height / span;
  root.scale.setScalar(scale);
  root.position.y = -bounds.min.y * scale;
  // Keep normalization above the rig so its authored local root motion survives.
  return root.add(rig);
}

export async function writeCharacter({ rig, mesh, image, flipY }, {
  name, height, output, scratch, triangles = 6500, resolution = 512, simplificationError = 0.015, animations = [],
}) {
  await MeshoptSimplifier.ready;
  const root = animations.length ? normalizeAnimatedRig(rig, mesh, height) : rig;
  const original = join(scratch, 'source.png');
  const texture = join(scratch, 'color.jpg');
  writeFileSync(original, image);
  const flip = flipY ? ['-f', 'vertical'] : [];
  execFileSync('sips', [...flip, '-Z', String(resolution), '-s', 'format', 'jpeg', '-s', 'formatOptions', '85', original, '--out', texture]);
  const count = reduce(mesh, triangles, simplificationError);
  if (root === rig) {
    mesh.geometry.computeBoundingBox();
    rig.scale.setScalar(height / mesh.geometry.boundingBox.max.y);
  }
  mesh.name = name;
  mesh.material = new THREE.MeshStandardMaterial({ name, side: THREE.DoubleSide, roughness: 1, metalness: 0 });
  const bare = Buffer.from(await new GLTFExporter().parseAsync(root, {
    binary: true, animations, onlyVisible: animations.length === 0,
  }));
  const glb = embedTexture(bare, readFileSync(texture));
  writeFileSync(output, glb);
  console.log(`${name}: ${count} triangles, ${mesh.skeleton.bones.length} bones, ${Math.round(glb.length / 1024)} KiB`);
}
