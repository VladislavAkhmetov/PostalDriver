import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { AnimationMixer, Group, LoopOnce, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const bytes = await readFile(new URL('../../src/assets/people/seryi-mx.glb', import.meta.url));
const glb = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
assert(bytes.length < 1024 * 1024, 'The runtime GLB fits in 1 MiB');
assert.equal(glb.meshes.length, 1);
assert.equal(glb.meshes[0].primitives.length, 1);
assert.equal(glb.skins.length, 1);
assert.equal(glb.skins[0].joints.length, 25);
assert.deepEqual(glb.images.map(image => image.mimeType), ['image/jpeg']);
assert(glb.accessors[glb.meshes[0].primitives[0].indices].count <= 30_000);

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1024, height: 1024, close() {} });
const { scene, animations } = await new GLTFLoader().parseAsync(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '',
);
assert.deepEqual(animations.map(clip => clip.name).sort(), ['Idle', 'LookAway', 'ReceiveBox']);
let mesh;
scene.traverse(object => { if (object.isSkinnedMesh) mesh = object; });
assert(mesh?.material.map);
const mixer = new AnimationMixer(scene);
const bone = name => scene.getObjectByName('mixamorig' + name);
const position = name => bone(name).getWorldPosition(new Vector3());
const sample = (clip, time) => {
  mixer.stopAllAction();
  const action = mixer.clipAction(clip).reset().setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  mixer.setTime(time);
  scene.updateMatrixWorld(true);
  mesh.computeBoundingBox();
  return {
    floor: mesh.boundingBox.min.y,
    feet: ['LeftFoot', 'RightFoot'].map(position),
    hands: ['LeftHand', 'RightHand'].map(position),
    head: bone('Head').getWorldQuaternion(new Quaternion()),
  };
};
for (const clip of animations) {
  assert(clip.validate());
  assert(clip.tracks.every(track => boneTrackExists(track.name)));
  const start = sample(clip, 0);
  const frames = Array.from({ length: 21 }, (_, i) => sample(clip, clip.duration * i / 20));
  for (const pose of frames) {
    assert(Math.abs(pose.floor) < 0.025, `${clip.name} must stay on the ground`);
    assert(pose.feet.every((foot, i) => foot.distanceTo(start.feet[i]) < 0.035), `${clip.name} must keep its footing`);
  }
  if (clip.name === 'Idle') {
    assert.equal(clip.duration, 6);
    assert(frames.some(pose => pose.hands[0].distanceTo(start.hands[0]) > 0.007));
    assert(frames.at(-1).head.angleTo(start.head) < 0.10, 'The idle loop has a smooth seam');
  } else if (clip.name === 'LookAway') {
    assert(clip.duration > 2.3 && clip.duration < 2.4);
    assert(frames.some(pose => pose.head.angleTo(start.head) > 0.7), 'The authored turn moves the hood');
  } else {
    assert(clip.duration > 1.6 && clip.duration < 1.9);
    const reach = sample(clip, 19 / 30);
    const hold = frames.at(-1);
    assert(reach.hands.every((hand, i) => hand.z - start.hands[i].z > 0.30 && hand.y - start.hands[i].y > 0.25));
    assert(hold.hands.every((hand, i) => hand.y > 1 && reach.hands[i].z - hand.z > 0.12));
    const span = pose => pose.hands[0].clone().sub(pose.hands[1]);
    assert(frames.slice(8).every(pose => span(pose).distanceTo(span(reach)) < 0.008));
  }
}
function boneTrackExists(name) {
  const target = scene.getObjectByName(name.split('.')[0]);
  return target?.isBone;
}
console.log('PASS: one textured 25-joint skinned mesh, planted idle, authored glance and two-handed reach.');

