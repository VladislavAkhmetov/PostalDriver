import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Box3, Color, DoubleSide, MeshBasicMaterial, Raycaster, Vector3 } from 'three';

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
const cafeVillage = [m.junction - 300, m.junction - 95, null, [-1]];
const mainVillages = [
  [m.sosStart, m.sosEnd, m.sosStop, [-1, 1]],
  [m.zarStart, m.zarEnd, m.zarStop, [-1, 1]],
  [m.town + 28, m.town + 300, null, [-1, 1]],
  cafeVillage,
  [m.junction + 330, m.junction + 420, null, [1]],
  [m.bridge + 205, m.bridge + 330, null, [1]],
];
const built = world();
const bucket = new Bucket(32);
const r = mulberry32(3301300635);
const cafeParts = [];
const addPart = bucket.add.bind(bucket);
let cafeHouses, cafeColliders, cafeBenches;
for (const village of mainVillages) {
  const [from, to, stop, sides] = village;
  if (village !== cafeVillage) {
    built.buildVillage(bucket, r, from, to, stop, sides);
    continue;
  }
  bucket.add = (key, geometry, matrix, tint) => {
    if (matrix && ['boards', 'picket', 'flat'].includes(key)) cafeParts.push({ key, geometry, matrix, tint });
    addPart(key, geometry, matrix, tint);
  };
  const [houses, colliders, benches] = [built.exclusions.length, built.recorded.length, built.benches.length];
  built.buildVillage(bucket, r, from, to, stop, sides, ground.main, 'cafe');
  cafeHouses = built.exclusions.slice(houses);
  cafeColliders = built.recorded.slice(colliders);
  cafeBenches = built.benches.slice(benches);
  bucket.add = addPart;
}
assert.equal(r(), 0.32596597890369594, 'main village generation changed the downstream RNG');
assert.deepEqual(cafeHouses.map(p => (ground.nearestRoad(p.x, p.z, 35).s - m.junction).toFixed(3)),
  ['-276.519', '-252.951', '-229.792', '-205.747', '-179.166', '-150.078', '-123.126', '-98.853'], 'cafe houses moved');
assert(gaps(cafeColliders, ground.main, cafeVillage[0], cafeVillage[1], -6.6).every(hole => hole.len <= 0.55),
  'unplanned gap in the cafe frontage');

