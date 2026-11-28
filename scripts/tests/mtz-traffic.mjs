import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const noop = () => {};
const gradient = () => ({ addColorStop: noop });
const canvas = new Proxy({ createLinearGradient: gradient, createRadialGradient: gradient, measureText: () => ({ width: 10 }) }, {
  get: (ctx, key) => ctx[key] ?? noop,
});
globalThis.document = { createElement: () => ({ getContext: () => canvas }) };
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1024, height: 1024 });
globalThis.ProgressEvent = class {
  constructor(type, init) { Object.assign(this, init, { type }); }
};
const fetchNative = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  return url.protocol === 'file:' ? new Response(await readFile(url)) : fetchNative(input, init);
};

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Texture, Vector3 } from 'three';
      export { Ground } from './src/world/Ground';
      export { Traffic } from './src/world/Traffic';
      export { ColliderIndex } from './src/world/World';
      export { Vehicle } from './src/vehicle/Vehicle';
      export { MtzTraffic } from './src/world/MtzTraffic';
      export { buildVehicle } from './src/world/Vehicles';`,
    resolveDir: root,
  },
  bundle: true, write: false, platform: 'node', format: 'esm', loader: { '.obj': 'text' },
  define: { 'import.meta.env.BASE_URL': JSON.stringify(new URL('../../public/', import.meta.url).href) },
  plugins: [{ name: 'local-asset-urls', setup(plugin) {
    plugin.onResolve({ filter: /\?url$/ }, args => ({ namespace: 'asset', path: resolve(args.resolveDir, args.path.slice(0, -4)) }));
    plugin.onLoad({ filter: /.*/, namespace: 'asset' }, args => ({ contents: `export default ${JSON.stringify(pathToFileURL(args.path).href)}` }));
  } }],
});
const { Texture, Vector3, Ground, Traffic, ColliderIndex, Vehicle, MtzTraffic, buildVehicle } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);

const point = object => object.getWorldPosition(new Vector3());
const roll = wheel => wheel.pivot.rotation.x;
const unwrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const connected = (tractor, trailer) => {
  const hitch = tractor.group.getObjectByName('MtzHitch');
  const eye = trailer.rig.turntable.getObjectByName('MtzTowEye');
  assert.ok(hitch && eye);
  assert.ok(point(hitch).distanceTo(point(eye)) < 1e-6, 'The actual eye stays at the actual hitch in 3D');
};

const radius = 17;
const circle = d => ({ x: radius * (1 - Math.cos(d / radius)), z: radius * Math.sin(d / radius) });
const height = (x, z) => 0.04 * z + 0.025 * x + 0.09 * Math.sin(z / 7);
const warmTractor = buildVehicle('mtz80', 'red');
const warmRig = new MtzTraffic(warmTractor, warmTractor.articulation);
warmRig.reset(circle, 54, 1, height);
warmRig.move(circle, 54.2, 1, height, 0, 0, 0);
const warmWheels = [...warmTractor.axles, ...warmRig.rig.trailerAxles];
const spinBeforeLoad = warmWheels.map(roll);
const warmVolga = buildVehicle('volga', 'gray');
const scansReady = () => warmTractor.group.getObjectByName('Body_Scan') &&
  warmRig.group.getObjectByName('Drawbar_Scan') && warmVolga.group.getObjectByName('Brake_Lenses');
for (let i = 0; i < 200 && !scansReady(); i++) await new Promise(done => setTimeout(done, 25));
assert.ok(scansReady(), 'The GLBs replace the traffic fallbacks');
assert.deepEqual(warmWheels.map(roll), spinBeforeLoad, 'Loading scans preserves existing wheel phases');
connected(warmTractor, warmRig);

for (const dir of [1, -1]) {
  const tractor = buildVehicle('mtz80', 'red');
  const rig = new MtzTraffic(tractor, tractor.articulation);
  const { steering, turntable, trailerAxles } = rig.rig;
  const wheels = [...tractor.axles, ...trailerAxles];
  const front = wheels.filter(w => steering.some(joint => joint.getObjectById(w.pivot.id)));
  const trailerRear = trailerAxles.filter(w => !turntable.getObjectById(w.pivot.id));
  rig.reset(circle, 54, dir, height);
  connected(tractor, rig);
  const first = rig.group.position.clone();
  rig.move(circle, 54 + dir * 0.08, dir, height, 0, 0, 0);
  assert.ok(rig.group.position.distanceTo(first) < 0.12, 'Warm spawn in either direction starts without a snap');
  const distances = wheels.map(() => 0);
  for (let i = 1; i <= 200; i++) {
    const d = 54 + dir * (0.08 + i * 0.15);
    const before = wheels.map(roll);
    rig.move(circle, d, dir, height, 0, 0, 0);
    wheels.forEach((w, j) => { distances[j] += unwrap(roll(w) - before[j]) * w.r; });
    connected(tractor, rig);
  }
  assert.ok(distances.every(ds => ds > 20 && ds < 40), 'All eight tires roll by their own path length');
  assert.ok(Math.abs(distances[wheels.indexOf(front[0])] - distances[wheels.indexOf(front[1])]) > 0.7,
    'Inner and outer steer wheels cover different distances');
  const steer = steering.map(joint => joint.rotation.y);
  assert.ok(steer.every(a => Math.sign(a) === dir && Math.abs(a) > 0.08));
  assert.ok(Math.abs(steer[0] - steer[1]) > 0.007, 'Ackermann produces distinct inside and outside angles');
  assert.ok(Math.abs(turntable.rotation.y) > 0.08, 'Front axle and drawbar turn relative to the trailer bed');
  const rear = point(trailerRear[0].pivot).lerp(point(trailerRear[1].pivot), 0.5);
  assert.ok(Math.hypot(rear.x - radius, rear.z) < radius - 0.12, 'The trailer rear axle cuts inside the tractor track');
  assert.ok(Math.abs(tractor.group.rotation.x) > 0.01 && Math.abs(rig.group.rotation.x) > 0.01, 'Both bodies pitch with the grade');
  for (const { pivot, r } of wheels) {
    const center = point(pivot);
    assert.ok(Math.abs(center.y - r - height(center.x, center.z)) < 0.1, 'Wheel centers follow the terrain');
  }
  const stopped = wheels.map(roll);
  const stopPos = rig.group.position.clone();
  for (let i = 0; i < 5; i++) rig.move(circle, 54 + dir * (0.08 + 200 * 0.15), dir, height, 0, 0, 0);
  assert.deepEqual(wheels.map(roll), stopped, 'Wheel phases freeze at a stop');
  assert.deepEqual(rig.group.position, stopPos, 'Drawbar and body hold their pose at a stop');
}

const ground = new Ground();
const colliders = new ColliderIndex();
const traffic = new Traffic(ground, null, colliders.dynamic, new Texture());
const [asphalt, dirt] = traffic.paths;
const dt = 1 / 30;
let time = 0;
const road = (path, d, dir = 1, speed = 7, lat = traffic.laneAt(path, d, dir)) => {
  const f = path.frame(d, {});
  traffic.update(dt, time += dt, f.x - f.tz * lat, f.z + f.tx * lat, f.tx * speed * dir, f.tz * speed * dir, 0,
    Math.atan2(-f.tx * dir, -f.tz * dir));
};
const live = () => traffic.cars.filter(car => car.live);
const random = Math.random;
const clear = () => {
  traffic.update(61, time += 61, 20000, 20000, 0, 0, 0);
  assert.equal(live().length, 0);
};
const spawn = (path, d, kind, paint, roll, dir = 1) => {
  clear();
  traffic.spawnT = 0;
  Math.random = () => roll;
  road(path, d, dir);
  assert.equal(live().length, 1, `Ordinary ${path.name} traffic spawns at ${Math.round(d)}`);
  const [car] = live();
  assert.equal(car.model.kind, kind);
  assert.equal(car.model.group.userData.color, paint);
  return car;
};
const checkPaints = bodies => {
  assert.ok(bodies.every(body => body?.isMesh && body.geometry === bodies[0].geometry),
    'The real paint variants share the scan geometry');
  assert.equal(new Set(bodies.map(body => body.material)).size, 3, 'All three paints use distinct loaded materials');
};
const kitMaterials = model => [model.group, model.articulation.trailer]
  .map(group => group.getObjectByName('Body_Scan').material);

try {
  traffic.introducedSidecar = true;
  const { junction, sosStop, forest, farm } = ground.marks;
  const volgaWhite = spawn(asphalt, 350, 'volga', 'white', 0.92).model;
  const volgaGray = spawn(asphalt, 900, 'volga', 'gray', 0.92).model;
  const volgaStock = spawn(dirt, forest + 240 - junction - 307, 'volga', 'stock', 0.79).model;
  checkPaints([volgaWhite, volgaGray, volgaStock].map(model => model.group.getObjectByName('Body')));
  const stock = spawn(asphalt, 80, 'mtz80', 'stock', 0.48).model;
  const forestStock = spawn(dirt, forest - junction - 300, 'mtz80', 'stock', 0).model;
  assert.equal(forestStock, stock, 'Highway and forest spawns share the factory-blue rig pool');
  const farmRed = spawn(dirt, farm - junction - 300, 'mtz80', 'red', 0).model;
  const car = spawn(dirt, sosStop - junction - 300, 'mtz80', 'red', 0);
  const { col, trailerCol, model, mtz } = car;
  assert.equal(model, farmRed, 'The farm and Sosnovka share the red rig pool');
  const [stockBody, ochreBed] = kitMaterials(stock);
  const [redBody, greenBed] = kitMaterials(model);
  assert.notEqual(stockBody, redBody);
  assert.notEqual(ochreBed, greenBed);
  assert.equal(stock.articulation.trailer.userData.color, 'ochre');
  assert.equal(model.articulation.trailer.userData.color, 'green');
  assert.ok(colliders.dynamic.includes(trailerCol) && trailerCol.box);
  assert.deepEqual([trailerCol.hw, trailerCol.hd], [mtz.rig.trailerWidth / 2, mtz.rig.trailerLength / 2]);
  connected(model, mtz);

  // Stand a normal actor in the tractor's lane, then let an ordinary car approach it from behind.
  const blockedD = car.d + car.dir * 27;
  const block = dirt.frame(blockedD, {});
  const lat = traffic.laneAt(dirt, blockedD, car.dir);
  traffic.actors.push({
    x: block.x - block.tz * lat, z: block.z + block.tx * lat, vx: 0, vz: 0,
    yaw: Math.atan2(car.dir * block.tx, car.dir * block.tz), hw: 1, hl: 2.25,
  });
  traffic.spawnT = Infinity;
  const parkPlayer = () => road(dirt, car.d + 90, 1, 0, 3.8);
  for (let i = 0; i < 330; i++) parkPlayer();
  assert.ok(car.v < 0.05, 'Stops for a normal traffic actor');
  traffic.spawnT = 0;
  Math.random = () => 0.8;
  road(dirt, car.d + 375, -1);
  const follower = live().find(other => other !== car && other.dir === car.dir);
  assert.ok(follower, 'Ordinary traffic spawns a follower in the same lane');
  traffic.spawnT = Infinity;
  for (let i = 0; i < 500; i++) parkPlayer();
  const tailGap = car.dir * (car.d - follower.d) - mtz.rearExtent - follower.col.hd;
  assert.ok(follower.v < 0.1 && tailGap > 2.5 && tailGap < 6, 'Follower leaves a gap behind the actual tail');
  const lead = traffic.lead(dirt, follower.d + car.dir, car.dir, lat, 40);
  assert.ok(lead && lead.len > 2 * col.hd, 'The patrol sees the length of the rig');

  const van = new Vehicle();
  const rx = Math.cos(trailerCol.rot), rz = -Math.sin(trailerCol.rot);
  const side = trailerCol.hw + 2.4;
  van.place(trailerCol.x + rx * side, trailerCol.z + rz * side, Math.atan2(rx, rz), ground);
  van.vx = 5;
  van.update(dt, { steer: 0, gas: 0, brake: 0 }, ground, colliders);
  assert.ok(van.frameImpact > 0 && Math.hypot(car.sh.vx, car.sh.vz) > 0,
    'The actual van collision solver hits the trailer and displaces the coupled rig');
  parkPlayer();
  connected(model, mtz);
  traffic.actors.length = 0;
  clear();
  assert.equal(trailerCol.x, 1e9);
  assert.equal(trailerCol.z, 1e9);
  assert.equal(trailerCol.vx, 0);
  assert.equal(mtz.group.visible, false);
  assert.ok(!colliders.query(van.x, van.z, 5).includes(trailerCol));
  const truck = spawn(asphalt, 80, 'zil', '#5a7aa0', 0);
  assert.equal(truck.col, col);
  assert.equal(truck.trailerCol.x, 1e9, 'Ordinary vehicle in the old slot has no ghost trailer');
  const reused = spawn(dirt, sosStop - junction - 320, 'mtz80', 'red', 0);
  assert.equal(reused.model, model);
  assert.equal(reused.mtz, mtz);
  assert.equal(reused.sh.vx, 0);
  assert.ok(mtz.group.visible);
  assert.ok(Math.hypot(reused.trailerCol.vx, reused.trailerCol.vz) < 10, 'A reused rig starts with local road velocity');
  connected(reused.model, reused.mtz);
  clear();
  assert.deepEqual([...traffic.pool.keys()].filter(key => key.startsWith('mtz80')).sort(), ['mtz80red', 'mtz80stock']);
  assert.equal(traffic.model('mtz80', 'lightblue'), stock, 'A legacy key looks up the canonical stock pool');
} finally {
  Math.random = random;
}

const eventTractor = buildVehicle('tractor', '#3a6aa8', 2);
assert.equal(eventTractor.kind, 'tractor');
assert.equal(eventTractor.articulation, undefined);
assert.equal(eventTractor.axles.length, 4);
console.log('MTZ traffic passed: warm spawn in both directions, steering, 3D hitch, offtracking, surface, wheel roll, braking, trailer hit, pooling, and regional paint.');
