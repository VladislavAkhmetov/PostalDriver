import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as THREE from 'three';

const root = new URL('../../', import.meta.url);
const publicDir = new URL('public/', root);
const assetDir = new URL('models/traffic/', publicDir);
const epsilon = 2e-6;
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < epsilon, `${message}: ${actual} vs ${expected}`);

function parseGlb(bytes) {
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const size = bytes.readUInt32LE(12);
  assert.equal(size % 4, 0);
  assert.equal(bytes.toString('ascii', 16, 20), 'JSON');
  assert.equal(bytes.readUInt32LE(20+size), bytes.length-(28+size));
  assert.equal(bytes.toString('ascii', 24+size, 28+size), 'BIN\x00');
  return { doc: JSON.parse(bytes.toString('utf8', 20, 20+size)), binary: bytes.subarray(28+size) };
}

function buffer({ doc, binary }, index) {
  const { byteOffset = 0, byteLength } = doc.bufferViews[index];
  assert.equal(byteOffset % 4, 0);
  assert.ok(byteOffset+byteLength <= binary.length);
  return binary.subarray(byteOffset, byteOffset+byteLength);
}

function attributes(asset, index) {
  const access = asset.doc.accessors[index];
  const { count, componentType, type, bufferView } = access;
  const bytes = buffer(asset, bufferView);
  const [width, read] = new Map([[5120, [1, 'readInt8']], [5123, [2, 'readUInt16LE']],
    [5125, [4, 'readUInt32LE']], [5126, [4, 'readFloatLE']]]).get(componentType);
  const size = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
  const stride = asset.doc.bufferViews[bufferView].byteStride ?? width*size;
  assert.ok((count-1)*stride+size*width <= bytes.length);
  return Array.from({ length: count }, (_, i) => Array.from(
    { length: size }, (_, j) => bytes[read](i*stride+j*width),
  ));
}

async function checkFile(name) {
  const asset = parseGlb(await readFile(new URL(`${name}.glb`, assetDir)));
  const { doc } = asset;
  const rootNodes = doc.scenes[doc.scene].nodes;
  const nodes = new Map(doc.nodes.map((node, i) => [node.name, { ...node, i }]));
  const parents = new Map(doc.nodes.flatMap(node => (node.children ?? []).map(i => [i, node.name])));
  const triangles = new Map();
  const points = new Map();
  const albedo = buffer(asset, doc.images[0].bufferView);
  const frame = albedo.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frame >= 0, 'Scan albedo is a baseline JPEG');
  assert.deepEqual([albedo.readUInt16BE(frame + 5), albedo.readUInt16BE(frame + 7)], [2048, 2048]);
  const paint = doc.materials[0].extras;
  assert.ok(paint.paintLuminance > .01 && paint.paintLuminance < .20);
  const png = buffer(asset, doc.images[doc.textures[paint.paintMaskTexture].source].bufferView);
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 1024);
  assert.equal(png.readUInt32BE(20), 1024);
  for (const node of nodes.values()) {
    if (node.mesh === undefined) continue;
    const [part] = doc.meshes[node.mesh].primitives;
    const pos = attributes(asset, part.attributes.POSITION);
    const normals = attributes(asset, part.attributes.NORMAL);
    const uv = attributes(asset, part.attributes.TEXCOORD_0);
    const index = attributes(asset, part.indices).flat();
    assert.equal(pos.length, normals.length);
    assert.equal(pos.length, uv.length);
    assert.equal(index.length % 3, 0);
    assert.ok(index.every(i => i < pos.length));
    assert.ok(pos.every(point => point.every(Number.isFinite)));
    assert.ok(normals.every(n => Math.abs(Math.hypot(...n)-127) < 2));
    assert.ok(uv.every(point => point.every(v => v >= -epsilon && v <= 1+epsilon)));
    triangles.set(node.name, index.length/3);
    points.set(node.name, pos);
    if (node.name.startsWith('Wheel_')) {
      const { radius } = node.extras;
      const radii = pos.map(([, y, z]) => Math.hypot(y, z));
      near(Math.min(...pos.map(p => p[1])), -radius, `${name}/${node.name} ground contact`);
      assert.ok(Math.max(...radii) < radius * 1.07, `${name}/${node.name} rolling envelope`);
      assert.ok(Math.max(...radii) >= radius-epsilon);
      assert.ok(Math.max(...pos.map(p => Math.abs(p[0]))) < radius*.50, 'Wide shafts and fenders stay outside roll');
    }
  }
  assert.equal([...nodes.keys()].filter(key => key.startsWith('Wheel_')).length, 4);
  assert.ok(rootNodes.includes(nodes.get('Body').i));
  assert.ok([...triangles.values()].reduce((a, b) => a+b, 0) < 65000);
  const hull = points.get('Body');
  const [xLimit, zRear, zFront, yLimit] = name === 'mtz80'
    ? [.58, -1.0, 1.34, .7] : [.68, -2.36, 0, -.12];
  const tireGhosts = hull.filter(([x, y, z]) => Math.abs(x) > xLimit && y < yLimit &&
    (Math.abs(z-zRear) < .28 || Math.abs(z-zFront) < .28));
  assert.equal(tireGhosts.length, 0, `${name} body excludes road tires`);
  return { asset, nodes, parents, triangles, points, metrics: doc.scenes[doc.scene].extras };
}