const entrances = cafeColliders.filter(c => c.box && c.hw > 2.25 && c.hw < 2.65 && c.hd <= 0.25);
assert.equal(entrances.length, 8, 'every cafe yard needs a gate and wicket');
ground.urmanlyStreet.bake();
let boardEntrances = 0;
let checkedLeaves = 0;
const epsilon = 1e-5;
const near = (a, b) => Math.abs(a - b) < epsilon;
const overlap = (a, b, axis) => Math.min(a.max[axis], b.max[axis]) - Math.max(a.min[axis], b.min[axis]);
for (const [i, gate] of entrances.entries()) {
  const station = ground.main.nearestS(gate.x, gate.z);
  const house = cafeHouses[i];
  assert(Math.abs(station - ground.main.nearestS(house.x, house.z)) < 8, 'gate belongs to the wrong plot');
  const cos = Math.cos(gate.rot), sin = Math.sin(gate.rot);
  const local = (x, z) => [(x - gate.x) * cos - (z - gate.z) * sin, (x - gate.x) * sin + (z - gate.z) * cos];
  const parts = cafeParts.map(part => {
    const e = part.matrix.elements;
    const [x, z] = local(e[12], e[14]);
    return { ...part, x, z, shape: part.geometry.parameters ?? {} };
  }).filter(p => Math.abs(p.x) <= gate.hw + 0.03 && Math.abs(p.z) < 0.35);
  const posts = parts.filter(p => p.shape.width === 0.20 && p.shape.depth === 0.20).sort((a, b) => a.x - b.x);
  assert.equal(posts.length, 3, 'entrance needs two end posts and a wicket post');
  const [firstPost, divider, lastPost] = posts;
  const solid = firstPost.shape.height > 2;
  boardEntrances += Number(solid);
  const height = solid ? 1.75 : 1.30, front = solid ? 0.04 : 0.03, back = solid ? -0.04 : 0;
  const fenceKey = solid ? 'boards' : 'picket';
  const foot = 0.04;
  const postY = p => p.matrix.elements[13] - (p.shape.height - 0.24) / 2;
  const grade = (postY(lastPost) - postY(firstPost)) / (lastPost.x - firstPost.x);
  const base = postY(firstPost) - grade * firstPost.x;
  for (const part of parts) {
    const position = part.geometry.attributes.position;
    part.vertices = Array.from({ length: position.count }, (_, n) => {
      const v = new Vector3().fromBufferAttribute(position, n).applyMatrix4(part.matrix);
      const [x, z] = local(v.x, v.z);
      return v.set(x, v.y - base - grade * x, z);
    });
    part.bounds = new Box3().setFromPoints(part.vertices);
  }

  const seam = (firstPost.x + divider.x) / 2;
  const leaves = [
    [firstPost.x + 0.11, seam - 0.034, firstPost],
    [seam + 0.034, divider.x - 0.11, divider],
    [divider.x + 0.11, lastPost.x - 0.11, lastPost],
  ];
  const braceTints = [];
  for (const [j, [lo, hi, post]] of leaves.entries()) {
    const label = `entrance ${i + 1}, leaf ${j + 1}`;
    const x = (lo + hi) / 2;
    const worldX = gate.x + cos * x, worldZ = gate.z - sin * x;
    const road = ground.main.frame(ground.main.nearestS(worldX, worldZ));
    const [roadX, roadZ] = [road.x - worldX, road.z - worldZ];
    assert(roadX * sin + roadZ * cos > 0.95 * Math.hypot(roadX, roadZ), `${label}: +Z must face the road`);

    const leafParts = parts.filter(p => p.x > lo + epsilon && p.x < hi - epsilon);
    assert(!leafParts.some(p => p.key === 'picket'), `${label}: fence texture adds painted rails to the gate`);
    const boards = leafParts.filter(p => solid ? p.key === 'boards' : p.geometry.type === 'ExtrudeGeometry')
      .sort((a, b) => a.x - b.x);
    assert(solid ? boards.length === 1 : boards.length > 1, `${label}: missing vertical boards`);
    assert(near(boards[0].bounds.min.x, lo) && near(boards.at(-1).bounds.max.x, hi), `${label}: shifted edges or seam`);
    for (const [k, { bounds }] of boards.entries()) {
      assert(near(bounds.min.z, back) && near(bounds.max.z, front), `${label}: wrong board thickness`);
      assert(near(bounds.min.y, foot) && near(bounds.max.y, foot + height), `${label}: wrong height`);
      if (k) assert(near(bounds.min.x - boards[k - 1].bounds.max.x, 0.07), `${label}: uneven picket gap`);
    }

    const frame = leafParts.filter(p => p.key === 'flat' && p.geometry.type === 'BoxGeometry' && p.shape.width !== 0.11);
    const stiles = frame.filter(p => p.shape.width === 0.105).sort((a, b) => a.x - b.x);
    const rails = frame.filter(p => p.shape.height === 0.11).sort((a, b) => a.bounds.min.y - b.bounds.min.y);
    assert.equal(frame.length, 5, `${label}: unexpected or missing frame parts`);
    assert.equal(stiles.length, 2, `${label}: missing stiles`);
    assert.equal(rails.length, 2, `${label}: missing rails`);
    const brace = frame.find(p => !stiles.includes(p) && !rails.includes(p));
    const [left, right] = stiles.map(p => p.bounds);
    const [lower, upper] = rails.map(p => p.bounds);
    const diagonal = brace.bounds;
    for (const { bounds } of frame) assert(near(bounds.max.z, back), `${label}: frame must touch the boards from behind`);
    assert(near(left.min.x, lo) && near(right.max.x, hi), `${label}: stiles miss the edges`);
    for (const rail of [lower, upper]) {
      assert(boards.every(({ bounds }) => overlap(rail, bounds, 'x') > epsilon &&
        rail.min.y >= bounds.min.y && rail.max.y <= bounds.max.y - (solid ? 0 : height * 0.125)),
      `${label}: rail must support every board`);
      for (const stile of [left, right]) {
        assert(near(overlap(rail, stile, 'x'), 0) && overlap(rail, stile, 'z') > epsilon &&
          overlap(rail, stile, 'y') > epsilon && !near(rail.min.z, stile.min.z), `${label}: rail/stile joint`);
      }
    }
    assert(near(diagonal.min.y, lower.max.y) && near(diagonal.max.y, upper.min.y), `${label}: brace misses the rails`);
    const endX = (y, edge) => Math[edge](...brace.vertices.filter(v => near(v.y, y)).map(v => v.x));
    const leftHinge = post === firstPost;
    assert(near(endX(diagonal.min.y, leftHinge ? 'min' : 'max'), leftHinge ? left.max.x : right.min.x) &&
      near(endX(diagonal.max.y, leftHinge ? 'max' : 'min'), leftHinge ? right.min.x : left.max.x),
      `${label}: brace must rise from the lower hinge corner towards the latch`);
    for (const rail of [lower, upper]) {
      assert(overlap(rail, diagonal, 'z') > epsilon && !near(rail.min.z, diagonal.min.z), `${label}: brace/rail joint`);
      const hingeX = leftHinge ? lo : hi;
      const straps = parts.filter(p => p.shape.width === 0.28 && near(p.x, hingeX) && overlap(p.bounds, rail, 'y') > epsilon);
      assert.equal(straps.length, 1, `${label}: missing hinge strap`);
      const strap = straps[0].bounds;
      assert(strap.max.z <= back + epsilon && strap.min.z < rail.min.z &&
        [rail, post.bounds].every(b => ['x', 'y', 'z'].every(axis => overlap(strap, b, axis) > epsilon)),
        `${label}: hinge must link the rail and post from behind`);
    }
    braceTints.push(brace.tint.getHex());

    const plates = leafParts.filter(p => p.shape.width === 0.11);
    const handles = leafParts.filter(p => p.geometry.type === 'TorusGeometry');
    assert.equal(plates.length, 1, `${label}: missing mounting plate`);
    assert.equal(handles.length, 1, `${label}: missing roadside handle`);
    const plate = plates[0].bounds, handle = handles[0];
    assert(near(plate.min.z, front) && boards.some(({ bounds }) =>
      plate.min.x >= bounds.min.x - epsilon && plate.max.x <= bounds.max.x + epsilon &&
      plate.min.y > bounds.min.y && plate.max.y < bounds.max.y - (solid ? 0 : height * 0.125)),
      `${label}: mounting plate must sit on a board`);
    assert(near(plates[0].x, handle.x) && (leftHinge ? handle.x > x : handle.x < x) &&
      handle.bounds.min.z > front && handle.shape.arc === (j === 2 ? Math.PI : 2 * Math.PI) &&
      handle.vertices.some(v => plate.containsPoint(v)), `${label}: handle must meet the street-side plate by the latch`);
    checkedLeaves++;
  }
  assert.notEqual(braceTints[0], braceTints[1], 'double-gate braces must have distinct tones');

  const wicketX = (divider.x + lastPost.x) / 2;
  const wearAt = distance => {
    const x = gate.x + wicketX * cos + distance * sin, z = gate.z - wicketX * sin + distance * cos;
    const cell = ground.urmanlyStreet.cellAt(x, z);
    return cell ? ground.urmanlyStreet.sample(cell, x, z, { height: 0 }, ground.terrainAt(x, z)) : 0;
  };
  assert(wearAt(1.5) > 0.6, 'footpath misses the wicket');
  assert(wearAt(4.6) < 0.02 && wearAt(6.6) === 0, 'footpath must fade before the road shoulder');

  const otherColliders = cafeColliders.filter(c => c !== gate);
  for (const side of [-1, 1]) {
    const at = dx => [gate.x + cos * dx, gate.z - sin * dx];
    assert(posts.some(p => Math.abs(p.x - side * gate.hw) < 0.03), 'end post misses the fence line');
    const adjoiningFence = cafeParts.find(p => {
      if (p.key !== fenceKey) return false;
      const e = p.matrix.elements;
      const offset = -side * p.geometry.parameters?.width / 2;
      const [x, z] = local(e[12] + e[0] * offset, e[14] + e[2] * offset);
      return Math.abs(x - side * gate.hw) < 0.03 && Math.abs(z) < 0.03;
    });
    assert(adjoiningFence, 'fence must meet the post');
    const paint = new Color(adjoiningFence.tint);
    const tints = solid ? [paint.getHex()] : ['#e8e4d8', '#bdb7a8'].map(t => paint.clone().multiply(new Color(t)).getHex());
    const boards = parts.filter(p => solid ? p.key === 'boards' : p.geometry.type === 'ExtrudeGeometry');
    assert(boards.every(p => tints.includes(new Color(p.tint).getHex())), 'fence must match the gate tint');
    assert(!covered(otherColliders, ...at(side * (gate.hw - 0.35))), 'another fence crosses the entrance');
  }
  assert(cafeBenches.every(p => {
    const [x, z] = local(p.x, p.z);
    return z < 0 || z > 2 || Math.abs(x) > gate.hw + 0.9;
  }), 'bench blocks the approach to the entrance');
}
assert.equal(checkedLeaves, 24, 'check every gate leaf and wicket');
assert.equal(boardEntrances, 5, 'the frontage should keep five board and three picket yards');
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
kainly.buildVillage(bucket, mulberry32(11), ground.branch.kaiStart, ground.branch.end - 15, ground.branch.kaiStop, [-1, 1], ground.stub, 'folk');
assertFrontage('kainly', kainly.recorded, ground.stub, ground.branch.kaiStart, ground.branch.end - 15, hole => gardenWicket(hole) ? 'wicket' : 'bad');
assertPiecesFollow(kainly.recorded, road => road === ground.stub);
const kainly2 = world();
kainly2.buildVillage(bucket, mulberry32(11), ground.branch.kaiStart, ground.branch.end - 15, ground.branch.kaiStop, [-1, 1], ground.stub, 'folk');
if (kainly2.recorded.length !== kainly.recorded.length || kainly.recorded.some((c, i) => {
  const d = kainly2.recorded[i];
  return c.x !== d.x || c.z !== d.z || c.hw !== d.hw || c.hd !== d.hd || c.rot !== d.rot;
})) throw new Error('kainly layout is not deterministic');
const gateKinds = new Set(kainly.recorded.filter(c => c.box && Math.abs(c.hd - 0.2) < 1e-6).map(c =>
  Math.abs(c.hw - 2.55) < 0.005 ? 'folk' : Math.abs(c.hw - 2.42) < 0.005 ? 'metal' : c.hw >= 2.435 && c.hw <= 2.47 ? 'yard' : ''
).filter(Boolean));
if (gateKinds.size < 3) throw new Error(`expected all 3 kainly gate footprints, got ${[...gateKinds].join(',')}`);

