import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { clamp } from '../core/math';
import type { Ground } from './Ground';
import type { Collider } from './Props';
import cowUrl from '../assets/animals/Cow.fbx?url';
import horseUrl from '../assets/animals/Horse.fbx?url';
import pigUrl from '../assets/animals/Pig.fbx?url';
import sheepUrl from '../assets/animals/Sheep.fbx?url';
import dog1Url from '../assets/animals/dog1.glb?url';
import dog2Url from '../assets/animals/dog2.glb?url';
import gooseUrl from '../assets/animals/gus.glb?url';

/**
 * Quaternius' farm animals and the textured dogs and geese share the world's animal update.
 */
export type AnimalKind = 'cow' | 'horse' | 'pig' | 'sheep' | 'dog' | 'goose';
type FarmModel = Exclude<AnimalKind, 'dog' | 'goose'>;
type DogModel = 'dog1' | 'dog2';
type AnimalModel = FarmModel | DogModel | 'goose';
export interface AnimalOptions {
  dogModel?: DogModel;
  temperament?: 'calm' | 'excitable';
  peck?: boolean;
}

const FARM_FILES: Record<FarmModel, string> = { cow: cowUrl, horse: horseUrl, pig: pigUrl, sheep: sheepUrl };
const GLB_FILES = { dog1: dog1Url, dog2: dog2Url, goose: gooseUrl };
/** Body length in metres, nose to tail. */
const LENGTH: Record<AnimalKind, number> = { cow: 2.4, horse: 2.4, pig: 1.3, sheep: 1.15, dog: 0.9, goose: 0.68 };
/** Walking speed, running speed (m/s). */
const SPEED: Record<AnimalKind, [number, number]> = { cow: [0.7, 5], horse: [1.2, 8], pig: [0.8, 3], sheep: [0.7, 4], dog: [0.62, 2.7], goose: [0.25, 0.8] };
/** Collider radius and mass. */
const BODY: Record<AnimalKind, [number, number]> = { cow: [0.95, 450], horse: [1.0, 500], pig: [0.6, 120], sheep: [0.55, 70], dog: [0.35, 15], goose: [0.22, 4] };
/** Which clip carries each gait; kinds without a walk clip slide on their idle. */
const CLIPS: Partial<Record<AnimalKind, { walk: string; run: string; down?: string }>> = {
  cow: { walk: 'WalkSlow', run: 'Run', down: 'Death' },
  horse: { walk: 'Walk', run: 'Run', down: 'Death' },
  dog: { walk: 'Walk', run: 'Run' },
  goose: { walk: 'Walk', run: 'Run' },
};

interface GaitDistance { walk: number; run: number }

interface Template {
  scene: THREE.Object3D;
  clips: Record<string, THREE.AnimationClip>;
  scale: number;
  lift: number;
  gaitDistance?: GaitDistance;
}
const templates: Partial<Record<AnimalModel, Template>> = {};
let loading: Promise<void> | null = null;

export function loadAnimals(): Promise<void> {
  return (loading ??= (async () => {
    const fbx = new FBXLoader(), gltf = new GLTFLoader();
    const farm = (Object.keys(FARM_FILES) as FarmModel[]).map(async (k) => {
      const g = await fbx.loadAsync(FARM_FILES[k]);
      const clips: Record<string, THREE.AnimationClip> = {};
      for (const c of g.animations) clips[c.name.split('|').pop()!] = c;
      g.traverse((o) => {
        const m = o as THREE.SkinnedMesh;
        if (!m.isMesh) return;
        // flat, lit with the rest of the world; keep the model's own colours
        const swap = (src: THREE.Material) => new THREE.MeshLambertMaterial({ color: (src as THREE.MeshPhongMaterial).color ?? '#aaaaaa' });
        m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
        m.frustumCulled = false;
      });
      const box = new THREE.Box3().setFromObject(g);
      const size = box.getSize(new THREE.Vector3());
      const scale = LENGTH[k] / Math.max(size.x, size.z);
      templates[k] = { scene: g, clips, scale, lift: -box.min.y * scale };
    });
    const textured = (Object.keys(GLB_FILES) as (keyof typeof GLB_FILES)[]).map(async (k) => {
      const { scene, animations } = await gltf.loadAsync(GLB_FILES[k]);
      const clips = Object.fromEntries(animations.map(clip => [clip.name, clip]));
      let gaitDistance: GaitDistance | undefined;
      scene.traverse(o => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false;
        const { walkCycleDistance, runCycleDistance } = o.userData;
        if (Number.isFinite(walkCycleDistance) && walkCycleDistance > 0
          && Number.isFinite(runCycleDistance) && runCycleDistance > 0) {
          gaitDistance = { walk: walkCycleDistance, run: runCycleDistance };
        }
      });
      // The GLBs are authored facing +Z. Measure the posed mesh in the scene's coordinates.
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(scene, true);
      const scale = LENGTH[k === 'goose' ? k : 'dog'] / (box.max.z - box.min.z);
      templates[k] = {
        scene, clips, scale, lift: -box.min.y * scale,
        gaitDistance: gaitDistance && { walk: gaitDistance.walk * scale, run: gaitDistance.run * scale },
      };
    });
    await Promise.all([...farm, ...textured]);
  })());
}

