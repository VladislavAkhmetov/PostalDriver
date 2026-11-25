import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { clamp } from '../core/math';
import { CowTailEvent } from './CowTailEvent';
import type { Ground } from './Ground';
import type { Collider } from './Props';
import cow1Url from '../assets/animals/cow1.glb?url';
import cow2Url from '../assets/animals/cow2.glb?url';
import horseUrl from '../assets/animals/Horse.fbx?url';
import pigUrl from '../assets/animals/Pig.fbx?url';
import sheepUrl from '../assets/animals/Sheep.fbx?url';
import dogUrl from '../assets/animals/Pug.fbx?url';

/**
 * Cows use metre-scale skinned GLBs, and the other animals use Quaternius' CC0
 * "Farm Animals" FBXs (src/assets/animals). They graze, wander, bolt from a van,
 * block a track until you hoot, and go down when hit.
 */
export type AnimalKind = 'cow' | 'horse' | 'pig' | 'sheep' | 'dog';
export type CowModel = 'cow1' | 'cow2';
type AnimalModel = Exclude<AnimalKind, 'cow'> | CowModel;

const COW_FILES: Record<CowModel, string> = { cow1: cow1Url, cow2: cow2Url };
const FBX_FILES = { horse: horseUrl, pig: pigUrl, sheep: sheepUrl, dog: dogUrl };
/** Body length in metres for the FBX models. */
const FBX_LENGTH: Record<keyof typeof FBX_FILES, number> = { horse: 2.4, pig: 1.3, sheep: 1.15, dog: 0.8 };
/** Walking speed, running speed (m/s). */
const SPEED: Record<AnimalKind, [number, number]> = { cow: [0.9, 2.6], horse: [1.2, 8], pig: [0.8, 3], sheep: [0.7, 4], dog: [1.3, 6.5] };
/** Collider radius and mass. */
const BODY: Record<AnimalKind, [number, number]> = { cow: [0.95, 450], horse: [1.0, 500], pig: [0.6, 120], sheep: [0.55, 70], dog: [0.35, 15] };
/** Which clip carries each gait; kinds without a walk clip slide on their idle. */
const CLIPS: Partial<Record<AnimalKind, { walk: string; run: string; down: string }>> = {
  cow: { walk: 'Walk', run: 'Run', down: 'Down' },
  horse: { walk: 'Walk', run: 'Run', down: 'Death' },
};

interface Template {
  scene: THREE.Object3D;
  clips: Record<string, THREE.AnimationClip>;
  scale: number;
  lift: number;
  stride?: { walk: number; run: number };
}
const templates: Partial<Record<AnimalModel, Template>> = {};
let loading: Promise<void> | null = null;

function prepareModel(model: AnimalModel, scene: THREE.Object3D, animations: THREE.AnimationClip[]): void {
  const cow = model === 'cow1' || model === 'cow2';
  const clips: Record<string, THREE.AnimationClip> = {};
  for (const clip of animations) clips[clip.name.split('|').pop()!] = clip;
  const swap = (src: THREE.Material) => {
    const lit = src as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial;
    const color = lit.color ?? '#aaaaaa';
    return new THREE.MeshLambertMaterial(cow ? {
      color, map: lit.map, vertexColors: src.vertexColors, side: src.side,
      transparent: src.transparent, opacity: src.opacity, alphaTest: src.alphaTest, depthWrite: src.depthWrite,
    } : { color });
  };
  scene.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
    mesh.frustumCulled = false;
  });
  if (cow) scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene, cow);
  const size = box.getSize(new THREE.Vector3());
  const scale = cow ? 1 : FBX_LENGTH[model] / Math.max(size.x, size.z);
  const { Walk, Run } = cow ? scene.userData.strideMeters ?? {} : {};
  const stride = Number.isFinite(Walk) && Walk > 0 && Number.isFinite(Run) && Run > 0
    ? { walk: Walk, run: Run } : undefined;
  templates[model] = { scene, clips, scale, lift: -box.min.y * scale, stride };
}

