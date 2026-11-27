import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Ground, newGround, SURF, RURAL_TRACK_TERRAIN_DIVISIONS } from './src/world/Ground';
      export { kaiynlyVergeWeight } from './src/world/WoodlandRoad';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { Ground, newGround, SURF, RURAL_TRACK_TERRAIN_DIVISIONS, kaiynlyVergeWeight } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
);
const ground = new Ground();
const { stub, branch, main, marks } = ground;
const start = branch.kaiStart - 30, end = stub.length, stop = branch.kaiStop;
const half = 2.5;
const close = (a, b, tolerance, label) => assert(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);

function point(road, s, lat) {
  const { x, z, rx, rz, tx, tz } = road.frame(s);
  const extension = Math.max(0, s - road.length);
  return [x + rx * lat + tx * extension, z + rz * lat + tz * extension];
}

const query = (road, s, lat) => ground.query(...point(road, s, lat), newGround());
const height = (s, lat) => ground.height(...point(stub, s, lat));
const terrain = (s, lat) => ground.terrainAt(...point(stub, s, lat));

assert.equal(stub.zones.at(-1).from, start);
assert.equal(kaiynlyVergeWeight(stub, start - 0.01), 0);
assert.equal(kaiynlyVergeWeight(stub, start), 0);
assert(kaiynlyVergeWeight(stub, start + 0.1) < 0.001);
assert(kaiynlyVergeWeight(stub, start + 14) > 0 && kaiynlyVergeWeight(stub, start + 14) < 1);
assert.equal(kaiynlyVergeWeight(stub, stop), 1);
assert.equal(kaiynlyVergeWeight(stub, end), 1);
assert.equal(kaiynlyVergeWeight(stub, end + 0.01), 0);
for (const road of ground.roads) {
  if (road === stub) continue;
  for (const zone of road.zones) {
    assert.equal(kaiynlyVergeWeight(road, (zone.from + Math.min(zone.to, road.length)) / 2), 0, road.id);
  }
}

// Wheel tracks and outer gravel, sampled on the pre-batch-35 road.
for (const [s, expected] of [
  [start + 18, [6.411944, 6.421659, 6.403896, 6.353537]],
  [stop, [3.493432, 3.528220, 3.529768, 3.496347]],
  [stop + 55, [3.763127, 3.780532, 3.771306, 3.731586]],
  [end - 10, [5.187182, 5.186893, 5.157119, 5.089237]],
]) {
  for (const [i, lat] of [-2.35, -0.72, 0.72, 2.35].entries()) {
    close(height(s, lat), expected[i], 0.00001, `unchanged gravel at s=${s}, lat=${lat}`);
  }
}
for (const [s, y] of [[start - 0.5, 6.65901363], [start, 6.57429124], [start + 0.5, 6.56374751],
  [stop, 3.56116229], [end, 5.40706126]]) {
  close(height(s, 0), y, 0.000001, `unchanged centreline at s=${s}`);
}
for (const [road, s, surface, y, yOff] of [
  [main, marks.town + 442, 'asphalt', -7.49819418, -7.81250703],
  [main, marks.bridge, 'wood', -1.63799927, -4.65843243],
  [main, marks.mud + 100, 'mud', 0.43566171, 0.71606068],
  [stub, branch.bor + 35, 'gravel', -6.49400986, -6.60611220],
  [ground.homeRoad, ground.homeMarks.village + 22, 'dirt', 9.15424198, 9.18951821],
]) {
  const q = query(road, s, 0.72);
  assert.equal(q.surface, surface);
  close(q.height, y, 0.000001, `unchanged ${road.id} wheel line`);
  close(ground.terrainAt(...point(road, s, q.half + 4)), yOff, 0.000001, `unchanged ${road.id} terrain`);
}

const lanes = query(stub, stop, 0.72);
assert.equal(lanes.surface, 'gravel');
assert.equal(lanes.half, half);
assert.equal(lanes.onRoad, true);
assert.deepEqual([lanes.mu, lanes.crr, lanes.rough], [SURF.gravel.mu, SURF.gravel.crr, SURF.gravel.rough]);

