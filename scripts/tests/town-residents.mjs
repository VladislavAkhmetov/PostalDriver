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
const at = (dt, time, phase, here, frame) => town.update(dt, time, phase, here.x, here.z, frame);
const point = bone => bone.getWorldPosition(new THREE.Vector3());
const boneIn = (model, suffix) => model.getObjectsByProperty('isBone', true).find(b => b.name.endsWith(suffix));
const sees = (start, end) => {
  const direction = end.clone().sub(start);
  return !new THREE.Raycaster(start, direction.clone().normalize(), 0, direction.length() - 0.001)
    .intersectObject(staticTown, true).length;
};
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
    const chest = footballer.position.clone().add(new THREE.Vector3(0, 0.89, 0));
    lineOfSight = sees(start, chest) && sees(start, ball.position);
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

const seasonDay = (day, badWeather = false) => ({ day, badWeather });
const dry = seasonDay(1), wet = seasonDay(1, true), away = station(420, 0);
at(0, 368, 'day', shopLook, dry);
assert.ok(guy.visible && bag.visible, 'The first day includes the familiar shop errand');
const firstErrand = guy.position.clone(), firstGrip = point(bag);
at(0, 368, 'day', shopLook, seasonDay(2));
assert.ok(!guy.visible && !bag.visible, 'The second day has a later errand');
at(0, 598, 'day', shopLook, seasonDay(2));
assert.ok(guy.visible && bag.visible && guy.position.distanceTo(firstErrand) < 1e-6, 'Later departure uses the same home and bag');
at(0, 598, 'day', shopLook, seasonDay(3));
assert.ok(!guy.visible && !bag.visible, 'A day without a trip to the shop');
at(0, 368, 'day', shopLook, dry);
assert.ok(guy.position.distanceTo(firstErrand) < 1e-6 && point(bag).distanceTo(firstGrip) < 1e-5, 'Returning to a known day and time restores the errand and grip');
at(0, 368, 'day', away, dry);
assert.ok(!guy.visible && !bag.visible, 'The man and the bag cull together');
for (let i = 1; i <= 160; i++) at(0.05, 368 + i * 0.05, 'day', away, dry);
at(0, 376, 'day', shopLook, dry);
assert.ok(guy.visible && bag.visible && guy.position.distanceTo(firstErrand) > 7, 'The errand advances off screen');

for (let i = 0; i <= 110; i++) {
  const time = 614 + i * 0.05;
  at(0.05, time, 'day', station(139.8 - i * 0.5, 0.8), seasonDay(2, true));
  if (time > 616.9 && time < 618.8) {
    const roadside = ground.nearestRoad(guy.position.x, guy.position.z, 60, road);
    assert.ok(guy.visible && bag.visible && roadside.lat < -6.9, 'The shifted errand still yields in rain');
  }
}
at(0, 624, 'day', station(99.8, 0), seasonDay(2, true));
assert.ok(guy.visible && ground.nearestRoad(guy.position.x, guy.position.z, 60, road).lat < -6.9, 'Resuming with a van on the crossing starts from the kerb');

const carLocal = p => {
  const dx = p.x - car.x, dz = p.z - car.z;
  return { x: dx * Math.cos(car.rot) - dz * Math.sin(car.rot), z: dx * Math.sin(car.rot) + dz * Math.cos(car.rot) };
};
const handsInBay = () => wrists.every(wrist => {
  const atHand = carLocal(point(wrist));
  return atHand.x > 0.35 && atHand.x < 0.68 && atHand.z > 1.13 && atHand.z < 1.65;
});
at(0, 30, 'morning', car, dry);
assert.ok(guy.visible && !bag.visible && handsInBay(), 'First campaign repair uses the open engine bay');
at(0, 30, 'morning', car, seasonDay(2));
assert.ok(!guy.visible, 'The second morning has a later garage session');
at(0, 88, 'morning', car, dry);
const resting = guy.position.clone(), restHands = wrists.map(point);
assert.ok(guy.visible && !bag.visible && !handsInBay() && !hit(resting, 0.27), 'On a break he stands clear of the fender with his hands out of the bay');
at(0, 98, 'morning', car, dry);
assert.ok(guy.visible && guy.position.distanceTo(resting) < 1e-6, 'The garage break is stationary');
at(0, 110, 'morning', car, dry);
assert.ok(guy.visible && handsInBay(), 'He resumes work after the break');
at(0, 88, 'morning', car, dry);
assert.ok(wrists.every((wrist, i) => point(wrist).distanceTo(restHands[i]) < 1e-5), 'Seeking back restores the resting pose');
let walkedOff = false;
for (let tick = 0; tick <= 400; tick++) {
  const time = 145 + tick * 0.05;
  at(0.05, time, 'morning', car, dry);
  if (!guy.visible) continue;
  assert.ok(!hit(guy.position, 0.27), `Garage exit clears the production colliders at t=${time}`);
  if (guy.position.distanceTo(resting) > 3) walkedOff = true;
}
assert.ok(walkedOff && !guy.visible && !bag.visible, 'A finished session ends with a walk away');
at(0, 690, 'day', car, seasonDay(3));
assert.ok(guy.visible && handsInBay(), 'Another campaign day includes an afternoon repair');
at(0, 690, 'day', car, dry);
assert.ok(!guy.visible, 'The car is unattended after the first morning session');

