import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
process.on('uncaughtException',e=>{console.error(e.message);console.error(e.stack?.split('\n').filter(l=>!l.includes('data:')).slice(1,5).join('\n'));process.exit(1);});

// Exercise town and village geometry, vehicle clearance and the lesson state machine without a GPU.
const result=await build({stdin:{contents:`export {World,ColliderIndex} from './src/world/World'; export {Ground,newGround} from './src/world/Ground';
  export {FirstMorning} from './src/game/FirstMorning'; export {brickMansion,mansionGate} from './src/world/Urmanly';
  export {Bucket} from './src/core/geom'; export {TOWN,townPlace,offsetTown} from './src/world/TownLayout';
  export {loadPeople} from './src/world/People'; export {loadSoviet} from './src/world/Soviet';
  export {loadSemerka} from './src/world/Semerka'; export {loadPaz} from './src/world/Paz';
  export {loadDevyatka} from './src/world/Devyatka'; export {SawmillBlock} from './src/world/Sawmill';
  export {MuhaStory} from './src/game/MuhaStory'; export {MuhaMeeting} from './src/game/MuhaMeeting';
  export {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
  export {mulberry32} from './src/core/math'; export * as THREE from 'three';`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm',logLevel:'silent',
  plugins:[{name:'test-assets',setup(b){
    b.onResolve({filter:/\?(url|raw)$/},a=>({path:path.resolve(a.resolveDir,a.path),namespace:'asset'}));
    b.onLoad({filter:/.*/,namespace:'asset'},a=>{
      const [file,type]=a.path.split('?');
      return {contents:'export default '+JSON.stringify(type==='raw' ? fs.readFileSync(file,'utf8') : file)};
    });
    b.onLoad({filter:/[\\/]Cars\.ts$/},a=>({contents:fs.readFileSync(a.path,'utf8').replace("if (!tpl) throw new Error('loadCars() must finish before building cars');","if (!tpl) return {group:new THREE.Group(), length:4.5, width:1.9, tail:new THREE.MeshLambertMaterial(), axles:[], beacons:[], rear:new THREE.Vector3(), kind};"),loader:'ts'}));
  }}]});
const canvasLabels=new WeakMap();
globalThis.document={createElement:()=>{
  const labels=[];
  const context=new Proxy({
    fillText:(value)=>labels.push(value),
    measureText:()=>({width:20}),
    createRadialGradient:()=>({addColorStop(){}}),
    createLinearGradient:()=>({addColorStop(){}}),
  }, {get:(o,k)=>o[k]??(()=>{})});
  const canvas={getContext:()=>context};
  canvasLabels.set(canvas,labels);
  return canvas;
}};
globalThis.self=globalThis;
globalThis.createImageBitmap=async()=>({width:512,height:512,close(){}});
const {World,ColliderIndex,Ground,newGround,FirstMorning,brickMansion,mansionGate,mulberry32,THREE:T,
  TOWN,townPlace,offsetTown,Bucket,GLTFLoader,loadPeople,loadSoviet,loadSemerka,loadPaz,
  loadDevyatka,SawmillBlock,MuhaStory,MuhaMeeting}
  =await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
GLTFLoader.prototype.loadAsync=function(file) {
  const bytes=fs.readFileSync(file);
  return this.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
};
T.TextureLoader.prototype.loadAsync=async()=>new T.Texture();
await Promise.all([loadPeople(),loadSoviet(),loadSemerka(),loadPaz(),loadDevyatka()]);
const ground=new Ground(); assert.equal(ground.homeRoad.length-ground.homeMarks.village,330);

const town=Object.assign(Object.create(World.prototype),{
  ground, group:new T.Group(), colliders:new ColliderIndex(), people:[], greeters:[], away:new Set(), culled:new Set(),
  exclusions:[], trees:new Map(), townSeats:[], cullAt:new Map(), receptionLight:new T.PointLight(), signCount:0, mats:{},
});
const townBucket=new Bucket();
town.planTown();
town.buildTown(townBucket,mulberry32(1997));
const mat=new T.MeshLambertMaterial();
for(const key of ['asphalt','concrete','flat','plaster','brickWhite','brickRed','pochta','shop','bigWinLit','bigWin',
  'metalRoof','facadeLit','mosaic','boards','planks','rust','door','garage','lamp']) town.mats[key]??=mat;
const staticTown=townBucket.build(town.mats,'town');
town.group.add(staticTown);
town.group.updateMatrixWorld(true);

const h=TOWN.hospital, road=ground.main;
const facade=town.hospital.interior;
const towardFacade=new T.Vector3(-Math.sin(facade.rot),0,-Math.cos(facade.rot));
for (const [label,x,y] of [['Районная больница',0,6.3],['ПРИЁМНОЕ ОТДЕЛЕНИЕ',h.receptionX,3.35]]) {
  const p=offsetTown(facade,x,9);
  const ray=new T.Raycaster(new T.Vector3(p.x,p.y+y,p.z),towardFacade,0,5);
  const [hit]=ray.intersectObject(staticTown,true);
  assert(canvasLabels.get(hit?.object.material.map?.image)?.includes(label),`missing facade sign: ${label}`);
}
const hospitalTurn=road.frame(h.turnS);
const lane=townPlace(road,h.turnS,0,'outbound');
lane.rot=Math.atan2(-hospitalTurn.rx,-hospitalTurn.rz);
const offset=(x,z)=>offsetTown(lane,x,z);
assert((town.hospital.pos.x-hospitalTurn.x)*hospitalTurn.rx+(town.hospital.pos.z-hospitalTurn.z)*hospitalTurn.rz<0,
  'hospital should be on the right of the morning approach');
const info=newGround();
const clear=(p,r)=>{
  for(const c of town.colliders.query(p.x,p.z,r)){
    const dx=p.x-c.x,dz=p.z-c.z;
    if(!c.box){assert(Math.hypot(dx,dz)>r+c.r,'round obstacle in the drive');continue;}
    const cos=Math.cos(c.rot),sin=Math.sin(c.rot);
    assert(Math.hypot(Math.max(0,Math.abs(dx*cos-dz*sin)-c.hw),Math.max(0,Math.abs(dx*sin+dz*cos)-c.hd))>r,
      `blocked drive at ${p.x.toFixed(2)}, ${p.z.toFixed(2)} by ${c.x.toFixed(2)}, ${c.z.toFixed(2)}`);
  }
};
const wheelHeight=(p)=>{
  assert.equal(ground.query(p.x,p.z,info).surface,'asphalt',`road surface at ${p.x.toFixed(2)}, ${p.z.toFixed(2)}`);
  assert(ground.terrainAt(p.x,p.z)<info.height+0.035,'terrain protrudes through the asphalt');
  return info.height;
};
// Sweep the van's wheel track through the turn, the gate and both arcs of a U-turn.
let previous;
const drive=(x,z,tx,tz,at=offset)=>{
  const center=at(x,z), y=wheelHeight(center);
  if(previous!==undefined) assert(Math.abs(y-previous)<0.055,'step in the approach grade');
  previous=y;
  for(const axle of [-1.25,1.25]) for(const wheel of [-0.8,0.8]) {
    const p=at(x+tx*axle-tz*wheel,z+tz*axle+tx*wheel);
    wheelHeight(p); clear(p,0.38);
  }
  for(const end of [-1.5,0,1.5]) clear(at(x+tx*end,z+tz*end),1.1);
};
for(let i=0;i<=36;i++){
  const a=-Math.PI/2+(Math.PI/2)*i/36,r=5.7;
  drive(-r+r*Math.cos(a),1.65+r+r*Math.sin(a),-Math.sin(a),Math.cos(a));
}
for(let z=7.6;z<=56;z+=0.4) drive(0,z,0,1);
previous=undefined;
drive(-h.receptionX,h.drop,0,1);
previous=undefined;
for(let i=0;i<=72;i++){
  const a=Math.PI*2*i/72;
  drive(6*Math.cos(a),h.court+6*Math.sin(a),-Math.sin(a),Math.cos(a));
}
const postMouth=townPlace(road,TOWN.post.parkingS,0,'side');
const postOffset=(x,z)=>offsetTown(postMouth,x,z);
previous=undefined;
for(let i=0;i<=36;i++){
  const a=-Math.PI/2+(Math.PI/2)*i/36,r=7;
  drive(r-r*Math.cos(a),-1.65+r+r*Math.sin(a),Math.sin(a),Math.cos(a),postOffset);
}
for(let lat=5.7;lat<=22.5;lat+=0.4) drive(0,lat,0,1,postOffset);
const postSpot=townPlace(road,TOWN.post.parkingS,TOWN.post.parkingLat);
assert(Math.hypot(postSpot.x-town.postDoor.x,postSpot.z-town.postDoor.z)<TOWN.post.arrivalRadius);
assert(Math.hypot(town.muha.group.position.x-town.postDoor.x,town.muha.group.position.z-town.postDoor.z)<45);
assert(Math.hypot(town.receptionLight.position.x-town.hospital.pos.x,town.receptionLight.position.z-town.hospital.pos.z)<8);
const down=new T.Vector3(0,-1,0);
for(const p of [postSpot,offset(0,10),offset(0,h.gate),town.hospital.pos,offset(6,h.court)]){
  const ray=new T.Raycaster(new T.Vector3(p.x,ground.height(p.x,p.z)+0.5,p.z),down,0,0.65);
  assert(ray.intersectObject(staticTown,true).some(hit=>hit.object.name==='town:asphalt'),
    'wheel support must have rendered asphalt above it');
}
const approach=townPlace(road,136,-1.65);
const eye=new T.Vector3(approach.x,ground.height(approach.x,approach.z)+1.85,approach.z);
const post=town.postBuilding();
const postSign=offsetTown(post,0,5.04);
const sight=new T.Vector3(postSign.x,postSign.y+3.35,postSign.z).sub(eye);
const firstHit=new T.Raycaster(eye,sight.clone().normalize(),0,sight.length()+0.05).intersectObject(staticTown,true)[0];
assert(firstHit?.object.name==='town:pochta',`post office sign blocked from the morning approach by ${firstHit?.object.name} at ${firstHit?.point.toArray()}`);

const stats={vertices:0,top:-Infinity};
const bucket={add(key,geo,matrix){
  const copy=geo.clone();if(matrix)copy.applyMatrix4(matrix);const a=copy.attributes.position;
  for(let i=0;i<a.count;i++){assert(Number.isFinite(a.getX(i)+a.getY(i)+a.getZ(i)));stats.top=Math.max(stats.top,a.getY(i));}
  stats.vertices+=a.count;copy.dispose();
}};
const shapes=[];brickMansion(bucket,{x:0,y:0,z:0,rot:0},shapes);mansionGate(bucket,{x:15,y:0,z:0,rot:0},shapes);
assert(stats.top>10);assert(shapes.some(c=>c.hw>5));assert(shapes.some(c=>c.hw>4&&c.hw<5));
let samples=0;
for(const seed of [1,42,1998,9001]) {
  const world=Object.create(World.prototype);
  const birds=[];
  Object.assign(world,{ground,colliders:{add:()=>{}},group:new T.Group(),villageHomes:[],exclusions:[],benches:[],folk:[{gate:'flat',win:'flat',winLit:'flat',gable:'flat',base:'#777',trim:'#ddd'}],mats:{},signCount:0,
    spawnAnimal:(kind,x,z)=>birds.push({kind,x,z}),
    addTree:()=>{}, homePose:ground.homeRoad.frame(ground.homeRoad.length),postDoor:town.postDoor,gai:{post:ground.main.frame(ground.marks.home-80),sPost:ground.marks.home-80}});
  const colliders=[]; world.buildUrmanly(bucket,mulberry32(seed),colliders);
  assert.equal(birds.length,8);
  assert(birds.every(b=>b.kind==='goose' && Number.isFinite(b.x) && Number.isFinite(b.z)));
  assert.deepEqual(world.villageHomes.map(h=>h.id).sort(),['alia','mityai','rafail','rinat']);
  const bike = colliders.find(c => c.box && c.hw === 1.3 && c.hd === .95);
  assert(bike, 'Mityai’s motorcycle is missing');
  for (const other of colliders.filter(c => c !== bike && c.box && Math.hypot(c.x-bike.x,c.z-bike.z) < 12)) {
    const radius = (box, axis) => Math.abs(Math.cos(box.rot-axis))*box.hw + Math.abs(Math.sin(box.rot-axis))*box.hd;
    const gaps = [bike.rot, other.rot].flatMap(rot => [rot, rot + Math.PI/2]).map(axis =>
      Math.abs((bike.x-other.x)*Math.cos(axis) - (bike.z-other.z)*Math.sin(axis)) - radius(bike, axis) - radius(other, axis));
    assert(Math.max(...gaps) >= .25, `motorcycle overlaps a yard fixture at seed ${seed}`);
  }
  for(const speed of [15,20,25]) {
    let distance=0;const heard=[],hints=[];const cab={lights:false,wipers:false,map:false,horn:false,lookYaw:0,lookBack:false};
    const van={speedKmh:speed,engine:'running',handbrake:false,x:world.homePose.x,z:world.homePose.z,fourWD:false,low:false,throttle:0};
    const lesson=new FirstMorning(world,ground,{say:(_,line)=>heard.push({line,distance}),hint:(id)=>{
      hints.push(id);
      if(id==='ob-wipers')cab.wipers=true;
      if(id==='ob-lights')cab.lights=true;
      if(id==='ob-4wd')van.fourWD=true;
      if(id==='ob-low')van.low=true;
      if(id==='ob-low-off')van.low=false;
    },clearHint:()=>{}},()=>({...cab,horn:distance>90}));
    lesson.start();
    while(distance<620){const f=ground.homeRoad.frame(ground.homeRoad.length-distance);van.x=f.x;van.z=f.z;lesson.update(.1,van);distance+=speed/3.6*.1;}
    for(const id of ['ob-wipers','ob-lights','ob-slow','ob-4wd','ob-low','ob-low-off']) assert(hints.includes(id),`${id}: missing after village extension`);
    for(const name of ['Нюра','Ринат','Рафаэль']) assert(heard.some(h=>h.line.includes(name)),`${name} at seed ${seed}, ${speed} km/h`);
    for(const id of ['rinat','rafail']) {
      const h=world.villageHomes.find(h=>h.id===id),name=id==='rinat'?'Ринат':'Рафаэль';
      const said=heard.find(h=>h.line.includes(name));const passed=said.distance-(ground.homeRoad.length-h.s);
      assert(passed<13,`${id}: line spoken after house is gone`);
    }
    samples++;
  }
}
console.log(`PASS: mansion geometry, four addresses across four seeds, ${samples} onboarding drives (15/20/25 km/h). SUV appearance not tested.`);
console.log('PASS: Klyuchevsk hospital right turn, asphalt and wheel clearance through the gate and turnaround, post office pocket and nearby shop.');

const meeting = MuhaMeeting.prototype.script({}, () => {}, () => {});
assert.equal(meeting.beats.greeting.speaker, 'Женька Малой');
assert.match(meeting.beats.greeting.line, /^Муха\?!/);
assert.equal(meeting.beats.friendly.speaker, 'Тимур');
assert.equal(meeting.beats.money.line, 'Откуда на «семёрку»-то, Малой?');

const people = [], dynamic = [], traffic = { actors: [], closedAt: null };
const sawmill = new SawmillBlock(ground, ground.marks.sawmill, people, dynamic, traffic);
const storyWorld = { ground, sawmill, people, group: new T.Group(), muha: town.muha, setMuhaCar() {}, placeMuha() {} };
const deliveryPoint = ground.main.frame(ground.marks.zarStop);
const dest = { id: 'zarechye', name: 'Заречье', s: ground.marks.zarStop, done: false,
  pos: new T.Vector3(deliveryPoint.x, deliveryPoint.y, deliveryPoint.z), person: { group: new T.Group() } };
const orders = [], lines = [];
let prompt = null, handed = false;
const storyMission = { stops: [dest], addOrder: order => orders.push(order), extra() {}, handedOver: id => handed && id === orders[0].id };
const storyHooks = {
  choice: (speaker, text, options, pick) => { prompt = { speaker, text, options, pick }; },
  choiceOpen: () => prompt !== null, closeChoice: () => { prompt = null; },
  say: (speaker, text) => lines.push([speaker, text]), hint() {}, toast() {}, boom() {}, shout() {}, slam() {},
};
const select = option => {
  const { options, pick } = prompt;
  const index = options.indexOf(option);
  assert(index >= 0, `Missing choice: ${option}`);
  prompt = null;
  pick(index);
};
const police = { checkOdds: 0.3 };
const story = new MuhaStory(storyWorld, storyMission, police, storyHooks, 2, { step: 'ask', day: 1, bond: 0 });
story.update(1, { ...town.muha.group.position, speedKmh: 0 });
assert.equal(prompt.speaker, 'Женька Малой');
select('Что за Марс со Сникерсом?');
assert.match(prompt.text, /Марсель зовут, оттуда и Марс.*Сникерсом прозвали.*в киоске на одной витрине/);
select('Ладно, давай');
assert.equal(orders[0].id, 'muha-box');
assert.equal(orders[0].dest, dest.id);
assert.equal(police.checkOdds, 0.75);
story.update(1, { ...dest.pos, speedKmh: 0 });
assert.equal(people.length, 1);
const recipient = people[0];
assert.equal(recipient.human.body, 'man');
assert(recipient.human.bone('Head').children.some(child => child.geometry?.type === 'SphereGeometry'), 'Серый needs a hood bound to his head');
assert.equal(recipient.group.parent, storyWorld.group);
handed = true;
const setTimeoutOriginal = globalThis.setTimeout;
try {
  globalThis.setTimeout = callback => callback();
  story.delivered(dest);
} finally {
  globalThis.setTimeout = setTimeoutOriginal;
}
assert.deepEqual(lines.at(-1), ['Серый', 'От Женьки? Сюда давай. Не открывал? Правильно. Я в Уфу уезжаю — считай, не виделись.']);
assert.equal(story.state.outcome, 'delivered');
assert.equal(police.checkOdds, 0.3);
story.dispose();
assert.equal(recipient.group.parent, null);
assert.equal(people.length, 0);

const blocked = new MuhaStory(storyWorld, storyMission, police, storyHooks, 5, { step: 'saw', day: 2, bond: 0 });
assert.deepEqual(people.map(person => person.human.body), ['mars', 'snickers']);
assert.equal(sawmill.group.children.filter(child => child.userData.color === '#1d4a38').length, 1);
assert.equal(traffic.closedAt, ground.marks.sawmill);
assert.equal(traffic.actors.length, 1);
assert.equal(dynamic.length, 4);
blocked.update(1.1, { ...sawmill.pos, speedKmh: 0 });
assert.equal(prompt.speaker, 'Марс');
assert.equal(prompt.text, 'Э, Печкин! Куда прёшь? Закрыто. Разворачивай свой вездеход.');
select('Мужики, а что случилось-то?');
assert.equal(blocked.state.saw, 'asked');
blocked.dispose();
assert.deepEqual([people.length, traffic.actors.length, dynamic.length, traffic.closedAt], [0, 0, 0, null]);
console.log('PASS: Timur’s nickname, the twins’ explanation, the hooded recipient, and the green VAZ-2109 roadblock.');