const _a = new THREE.Vector3();
const grazeAxis = new THREE.Vector3();
const grazeFrame = new THREE.Quaternion();
const grazeTurn = new THREE.Quaternion();

export interface VanView { x: number; z: number; vx: number; vz: number; honk: boolean }

type State = 'graze' | 'walk' | 'run' | 'block' | 'down' | 'chase' | 'return' | 'yield' | 'peck';

export class Animal {
  readonly group = new THREE.Group();
  readonly col: Collider;
  state: State = 'graze';
  x: number; z: number; yaw: number;
  /** The animal is a roadblock until it is hooted off the track. */
  blocker = false;
  /** In the byre for the winter: not in the world at all. */
  stabled = false;
  private herded = false;
  private grazingPose?: { neck: THREE.Object3D; base: THREE.Quaternion; dip: number; eating: boolean };
  private readonly home: THREE.Vector3;
  private readonly leash: number;
  private readonly tpl: Template;
  private readonly excitable: boolean;
  private readonly mixer: THREE.AnimationMixer;
  private readonly model: THREE.Object3D;
  private clip = '';
  private tx = 0; private tz = 0;
  private timer = 1 + Math.random() * 5;
  private phase = Math.random() * 6;
  private kx = 0; private kz = 0;
  private barkT = 0;
  private barkFor = 0;
  private callT = 0;
  private reactionT = 0;
  onHit?: (a: Animal, speed: number) => void;
  onBark?: () => void;
  onGooseCall?: (distance: number) => void;

  constructor(readonly kind: AnimalKind, x: number, z: number, yaw: number, private ground: Ground, leash = 14, options: AnimalOptions = {}) {
    const tpl = templates[kind === 'dog' ? options.dogModel ?? 'dog1' : kind];
    if (!tpl) throw new Error('loadAnimals() must finish before animals are built');
    this.tpl = tpl;
    this.excitable = options.temperament === 'excitable';
    const rig = cloneSkinned(tpl.scene);
    if (kind === 'dog' || kind === 'goose') {
      this.model = new THREE.Group();
      this.model.add(rig);
    } else this.model = rig;
    this.model.scale.setScalar(tpl.scale);
    this.model.position.y = tpl.lift;
    if (kind === 'horse') this.model.rotation.y = -Math.PI / 2;
    this.group.add(this.model);
    this.mixer = new THREE.AnimationMixer(rig);
    this.x = x; this.z = z; this.yaw = yaw;
    this.home = new THREE.Vector3(x, 0, z);
    this.leash = leash;
    this.play('Idle', Math.random());
    if (kind === 'goose') {
      this.callT = 0.6 + Math.random() * 1.5;
      if (options.peck) this.peck();
    }
    const [r, mass] = BODY[kind];
    this.col = { x, z, r, hw: 0, hd: 0, rot: 0, box: false, soft: kind === 'sheep' || kind === 'dog' || kind === 'goose', mass };
    this.col.hit = (_nx, _nz, _j, sp) => this.knock(sp, _nx, _nz);
    this.sync();
  }

  private play(name: string, at?: number, speed = 1): void {
    const tpl = this.tpl;
    const clip = tpl.clips[name];
    if (!clip) return;
    const a = this.mixer.clipAction(clip);
    if (!tpl.gaitDistance) this.mixer.timeScale = speed;
    if (name === this.clip) {
      if (tpl.gaitDistance) a.setEffectiveTimeScale(speed);
      return;
    }
    const prev = this.clip ? this.mixer.clipAction(tpl.clips[this.clip]) : null;
    a.reset();
    const once = name === 'Death' || name === 'Bark' || name === 'Peck';
    a.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
    a.clampWhenFinished = once;
    if (at !== undefined) a.time = at * clip.duration;
    if (tpl.gaitDistance) {
      // Keep gait cadence independent of fade time and preserve phase between Walk and Run.
      a.setEffectiveTimeScale(speed);
      if (at === undefined && prev && (name === 'Walk' || name === 'Run') && (this.clip === 'Walk' || this.clip === 'Run')) {
        a.time = (prev.time / prev.getClip().duration) * clip.duration;
      }
    }
    a.play();
    if (prev) a.crossFadeFrom(prev, tpl.gaitDistance ? 0.12 : 0.3, false);
    this.clip = name;
  }

