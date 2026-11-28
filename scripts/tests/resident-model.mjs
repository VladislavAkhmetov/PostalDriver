import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const bundle = await build({
  stdin: { contents: `
    export { ResidentModel } from './src/world/ResidentModel';
    export { Bucket } from './src/core/geom';
    export { haystack } from './src/world/Props';
    export { neighbourMotorcycle } from './src/world/Urmanly';
    export { makeHayMeadow } from './src/world/HorseErrands';
    export { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
    export * as T from 'three';
  `, resolveDir: process.cwd() },
  define: { 'import.meta.env.BASE_URL': '"./"' },
  platform: 'node', format: 'esm', bundle: true, write: false,
});
const { ResidentModel, Bucket, haystack, neighbourMotorcycle, makeHayMeadow, GLTFLoader, T } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-6, `${actual} should be ${expected}`);
const flushLoads = () => new Promise(resolve => setImmediate(resolve));
const loads = [];
const waits = new Map();
const originalLoad = GLTFLoader.prototype.loadAsync;
const originalNow = Date.now;
const originalWarn = console.warn;
const warnings = [];
let now = 10;
Date.now = () => now;
console.warn = (...values) => warnings.push(values);
GLTFLoader.prototype.loadAsync = url => {
  assert.match(url, /^\.\/models\/residents\/[a-z-]+\.glb$/);
  loads.push(url.split('/').pop());
  return new Promise((resolve, reject) => waits.set(loads.at(-1), { resolve, reject }));
};

function person() {
  const scene = new T.Group();
  const geometry = new T.BoxGeometry(1, 2, .3);
  const material = new T.MeshStandardMaterial({ map: new T.Texture() });
  const hips = new T.Bone(), hand = new T.Bone();
  hips.name = 'mixamorigHips';
  hand.name = 'mixamorigLeftHand';
  hips.add(hand);
  for (const [key, type, fn] of [
    ['skinIndex', T.Uint16BufferAttribute, i => [i < 12 ? 0 : 1, 0, 0, 0]],
    ['skinWeight', T.Float32BufferAttribute, () => [1, 0, 0, 0]],
  ]) {
    geometry.setAttribute(key, new type(Array.from({ length: 24 }, (_, i) => fn(i)).flat(), 4));
  }
  const mesh = new T.SkinnedMesh(geometry, material);
  mesh.add(hips);
  mesh.bind(new T.Skeleton([hips, hand]));
  scene.add(mesh);
  const animations = [['Idle', 0, 2], ['Walk', 1, 3], ['Sit', 2, 4]].map(([name, x, duration]) =>
    new T.AnimationClip(name, duration, [
      new T.VectorKeyframeTrack('mixamorigLeftHand.position', [0, duration], [x, 0, 0, x, 0, 0]),
    ]));
  return { scene, animations };
}

function prop(width, height, length) {
  const scene = new T.Group();
  const mesh = new T.Mesh(new T.BoxGeometry(width, height, length), new T.MeshStandardMaterial());
  mesh.position.set(.3, 1, -.5);
  scene.add(mesh);
  return { scene, animations: [] };
}

async function residentAsset(kind) {
  const bytes = await readFile(new URL(`../../public/models/residents/${kind}.glb`, import.meta.url));
  // Decode the real geometry and material in Node, where the JPEG has no browser image decoder.
  const loader = new GLTFLoader().register(() => ({ name: 'test-texture', loadTexture: async () => new T.Texture() }));
  return loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
}

const findSkinned = model => {
  let mesh;
  model.group.traverse(child => { if (child.isSkinnedMesh) mesh = child; });
  assert(mesh);
  return mesh;
};

