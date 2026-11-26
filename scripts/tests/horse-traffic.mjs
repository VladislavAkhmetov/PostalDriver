import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Use the real ground, world, GLB parser and animation mixers without a browser or a server.
const ctx = new Proxy({}, { get: (_, key) => {
  if (String(key).includes('Gradient')) return () => ({ addColorStop() {} });
  if (key === 'getImageData' || key === 'createImageData') {
    return (x, y, w = x, h = y) => ({ data: new Uint8ClampedArray(w * h * 4) });
  }
  if (key === 'measureText') return () => ({ width: 100 });
  return () => {};
} });
globalThis.document = {
  createElement: () => ({ getContext: () => ctx }),
  createElementNS: () => ({
    addEventListener(event, listener) { if (event === 'load') this.load = listener; },
    removeEventListener() {},
    set src(url) { queueMicrotask(() => this.load?.()); },
  }),
};
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1024, height: 1024 });
globalThis.ProgressEvent = class {
  constructor(type, init) { Object.assign(this, init, { type }); }
};
const fetchNative = globalThis.fetch;
const requests = [];
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.startsWith('file:')) return fetchNative(input, init);
  if (url.includes('/public/horses/')) requests.push(url.split('/').at(-1));
  return new Response(await readFile(new URL(url)));
};

