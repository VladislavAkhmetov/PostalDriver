import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Fence frontage along the village streets: curve pieces, gate joints, plot seams, herd slots.
const result = await build({
  stdin: {
    contents: `export {World, ColliderIndex} from './src/world/World';
      export {Ground} from './src/world/Ground';
      export {Bucket} from './src/core/geom';
      export {mulberry32} from './src/core/math';
      export {FOLK_SCHEMES} from './src/core/textures';`,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  plugins: [{ name: 'assets', setup(b) {
    b.onResolve({ filter: /\?(url|raw)$/ }, a => ({ path: path.resolve(a.resolveDir, a.path), namespace: 'asset' }));
    b.onLoad({ filter: /.*/, namespace: 'asset' }, a => {
      const [file, type] = a.path.split('?');
      return { contents: 'export default ' + JSON.stringify(type === 'raw' ? fs.readFileSync(file, 'utf8') : file) };
    });
  } }],
});
const noop = () => {};
globalThis.document = { createElement: () => {
  const canvas = { width: 16, height: 16 };
  const data = (width, height) => ({ data: new Uint8ClampedArray((width || canvas.width) * (height || canvas.height) * 4), width, height });
  const context = new Proxy({
    canvas, measureText: () => ({ width: 20 }), createImageData: data,
    getImageData: (_x, _y, width, height) => data(width, height),
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
  }, { get: (o, k) => o[k] ?? noop });
  canvas.getContext = () => context;
  return canvas;
}};
globalThis.self = globalThis;
const { World, ColliderIndex, Ground, Bucket, mulberry32, FOLK_SCHEMES } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));

const ground = new Ground();
const folk = FOLK_SCHEMES.map(sc => ({ gate: 'flat', win: 'flat', winLit: 'flat', gable: 'flat', base: sc.base, trim: sc.trim }));

function world() {
  const colliders = new ColliderIndex();
  const recorded = [];
  const add = colliders.add.bind(colliders);
  colliders.add = (c) => { recorded.push(c); return add(c); };
  const w = Object.assign(Object.create(World.prototype), {
    ground, colliders, folk, recorded,
    group: { add() {} }, people: [], townSeats: [], exclusions: [], benches: [], sellers: 0, sosGates: [], villageHomes: [],
    mats: {}, signCount: 0, trees: new Map(), saleSign: null,
  });
  w.spawnAnimal = () => ({});
  w.parkedMansionSuv = () => ({ x: 1e6, z: 1e6, r: 1, hw: 1, hd: 2, rot: 0, box: true });
  return w;
}

function boxDist(x, z, c) {
  const dx = x - c.x, dz = z - c.z;
  const cos = Math.cos(c.rot), sin = Math.sin(c.rot);
  const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
  return Math.hypot(Math.max(0, Math.abs(lx) - c.hw), Math.max(0, Math.abs(lz) - c.hd));
}

function covered(list, x, z) {
  return list.some(c => c.box && c.hd <= 0.45 && c.hw >= 0.15 && boxDist(x, z, c) < 0.2);
}

/** Uncovered stretches of the street fence, measured along the road between the first and last rail. */
function gaps(list, road, from, to, inset) {
  const step = 0.25;
  const samples = [];
  for (let s = from; s <= to; s += step) {
    const lat = Math.sign(inset) * (road.zoneAt(s).width / 2 + Math.abs(inset));
    const f = road.frame(s);
    const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
    samples.push({ s, hit: covered(list, x, z) });
  }
  const i0 = samples.findIndex(p => p.hit);
  let i1 = samples.length - 1;
  while (i1 > i0 && !samples[i1].hit) i1--;
  const found = [];
  if (i0 < 0) return found;
  let open = null;
  for (let i = i0; i <= i1; i++) {
    if (!samples[i].hit) open ??= samples[i - 1].s;
    else if (open !== null) { found.push({ s: open, len: samples[i].s - open }); open = null; }
  }
  return found;
}

function assertFrontage(label, list, road, from, to, allow) {
  const bad = [];
  for (const side of [-1, 1]) {
    for (const hole of gaps(list, road, from, to, side * 6.6)) {
      const kind = hole.len <= 0.55 ? 'join' : hole.len >= 11 ? 'lot' : allow(hole);
      if (kind === 'bad' || kind === undefined) bad.push(`side ${side} s ${hole.s.toFixed(0)} len ${hole.len.toFixed(2)}`);
    }
  }
  assert.equal(bad.length, 0, `${label} open fence: ${bad.slice(0, 8).join('; ')}`);
}