async function verifyScarf(kind, height, face, hair) {
  const asset = await residentAsset(kind);
  const residents = [0, 1, 2, 3, 1].map(tint => new ResidentModel(kind, tint));
  residents.forEach(model => model.update(0));
  waits.get(`${kind}.glb`).resolve(asset);
  await flushLoads();
  residents.forEach(model => model.update(0));
  const [plain, ...variants] = residents.map(findSkinned);
  const { position } = plain.geometry.attributes;
  const mask = variants[0].geometry.getAttribute('scarfWeight');
  assert.equal(plain.geometry.getAttribute('scarfWeight'), undefined);
  assert.equal(variants[0].material, variants[3].material);
  assert.equal(variants[0].geometry, variants[3].geometry);
  assert.equal(mask.count, position.count);
  const dyes = variants.slice(0, 3).map(mesh => {
    assert.equal(mesh.material.map, plain.material.map);
    assert.equal(mesh.geometry.getAttribute('scarfWeight'), mask);
    assert.equal(mesh.material.vertexColors, true);
    const shader = { vertexShader: T.ShaderLib.standard.vertexShader, fragmentShader: T.ShaderLib.standard.fragmentShader, uniforms: {} };
    mesh.material.onBeforeCompile(shader);
    assert.match(shader.vertexShader, /vScarfWeight = scarfWeight/);
    assert.match(shader.fragmentShader, /sampledDiffuseColor\.rgb = mix\(scanned, .*cloth \* vScarfWeight\)/);
    return shader.uniforms.scarfDye.value.toArray().join(',');
  });
  assert.equal(new Set(dyes).size, 3);

  function checkRegion(label, includes, check) {
    let count = 0;
    for (let i = 0; i < position.count; i++) {
      if (!includes(Math.abs(position.getX(i)), position.getY(i), position.getZ(i))) continue;
      assert(check(mask.getX(i), i), `${kind}: unexpected dye weight at ${label} vertex ${i}`);
      count++;
    }
    assert(count > 5, `${kind}: too few ${label} vertices in the real mesh`);
    return count;
  }
  const unchanged = (weight, i) => weight === 0 && variants.every(mesh =>
    [0, 1, 2].every(channel => mesh.geometry.getAttribute('color').getComponent(i, channel) === 1));
  checkRegion('face', (x, y, z) => x < .045 && y > face[0] && y < face[1] && z > .072, unchanged);
  checkRegion('hair', (x, y, z) => x < .045 && y > hair[0] && y < hair[1] && z > .073, unchanged);
  checkRegion('hands', (x, y) => x > .43 && y > .82, unchanged);
  const crown = checkRegion('crown', (x, y) => x < .09 && y > height - .018, weight => weight > .9);
  const back = checkRegion('back of scarf', (x, y, z) => x < .08 && y > height - .24 && z < -.085, weight => weight > .9);
  const sides = checkRegion('sides of scarf', (x, y, z) =>
    x > .08 && x < .11 && y > height - .18 && y < height - .07 && z < .022, weight => weight > .9);
  console.log(`${kind}: scarf vertices in fully dyed samples — crown ${crown}, back ${back}, sides ${sides}.`);
}

