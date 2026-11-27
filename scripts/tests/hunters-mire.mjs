import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Ground, newGround, SURF } from './src/world/Ground';
      export { hunterMire, HUNTER_MIRE_CENTER, HUNTER_MIRE_PUDDLES } from './src/world/HuntersMire';
      export { Vehicle } from './src/vehicle/Vehicle';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { Ground, hunterMire, HUNTER_MIRE_CENTER, HUNTER_MIRE_PUDDLES, newGround, SURF, Vehicle } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);
const ground = new Ground();
const road = ground.sideRoads.find((candidate) => candidate.id === 'hunters-track');
assert(road && road.length > 300);
const point = (s, lat = 0) => {
  const f = road.frame(s);
  return [f.x + f.rx * lat, f.z + f.rz * lat];
};
const query = (s, lat) => ground.query(...point(s, lat), newGround());
const centre = HUNTER_MIRE_CENTER;
assert.equal(centre, 200);
for (const s of [158, 169, 232, 240]) {
  assert.equal(hunterMire(s, -0.8), 0, 'approach and exit fade back to normal traction');
  assert(Math.abs(query(s, -0.8).crr - SURF.dirt.crr) < 0.00001);
}
assert(hunterMire(centre, -0.7) > 0.95 && hunterMire(centre, 1.3) < 0.1);
assert.deepEqual(road.puddles.filter((p) => p.s >= 170 && p.s <= 232), HUNTER_MIRE_PUDDLES);
for (const p of HUNTER_MIRE_PUDDLES) {
  const q = query(p.s, p.lat);
  assert(q.road === road && q.onRoad && q.puddle && q.water > 0.04 && q.water < 0.1);
  assert(!query(p.s, 1.45).puddle, 'right shoulder stays above the pool');
  const [x, z] = point(p.s, p.lat);
  const y = road.frame(p.s).y + road.detail(p.s, p.lat, road.zoneAt(p.s)) - 0.015;
  assert(Math.abs(q.height - y) < 0.002 && ground.terrainAt(x, z) < y - 0.2, 'the road mesh exposes the physical cut');
}
for (const s of [193, 200, 207]) {
  const sunken = query(s, -1.05), firm = query(s, 1.45);
  assert(sunken.crr > firm.crr * 4 && sunken.mu < firm.mu);
  assert(firm.height - sunken.height > 0.24, 'the mire falls across the track into the left rut');
}
const mud = query(centre, -0.42);
ground.snow = 1;
const frozen = query(centre, -0.42);
assert(!frozen.puddle && frozen.water === 0 && frozen.crr < mud.crr / 3);
ground.snow = 0;

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
function drive({ lat, low = false, start = 160, end = 240, wet = 0.65, toward = 1, thaw = false }) {
  ground.wet = wet;
  ground.thaw = thaw;
  const van = new Vehicle();
  const [x, z] = point(start, lat), [ax, az] = point(start + toward, lat);
  van.place(x, z, Math.atan2(x - ax, z - az), ground);
  van.startEngine();
  van.catchStart();
  van.handbrake = false;
  if (low) van.toggleLow();
  const colliders = { query: () => [] };
  let s = start, waterFrames = 0, frame = 0, deviation = 0;
  for (; frame < 60 * 45; frame++) {
    const near = ground.nearestRoad(van.x, van.z, 8);
    assert(near?.sample.road === road, 'vehicle stayed on the hunters track');
    s = near.s;
    deviation = Math.max(deviation, Math.abs(near.lat - lat));
    if ((s - end) * toward >= 0) break;
    const [tx, tz] = point(s + toward * 4.3, lat);
    const dx = tx - van.x, dz = tz - van.z;
    const sn = Math.sin(van.yaw), cs = Math.cos(van.yaw);
    const steer = clamp(Math.atan2(dx * cs - dz * sn, -dx * sn - dz * cs) * 2, -1, 1);
    const gas = clamp(0.3 + (19 - van.speedKmh) * 0.17, 0, 1);
    van.update(1 / 60, { steer, gas, brake: 0 }, ground, colliders);
    if (van.wheels.some((w) => w.g.puddle)) waterFrames++;
  }
  assert(deviation < 0.35, `controlled drive held its line, deviation ${deviation}`);
  return { time: frame / 60, s, arrived: (s - end) * toward >= 0, waterFrames };
}

const right = drive({ lat: 0.81 });
const deep = drive({ lat: -0.48 });
assert(right.arrived && right.time < 26, `firm line crosses in 2H: ${JSON.stringify(right)}`);
assert(deep.time > right.time * 1.3, `deep line is meaningfully slower in 2H: ${JSON.stringify(deep)}`);
assert(deep.waterFrames > right.waterFrames, 'the two lines actually traverse different contact patches');
for (const [start, end, toward] of [[centre, 240, 1], [centre, 160, -1]]) {
  const recovery = drive({ lat: -0.48, low: true, start, end, toward, wet: 0.9, thaw: true });
  assert(recovery.arrived && recovery.time < 23 && recovery.waterFrames > 0, `4L recovers from rest: ${JSON.stringify(recovery)}`);
}
console.log(`PASS: right in 2H ${right.time.toFixed(1)} s, deep in 2H ${deep.time.toFixed(1)} s at s=${deep.s.toFixed(1)}, 4L recovery both ways.`);
