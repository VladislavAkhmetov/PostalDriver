import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      export { World } from './src/world/World';
      export { Ground } from './src/world/Ground';
      export { Countryside } from './src/world/Countryside';
      export { Effects } from './src/world/Effects';
      export { HORSE_DAY, HORSE_EVENING } from './src/world/HorseErrands';
      export { createTextures } from './src/core/textures';
      export { loadPeople } from './src/world/People';
      export { loadAnimals } from './src/world/Animals';
      export { loadCars } from './src/world/Cars';
      export { loadSoviet } from './src/world/Soviet';
      export { loadUaz } from './src/world/Uaz';
      export { Vector3 } from 'three';`,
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
        const value = path.endsWith('?raw') ? readFileSync(file, 'utf8') : pathToFileURL(file).href;
        return { contents: `export default ${JSON.stringify(value)}` };
      });
    },
  }],
});

// The game loaders parse the actual model files. Node substitutes canvas drawing and image decoding.
const noop = () => {};
globalThis.document = {
  createElement() {
    const canvas = { width: 16, height: 16 };
    const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
    const context = new Proxy({
      canvas,
      measureText: () => ({ width: 20 }),
      createImageData: pixels,
      getImageData: (_x, _y, width, height) => pixels(width, height),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
    }, { get: (target, key) => target[key] ?? noop });
    canvas.getContext = () => context;
    return canvas;
  },
  createElementNS: () => ({
    addEventListener(event, fn) { if (event === 'load') this.loaded = fn; },
    removeEventListener() {},
    set src(_value) { this.loaded(); },
  }),
};
globalThis.self = globalThis;
globalThis.ProgressEvent = class extends Event {};
globalThis.createImageBitmap = async () => ({ width: 16, height: 16, close: noop });
const RequestBase = globalThis.Request;
globalThis.Request = class extends RequestBase {
  constructor(input, options) {
    const url = typeof input === 'string' && input.startsWith('/models/')
      ? pathToFileURL(resolve(root, 'public', input.slice(1))) : input;
    super(url, options);
  }
};
const fetchBase = globalThis.fetch;
const residentLoads = new Map();
globalThis.fetch = async (input, ...args) => input.url?.startsWith('file:')
  ? loadLocalFile(input.url) : fetchBase(input, ...args);

function loadLocalFile(url) {
  const resident = url.split('/models/residents/')[1];
  if (resident) residentLoads.set(resident, (residentLoads.get(resident) ?? 0) + 1);
  return new Response(readFileSync(new URL(url)));
}

const {
  World, Ground, Countryside, Effects, HORSE_DAY, HORSE_EVENING, createTextures,
  loadPeople, loadAnimals, loadCars, loadSoviet, loadUaz, Vector3,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
await Promise.all([loadPeople(), loadAnimals(), loadCars(), loadSoviet(), loadUaz()]);

const ground = new Ground();
const world = new World(ground, createTextures());
const rural = world.ruralResidents;
const country = new Countryside(world, ground, new Effects(ground));
const { carrier, boy, farm, streetBarrow, benches } = rural;
assert.ok(carrier && boy && farm && streetBarrow, 'The built village has all four rural routines');

const dt = 0.05;
const update = (time, phase, at, delta = dt) => rural.update(delta, time, phase, at.x, at.z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const clip = actor => actor.model.action?.getClip().name;
const point = object => object.getWorldPosition(new Vector3());

async function waitForModel(ready, time, phase, at, name) {
  for (let attempt = 0; attempt < 100; attempt++) {
    update(time, phase, at, 0);
    if (ready()) return;
    await wait(10);
  }
  assert.fail(`Model did not become ready: ${name}`);
}

// Check the full route geometry against the built village before the farm cow spawns.
for (const [name, route] of Object.entries({ carrier: carrier.route, boy: boy.route, cart: farm.day, milking: farm.settle })) {
  for (const { track } of route.legs) {
    if (!track) continue;
    for (let i = 1; i < track.points.length; i++) {
      assert.ok(rural.clear(track.points[i - 1], track.points[i], 0.26), `${name} route intersects a collider`);
    }
  }
}
const road = ground.homeRoad;
const wellStation = ground.homeMarks.village + 104;
const well = road.frame(wellStation);
const wellOffset = road.zoneAt(wellStation).width / 2 + 3;
const wellPosition = { x: well.x + well.rx * wellOffset, z: well.z + well.rz * wellOffset };
carrier.route.sample(274);
assert.equal(carrier.route.clip, 'Idle', 'The carrier stops at the well');
const stop = { ...carrier.route.at };
assert.ok(distance(stop, wellPosition) < 2, 'The stop is beside the village well');
const [outbound, inbound] = [269, 293].map(time => {
  carrier.route.sample(time);
  assert.equal(carrier.route.clip, 'Walk', `The carrier walks at t=${time}`);
  return { ...carrier.route.at };
});
assert.ok(distance(outbound, stop) > 1 && distance(inbound, stop) > 1, 'The carrier walks on both sides of the well pause');
const approachDot = (outbound.x - stop.x) * (inbound.x - stop.x) + (outbound.z - stop.z) * (inbound.z - stop.z);
assert.ok(approachDot > 0 && distance(outbound, inbound) < 3, 'The carrier returns along the same approach');

const elder = world.home.person;
const porch = elder.group.position;
await waitForModel(() => clip(carrier.actor) === 'Idle', 0, 'morning', porch, 'water carrier');
elder.act('Waving', 2);
elder.update(dt, 0);
assert.ok(elder.busy && elder.human.clip === 'Waving', 'The elder has an active gesture');
update(0, 'morning', porch);
assert.equal(rural.speaking, false, 'The carrier waits while the elder is busy');
elder.stopGesture();
for (let frame = 1; frame <= 24; frame++) {
  elder.update(dt, frame * dt);
  update(frame * dt, 'morning', porch);
}
assert.ok(rural.speaking && elder.human.clip.startsWith('Talking'), 'Conversation starts when the elder is free');
update(24, 'morning', porch);
elder.update(dt, 24);
assert.equal(rural.speaking, false, 'Conversation ends when the carrier leaves');
assert.ok(!elder.human.clip.startsWith('Talking'));
assert.equal(clip(carrier.actor), 'Walk');

const seats = new Set(benches.map(group => group.seat));
assert.equal(seats.size, benches.length, 'Each rural gathering has its own bench');
assert.ok(world.benches.every(seat => !seats.has(seat)), 'Reserved benches are removed from the ambient seating pool');
for (const { people } of country.conversations) {
  assert.ok(people.every(person => [...seats].every(seat => distance(person.group.position, seat) > 1.2)),
    'Ambient conversations leave reserved benches clear');
}
const localBenches = benches.filter(({ actors }) => actors[0].actor.group.name.startsWith('urmanly-'));
assert.deepEqual(localBenches.map(({ actors }) => actors.length).sort(), [1, 2, 3]);
assert.equal(new Set(benches.map(({ actors }) => actors[0].actor.group.name.split('-')[0])).size, 4, 'Four villages host bench gatherings');
for (const { seat, actors } of localBenches) {
  const seated = () => actors.every(({ actor }) => actor.group.visible && clip(actor) === 'Sit');
  await waitForModel(seated, 5, 'morning', seat, 'bench residents');
  update(HORSE_DAY + 40, 'day', seat);
  assert.ok(actors.every(({ actor }) => !actor.group.visible), 'Benches empty during the day');
  update(HORSE_EVENING + 10, 'evening', seat);
  assert.ok(seated(), 'Bench residents return in the evening');
}

const boySeat = boy.route.legs[0].at;
const nearbyGeese = world.fauna.filter(animal => animal.kind === 'goose' && distance(animal, boySeat) < 12);
assert.ok(nearbyGeese.length >= 2, 'The seated boy is near the local flock');
const boyStart = boy.route.length - boy.delay;
await waitForModel(() => clip(boy.actor) === 'Sit', boyStart, 'morning', boySeat, 'boy');
const boyClips = new Set();
let previous = boy.actor.group.position.clone();
for (let elapsed = 0; elapsed < boy.route.length; elapsed += 0.2) {
  update(boyStart + elapsed, 'morning', boySeat, 0.2);
  const { position, visible } = boy.actor.group;
  assert.ok(visible && distance(position, previous) < 0.53, 'The boy stays visible and follows a continuous route');
  boyClips.add(clip(boy.actor));
  previous.copy(position);
}
assert.deepEqual([...boyClips].sort(), ['Idle', 'Run', 'Sit', 'Walk']);
update(boyStart + boy.route.length + dt, 'morning', boySeat);
assert.ok(clip(boy.actor) === 'Sit' && distance(boy.actor.group.position, boySeat) < 0.01, 'The boy returns to his seat');

await waitForModel(() => farm.cartRig && clip(farm.woman) === 'Push', HORSE_DAY, 'day', farm.rest, 'farm woman and cart');
const wrists = ['LeftHand', 'RightHand'].map(name => farm.woman.model.bone(name));
// The cart markers are named from the front, opposite the pusher's anatomical left and right.
const grips = ['GripRight', 'GripLeft'].map(name => farm.cart.group.getObjectByName(name));
const { wheel, radius } = farm.cartRig;
assert.ok(wrists.every(Boolean) && grips.every(Boolean) && wheel, 'The models have both wrists, both grips and the wheel');
assert.equal(farm.milkingTools.visible, false, 'The lantern is hidden during the day');
const initialHeading = farm.cart.group.rotation.y;
let previousWheel, previousRotation;
let wheelTravel = 0;
let turned = false;
for (let frame = 0; frame * dt <= 14; frame++) {
  const time = HORSE_DAY + 1 + frame * dt;
  update(time, 'day', farm.rest);
  assert.equal(clip(farm.woman), 'Push');
  const axle = point(wheel);
  assert.ok(Math.abs(axle.y - ground.height(axle.x, axle.z) - radius) < 0.001, `Wheel meets the ground at t=${time}`);
  if (previousWheel) {
    const travel = axle.distanceTo(previousWheel);
    assert.ok(Math.abs(wheel.quaternion.angleTo(previousRotation) * radius - travel) < 0.001, `Wheel rolls with the cart at t=${time}`);
    wheelTravel += travel;
  }
  for (const [i, wrist] of wrists.entries()) {
    assert.ok(point(wrist).distanceTo(point(grips[i])) < 0.11, `Wrist ${i + 1} stays on its cart grip at t=${time}`);
  }
  turned ||= Math.cos(farm.cart.group.rotation.y - initialHeading) < Math.SQRT1_2;
  previousWheel = axle;
  previousRotation = wheel.quaternion.clone();
}
assert.ok(wheelTravel > 5 && turned, 'The grip check includes travel and a turn');

const street = streetBarrow;
const mityai = world.villageHomes.find(({ id }) => id === 'mityai');
const streetFrame = road.frame(mityai.s), streetHalf = road.zoneAt(mityai.s).width / 2;
const firstStreetDeparture = HORSE_DAY + 8;
const streetTarget = street.route.legs[1].at;
const targetHit = ground.nearestRoad(streetTarget.x, streetTarget.z, 16, road);
assert.ok(targetHit.s - mityai.s >= 33 && Math.sign(targetHit.lat) === mityai.side, 'The errand leads down the same verge');
assert.equal(street.woman.group.name, 'urmanly-street-barrow-worker');
assert.equal(street.cart.group.name, 'urmanly-street-wheelbarrow');
update(firstStreetDeparture - dt, 'day', streetTarget);
assert.ok(!street.woman.group.visible && !street.cart.group.visible, 'The street team waits at home before leaving');
await waitForModel(() => street.cartRig && clip(street.woman) === 'Push', firstStreetDeparture, 'day', streetTarget, 'street team');
assert.equal(street.departure, firstStreetDeparture);
assert.equal(street.woman.model.tint, 3, 'The street resident has green clothing');
assert.notEqual(street.cartRig.wheel, farm.cartRig.wheel);
assert.notEqual(street.woman.model.bone('LeftHand'), wrists[0]);
assert.equal(residentLoads.get('woman.glb'), 1);
assert.equal(residentLoads.get('barrow.glb'), 1);

const streetWheel = street.cartRig.wheel, streetRadius = street.cartRig.radius;
const streetWrists = ['LeftHand', 'RightHand'].map(name => street.woman.model.bone(name));
const streetGrips = ['GripRight', 'GripLeft'].map(name => street.cart.group.getObjectByName(name));
const streetBody = street.woman.group.position;
const streetDepth = p => mityai.side * ((p.x - streetFrame.x) * streetFrame.rx + (p.z - streetFrame.z) * streetFrame.rz) - streetHalf - 4.6;
const streetYaw = () => street.cart.group.rotation.y;
const testUaz = { x: 0, z: 0, rot: 0, r: 2.43, hw: 0.97, hd: 2.22, box: true };
world.colliders.dynamic.push(testUaz);
const gateCrossings = [[], []];
let lastStreet, held, pausedFrames = 0, oncoming = false, totalTurn = 0, streetTravel = 0;
const streetFrames = Math.ceil(street.route.length / dt);
for (let frame = 0; frame <= streetFrames; frame++) {
  const elapsed = Math.min(frame * dt, street.route.length - 1e-6);
  const station = Math.max(mityai.s - 9, mityai.s + 77 - elapsed * 6);
  const lane = road.frame(station);
  testUaz.x = lane.x + mityai.side * lane.rx * 1.05;
  testUaz.z = lane.z + mityai.side * lane.rz * 1.05;
  testUaz.rot = Math.atan2(-lane.tx, -lane.tz);
  update(street.departure + elapsed, 'day', testUaz);
  assert.ok(street.woman.group.visible && street.cart.group.visible, `Street team stays together at t=${elapsed}`);
  const axle = point(streetWheel), yaw = streetYaw();
  const rear = streetBody.clone().addScaledVector(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), -0.225);
  const front = axle.clone().addScaledVector(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), 0.55);
  assert.ok(rural.clear(rear, front, 0.44, true), `The team clears obstacles and the oncoming UAZ at t=${elapsed}`);
  for (const p of [rear, axle, front]) {
    const hit = ground.nearestRoad(p.x, p.z, 16, road);
    assert.ok(hit && mityai.side * hit.lat >= road.zoneAt(hit.s).width / 2 + 0.48, `The full team stays off the lane at t=${elapsed}`);
  }
  const carrierAt = new Vector3(carrier.route.at.x, 0, carrier.route.at.z);
  const axis = new Vector3(front.x - rear.x, 0, front.z - rear.z);
  const toCarrier = carrierAt.clone().sub(new Vector3(rear.x, 0, rear.z));
  const fraction = Math.max(0, Math.min(1, toCarrier.dot(axis) / axis.lengthSq()));
  assert.ok(toCarrier.addScaledVector(axis, -fraction).length() >= 0.76, 'The water carrier has room to pass');
  assert.ok(Math.abs(axle.y - ground.height(axle.x, axle.z) - streetRadius) < 0.001, 'The street wheel touches the ground');
  for (const [i, wrist] of streetWrists.entries()) {
    assert.ok(point(wrist).distanceTo(point(streetGrips[i])) < 0.09, `Street wrist ${i + 1} holds the grip at t=${elapsed}`);
  }
  oncoming ||= Math.abs(ground.nearestRoad(axle.x, axle.z, 16, road).s - station) < 0.5;
  if (clip(street.woman) === 'Idle') {
    held ??= { axle, body: streetBody.clone(), spin: streetWheel.quaternion.clone() };
    assert.ok(held.axle.distanceTo(axle) < 1e-6 && held.body.distanceTo(streetBody) < 1e-6, 'The team stands still at the goal');
    assert.ok(distance(axle, streetTarget) < 0.001 && streetWheel.quaternion.angleTo(held.spin) < 1e-6);
    pausedFrames++;
  }
  if (lastStreet) {
    const travel = axle.distanceTo(lastStreet.axle), turn = Math.abs(Math.atan2(Math.sin(yaw - lastStreet.yaw), Math.cos(yaw - lastStreet.yaw)));
    assert.ok(turn < 0.09, `Street heading changes smoothly at t=${elapsed}`);
    assert.ok(Math.abs(streetWheel.quaternion.angleTo(lastStreet.spin) * streetRadius - travel) < 0.001);
    for (const [i, p] of [streetBody, axle].entries()) {
      const old = i === 0 ? lastStreet.body : lastStreet.axle;
      if (Math.sign(streetDepth(old)) === Math.sign(streetDepth(p))) continue;
      const along = (p.x - streetFrame.x) * streetFrame.tx + (p.z - streetFrame.z) * streetFrame.tz;
      if (Math.abs(along) > 8) continue; // Away from this fence segment the street bends.
      assert.ok(Math.abs(along) < 2, 'The team crosses the fence line inside Mityai’s open gate');
      gateCrossings[i].push(Math.sign(streetDepth(p)));
    }
    totalTurn += turn;
    streetTravel += travel;
  }
  lastStreet = { axle, yaw, body: streetBody.clone(), spin: streetWheel.quaternion.clone() };
}
world.colliders.dynamic.splice(world.colliders.dynamic.indexOf(testUaz), 1);
assert.deepEqual(gateCrossings, [[-1, 1], [-1, 1]], 'The pusher and wheel travel through the gate in both directions');
assert.ok(streetDepth(lastStreet.body) > 4 && streetDepth(lastStreet.axle) > 4, 'Both return well inside the yard');
assert.ok(oncoming && streetTravel > 90 && totalTurn > Math.PI && pausedFrames * dt >= 19.9);
for (const time of [street.departure + street.route.length + dt, HORSE_DAY + 240, HORSE_DAY + 359]) {
  update(time, 'day', streetTarget);
  assert.ok(!street.woman.group.visible && !street.cart.group.visible, 'The resident spends a long interval back in the yard');
}
update(HORSE_DAY + 390, 'day', streetTarget);
assert.ok(street.woman.group.visible, 'The resident sometimes goes out again during the day');
update(firstStreetDeparture + 34, 'day', streetTarget);
const seekPoint = point(streetWheel), seekSpin = streetWheel.quaternion.clone();
update(firstStreetDeparture + 34, 'day', streetTarget, 0);
assert.ok(point(streetWheel).distanceTo(seekPoint) < 1e-6 && streetWheel.quaternion.angleTo(seekSpin) < 1e-6, 'A paused clock holds the street pose');
update(firstStreetDeparture + 34, 'day', { x: 0, z: 0 });
assert.ok(!street.woman.group.visible && !street.cart.group.visible);
update(firstStreetDeparture + 34, 'day', streetTarget);
assert.ok(street.woman.group.visible && point(streetWheel).distanceTo(seekPoint) < 1e-6, 'Range culling preserves the schedule');
update(HORSE_EVENING + 30, 'evening', streetTarget);
assert.ok(!street.woman.group.visible && !street.cart.group.visible, 'The street resident stays home in the evening');

update(HORSE_EVENING - dt, 'day', farm.rest);
const dayEnd = farm.woman.group.position.clone();
update(HORSE_EVENING, 'evening', farm.rest);
assert.ok(farm.woman.group.position.distanceTo(dayEnd) < 0.05, 'The farm routine starts the evening from the daytime position');

const udder = farm.cow.group.getObjectByName('Udder');
const lantern = farm.milkingTools.getObjectByName('milking-lantern');
const light = lantern?.getObjectByName('lantern-light');
assert.ok(udder && light?.isPointLight && light.intensity > 0 && light.distance > 0, 'The milking scene has an udder and a lit lantern');
assert.ok(farm.milkingTools.visible && lantern.visible && light.visible && point(light).distanceTo(point(udder)) < light.distance,
  'The evening lantern reaches the milking area');
const cowPosition = point(farm.cow.group);
const teatZ = [-0.073, 0.084];
const handHeights = [[], []];
for (let frame = 1; frame * dt <= 9; frame++) {
  const time = HORSE_EVENING + frame * dt;
  update(time, 'evening', farm.cowAt);
  if (time < HORSE_EVENING + 7) continue;
  assert.equal(clip(farm.woman), 'Milk');
  assert.ok(farm.cow.group.visible && point(farm.cow.group).distanceTo(cowPosition) < 0.001, 'The cow stands still during milking');
  for (const [i, wrist] of wrists.entries()) {
    const hand = point(wrist);
    const teat = udder.localToWorld(new Vector3(-0.105, -0.121, teatZ[i]));
    const error = teat.distanceTo(hand);
    assert.ok(error < 0.06, `Wrist ${i + 1} is ${error.toFixed(3)} m from the udder at t=${time}`);
    handHeights[i].push(udder.worldToLocal(hand).y);
  }
}
assert.ok(handHeights.every(samples => Math.max(...samples) - Math.min(...samples) > 0.02), 'Both hands move while milking');
update(2161, 'night', farm.cowAt);
assert.ok(rural.group.children.every(child => !child.visible), 'Rural residents and the lantern are hidden at night');

class VariantWorld extends World {
  buildUrmanly(bucket, rng, colliders) {
    rng(); rng(); // Exercise an alternate seeded layout without changing the production RNG stream.
    super.buildUrmanly(bucket, rng, colliders);
  }
}
const variant = new VariantWorld(new Ground(), createTextures());
const variantMityai = variant.villageHomes.find(({ id }) => id === 'mityai');
assert.notEqual(variantMityai.s, mityai.s);
assert.ok(variant.ruralResidents.streetBarrow, 'The route adapts to a shifted village layout');

console.log('PASS: rural routes, street cart trip and clearances, culling, clock, bench reservations, boy and geese, farm cart, milking and lantern.');