  private knock(speed: number, nx: number, nz: number): void {
    if (this.state === 'down' || speed < 2.2) return;
    this.state = 'down';
    this.timer = 18;
    // A herded cow gets up where it fell, so it can resume its route through the gate.
    this.kx = this.herded ? 0 : nx * speed * 0.4;
    this.kz = this.herded ? 0 : nz * speed * 0.4;
    if (this.herded) { this.col.vx = 0; this.col.vz = 0; }
    const down = CLIPS[this.kind]?.down;
    if (down) this.play(down, 0, 1.2);
    else if (this.kind === 'dog') this.idle();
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
    const gait = CLIPS[this.kind];
    const gaitName = run ? gait?.run : gait?.walk;
    const cycleDistance = run ? this.tpl.gaitDistance?.run : this.tpl.gaitDistance?.walk;
    const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
    if (d < (this.kind === 'goose' ? 0.18 : 0.4)) {
      if (cycleDistance) this.idle();
      return true;
    }
    const oldYaw = this.yaw;
    const turn = this.face(dt, dx, dz, run ? 6 : 3);
    // do not charge ahead while still facing the wrong way
    const k = clamp(1 - Math.abs(turn) / 1.6, 0.15, 1);
    // Limit foot cadence to three cycles per second.
    const speed = cycleDistance ? Math.min(sp, cycleDistance * 3) : sp;
    const step = Math.min(d, speed * k * dt);
    if (cycleDistance && gaitName) {
      // Follow the turn arc so the fore-aft foot motion matches travel.
      const heading = (oldYaw + this.yaw) / 2;
      this.x += Math.sin(heading) * step;
      this.z += Math.cos(heading) * step;
      const duration = this.tpl.clips[gaitName]?.duration ?? 1;
      this.play(gaitName, undefined, (step / dt) * duration / cycleDistance);
    } else {
      this.x += (dx / d) * step; this.z += (dz / d) * step;
      if (gaitName) this.play(gaitName);
      else { this.play('Idle', undefined, run ? 3.2 : 1.8); this.model.position.y = this.tpl.lift + Math.abs(Math.sin((this.phase += dt * (run ? 14 : 8)))) * (run ? 0.05 : 0.02); }
    }
    return false;
  }

  private idle(): void {
    this.play('Idle', undefined, 1);
    this.model.position.y = this.tpl.lift;
  }

  private face(dt: number, dx: number, dz: number, rate: number): number {
    const delta = Math.atan2(dx, dz) - this.yaw;
    const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.yaw += turn * Math.min(1, dt * rate);
    return turn;
  }

  /** Direction of the track a blocker stands on. */
  roadDir?: { x: number; z: number };

