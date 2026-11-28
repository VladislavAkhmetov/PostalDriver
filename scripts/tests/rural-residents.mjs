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
      export { SeasonYards } from './src/world/SeasonYards';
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
      export { PerspectiveCamera, Vector3 } from 'three';`,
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
  World, SeasonYards, Ground, Countryside, Effects, HORSE_DAY, HORSE_EVENING, createTextures,
  loadPeople, loadAnimals, loadCars, loadSoviet, loadUaz, PerspectiveCamera, Vector3,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
await Promise.all([loadPeople(), loadAnimals(), loadCars(), loadSoviet(), loadUaz()]);

const ground = new Ground();
const world = new World(ground, createTextures());
const yards = new SeasonYards(world);
const tomatoes = yards.group.getObjectByName('season-yards:sosnovka-tomatoes');
const wedding = yards.group.getObjectByName('season-yards:kainly-wedding');
for (const [day, decoration] of [[2, null], [10, 'prep'], [11, 'celebration'], [12, 'remnant'], [18, null], [48, null]]) {
  yards.setDay(day, true);
  assert.equal(tomatoes.visible, day >= 3 && day <= 18, 'The bed follows the planting and harvest seasons');
  assert.equal(wedding.visible, decoration !== null);
  if (decoration) assert.deepEqual(wedding.children.filter(o => o.visible).map(o => o.name), ['kainly-wedding:' + decoration]);
}
const foliageCount = delivered => {
  yards.setDay(11, delivered);
  let vertices = 0;
  tomatoes.traverseVisible(o => { if (o.isMesh) vertices += o.geometry.attributes.position.count * (o.isInstancedMesh ? o.count : 1); });
  return vertices;
};
assert.ok(foliageCount(true) > foliageCount(false), 'Delivering the seedlings saves more plants');
const rural = world.ruralResidents;
const country = new Countryside(world, ground, new Effects(ground));
const { carrier, boy, farm, streetBarrow, benches, nyura } = rural;
for (const [name, routine] of Object.entries({ carrier, boy, farm, streetBarrow, nyura })) {
  assert.ok(routine, `The built village has the ${name} routine`);
}

const dt = 0.05;
const update = (time, phase, at, delta = dt, frame) => rural.update(delta, time, phase, at.x, at.z, frame);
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
for (const [name, route] of Object.entries({ carrier: carrier.route, boy: boy.route, feeding: farm.trip, chores: farm.yard, milking: farm.settle })) {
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

// Slice the actual triangulated shaft at two stations beyond the rear cap.
function gripSections(cart, side) {
  const body = cart.getObjectByName('Body');
  const { position } = body.geometry.attributes;
  const index = body.geometry.index;
  const vertices = Array.from({ length: position.count }, (_, i) =>
    cart.worldToLocal(body.localToWorld(new Vector3().fromBufferAttribute(position, i))));
  const rear = Math.min(...vertices.filter(p => side * p.x > 0).map(p => p.z));
  const stations = [rear + .035, rear + .190].map(z => {
    const section = [];
    for (let i = 0; i < index.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = vertices[index.getX(i + j)], b = vertices[index.getX(i + (j + 1) % 3)];
        if ((a.z < z) === (b.z < z)) continue;
        const p = a.clone().lerp(b, (z - a.z) / (b.z - a.z));
        if (side * p.x > 0) section.push(p);
      }
    }
    assert.ok(section.length > 12, 'The handle section intersects the actual mesh');
    const xs = section.map(p => p.x), ys = section.map(p => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    return {
      center: new Vector3((x0 + x1) / 2, (y0 + y1) / 2, z),
      radius: (x1 - x0 + y1 - y0) / 4,
    };
  });
  const [{ center, radius }, front] = stations;
  return { rear, center, radius, axis: front.center.clone().sub(center).normalize() };
}

function gripAnatomy(team) {
  let skin;
  team.woman.group.traverse(object => { if (object.isSkinnedMesh) skin = object; });
  return ['Left', 'Right'].map((side, index) => {
    const sign = index ? -1 : 1;
    const hand = team.woman.model.bone(side + 'Hand'), lower = hand.parent;
    const joint = skin.skeleton.bones.indexOf(hand);
    assert.ok(joint >= 0);
    const { position, skinIndex, skinWeight } = skin.geometry.attributes;
    const inverse = skin.skeleton.boneInverses[joint].clone().multiply(skin.bindMatrix);
    const pads = [], knuckles = [], fingers = [], thumb = [];
    const visited = new Set();
    for (let i = 0; i < position.count; i++) {
      const slots = [0, 1, 2, 3];
      if (!slots.some(j => skinIndex.getComponent(i, j) === joint && skinWeight.getComponent(i, j) > .85)) continue;
      const { x, y, z } = new Vector3().fromBufferAttribute(position, i).applyMatrix4(inverse);
      const key = [x, y, z].map(p => Math.round(p * 100000)).join();
      if (visited.has(key)) continue;
      visited.add(key);
      // The local +Y axis follows the palm toward the four distal fingers.
      // +Z faces the palmar surface, and the short thumb projects sideways.
      if (y > .060 && y < .105 && Math.abs(x) < .029) {
        if (z > .009) pads.push(i);
        if (z < -.004) knuckles.push(i);
      }
      if (y > .147) fingers.push(i);
      if (sign * x < -.059 && y > .065 && y < .111 && z > .020) thumb.push(i);
    }
    assert.ok([pads, knuckles, fingers, thumb].every(samples => samples.length >= 5), side + ' hand landmarks are present in the scan');
    return { side, sign, skin, hand, lower, pads, knuckles, fingers, thumb, shaft: gripSections(team.cart.group, sign) };
  });
}

const gripEvidence = { samples: 0, maxPalmGap: 0, minFlex: 1 };
function checkGrip(team, anatomy, time) {
  team.woman.group.updateWorldMatrix(true, false);
  team.woman.group.updateMatrixWorld(true);
  const cart = team.cart.group;
  for (const { side, sign, skin, hand, lower, pads, knuckles, fingers, thumb, shaft } of anatomy) {
    const position = i => cart.worldToLocal(skin.getVertexPosition(i, new Vector3()).applyMatrix4(skin.matrixWorld));
    const mean = indices => indices.reduce((sum, i) => sum.add(position(i)), new Vector3()).divideScalar(indices.length);
    const radial = p => {
      const offset = p.clone().sub(shaft.center);
      return offset.addScaledVector(shaft.axis, -offset.dot(shaft.axis));
    };
    const distances = indices => indices.map(i => radial(position(i)).length());
    const palm = mean(pads), dorsal = mean(knuckles);
    const towardShaft = dorsal.clone().sub(palm).normalize().dot(radial(palm).normalize());
    const wrist = cart.worldToLocal(point(hand)), elbow = cart.worldToLocal(point(lower));
    const flex = palm.clone().sub(wrist).normalize().dot(wrist.clone().sub(elbow).normalize());
    const label = `${team.woman.group.name} ${side} at t=${time.toFixed(2)}`;
    const palmGap = Math.min(...distances(pads)) - shaft.radius;
    assert.ok(palmGap > -.003 && palmGap < .006, `${label}: palmar skin meets the shaft (${palmGap.toFixed(4)} m)`);
    assert.ok(towardShaft > .68, `${label}: the palm faces the shaft`);
    assert.ok(flex > .84 && palm.clone().sub(wrist).dot(shaft.axis) > .045,
      `${label}: the forearm follows the palm with the wrist behind it`);
    assert.ok(palm.z > shaft.rear + .055 && palm.z < shaft.rear + .170, `${label}: the palm lands on the round grip beyond its rear cap`);

    const fingertips = radial(mean(fingers)), thumbTip = radial(mean(thumb));
    const fingerGap = Math.min(...distances(fingers)) - shaft.radius;
    const thumbGap = Math.min(...distances(thumb)) - shaft.radius;
    assert.ok(fingerGap > -.004 && fingerGap < .006 && sign * fingertips.x > .012 && fingertips.y < -.016,
      `${label}: the curled fingertips contact the lower outside of the shaft (${fingerGap.toFixed(4)} m)`);
    assert.ok(thumbGap > -.004 && thumbGap < .006 && sign * thumbTip.x < -.011 && thumbTip.y > .014,
      `${label}: the thumb opposes the fingers on the upper inside (${thumbGap.toFixed(4)} m)`);
    gripEvidence.samples++;
    gripEvidence.maxPalmGap = Math.max(gripEvidence.maxPalmGap, palmGap);
    gripEvidence.minFlex = Math.min(gripEvidence.minFlex, flex);
  }
}

function checkReleased(team, anatomy, checkArms = false) {
  const { model } = team.woman;
  const { tracks } = model.action.getClip();
  for (const { hand, lower, skin, fingers } of anatomy) {
    for (const bone of checkArms ? [hand, lower, lower.parent] : [hand]) {
      const track = tracks.find(track => track.name === bone.name + '.quaternion');
      const rotation = track.createInterpolant().evaluate(model.clipTime);
      const alignment = bone.quaternion.toArray().reduce((dot, value, i) => dot + value * rotation[i], 0);
      assert.ok(Math.abs(alignment) > 1 - 1e-6, `${bone.name} returns to its authored ${clip(team.woman)} rotation`);
    }
    for (const i of fingers) {
      const rest = new Vector3().fromBufferAttribute(skin.geometry.attributes.position, i);
      const uncurl = skin.applyBoneTransform(i, rest);
      assert.ok(skin.getVertexPosition(i, new Vector3()).distanceTo(uncurl) < 1e-6, 'Releasing the grip restores the scanned digits');
    }
  }
}

await waitForModel(() => farm.cartRig && clip(farm.woman) === 'Push', HORSE_DAY, 'day', farm.rest, 'farm woman and cart');
const wrists = ['LeftHand', 'RightHand'].map(name => farm.woman.model.bone(name));
const farmGrip = gripAnatomy(farm);
const { wheel, radius } = farm.cartRig;
assert.ok(wrists.every(Boolean) && wheel, 'The models have both wrists and the wheel');
assert.equal(farm.milkingTools.visible, false, 'The lantern is hidden during the day');
const firstLoad = point(farm.load);
assert.ok(farm.load.visible && !farm.deposited.visible && distance(firstLoad, farm.storage.position) < 2, 'The loaded barrow starts beside its hay supply');
assert.ok(distance(farm.trough.position, farm.cowAt) < 1.7, 'The trough is beside the cow');
const initialHeading = farm.cart.group.rotation.y;
let previousWheel, previousRotation, unloadAxle, maxPitch = 0;
let wheelTravel = 0, unloadFrames = 0, turned = false;
const tripTime = farm.trip.length;
const unloadEnd = farm.unloadAt + farm.trip.legs[1].seconds;
for (let frame = 0; frame * dt < tripTime; frame++) {
  const elapsed = frame * dt;
  const time = HORSE_DAY + elapsed;
  update(time, 'day', farm.rest);
  const axle = point(wheel);
  const yaw = farm.cart.group.rotation.y;
  const axis = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const rear = farm.woman.group.position.clone().addScaledVector(axis, -0.225);
  const front = axle.clone().addScaledVector(axis, 0.55);
  assert.ok(rural.clear(rear, front, 0.44), `The feeding team clears the yard and cow at t=${time}`);
  assert.ok(Math.abs(axle.y - ground.height(axle.x, axle.z) - radius) < 0.001, `Wheel meets the ground at t=${time}`);
  if (previousWheel) {
    const travel = axle.distanceTo(previousWheel);
    assert.ok(Math.abs(wheel.quaternion.angleTo(previousRotation) * radius - travel) < 0.001, `Wheel rolls with the cart at t=${time}`);
    wheelTravel += travel;
  }
  if (elapsed < farm.unloadAt || elapsed >= unloadEnd) assert.equal(clip(farm.woman), 'Push');
  else {
    assert.equal(clip(farm.woman), 'Idle');
    unloadAxle ??= axle;
    assert.ok(axle.distanceTo(unloadAxle) < 1e-6, 'The wheel stays in place during unloading');
    maxPitch = Math.max(maxPitch, farm.cart.group.rotation.x);
    unloadFrames++;
  }
  if (elapsed >= unloadEnd) assert.ok(!farm.load.visible && farm.deposited.visible, 'The cart returns empty after filling the trough');
  checkGrip(farm, farmGrip, time);
  turned ||= Math.cos(farm.cart.group.rotation.y - initialHeading) < Math.SQRT1_2;
  previousWheel = axle;
  previousRotation = wheel.quaternion.clone();
}
assert.ok(wheelTravel > 5 && turned && unloadFrames * dt >= 5.9 && maxPitch > 0.44, 'The single trip includes turns and a stationary tip');
const parkTime = HORSE_DAY + tripTime;
for (let frame = 1; frame <= 10; frame++) update(parkTime + frame * dt, 'day', farm.rest);
assert.equal(clip(farm.woman), 'Idle');
checkReleased(farm, farmGrip, true);
const parkedAxle = point(wheel), parkedSpin = wheel.quaternion.clone();
assert.ok(distance(parkedAxle, farm.park) < 1e-6 && distance(parkedAxle, farm.storage.position) < 2, 'The empty barrow parks beside the hay rack');
for (const time of [parkTime + 30, HORSE_DAY + 225, HORSE_EVENING - 1]) {
  update(time, 'day', { x: 0, z: 0 });
  assert.ok(!farm.cart.group.visible, 'The farm cart is culled at distance');
  update(time, 'day', farm.rest, 0);
  assert.ok(farm.cart.group.visible && point(wheel).distanceTo(parkedAxle) < 1e-6 && wheel.quaternion.angleTo(parkedSpin) < 1e-6,
    'Later passes show the same parked cart after culling and a paused seek');
  assert.ok(!farm.load.visible && farm.deposited.visible, 'Delivered hay persists through the return pass');
}
update(HORSE_DAY + 221, 'day', farm.rest);
assert.equal(clip(farm.woman), 'Walk', 'The farm woman checks the yard on foot later in the day');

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
const streetGrip = gripAnatomy(street);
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
  checkGrip(street, streetGrip, elapsed);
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
checkGrip(street, streetGrip, 34);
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
  checkReleased(farm, farmGrip);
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
assert.ok(rural.group.children.every(child => !child.visible || [farm.storage, farm.trough].includes(child)), 'Only farm fixtures remain visible at night');

const { actor: neighbour, path: yardPath } = nyura;
const gate = yardPath.points[0], shelter = yardPath.points.at(-1);
const vanAt = shift => road.frame(mityai.s - shift);
assert.ok(distance(gate, vanAt(0)) < 7 && neighbour.model.kind === 'granny' && neighbour.model.tint > 0,
  'Nyura uses the dyed granny at Mityai’s gate');
assert.ok(localBenches.flatMap(group => group.actors).every(({ actor }) =>
  actor.model.kind !== 'granny' || actor.model.tint !== neighbour.model.tint), 'Nyura has her own scarf colour in Urmanly');
assert.equal(rural.group.children.filter(child => child.name === neighbour.group.name).length, 1);
for (let i = 1; i < yardPath.points.length; i++) {
  assert.ok(rural.clear(yardPath.points[i - 1], yardPath.points[i], 0.34), 'Nyura clears the gate, sidecar and buildings');
}
const carrierPoints = carrier.route.legs.flatMap(leg => leg.at ? [leg.at] : leg.track.points);
assert.ok(yardPath.points.every(a => carrierPoints.every(b => distance(a, b) > 0.8)), 'Nyura leaves the carrier’s approach free');

const camera = new PerspectiveCamera(68, 16 / 9, 0.05, 200);
const season = (day, badWeather = false) => ({ camera, day, badWeather, departure: null, horn: false });
const lookFrom = (at, subject) => {
  camera.position.set(at.x, ground.height(at.x, at.z) + 1.75, at.z);
  camera.lookAt(subject.x, ground.height(subject.x, subject.z) + 0.85, subject.z);
};
let nyuraTime = HORSE_DAY + 60;
const scene = { camera, departure: 'lesson', horn: false, badWeather: true };
const nyuraTick = (van, phase = 'day', delta = dt) => {
  nyuraTime += delta;
  rural.update(delta, nyuraTime, phase, van.x, van.z, scene);
};
let van = vanAt(-32);
lookFrom(van, gate);
for (let attempt = 0; attempt < 100 && clip(neighbour) !== 'Idle'; attempt++) {
  nyuraTick(van, 'day', 0);
  await wait(10);
}
assert.ok(neighbour.group.visible && clip(neighbour) === 'Idle' && distance(neighbour.group.position, gate) < 0.001,
  'The first departure waits for a late player through a change of phase and weather');
van = vanAt(-20);
lookFrom(van, gate);
const handHeight = () => point(neighbour.model.bone('RightHand')).y - neighbour.group.position.y;
function checkGreeting(label) {
  const idle = handHeight();
  let raised = idle;
  for (let i = 0; i < 54; i++) {
    nyuraTick(van);
    raised = Math.max(raised, handHeight());
  }
  assert.ok(raised - idle > 0.22 && Math.abs(handHeight() - idle) < 0.15, label);
}
checkGreeting('Nyura waves as Timur approaches and lowers her hand');
scene.horn = true;
checkGreeting('She waves again in response to the horn');
assert.equal(nyura.wave, 0, 'Holding the horn does not restart the wave');

scene.horn = scene.badWeather = false;
van = vanAt(12);
lookFrom(van, gate);
nyuraTick(van);
assert.equal(nyura.metres, 0, 'The first morning keeps Nyura at the gate through the horn lesson');
van = vanAt(47);
lookFrom(van, gate);
let previousNyura = neighbour.group.position.clone();
let walked = false;
for (let i = 0; i < 440; i++) {
  nyuraTick(van);
  assert.ok(neighbour.group.visible && distance(neighbour.group.position, previousNyura) < 0.05, 'Nyura walks continuously into the yard');
  walked ||= clip(neighbour) === 'Walk';
  previousNyura.copy(neighbour.group.position);
}
assert.ok(walked && nyura.metres === nyura.yard && clip(neighbour) === 'Idle', 'Clear afternoons keep Nyura in her yard');

scene.departure = null;
const behindHouse = {};
yardPath.at(yardPath.length - 2.5, behindHouse);
lookFrom(behindHouse, shelter);
nyuraTick(van, 'night');
assert.ok(neighbour.group.visible && clip(neighbour) === 'Walk', 'When night falls Nyura walks to shelter');
for (let i = 0; i < 400; i++) nyuraTick(van, 'night');
assert.ok(neighbour.group.visible && nyura.metres === yardPath.length, 'Nyura stays on screen until the shelter is out of view');
lookFrom(vanAt(0), shelter);
nyuraTick(van, 'night');
assert.ok(nyura.inside && !neighbour.group.visible, 'The house hides the shelter from the street');
scene.badWeather = true;
nyuraTick(van);
assert.ok(nyura.inside && !neighbour.group.visible, 'Nyura stays indoors in bad weather');
scene.badWeather = false;
nyuraTick(van);
assert.ok(!nyura.inside && clip(neighbour) === 'Walk', 'Nyura walks back out when the weather clears');

scene.departure = 'morning';
nyuraTime = 0;
van = vanAt(-30);
lookFrom(van, gate);
nyuraTick(van, 'morning');
van = vanAt(-18);
lookFrom(van, gate);
nyuraTick(van, 'morning');
assert.ok(neighbour.group.visible && nyura.metres === 0 && nyura.wave > 0, 'Later mornings have a short send-off');
van = vanAt(12);
lookFrom(van, gate);
for (let i = 0; i < 60; i++) nyuraTick(van, 'morning');
assert.ok(clip(neighbour) === 'Walk' && nyura.metres > 0, 'On later mornings she returns to the yard after the van passes');

const counts = day => localBenches.map(({ seat, actors }) => {
  update(5, 'morning', seat, 0, season(day));
  return actors.filter(({ actor }) => actor.group.visible).length;
});
assert.notDeepEqual(counts(1), counts(2), 'The same benches host different groups on different days');
for (const { seat, actors } of localBenches) {
  update(5, 'morning', seat, 0, season(2, true));
  assert.ok(actors.every(({ actor }) => !actor.group.visible), 'Rain clears the benches');
}
const localPair = rural.pairs.find(({ people }) => people[0].actor.group.name.startsWith('urmanly-'));
update(5, 'morning', localPair.people[0].at, 0, season(2));
assert.ok(localPair.people.every(({ actor }) => actor.group.visible), 'The dry morning gate conversation remains in place');
update(5, 'morning', localPair.people[0].at, 0, season(2, true));
assert.ok(localPair.people.every(({ actor }) => !actor.group.visible), 'The gate conversation moves indoors in rain');
update(boyStart, 'morning', boySeat, 0, season(0, true));
assert.ok(!boy.actor.group.visible, 'The boy shelters in the rain');
update(boyStart, 'morning', boySeat, 0, season(0));
assert.ok(boy.actor.group.visible && clip(boy.actor) === 'Sit', 'After the rain the boy is back by the geese');

update(HORSE_DAY + 2, 'day', farm.rest, 0, season(1));
assert.ok(!farm.load.visible && !farm.deposited.visible && distance(point(wheel), farm.park) < 1e-6, 'The later trip has not started on the outbound pass');
update(HORSE_DAY + 56, 'day', farm.rest, 0, season(1));
assert.ok(farm.load.visible && clip(farm.woman) === 'Push', 'Day one schedules a loaded trip at a different hour');
update(HORSE_DAY + 180, 'day', farm.rest, 0, season(2));
assert.ok(!farm.load.visible && !farm.deposited.visible && distance(point(wheel), farm.park) < 1e-6, 'A day between deliveries leaves the trough empty and the cart parked');
update(HORSE_DAY + 180, 'day', farm.rest, 0, season(4, true));
assert.ok(!farm.load.visible && farm.deposited.visible && distance(point(wheel), farm.park) < 1e-6, 'A seek to a rainy feeding afternoon reconstructs its delivered state');

const maternity = season(8);
update(HORSE_DAY + 180, 'day', farm.rest, 0, maternity);
assert.ok(!farm.woman.group.visible && !farm.neighbour.group.visible, 'Zulfia is away on maternity day');
update(HORSE_EVENING + 1, 'evening', farm.rest, dt, maternity);
assert.ok(!farm.woman.group.visible && farm.neighbour.group.visible && clip(farm.neighbour) === 'Walk', 'The neighbour walks to the evening milking');
update(HORSE_EVENING + 12, 'evening', farm.cowAt, dt, maternity);
assert.ok(!farm.woman.group.visible && clip(farm.neighbour) === 'Milk' && farm.milkingTools.visible);
assert.notEqual(farm.neighbour.model.tint, farm.woman.model.tint, 'The substitute has a distinct scarf and clothing palette');
update(HORSE_EVENING + 12, 'evening', farm.cowAt, dt, season(9));
assert.ok(!farm.neighbour.group.visible && farm.woman.group.visible && clip(farm.woman) === 'Milk', 'On a regular evening the usual milker returns');

class VariantWorld extends World {
  buildUrmanly(bucket, rng, colliders) {
    rng(); rng(); // Exercise an alternate seeded layout without changing the production RNG stream.
    super.buildUrmanly(bucket, rng, colliders);
  }
}
const variant = new VariantWorld(new Ground(), createTextures());
const variantRural = variant.ruralResidents;
const variantMityai = variant.villageHomes.find(({ id }) => id === 'mityai');
assert.notEqual(variantMityai.s, mityai.s);
const variantFarm = variantRural.farm;
assert.ok(variantFarm, 'The shifted layout has a farm barrow routine');
const variantPark = variantFarm.park;
const variantUpdate = (time, delta = dt) => variantRural.update(delta, time, 'day', variantPark.x, variantPark.z, season(1));
variantUpdate(HORSE_DAY + 180, 0);
assert.ok(variantFarm.deposited.visible && !variantFarm.load.visible, 'A fresh world restored after delivery shows the filled trough');
assert.ok(variantFarm.cartRig && distance(point(variantFarm.cartRig.wheel), variantPark) < 1e-6, 'A restored world starts with the cart already parked');

const variantStreet = variantRural.streetBarrow;
assert.ok(variantStreet, 'The route adapts to a shifted village layout');
const variantStop = variantStreet.route.legs[1].at;
variantRural.update(0, HORSE_DAY, 'day', variantStop.x, variantStop.z);
const variantClips = new Set();
let variantAnatomy;
for (let elapsed = 0; elapsed < variantStreet.route.length; elapsed += .075) {
  variantRural.update(.075, variantStreet.departure + elapsed, 'day', variantStop.x, variantStop.z);
  assert.ok(variantStreet.cartRig && variantStreet.woman.group.visible);
  variantAnatomy ??= gripAnatomy(variantStreet);
  checkGrip(variantStreet, variantAnatomy, elapsed);
  variantClips.add(clip(variantStreet.woman));
}
assert.deepEqual([...variantClips].sort(), ['Idle', 'Push']);
let variantFarmAnatomy;
for (let elapsed = 0; elapsed < variantFarm.unloadAt; elapsed += dt) {
  variantUpdate(HORSE_DAY + 54 + elapsed);
  assert.ok(variantFarm.cartRig && clip(variantFarm.woman) === 'Push');
  variantFarmAnatomy ??= gripAnatomy(variantFarm);
  checkGrip(variantFarm, variantFarmAnatomy, elapsed);
}

console.log(`Grip: ${gripEvidence.samples} hand-frames, max palm gap ${(gripEvidence.maxPalmGap * 1000).toFixed(1)} mm, max wrist bend ${(Math.acos(gripEvidence.minFlex) * 180 / Math.PI).toFixed(1)}°.`);
console.log('PASS: feeding schedule, reload and culling, milking and maternity cover, rain and gatherings, street clearances, Nyura and the carrier.');
