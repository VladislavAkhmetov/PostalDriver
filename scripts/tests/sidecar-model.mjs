import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Box3, Raycaster, Triangle, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const publicDir = new URL('../../public/', import.meta.url);
const noop = () => {};
const gradient = () => ({ addColorStop: noop });
const context = new Proxy({ createLinearGradient: gradient, createRadialGradient: gradient }, {
  get: (ctx, key) => ctx[key] ?? noop,
});
globalThis.document = { createElement: () => ({ getContext: () => context }) };
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1024, height: 1024 });
globalThis.ProgressEvent = class {
  constructor(type, init) { Object.assign(this, init, { type }); }
};

let requests = 0, release;
const downloading = new Promise(resolve => { release = resolve; });
const nativeFetch = globalThis.fetch;
globalThis.fetch = async input => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'file:') return nativeFetch(input);
  if (url.pathname.endsWith('/traffic-sidecar.glb')) {
    requests++;
    await downloading;
  }
  return new Response(await readFile(url));
};

const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { buildSidecar } from './src/world/Sidecar.ts';",
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)) },
  bundle: true, write: false, platform: 'node', format: 'esm',
  define: { 'import.meta.env.BASE_URL': JSON.stringify(publicDir.href) },
});
const { buildSidecar } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);

const first = buildSidecar('#495a43');
const second = buildSidecar('#625043');
assert.equal(first.kind, 'sidecar');
assert.equal(first.axles.length, 3, 'All three axles exist before the GLB download');
assert.ok(first.axles.every(({ pivot }) => pivot.children.length === 2), 'Immediate wheels and hubs');
const pivots = first.axles.map(({ pivot }) => pivot);
const angle = first.axles.map(({ pivot }, i) => pivot.rotation.x = .27 * (i + 1));
first.group.visible = false;
release();
for (let i = 0; !first.group.getObjectByName('Rider') && i < 150; i++) {
  await new Promise(resolve => setTimeout(resolve, 20));
}

const rider = first.group.getObjectByName('Rider');
const helmet = first.group.getObjectByName('Helmet');
const body = first.group.getObjectByName('Motorcycle_and_sidecar_body');
const fender = first.group.getObjectByName('Original_sidecar_fender');
const fixedAxle = first.group.getObjectByName('Fixed_sidecar_axle');
assert.ok(rider && helmet && body && fender && fixedAxle, 'Textured body, repaired fender, fixed axle and seated rider loaded');
assert.equal(requests, 1, 'Concurrent models share one download');
assert.equal(first.group.visible, false, 'A parked pool entry stays hidden through the upgrade');
assert.deepEqual(first.axles.map(({ pivot }) => pivot), pivots, 'The axle objects survive loading');
assert.deepEqual(first.axles.map(({ pivot }) => pivot.rotation.x), angle, 'No wheel phase reset');
assert.notEqual(second.tail, first.tail, 'Brake emission stays per vehicle');
const warm = buildSidecar('#495a43');
assert.ok(warm.group.getObjectByName('Rider'), 'Warm cache is synchronous');
assert.notEqual(warm.group.getObjectByName('Rider'), rider);
const source = await new GLTFLoader().loadAsync(new URL('models/residents/sidecar.glb', publicDir).href);
const originalBody = source.scene.getObjectByName('Motorcycle_and_sidecar_body');
const originalFender = source.scene.getObjectByName('Original_sidecar_fender');
const originalWheel = source.scene.getObjectByName('Repaired_sidecar_wheel_and_axle');
const vertices = mesh => Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) =>
  new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, i));
const near = (a, b, epsilon = 1e-5) => a.distanceTo(b) < epsilon;
const origin = new Vector3(-.0647042, 0, .1532789);
const verticesOriginalFender = vertices(originalFender);
assert.ok(vertices(fender).every((p, i) => near(p.add(origin), verticesOriginalFender[i])));
const onSpare = ({ x, y, z }) => x < -.10 && y > .88 && z < -.33;
const originalSpare = vertices(originalBody).filter(onSpare);
const staticSpare = vertices(body).map(p => p.add(origin)).filter(onSpare);
assert.equal(staticSpare.length, originalSpare.length);
assert.ok(staticSpare.length > 100 && staticSpare.every((p, i) => near(p, originalSpare[i])));
function faceCorners(mesh, indices) {
  const points = vertices(mesh);
  return Array.from(indices, index => points[index].clone());
}
const repairedFaces = originalWheel.geometry.index.array;
const approvedWheel = faceCorners(originalWheel, repairedFaces.subarray(0, -64 * 3));
const approvedStub = faceCorners(originalWheel, repairedFaces.subarray(-64 * 3));
assert.ok(faceCorners(fixedAxle, fixedAxle.geometry.index.array)
  .every((p, i) => near(p.add(origin), approvedStub[i])), 'Author’s fixed sidecar axle is preserved');

