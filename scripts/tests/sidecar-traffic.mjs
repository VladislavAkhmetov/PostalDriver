import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const noop = () => {};
const gradient = () => ({ addColorStop: noop });
const canvas = new Proxy({ createLinearGradient: gradient, createRadialGradient: gradient, measureText: () => ({ width: 10 }) }, {
  get: (ctx, key) => ctx[key] ?? noop,
});
globalThis.document = { createElement: () => ({ getContext: () => canvas }) };
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1024, height: 1024 });
globalThis.ProgressEvent = class {
  constructor(type, init) { Object.assign(this, init, { type }); }
};
const fetchNative = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  return url.protocol === 'file:' ? new Response(await readFile(url)) : fetchNative(input, init);
};

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { Texture } from 'three';
      export { Ground } from './src/world/Ground';
      export { Traffic } from './src/world/Traffic';
      export { setVehicleLamps } from './src/world/Vehicles';`,
    resolveDir: root,
  },
  bundle: true, write: false, platform: 'node', format: 'esm', loader: { '.obj': 'text' },
  define: { 'import.meta.env.BASE_URL': JSON.stringify(new URL('../../public/', import.meta.url).href) },
  plugins: [{ name: 'local-asset-urls', setup(plugin) {
    plugin.onResolve({ filter: /\?url$/ }, args => ({ namespace: 'asset', path: resolve(args.resolveDir, args.path.slice(0, -4)) }));
    plugin.onLoad({ filter: /.*/, namespace: 'asset' }, args => ({ contents: `export default ${JSON.stringify(pathToFileURL(args.path).href)}` }));
  } }],
});
const { Texture, Ground, Traffic, setVehicleLamps } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);

const ground = new Ground();
const dynamic = [];
const rail = { blocked: false, sCross: ground.railLine.s };
const traffic = new Traffic(ground, rail, dynamic, new Texture());
const home = ground.marks.home;
const approach = ground.homeRoad.frame(60);
const [asphalt, dirt] = traffic.paths;
const live = () => traffic.cars.filter(c => c.live);
const sidecar = () => live().find(c => c.model.kind === 'sidecar');
const dt = 1 / 20;
let t = 0;
const roadUpdate = (s, dir, speed, road = asphalt, lat = traffic.laneAt(road, s, dir)) => {
  const f = road.frame(s, {});
  return traffic.update(dt, t += dt, f.x - f.tz * lat, f.z + f.tx * lat, dir * f.tx * speed, dir * f.tz * speed, 0,
    Math.atan2(-dir * f.tx, -dir * f.tz));
};
const offRoad = seconds => traffic.update(seconds, t += seconds, approach.x, approach.z, 0, 0, 0);
const random = Math.random;
try {
  Math.random = () => 0;
  offRoad(dt);
  roadUpdate(home - 21, -1, 0);
  assert.equal(live().length, 0, 'Waiting on the highway does not trigger the first pass');
  roadUpdate(home - 21, -1, 9);
  const bike = sidecar();
  assert.ok(bike, 'Driving from the Urmanly junction toward Klyuchevsk starts the first pass');
  const { model, col } = bike;
  assert.equal(bike.path, asphalt);
  assert.equal(bike.dir, 1);
  assert.equal(bike.vmax, 16);
  assert.ok(Math.abs(bike.d - (home - 251)) < 3, 'The sidecar starts ahead at a distance');
  assert.ok(dynamic.includes(col) && col.box);
  assert.equal(col.mass, 420);
  assert.deepEqual([col.hw, col.hd, col.r], [model.width / 2, model.length / 2, Math.hypot(model.width / 2, model.length / 2)]);
  assert.ok(model.width > 1.5 && model.width < 2.2 && model.length > 2.2 && model.length < 2.8);
  const initialWheels = model.axles.map(axle => axle.pivot.rotation.x);
  assert.equal(initialWheels.length, 3);

  Math.random = random;
  await new Promise((ready, reject) => {
    const timer = setTimeout(() => {
      model.group.removeEventListener('childadded', onChild);
      reject(new Error('Traffic sidecar GLB did not load'));
    }, 5000);
    function onChild({ child }) {
      if (!child.getObjectByName('Rider')) return;
      clearTimeout(timer);
      model.group.removeEventListener('childadded', onChild);
      ready();
    }
    model.group.addEventListener('childadded', onChild);
  });
  Math.random = () => 0;
  assert.deepEqual(model.axles.map(axle => axle.pivot.rotation.x), initialWheels, 'Asset loading preserves rolling phase');

  let closest = Infinity;
  let passBy = false;
  for (let i = 1; i <= 240; i++) {
    const s = home - 21 - 9 * dt * i;
    const sound = roadUpdate(s, -1, 9);
    closest = Math.min(closest, Math.abs(s - bike.d));
    if (sound.gain > 0.35 && sound.heavy === 0.15 && sound.pitch > 0) passBy = true;
  }
  assert.ok(closest < 2 && passBy, 'The vehicles pass and the sidecar uses the light engine mix');
  assert.ok(bike.v > 15, 'Oncoming van in its own lane does not stop the sidecar');
  const frame = asphalt.frame(bike.d, {});
  const bikeLat = (bike.z - frame.z) * frame.tx - (bike.x - frame.x) * frame.tz;
  assert.ok(Math.abs(bikeLat - traffic.laneAt(asphalt, bike.d, bike.dir)) < 1e-6, 'Right-hand lane');
  model.axles.forEach((axle, i) => assert.ok(axle.pivot.rotation.x > initialWheels[i]));
  assert.equal(col.rot, model.group.rotation.y);
  assert.deepEqual([col.x, col.z], [model.group.position.x, model.group.position.z]);

  setVehicleLamps(1);
  roadUpdate(bike.d - 20, 1, 16);
  assert.equal(model.tail.emissiveIntensity, 0.9, 'Standard night-time tail lamp');
  const obstacle = bike.d + 30;
  for (let i = 0; i < 200; i++) roadUpdate(obstacle, 1, 0);
  assert.ok(bike.v < 0.1 && obstacle - bike.d > col.hd + 2.25, 'Brakes to a standstill in front of a van in the same lane');
  assert.equal(model.tail.emissiveIntensity, 2.5);
  rail.blocked = true;
  for (let i = 0; i < 480; i++) roadUpdate(home - 21, -1, 0);
  const crossingGap = rail.sCross - bike.d;
  assert.ok(bike.v < 0.1 && crossingGap > 9 && crossingGap < 16,
    `Stops behind the closed crossing (speed ${bike.v.toFixed(2)} m/s, gap ${crossingGap.toFixed(2)} m)`);
  rail.blocked = false;
  col.hit(1, 0, col.mass, 2);
  assert.equal(bike.sh.vx, 1, 'Collision displacement uses the same mass as the impulse solver');

  offRoad(20);
  assert.ok(!bike.live && !model.group.visible && col.x === 1e9, 'Despawns into the usual pool');
  roadUpdate(home - 21, -1, 9);
  assert.equal(sidecar(), undefined, 'Entering the introduction stretch again uses the ordinary random mix');
  assert.equal(live()[0].col, col);
  assert.equal(col.mass, 1300, 'Reused collider does not carry over the sidecar mass');

  offRoad(20);
  Math.random = () => 0.999;
  roadUpdate(home - 21, -1, 9);
  assert.equal(sidecar().model, model, 'Ordinary asphalt spawn reuses the pooled sidecar');
  assert.equal(col.mass, 420);
  assert.equal(bike.sh.vx, 0, 'Reused traffic slot clears collision state');

  offRoad(20);
  traffic.closedAt = ground.marks.junction + 1000;
  roadUpdate(550, 1, 3, dirt);
  assert.equal(live().length, 0, 'Closed dirt track rejects the spawn');
  traffic.closedAt = null;
  offRoad(56);
  roadUpdate(550, 1, 3, dirt);
  assert.equal(sidecar().model, model, 'Ordinary dirt-road spawn also uses the pool');
  assert.ok(bike.v > 0 && bike.v <= 8, 'Dirt-road speed limit');
} finally {
  Math.random = random;
}
console.log('Sidecar traffic passed: first encounter, lane, braking, lamps, sound, collision, and pooling on asphalt and dirt.');
