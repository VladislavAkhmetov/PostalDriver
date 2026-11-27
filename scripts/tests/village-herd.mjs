import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
process.on('uncaughtException', e => { console.error(e.message); console.error(e.stack.split('\n').filter(l => !l.includes('data:')).slice(1, 6).join('\n')); process.exit(1); });
const source = `
  export {World} from './src/world/World'; export {Ground} from './src/world/Ground';
  export {Countryside} from './src/world/Countryside'; export {Effects} from './src/world/Effects';
  export {createTextures} from './src/core/textures'; export {loadPeople} from './src/world/People';
  export {Animal, loadAnimals} from './src/world/Animals'; export {loadCars} from './src/world/Cars';
  export {loadSoviet} from './src/world/Soviet'; export {loadUaz} from './src/world/Uaz';
  export {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
  export {FBXLoader} from 'three/examples/jsm/loaders/FBXLoader.js';
  export * as T from 'three';`;
const result = await build({ stdin: { contents: source, resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    define: { 'import.meta.env.BASE_URL': JSON.stringify(path.resolve('public') + '/') },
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
const { Animal, Ground, World, Countryside, Effects, createTextures, loadPeople, loadAnimals, loadCars, loadSoviet, loadUaz, GLTFLoader, FBXLoader, T } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
function bytes(file) { const b = fs.readFileSync(file); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
GLTFLoader.prototype.loadAsync = function (file) { return this.parseAsync(bytes(file), ''); };
FBXLoader.prototype.loadAsync = async function (file) { return this.parse(bytes(file), ''); };
T.TextureLoader.prototype.loadAsync = async () => new T.Texture();
await Promise.all([loadPeople(), loadAnimals(), loadCars(), loadSoviet(), loadUaz()]);
const ground = new Ground(), world = new World(ground, createTextures()), country = new Countryside(world, ground, new Effects(ground));
assert(country.herd, 'no four-cow route through the built world');
const herd = country.herd;
const far = { x: -1e4, z: -1e4, vx: 0, vz: 0, speed: 0, honk: false }, dry = { rain: 0, dark: 0, snow: 0 };
const fauna = kind => world.fauna.filter(animal => animal.kind === kind);
const clipName = animal => animal.action?.getClip().name.split('|').at(-1);
const mesh = animal => animal.group.getObjectByProperty('isSkinnedMesh', true);
function checkRig(animal, names) {
    const skinned = mesh(animal);
    assert(skinned?.skeleton.bones.length && skinned.geometry.getAttribute('skinWeight').count);
    for (const name of names) {
        const clip = animal.tpl.clips[name];
        assert(clip?.duration > 0 && clip.tracks.length, `${animal.kind} is missing ${name}`);
        for (const track of clip.tracks) {
            const { nodeName } = T.PropertyBinding.parseTrackName(track.name);
            assert(T.PropertyBinding.findNode(animal.mixer.getRoot(), nodeName), `Unbound ${animal.kind} ${name} track ${track.name}`);
        }
    }
}
const nearby = animal => ({ ...far, x: animal.x, z: animal.z - 9 });
const [cow, otherCoat, peer] = herd.cows;
assert.deepEqual(herd.cows.map(c => mesh(c).name).sort(), ['Cow1_Mesh', 'Cow1_Mesh', 'Cow2_Mesh', 'Cow2_Mesh']);
assert.notEqual(mesh(cow).geometry, mesh(otherCoat).geometry);
assert.equal(mesh(cow).geometry, mesh(peer).geometry);
for (const c of [cow, otherCoat]) checkRig(c, ['Idle', 'Graze', 'Walk', 'Run', 'Down']);
assert.notEqual(mesh(cow).skeleton.bones[0], mesh(peer).skeleton.bones[0]);
const bonePose = animal => mesh(animal).skeleton.bones.map(b => [b.position.toArray(), b.quaternion.toArray()]);
const peerPose = bonePose(peer);
const closeTo = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-6, message);
for (const [i, herded] of [cow, otherCoat].entries()) {
    const beforeGraze = bonePose(herded);
    herded.walkWithHerd(0.125, herded.x, herded.z, true);
    herded.update(0.125, nearby(herded));
    assert.equal(clipName(herded), 'Graze');
    closeTo(herded.action.getEffectiveWeight(), 0.125 / 0.85, 'Graze fade-in');
    for (let frame = 0; frame < 7; frame++) herded.update(0.125, nearby(herded));
    assert.notDeepEqual(bonePose(herded), beforeGraze);
    herded.walkWithHerd(0.125, herded.x, herded.z);
    herded.update(0.125, nearby(herded));
    closeTo(herded.action.getEffectiveWeight(), 0.125 / 0.85, 'Graze fade-out');

    const cowModel = i === 0 ? 'cow1' : 'cow2';
    const walker = new Animal('cow', 0, 0, 0, ground, 14, { cowModel });
    const dt = 1 / 60;
    const stride = walker.tpl.scene.userData.strideMeters;
    assert.equal(walker.model.scale.x, 1, 'Cow asset is authored in metres');
    assert(stride?.Walk > 0 && stride?.Run > 0, `${cowModel} has no authored strides`);
    const playback = (clip, speed) => {
        assert.equal(clipName(walker), clip);
        const action = walker.action;
        const duration = action.getClip().duration;
        const time = action.time, z = walker.z, pose = bonePose(walker);
        walker.update(dt, nearby(walker));
        closeTo(walker.z - z, speed * dt, `${cowModel} ${clip} world speed`);
        closeTo((action.time - time + duration) % duration, speed * dt * duration / stride[clip], `${cowModel} ${clip} stride`);
        assert.notDeepEqual(bonePose(walker), pose, `${cowModel} ${clip} must update the rig`);
    };
    walker.lead(0, 1);
    for (let frame = 0; frame < 30; frame++) walker.update(dt, nearby(walker));
    playback('Walk', 0.9);
    for (const [x, z] of [[0, 1], [0, 0.97], [0.002, 0.97], [0.002, 0.973]]) {
        walker.lead(x, z);
        for (let frame = 0; frame < 150 && walker.state === 'walk'; frame++) walker.update(dt, nearby(walker));
        assert.equal(walker.state, 'graze', `${cowModel} did not settle after reaching a short target`);
        assert.deepEqual([walker.x, walker.z], [x, z]);
    }

    walker.yaw = 0;
    walker.block();
    const start = walker.z;
    walker.update(dt, { ...nearby(walker), honk: true });
    closeTo(walker.timer, 9 / 2.6 + 1, 'Road-clear timeout');
    for (let frame = 0; frame < 30; frame++) walker.update(dt, nearby(walker));
    playback('Run', 2.6);
    for (let frame = 0; frame < 270 && walker.state === 'run'; frame++) walker.update(dt, nearby(walker));
    assert.equal(walker.state, 'graze');
    closeTo(walker.z - start, 9, 'Cow must clear the road before the run times out');

    walker.yaw = Math.PI / 2;
    const scareX = walker.x, scareZ = walker.z;
    walker.update(dt, { ...nearby(walker), vz: 8 });
    assert.equal(walker.state, 'run');
    const target = [walker.tx, walker.tz];
    closeTo(walker.timer, Math.hypot(target[0] - scareX, target[1] - scareZ) / 2.6 + 1, 'Flee timeout');
    for (let frame = 0; frame < 8; frame++) walker.update(dt, nearby(walker));
    assert.deepEqual([walker.x, walker.z], [scareX, scareZ], 'Cow must turn before moving when facing away');
    for (let frame = 0; frame < 460 && walker.state === 'run'; frame++) {
        const x = walker.x, z = walker.z;
        walker.update(dt, nearby(walker));
        const dx = walker.x - x, dz = walker.z - z;
        if (dx || dz) assert(Math.cos(walker.yaw - Math.atan2(dx, dz)) >= Math.cos(0.05) - 1e-6, 'Travel must follow the cow’s heading');
    }
    assert.equal(walker.state, 'graze');
    assert.deepEqual([walker.x, walker.z], target, 'The startled cow must reach its escape target');
}
assert.deepEqual(bonePose(peer), peerPose, 'Animating one cow mutated another skeleton');
assert.equal(clipName(peer), 'Idle');
console.log('PASS: both cow rigs play metric walk, gallop and grazing; short targets and road escape complete.');

const hens = fauna('hen');
assert(hens.length > 3, 'Expected hens at home and along village streets');
for (const [x, z] of [[4.1, 5.2], [5.3, 6.2], [4.3, 7.6]]) {
    const p = world.yardPoint(x, z);
    assert.equal(hens.filter(h => h.x === p.x && h.z === p.z).length, 1);
}
const [hen] = hens;
assert.equal(mesh(hen).name, 'HenMesh');
assert(hen.col.soft && world.colliders.dynamic.includes(hen.col));
checkRig(hen, ['Idle', 'Peck', 'Walk', 'Run', 'Down']);
for (let i = 0; i < 65 && clipName(hen) === 'Idle'; i++) hen.update(0.1, nearby(hen));
assert.equal(clipName(hen), 'Peck');
hen.col.hit(1, 0, 0, 4);
assert.equal(clipName(hen), 'Down');
assert.equal(hen.col.x, 1e9);

const dogs = fauna('dog');
assert.deepEqual(dogs.slice(0, 4).map(dog => mesh(dog).name), ['dog1_mesh', 'dog2_mesh', 'dog1_mesh', 'dog2_mesh']);
let barks = 0;
world.onBark = () => barks++;
for (const [i, dog] of dogs.slice(0, 4).entries()) {
    checkRig(dog, ['Idle', 'Bark', 'Walk', 'Run']);
    for (let j = 0; j < 4; j++) dog.update(0.1, { ...nearby(dog), vz: 4 });
    assert.equal(dog.state, i < 2 ? 'chase' : 'yield');
    if (i < 2) assert.equal(clipName(dog), 'Bark');
}
assert.equal(barks, 2);
dogs[0].col.hit(1, 0, 0, 4);
assert(dogs[0].down);
assert.equal(clipName(dogs[0]), 'Idle', 'Dogs fall back to Idle when there is no down clip');
const geese = fauna('goose');
assert.equal(geese.length, 10, 'Expected two home geese and eight at the spring');
assert(geese.every(goose => !world.colliders.dynamic.includes(goose.col)));
checkRig(geese[0], ['Idle', 'Peck', 'Walk', 'Run']);
assert.equal(clipName(geese[0]), 'Peck');
let calls = 0;
world.onGooseCall = () => calls++;
for (let i = 0; i < 22; i++) geese[0].update(0.1, nearby(geese[0]));
assert.equal(calls, 1);
const [horse] = fauna('horse');
checkRig(horse, ['Idle', 'Walk', 'Run', 'Death']);
horse.col.hit(1, 0, 0, 4);
assert.equal(clipName(horse), 'Death');
assert.equal(world.horseTraffic.group.parent, world.group);
assert.deepEqual(world.horseTraffic.horses.map(horse => horse.kind).sort(), ['cart', 'rider']);
for (const horse of world.horseTraffic.horses) {
    assert.equal(horse.root.parent, world.horseTraffic.group);
    assert(world.colliders.dynamic.includes(horse.collider));
    assert(world.traffic.actors.includes(horse.actor));
}
assert(!world.group.getObjectByName('sosnovka-rider') && !world.group.getObjectByName('zarechye-horse-cart'));
for (const kind of ['pig', 'sheep']) checkRig(fauna(kind)[0], ['Idle']);
console.log('PASS: production animal rigs, clip bindings and independent skeletons, hen peck and down, dog reactions and goose calls.');

const actors = () => [...herd.cows.map(c => [c.x, c.z]), [herd.keeper.group.position.x, herd.keeper.group.position.z]];
const tick = (phase, dt = 0.125, van = far, weather = dry) => { country.update(dt, van, { phase, ...weather }); for (const cow of herd.cows)
    cow.update(dt, van === far ? nearby(cow) : van); };
const run = (count, phase, verify) => { for (let i = 0; i < count; i++) {
    const before = actors();
    tick(phase);
    if (verify)
        verify(before, actors());
} };
let pairMin = Infinity, lateralMin = Infinity;
const walked = new Set();
function continuity(before, now) {
    for (let i = 0; i < now.length; i++) {
        const step = Math.hypot(now[i][0] - before[i][0], now[i][1] - before[i][1]);
        assert(step <= 0.12, 'actor jumped');
        if (step > 0.125 * 0.025 && i < herd.cows.length) {
            const cow = herd.cows[i];
            assert.equal(clipName(cow), 'Walk');
            const direction = Math.atan2(now[i][0] - before[i][0], now[i][1] - before[i][1]);
            closeTo(Math.cos(cow.yaw - direction), 1, 'Cow faces along the herd corridor');
            closeTo(cow.action.getEffectiveTimeScale(), step / 0.125 * cow.action.getClip().duration / cow.tpl.scene.userData.strideMeters.Walk, 'Herd walk stride');
            walked.add(i);
        }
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
assert.equal(clipName(herd.cows[3]), 'Down');
assert.equal(herd.cows[3].col.x, 1e9);
run(100, 'day', continuity);
assert(herd.cows[3].down);
run(100, 'day', continuity);
assert(!herd.cows[3].down);
run(2800, 'day', continuity);
assert.equal(herd.stage, 'meadow');
assert.equal(walked.size, herd.cows.length);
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
assert(hens.every(h => h.stabled) && dogs.every(d => !d.stabled) && geese.every(g => !g.stabled));
assert(world.isAway(herd.keeper));
seats(false);
country.setDay(5, 2);
country.alignHerd('day', undefined, true);
tick('day', 0.125, far, { ...dry, snow: 1 });
assert(herd.cows.every(cow => cow.stabled), 'Free-drive snow must also close the pasture');
console.log('PASS: four homes, summer grazing and evening return, save and restore, benches, road clearance and winter.');

world.setGrazing(true);
for (const model of ['cow1', 'cow2']) {
    const walker = world.spawnAnimal('cow', 0, 0, 0, 20, { cowModel: model });
    const release = walker.onCowPat, step = 0.1;
    let drops = 0, first = 0;
    walker.onCowPat = (origin, vx, vz) => {
        const root = walker.group.getObjectByName('Tail_1').getWorldPosition(new T.Vector3());
        assert(root.distanceTo(origin) < 0.24 && origin.y < root.y, 'Release under the raised tail');
        assert.equal(clipName(walker), 'Walk');
        assert(Math.abs(vz - 0.9) < 1e-6);
        release(origin, vx, vz);
        drops++;
    };
    if (model === 'cow2') walker.joinHerd();
    else walker.lead(0, 500);
    const advance = () => {
        if (model === 'cow2') walker.walkWithHerd(step, walker.x, walker.z + step * 0.9);
        walker.update(step, nearby(walker));
    };
    for (; first < 335 && !drops; first += step) advance();
    assert(first >= 150 && drops === 1, 'Rare event during continuous walking');
    for (let i = 0; i < 40; i++) advance();
    assert.equal(drops, 1);
}
console.log('PASS: each walking cow releases a single pat from its tail without breaking stride.');

const farm = ground.pois.find(p => p.kind === 'kolkhoz');
const farmCenter = farm.road.frame(farm.s);
const paddockCows = fauna('cow').filter(cow => Math.hypot(cow.home.x - farmCenter.x, cow.home.z - farmCenter.z) < 55);
assert(paddockCows.length >= 4, 'Cows graze beside the farmyard');
for (let s = 0; s <= farm.road.length; s += 0.5) {
    const p = farm.road.frame(s);
    for (const c of world.colliders.query(p.x, p.z, 3)) {
        if (world.colliders.dynamic.includes(c)) continue;
        const dx = p.x - c.x, dz = p.z - c.z;
        const x = c.box ? Math.max(0, Math.abs(dx * Math.cos(c.rot) - dz * Math.sin(c.rot)) - c.hw) : dx;
        const z = c.box ? Math.max(0, Math.abs(dx * Math.sin(c.rot) + dz * Math.cos(c.rot)) - c.hd) : dz;
        assert(Math.hypot(x, z) > 1.15 + (c.box ? 0 : c.r), 'Blocked farm approach at ' + s + ' m');
    }
}
console.log('PASS: the van clears the entire farm approach and the herd lives beside the yard.');
