import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { clamp } from '../core/math';
import type { Ground } from './Ground';
import type { Collider } from './Props';
import cow1Url from '../assets/animals/cow1.glb?url';
import cow2Url from '../assets/animals/cow2.glb?url';
import henUrl from '../assets/animals/hen.glb?url';
import horseUrl from '../assets/animals/Horse.fbx?url';
import pigUrl from '../assets/animals/Pig.fbx?url';
import sheepUrl from '../assets/animals/Sheep.fbx?url';
import dogUrl from '../assets/animals/Pug.fbx?url';

export type AnimalKind = 'cow' | 'hen' | 'horse' | 'pig' | 'sheep' | 'dog';
type CowModel = 'cow1' | 'cow2';
type Model = Exclude<AnimalKind, 'cow'> | CowModel;

const GLB_FILES = { cow1: cow1Url, cow2: cow2Url, hen: henUrl };
const FBX_FILES = { horse: horseUrl, pig: pigUrl, sheep: sheepUrl, dog: dogUrl };
/** The skinned GLBs use metres. Only the older FBX models need conversion. */
const FBX_LENGTH: Record<keyof typeof FBX_FILES, number> = { horse: 2.4, pig: 1.3, sheep: 1.15, dog: 0.8 };
/** Walking speed, running speed (m/s). */
const SPEED: Record<AnimalKind, [number, number]> = { cow: [0.9, 2.6], hen: [0.26, 0.92], horse: [1.2, 8], pig: [0.8, 3], sheep: [0.7, 4], dog: [1.3, 6.5] };
/** Collider radius and mass. */
const BODY: Record<AnimalKind, [number, number]> = { cow: [0.95, 450], hen: [0.18, 2], horse: [1.0, 500], pig: [0.6, 120], sheep: [0.55, 70], dog: [0.35, 15] };
/** Strides are metres per cycle at which the planted feet stay in place. */
const CLIPS: Partial<Record<AnimalKind, { walk: string; run: string; down: string; feed?: string; strides?: [number, number] }>> = {
  cow: { walk: 'Walk', run: 'Run', down: 'Down', feed: 'Graze' },
  hen: { walk: 'Walk', run: 'Run', down: 'Down', feed: 'Peck', strides: [0.158, 0.226] },
  horse: { walk: 'Walk', run: 'Run', down: 'Death' },
};

interface Template { scene: THREE.Object3D; clips: Record<string, THREE.AnimationClip>; scale: number; lift: number }
const templates: Partial<Record<Model, Template>> = {};
let loading: Promise<void> | null = null;

function prepareModel(model: Model, scene: THREE.Object3D, animations: THREE.AnimationClip[], glb: boolean): void {
  const clips: Record<string, THREE.AnimationClip> = {};
  for (const clip of animations) clips[clip.name.split('|').pop()!] = clip;
  const swap = (src: THREE.Material) => {
    const lit = src as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial;
    const color = lit.color ?? '#aaaaaa';
    return new THREE.MeshLambertMaterial(glb ? {
      color, map: lit.map, vertexColors: src.vertexColors, side: src.side,
      transparent: src.transparent, opacity: src.opacity, alphaTest: src.alphaTest, depthWrite: src.depthWrite,
    } : { color });
  };
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
    mesh.frustumCulled = false;
  });
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene, glb);
  const size = box.getSize(new THREE.Vector3());
  const scale = model === 'cow1' || model === 'cow2' || model === 'hen' ? 1 : FBX_LENGTH[model] / Math.max(size.x, size.z);
  templates[model] = { scene, clips, scale, lift: -box.min.y * scale };
}

export function loadAnimals(): Promise<void> {
  return (loading ??= (async () => {
    const fbx = new FBXLoader(), gltf = new GLTFLoader();
    await Promise.all([
      ...(Object.keys(FBX_FILES) as (keyof typeof FBX_FILES)[]).map(async (model) => {
        const scene = await fbx.loadAsync(FBX_FILES[model]);
        prepareModel(model, scene, scene.animations, false);
      }),
      ...(Object.keys(GLB_FILES) as (keyof typeof GLB_FILES)[]).map(async (model) => {
        const { scene, animations } = await gltf.loadAsync(GLB_FILES[model]);
        prepareModel(model, scene, animations, true);
      }),
    ]);
  })());
}

