import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Ground, newGround, SURF } from './src/world/Ground';
      export { Vehicle } from './src/vehicle/Vehicle';
      export { woodlandEndFade, woodlandLine, woodlandRoadWeight, woodlandVergeWeight, woodlandShoulderWidth } from './src/world/WoodlandRoad';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { Ground, Vehicle, newGround, SURF, woodlandEndFade, woodlandLine, woodlandRoadWeight, woodlandVergeWeight, woodlandShoulderWidth } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);
const ground = new Ground();
const { main, marks } = ground;
const hunters = ground.roads.find((road) => road.id === 'hunters-track');
const roadById = (id) => ground.roads.find((road) => road.id === id);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function point(road, s, lat = 0) {
  const f = road.frame(s);
  const extension = s - clamp(s, 0, road.length);
  return [f.x + f.rx * lat + f.tx * extension, f.z + f.rz * lat + f.tz * extension];
}

const query = (road, s, lat) => ground.query(...point(road, s, lat), newGround());
const close = (a, b, tolerance, label) => assert(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);

function drive(road, from, to, { line = (s) => woodlandLine(road, s), target = () => 29, throttle } = {}) {
  const direction = Math.sign(to - from);
  const [x, z] = point(road, from, line(from));
  const [ax, az] = point(road, from + direction, line(from + direction));
  const van = new Vehicle();
  van.place(x, z, Math.atan2(x - ax, z - az), ground);
  van.startEngine();
  van.catchStart();
  van.handbrake = false;
  const noColliders = { query: () => [] };
  const seconds = Math.abs(to - from) / 3.3 + 22;
  const maxFrames = Math.ceil(seconds * 60);
  let peakRoll = 0, peakPitch = 0, maxDeviation = 0, peakWheelStep = 0;
  let puddleFrames = 0, mudFrames = 0, cruiseSpeedSum = 0, cruiseFrames = 0;
  let s = from, i = 0;
  for (; i < maxFrames; i++) {
    // Keep steering on the chosen branch when another centreline is nearer at a mouth.
    const sample = road.sampleAt(road.nearestS(van.x, van.z));
    s = sample.s + (van.x - sample.x) * sample.tx + (van.z - sample.z) * sample.tz;
    if ((s - to) * direction >= 0) break;
    const aim = s + direction * 5.2;
    const [tx, tz] = point(road, aim, line(aim));
    const dx = tx - van.x, dz = tz - van.z;
    const sin = Math.sin(van.yaw), cos = Math.cos(van.yaw);
    const steer = clamp(Math.atan2(dx * cos - dz * sin, -dx * sin - dz * cos) * 2, -1, 1);
    const error = target(s) - van.speedKmh;
    const gas = throttle ?? clamp(0.28 + 0.13 * error, 0, 1);
    const brake = throttle === undefined ? clamp((-error - 4) * 0.08, 0, 0.25) : 0;
    const frame = road.frame(s);
    const lat = (van.x - frame.x) * frame.rx + (van.z - frame.z) * frame.rz;
    maxDeviation = Math.max(maxDeviation, Math.abs(lat - line(s)));
    van.update(1 / 60, { steer, gas, brake }, ground, noColliders);
    peakRoll = Math.max(peakRoll, Math.abs(van.roll));
    peakPitch = Math.max(peakPitch, Math.abs(van.pitch));
    peakWheelStep = Math.max(peakWheelStep, ...van.wheels.map((wheel) => wheel.hit));
    if (van.wheels.some((wheel) => wheel.g.puddle)) puddleFrames++;
    if (van.wheels.some((wheel) => wheel.g.surface === 'mud')) mudFrames++;
    if (i >= 120) {
      cruiseSpeedSum += van.speedKmh;
      cruiseFrames++;
    }
  }
  assert(i < maxFrames, `${road.id}: 2H advances from ${from.toFixed(1)} to ${to.toFixed(1)}, reached ${s.toFixed(1)}`);
  assert(!van.fourWD && !van.low && maxDeviation < 0.85, `${road.id}: holds the line in 2H, deviation ${maxDeviation}`);
  return { seconds: i / 60, speed: cruiseSpeedSum / cruiseFrames, peakRoll, peakPitch, peakWheelStep, mudFrames, puddleFrames };
}