  update(dt: number, van: VanView): void {
    if (this.stabled) {
      this.group.visible = false;
      this.col.x = 1e9; this.col.z = 1e9;
      return;
    }
    if (this.herded) {
      const d = Math.hypot(van.x - this.x, van.z - this.z);
      this.group.visible = d < 170;
      if (d < 120) this.animateHerdCow(dt);
      if (this.down) {
        this.timer -= dt;
        if (this.timer > 0) return;
        this.state = 'graze';
        this.idle();
      }
      this.col.x = this.x; this.col.z = this.z;
      return;
    }
    const roadDir = this.roadDir;
    const dx = van.x - this.x, dz = van.z - this.z, d = Math.hypot(dx, dz);
    const vspeed = Math.hypot(van.vx, van.vz);
    const closing = d > 0.1 ? -(van.vx * dx + van.vz * dz) / d : 0;
    this.group.visible = d < 170;
    const near = d < 120;
    const dogOrGoose = this.kind === 'dog' || this.kind === 'goose';
    if (near && !dogOrGoose) this.mixer.update(dt);
    if (dogOrGoose) {
      if (dt <= 0) return;
      if (!near && this.state === 'chase') this.state = 'return';
      this.reactionT = Math.max(0, this.reactionT - dt);
      if (near && (this.state === 'graze' || this.state === 'walk' || this.state === 'peck')) {
        this.reactToVan(van, dx, dz, d, vspeed, closing);
      }
      if (this.kind === 'goose' && d < 16) {
        this.callT -= dt;
        if (this.callT <= 0) {
          this.onGooseCall?.(d);
          this.callT = 5 + Math.random() * 5;
        }
      }
    }
    if (!this.group.visible && this.state !== 'return') return;
    if (!near && this.state !== 'down' && this.state !== 'return') return;

    switch (this.state) {
      case 'down':
        this.timer -= dt;
        this.x += this.kx * dt; this.z += this.kz * dt;
        this.kx *= Math.exp(-3 * dt); this.kz *= Math.exp(-3 * dt);
        if (this.timer <= 0) { this.state = 'graze'; this.timer = 4; this.col.x = this.x; this.col.z = this.z; this.clip = ''; this.play('Idle'); }
        break;
      case 'graze':
        this.idle();
        this.timer -= dt;
        if (!dogOrGoose && closing > 4 && d < 22 && vspeed > 3.5) this.scare(van, d);
        else if (this.timer < 0 && this.kind === 'goose' && Math.random() < 0.55) this.peck();
        else if (this.timer < 0) {
          // drift to somewhere near home
          const a = Math.random() * Math.PI * 2, r = Math.random() * this.leash;
          this.tx = this.home.x + Math.cos(a) * r; this.tz = this.home.z + Math.sin(a) * r;
          this.state = 'walk';
        }
        break;
      case 'walk':
        if (!dogOrGoose && closing > 4 && d < 22 && vspeed > 3.5) { this.scare(van, d); break; }
        if (this.go(dt, this.tx, this.tz, false)) { this.state = 'graze'; this.timer = 3 + Math.random() * 8; }
        break;
      case 'run':
        this.timer -= dt;
        if (this.go(dt, this.tx, this.tz, true) || this.timer < 0) { this.state = 'graze'; this.timer = 4 + Math.random() * 4; }
        break;
      case 'chase':
        this.chase(dt, van, d, vspeed);
        break;
      case 'return':
        if (this.go(dt, this.home.x, this.home.z, false)) {
          this.state = 'graze'; this.timer = 3; this.reactionT = 8;
          this.idle();
        }
        break;
      case 'yield':
        if (this.go(dt, this.tx, this.tz, this.kind === 'goose' || (vspeed > 2 && d < 10))) {
          this.state = 'graze'; this.timer = 2 + Math.random() * 2; this.reactionT = 1.5;
          this.idle();
        }
        break;
      case 'peck':
        this.timer -= dt;
        if (this.timer <= 0) { this.state = 'graze'; this.timer = 1.5 + Math.random() * 2; this.idle(); }
        break;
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
          this.state = 'run'; this.timer = 3.5;
        } else if (closing > 7 && d < 14) this.scare(van, d);
        break;
      }
    }
    if (near && dogOrGoose) this.mixer.update(dt);
    this.sync();
  }

  private reactToVan(van: VanView, dx: number, dz: number, d: number, speed: number, closing: number): void {
    if (this.reactionT > 0) return;
    if (this.excitable && speed > 2.2 && closing > 0.3 && d > 5 && d < 28) {
      this.state = 'chase'; this.timer = 6; this.barkT = 0.28; this.barkFor = 0;
      return;
    }
    const bird = this.kind === 'goose';
    const cross = speed > 0.5 ? (dz * van.vx - dx * van.vz) / speed : 0;
    const inPath = closing > 0.5 && d < (bird ? 8 : 16) && Math.abs(cross) < 3.5;
    const close = d < (bird ? 3.2 : 5) && (!bird || speed > 0.8);
    if (!inPath && !close && !(van.honk && d < (bird ? 9 : 16))) return;

    // Get clear of the van's line. For a stationary van, head directly away from it.
    let awayX = Math.sin(this.yaw), awayZ = Math.cos(this.yaw);
    if (speed > 0.5) {
      const side = cross > 0 ? -1 : 1;
      awayX = -van.vz * side / speed;
      awayZ = van.vx * side / speed;
    } else if (d > 0.1) {
      awayX = -dx / d;
      awayZ = -dz / d;
    }
    const step = bird ? 2.5 : 4.5;
    this.targetWithinHome(this.x + awayX * step, this.z + awayZ * step, this.leash + (bird ? 0 : 4));
    this.state = 'yield';
  }

  private chase(dt: number, van: VanView, d: number, speed: number): void {
    this.timer -= dt;
    const radius = this.leash + 20;
    const fromHome = Math.hypot(this.x - this.home.x, this.z - this.home.z);
    if (this.timer <= 0 || speed < 1.2 || d < 4.5 || d > 42 || fromHome >= radius - 0.4) {
      this.state = 'return';
      this.idle();
      return;
    }
    this.barkT -= dt;
    this.barkFor -= dt;
    if (this.barkT <= 0) {
      this.barkT = 2.2;
      const duration = this.tpl.clips.Bark?.duration ?? 0;
      this.barkFor = Math.min(duration, 0.8);
      if (this.barkFor > 0) this.play('Bark', 0, duration / this.barkFor);
      this.onBark?.();
    }
    if (this.barkFor > 0) this.face(dt, van.x - this.x, van.z - this.z, 6);
    else {
      this.targetWithinHome(van.x + van.vx * 0.35, van.z + van.vz * 0.35, radius);
      this.go(dt, this.tx, this.tz, true);
    }
  }

  private targetWithinHome(x: number, z: number, radius: number): void {
    const dx = x - this.home.x, dz = z - this.home.z;
    const k = radius / Math.max(radius, Math.hypot(dx, dz));
    this.tx = this.home.x + k * dx;
    this.tz = this.home.z + k * dz;
  }

  private peck(): void {
    this.state = 'peck';
    this.timer = this.tpl.clips.Peck?.duration ?? 1;
    this.play('Peck');
  }

  private scare(van: VanView, d: number): void {
    // bolt sideways to the van's line, away from it
    const sp = Math.hypot(van.vx, van.vz) || 1;
    const px = -van.vz / sp, pz = van.vx / sp;
    const sgn = (this.x - van.x) * px + (this.z - van.z) * pz >= 0 ? 1 : -1;
    this.tx = this.x + px * sgn * (10 + Math.random() * 5);
    this.tz = this.z + pz * sgn * (10 + Math.random() * 5);
    this.state = 'run';
    this.timer = d < 10 ? 4 : 3;
    this.blocker = false;
  }

  /** The village herd walks its stockman's route instead of picking its own targets. */
  joinHerd(): void {
    this.herded = true;
    const neck = this.model.getObjectByName('Neck');
    if (neck) this.grazingPose = { neck, base: neck.quaternion.clone(), dip: 0, eating: false };
  }

  private animateHerdCow(dt: number): void {
    const pose = this.grazingPose;
    if (pose) pose.neck.quaternion.copy(pose.base);
    this.mixer.update(dt);
    if (!pose) return;
    pose.base.copy(pose.neck.quaternion);
    pose.dip = THREE.MathUtils.damp(pose.dip, pose.eating && !this.down ? 0.96 : 0, 3, dt);
    if (pose.dip < 0.01) return;
    // The neck's own axes are rolled in the FBX. Pitch about the cow's lateral axis.
    this.group.getWorldQuaternion(grazeFrame);
    grazeAxis.set(1, 0, 0).applyQuaternion(grazeFrame);
    pose.neck.parent!.getWorldQuaternion(grazeFrame);
    grazeAxis.applyQuaternion(grazeFrame.invert());
    pose.neck.quaternion.premultiply(grazeTurn.setFromAxisAngle(grazeAxis, pose.dip));
  }

  /** Follow a checked point on the herd's route at walking pace. */
  walkWithHerd(dt: number, x: number, z: number, feeding = false): void {
    if (this.state === 'down') return;
    const dx = x - this.x, dz = z - this.z;
    const speed = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
    this.col.vx = dt > 0 ? dx / dt : 0;
    this.col.vz = dt > 0 ? dz / dt : 0;
    if (this.grazingPose) this.grazingPose.eating = feeding && speed <= 0.025;
    if (speed > 0.025) {
      this.face(dt, dx, dz, 5);
      this.state = 'walk';
      this.play(CLIPS.cow!.walk, undefined, clamp(speed / SPEED.cow[0], 0.45, 1.5));
    } else {
      this.state = 'graze';
      this.idle();
    }
    if (dx || dz) { this.x = x; this.z = z; this.sync(); }
  }

  resetHerd(x: number, z: number, yaw: number): void {
    this.state = 'graze';
    this.yaw = yaw;
    this.col.vx = this.col.vz = 0;
    if (this.grazingPose) {
      const p = this.grazingPose;
      p.neck.quaternion.copy(p.base);
      p.eating = false;
      p.dip = 0;
    }
    this.idle();
    this.setPosition(x, z);
  }

  /** Stand in the track until hooted away. */
  block(): void { this.state = 'block'; this.blocker = true; this.timer = 0; this.idle(); }

  get down(): boolean { return this.state === 'down'; }
  setPosition(x: number, z: number): void { this.x = x; this.z = z; this.home.set(x, 0, z); this.sync(); }
  get position(): THREE.Vector3 { return _a.set(this.x, 0, this.z); }
}