const home = world();
const cols = [];
const homeBucket = new Bucket(32);
home.buildUrmanly(homeBucket, mulberry32(1), cols);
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

// Collider coverage alone cannot detect an opaque wooden screen above the milking stool.
const rinat = home.villageHomes.find(h => h.id === 'rinat');
const lat = rinat.side * (road.zoneAt(v + 20).width / 2 + 4.6);
const material = new MeshBasicMaterial({ side: DoubleSide });
const frontage = homeBucket.build({ boards: material, paintedBoards: material, flat: material, picket: material }).children;
const beam = new Raycaster();
function hitsFrontage(from, to) {
  beam.far = from.distanceTo(to);
  beam.set(from, to.clone().sub(from).normalize());
  return beam.intersectObjects(frontage, false).length;
}
for (const direction of [-1, 1]) {
  let blocked = 0, samples = 0;
  for (let i = 0; i <= 70; i++) {
    const ds = 3.25 + i * .039;
    const f = road.frame(rinat.s + direction * ds);
    const x = f.x + f.rx * lat, z = f.z + f.rz * lat, y = ground.terrainAt(x, z);
    const across = h => hitsFrontage(new Vector3(x - .33 * f.rx, y + h, z - .33 * f.rz),
      new Vector3(x + .33 * f.rx, y + h, z + .33 * f.rz));
    assert.equal(across(1.18), 0, `Rinat's street fence obscures the view at ${direction * ds} m`);
    if (across(.83)) blocked++;
    samples++;
  }
  assert(blocked / samples >= .50 && blocked / samples <= .85,
    `Expected substantial boards and open gaps at 83 cm on side ${direction}, saw ${blocked}/${samples} boards`);
}
const gate = home.placeOn(road, rinat.s, lat);
const gatePoint = (x, y, z) => new Vector3(gate.x + x * Math.cos(gate.rot) + z * Math.sin(gate.rot),
  gate.y + y, gate.z - x * Math.sin(gate.rot) + z * Math.cos(gate.rot));
assert.equal(hitsFrontage(gatePoint(-2.7, 1.18, -1.2), gatePoint(2.7, 1.18, -1.2)), 0, 'Rinat’s open gate leaves obscure the view');
assert([-.84, -.9, -.96, -1.02, -1.08, -1.14, -1.20].some(z =>
  hitsFrontage(gatePoint(-2.7, .83, z), gatePoint(2.7, .83, z)) >= 4), 'Both open gate leaves need full-height pickets');

console.log(`PASS: village fence frontage, ${checkedLeaves} leaves in ${entrances.length} cafe yard entrances, ${built.sosGates.length} Sosnovka herd slots, Urmanly yards ${home.villageHomes.map(h => h.id).join(',')}.`);