// Use the game's own story, order ledger and handover ritual on the Zarechye road.
const result = await build({
  stdin: {
    contents: `
      export { Ground } from './src/world/Ground';
      export { MuhaStory } from './src/game/MuhaStory';
      export { Mission } from './src/game/Mission';
      export { loadPeople } from './src/world/People';
      export { GLTFLoader as ProjectLoader } from 'three/addons/loaders/GLTFLoader.js';
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  plugins: [{
    name: 'asset-paths',
    setup(builder) {
      builder.onResolve({ filter: /\?url$/ }, ({ resolveDir, path: asset }) => ({
        path: path.resolve(resolveDir, asset.slice(0, -4)), namespace: 'asset-path',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'asset-path' }, ({ path }) => ({
        contents: 'export default ' + JSON.stringify(path),
      }));
    },
  }],
});
const { Ground, MuhaStory, Mission, loadPeople, ProjectLoader } = await import(
  'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64')
);
ProjectLoader.prototype.loadAsync = async function (file) {
  const bytes = await readFile(file);
  return this.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
};
await loadPeople();
const ground = new Ground();
const storyWorld = {
  ground, group: new Group(), muha: { group: new Group(), wave: 0 },
  sawmill: { setOn() {} }, placeMuha() {}, setMuhaCar() {},
};
const s = ground.marks.zarStop + 1;
const frame = ground.main.frame(s);
const curb = ground.main.zoneAt(s).width / 2 + 2.3;
const x = frame.x + frame.rx * curb, z = frame.z + frame.rz * curb;
const addressee = { group: new Group(), wave: 0 };
addressee.group.rotation.y = Math.atan2(-frame.rx, -frame.rz);
const dest = {
  id: 'zarechye', name: 'Заречье', s, pos: new Vector3(x, ground.height(x, z), z),
  person: addressee, speaker: 'Валентина', line: 'Посылки сюда.',
};
storyWorld.stops = [dest];
const lines = [], fines = [];
let prompt = null, blackout = null;
const storyHooks = {
  choice: (speaker, text, options, pick) => { prompt = { speaker, text, options, pick }; },
  choiceOpen: () => prompt !== null, closeChoice: () => { prompt = null; },
  say: (speaker, text) => lines.push([speaker, text]), hint() {}, toast() {}, boom() {}, shout() {}, slam() {},
  blackout: (title, text, seconds, mid, done) => { blackout = { title, text, seconds, mid, done }; },
  fine: (amount, note) => fines.push({ amount, note }),
};
const select = option => {
  const { options, pick } = prompt;
  const index = options.indexOf(option);
  assert(index >= 0, `Missing choice: ${option}`);
  prompt = null;
  pick(index);
};
const police = { checkOdds: 0.3, state: 'idle' };
const atRecipient = { ...dest.pos, speedKmh: 0, handbrake: true, engine: 'running', damage: 0 };
const atMuha = { ...storyWorld.muha.group.position, speedKmh: 0 };
const getRecipient = () => storyWorld.group.getObjectByName('story:seryi');
const getParcel = recipient => recipient.getObjectByName('story:muha-box');

function assertPalmContact(recipient, parcel) {
  let skin;
  recipient.traverse(object => { if (object.isSkinnedMesh) skin = object; });
  const carton = parcel.children[0];
  const { position, skinIndex, skinWeight } = skin.geometry.attributes;
  const point = new Vector3();
  for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
    const palm = skin.skeleton.bones.findIndex(bone => bone.name === 'mixamorig' + side + 'Hand');
    let contacts = 0;
    for (let i = 0; i < position.count; i++) {
      const isPalm = [0, 1, 2, 3].some(k => skinIndex.getComponent(i, k) === palm && skinWeight.getComponent(i, k) > 0.7);
      if (!isPalm) continue;
      skin.getVertexPosition(i, point);
      carton.worldToLocal(skin.localToWorld(point));
      if (Math.abs(sign * point.x - 0.5) < 0.10 && Math.abs(point.y) < 0.5 && Math.abs(point.z) < 0.5) contacts++;
    }
    assert(contacts > 12, `${side} skinned palm must meet the side of the parcel`);
  }
}
const ctx = { lights: false, wipers: false, rain: 0, dark: 0 };
const run = () => {
  police.state = 'idle';
  const mission = new Mission(storyWorld, ground, {
    hint() {}, clearHint() {}, ritual() {}, delivered: stop => story.delivered(stop),
    dialogue() {}, finished() {}, notice() {},
  }, [{ id: 'mail', dest: dest.id, kind: 'parcel', title: 'Почта', pay: 0, fragile: false, due: null }]);
  const story = new MuhaStory(storyWorld, mission, police, storyHooks, 2, { step: 'ask', day: 1, bond: 0 });
  story.update(1, atMuha);
  const deliver = () => {
    for (const horn of [false, true, false, true]) mission.update(0.1, atRecipient, horn, ctx);
  };
  return { mission, story, deliver };
};
const { mission: storyMission, story, deliver } = run();
assert.equal(prompt.speaker, 'Женька Малой');
select('Что за Марс со Сникерсом?');
assert.match(prompt.text, /Марсель зовут, оттуда и Марс.*Сникерсом прозвали.*в киоске на одной витрине/);
select('Ладно, давай');
assert.equal(storyMission.orders.at(-1).id, 'muha-box');
assert.equal(storyMission.orders.at(-1).dest, dest.id);
assert.equal(police.checkOdds, 0.75);
assert.equal(getRecipient(), undefined, 'The favor alone does not spawn an actor in town');
story.update(0.9, atRecipient);
const recipient = getRecipient();
const actor = story.recipient;
assert.equal(actor.human.body, 'seryi');
assert.equal(actor.human.clip, 'LookAway');
assert.equal(recipient.parent, storyWorld.group);
assert.equal(getParcel(recipient), undefined);
let releasedSkins = 0;
let releasedShared = 0;
recipient.traverse(object => {
  if (!object.isSkinnedMesh) return;
  object.skeleton.computeBoneTexture();
  object.skeleton.boneTexture.addEventListener('dispose', () => { releasedSkins++; });
  object.geometry.addEventListener('dispose', () => { releasedShared++; });
  object.material.addEventListener('dispose', () => { releasedShared++; });
});
const placement = recipient.position.clone();
story.update(0.1, atRecipient);
assert.equal(storyWorld.group.children.filter(group => group.name === recipient.name).length, 1);
story.delivered(dest);
assert.equal(story.state.outcome, undefined, 'A delivery callback alone cannot transfer the box');
assert.equal(getParcel(recipient), undefined);
deliver();
assert(storyMission.handedOver('muha-box'));
assert.equal(story.state.outcome, 'delivered');
assert.equal(police.checkOdds, 0.3);
story.update(3.1, atRecipient);
assert.notEqual(lines.at(-1)[0], 'Серый');
assert.equal(getParcel(recipient), undefined);
story.update(0.2, atRecipient);
assert.equal(actor.human.clip, 'ReceiveBox');
assert.deepEqual(lines.at(-1), ['Серый', 'От Женьки? Сюда давай. Не открывал? Правильно. Я в Уфу уезжаю — считай, не виделись.']);
story.delivered(dest);
story.update(0.4, atRecipient);
assert.equal(getParcel(recipient), undefined, 'Keep the parcel out of the reach before frame 19');
story.update(0.04, atRecipient);
const parcel = getParcel(recipient);
assert(parcel?.visible);
assertPalmContact(recipient, parcel);
const reachPosition = parcel.position.clone();
const resources = new Set(parcel.children.flatMap(piece => [piece.geometry, piece.material]));
const released = [];
for (const resource of resources) resource.addEventListener('dispose', () => released.push(resource));
story.update(0.6, atRecipient);
assertPalmContact(recipient, parcel);
story.update(0.6, atRecipient);
assert.equal(actor.human.clip, 'ReceiveBox');
assert(actor.human.clipFinished);
assertPalmContact(recipient, parcel);
const holdPosition = parcel.position.clone();
const holdRotation = parcel.quaternion.clone();
assert(holdPosition.y > 1 && holdPosition.z > 0.25 && holdPosition.z < 0.35);
assert(reachPosition.z - holdPosition.z > 0.12);
story.update(5, atRecipient);
assert.equal(getParcel(recipient), parcel);
assert(parcel.position.equals(holdPosition) && parcel.quaternion.equals(holdRotation));
assert(recipient.position.equals(placement));
assert.equal(lines.filter(([speaker]) => speaker === 'Серый').length, 1);
story.update(0.1, { ...atRecipient, x: dest.pos.x + 430 });
assert.equal(recipient.parent, null);
assert.equal(parcel.parent, null);
story.update(1, atRecipient);
assert.equal(getRecipient(), undefined, 'A delivered box cannot spawn a second recipient');
story.dispose();
assert.equal(releasedSkins, 1);
assert.equal(releasedShared, 0);
assert.equal(released.length, resources.size);
assert.deepEqual(new Set(released), resources);

for (const [option, fine, trust] of [
  ['Знакомый попросил передать', 100000, 0],
  ['Посылка, по ведомости', 200000, -5],
  ['Не знаю, подкинули', 100000, 0],
]) {
  const { story, mission, deliver } = run();
  select('Давай, отвезу');
  story.update(0.2, atRecipient);
  const recipient = getRecipient();
  assert.equal(getParcel(recipient), undefined);
  let released = false;
  police.state = 'talk';
  blackout = null;
  assert(story.inspect('check', () => { released = true; }));
  select(option);
  story.update(1, atRecipient);
  assert.equal(blackout, null);
  story.update(0.7, atRecipient);
  assert.equal(blackout.title, 'Досмотр');
  assert.equal(getParcel(recipient), undefined);
  blackout.mid();
  blackout.done();
  assert.equal(story.state.outcome, 'seized');
  assert.equal(police.checkOdds, 0.3);
  assert.equal(recipient.parent, null);
  assert.equal(mission.orders.some(order => order.id === 'muha-box'), false);
  assert.equal(fines.at(-1).amount, fine);
  assert.equal(mission.extras.find(([label]) => label.startsWith('Начальнице'))?.[2] ?? 0, trust);
  assert(released);
  deliver();
  assert(mission.handedOver('mail'));
  assert(!mission.handedOver('muha-box'));
  assert.equal(story.state.outcome, 'seized');
  story.update(5, atRecipient);
  assert.equal(getRecipient(), undefined);
  assert.equal(getParcel(recipient), undefined);
  story.dispose();
}

for (const phase of ['delivered', 'choice', 'pending search', 'blackout', 'after seizure', 'chase', 'refused']) {
  const { story, mission, deliver } = run();
  let latePick, recipient;
  const receipts = lines.filter(([speaker]) => speaker === 'Серый').length;
  const fineCount = fines.length;
  blackout = null;
  if (phase === 'refused') {
    select('Не, Малой. Почта — не такси для коробок');
    story.update(10, atRecipient);
    assert.equal(story.state.outcome, 'refused');
    assert(!mission.orders.some(order => order.id === 'muha-box'));
    assert.equal(getRecipient(), undefined);
  } else {
    select('Давай, отвезу');
    story.update(0.2, atRecipient);
    recipient = getRecipient();
    if (phase === 'delivered') deliver();
    else {
      police.state = 'talk';
      assert(story.inspect('check', () => assert.fail('Disposed or aborted check must not finish')));
      latePick = prompt.pick;
      if (phase !== 'choice') select('Посылка, по ведомости');
      if (phase === 'blackout' || phase === 'after seizure') {
        story.update(2, atRecipient);
        assert.equal(blackout.title, 'Досмотр');
        if (phase === 'after seizure') blackout.mid();
      }
      if (phase === 'chase') {
        police.state = 'pursuit';
        story.update(2, atRecipient);
        assert.equal(blackout, null);
        assert.equal(story.state.outcome, undefined);
        assert.equal(getRecipient(), recipient);
        police.state = 'arrest';
        story.update(0.2, atRecipient);
        assert.equal(story.state.outcome, 'seized');
        assert.equal(recipient.parent, null);
      }
    }
  }
  story.dispose();
  story.dispose();
  latePick?.(1);
  story.update(10, atRecipient);
  blackout?.mid();
  blackout?.done();
  assert.equal(getRecipient(), undefined);
  assert(!recipient || recipient.parent === null);
  assert.equal(lines.filter(([speaker]) => speaker === 'Серый').length, receipts);
  assert.equal(fines.length, fineCount);
  assert.equal(story.state.outcome, { delivered: 'delivered', 'after seizure': 'seized', chase: 'seized', refused: 'refused' }[phase]);
}

// The ledger wins if a handover comes in before a pending search opens.
{
  const { story, deliver } = run();
  select('Давай, отвезу');
  let released = false;
  police.state = 'talk';
  blackout = null;
  assert(story.inspect('check', () => { released = true; }));
  select('Не знаю, подкинули');
  deliver();
  story.update(2, atRecipient);
  assert(released);
  assert.equal(blackout, null);
  assert.equal(story.state.outcome, 'delivered');
  story.dispose();
}
console.log('PASS: two-honk delivery, timed skinned grip and held parcel, confiscation, chase/arrest, refusal and disposal.');