for (let s = start + 0.5; s <= end; s += 0.37) {
  for (let lat = -half; lat <= half; lat += 0.125) {
    const q = query(stub, s, lat);
    if (q.onRoad) assert(terrain(s, lat) < q.height + 0.005, `the bed clears the gravel at ${s}, ${lat}`);
  }
}
for (const side of [-1, 1]) {
  const edge = height(stop, side * half);
  const drop = edge - terrain(stop, side * (half + 2.6));
  assert(drop > 0.05 && drop < 0.20, `2.6 m off the edge at the stop: ${drop}`);
  for (let s = branch.kaiStart; s <= end; s += 2.7) {
    const at = (d) => side * (half + d);
    close(height(s, at(-0.02)), height(s, at(0.02)), 0.012, `flush gravel edge at ${s}, ${side}`);
    for (let d = 0.25; d <= 12; d += 0.25) {
      const y = height(s, at(d)), mesh = terrain(s, at(d));
      assert(mesh <= y + 0.004, `substrate stays below the shoulder at ${s}, ${side * d}`);
      close(y, height(s, at(d - 0.25)), 0.065, `gentle camber at ${s}, ${side * d}`);
      if (d >= 2.0) close(y, mesh, 0.004, `shared terrain and wheel height at ${s}, ${side * d}`);
      if (d >= 6) close(y, ground.base(...point(stub, s, at(d))), 0.04, `returns to natural slope at ${s}, ${side * d}`);
    }
  }
}
assert(Math.abs(height(stop - 14, -(half + 3.8)) - height(stop - 14, half + 3.8)) > 0.2,
  'the stopping area follows the different slopes on either side');

const step = ground.step, divisions = RURAL_TRACK_TERRAIN_DIVISIONS;
for (const key of ground.ruralTrackTerrainCells.keys()) {
  const x = ground.minX + (key % ground.nx) * step;
  const z = ground.minZ + Math.floor(key / ground.nx) * step;
  const hit = ground.nearestRoad(x + step / 2, z + step / 2, 35, stub);
  if (!hit || hit.s < start) continue;
  for (let i = 0; i <= divisions; i++) {
    const offset = i * step / divisions;
    for (const edge of [0, step]) {
      close(ground.terrainAt(x + edge - 0.005, z + offset), ground.terrainAt(x + edge + 0.005, z + offset),
        0.008, 'fine terrain joins its neighbour along X');
      close(ground.terrainAt(x + offset, z + edge - 0.005), ground.terrainAt(x + offset, z + edge + 0.005),
        0.008, 'fine terrain joins its neighbour along Z');
    }
  }
}

for (let lat = -12; lat <= 12; lat += 0.25) {
  for (let s = end - 6; s < end + 8; s += 0.25) {
    close(height(s, lat), height(s + 0.25, lat), 0.068, `smooth end at ${s}, ${lat}`);
  }
  if (Math.abs(lat) <= half) continue; // On-road relief at the surface boundary is captured above.
  for (let s = start - 0.02; s < branch.kaiStart; s += 0.25) {
    close(height(s, lat), height(s + 0.25, lat), 0.085, `smooth entrance at ${s}, ${lat}`);
  }
}

// World places the shelter, Farida and the yard fences by terrainAt.
const shelter = stop - 14, shelterLat = half + 3.8;
const shelterDoor = terrain(shelter, shelterLat);
close(shelterDoor, height(shelter, half), 0.12, 'shallow approach to the shelter');
close(terrain(stop, half + 2.3), height(stop, half + 2.3), 0.004, 'Farida stands at wheel height');
for (const [s, lat, w, d] of [[shelter, shelterLat, 2.1, 0.95], [stop + 4, half + 22, 5, 6]]) {
  const { tx, tz, rx, rz } = stub.frame(s);
  const [x, z] = point(stub, s, lat);
  for (const dx of [-w, w]) for (const dz of [-d, d]) {
    const foot = [x + tx * dx + rx * dz, z + tz * dx + rz * dz];
    const y = ground.terrainAt(...foot);
    close(y, ground.height(...foot), 0.004, 'placement and wheel height agree at footprint corners');
    close(y, terrain(s, lat), s === shelter ? 0.09 : 0.27, 'continuous foundation at footprint corners');
  }
}

console.log('PASS: Kainly gravel keeps the baseline wheel heights, lane width, grip and resistance.');
console.log('PASS: both verges meet natural ground within 6–12 m and carry the stop and yard approaches.');