const _a = new THREE.Vector3();

export interface VanView { x: number; z: number; vx: number; vz: number; honk: boolean }

type State = 'graze' | 'walk' | 'run' | 'block' | 'down' | 'chase';

export class Animal {
  readonly group = new THREE.Group();
  readonly col: Collider;
  state: State = 'graze';
  x: number; z: number; yaw: number;
  /** The animal is a roadblock until it is hooted off the track. */
  blocker = false;
  /** In the byre for the winter: not in the world at all. */
  stabled = false;
  private readonly home: THREE.Vector3;
  private readonly leash: number;
  private readonly template: Template;
  private readonly mixer: THREE.AnimationMixer;
  private readonly pose = new THREE.Group();
  private action?: THREE.AnimationAction;
  private feeding = false;
  private readonly gaitPhase = Math.random();
  private tx = 0; private tz = 0;
  private timer = 1 + Math.random() * 5;
  private phase = Math.random() * 6;
  private kx = 0; private kz = 0;
  private barkT = 0;
  onHit?: (a: Animal, speed: number) => void;
  onBark?: () => void;

  constructor(readonly kind: AnimalKind, x: number, z: number, yaw: number, private ground: Ground, leash = 14, cowModel: CowModel = 'cow1') {
    const tpl = templates[kind === 'cow' ? cowModel : kind];
    if (!tpl) throw new Error('loadAnimals() must finish before animals are built');
    this.template = tpl;
    const model = cloneSkinned(tpl.scene);
    this.pose.scale.setScalar(tpl.scale);
    this.pose.position.y = tpl.lift;
    if (kind === 'horse') this.pose.rotation.y = -Math.PI / 2;
    this.pose.add(model);
    this.group.add(this.pose);
    this.mixer = new THREE.AnimationMixer(model);
    this.x = x; this.z = z; this.yaw = yaw;
    this.home = new THREE.Vector3(x, 0, z);
    this.leash = leash;
    this.play('Idle', Math.random());
    this.mixer.update(0);
    const [r, mass] = BODY[kind];
    this.col = { x, z, r, hw: 0, hd: 0, rot: 0, box: false, soft: kind === 'sheep' || kind === 'dog' || kind === 'hen', mass };
    this.col.hit = (_nx, _nz, _j, sp) => this.knock(sp, _nx, _nz);
    this.sync();
  }

  private play(name: string, at?: number, speed = 1): void {
    const clip = this.template.clips[name];
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    if (this.action !== next) {
      const once = name === CLIPS[this.kind]?.down;
      next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
      next.clampWhenFinished = once;
      if (at !== undefined) next.time = at * clip.duration;
      if (this.action) {
        const feedingTransition = this.kind === 'cow' && (name === 'Graze' || (name === 'Idle' && this.action.getClip().name === 'Graze'));
        next.crossFadeFrom(this.action, feedingTransition ? 0.85 : 0.3, false);
      }
      next.play();
      this.action = next;
    }
    next.setEffectiveTimeScale(speed);
  }

  private knock(speed: number, nx: number, nz: number): void {
    if (this.state === 'down' || speed < 2.2) return;
    this.state = 'down';
    this.timer = 18;
    const slide = this.kind === 'hen' ? 0 : speed * 0.4;
    this.kx = nx * slide; this.kz = nz * slide;
    this.pose.position.y = this.template.lift;
    const down = CLIPS[this.kind]?.down;
    if (down && this.template.clips[down]) this.play(down, 0, 1.2);
    else if (this.kind === 'hen') this.idle();
    this.col.x = 1e9; this.col.z = 1e9;
    this.onHit?.(this, speed);
  }

  private sync(): void {
    const y = this.kind === 'hen' ? this.ground.terrainAt(this.x, this.z) : this.ground.height(this.x, this.z);
    this.group.position.set(this.x, y, this.z);
    this.group.rotation.y = this.yaw;
    if (!this.stabled && this.state !== 'down') { this.col.x = this.x; this.col.z = this.z; }
  }