const fork = marks.junction;
const north = main.zones[4].from;
const east = main.zones[7].from;
ground.wet = 0.66;
const sections = [
  [main, fork + 34, marks.sosStart - 12, [fork + 204, fork + 460, fork + 540]],
  [main, north - 15, marks.mud - 40, [north + 224, north + 334, north + 524]],
  [main, east + 32, east + 160, [east + 54]],
  ['forest-bypass', 'forestry-ring', 'mud-bypass', 'apiary', 'camp-road'],
  [hunters, 245, hunters.length + 12, [324]],
].flatMap((section) => typeof section[0] === 'string'
  ? section.map((id) => { const road = roadById(id); return [road, 22, road.length - 14, []]; })
  : [section]);
for (const [road, start, finish, cautionSites] of sections) {
  const target = (s) => cautionSites.some((site) => Math.abs(site - s) < 26) ? 23 : road === main ? 33 : 26;
  for (const [from, to] of [[start, finish], [finish, start]]) {
    const d = drive(road, from, to, { target });
    assert(d.speed > 19 && d.peakRoll < 0.18 && d.peakPitch < 0.19 && d.peakWheelStep < 0.16,
      `${road.id} ${from.toFixed(1)} → ${to.toFixed(1)}: keeps moving with modest body motion: ${JSON.stringify(d)}`);
    assert(d.puddleFrames === 0, `${road.id}: the firm wheel line stays out of standing water`);
  }
}

const timeAdvantages = [];
for (const [s, wetSide] of [[fork + 204, -1], [north + 224, 1], [east + 54, 1]]) {
  const firm = query(main, s, woodlandLine(main, s) + wetSide * 0.72);
  const soft = query(main, s, wetSide * 1.22);
  assert.equal(firm.surface, 'dirt');
  assert.equal(soft.surface, 'mud');
  assert(soft.crr > 4 * firm.crr && soft.mu < firm.mu && firm.height - soft.height > 0.10);
  const goSoft = () => wetSide * 0.53;
  for (const side of [-1, 1]) {
    const from = s - side * 34, to = s + side * 31;
    const clean = drive(main, from, to, { throttle: 0.72 });
    const wet = drive(main, from, to, { line: goSoft, throttle: 0.72 });
    assert(clean.seconds < wet.seconds * 0.96 && wet.puddleFrames > clean.puddleFrames + 10,
      `lateral choice at ${s.toFixed(1)} in direction ${side}: ${JSON.stringify({ clean, wet })}`);
    assert(wet.peakRoll > clean.peakRoll + 0.02, 'charging through the soft wheel cut leans the van farther');
    timeAdvantages.push(wet.seconds - clean.seconds);
  }
}