function assertPiecesFollow(list, where) {
  let checked = 0;
  for (const c of list) {
    if (!c.box || c.hd > 0.45 || c.hw < 0.8) continue;
    const hit = ground.nearestRoad(c.x, c.z, 18);
    if (!hit || !where(hit.sample.road, hit.s)) continue;
    const ax = Math.cos(c.rot), az = -Math.sin(c.rot);
    const f = hit.sample.road.frame(hit.s);
    if (Math.abs(ax * f.tx + az * f.tz) < 0.92) continue;
    for (const sign of [-1, 1]) {
      const x = c.x + ax * c.hw * sign, z = c.z + az * c.hw * sign;
      const end = ground.nearestRoad(x, z, 18);
      assert(end && Math.abs(end.lat - hit.lat) < 0.4, `${hit.sample.road.id} fence leaves the frontage by ${end ? Math.abs(end.lat - hit.lat).toFixed(2) : 'off'} m`);
    }
    checked++;
  }
  assert(checked > 20, 'street fence pieces were not recorded');
}

const m = ground.marks;
const mainVillages = [
  [m.sosStart, m.sosEnd, m.sosStop, [-1, 1]],
  [m.zarStart, m.zarEnd, m.zarStop, [-1, 1]],
  [m.town + 28, m.town + 300, null, [-1, 1]],
  [m.junction - 300, m.junction - 95, null, [-1]],
  [m.junction + 330, m.junction + 420, null, [1]],
  [m.bridge + 205, m.bridge + 330, null, [1]],
];
const built = world();
const bucket = new Bucket(32);
const r = mulberry32(3301300635);
for (const [from, to, stop, sides] of mainVillages) built.buildVillage(bucket, r, from, to, stop, sides);
// On Sosnovka's right, the entire garden between two houses used to lack a fence.
for (const [along, fenced] of [[40, true], [48.5, false], [56, true]]) {
  const frame = ground.main.frame(m.sosStart + along);
  const lat = ground.main.zoneAt(m.sosStart + along).width / 2 + 6.6;
  assert.equal(covered(built.recorded, frame.x + lat * frame.rx, frame.z + lat * frame.rz), fenced);
}
assert(built.sosGates.length >= 4, 'Sosnovka herd gates missing');
for (const gate of built.sosGates) {
  assert(!covered(built.recorded, gate.x, gate.z), 'herd slot is fenced shut');
  const s = ground.main.nearestS(gate.x, gate.z);
  const f = ground.main.frame(s);
  const lat = (gate.x - f.x) * f.rx + (gate.z - f.z) * f.rz;
  for (const ds of [-2.4, 2.4]) {
    const g = ground.main.frame(s + ds);
    assert(covered(built.recorded, g.x + g.rx * lat, g.z + g.rz * lat), 'herd slot opened into the neighbouring fence');
  }
}
// A 1.6 m garden wicket and a 3.2 m stock passage have distinct widths.
const gardenWicket = hole => hole.len >= 0.75 && hole.len <= 1.75;
const entry = hole => gardenWicket(hole) || (hole.len >= 2.25 && hole.len <= 3.5) ? 'entry' : 'bad';
for (const [from, to] of mainVillages) assertFrontage('main', built.recorded, ground.main, from, to, entry);
assertPiecesFollow(built.recorded, (road, s) => road === ground.main && mainVillages.some(([a, b]) => s >= a - 5 && s <= b + 5));

const kainly = world();
kainly.buildVillage(bucket, mulberry32(11), ground.branch.kaiStart, ground.branch.end - 15, ground.branch.kaiStop, [-1, 1], ground.stub, true);
assertFrontage('kainly', kainly.recorded, ground.stub, ground.branch.kaiStart, ground.branch.end - 15, hole => gardenWicket(hole) ? 'wicket' : 'bad');
assertPiecesFollow(kainly.recorded, road => road === ground.stub);

const home = world();
const cols = [];
home.buildUrmanly(bucket, mulberry32(1), cols);
for (const c of cols) home.colliders.add(c);
assert.deepEqual(home.villageHomes.map(h => h.id).sort(), ['alia', 'mityai', 'rafail', 'rinat']);
const v = ground.homeMarks.village, road = ground.homeRoad;
const homeAllow = hole => (hole.len >= 4.0 && hole.len <= 5.6) ? 'gate' : 'bad';
const homeBad = [];
for (const side of [-1, 1]) {
  for (const hole of gaps(home.recorded, road, v + 6, road.length - 36, side * 4.6)) {
    const kind = hole.len <= 0.55 ? 'join' : hole.len >= 11 ? 'lot' : homeAllow(hole);
    if (kind === 'bad') homeBad.push(`side ${side} s ${hole.s.toFixed(0)} len ${hole.len.toFixed(2)}`);
  }
}
assert.equal(homeBad.length, 0, `urmanly open fence: ${homeBad.slice(0, 8).join('; ')}`);
assertPiecesFollow(home.recorded, r0 => r0 === road);

console.log(`PASS: village fence frontage, ${built.sosGates.length} Sosnovka herd slots, Urmanly yards ${home.villageHomes.map(h => h.id).join(',')}.`);