  /** Walk or run toward (tx, tz); the clip follows the gait. */
  private go(dt: number, tx: number, tz: number, run: boolean): boolean {
    const [w, r] = SPEED[this.kind];
    const sp = run ? r : w;
    const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
    if (d < (this.kind === 'hen' ? 0.12 : 0.4)) return true;
    const want = Math.atan2(dx, dz);
    const turn = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
    const rotation = turn * Math.min(1, dt * (run ? 6 : 3));
    this.yaw += rotation;
    const gait = CLIPS[this.kind];
    const strideSynced = this.kind === 'cow' || this.kind === 'hen';
    // do not charge ahead while still facing the wrong way
    const k = strideSynced ? clamp(1 - Math.abs(turn - rotation), 0, 1) : clamp(1 - Math.abs(turn) / 1.6, 0.15, 1);
    const step = Math.min(d, sp * k * dt);
    if (step <= 0) { this.idle(); return false; }
    if (this.kind === 'cow') {
      this.x += Math.sin(this.yaw) * step;
      this.z += Math.cos(this.yaw) * step;
    } else {
      this.x += (dx / d) * step; this.z += (dz / d) * step;
    }
    if (gait && strideSynced) {
      const action = this.action;
      const walk = this.template.clips[gait.walk], runClip = this.template.clips[gait.run];
      const phase = action && (action.getClip() === walk || action.getClip() === runClip)
        ? action.time / action.getClip().duration : this.gaitPhase;
      const clip = run ? runClip : walk;
      const stride = this.template.scene.userData.strideMeters?.[clip.name] ?? gait.strides?.[run ? 1 : 0];
      const speed = typeof stride === 'number' && stride > 0 ? stride / clip.duration : sp;
      this.play(run ? gait.run : gait.walk, phase, step / (speed * dt));
    } else if (gait) {
      this.play(run ? gait.run : gait.walk);
    } else {
      this.play('Idle', undefined, run ? 3.2 : 1.8);
      this.phase += dt * (run ? 14 : 8);
      this.pose.position.y = this.template.lift + Math.abs(Math.sin(this.phase)) * (run ? 0.05 : 0.02);
    }
    return false;
  }

  private idle(): void {
    this.play('Idle');
    this.pose.position.y = this.template.lift;
  }

  private rest(seconds: number): void {
    this.state = 'graze';
    this.timer = seconds;
    this.feeding = false;
    this.idle();
  }

  /** Direction of the track a blocker stands on. */
  roadDir?: { x: number; z: number };