assert(woodlandRoadWeight(main, marks.town + 442) > 0.95, 'photo site is in the rural verge treatment');
assert.equal(woodlandRoadWeight(main, ground.railLine.s), 0, 'the crossing apron is exempt');
assert.equal(query(main, marks.town + 442, 1).surface, 'asphalt');
assert.equal(query(main, marks.bridge, 0.72).surface, 'wood');
assert.equal(query(main, marks.mud + 100, 0.72).surface, 'mud');
close(query(main, marks.town + 442, 0.72).height, -7.498194, 0.00001, 'the photographed asphalt wheel line retains its grade');
close(query(main, ground.railLine.s, 0.72).height, -6.170867, 0.00001, 'the rail approach retains its grade');
close(query(main, marks.bridge, 0.72).height, -1.637999, 0.00001, 'the bridge keeps its deck height');
const lowlandS = marks.mud + 100;
const wheelPosition = point(main, lowlandS, 0.72);
const wheelHeight = ground.height(...wheelPosition);
assert(wheelHeight < ground.base(...wheelPosition) - 0.2, 'the lowland rut lies within the local floodplain soil');
assert(query(main, lowlandS, 0).height - wheelHeight > 0.15, 'the original lowland wheel cut remains deep');
close(query(main, marks.sosStop, 0.72).height, 4.868763, 0.00001, 'the village stop retains its road profile');
close(ground.fieldRoad.frame(0).y, -4.173326, 0.00001, 'field connection to the quarry matches its previous level');
close(ground.fieldRoad.frame(ground.fieldRoad.length).y, -10.014424, 0.00001, 'field connection to the forestry matches its previous level');
assert(query(main, fork + 204, 1.1).crr < SURF.dirt.crr + 0.013, 'the opposite side remains firm');
assert(main.bogAt(fork + 540) > 0.85, 'the old chase hollow still exists');
for (const id of ['cemetery', 'quarry']) {
  const road = roadById(id);
  assert.equal(woodlandRoadWeight(road, 60), 0);
  assert(woodlandVergeWeight(road, 60) > 0.9, 'wooded gravel has a graded forest edge');
  assert.equal(query(road, 60, 0.72).surface, 'gravel');
}
assert.equal(query(ground.stub, ground.branch.bor + 35, 0.72).surface, 'gravel');

for (const s of [marks.sosStart - 111, marks.sosStart - 4, marks.sosEnd + 120]) {
  for (const side of [-1, 1]) {
    const half = main.zoneAt(s).width / 2;
    for (let d = 0.35; d < 5; d += 0.35) {
      close(query(main, s, side * (half + d)).height, query(main, s, side * (half + d - 0.35)).height,
        0.24, 'crossroads do not abruptly fall through to the raw bed');
    }
  }
}

for (const [road, s] of [[main, marks.town + 442], [main, fork + 224], [main, north + 150], [roadById('forestry-ring'), 440], [hunters, hunters.length - 25]]) {
  const h = road.zoneAt(s).width / 2;
  for (const side of [-1, 1]) {
    const width = woodlandShoulderWidth(road, s, side);
    const shoulder = (d) => query(road, s, side * (h + d)).height;
    close(shoulder(-0.04), shoulder(0.04), 0.03, 'lane and verge meet');
    close(shoulder(0), shoulder(3), 0.27, 'no steep near bank');
    for (let d = 0.3; d < width; d += 0.3) {
      close(shoulder(d), ground.woodlandRoadHeight(road, s, side * (h + d)), 0.008, 'wheel and mesh use one verge profile');
      close(shoulder(d), shoulder(d - 0.3), 0.09, 'verge blends gradually into terrain');
    }
    close(shoulder(width), ground.terrainAt(...point(road, s, side * (h + width))), 0.003, 'outer verge meets the ground');
  }
}

for (const lat of [-3.5, -1.5, -0.72, 0, 0.72, 1.5, 3.5]) {
  for (let s = hunters.length - 35; s < hunters.length + 9; s += 0.25) {
    close(query(hunters, s, lat).height, query(hunters, s + 0.25, lat).height, 0.055, 'no longitudinal lip on the clearing');
    if (s >= hunters.length - 9) {
      close(query(hunters, s, lat).height, ground.terrainAt(...point(hunters, s, lat)), 0.001, 'last road rows are the ground');
      assert(!query(hunters, s, lat).onRoad && query(hunters, s, lat).surface === 'grass');
    }
  }
}
assert.equal(woodlandLine(hunters, hunters.length - 8), 0);
assert.equal(woodlandEndFade(hunters, hunters.length - 8), 0);

console.log('PASS: relaxed 2H in both directions on three main woodland sectors, five detours and the hunters clearing.');
console.log(`PASS: firm line saves ${Math.min(...timeAdvantages).toFixed(1)}–${Math.max(...timeAdvantages).toFixed(1)} s per wet site. Stable road connections, flush verges and lip-free hunters tip.`);
