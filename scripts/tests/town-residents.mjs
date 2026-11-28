import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { World, ColliderIndex } from './src/world/World';
      export { Ground } from './src/world/Ground'; export { Bucket } from './src/core/geom';
      export { TownResidents } from './src/world/TownResidents'; export { TOWN, townPlace, offsetTown } from './src/world/TownLayout';
      export { loadPeople } from './src/world/People'; export { loadCars } from './src/world/Cars';
      export { loadSoviet, buildSoviet } from './src/world/Soviet'; export { mulberry32 } from './src/core/math';
      export * as THREE from 'three';`,
    resolveDir: root,
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
  plugins: [{
    name: 'test-files',
    setup(builder) {
      builder.onResolve({ filter: /\?(url|raw)$/ }, asset => ({
        path: resolve(asset.resolveDir, asset.path), namespace: 'test-file',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'test-file' }, ({ path }) => {
        const file = path.slice(0, -4);
        const contents = path.endsWith('?raw') ? readFileSync(file, 'utf8') : pathToFileURL(file).href;
        return { contents: `export default ${JSON.stringify(contents)}` };
      });
    },
  }],
});
const {
  World, ColliderIndex, Ground, Bucket, TownResidents, TOWN, townPlace, offsetTown, loadPeople, loadCars, loadSoviet,
  buildSoviet, mulberry32, THREE,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);

// Run the live loaders, town builder and animation mixer. Only browser canvas drawing and image decode are stubbed.
const context = new Proxy({}, {
  get(target, key) {
    if (key === 'measureText') return () => ({ width: 1 });
    if (key === 'getImageData') return (_x, _y, w, h) => ({ data: new Uint8ClampedArray(4 * w * h) });
    if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
    return target[key] ?? (() => {});
  },
});
globalThis.document = {
  createElement: () => ({ getContext: () => context }),
  createElementNS: () => ({
    addEventListener(event, fn) { if (event === 'load') this.loaded = fn; },
    removeEventListener() {},
    set src(value) { this.loaded(); },
  }),
};
globalThis.self = globalThis;
globalThis.ProgressEvent = class extends Event {};
globalThis.createImageBitmap = async () => ({ width: 16, height: 16 });
const RequestBase = globalThis.Request;
globalThis.Request = class extends RequestBase {
  constructor(input, options) {
    super(typeof input === 'string' && input.startsWith('/models/') ? pathToFileURL(resolve(root, 'public', input.slice(1))) : input, options);
  }
};
const fetchBase = globalThis.fetch;
globalThis.fetch = (input, ...args) => input.url?.startsWith('file:')
  ? Promise.resolve(new Response(readFileSync(new URL(input.url)))) : fetchBase(input, ...args);

await Promise.all([loadPeople(), loadCars(), loadSoviet()]);
const ground = new Ground(), road = ground.main;
const world = Object.assign(Object.create(World.prototype), {
  ground, group: new THREE.Group(), colliders: new ColliderIndex(), people: [], away: new Set(), culled: new Set(),
  greeters: [], mats: {}, folk: [], receptionLight: new THREE.PointLight(), cullAt: new Map(), exclusions: [],
  townSeats: [], trees: new Map(),
  // The isolated town fixture has no streamed road/rail mesh.
  surfaceHeightAt: (x, z) => ground.height(x, z),
});
world.planTown();
const bucket = new Bucket();
world.buildTown(bucket, mulberry32(1997));
const opaque = new THREE.MeshBasicMaterial();
const staticTown = bucket.build(new Proxy(world.mats, { get: (materials, key) => materials[key] ?? opaque }));
staticTown.updateMatrixWorld(true);

const town = new TownResidents(world, world.garageCar);
const guy = world.group.getObjectByName('town:guy');
const footballer = world.group.getObjectByName('town:footballer');
const station = (s, lat) => townPlace(road, s, lat);
const at = (dt, time, phase, here) => town.update(dt, time, phase, here.x, here.z);
const point = bone => bone.getWorldPosition(new THREE.Vector3());
const boneIn = (model, suffix) => model.getObjectsByProperty('isBone', true).find(b => b.name.endsWith(suffix));
const hit = (p, radius) => world.colliders.query(p.x, p.z, radius).find(c => {
  const dx = p.x - c.x, dz = p.z - c.z;
  if (!c.box) return Math.hypot(dx, dz) < c.r + radius;
  const cos = Math.cos(c.rot), sin = Math.sin(c.rot);
  return Math.abs(dx * cos - dz * sin) < c.hw + radius && Math.abs(dx * sin + dz * cos) < c.hd + radius;
});
async function load(end, time, phase, here) {
  for (let attempt = 0; attempt < 100; attempt++) {
    at(0, time, phase, here);
    if (end()) return;
    await wait(10);
  }
  assert.fail(`Resident GLB did not load during ${phase}`);
}

const shopLook = station(109, 15);
await load(() => boneIn(guy, 'RightHand') && boneIn(footballer, 'LeftToeBase'), 368, 'day', shopLook);
const bag = guy.getObjectByName('town:guy:marianna-bag');
assert.ok(bag?.parent?.name.endsWith('RightHand'), 'Bag attaches to the carrying hand');
assert.ok(bag.getWorldScale(new THREE.Vector3()).distanceTo(new THREE.Vector3(1, 1, 1)) < 0.001, 'Bag retains metre scale');
const hand = boneIn(guy, 'RightHand');
assert.ok(point(bag).distanceTo(point(hand)) > 0.02 && point(bag).distanceTo(point(hand)) < 0.10, 'Handle sits in the palm past the wrist');
const knee = boneIn(guy, 'RightLeg');
const bagBody = bag.children[0];
bagBody.geometry.computeBoundingBox();

const pausedAt = guy.position.clone(), pausedGrip = point(bag);
for (let i = 0; i < 8; i++) at(0, 368, 'day', shopLook);
assert.ok(guy.position.distanceTo(pausedAt) < 1e-6 && point(bag).distanceTo(pausedGrip) < 1e-5, 'Pause freezes route and grip');
at(0, 443, 'day', shopLook);
at(0, 368, 'day', shopLook);
assert.ok(guy.position.distanceTo(pausedAt) < 1e-6, 'Seeking replays the same route');

let crossings = 0, lane = false, wasVisible = false, lastPosition;
for (let tick = 0; tick <= 2700; tick++) {
  const time = 363 + tick * 0.05;
  at(0.05, time, 'day', shopLook);
  if (!guy.visible) {
    wasVisible = false;
    continue;
  }
  assert.ok(!hit(guy.position, 0.34), `Shop route intersects a collider at t=${time}`);
  if (bag.visible) {
    const kneeInBag = bagBody.worldToLocal(point(knee));
    assert.ok(bagBody.geometry.boundingBox.distanceToPoint(kneeInBag) > 0.07, 'Bag body clears the knee');
  }
  const onRoad = Math.abs(ground.nearestRoad(guy.position.x, guy.position.z, 60, road).lat) < 3.5;
  if (onRoad && !lane) crossings++;
  lane = onRoad;
  if (wasVisible) assert.ok(guy.position.distanceTo(lastPosition) < 0.16, `Continuous movement between route samples at ${time}: ${lastPosition.toArray()} -> ${guy.position.toArray()}`);
  lastPosition = guy.position.clone();
  wasVisible = true;
}
assert.equal(crossings, 2, 'One street crossing on each leg');
const block = TOWN.blocks[0];
at(0, 364, 'day', shopLook);
const door = offsetTown(station(block.s, block.lat), 23, 6.39);
assert.ok(guy.visible && Math.hypot(guy.position.x - door.x, guy.position.z - door.z) < 0.01, 'Exit is the real panel-block doorway');
at(0, 429, 'day', shopLook);
assert.equal(guy.visible, false, 'Time spent inside the shop');

for (let i = 0; i <= 110; i++) {
  const time = 384 + i * 0.05;
  const van = station(139.8 - i * 0.5, 0.8);
  at(0.05, time, 'day', van);
  if (time > 386.9 && time < 388.8) {
    const roadside = ground.nearestRoad(guy.position.x, guy.position.z, 60, road);
    assert.ok(roadside.lat < -6.9, 'Resident yields to the approaching van at the curb');
  }
}
for (let i = 0; i <= 130; i++) at(0.05, 389.55 + i * 0.05, 'day', station(73, 0.8));
assert.ok(ground.nearestRoad(guy.position.x, guy.position.z, 60, road).lat > -3.5, 'Resident resumes after the van passes');

const pitchLook = station(143, -1.7);
const ball = world.group.getObjectByName('town:football');
let previousBall, previousRotation, previousToe = Infinity, nearestKickToe = Infinity;
let initialVelocity = 0, topVelocity = 0, maximumBounce = 0, lineOfSight = false;
const toes = ['LeftToeBase', 'RightToeBase'].map(name => boneIn(footballer, name));
const start = new THREE.Vector3(pitchLook.x, ground.height(pitchLook.x, pitchLook.z) + 1.85, pitchLook.z);
for (let tick = 0; tick <= 1800; tick++) {
  const time = 1080 + tick * 0.02;
  at(0.02, time, 'evening', pitchLook);
  assert.ok(footballer.visible && ball.visible, 'Footballer and ball stay active at dusk');
  for (const [p, radius] of [[footballer.position, 0.30], [ball.position, 0.11]]) {
    assert.ok(Math.abs(ground.nearestRoad(p.x, p.z, 50, road).lat) > 8.7, 'Football stays inside the yard');
    assert.ok(!hit(p, radius), 'Football route clears town props');
  }
  maximumBounce = Math.max(maximumBounce, ball.position.y - ground.height(ball.position.x, ball.position.z) - 0.11);
  const toeDistance = Math.min(...toes.map(toe => point(toe).distanceTo(ball.position)));
  if (previousBall) {
    const velocity = ball.position.distanceTo(previousBall) / 0.02;
    topVelocity = Math.max(topVelocity, velocity);
    if (velocity > 2.5 && initialVelocity < 2.5) nearestKickToe = Math.min(nearestKickToe, toeDistance, previousToe);
    initialVelocity = velocity;
    assert.ok(previousRotation.angleTo(ball.quaternion) < 1.15, 'Ball roll has no orientation seam at a cycle boundary');
  }
  if (!lineOfSight && tick % 10 === 0) {
    const clear = end => {
      const direction = end.clone().sub(start);
      return !new THREE.Raycaster(start, direction.clone().normalize(), 0, direction.length() - 0.001)
        .intersectObject(staticTown, true).length;
    };
    const chest = footballer.position.clone().add(new THREE.Vector3(0, 0.89, 0));
    lineOfSight = clear(chest) && clear(ball.position);
  }
  previousBall = ball.position.clone();
  previousRotation = ball.quaternion.clone();
  previousToe = toeDistance;
}
assert.ok(topVelocity > 3.2 && topVelocity < 5.8 && maximumBounce > 0.08 && maximumBounce < 0.15, 'Ball rolls or bounces at the speed of short passes');
assert.ok(nearestKickToe < 0.16, 'A boot reaches the ball before acceleration');
assert.ok(lineOfSight, 'Visible together from the driver’s lane');
at(0, 1100, 'evening', station(360, 0));
assert.ok(!footballer.visible && !ball.visible, 'Distance culls both the model and its ball');

const car = world.garageCar;
at(0, 0, 'morning', car);
assert.ok(guy.visible && !bag.visible && !footballer.visible, 'Same resident at the garage in the morning');
const wrists = ['LeftHand', 'RightHand'].map(name => boneIn(guy, name));
const first = wrists.map(point);
const wristTravel = [0, 0];
for (let tick = 0; tick < 120; tick++) {
  at(0.04, tick * 0.04, 'morning', car);
  assert.ok(!hit(guy.position, 0.27), 'Mechanic stands beside the bumper and the fender');
  wrists.forEach((wrist, i) => {
    const p = point(wrist), dx = p.x - car.x, dz = p.z - car.z;
    const x = dx * Math.cos(car.rot) - dz * Math.sin(car.rot);
    const z = dx * Math.sin(car.rot) + dz * Math.cos(car.rot);
    wristTravel[i] = Math.max(wristTravel[i], p.distanceTo(first[i]));
    assert.ok(x > 0.35 && x < 0.68 && z > 1.13 && z < 1.65 && p.y - car.y < 0.99, 'Wrists reach into the bay');
  });
}
assert.ok(wristTravel.every(meters => meters > 0.04), 'Both hands move');
const normal = buildSoviet('vaz2101', 'yellow', 5);
const open = buildSoviet('vaz2101', 'yellow', 5, { openHood: true });
assert.equal(open.length, normal.length);
assert.equal(open.width, normal.width);
assert.equal(open.axles.length, normal.axles.length);
assert.ok(open.group.getObjectByName('town:garage:raised-hood')?.rotation.x > 0.9, 'Front hinge lifts the hood');
assert.ok(!normal.group.getObjectByName('town:garage:raised-hood'), 'Existing callers keep the original body');
at(0, 2160, 'night', car);
assert.ok(!guy.visible && !footballer.visible, 'Residents leave the street at night');
console.log('Town residents: real town colliders, hand grip, crossings, football and garage checked.');