  update(dt: number, van: VanView): void {
    if (this.stabled) {
      this.group.visible = false;
      this.col.x = 1e9; this.col.z = 1e9;
      return;
    }
    const roadDir = this.roadDir;
    const dx = van.x - this.x, dz = van.z - this.z, d = Math.hypot(dx, dz);
    const vspeed = Math.hypot(van.vx, van.vz);
    const closing = d > 0.1 ? -(van.vx * dx + van.vz * dz) / d : 0;
    this.group.visible = d < 170;
    if (!this.group.visible) return;
    const near = d < 120;
    if (!near && this.state !== 'down') return;
    this.barkT -= dt;
    const startled = this.kind !== 'dog' && closing > 4 && vspeed > 3.5 && d < (this.kind === 'hen' ? 5 : 22);

    switch (this.state) {
      case 'down':
        this.timer -= dt;
        this.x += this.kx * dt; this.z += this.kz * dt;
        this.kx *= Math.exp(-3 * dt); this.kz *= Math.exp(-3 * dt);
        if (this.timer <= 0) this.rest(4);
        break;
      case 'graze': {
        this.timer -= dt;
        if (startled) this.scare(van, d);
        else if (this.kind === 'dog' && vspeed > 3 && d < 40 && d > 4 && this.timer < 0) { this.state = 'chase'; this.timer = 7; if (this.barkT < 0) { this.onBark?.(); this.barkT = 3; } }
        else if (this.timer < 0) {
          const feed = CLIPS[this.kind]?.feed;
          if (!this.feeding && feed && this.template.clips[feed]) {
            this.feeding = true;
            this.timer = Math.max(3, this.template.clips[feed].duration + 0.3);
            this.play(feed, 0);
            break;
          }
          const a = Math.random() * Math.PI * 2, r = Math.random() * this.leash;
          this.tx = this.home.x + Math.cos(a) * r; this.tz = this.home.z + Math.sin(a) * r;
          this.state = 'walk';
        }
        break;
      }
      case 'walk':
        if (startled) { this.scare(van, d); break; }
        if (this.go(dt, this.tx, this.tz, false)) this.rest(3 + Math.random() * 8);
        break;
      case 'run':
        this.timer -= dt;
        if (this.go(dt, this.tx, this.tz, true) || this.timer < 0) this.rest(4 + Math.random() * 4);
        break;
      case 'chase': {
        // a dog runs after the van for a while, barking
        this.timer -= dt;
        this.go(dt, van.x + van.vx * 0.4, van.z + van.vz * 0.4, true);
        if (d < 3.5) { this.tx = this.x - dx * 4; this.tz = this.z - dz * 4; this.state = 'run'; this.timer = 1.5; }
        if (this.barkT < 0) { this.onBark?.(); this.barkT = 2.5; }
        if (this.timer < 0 || d > 70) { this.tx = this.home.x; this.tz = this.home.z; this.state = 'walk'; }
        break;
      }
      case 'block': {
        // standing in the track: gives way to a hoot, or to a van that waits patiently
        this.idle();
        this.timer += dt;
        const waited = vspeed < 1.2 && d < 9;
        if ((van.honk && d < 40) || (waited && this.timer > 14)) {
          const rd = roadDir ?? { x: 1, z: 0 };
          const sgn = (this.x - van.x) * -rd.z + (this.z - van.z) * rd.x >= 0 ? 1 : -1;
          this.tx = this.x + -rd.z * sgn * 9; this.tz = this.z + rd.x * sgn * 9;
          this.blocker = false;
          this.state = 'run'; this.timer = 9 / SPEED[this.kind][1] + 1;
        } else if (closing > 7 && d < 14) this.scare(van, d);
        break;
      }
    }
    if (near) this.mixer.update(dt);
    this.sync();
  }

  private scare(van: VanView, d: number): void {
    // bolt sideways to the van's line, away from it
    const sp = Math.hypot(van.vx, van.vz) || 1;
    const px = -van.vz / sp, pz = van.vx / sp;
    const sgn = (this.x - van.x) * px + (this.z - van.z) * pz >= 0 ? 1 : -1;
    this.tx = this.x + px * sgn * (10 + Math.random() * 5);
    this.tz = this.z + pz * sgn * (10 + Math.random() * 5);
    if (this.kind === 'hen') {
      const dx = this.tx - this.home.x, dz = this.tz - this.home.z;
      const k = this.leash / Math.max(this.leash, Math.hypot(dx, dz));
      this.tx = this.home.x + dx * k;
      this.tz = this.home.z + dz * k;
    }
    this.state = 'run';
    this.timer = this.kind === 'cow' ? Math.hypot(this.tx - this.x, this.tz - this.z) / SPEED.cow[1] + 1 : d < 10 ? 4 : 3;
    this.blocker = false;
  }

  /** Walk to (x, z) and graze there — driven along by somebody (the herd boy). */
  lead(x: number, z: number): void {
    if (this.state === 'down') return;
    this.tx = x; this.tz = z;
    this.home.set(x, 0, z);
    this.state = 'walk';
    this.blocker = false;
  }

  /** Stand in the track until hooted away. */
  block(): void { this.state = 'block'; this.blocker = true; this.timer = 0; this.idle(); }

  get down(): boolean { return this.state === 'down'; }
  /** Return the story herd to its starting pasture for the new day. */
  setPosition(x: number, z: number): void {
    this.x = x; this.z = z;
    this.home.set(x, 0, z);
    this.rest(1 + Math.random() * 5);
    this.sync();
  }
  get position(): THREE.Vector3 { return _a.set(this.x, 0, this.z); }
}
