import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Ground, newGround, SURF } from './src/world/Ground';
      export { ruralTrackGroundWeight, woodlandDrivingWeight } from './src/world/WoodlandRoad';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { Ground, newGround, SURF, ruralTrackGroundWeight, woodlandDrivingWeight } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);
const ground = new Ground();
const { main, marks, stub, fieldRoad, homeRoad } = ground;
const roadById = (id) => ground.roads.find((road) => road.id === id);

function point(road, s, lat = 0) {
  const f = road.frame(s);
  const extension = s - Math.max(0, Math.min(s, road.length));
  return [f.x + f.rx * lat + f.tx * extension, f.z + f.rz * lat + f.tz * extension];
}

const near = (a, b, limit, label) => assert(Math.abs(a - b) <= limit, `${label}: ${a} vs ${b}`);

function checkSection(road, s, heading) {
  const label = `${road.id} s=${s.toFixed(2)} heading ${heading}`;
  const half = road.zoneAt(s).width / 2;
  assert.equal(ruralTrackGroundWeight(road, s), 1, label);
  const center = point(road, s);
  near(ground.height(...center), ground.base(...center), 0.20, `${label} center follows natural grade`);
  for (const side of [-1, 1]) {
    const direction = heading * side;
    const query = (offset) => ground.query(...point(road, s, direction * (half + offset)), newGround());
    near(query(-0.04).height, query(0.04).height, 0.035, `${label} edge ${side}`);
    for (let d = 0.25; d <= 5; d += 0.25) {
      near(query(d).height, query(d - 0.25).height, 0.10, `${label} shoulder ${side} at ${d} m`);
    }
    for (const distance of [3, 6, 10, 15]) {
      const at = point(road, s, direction * (half + distance));
      const sample = query(distance);
      const bypass = road === main && Math.abs(s - (marks.sosStart - 60)) <= 1 && direction < 0 && distance === 15;
      if (bypass) {
        assert.equal(ground.nearestRoad(...at, 22).sample.road.id, 'forest-bypass');
        continue;
      }
      assert(!sample.onRoad, `${label} sample ${side}/${distance} reaches the open verge`);
      near(sample.height, ground.base(...at), 0.19, `${label} physical verge ${side}/${distance}`);
      near(ground.terrainAt(...at), ground.base(...at), 0.19, `${label} terrain mesh ${side}/${distance}`);
    }
  }
}

const floodplain = [3157, marks.mud + 1, 3185, 3215, 3250, 3275, 3300, 3330, 3360, 3390, 3450, 3485];
const meadow = [main.zones[8].from - 1, main.zones[8].from + 1, marks.zarStart - 25, marks.zarStart];
const approaches = [marks.sosStart - 61, marks.sosStart - 59, marks.sosStart - 4, marks.sosEnd + 24, marks.sosEnd + 26];
for (const heading of [1, -1]) {
  const stations = [...approaches, ...floodplain, ...meadow];
  for (const s of heading === 1 ? stations : stations.reverse()) checkSection(main, s, heading);
  checkSection(stub, (ground.branch.borEnd + (ground.branch.kaiStart - 30)) / 2, heading);
  checkSection(fieldRoad, fieldRoad.length / 2, heading);
  const lane = roadById('village-lane');
  checkSection(lane, lane.length / 2, heading);
}

const slopeS = 3330;
const left = point(main, slopeS, -8.4), right = point(main, slopeS, 8.4);
const naturalSlope = ground.base(...right) - ground.base(...left);
assert(naturalSlope > 0.7, 'floodplain slope probe has an uphill side');
near(ground.height(...right) - ground.height(...left), naturalSlope, 0.13, 'the verge keeps its cross-slope');
for (const lat of [-0.72, 0.72]) {
  const at = point(main, slopeS, lat);
  const h = ground.height(...at);
  assert(ground.base(...at) - h > 0.12, 'the wheel path is cut into natural ground');
  assert(ground.terrainAt(...at) < h - 0.08, 'refined mesh clears the physical rut');
}

const mud = main.puddles.filter(({ s }) => s > marks.mud && s < marks.bridge - 17);
assert.equal(mud.length, 24, 'the floodplain keeps its original puddles');
for (const { s, lat, depth } of mud) {
  const sample = ground.query(...point(main, s, lat), newGround());
  assert(sample.puddle && sample.surface === 'mud' && sample.water >= depth * 0.75 - 0.032);
  assert(sample.crr >= SURF.mud.crr + 0.029, 'standing water retains its rolling drag');
  assert.equal(woodlandDrivingWeight(main, s), 0, 'ground grade leaves the floodplain driving profile active');
}

for (const [road, s] of [[main, marks.bridge], [main, marks.town + 442], [homeRoad, ground.homeMarks.hollow],
  [roadById('hunters-track'), 200], [roadById('quarry'), ground.fieldLink.quarryS], [fieldRoad, 0],
  [fieldRoad, fieldRoad.length], [roadById('forestry-ring'), ground.fieldLink.forestryS]]) {
  assert.equal(ruralTrackGroundWeight(road, s), 0, `${road.id}: preserves special profiles and junction levels`);
}
near(fieldRoad.frame(0).y, -4.173326, 0.00001, 'quarry link level');
near(fieldRoad.frame(fieldRoad.length).y, -10.014424, 0.00001, 'forestry link level');
for (const [id, junctionS, direction] of [['mud-bypass', marks.bridge - 105, -1], ['apiary', marks.bridge + 390, 1]]) {
  const branch = roadById(id);
  const tip = direction < 0 ? branch.length : 0;
  let sideNearestOnMain = false;
  for (let ds = -27; ds <= 27; ds += 0.2) {
    const s = junctionS + ds;
    for (let lat = -9.9; lat <= 10; lat += 0.2) {
      const at = point(main, s, lat);
      const sample = ground.query(...at, newGround());
      near(sample.height, ground.height(...point(main, s + 0.01, lat)), 0.025, `${id} longitudinal seam s=${s} lat=${lat}`);
      near(sample.height, ground.height(...point(main, s, lat + 0.01)), 0.025, `${id} lateral seam s=${s} lat=${lat}`);
      if (Math.abs(lat) > main.zoneAt(s).width / 2 || sample.road !== branch) continue;
      const parent = ground.nearestRoad(...at, 12, main);
      sideNearestOnMain = true;
      near(sample.height, ground.woodlandRoadHeight(main, parent.s, parent.lat), 0.001, `${id} keeps the main lane relief`);
    }
  }
  assert(sideNearestOnMain, `${id}: probes cover locations inside the main lane with the branch nearer`);
  for (const lat of [-0.72, 0, 0.72]) {
    const at = point(branch, tip + direction * 17, lat);
    const own = ground.nearestRoad(...at, 12, branch);
    near(ground.height(...at), ground.woodlandRoadHeight(branch, own.s, own.lat), 0.001, `${id} regains its own profile`);
  }
}
for (const road of [main, roadById('apiary'), roadById('camp-road')]) {
  for (const lat of [-0.72, 0, 0.72]) {
    for (let s = road.length - 4; s <= road.length + 2; s += 0.25) {
      near(ground.height(...point(road, s, lat)), ground.height(...point(road, s + 0.25, lat)), 0.06,
        `${road.id}: no lip at the end of the track`);
    }
  }
}

console.log('PASS: floodplain, Sosnovka transitions and meadow tracks follow natural ground with inset ruts and flush shoulders.');
console.log('PASS: retained mud pools and drag, special grades, link levels and smooth track ends.');
console.log('PASS: continuous mud-bypass and apiary junctions retain the main lane relief and recover the branch profile.');