const yard = TOWN.blocks[1];
const entrance = offsetTown(station(yard.s, yard.lat), -7, 6.7);
at(0, 530, 'day', pitchLook, dry);
const dryBall = ball.position.clone();
at(0, 530, 'day', pitchLook, seasonDay(2));
assert.ok(ball.visible && ball.position.distanceTo(dryBall) > 0.4, 'The football loop starts at a different point on another day');
at(0, 530, 'day', pitchLook, wet);
const shelterPose = footballer.position.clone(), shelterBall = ball.position.clone();
assert.ok(footballer.visible && ball.visible && shelterPose.distanceTo(dryBall) > 10, 'A wet resume places the real actor and ball by the entrance');
const aboveHead = point(boneIn(footballer, 'Head')).add(new THREE.Vector3(0, 0.18, 0));
for (const p of [aboveHead, shelterBall]) {
  assert.ok(Math.hypot(p.x - entrance.x, p.z - entrance.z) < 0.9, 'The boy and ball stay beside the real door');
  assert.ok(new THREE.Raycaster(p, new THREE.Vector3(0, 1, 0), 0, 3).intersectObject(staticTown, true).length, 'The real canopy covers the boy and ball');
}
const shelterChest = point(boneIn(footballer, 'Spine'));
assert.ok([137, 145, 153, 161, 169, 177].some(s => {
  const p = station(s, -1.7), driver = new THREE.Vector3(p.x, ground.height(p.x, p.z) + 1.85, p.z);
  return sees(driver, shelterChest) && sees(driver, shelterBall);
}), 'The shelter and ball can both be read from the driver’s lane');
const resumedWorld = Object.assign(Object.create(world), { group: new THREE.Group() });
const resumedTown = new TownResidents(resumedWorld, car);
resumedTown.update(0, 530, 'day', pitchLook.x, pitchLook.z, wet);
const resumedBoy = resumedWorld.group.getObjectByName('town:footballer');
const resumedBall = resumedWorld.group.getObjectByName('town:football');
assert.ok(resumedBoy.visible && resumedBall.visible && resumedBoy.position.distanceTo(shelterPose) < 1e-6
  && resumedBall.position.distanceTo(shelterBall) < 1e-6, 'A fresh town instance restores the wet daytime scene');
at(0, 1100, 'evening', pitchLook, wet);
assert.ok(footballer.visible && ball.visible && footballer.position.distanceTo(shelterPose) < 1e-6 && ball.position.distanceTo(shelterBall) < 1e-6, 'The storm keeps him at the entrance into the evening');
at(0, 1100, 'evening', away, wet);
assert.ok(!footballer.visible && !ball.visible, 'The sheltered actor and ball cull together');

// Compare noisy live weather against an ordinary seek, then walk to cover and back in real time.
at(0, 543, 'day', pitchLook, dry);
const noisyReference = ball.position.clone();
at(0, 540, 'day', pitchLook, dry);
for (let i = 1; i <= 60; i++) at(0.05, 540 + i * 0.05, 'day', pitchLook, i % 2 ? wet : dry);
assert.ok(ball.position.distanceTo(noisyReference) < 1e-6, 'Brief threshold changes leave play on the same timeline');
let boyLast = footballer.position.clone(), ballLast = ball.position.clone(), reachedEntrance = false;
for (let i = 1; i <= 2400; i++) {
  const time = 543 + i * 0.05;
  at(0.05, time, 'day', pitchLook, time < 603 || (time < 607 && i % 2) ? wet : dry);
  assert.ok(footballer.visible && ball.visible, `The boy and ball stay visible at t=${time}`);
  assert.ok(footballer.position.distanceTo(boyLast) < 0.22 && ball.position.distanceTo(ballLast) < 0.33, `Weather changes keep movement continuous at t=${time}`);
  assert.ok(!hit(footballer.position, 0.29) && !hit(ball.position, 0.11), `Weather route clears town colliders at t=${time}`);
  if (footballer.position.distanceTo(shelterPose) < 1e-6) reachedEntrance = true;
  if (time >= 600 && time < 613) assert.ok(ball.position.distanceTo(shelterBall) < 1e-6, 'The ball rests at the entrance through the downpour and brief clearing');
  boyLast = footballer.position.clone();
  ballLast = ball.position.clone();
}
assert.ok(reachedEntrance && ballLast.distanceTo(shelterBall) > 10, 'After sustained clearing the boy returns to the pitch');
const returnedRoll = ball.quaternion.clone();
at(0, 900, 'day', away, dry);
at(0, 663, 'day', pitchLook, dry);
assert.ok(ball.position.distanceTo(ballLast) < 1e-6 && returnedRoll.angleTo(ball.quaternion) < 1e-6, 'Returning to the pitch rejoins the day and time timeline');

for (let i = 1; i <= 1200; i++) at(0.05, 663 + i * 0.05, 'day', away, wet);
assert.ok(!footballer.visible && !ball.visible, 'A weather change advances while the town is culled');
at(0, 723, 'day', pitchLook, wet);
assert.ok(footballer.visible && ball.visible && ball.position.distanceTo(shelterBall) < 1e-6, 'Revisiting after an unseen storm finds the boy in cover');
for (let i = 1; i <= 1200; i++) at(0.05, 723 + i * 0.05, 'day', away, dry);
at(0, 783, 'day', pitchLook, dry);
assert.ok(footballer.visible && ball.visible && ball.position.distanceTo(shelterBall) > 10, 'Clearing also advances while the town is culled');
console.log('Town residents: production colliders, bag, crossings, garage breaks, calendar, weather, revisits and culling checked.');