const tractor = await checkFile('mtz80');
const trailer = await checkFile('mtz-trailer');
for (const side of ['L', 'R']) {
  assert.equal(tractor.parents.get(tractor.nodes.get(`Wheel_F${side}`).i), `Knuckle_${side}`);
  assert.equal(trailer.parents.get(trailer.nodes.get(`Wheel_F${side}`).i), 'Turntable');
  assert.equal(tractor.parents.has(tractor.nodes.get(`Wheel_R${side}`).i), false);
  assert.equal(trailer.parents.has(trailer.nodes.get(`Wheel_R${side}`).i), false);
}
for (const name of ['FrontAxle', 'Drawbar', 'MtzTowEye']) {
  assert.equal(trailer.parents.get(trailer.nodes.get(name).i), 'Turntable');
}
assert.deepEqual(trailer.nodes.get('Turntable').translation, [0, 0, 0]);
assert.equal(trailer.parents.has(trailer.nodes.get('RearAxle').i), false);
function chassisBounds(model) {
  const bounds = new THREE.Box3();
  for (const [name, vertices] of model.points) {
    const node = model.nodes.get(name);
    const offset = new THREE.Vector3(...node.translation);
    const parent = model.nodes.get(model.parents.get(node.i));
    if (parent) offset.add(new THREE.Vector3(...parent.translation));
    for (const vertex of vertices) bounds.expandByPoint(new THREE.Vector3(...vertex).add(offset));
  }
  return bounds;
}
const footprint = chassisBounds(tractor);
near(footprint.max.z-footprint.min.z, tractor.metrics.tractorLength, 'Measured tractor length');
near(footprint.max.x-footprint.min.x, tractor.metrics.tractorWidth, 'Measured tractor width');
near(footprint.getCenter(new THREE.Vector3()).z, 0, 'Tractor origin bisects its footprint');
near(footprint.min.y, 0, 'Tractor origin lies on the ground plane');
const bed = new THREE.Box3().setFromPoints(trailer.points.get('Body')
  .filter(([, y]) => y > .75).map(p => new THREE.Vector3(...p)));
near(bed.max.x-bed.min.x, trailer.metrics.trailerWidth, 'Measured bed width');
near(bed.max.z-bed.min.z, trailer.metrics.trailerLength, 'Measured bed length');
near(bed.min.z, trailer.metrics.trailerRearZ, 'Measured rear edge');

const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { buildMtzModel } from './src/world/MtzModel';", resolveDir: fileURLToPath(root) },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  define: { 'import.meta.env.BASE_URL': JSON.stringify(publicDir.href) },
});
const { buildMtzModel } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
globalThis.window = {};
globalThis.self = globalThis;
globalThis.createImageBitmap = async blob => {
  const png = blob.type === 'image/png';
  assert.ok(blob.size > 1024);
  return { width: png ? 1024 : 2048, height: png ? 1024 : 2048, mimeType: blob.type };
};
globalThis.ProgressEvent = class {
  constructor(type, init) { Object.assign(this, init, { type }); }
};
const fetchNative = globalThis.fetch;
const requests = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'file:') return fetchNative(input, init);
  requests.push(url.href);
  return new Response(await readFile(url));
};