for (const [i, { pivot, r }] of first.axles.entries()) {
  const [wheel] = pivot.children;
  assert.equal(pivot.children.length, 1);
  assert.equal(wheel.geometry, warm.axles[i].pivot.children[0].geometry, 'Clones share GLB geometry');
  assert.equal(pivot.position.y, r);
  assert.ok(Math.abs(new Box3().setFromBufferAttribute(wheel.geometry.attributes.position).min.y + r) < 1e-5);
  assert.ok(vertices(wheel).every(p => Math.abs(p.x) < .11 && Math.hypot(p.y, p.z) < r + .018));
  pivot.rotation.x = 0;
}
const [back, front, sidecar] = pivots;
assert.ok(front.position.z > back.position.z + 1.5 && front.position.x > 0 && sidecar.position.x < 0);
assert.ok(faceCorners(sidecar.children[0], sidecar.children[0].geometry.index.array)
  .every((p, i) => near(p.add(sidecar.position).add(origin), approvedWheel[i])), 'Repaired tread, spokes and drum are retained');
const hull = new Box3().setFromObject(body).union(new Box3().setFromObject(fender));
for (const pivot of pivots) hull.union(new Box3().setFromObject(pivot));
const bounds = hull.getSize(new Vector3());
assert.ok(Math.abs(bounds.z - first.length) < .02 && Math.abs(bounds.x - first.width) < .002);
assert.ok(Math.abs(hull.min.y) < 1e-5);
assert.ok(hull.min.z < -1.21 && hull.max.z > 1.20, 'Centred footprint in +Z forward convention');

// The spare is part of the static body. Rotate each independent wheel without changing its axle position or the body.
first.group.updateMatrixWorld(true);
const stable = [body, rider, helmet, fixedAxle].map(mesh => mesh.matrixWorld.clone());
for (const [i, pivot] of pivots.entries()) {
  const point = vertices(pivot.children[0]).find(p => p.y < -.31).clone();
  const before = pivot.localToWorld(point.clone());
  pivot.rotation.x = (i + 1) * Math.PI / 2;
  const after = pivot.localToWorld(point);
  assert.equal(after.x, before.x);
  assert.ok(after.distanceTo(before) > .4);
  assert.equal(warm.axles[i].pivot.rotation.x, 0);
}
first.group.updateMatrixWorld(true);
[body, rider, helmet, fixedAxle].forEach((mesh, i) => assert.ok(mesh.matrixWorld.equals(stable[i])));

// Contact probes are in the source coordinate frame. Verify the actual baked surfaces.
const downward = new Vector3(0, -1, 0), upward = new Vector3(0, 1, 0);
const probe = (object, x, y, z, direction) =>
  new Raycaster(new Vector3(x, y, z).sub(origin), direction).intersectObject(object)[0]?.point.y;
for (const [x, z] of [[.292, .015], [.744, -.011]]) {
  const peg = probe(body, x, .35, z, downward);
  const sole = probe(rider, x, .28, z, upward);
  assert.ok(Math.abs(sole - peg) < .012, 'A boot rests on each peg');
}
const saddleGap = (x, z) => probe(rider, x, .82, z, upward) - probe(body, x, 1.12, z, downward);
assert.ok([.44, .45, .46, .47].some(x => Math.abs(saddleGap(x, -.20)) < .02));
function surfaceDistance(object, point) {
  let distance = Infinity;
  const triangle = new Triangle(), nearest = new Vector3();
  object.traverse(mesh => {
    if (!mesh.isMesh) return;
    const points = vertices(mesh), indices = mesh.geometry.index.array;
    for (let i = 0; i < indices.length; i += 3) {
      triangle.set(points[indices[i]], points[indices[i+1]], points[indices[i+2]]);
      if (triangle.getArea() < 1e-10) continue;
      distance = Math.min(distance, triangle.closestPointToPoint(point, nearest).distanceTo(point));
    }
  });
  return distance;
}
for (const grip of [[.182, 1.145, .473], [.852, 1.154, .428]]) {
  const gap = surfaceDistance(rider, new Vector3(...grip).sub(origin));
  assert.ok(gap < .025, `Hand wraps source grip at ${grip.join(', ')} (gap ${gap.toFixed(3)} m)`);
}
const helmetBox = new Box3().setFromObject(helmet);
assert.ok(helmetBox.min.y > 1.55 && helmetBox.max.y > 1.85);
assert.ok(helmet.children.length >= 4, 'Open helmet shell, rim, leather and buckle');
console.log(`Traffic sidecar passed: ${bounds.x.toFixed(3)} × ${bounds.z.toFixed(3)} m, three axles, fixed spare and axle, seated rider, shared asset and pool upgrade.`);
