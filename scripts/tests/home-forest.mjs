import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Ground, newGround } from './src/world/Ground';
      export { homeForestProfile, homeForestShoulder } from './src/world/HomeForest';
      export { Railway } from './src/world/Railway';
      export { STREET_DIVISIONS } from './src/world/UrmanlyStreet';
      export { FirstMorning } from './src/game/FirstMorning';
      export { Vehicle } from './src/vehicle/Vehicle';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { FirstMorning, Ground, homeForestProfile, homeForestShoulder, newGround, Railway, STREET_DIVISIONS, Vehicle } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);
const ground = new Ground();
const road = ground.homeRoad;
const { hollow, village } = ground.homeMarks;
const profile = (s) => homeForestProfile(s, village, hollow);
const point = (s, lat = 0) => {
  const f = road.frame(s);
  return [f.x + f.rx * lat, f.z + f.rz * lat];
};
const centre = (s, track) => point(s, profile(s)[track]);
const surface = (s, lat = 0) => ground.query(...point(s, lat), newGround());
const close = (a, b, label, tolerance = 0.001) => assert(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const triangleHeight = (x, z) => {
  const gx = (x - ground.minX) / ground.step, gz = (z - ground.minZ) / ground.step;
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const cell = ground.homeForestCells.get(iz * ground.nx + ix);
  assert(cell, 'forest wheel line has refined terrain');
  const div = STREET_DIVISIONS, spacing = ground.step / div;
  const cx = (gx - ix) * div, cz = (gz - iz) * div;
  const i = Math.floor(cx), j = Math.floor(cz), u = cx - i, v = cz - j;
  const vertex = (a, b) => ground.terrainAt(
    ground.minX + (ix * div + a) * spacing, ground.minZ + (iz * div + b) * spacing,
  ) + cell.relief[b * (div + 1) + a];
  if (u + v <= 1) return vertex(i, j) * (1 - u - v) + vertex(i + 1, j) * u + vertex(i, j + 1) * v;
  return vertex(i + 1, j + 1) * (u + v - 1) + vertex(i + 1, j) * (1 - v) + vertex(i, j + 1) * (1 - u);
};

// World-space targets from the preceding playtest are used by saved positions and yard placement.
for (const [s, x, z, y, tx, tz] of [
  [0, 57.468429, -643.704480, -7.681844, -0.994348, 0.106168],
  [40, 17.593324, -643.313597, -8.104567, -0.997016, -0.077197],
  [village - 15, -488.889791, -471.360346, 7.647037, -0.983079, -0.183185],
  [village + 22, -524.241366, -482.070053, 9.274444, -0.925717, -0.378218],
  [village + 104, -593.616759, -525.014729, 9.116987, -0.751196, -0.660080],
  [road.length, -735, -700, 7.950828, -0.539371, -0.842068],
]) {
  const f = road.frame(s);
  for (const [i, n] of [x, z, y, tx, tz].entries()) close([f.x, f.z, f.y, f.tx, f.tz][i], n, `fixed road frame at ${s}`);
}
assert.equal(road.length - village, 330);
assert.equal(road.forestProfileAt(40), undefined);
assert.equal(road.forestProfileAt(village + 104), undefined);
assert.equal(profile(45).weight, 0);
assert.equal(profile(village - 8).weight, 0);
close(ground.terrainAt(...point(village + 22, 7.2)), 9.193150, 'yard approach remains level with the village');

const approach = road.frame(hollow + 68), bottom = road.frame(hollow + 2);
assert(approach.tx * bottom.tx + approach.tz * bottom.tz < 0.72, 'actual road makes a pronounced bend');
assert(road.frame(hollow + 84).y > road.frame(hollow + 96).y + 0.2, 'descent from the village rises briefly to a crest');
const eye = [...point(hollow + 98), road.frame(hollow + 98).y + 1.95];
const [bx, bz] = point(hollow + 9), by = ground.height(bx, bz);
let hidden = false;
for (let t = 0.05; t < 0.9; t += 0.02) {
  const y = ground.height(eye[0] + (bx - eye[0]) * t, eye[1] + (bz - eye[1]) * t);
  if (y > eye[2] + (by - eye[2]) * t + 0.1) hidden = true;
}
assert(hidden, 'the road and terrain hide the hollow before the driver crests the bend');

const lengths = { main: 0, bypass: 0 };
const last = {};
let recessedWheels = 0;
for (let s = hollow - 34; s <= hollow + 70; s += 0.5) {
  const p = profile(s);
  assert(p.left > 0 && p.right > 0 && p.bypass <= p.main);
  if (Math.abs(s - hollow) <= 15) {
    assert(p.main - p.bypass > 4.5 && p.main - p.bypass < 5.1, 'distinct tracks in the hollow');
    assert(p.left - p.right > 4, 'only the outside of the bend widens');
  }
  for (const track of ['main', 'bypass']) {
    const xyz = [...centre(s, track), surface(s, p[track]).height];
    if (last[track]) {
      const [x, z, y] = last[track];
      const run = Math.hypot(xyz[0] - x, xyz[1] - z);
      lengths[track] += run;
      assert(Math.abs(xyz[2] - y) / run < 0.19, `${track}: drivable longitudinal grade`);
    }
    last[track] = xyz;
    const q = surface(s, p[track]);
    assert(q.onRoad && q.road === road && Math.abs(q.lat) < 8, `${track}: recognised by the tutorial`);
    for (const lat of [p[track] - 0.72, p[track] + 0.72]) {
      const y = surface(s, lat).height;
      close(y, triangleHeight(...point(s, lat)), `${track}: wheel contact follows mesh triangles`, 0.00001);
      if (y < ground.terrainAt(...point(s, lat)) - 0.01) recessedWheels++;
    }
  }
  for (const [side, edge] of [[-1, p.left], [1, p.right]]) {
    const width = homeForestShoulder(s, side, p.weight);
    for (let d = 0.04; d < width; d += 0.25) {
      const near = surface(s, side * (edge + d));
      const far = surface(s, side * (edge + d + 0.25));
      assert(!near.onRoad && Math.abs(near.height - far.height) < 0.165, 'shoulder blends back to the terrain');
    }
  }
}
assert.equal(profile(hollow - 34).bypass, profile(hollow - 34).main);
assert.equal(profile(hollow + 70).bypass, profile(hollow + 70).main);
assert(lengths.bypass > lengths.main + 3, 'the firm line takes the longer way around');
assert(recessedWheels > 10, 'refined triangles expose the cuts below the coarse grid');

const dryEdges = [];
let visibleDryCuts = 0, drySamples = 0;
for (const [from, to] of [[91, 375], [530, village - 9]]) {
  for (let s = from; s < to; s += 1) {
    const p = profile(s);
    for (const [side, edge] of [[-1, p.left], [1, p.right]]) {
      const h = (d) => surface(s, side * (edge + d)).height;
      const lane = h(-0.15), verge = h(0.15);
      assert(Math.abs(lane - verge) < 0.035, 'dry lane and verge are continuous at the old road edge');
      for (let d = 0.5; d <= 5; d += 0.5) {
        assert(Math.abs(h(d) - h(d - 0.5)) < 0.14, 'dry verge has a gentle cross grade');
      }
      dryEdges.push(h(3) - h(0));
      const avgBesideRut = (surface(s, side * 0.3).height + surface(s, side * 1.14).height) * 0.5;
      if (avgBesideRut - surface(s, side * 0.72).height > 0.014) visibleDryCuts++;
      drySamples++;
    }
  }
}
assert(dryEdges.filter((d) => d > 0.02).length > dryEdges.length * 0.15, 'parts of the dry verge rise naturally');
assert(dryEdges.filter((d) => d < -0.02).length > dryEdges.length * 0.15, 'parts of the dry verge fall naturally');
assert(visibleDryCuts > drySamples * 0.7, 'dry wheel marks are worn into the surrounding grade');

assert(road.puddles.length >= 4);
for (const puddle of road.puddles) {
  const q = surface(puddle.s, puddle.lat);
  assert(q.onRoad && q.puddle && q.water > 0.05 && q.surface === 'mud', 'puddle decal position is a physical depression in the wet track');
  assert(!surface(puddle.s, profile(puddle.s).bypass).puddle, 'the longer line is clear of standing water');
}
ground.wet = 0.9;
for (const wheel of [-0.76, 0.76]) {
  const p = profile(hollow);
  const wet = surface(hollow, p.main + wheel), firm = surface(hollow, p.bypass + wheel);
  assert.equal(wet.surface, 'mud');
  assert.equal(firm.surface, 'dirt');
  assert(wet.crr > firm.crr * 4 && wet.mu < firm.mu, 'the wet rut drags and the compacted dirt grips');
}
const before = surface(hollow);
ground.thaw = true;
assert(surface(hollow).crr > before.crr, 'thaw softens the hollow');
ground.thaw = false;
ground.snow = 1;
assert(surface(hollow).crr < before.crr / 2 && !surface(hollow).puddle, 'winter hardens the hollow and freezes its puddles');
ground.snow = 0;

const rail = new Railway(ground);
ground.railSupportAt = (...args) => rail.supportAt(...args);
const crossings = rail.crossings.filter((c) => c.road === road).sort((a, b) => a.s - b.s);
assert.equal(crossings.length, 3);
for (const [i, [s, u, y]] of [
  [162.692494, -168.314647, -5.448146],
  [397.298517, -390.370905, -5.698487],
  [576.314309, -564.615746, 5.746716],
].entries()) {
  const c = crossings[i];
  close(c.s, s, 'rail crossing station');
  close(c.u, u, 'rail crossing world location');
  close(c.y, y, 'rail crossing grade');
  close(surface(c.s).height, rail.heightAt(c.u) - 0.02, 'the crossing deck supports the van', 0.015);
}
const mainCrossing = ground.main.frame(ground.railLine.s);
close(ground.height(mainCrossing.x, mainCrossing.z), rail.heightAt(0), 'highway crossing deck');
ground.urmanlyStreet.bake();
for (let s = village - 16; s < village + 16; s += 0.25) {
  assert(Math.abs(surface(s + 0.25).height - surface(s).height) < 0.05, 'village seam has an even running grade');
}

function drive(track, toward, thaw = false, interval = [375, 598], throughWetRuts = track === 'main') {
  ground.thaw = thaw;
  const [start, finish] = toward > 0 ? interval : [...interval].reverse();
  const [x, z] = centre(start, track), [ax, az] = centre(start + toward, track);
  const van = new Vehicle();
  van.place(x, z, Math.atan2(x - ax, z - az), ground);
  van.startEngine();
  van.catchStart();
  van.handbrake = false;
  if (throughWetRuts) van.toggleLow();
  const noColliders = { query: () => [] };
  let puddleFrames = 0, mudFrames = 0, arrived = false;
  for (let i = 0; i < 95 * 60; i++) {
    const q = ground.nearestRoad(van.x, van.z, 12);
    assert(q?.sample.road === road && Math.abs(q.lat - profile(q.s)[track]) < 0.85, `${track}: follows the formed line`);
    if ((q.s - finish) * toward >= 0) { arrived = true; break; }
    const [tx, tz] = centre(q.s + toward * 5.5, track);
    const dx = tx - van.x, dz = tz - van.z;
    const sin = Math.sin(van.yaw), cos = Math.cos(van.yaw);
    const steer = clamp(Math.atan2(dx * cos - dz * sin, -dx * sin - dz * cos) * 1.6, -1, 1);
    const error = (track === 'main' ? 19 : 22) - van.speedKmh;
    van.update(1 / 60, { steer, gas: clamp(0.24 + error * 0.12, 0, 1), brake: clamp((-error - 3) * 0.08, 0, 0.35) }, ground, noColliders);
    if (van.wheels.some((w) => w.g.puddle)) puddleFrames++;
    if (van.wheels.some((w) => w.g.surface === 'mud')) mudFrames++;
  }
  assert(arrived, `${track} ${toward}: finishes the loop, thaw=${thaw}; s=${road.nearestS(van.x, van.z)}`);
  assert(throughWetRuts ? puddleFrames > 0 && mudFrames > 0 : puddleFrames === 0 && mudFrames === 0,
    `${track} ${toward}: wheel contact matches the chosen track`);
}
for (const toward of [-1, 1]) {
  ground.wet = 0;
  drive('main', toward, false, [47, 391], false);
  drive('main', toward, false, [531, village + 11], false);
  ground.wet = 0.9;
  drive('bypass', toward);
  drive('main', toward);
  drive('main', toward, true);
}
ground.thaw = false;

const hints = new Set();
const cab = { horn: true, lights: true, wipers: true, map: false, lookYaw: 1, lookBack: false };
const homePose = road.frame(road.length);
const post = ground.main.frame(ground.marks.home - 80);
const lesson = new FirstMorning({ villageHomes: [], homePose, postDoor: post, gai: { post } }, ground, {
  hint: (id) => hints.add(id), clearHint: () => {}, say: () => {},
}, () => cab);
const van = { speedKmh: 19, engine: 'running', throttle: 0.5, handbrake: false, fourWD: false, low: false };
lesson.start();
for (let s = road.length; s > hollow - 95; s -= 19 / 36) {
  [van.x, van.z] = centre(s, 'bypass');
  lesson.update(0.1, van);
}
assert(hints.has('ob-map'), 'first morning advances past the hollow on the bypass in 2WD high range');

console.log(`PASS: stable endpoints and crossings, concealed hollow, ${lengths.main.toFixed(1)} m wet line and ${lengths.bypass.toFixed(1)} m firm line.`);
console.log('PASS: flush dry verge, triangle wheel support, 2WD dry drives, wet fork and first-morning progression.');
