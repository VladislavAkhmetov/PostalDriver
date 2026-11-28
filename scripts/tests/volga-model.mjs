import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { build } from 'esbuild';
import { Box3, Vector3 } from 'three';

const publicDir = new URL('../../public/', import.meta.url);
const asset = new URL('models/traffic/volga.glb', publicDir);
const noop = () => {};
const gradient = () => ({ addColorStop: noop });
const context = new Proxy({ createLinearGradient: gradient, createRadialGradient: gradient }, {
  get: (ctx, key) => ctx[key] ?? noop,
});
globalThis.document = { createElement: () => ({ getContext: () => context }) };
globalThis.self = globalThis;
globalThis.ProgressEvent = class {
  constructor(type, init) { Object.assign(this, init, { type }); }
};

// Decode the baked PNGs in the BitmapLoader shim, so comparisons sample actual atlas colors.
const paeth = (a, b, c) => {
  const p = a + b - c;
  const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
  if (da <= db && da <= dc) return a;
  return db <= dc ? b : c;
};
globalThis.createImageBitmap = async blob => {
  if (blob.type !== 'image/png') return { width: 1024, height: 1024 };
  const png = Buffer.from(await blob.arrayBuffer());
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.deepEqual([...png.subarray(24, 29)], [8, 2, 0, 0, 0], 'Expected non-interlaced RGB PNG');
  const compressed = [];
  for (let i = 8; i < png.length;) {
    const size = png.readUInt32BE(i);
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT') compressed.push(png.subarray(i + 8, i + 8 + size));
    i += size + 12;
  }
  const data = inflateSync(Buffer.concat(compressed));
  const stride = 3 * width;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const offset = y * stride;
    const scan = offset + y;
    const filter = data[scan];
    assert.ok(filter <= 4);
    for (let x = 0; x < stride; x++) {
      const a = x >= 3 ? pixels[offset + x - 3] : 0;
      const b = y > 0 ? pixels[offset + x - stride] : 0;
      const c = x >= 3 && y > 0 ? pixels[offset + x - stride - 3] : 0;
      let prediction = 0;
      if (filter === 1) prediction = a;
      if (filter === 2) prediction = b;
      if (filter === 3) prediction = (a + b) >> 1;
      if (filter === 4) prediction = paeth(a, b, c);
      pixels[offset + x] = data[scan + x + 1] + prediction;
    }
  }
  return { width, height, pixels };
};

let requests = 0, resume;
const download = new Promise(resolve => { resume = resolve; });
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.href !== asset.href) return nativeFetch(input, init);
  requests++;
  await download;
  return new Response(await readFile(asset));
};

const { outputFiles: [bundle] } = await build({
  stdin: { contents: `export { buildVolga } from './src/world/Volga';
    export { setHeadlightGlow, setHighBeam } from './src/world/Headlights';`,
  resolveDir: fileURLToPath(new URL('../..', import.meta.url)) },
  bundle: true, write: false, platform: 'node', format: 'esm',
  define: { 'import.meta.env.BASE_URL': JSON.stringify(publicDir.href) },
});
const { buildVolga, setHeadlightGlow, setHighBeam } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);
const [stock, white, gray] = ['stock', 'white', 'gray'].map(buildVolga);
const models = [stock, white, gray];
assert.deepEqual(models.map(model => model.kind), ['volga', 'volga', 'volga']);
assert.deepEqual(models.map(model => model.group.userData.color), ['stock', 'white', 'gray']);
assert.equal(stock.axles.length, 4);
const pivots = stock.axles.map(({ pivot }) => pivot);
const spinPhase = stock.axles.map(({ pivot }, i) => pivot.rotation.x = (i + 1) * .17);
for (const pivot of pivots) assert.equal(pivot.children.length, 2, 'Cold fallback has independently spinning tires');
stock.group.visible = false;
stock.tail.emissiveIntensity = 1.6;
resume();
for (let i = 0; !models.every(model => model.group.getObjectByName('Body')) && i < 200; i++) {
  await new Promise(resolve => setTimeout(resolve, 25));
}
const bodies = models.map(model => model.group.getObjectByName('Body'));
assert.ok(bodies.every(Boolean), 'Each variant was installed from the real GLB');
assert.equal(requests, 1, 'Concurrent requests load one GLB');
assert.equal(stock.group.visible, false, 'A hidden pool entry stays hidden through loading');
assert.deepEqual(stock.axles.map(({ pivot }) => pivot), pivots, 'The original pivots survive loading');
assert.deepEqual(pivots.map(pivot => pivot.rotation.x), spinPhase);
assert.equal(stock.tail.emissiveIntensity, 1.6, 'Loading preserves the brake state');
assert.equal(white.tail.emissiveIntensity, 0);
assert.equal(gray.tail.emissiveIntensity, 0);
for (const model of models) {
  assert.equal(model.group.getObjectByName('Brake_Lenses').material, model.tail);
  assert.equal(model.tail.emissiveMap, stock.tail.emissiveMap, 'Only the immutable lens texture is shared');
}
assert.equal(new Set(models.map(model => model.tail)).size, 3);
assert.ok(bodies.every(body => body.geometry === bodies[0].geometry));
assert.equal(new Set(bodies.map(({ material }) => material.map)).size, 3, 'Separate diffuse textures');
assert.ok(bodies.every(({ material }) => material.normalMap === bodies[0].material.normalMap));
const warm = buildVolga('white');
const warmBody = warm.group.getObjectByName('Body');
assert.ok(warmBody, 'Warm cache installs synchronously');
assert.notEqual(warmBody, bodies[1]);
assert.equal(warmBody.material, bodies[1].material, 'The same paint shares one immutable material');
assert.notEqual(warm.tail, white.tail);