try {
  const first = new ResidentModel('guy', 2);
  const second = new ResidentModel('guy', 2);
  const baseline = new ResidentModel('guy');
  first.play('Walk');
  assert.deepEqual(loads, []);
  first.update(0);
  second.update(0);
  assert.deepEqual(loads, ['guy.glb']);
  assert.equal(first.clipDuration, 0);
  waits.get('guy.glb').resolve(person());
  await flushLoads();
  first.update(.3);
  second.update(.1);
  baseline.update(0);
  near(first.clipTime, .3);
  assert.equal(first.clipDuration, 3);
  assert.equal(second.clipDuration, 2);
  const hand = first.bone('LeftHand');
  assert(hand);
  assert.notEqual(hand, second.bone('LeftHand'));
  near(hand.position.x, 1);
  near(second.bone('LeftHand').position.x, 0);
  assert.equal(first.bone('nonexistent'), undefined);
  const skinnedMesh = model => model.group.children[0].children[0];
  const tinted = skinnedMesh(first), untinted = skinnedMesh(baseline);
  assert.equal(tinted.frustumCulled, false);
  assert.equal(tinted.geometry, skinnedMesh(second).geometry);
  assert.equal(tinted.material, skinnedMesh(second).material);
  assert.equal(tinted.material.map, untinted.material.map);
  assert.equal(untinted.geometry.getAttribute('color'), undefined);
  assert.equal(tinted.geometry.getAttribute('scarfWeight'), undefined);
  assert(tinted.geometry.getAttribute('color').getY(0) < 1);
  assert.deepEqual([0, 1, 2].map(i => tinted.geometry.getAttribute('color').getComponent(13, i)), [1, 1, 1]);

  first.play('Sit');
  first.update(.11);
  near(hand.position.x, 1.5);
  first.play('Idle');
  first.update(0);
  near(hand.position.x, 1.5);
  first.update(.22);
  near(hand.position.x, 0);
  first.play('unavailable');
  assert.equal(first.clipDuration, 2);

  const retry = new ResidentModel('boy');
  const missing = new ResidentModel('footballer');
  retry.update(0);
  missing.update(0);
  waits.get('boy.glb').reject(Object.assign(new Error('service unavailable'), { response: { status: 503 } }));
  waits.get('footballer.glb').reject(Object.assign(new Error('missing'), { response: { status: 404 } }));
  await flushLoads();
  retry.update(0);
  assert.equal(loads.filter(name => name === 'boy.glb').length, 1);
  now += 1100;
  retry.update(0);
  missing.update(0);
  assert.equal(loads.filter(name => name === 'boy.glb').length, 2);
  waits.get('boy.glb').reject(new TypeError('Failed to fetch'));
  await flushLoads();
  now += 1100;
  retry.update(0);
  missing.update(0);
  assert.equal(loads.filter(name => name === 'boy.glb').length, 2);
  assert.equal(loads.filter(name => name === 'footballer.glb').length, 1);
  assert.equal(warnings.length, 2);

  await verifyScarf('woman', 1.63, [1.397, 1.557], [1.558, 1.598]);
  await verifyScarf('granny', 1.55, [1.320, 1.474], [1.476, 1.520]);

  const at = { x: 10, y: .5, z: 20, rot: 0 };
  const fallbackCalls = [];
  const fake = { add: key => fallbackCalls.push(key) };
  const fakeCols = [];
  haystack(fake, at, () => .5, fakeCols);
  neighbourMotorcycle(fake, at, fakeCols);
  assert.deepEqual(fallbackCalls, ['hay', ...Array(14).fill('flat')]);

  globalThis.window = {};
  const bucket = new Bucket();
  const cols = [];
  let rolls = 0;
  haystack(bucket, at, () => { rolls++; return .5; }, cols);
  neighbourMotorcycle(bucket, at, cols);
  assert.equal(rolls, 3);
  assert.deepEqual(cols, fakeCols);
  const group = bucket.build({ flat: new T.MeshLambertMaterial(), hay: new T.MeshLambertMaterial() });
  const meadow = makeHayMeadow({ height: () => 0 }, new T.Vector3(), 0, []);
  assert.equal(meadow.children.filter(child => child.name === 'ResidentHaystack').length, 3);
  group.updateMatrixWorld(true);
  const hay = group.getObjectByName('ResidentHaystack');
  const bike = group.getObjectByName('NeighbourMotorcycle');
  const camera = new T.PerspectiveCamera();
  function view(x, z) {
    camera.position.set(x, .5, z);
    camera.updateMatrixWorld();
    hay.update(camera);
    bike.update(camera);
  }
  view(500, 500);
  assert(!loads.includes('hay.glb') && !loads.includes('sidecar.glb'));
  view(10, -58);
  assert(loads.includes('hay.glb') && !loads.includes('sidecar.glb'));
  view(12, 15);
  assert(hay.children[0].visible && bike.children[0].visible);
  waits.get('hay.glb').resolve(prop(2, 3, 2.5));
  waits.get('sidecar.glb').resolve(prop(2, 1, 3));
  await flushLoads();
  view(12, 15);
  assert(hay.levels[0].object.visible && !hay.levels[1].object.visible);
  assert(bike.levels[0].object.visible && !bike.levels[1].object.visible);
  const hayBounds = new T.Box3().setFromObject(hay.levels[0].object);
  const haySize = hayBounds.getSize(new T.Vector3());
  near(haySize.y, 4);
  assert.notEqual(hay.rotation.y, at.rot);
  near(haySize.z, 4.2 * Math.abs(Math.cos(hay.rotation.y)) + 3.36 * Math.abs(Math.sin(hay.rotation.y)));
  near(hayBounds.min.y, at.y - .1);
  const bikeBounds = new T.Box3().setFromObject(bike.levels[0].object);
  const bikeSize = bikeBounds.getSize(new T.Vector3());
  near(bikeSize.x, 2.6);
  assert(bikeSize.z <= 1.9);
  near(bikeBounds.min.y, at.y);
  near(bikeBounds.getCenter(new T.Vector3()).z, at.z + .45);
  view(500, 500);
  assert(!hay.levels[0].object.visible && hay.levels[1].object.visible);
  assert(!bike.levels[0].object.visible && bike.levels[1].object.visible);
  view(12, 15);
  assert.equal(loads.filter(name => name === 'hay.glb').length, 1);
  assert.equal(loads.filter(name => name === 'sidecar.glb').length, 1);
} finally {
  delete globalThis.window;
  GLTFLoader.prototype.loadAsync = originalLoad;
  Date.now = originalNow;
  console.warn = originalWarn;
}
console.log('PASS: resident loading, skin/animation isolation, real scarf masks, bounded retry, and static prop LOD/placement.');