const stock = buildMtzModel('stock');
const red = buildMtzModel('red');
const aliases = ['blue', 'lightblue'].map(buildMtzModel);
const colorOf = mesh => mesh.material.color.getHexString();
const fallback = group => group.children.find(child => child.name === 'Fallback');
for (const [rig, key, body, rim, bed] of [
  [stock, 'stock', '315979', 'a2a3a2', '938058'],
  [red, 'red', 'a84338', 'a84338', '234836'],
  ...aliases.map(alias => [alias, 'stock', '315979', 'a2a3a2', '938058']),
]) {
  assert.equal(rig.model.group.userData.color, key);
  assert.equal(rig.trailer.userData.color, key === 'red' ? 'green' : 'ochre');
  assert.ok(fallback(rig.model.group).children.map(colorOf).includes(body));
  assert.ok(fallback(rig.trailer).children.map(colorOf).includes(bed));
  for (const { pivot } of rig.model.axles) {
    assert.deepEqual(fallback(pivot).children.map(colorOf), ['282624', rim]);
  }
  for (const { pivot } of rig.trailerAxles) {
    assert.deepEqual(fallback(pivot).children.map(colorOf), ['282624', '3e3d38']);
  }
}
assert.equal(stock.model.kind, 'mtz80');
assert.equal(stock.trailer.parent, null);
assert.equal(stock.turntable.parent, stock.trailer);
assert.deepEqual(stock.turntable.position.toArray(), [0, 0, 0]);
assert.equal(stock.model.axles.length, 4);
assert.equal(stock.trailerAxles.length, 4);
for (const [key, value] of Object.entries(trailer.metrics)) {
  if (key !== 'towEye') near(stock[key], value, key);
}
for (const key of ['width', 'length']) {
  near(stock.model[key], tractor.metrics[`tractor${key[0].toUpperCase()}${key.slice(1)}`], key);
}
near(stock.tractorWheelbase, tractor.metrics.tractorWheelbase, 'tractor wheelbase');

function checkPivots(runtime, asset, world) {
  for (const { pivot, r } of runtime) {
    const authored = asset.nodes.get(pivot.name);
    near(pivot.position.distanceTo(new THREE.Vector3(...authored.translation)), 0, pivot.name);
    near(r, authored.extras.radius, 'radius');
    const y = pivot.getWorldPosition(new THREE.Vector3()).y;
    near(y, world + r, 'flat tyre contact');
  }
}
checkPivots(stock.model.axles, tractor, 0);
checkPivots(stock.trailerAxles, trailer, 0);
const hitch = stock.model.group.getObjectByName('MtzHitch');
const eye = stock.turntable.getObjectByName('MtzTowEye');
near(hitch.position.distanceTo(new THREE.Vector3(...tractor.metrics.hitch)), 0, 'hitch marker');
near(eye.position.distanceTo(new THREE.Vector3(...trailer.metrics.towEye)), 0, 'eye marker');
near(stock.hitchZ, hitch.position.z, 'hitchZ');
near(stock.tongueLength, eye.position.z, 'tongueLength');
near(hitch.getWorldPosition(new THREE.Vector3()).distanceTo(eye.getWorldPosition(new THREE.Vector3())), 0,
  'Eye and clevis match at level rest');
const rearBefore = stock.trailerAxles[3].pivot.getWorldPosition(new THREE.Vector3());
const frontBefore = stock.trailerAxles[0].pivot.getWorldPosition(new THREE.Vector3());
const eyeBefore = eye.getWorldPosition(new THREE.Vector3());
stock.turntable.rotation.y = .41;
stock.steering[0].rotation.y = -.35;
stock.model.axles[0].pivot.rotation.x = .83;
assert.ok(stock.trailerAxles[0].pivot.getWorldPosition(new THREE.Vector3()).distanceTo(frontBefore) > .25);
assert.ok(eye.getWorldPosition(new THREE.Vector3()).distanceTo(eyeBefore) > .80);
near(stock.trailerAxles[3].pivot.getWorldPosition(new THREE.Vector3()).distanceTo(rearBefore), 0,
  'Rear axle stays with body while front wagon steers');
assert.ok(stock.model.group.getObjectByName('Fallback'));

const deadline = Date.now()+5000;
while (Date.now() < deadline && !aliases.at(-1).model.group.getObjectByName('Body_Scan')) {
  await new Promise(resolve => setTimeout(resolve, 20));
}
assert.equal(requests.length, 2, 'All pooled vehicles share a single GLB load per asset');
assert.equal(stock.model.group.getObjectByName('Fallback'), undefined);
assert.equal(stock.trailer.getObjectByName('Fallback'), undefined);
near(stock.turntable.rotation.y, .41, 'Turntable yaw survives GLB swap');
near(stock.steering[0].rotation.y, -.35, 'Steering survives GLB swap');
near(stock.model.axles[0].pivot.rotation.x, .83, 'Wheel spin survives GLB swap');
assert.equal(stock.turntable.getObjectByName('Drawbar_Scan').parent, stock.turntable);
assert.equal(stock.model.axles[0].pivot.getObjectByName('Wheel_FL_Scan').parent, stock.model.axles[0].pivot);