function pixel(texture, u, v) {
  const { width, height, pixels } = texture.image;
  const start = (Math.floor(v * height) * width + Math.floor(u * width)) * 3;
  return [...pixels.subarray(start, start + 3)];
}
const atlases = bodies.map(body => body.material.map);
for (const [u, v] of [[.098, .342], [.176, .507]]) {
  const [sand, pale, neutral] = atlases.map(atlas => pixel(atlas, u, v));
  assert.ok(sand[0] > sand[1] + 15 && sand[1] > sand[2] + 25, 'Sand-beige factory paint');
  assert.ok(pale.every(channel => channel > 210));
  assert.ok(neutral.every(channel => channel > 95 && channel < 135));
}
for (const [label, u, v] of [
  ['glass', .495, .274], ['tire', .118, .184], ['left headlamp', .9803, .41292],
  ['right headlamp', .60397, .29234], ['stop lamp', .83849, .24495], ['chrome', .22155, .2023],
  ['left marker', .88475, .35122], ['right marker', .3105, .5271],
]) {
  const [original, pale, neutral] = atlases.map(atlas => pixel(atlas, u, v));
  assert.deepEqual(pale, original, `White variant preserves ${label}`);
  assert.deepEqual(neutral, original, `Gray variant preserves ${label}`);
}
assert.deepEqual(pixel(stock.tail.emissiveMap, .83849, .24495), [255, 255, 255]);
assert.deepEqual(pixel(stock.tail.emissiveMap, .70399, .06745), [255, 255, 255]);
assert.deepEqual(pixel(stock.tail.emissiveMap, .83831, .23818), [0, 0, 0], 'No braking emission from amber lens');
assert.deepEqual(pixel(stock.tail.emissiveMap, .3105, .5271), [0, 0, 0]);

setHeadlightGlow(1);
const dippedPool = stock.lights.children.find(mesh => mesh.isMesh && mesh.position.y === .07);
assert.ok(dippedPool.position.z > stock.length / 2 && dippedPool.material.opacity > 0);
setHighBeam(stock.lights, 1, 1);
assert.ok(stock.lights.getObjectByName('highbeam').visible);
assert.equal(white.lights.getObjectByName('highbeam').visible, false);

const geometryBox = mesh => new Box3().setFromBufferAttribute(mesh.geometry.attributes.position);
const body = bodies[0];
const hull = geometryBox(body);
assert.ok(hull.min.y > .15, 'The body has no stationary wheel copies');
let triangles = (body.geometry.index.count + stock.group.getObjectByName('Brake_Lenses').geometry.index.count) / 3;
for (const [i, { pivot, r }] of stock.axles.entries()) {
  const [wheel] = pivot.children;
  assert.equal(pivot.children.length, 1);
  assert.equal(wheel.geometry, white.axles[i].pivot.children[0].geometry);
  assert.equal(wheel.material.map, atlases[0], 'Tires and hubcaps use the stock texture for every paint');
  assert.ok(wheel.position.lengthSq() === 0);
  assert.ok(Math.abs(pivot.position.y - r) < 1e-6);
  assert.ok(r > .31 && r < .34);
  assert.ok(i < 2 ? pivot.position.z > 1.5 : pivot.position.z < -1.25, 'Front axle leads in +Z');
  const bounds = geometryBox(wheel);
  assert.ok(Math.abs(bounds.min.y + r) < 1e-5);
  assert.ok(Math.abs(bounds.min.x + bounds.max.x) < 1e-6, 'Pivot centered across wheel width');
  triangles += wheel.geometry.index.count / 3;
  hull.union(bounds.translate(pivot.position));

  const bottom = new Vector3(0, -r, 0);
  pivot.rotation.x = 0;
  assert.ok(Math.abs(pivot.localToWorld(bottom.clone()).y) < 1e-6);
  pivot.rotation.x = Math.PI / 2;
  const turned = pivot.localToWorld(bottom);
  assert.ok(Math.abs(turned.x - pivot.position.x) < 1e-6);
  assert.ok(Math.abs(turned.z - (pivot.position.z - r)) < 1e-6, 'Forward roll moves the tread back at the contact');
  assert.equal(warm.axles[i].pivot.rotation.x, 0);
}
stock.group.updateMatrixWorld(true);
assert.ok(body.matrixWorld.equals(warmBody.matrixWorld), 'The static mesh stays put as all four tires turn');
assert.equal(triangles, 48578, 'Every authored triangle appears exactly once across body, brake lenses and wheels');
const dimensions = hull.getSize(new Vector3());
assert.ok(Math.abs(dimensions.z - stock.length) < 1e-5 && Math.abs(dimensions.x - stock.width) < 1e-5);
assert.ok(Math.abs(hull.min.y) < 1e-5 && Math.abs(hull.min.z + hull.max.z) < 1e-5);
console.log(`Volga GLB passed: ${dimensions.z.toFixed(3)} × ${dimensions.x.toFixed(3)} m, three paint maps, four original wheels, isolated brake and stable pool upgrade.`);
