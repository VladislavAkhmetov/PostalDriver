import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
process.on('uncaughtException', e => { console.error(e.message); console.error(e.stack.split('\n').filter(l => !l.includes('data:')).slice(1, 6).join('\n')); process.exit(1); });
const source = `
  export {World} from './src/world/World'; export {Ground} from './src/world/Ground';
  export {Countryside} from './src/world/Countryside'; export {Effects} from './src/world/Effects';
  export {createTextures} from './src/core/textures'; export {loadPeople} from './src/world/People';
  export {loadAnimals} from './src/world/Animals'; export {loadCars} from './src/world/Cars';
  export {loadSoviet} from './src/world/Soviet'; export {loadUaz} from './src/world/Uaz';
  export {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
  export {FBXLoader} from 'three/examples/jsm/loaders/FBXLoader.js';
  export * as T from 'three';`;
const result = await build({ stdin: { contents: source, resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'assets', setup(b) {
                b.onResolve({ filter: /\?(url|raw)$/ }, a => ({ path: path.resolve(a.resolveDir, a.path), namespace: 'asset' }));
                b.onLoad({ filter: /.*/, namespace: 'asset' }, a => {
                    const [file, type] = a.path.split('?');
                    return { contents: 'export default ' + JSON.stringify(type === 'raw' ? fs.readFileSync(file, 'utf8') : file) };
                });
            } }] });
const noop = () => { };
globalThis.document = { createElement: () => {
        const canvas = { width: 16, height: 16 };
        const data = (width, height) => ({ data: new Uint8ClampedArray((width || canvas.width) * (height || canvas.height) * 4), width: width, height: height });
        const context = new Proxy({ canvas, measureText: () => ({ width: 20 }), createImageData: data, getImageData: (_x, _y, width, height) => data(width, height),
            createRadialGradient: () => ({ addColorStop() { } }), createLinearGradient: () => ({ addColorStop() { } }) }, { get: (o, k) => o[k] ?? noop });
        canvas.getContext = () => context;
        return canvas;
    } };
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 512, height: 512, close() { } });
const { Ground, World, Countryside, Effects, createTextures, loadPeople, loadAnimals, loadCars, loadSoviet, loadUaz, GLTFLoader, FBXLoader, T } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
function bytes(file) { const b = fs.readFileSync(file); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
GLTFLoader.prototype.loadAsync = function (file) { return this.parseAsync(bytes(file), ''); };
FBXLoader.prototype.loadAsync = async function (file) { return this.parse(bytes(file), ''); };
T.TextureLoader.prototype.loadAsync = async () => new T.Texture();
await Promise.all([loadPeople(), loadAnimals(), loadCars(), loadSoviet(), loadUaz()]);
const ground = new Ground(), world = new World(ground, createTextures()), country = new Countryside(world, ground, new Effects(ground));
assert(country.herd, 'no four-cow route through the built world');
const herd = country.herd;
const far = { x: -1e4, z: -1e4, vx: 0, vz: 0, speed: 0, honk: false }, dry = { rain: 0, dark: 0, snow: 0 };
const actors = () => [...herd.cows.map(c => [c.x, c.z]), [herd.keeper.group.position.x, herd.keeper.group.position.z]];
const tick = (phase, dt = 0.125, van = far, weather = dry) => { country.update(dt, van, { phase, ...weather }); for (const cow of herd.cows)
    cow.update(dt, van); };
const run = (count, phase, verify) => { for (let i = 0; i < count; i++) {
    const before = actors();
    tick(phase);
    if (verify)
        verify(before, actors());
} };
let pairMin = Infinity, lateralMin = Infinity;
function continuity(before, now) {
    for (let i = 0; i < now.length; i++) {
        assert(Math.hypot(now[i][0] - before[i][0], now[i][1] - before[i][1]) <= 0.12, 'actor jumped');
        const near = ground.nearestRoad(...now[i], 10);
        if (near)
            lateralMin = Math.min(lateralMin, Math.abs(near.lat) - near.sample.road.zoneAt(near.s).width / 2);
        for (let j = 0; j < i; j++)
            pairMin = Math.min(pairMin, Math.hypot(now[i][0] - now[j][0], now[i][1] - now[j][1]));
    }
}
function seats(out) {
    for (const c of country.conversations)
        for (const p of c.people)
            assert.equal(world.isAway(p), !out);
}
country.setDay(5, 1);
country.alignHerd('morning', undefined, true);
const homes = actors();
assert.equal(herd.cows.length, 4);
assert.equal(new Set(homes.slice(0, 4).map(([x, z]) => x + ',' + z)).size, 4, 'Cows need four distinct home yards');
assert(country.conversations.length > 0 && country.conversations.every(c => [2, 3].includes(c.people.length)), 'Conversations need two or three neighbours per bench');
seats(false);
run(120, 'morning', continuity);
assert.equal(herd.stage, 'out');
const progress = herd.progress;
country.setDay(5, 1);
tick('day');
assert(herd.progress > progress);
const checkpoint = JSON.parse(JSON.stringify(country.savedHerd));
const beforeResume = actors();
country.alignHerd('night', undefined, true);
country.alignHerd('day', checkpoint, true);
assert.equal(herd.stage, 'out');
assert.deepEqual(actors(), beforeResume, 'Restoring a working day must recover every walker, including the herder');
let hit = 0;
world.onAnimalHit = () => hit++;
herd.cows[3].col.hit(1, 0, 0, 4);
assert.equal(hit, 1);
assert(herd.cows[3].down);
assert.equal(herd.cows[3].col.x, 1e9);
run(100, 'day', continuity);
assert(herd.cows[3].down);
run(100, 'day', continuity);
assert(!herd.cows[3].down);
run(2800, 'day', continuity);
assert.equal(herd.stage, 'meadow');
assert(herd.cows.some((c, i) => c.x !== herd.grazing[i].x));
tick('evening', .125, { ...far, x: country.conversations[0].people[0].group.position.x, z: country.conversations[0].people[0].group.position.z });
seats(true);
tick('evening', .125, far, { ...dry, rain: .8 });
seats(false);
run(120, 'evening', continuity);
assert.equal(herd.stage, 'in');
seats(true);
tick('night');
seats(false);
assert.equal(herd.stage, 'in');
run(3000, 'night', continuity);
assert.equal(herd.stage, 'returned');
assert(actors().slice(0, 4).every(([x, z], i) => Math.hypot(x - homes[i][0], z - homes[i][1]) < 1e-6), 'Each cow must return to her own yard');
console.log({ minimumActorDistance: pairMin, minimumRoadClearance: lateralMin });
assert(lateralMin >= .6, 'actor on carriageway');
assert(pairMin >= 1.4, 'actors overlap');
country.setDay(11, 1);
tick('evening');
assert(herd.cows.every(c => !c.group.visible && c.col.x === 1e9));
assert(world.isAway(herd.keeper));
seats(false);
country.setDay(5, 2);
country.alignHerd('day', undefined, true);
tick('day', 0.125, far, { ...dry, snow: 1 });
assert(herd.cows.every(cow => cow.stabled), 'Free-drive snow must also close the pasture');
console.log('PASS: four homes, summer grazing and evening return, save and restore, benches, road clearance and winter.');