export function loadAnimals(): Promise<void> {
  return (loading ??= (async () => {
    const fbx = new FBXLoader(), gltf = new GLTFLoader();
    await Promise.all([
      ...(Object.keys(FBX_FILES) as (keyof typeof FBX_FILES)[]).map(async model => {
        const scene = await fbx.loadAsync(FBX_FILES[model]);
        prepareModel(model, scene, scene.animations);
      }),
      ...(Object.keys(COW_FILES) as CowModel[]).map(async model => {
        const { scene, animations } = await gltf.loadAsync(COW_FILES[model]);
        prepareModel(model, scene, animations);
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
  private readonly tpl: Template;
  private readonly mixer: THREE.AnimationMixer;
  private readonly model: THREE.Object3D;
  private readonly cowTail?: CowTailEvent;
  private readonly gaitPhase: number;
  private action?: THREE.AnimationAction;
  private feeding = false;
  private tx = 0; private tz = 0;
  private timer = 1 + Math.random() * 5;
  private phase = Math.random() * 6;
  private kx = 0; private kz = 0;
  private barkT = 0;
  onHit?: (a: Animal, speed: number) => void;
  onBark?: () => void;
  /** World release position and horizontal velocity in metres per second. */
  onCowPat?: (origin: THREE.Vector3, vx: number, vz: number) => void;

  constructor(readonly kind: AnimalKind, x: number, z: number, yaw: number, private ground: Ground, leash = 14, cowModel: CowModel = 'cow1') {
    const tpl = templates[kind === 'cow' ? cowModel : kind];
    if (!tpl) throw new Error('loadAnimals() must finish before animals are built');
    this.tpl = tpl;
    const rig = cloneSkinned(tpl.scene);
    this.model = rig;
    if (kind === 'cow') {
      this.model = new THREE.Group().add(rig);
      this.cowTail = CowTailEvent.bind(rig);
    }
    this.gaitPhase = kind === 'cow' ? Math.random() : 0;
    this.model.scale.setScalar(tpl.scale);
    this.model.position.y = tpl.lift;
    this.model.rotation.y = kind === 'horse' ? -Math.PI / 2 : 0;
    this.group.add(this.model);
    this.mixer = new THREE.AnimationMixer(rig);
    this.x = x; this.z = z; this.yaw = yaw;
    this.home = new THREE.Vector3(x, 0, z);
    this.leash = leash;
    this.play('Idle', Math.random());
    if (kind === 'cow') this.mixer.update(0);
    const [r, mass] = BODY[kind];
    this.col = { x, z, r, hw: 0, hd: 0, rot: 0, box: false, soft: kind === 'sheep' || kind === 'dog', mass };
    this.col.hit = (_nx, _nz, _j, sp) => this.knock(sp, _nx, _nz);
    this.sync();
  }

  private play(name: string, at?: number, speed = 1): void {
    const clip = this.tpl.clips[name];
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    if (next !== this.action) {
      const once = name === CLIPS[this.kind]?.down;
      next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
      next.clampWhenFinished = once;
      if (at !== undefined) next.time = at * clip.duration;
      next.play();
      if (this.action) {
        const grazingTransition = this.kind === 'cow'
          && (name === 'Graze' || (name === 'Idle' && this.action.getClip().name === 'Graze'));
        next.crossFadeFrom(this.action, grazingTransition ? 0.85 : 0.3, false);
      }
      this.action = next;
    }
    if (this.kind === 'cow') next.setEffectiveTimeScale(speed);
    else this.mixer.timeScale = speed;
  }

  private knock(speed: number, nx: number, nz: number): void {
    if (this.state === 'down' || speed < 2.2) return;
    this.state = 'down';
    this.timer = 18;
    this.kx = nx * speed * 0.4; this.kz = nz * speed * 0.4;
    const down = CLIPS[this.kind]?.down;
    if (down) this.play(down, 0, 1.2);
    this.col.x = 1e9; this.col.z = 1e9;
    this.onHit?.(this, speed);
  }

  private sync(): void {
    this.group.position.set(this.x, this.ground.height(this.x, this.z), this.z);
    this.group.rotation.y = this.yaw;
    if (this.state !== 'down') { this.col.x = this.x; this.col.z = this.z; }
  }

  /** Walk or run toward (tx, tz); the clip follows the gait. */
  private go(dt: number, tx: number, tz: number, run: boolean): boolean {
    const [w, r] = SPEED[this.kind];
    const sp = run ? r : w;
    const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
    const cow = this.kind === 'cow';
    if (d < (cow ? 1e-6 : 0.4)) return true;
    const want = Math.atan2(dx, dz);
    const turn = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
    const rotation = turn * Math.min(1, dt * (run ? 6 : 3));
    this.yaw += rotation;
    // do not charge ahead while still facing the wrong way
    const turnRemaining = Math.abs(turn - rotation);
    const k = cow ? clamp(1 - turnRemaining, 0, 1) : clamp(1 - Math.abs(turn) / 1.6, 0.15, 1);
    // Turn in place before the final short step so the target cannot swing behind the cow.
    const finalCowStep = cow && d <= sp * dt;
    const step = finalCowStep ? (turnRemaining <= 0.05 ? d : 0) : Math.min(d, sp * k * dt);
    if (cow && step <= 0) { this.idle(); return false; }
    if (finalCowStep) {
      this.x = tx; this.z = tz;
    } else if (cow) {
      this.x += Math.sin(this.yaw) * step;
      this.z += Math.cos(this.yaw) * step;
    } else {
      this.x += (dx / d) * step; this.z += (dz / d) * step;
    }
    const gait = CLIPS[this.kind];
    if (gait) {
      const name = run ? gait.run : gait.walk;
      if (cow) {
        const clip = this.tpl.clips[name];
        const stride = run ? this.tpl.stride?.run : this.tpl.stride?.walk;
        const active = this.action?.getClip();
        // Match foot cadence to travel and carry the gait phase across Walk and Run.
        const phase = this.action && active && (active.name === gait.walk || active.name === gait.run)
          ? this.action.time / active.duration : this.gaitPhase;
        const speed = stride && clip ? (step / dt) * clip.duration / stride : step / (dt * sp);
        this.play(name, phase, speed);
      } else {
        this.play(name);
      }
    } else {
      this.play('Idle', undefined, run ? 3.2 : 1.8);
      this.phase += dt * (run ? 14 : 8);
      this.model.position.y = this.tpl.lift + Math.abs(Math.sin(this.phase)) * (run ? 0.05 : 0.02);
    }
    return false;
  }

  private idle(): void {
    this.play('Idle', undefined, 1);
    this.model.position.y = this.tpl.lift;
  }

  private rest(seconds: number): void {
    this.state = 'graze';
    this.timer = seconds;
    if (this.kind === 'cow') {
      this.feeding = false;
      this.idle();
    }
  }

  /** Direction of the track a blocker stands on. */
  roadDir?: { x: number; z: number };

  update(dt: number, van: VanView): void {
    if (this.stabled) {
      this.cowTail?.cancel();
      this.group.visible = false;
      this.col.x = 1e9; this.col.z = 1e9;
      return;
    }
    const roadDir = this.roadDir;
    const dx = van.x - this.x, dz = van.z - this.z, d = Math.hypot(dx, dz);
    const vspeed = Math.hypot(van.vx, van.vz);
    const closing = d > 0.1 ? -(van.vx * dx + van.vz * dz) / d : 0;
    const cow = this.kind === 'cow';
    const near = d < 120;
    if (!near) this.cowTail?.cancel();
    this.group.visible = d < 170;
    if (!this.group.visible) return;
    if (cow && dt <= 0) { this.sync(); return; }
    if (near && !cow) this.mixer.update(dt);
    if (!near && this.state !== 'down') return;
    this.barkT -= dt;

    const oldX = this.x, oldZ = this.z;
    switch (this.state) {
      case 'down':
        this.timer -= dt;
        this.x += this.kx * dt; this.z += this.kz * dt;
        this.kx *= Math.exp(-3 * dt); this.kz *= Math.exp(-3 * dt);
        if (this.timer <= 0) {
          this.rest(4);
          if (!cow) { this.action = undefined; this.play('Idle'); }
        }
        break;
      case 'graze':
        if (!cow) this.idle();
        this.timer -= dt;
        if (closing > 4 && d < 22 && vspeed > 3.5 && this.kind !== 'dog') this.scare(van, d);
        else if (this.kind === 'dog' && vspeed > 3 && d < 40 && d > 4 && this.timer < 0) { this.state = 'chase'; this.timer = 7; if (this.barkT < 0) { this.onBark?.(); this.barkT = 3; } }
        else if (this.timer < 0) {
          const graze = this.tpl.clips.Graze;
          if (cow && !this.feeding && graze) {
            this.feeding = true;
            this.timer = Math.max(3, graze.duration + 0.3);
            this.play('Graze', 0);
            break;
          }
          // drift to somewhere near home
          const a = Math.random() * Math.PI * 2, r = Math.random() * this.leash;
          this.tx = this.home.x + Math.cos(a) * r; this.tz = this.home.z + Math.sin(a) * r;
          this.state = 'walk';
        }
        break;
      case 'walk':
        if (closing > 4 && d < 22 && vspeed > 3.5 && this.kind !== 'dog') { this.scare(van, d); break; }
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
          this.state = 'run'; this.timer = cow ? 9 / SPEED.cow[1] + 1 : 3.5;
        } else if (closing > 7 && d < 14) this.scare(van, d);
        break;
      }
    }
    this.sync();
    if (cow && near) {
      const walking = this.state === 'walk';
      this.updateCowPose(dt, walking ? (this.x - oldX) / dt : 0, walking ? (this.z - oldZ) / dt : 0);
    }
  }

  private updateCowPose(dt: number, vx: number, vz: number): void {
    const tail = this.cowTail;
    // Discard event progress across discontinuities in the simulation.
    const continuous = dt <= 0.25;
    if (continuous) tail?.restore();
    else tail?.cancel();
    this.mixer.update(dt);
    if (!continuous || !tail?.update(dt, vx !== 0 || vz !== 0) || !this.onCowPat) return;

    const origin = tail.releasePoint(this.group);
    const parent = this.group.parent;
    if (parent) {
      const velocity = new THREE.Vector3(vx, 0, vz).applyMatrix3(new THREE.Matrix3().setFromMatrix4(parent.matrixWorld));
      vx = velocity.x; vz = velocity.z;
    }
    this.onCowPat(origin, vx, vz);
  }

  private scare(van: VanView, d: number): void {
    // bolt sideways to the van's line, away from it
    const sp = Math.hypot(van.vx, van.vz) || 1;
    const px = -van.vz / sp, pz = van.vx / sp;
    const sgn = (this.x - van.x) * px + (this.z - van.z) * pz >= 0 ? 1 : -1;
    this.tx = this.x + px * sgn * (10 + Math.random() * 5);
    this.tz = this.z + pz * sgn * (10 + Math.random() * 5);
    this.state = 'run';
    this.timer = this.kind === 'cow'
      ? Math.hypot(this.tx - this.x, this.tz - this.z) / SPEED.cow[1] + 1
      : d < 10 ? 4 : 3;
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
  setPosition(x: number, z: number): void {
    this.cowTail?.cancel();
    this.x = x; this.z = z;
    this.home.set(x, 0, z);
    this.sync();
  }
  get position(): THREE.Vector3 { return _a.set(this.x, 0, this.z); }
}
