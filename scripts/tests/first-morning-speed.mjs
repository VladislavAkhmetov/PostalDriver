import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Input } from './src/core/Input';
      export { FirstMorning } from './src/game/FirstMorning';
      export { Vehicle } from './src/vehicle/Vehicle';
      export { Ground } from './src/world/Ground';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { FirstMorning, Ground, Input, Vehicle } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
const ground = new Ground();
ground.urmanlyStreet.bake();
const road = ground.homeRoad;
const boundary = ground.homeMarks.village;
const clearRoad = { query: () => [] };
const world = { villageHomes: [] };
const noop = () => {};
const lesson = () => new FirstMorning(world, ground, { say: noop, hint: noop, clearHint: noop }, noop);
const clampSteer = (value) => Math.max(-1, Math.min(1, value));
const heightAt = (s) => {
  const { x, z } = road.frame(s);
  return ground.height(x, z);
};

function driver({ s, toward, mode = 'auto', reverse = false, keys = false, low = false, tutorial = true, dt = 1 / 60 }) {
  const first = tutorial === null ? null : lesson();
  if (tutorial) first.start();
  const events = new EventTarget();
  globalThis.window = events;
  const input = new Input(new EventTarget());
  input.enabled = true;
  const van = new Vehicle();
  const f = road.frame(s);
  const direction = reverse ? -1 : 1;
  const yaw = Math.atan2(-f.tx * toward * direction, -f.tz * toward * direction);
  van.place(f.x, f.z, yaw, ground);
  van.startEngine();
  van.catchStart();
  van.handbrake = false;
  van.gearMode = mode;
  if (mode === 'manual') van.gear = reverse ? -1 : 2;
  if (low) van.toggleLow();

  function pedal(which, down) {
    if (!keys) { input.setTouchPedal(which, Number(down)); return; }
    const event = new Event(down ? 'keydown' : 'keyup', { cancelable: true });
    event.code = keys === 'arrows'
      ? (which === 'gas' ? 'ArrowUp' : 'ArrowDown')
      : (which === 'gas' ? 'KeyW' : 'KeyS');
    events.dispatchEvent(event);
  }
  const drive = reverse && mode === 'auto' ? 'brake' : 'gas';
  const brake = drive === 'gas' ? 'brake' : 'gas';
  pedal(drive, true);

  function step() {
    const pos = ground.nearestRoad(van.x, van.z, 8);
    assert(pos?.sample.road === road && Math.abs(pos.lat) < 2.2, 'van followed the road');
    // Look ahead along the curve. Only steering is automated; pedals go through Input.
    const target = road.frame(pos.s + toward * 6);
    const dx = (target.x - van.x) * direction, dz = (target.z - van.z) * direction;
    const sin = Math.sin(van.yaw), cos = Math.cos(van.yaw);
    input.setTouchSteer(clampSteer(Math.atan2(dx * cos - dz * sin, -dx * sin - dz * cos) * 1.3 * direction));
    input.update(dt, Math.abs(van.vx));
    const raw = { steer: input.steer, gas: input.gas, brake: input.brake };
    const controls = { ...raw };
    first?.assistDriving(dt, van, controls);
    van.update(dt, controls, ground, clearRoad);
    return { s: pos.s, speed: Math.abs(van.speedKmh), raw, controls };
  }
  return { first, step, pedal, drive, brake, dt };
}

function run(car, done, seconds = 70) {
  const frames = [];
  for (let i = 0; i < seconds / car.dt; i++) {
    const frame = car.step();
    frames.push(frame);
    if (done(frame)) return frames;
  }
  assert.fail(`drive did not reach its destination (s=${frames.at(-1).s.toFixed(1)}, speed=${frames.at(-1).speed.toFixed(1)})`);
}

const cases = [
  ['auto forward / keyboard', { s: road.length - 9, toward: -1, keys: true }, boundary - 45],
  ['auto reverse / touch', { s: boundary + 12, toward: 1, reverse: true }, road.length - 18],
  ['manual forward / touch', { s: boundary + 12, toward: 1, mode: 'manual', dt: 1 / 20 }, road.length - 18],
  ['manual reverse / arrows', { s: road.length - 9, toward: -1, mode: 'manual', reverse: true, keys: 'arrows', dt: 1 / 20 }, boundary + 3],
  ['auto forward / low range and 4WD', { s: road.length - 9, toward: -1, low: true }, boundary + 3],
];
for (const [name, options, finish] of cases) {
  const car = driver(options);
  const frames = run(car, ({ s }) => (s - finish) * options.toward >= 0);
  const village = frames.filter(({ s }) => s >= boundary);
  const peak = Math.max(...village.map(({ speed }) => speed));
  const settled = village.filter(({ s }) => Math.abs(s - options.s) > 85);
  const nearLimit = settled.filter(({ speed }) => speed >= 18).length;
  const downhill = settled.filter(({ s }) => heightAt(s - options.toward * 5) - heightAt(s + options.toward * 5) > 0.15);
  assert(peak <= 20.5, `${name}: village peak ${peak.toFixed(2)} km/h`);
  assert(nearLimit > settled.length * 0.75, `${name}: too little time near 20 km/h`);
  assert(downhill.length * car.dt >= 1, `${name}: at least one second of full throttle on a downhill grade`);
  const outside = frames.filter(({ s }) => s < boundary);
  if (outside.length) {
    for (const { controls, raw } of outside) assert.deepEqual(controls, raw, 'full pedals outside the village');
    assert(outside.at(-1).speed > 30, 'accelerates beyond 20 km/h on the forest road');
  }
  console.log(`${name}: peak ${peak.toFixed(2)} km/h in Urmanly`);
}