const { outputFiles } = await build({
  stdin: { contents: `
    export * as THREE from 'three';
    export { World } from './src/world/World';
    export { Ground } from './src/world/Ground';
    export { createTextures } from './src/core/textures';
    export { loadPeople } from './src/world/People';
    export { loadCars } from './src/world/Cars';
    export { loadUaz } from './src/world/Uaz';
    export { loadSoviet } from './src/world/Soviet';
    export { loadAnimals } from './src/world/Animals';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm', loader: { '.obj': 'text' },
  define: { 'import.meta.env.BASE_URL': JSON.stringify(pathToFileURL(resolve('public')).href + '/') },
  plugins: [{ name: 'local-models', setup(plugin) {
    plugin.onResolve({ filter: /\.(glb|fbx|png|jpg|webp)(\?url)?$/ }, args => ({
      namespace: 'asset', path: resolve(args.resolveDir, args.path.replace(/\?url$/, '')),
    }));
    plugin.onLoad({ filter: /.*/, namespace: 'asset' }, args => ({
      contents: `export default ${JSON.stringify(pathToFileURL(args.path).href)}`,
    }));
  } }],
});

try {
  const { THREE, World, Ground, createTextures, loadPeople, loadCars, loadUaz, loadSoviet, loadAnimals } =
    await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  await Promise.all([loadPeople(), loadCars(), loadUaz(), loadSoviet(), loadAnimals()]);
  const ground = new Ground();
  const world = new World(ground, createTextures());
  const traffic = world.horseTraffic;
  const [rider, cart] = traffic.group.children;
  assert.deepEqual([rider.name, cart.name], ['SosnovkaRider', 'ZarechyeCart']);
  assert.equal(traffic.group.parent, world.group);
  const remote = new THREE.Vector3(world.startPose.x, 0, world.startPose.z);
  const camera = new THREE.Vector3();
  const tick = (dt, eye, van = remote) => world.updateLife(dt, 0, van.x, van.z, 0, 0, 0, 0, eye);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function loadNear(root) {
    // A stationary cinematic camera can preload the rig even though the player's van is elsewhere.
    camera.copy(root.position).add(new THREE.Vector3(130, 0, 0));
    tick(0, camera);
    assert(!root.visible, 'No horse drawn at preload distance');
    for (let i = 0; i < 300 && !root.children.length; i++) await pause(10);
    assert.equal(root.children.length, 1, 'Real GLB parsed');
    camera.copy(root.position).add(new THREE.Vector3(6, 0, 0));
    tick(0, camera);
    assert(root.visible, 'Horse drawn near camera when the rig is ready');
  }
  tick(0, remote);
  assert.deepEqual(requests, [], 'No eager horse downloads near the start');
  await loadNear(rider);
  assert.deepEqual(requests, ['rider.glb'], 'Only the nearby village loads');
  const riderStart = rider.position.clone();
  const riderForward = new THREE.Vector3(0, 0, 1).applyQuaternion(rider.quaternion);
  for (let i = 0; i < 20; i++) tick(1 / 20, camera);
  assert(rider.position.clone().sub(riderStart).dot(riderForward) > 1.39, 'Rider walks forward in world metres');
  tick(0, remote);
  assert(!rider.visible);
  await loadNear(cart);
  assert.deepEqual(requests.sort(), ['cart.glb', 'driver.glb', 'rider.glb']);

  const seat = cart.getObjectByName('DriverSeat');
  const driver = seat.children.find(child => child.getObjectByName('DriverRig'));
  assert(driver, 'Seated driver is mounted to the cart seat');
  assert.equal(driver.position.length(), 0, 'Driver preserves the seat-relative exported transform');
  const rein = cart.getObjectByName('ReinL'), hand = driver.getObjectByName('HandL');
  const handWorld = hand.getWorldPosition(new THREE.Vector3());
  assert(rein.localToWorld(new THREE.Vector3().fromBufferAttribute(rein.geometry.attributes.position, 0)).distanceTo(handWorld) < 1e-5);
  const wheel = cart.getObjectByName('Wheel_FL');
  const wheelBefore = wheel.quaternion.clone();
  const cartBefore = cart.position.clone();
  const gaitBefore = traffic.horses[1].rig.mixer.time;
  tick(0, camera);
  assert(cartBefore.equals(cart.position));
  assert(wheelBefore.equals(wheel.quaternion), 'Zero dt freezes the pose and wheels');
  for (let i = 0; i < 4; i++) tick(1 / 20, camera);
  const travel = 1.25 / 5, wheelAngle = travel / wheel.userData.radius;
  assert(Math.abs(wheelBefore.angleTo(wheel.quaternion) - wheelAngle) < 0.01, 'Wheel rolls by distance / radius');
  const cartRig = traffic.horses[1].rig;
  const strideChange = THREE.MathUtils.euclideanModulo(cartRig.mixer.time - gaitBefore, 1.2);
  assert(Math.abs(strideChange - travel / 1.35) < 1e-8, 'Hoof cadence tracks travel');
  assert.equal(cartRig.mixer.time, cartRig.driverMixer.time, 'Seated pose shares gait phase');
  assert(Math.abs(wheel.getWorldPosition(new THREE.Vector3()).y - wheel.userData.radius -
    ground.height(wheel.getWorldPosition(new THREE.Vector3()).x, wheel.getWorldPosition(new THREE.Vector3()).z)) < 0.08,
  'Wheel rests on the real village road');

  const cartYaw = cart.rotation.y;
  const parkedVan = new THREE.Vector3(cart.position.x + Math.sin(cartYaw) * 3,
    0, cart.position.z + Math.cos(cartYaw) * 3);
  const beforeStop = cart.position.clone();
  tick(1 / 20, camera, parkedVan);
  assert(beforeStop.distanceTo(cart.position) < 1e-8, 'Team stops short of a van across its course');
  tick(0, remote);
  assert(!cart.visible);
  assert(traffic.horses.every(horse => horse.actor.x === 1e9 && horse.collider.x === 1e9));
  const hiddenDistance = traffic.horses[1].distance;
  tick(1 / 20, remote);
  assert(traffic.horses[1].distance > hiddenDistance, 'Culled traffic keeps its route progress');
  tick(0, cart.position);
  assert.equal(requests.length, 3, 'Returning reuses the loaded rigs');

  const moving = new Set(world.colliders.dynamic);
  for (const horse of traffic.horses) {
    let previousYaw, previousY;
    let maxTurn = 0;
    const roads = new Set();
    const cartCrossings = [];
    let lastLane;
    const offsets = horse.kind === 'cart'
      ? [[0, 1.1], [0, 0], [-.7, -1.6], [.7, -1.6], [-.7, -2.9], [.7, -2.9], [-.68, -3.3], [.68, -3.3]]
      : [[-.33, -.8], [.33, -.8], [0, 0], [-.32, .8], [.32, .8]];
    const contactPoints = horse.kind === 'cart'
      ? [[-.24, .65], [.24, .65], [-.24, -.65], [.24, -.65], [-.69, -1.605], [.69, -1.605], [-.69, -2.907], [.69, -2.907]]
      : [[-.24, .65], [.24, .65], [-.24, -.65], [.24, -.65]];
    const contactPoint = new THREE.Vector3();
    for (let progress = 0; progress < horse.length + .5; progress += .5) {
      horse.progress = progress;
      traffic.place(horse);
      traffic.groundRig(horse);
      const { x, y, z } = horse.root.position, yaw = horse.yaw;
      assert(y > ground.waterAt(x, z), `${horse.kind} stays out of the water`);
      const near = ground.nearestRoad(x, z, 10);
      if (near && Math.abs(near.lat) <= near.sample.road.zoneAt(near.s).width / 2) {
        roads.add(near.sample.road.id);
        if (horse.kind === 'cart' && near.sample.road === ground.main) {
          const lane = Math.sign(near.lat);
          if (lastLane && lane && lane !== lastLane) cartCrossings.push(near.s);
          if (lane) lastLane = lane;
        }
      }
      for (const [lat, along] of contactPoints) {
        contactPoint.set(lat, 0, along).applyQuaternion(horse.root.quaternion).add(horse.root.position);
        const surface = world.surfaceHeightAt(contactPoint.x, contactPoint.z);
        assert(Math.abs(contactPoint.y - surface) < .18,
          `${horse.kind} loses contact with rendered ground at ${x.toFixed(2)}, ${z.toFixed(2)}`);
      }
      if (previousYaw !== undefined) {
        const dyaw = yaw - previousYaw;
        maxTurn = Math.max(maxTurn, Math.abs(Math.atan2(Math.sin(dyaw), Math.cos(dyaw))));
        assert(Math.abs(y - previousY) < .24, `${horse.kind} has an abrupt height change at ${x.toFixed(2)}, ${z.toFixed(2)}`);
      }
      previousYaw = yaw;
      previousY = y;
      const tx = Math.sin(yaw), tz = Math.cos(yaw);
      for (const prop of world.colliders.query(x, z, 5)) {
        if (moving.has(prop) || prop.soft) continue;
        for (const [lat, along] of offsets) {
          const dx = x + tz * lat + tx * along - prop.x, dz = z - tx * lat + tz * along - prop.z;
          const c = Math.cos(prop.rot), s = Math.sin(prop.rot);
          const contact = prop.box ? Math.abs(dx * c - dz * s) < prop.hw + .20 && Math.abs(dx * s + dz * c) < prop.hd + .20
            : Math.hypot(dx, dz) < prop.r + .20;
          assert(!contact, `${horse.kind} hits a static prop at ${x.toFixed(2)}, ${z.toFixed(2)}`);
        }
      }
    }
    assert(maxTurn < (horse.kind === 'cart' ? .15 : .5), 'Continuous heading through turns and the lap seam');
    if (horse.kind === 'rider') {
      for (const id of ['main', 'village-lane', 'forestry-ring', 'forest-bypass']) {
        assert(roads.has(id), `Rider route reaches ${id} on the built roads`);
      }
    } else {
      assert.equal(cartCrossings.length, 2, 'The cart crosses the main road at both turnarounds');
      assert(cartCrossings[0] > ground.marks.zarEnd && cartCrossings[1] < ground.marks.zarStart);
    }
    console.log(`${horse.root.name}: ${horse.length.toFixed(1)} m loop clear of static obstacles`);
  }

  traffic.dispose();
  assert(!traffic.group.parent);
  assert.equal(world.traffic.actors.length, 0);
  assert(traffic.horses.every(horse => !world.colliders.dynamic.includes(horse.collider) && !horse.root.children.length));

  const unloaded = new traffic.constructor(ground, [], []);
  const loadingRider = unloaded.horses[0];
  unloaded.update(0, loadingRider.root.position, remote, 0);
  assert(loadingRider.pending);
  unloaded.dispose();
  for (let i = 0; i < 300 && loadingRider.pending; i++) await pause(10);
  assert(!loadingRider.pending && !loadingRider.root.children.length, 'A pending model cannot remount after teardown');
  console.log('PASS: lazy loading, mounted driver and reins, distance-based gait/spin, ground contact, pause/culling and teardown');
} catch (error) {
  // esbuild uses a data URL for the inline bundle. Keep that URL out of assertion stack traces.
  console.error(error.stack.split('\n').filter(line => !line.includes('data:text/javascript')).join('\n'));
  process.exitCode = 1;
}
