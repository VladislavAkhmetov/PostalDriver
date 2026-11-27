import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const hook = /shapeSosnovkaBends\(this\.main, this\.marks\);/;
async function makeGround(shaped) {
  const { outputFiles: [bundle] } = await build({
    stdin: { contents: `export { Ground, newGround } from './src/world/Ground';`, resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: shaped ? [] : [{
      name: 'compare-before-and-after-bends',
      setup(builder) {
        builder.onLoad({ filter: /[/\\]src[/\\]world[/\\]Ground\.ts$/ }, async ({ path }) => {
          const contents = await readFile(path, 'utf8');
          assert(hook.test(contents), 'find the main road shaping hook');
          return { contents: contents.replace(hook, ''), loader: 'ts' };
        });
      },
    }],
  });
  const { Ground, newGround } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
  return { ground: new Ground(), newGround };
}

const { ground: original } = await makeGround(false);
const { ground, newGround } = await makeGround(true);
const { main, marks: m } = ground;
const windows = [
  [m.junction + 76, m.junction + 136],
  [m.junction + 283, m.junction + 328],
  [m.sosEnd + 417, m.sosEnd + 459],
];
const frameXZ = ({ x, z, tx, tz }) => [x, z, tx, tz];
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const headingChange = (a, b) => Math.atan2(a.tx * b.tz - a.tz * b.tx, a.tx * b.tx + a.tz * b.tz);
const inside = (s, [from, to]) => s > from && s < to;
assert(windows.every(([from, to]) => from > 0 && to < main.length && from < to));
assert.deepEqual(m, original.marks);
assert.deepEqual([main.length, main.spacing, main.zones], [original.main.length, original.main.spacing, original.main.zones]);

const anchors = [
  0, main.length, ...Object.values(m), ...ground.detours.filter(({ road }) => ground.sideRoads.includes(road)).map(({ at }) => at),
  ...ground.pois.map(({ mainS }) => mainS), ...ground.pois.map(({ mainS }) => mainS - 14),
  m.junction + 60, m.junction + 70, m.junction + 140, // Signs and hitchhiker.
  m.junction + 260, m.junction + 330, m.junction + 420, m.junction + 520, m.junction + 560, // Stop, frontage, pursuit hollow.
  m.sosEnd + 70, m.sosEnd + 90, m.sosEnd + 120, m.sosEnd + 180, // Hitchhiker, scripted encounter, lane, stop.
  m.forest + 280, m.forest + 380, m.mud - 290, m.sawmill - 14, // Timber, cow, forestry and sawmill.
];
for (const s of [...anchors, ...windows.flat()]) {
  assert(!windows.some((window) => inside(s, window)), `bend at protected station ${s}`);
  assert.deepEqual(frameXZ(main.frame(s)), frameXZ(original.main.frame(s)), `anchor frame at ${s}`);
}
for (const road of ground.roads.filter((road) => road !== main)) {
  const before = original.roads.find(({ id }) => id === road.id);
  assert.deepEqual(road.samples.map(frameXZ), before.samples.map(frameXZ), `changed branch ${road.id}`);
}

const metrics = windows.map(() => ({ min: 0, max: 0, curvature: 0, curvatureStep: 0 }));
for (const p of main.samples) {
  const old = original.main.samples[p.i];
  assert.equal(p.s, old.s);
  const bend = windows.findIndex((window) => inside(p.s, window));
  if (bend === -1) {
    assert.deepEqual(frameXZ(p), frameXZ(old), `frame outside bend at ${p.s}`);
    continue;
  }
  const next = main.samples[p.i + 1], prev = main.samples[p.i - 1];
  const curvature = headingChange(p, next) / distance(p, next);
  const previousCurvature = headingChange(prev, p) / distance(prev, p);
  const lateral = (p.z - old.z) * old.tx - (p.x - old.x) * old.tz;
  assert(Math.abs(distance(p, old) - Math.abs(lateral)) < 1e-10, 'offset stays normal to the original centreline');
  const metric = metrics[bend];
  metric.min = Math.min(metric.min, lateral);
  metric.max = Math.max(metric.max, lateral);
  metric.curvature = Math.max(metric.curvature, Math.abs(curvature));
  metric.curvatureStep = Math.max(metric.curvatureStep, Math.abs(curvature - previousCurvature));

  const s = p.s + 0.4 * main.spacing;
  const f = main.frame(s);
  const dirt = ground.query(f.x, f.z, newGround());
  assert(dirt.road === main && dirt.onRoad && dirt.surface === 'dirt' && Math.abs(dirt.s - s) < 0.3,
    `the wheel query follows the moved lane at ${s}`);
}

assert(metrics[0].max >= 6 && metrics[0].min > -1e-10, 'entrance sweeps one way');
assert(metrics[1].max > 0.8 && metrics[1].min < -0.8, 'linked bend sweeps both ways');
assert(metrics[2].min < -1.8 && metrics[2].max < 1e-10, 'the far bend sweeps the opposite way');
for (const [i, { min, max, curvature, curvatureStep }] of metrics.entries()) {
  assert(Math.max(-min, max) <= 9, 'offset is under 9 m');
  // Vehicle.ts uses a 2.3 m wheelbase and a speed-limited maximum front-wheel angle.
  const speed = 25 / 3.6;
  const steer = Math.atan(2.3 * curvature) / (0.52 - (0.52 - 0.14) * speed / 24);
  assert(curvature * speed ** 2 < 2.3 && steer < 0.28, `cruise at 25 km/h: k=${curvature}, steer=${steer}`);
  assert(curvatureStep < 0.018, `bend ${i + 1}, no rapid curvature changes between rows: ${JSON.stringify(metrics[i])}`);
}

console.log('PASS: three smooth, confined bends with intact anchors, matching wheel queries and easy steering at 25 km/h.');