const returning = driver({ s: boundary - 52, toward: 1, keys: true });
returning.first.assist = 25; // A pending stop at the GAI must not limit driving in the forest.
const inbound = run(returning, ({ s }) => s >= boundary + 85, 35);
const entry = inbound.findIndex(({ s }) => s >= boundary);
assert(inbound[entry - 1].speed > 30, 'returns from the forest above the cap');
for (const { controls, raw } of inbound.slice(0, entry)) assert.deepEqual(controls, raw);
assert(inbound[entry].controls.gas < inbound[entry].raw.gas, 'limiter resumes on entry');
const caught = inbound.findIndex(({ speed }, i) => i >= entry && speed <= 20.5);
assert(caught > entry && (caught - entry) * returning.dt < 3, 'slows smoothly after entering at speed');
for (let i = entry; i <= caught; i++) {
  assert(Math.abs(inbound[i].speed - inbound[i - 1].speed) < 0.5, 'no sudden change in speed at the boundary');
}
assert(inbound.slice(caught).every(({ speed }) => speed <= 20.5), 'stays limited after re-entry');
console.log(`Re-entry: ${inbound[entry - 1].speed.toFixed(1)} km/h at the boundary, under 20.5 in ${((caught - entry) * returning.dt).toFixed(1)} s`);

for (const options of [cases[0][1], cases[1][1]]) {
  const car = driver(options);
  run(car, ({ speed }) => speed >= 18, 20);
  car.pedal(car.brake, true);
  const braking = run(car, ({ speed }) => speed < 5, 3);
  assert(braking.every(({ raw, controls }) => controls[car.brake] >= raw[car.brake]), 'player brake stays available while drive is held');
  car.pedal(car.drive, false);
  const stopped = run(car, ({ speed }) => speed < 1, 3);
  assert(stopped.every(({ raw, controls }) => controls[car.brake] === raw[car.brake]), 'player has full control of braking to a stop');
}

for (const [name, tutorial] of [['lesson before start', false], ['later day or sandbox', null]]) {
  const car = driver({ s: road.length - 9, toward: -1, tutorial });
  const frames = run(car, ({ speed }) => speed > 32, 30);
  assert(frames.at(-1).s > boundary, `${name}: unrestricted speed reached inside the village`);
  for (const { controls, raw } of frames) assert.deepEqual(controls, raw);
}
console.log('PASS: forest exit, re-entry, player brakes and unrestricted driving outside the lesson.');

// A driver can leave the lane for a driveway, including the home yard beyond its endpoint.
const townStreet = road.frame(boundary + 80), gate = road.frame(road.length);
const villageLesson = lesson();
villageLesson.start();
for (const [x, z] of [[townStreet.x + 12 * townStreet.rx, townStreet.z + 12 * townStreet.rz],
                       [gate.x + 14 * gate.tx, gate.z + 14 * gate.tz]]) {
  const van = new Vehicle();
  van.place(x, z, 0, ground);
  van.vx = 22 / 3.6;
  const pedals = { steer: 0, gas: 1, brake: 0 };
  villageLesson.assistDriving(1 / 60, van, pedals);
  assert.equal(pedals.gas, 0, 'village driveways and the home yard share the street limit');
}

const gai = lesson();
gai.start();
gai.assist = 25;
const van = new Vehicle();
const post = ground.main.frame(ground.marks.town + 336);
van.place(post.x, post.z, Math.atan2(post.tx, post.tz), ground);
van.vx = 35 / 3.6;
const approach = { steer: 0, gas: 1, brake: 0.2 };
gai.assistDriving(1 / 60, van, approach);
assert.deepEqual(approach, { steer: 0, gas: 0, brake: 0.5 }, 'existing GAI pull-in assist');
console.log('PASS: GAI pull-in assist remains available at the post.');
