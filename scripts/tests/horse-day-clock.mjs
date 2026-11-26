import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: { contents: `
    export { Scene } from 'three';
    export { Atmosphere } from './src/world/Atmosphere';
    export { HORSE_DAY, HORSE_EVENING, HORSE_NIGHT } from './src/world/HorseErrands';
    export { HorseDayClock } from './src/game/HorseDayClock';
    export { loadDay, saveDay } from './src/game/Autosave';
    export { Mission } from './src/game/Mission';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { Scene, Atmosphere, HORSE_DAY, HORSE_EVENING, HORSE_NIGHT, HorseDayClock, loadDay, saveDay, Mission } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const clock = new HorseDayClock();
const ground = { main: { nearestS: () => 0 }, nearestRoad: () => null, marks: { junction: 1000, mud: 2000 }, snow: 0 };
const orders = [{ id: 'letter', dest: 'sosnovka', due: null }];
const mission = new Mission({ stops: [] }, ground, {}, orders);
const van = { x: 0, z: 0, damage: 0, engine: 'off', yaw: 0, fuel: 1, steer: 0, rad: 0 };
const conditions = { lights: false, wipers: false, rain: 0, dark: 0 };
mission.update(25, van, false, conditions);
clock.advance(25, false);
assert.equal(mission.time, 0, 'A parked van with the engine off spends no route time');
assert.equal(clock.time, 25, 'The same simulation time still starts the horse errands');
assert.equal(clock.advance(0, false), 25, 'Pause and cut scenes use zero simulation seconds');
assert.equal(clock.advance(.05, false), 25.05, 'Continue resumes at the same point');

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
const checkpoint = { v: 1, day: 2, runs: 1, at: 0, planned: orders, ...mission.snapshot(), time: 13, van };
for (const [value, expected] of [[clock.time, clock.time], [0, 0], [undefined, 13], [-1, 13], ['25', 13], [Infinity, 13]]) {
  saveDay({ ...checkpoint, horseTime: value });
  const saved = loadDay(2, 1);
  assert(saved, 'Legacy or invalid horse time leaves the route checkpoint usable');
  mission.restore(saved);
  clock.reset(mission.time, saved.horseTime);
  assert.equal(clock.time, expected);
  assert.equal(loadDay(3, 1), null, 'A new day never inherits the prior day’s checkpoint');
}
saveDay({ ...checkpoint, deadlineBonus: undefined, time: -80 });
const legacy = loadDay(2, 1);
mission.grantHeadStart(90);
mission.restore(legacy);
clock.reset(mission.time, legacy.horseTime);
assert.equal(clock.time, 10, 'Legacy negative deadline time uses the restored elapsed time');
clock.reset();
assert.equal(clock.time, 0, 'Restart begins a fresh schedule');
clock.enterEvening();
assert.equal(clock.time, HORSE_EVENING, 'An early finish opens the homeward drive in the evening');
clock.advance(HORSE_NIGHT - HORSE_EVENING + 5, false);
clock.enterEvening();
assert.equal(clock.time, HORSE_NIGHT + 5, 'Entering the homeward drive preserves a later time');
assert.equal(clock.advance(HORSE_DAY, false), HORSE_NIGHT + HORSE_DAY + 5, 'Story night lasts until the player begins the next day');

const atmo = new Atmosphere(new Scene());
clock.reset();
for (const [dt, expected, phase] of [
  [20, 20, 'morning'], [HORSE_DAY - 20, HORSE_DAY, 'day'],
  [HORSE_EVENING - HORSE_DAY, HORSE_EVENING, 'evening'],
  [HORSE_NIGHT - HORSE_EVENING, HORSE_NIGHT, 'night'], [HORSE_DAY, 0, 'morning'], [20, 20, 'morning'],
]) {
  assert.equal(clock.advance(dt, true), expected, 'Automatic sandbox runs through a full cycle and starts again');
  assert.equal(clock.phase(atmo.fixedHour), phase);
}

for (const [anchor, phase, late] of [
  [0, 'morning', HORSE_DAY - 1], [HORSE_DAY, 'day', HORSE_EVENING - 1],
  [HORSE_EVENING, 'evening', HORSE_EVENING + HORSE_NIGHT], [HORSE_NIGHT, 'night', HORSE_NIGHT * 2],
]) {
  atmo.cycleClock();
  clock.setSandboxHour(atmo.fixedHour);
  assert.equal(clock.phase(atmo.fixedHour), phase);
  assert.equal(clock.time, anchor, 'Each new light setting seeks once');
  assert.equal(clock.advance(2, true), anchor + 2, 'Selected phase still advances its errand');
  clock.setSandboxHour(atmo.fixedHour);
  assert.equal(clock.time, anchor + 2, 'Reading the same fixed hour never rewinds an actor');
  assert.equal(clock.advance(HORSE_NIGHT - 2, true), late);
}
atmo.cycleClock();
clock.setSandboxHour(atmo.fixedHour);
assert.equal(atmo.fixedHour, null);
assert.equal(clock.advance(10, true), 10, 'Leaving fixed night resumes the natural cycle');
console.log('PASS: horse schedule through ignition off, pause, save/legacy/reset, story evening and sandbox clock controls');