// The actual stock drawbar still has its hole and fits between the clevis jaws.
stock.turntable.rotation.y = 0;
stock.trailer.updateMatrixWorld(true);
const drawbar = stock.turntable.getObjectByName('Drawbar_Scan');
const eyeCenter = eye.getWorldPosition(new THREE.Vector3());
const down = new THREE.Vector3(0, -1, 0);
function castThroughEye(offset) {
  const origin = eyeCenter.clone().add(new THREE.Vector3(offset, .20, 0));
  return new THREE.Raycaster(origin, down, 0, .40).intersectObject(drawbar);
}
assert.equal(castThroughEye(0).length, 0, 'The eye opening is clear for the pin');
assert.ok(castThroughEye(.07).length > 0, 'The original steel ring surrounds the eye marker');
stock.model.group.updateMatrixWorld(true);
const hardware = stock.model.group.getObjectByName('HitchHardware_Scan');
const pinTop = new THREE.Raycaster(eyeCenter.clone().add(new THREE.Vector3(0, .20, 0)), down, 0, .40)
  .intersectObject(hardware)[0];
assert.ok(pinTop && pinTop.point.y > eyeCenter.y+.06, 'The clevis pin passes through the eye centre');


const scanned = (group, name) => group.getObjectByName(`${name}_Scan`);
const scannedWheel = ({ pivot }) => scanned(pivot, pivot.name);
function checkPaint(mesh, original, tone) {
  assert.notEqual(mesh.material, original);
  for (const field of ['map', 'normalMap', 'metalnessMap', 'roughnessMap']) {
    assert.ok(original[field]);
    assert.equal(mesh.material[field], original[field]);
  }
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
  mesh.material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /mix\(diffuseColor.rgb/);
  assert.equal(shader.uniforms.mtzPaintMask.value.image.mimeType, 'image/png');
  assert.equal(shader.uniforms.mtzPaint.value.getHexString(), tone);
  return shader;
}
const stockBody = scanned(stock.model.group, 'Body');
const redBody = scanned(red.model.group, 'Body');
const greenBed = scanned(red.trailer, 'Body');
const ochreBed = scanned(stock.trailer, 'Body');
assert.equal(redBody.geometry, stockBody.geometry);
assert.equal(ochreBed.geometry, greenBed.geometry);
const redBodyShader = checkPaint(redBody, stockBody.material, 'a84338');
checkPaint(ochreBed, greenBed.material, '938058');
for (const part of ['FrontAxle', 'RearAxle', 'Knuckle_L', 'Knuckle_R', 'HitchHardware']) {
  assert.equal(scanned(red.model.group, part).material, scanned(stock.model.group, part).material);
}
for (const part of ['FrontAxle', 'RearAxle', 'Drawbar']) {
  assert.equal(scanned(stock.trailer, part).material, greenBed.material);
}
for (const [rig, rimTone] of [[stock, 'a2a3a2'], [red, 'a84338']]) {
  const [frontLeft, frontRight, rearLeft, rearRight] = rig.model.axles.map(scannedWheel);
  assert.equal(frontLeft.material, frontRight.material);
  assert.equal(rearLeft.material, rearRight.material);
  for (const wheel of rig.model.axles) {
    const mesh = scannedWheel(wheel);
    const shader = checkPaint(mesh, stockBody.material, rimTone);
    assert.equal(shader.uniforms.mtzRimRadius.value, wheel.r);
    assert.match(shader.vertexShader, /vMtzPaintPosition = position/);
    assert.match(shader.fragmentShader, /1.0 - smoothstep\(0.66, 0.74, length\(vMtzPaintPosition.yz\)/);
    assert.equal(shader.uniforms.mtzPaintMask.value, redBodyShader.uniforms.mtzPaintMask.value);
  }
  for (const wheel of rig.trailerAxles) assert.equal(scannedWheel(wheel).material, greenBed.material);
}
for (const rig of [...aliases, buildMtzModel('stock')]) {
  assert.equal(scanned(rig.model.group, 'Body').material, stockBody.material);
  assert.equal(scanned(rig.trailer, 'Body').material, ochreBed.material);
  assert.deepEqual(rig.model.axles.map(wheel => scannedWheel(wheel).material),
    stock.model.axles.map(wheel => scannedWheel(wheel).material));
}
const reusedRed = buildMtzModel('red');
assert.equal(scanned(reusedRed.model.group, 'Body').material, redBody.material);
assert.deepEqual(reusedRed.model.axles.map(wheel => scannedWheel(wheel).material),
  red.model.axles.map(wheel => scannedWheel(wheel).material));
console.log(JSON.stringify({
  ok: true, tractor: tractor.metrics, trailer: trailer.metrics,
  triangles: [tractor, trailer].map(model => Object.fromEntries(model.triangles)),
}, null, 2));
