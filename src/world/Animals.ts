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
import henUrl from '../assets/animals/hen.glb?url';
import horseUrl from '../assets/animals/Horse.fbx?url';
import pigUrl from '../assets/animals/Pig.fbx?url';
import sheepUrl from '../assets/animals/Sheep.fbx?url';
import dog1Url from '../assets/animals/dog1.glb?url';
import dog2Url from '../assets/animals/dog2.glb?url';
import gooseUrl from '../assets/animals/gus.glb?url';

export type AnimalKind = 'cow' | 'hen' | 'horse' | 'pig' | 'sheep' | 'dog' | 'goose';
type CowModel = 'cow1' | 'cow2';
type DogModel = 'dog1' | 'dog2';
export interface AnimalOptions {
  cowModel?: CowModel;
  penned?: boolean;
  dogModel?: DogModel;
  temperament?: 'calm' | 'excitable';
  peck?: boolean;
}

const FBX_FILES = { horse: horseUrl, pig: pigUrl, sheep: sheepUrl };
const GLB_FILES = { cow1: cow1Url, cow2: cow2Url, hen: henUrl, dog1: dog1Url, dog2: dog2Url, goose: gooseUrl };
type AnimalModel = keyof typeof FBX_FILES | keyof typeof GLB_FILES;
/** Body length in metres for models that need rescaling. */
const LENGTH = { horse: 2.4, pig: 1.3, sheep: 1.15, dog1: 0.9, dog2: 0.9, goose: 0.68 };
/** Walking speed, running speed (m/s). */
const SPEED: Record<AnimalKind, [number, number]> = { cow: [0.9, 2.6], hen: [0.26, 0.92], horse: [1.2, 8], pig: [0.8, 3], sheep: [0.7, 4], dog: [0.62, 2.7], goose: [0.25, 0.8] };
/** Collider radius and mass. */
const BODY: Record<AnimalKind, [number, number]> = { cow: [0.95, 450], hen: [0.18, 2], horse: [1.0, 500], pig: [0.6, 120], sheep: [0.55, 70], dog: [0.35, 15], goose: [0.22, 4] };
const CLIPS: Partial<Record<AnimalKind, { walk: string; run: string; down?: string; feed?: string }>> = {
  cow: { walk: 'Walk', run: 'Run', down: 'Down', feed: 'Graze' },
  hen: { walk: 'Walk', run: 'Run', down: 'Down', feed: 'Peck' },
  horse: { walk: 'Walk', run: 'Run', down: 'Death' },
  dog: { walk: 'Walk', run: 'Run' },
  goose: { walk: 'Walk', run: 'Run' },
};

interface GaitDistance { walk: number; run: number }
/** Stride length in metres per cycle at game scale. */
const HEN_STRIDE = { walk: 0.158, run: 0.226 };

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
    const farm = (Object.keys(FBX_FILES) as (keyof typeof FBX_FILES)[]).map(async (k) => {
      const g = await fbx.loadAsync(FBX_FILES[k]);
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
      const cowRig = k === 'cow1' || k === 'cow2';
      const farmRig = cowRig || k === 'hen';
      let gaitDistance: GaitDistance | undefined;
      scene.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.frustumCulled = false;
          if (farmRig) {
            const swap = (src: THREE.Material) => {
              const lit = src as THREE.MeshStandardMaterial;
              return new THREE.MeshLambertMaterial({
                color: lit.color ?? '#aaaaaa', map: lit.map, vertexColors: src.vertexColors, side: src.side,
                transparent: src.transparent, opacity: src.opacity, alphaTest: src.alphaTest, depthWrite: src.depthWrite,
              });
            };
            mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
          }
        }
        const { walkCycleDistance, runCycleDistance } = o.userData;
        if (!farmRig && Number.isFinite(walkCycleDistance) && walkCycleDistance > 0
          && Number.isFinite(runCycleDistance) && runCycleDistance > 0) {
          gaitDistance = { walk: walkCycleDistance, run: runCycleDistance };
        }
      });
      // The GLBs are authored facing +Z. Measure the posed mesh in the scene's coordinates.
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(scene, true);
      const scale = farmRig ? 1 : LENGTH[k] / (box.max.z - box.min.z);
      if (cowRig) {
        const { Walk, Run } = scene.userData.strideMeters ?? {};
        if (Number.isFinite(Walk) && Walk > 0 && Number.isFinite(Run) && Run > 0) {
          gaitDistance = { walk: Walk, run: Run };
        }
      }
      templates[k] = {
        scene, clips, scale, lift: -box.min.y * scale,
        gaitDistance: gaitDistance && { walk: gaitDistance.walk * scale, run: gaitDistance.run * scale },
      };
    });
    await Promise.all([...farm, ...textured]);
  })());
}

const _a = new THREE.Vector3();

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
  private readonly home: THREE.Vector3;
  private readonly leash: number;
  private readonly tpl: Template;
  private readonly excitable: boolean;
  private readonly penned: boolean;
  private readonly mixer: THREE.AnimationMixer;
  private readonly model = new THREE.Group();
  private readonly gaitDistance?: GaitDistance;
  private readonly cowTail?: CowTailEvent;
  private herdWalkDt = 0;
  private readonly gaitPhase = Math.random();
  private action?: THREE.AnimationAction;
  private feeding = false;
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
  /** World release position and horizontal velocity in metres per second. */
  onCowPat?: (origin: THREE.Vector3, vx: number, vz: number) => void;

  constructor(readonly kind: AnimalKind, x: number, z: number, yaw: number, private ground: Ground, leash = 14, options: AnimalOptions = {}) {
    const key = kind === 'cow' ? options.cowModel ?? 'cow1' : kind === 'dog' ? options.dogModel ?? 'dog1' : kind;
    const tpl = templates[key];
    if (!tpl) throw new Error('loadAnimals() must finish before animals are built');
    this.tpl = tpl;
    this.penned = options.penned ?? false;
    this.excitable = options.temperament === 'excitable';
    this.gaitDistance = kind === 'hen' ? HEN_STRIDE : tpl.gaitDistance;
    const rig = cloneSkinned(tpl.scene);
    if (kind === 'cow') this.cowTail = CowTailEvent.bind(rig);
    this.model.add(rig);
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
    this.mixer.update(0);
    const [r, mass] = BODY[kind];
    this.col = { x, z, r, hw: 0, hd: 0, rot: 0, box: false, soft: kind === 'sheep' || kind === 'dog' || kind === 'goose' || kind === 'hen', mass };
    this.col.hit = (_nx, _nz, _j, sp) => this.knock(sp, _nx, _nz);
    this.sync();
  }

  private play(name: string, at?: number, speed = 1): void {
    const clip = this.tpl.clips[name] ?? this.tpl.clips.Idle;
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    if (next !== this.action) {
      const once = clip === this.tpl.clips[CLIPS[this.kind]?.down ?? '']
        || clip === this.tpl.clips.Bark || (this.kind === 'goose' && clip === this.tpl.clips.Peck);
      next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
      next.clampWhenFinished = once;
      if (at !== undefined) next.time = at * clip.duration;
      if (this.action) {
        const feedingTransition = this.kind === 'cow'
          && (name === 'Graze' || (name === 'Idle' && this.action.getClip().name === 'Graze'));
        const fade = feedingTransition ? 0.85 : this.kind === 'dog' || this.kind === 'goose' ? 0.12 : 0.3;
        next.crossFadeFrom(this.action, fade, false);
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
    // A herded cow gets up where it fell, so it can resume its route through the gate.
    const slide = this.herded || this.kind === 'hen' ? 0 : speed * 0.4;
    this.kx = nx * slide;
    this.kz = nz * slide;
    if (this.herded) { this.col.vx = 0; this.col.vz = 0; }
    const down = CLIPS[this.kind]?.down;
    this.model.position.y = this.tpl.lift;
    if (down && this.tpl.clips[down]) this.play(down, 0, 1.2);
    else this.idle();
    this.col.x = 1e9; this.col.z = 1e9;
    this.onHit?.(this, speed);
  }

  private sync(): void {
    const y = this.kind === 'hen' ? this.ground.terrainAt(this.x, this.z) : this.ground.height(this.x, this.z);
    this.group.position.set(this.x, y, this.z);
    this.group.rotation.y = this.yaw;
    if (!this.stabled && !this.down) { this.col.x = this.x; this.col.z = this.z; }
  }

  /** Walk or run toward (tx, tz); the clip follows the gait. */
  private go(dt: number, tx: number, tz: number, run: boolean): boolean {
    const [w, r] = SPEED[this.kind];
    const sp = run ? r : w;
    const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
    const cow = this.kind === 'cow';
    if (d < (cow ? 1e-6 : this.kind === 'hen' ? 0.12 : this.kind === 'goose' ? 0.18 : 0.4)) {
      this.idle();
      return true;
    }
    const oldYaw = this.yaw;
    const turn = this.face(dt, dx, dz, run ? 6 : 3);
    const farmRig = cow || this.kind === 'hen';
    const turnRemaining = Math.abs(turn - (this.yaw - oldYaw));
    const k = farmRig ? clamp(1 - turnRemaining, 0, 1) : clamp(1 - Math.abs(turn) / 1.6, 0.15, 1);
    const cycleDistance = farmRig ? undefined : this.tpl.gaitDistance?.[run ? 'run' : 'walk'];
    // Cap dog and goose cadence at three cycles per second.
    const speed = cycleDistance ? Math.min(sp, cycleDistance * 3) : sp;
    // Turn in place before the final short step so a nearby target cannot swing behind the cow.
    const finalCowStep = cow && d <= speed * dt;
    const step = finalCowStep ? (turnRemaining <= 0.05 ? d : 0) : Math.min(d, speed * k * dt);
    if (step <= 0) { this.idle(); return false; }
    if (finalCowStep) {
      this.x = tx; this.z = tz;
    } else if (cow) {
      this.x += Math.sin(this.yaw) * step;
      this.z += Math.cos(this.yaw) * step;
    } else if (cycleDistance) {
      // Follow the turn arc so the fore-aft foot motion matches travel.
      const heading = (oldYaw + this.yaw) / 2;
      this.x += Math.sin(heading) * step;
      this.z += Math.cos(heading) * step;
    } else {
      this.x += (dx / d) * step; this.z += (dz / d) * step;
    }
    this.playGait(dt, step / dt, run);
    return false;
  }

  private playGait(dt: number, speed: number, run: boolean): void {
    const gait = CLIPS[this.kind];
    const name = run ? gait?.run : gait?.walk;
    const clip = name && this.tpl.clips[name];
    if (!gait || !name || !clip) {
      this.play('Idle', undefined, run ? 3.2 : 1.8);
      this.phase += dt * (run ? 14 : 8);
      this.model.position.y = this.tpl.lift + Math.abs(Math.sin(this.phase)) * (run ? 0.05 : 0.02);
      return;
    }
    this.model.position.y = this.tpl.lift;
    const stride = this.gaitDistance?.[run ? 'run' : 'walk'];
    if (!stride) { this.play(name, undefined, this.kind === 'cow' ? speed / SPEED.cow[run ? 1 : 0] : 1); return; }
    // Match foot cadence to travel and keep the phase when changing gait.
    const active = this.action?.getClip();
    const phase = this.action && (active === this.tpl.clips[gait.walk] || active === this.tpl.clips[gait.run])
      ? this.action.time / this.action.getClip().duration : this.gaitPhase;
    this.play(name, phase, speed * clip.duration / stride);
  }

  private idle(): void {
    this.play('Idle', undefined, 1);
    this.model.position.y = this.tpl.lift;
  }

  private rest(seconds: number): void {
    this.state = 'graze';
    this.timer = seconds;
    this.feeding = false;
    this.idle();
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
    // Countryside moves the herd before the world's animal update. Consume each step once.
    const herdWalkDt = this.herdWalkDt;
    this.herdWalkDt = 0;
    if (this.stabled) {
      this.cowTail?.cancel();
      this.group.visible = false;
      this.col.x = 1e9; this.col.z = 1e9;
      return;
    }
    const dx = van.x - this.x, dz = van.z - this.z, d = Math.hypot(dx, dz);
    this.group.visible = d < 170;
    const near = d < 120;
    if (!near) this.cowTail?.cancel();
    if (this.herded) {
      if (near && dt > 0) {
        const walked = herdWalkDt === dt && this.state === 'walk';
        this.updatePose(dt, walked ? this.col.vx ?? 0 : 0, walked ? this.col.vz ?? 0 : 0);
      }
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
    const vspeed = Math.hypot(van.vx, van.vz);
    const closing = d > 0.1 ? -(van.vx * dx + van.vz * dz) / d : 0;
    if (dt <= 0) { this.sync(); return; }
    const dogOrGoose = this.kind === 'dog' || this.kind === 'goose';
    const startled = !dogOrGoose && closing > 4 && vspeed > 3.5 && d < (this.kind === 'hen' ? 5 : 22);
    if (dogOrGoose) {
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

    const oldX = this.x, oldZ = this.z;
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
        else if (this.timer < 0 && this.kind === 'goose' && Math.random() < 0.55) this.peck();
        else if (this.timer < 0) {
          const feed = CLIPS[this.kind]?.feed;
          const clip = feed && this.tpl.clips[feed];
          if (!this.feeding && feed && clip) {
            this.feeding = true;
            this.timer = Math.max(3, clip.duration + 0.3);
            this.play(feed, 0);
            break;
          }
          // drift to somewhere near home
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
          this.state = 'run'; this.timer = 9 / SPEED[this.kind][1] + 1;
        } else if (closing > 7 && d < 14) this.scare(van, d);
        break;
      }
    }
    this.sync();
    if (near) {
      const walked = this.cowTail && this.state === 'walk';
      this.updatePose(dt, walked ? (this.x - oldX) / dt : 0, walked ? (this.z - oldZ) / dt : 0);
    }
  }

  private updatePose(dt: number, vx: number, vz: number): void {
    const tail = this.cowTail;
    // Ignore discontinuities larger than the game's normal, capped simulation step.
    const continuous = dt <= 0.25;
    if (continuous) tail?.restore();
    else tail?.cancel();
    this.mixer.update(dt);
    if (!continuous || !tail?.update(dt, vx !== 0 || vz !== 0) || !this.onCowPat) return;

    const point = tail.releasePoint(this.group);
    const parent = this.group.parent;
    if (parent) {
      const velocity = new THREE.Vector3(vx, 0, vz).applyMatrix3(new THREE.Matrix3().setFromMatrix4(parent.matrixWorld));
      vx = velocity.x; vz = velocity.z;
    }
    this.onCowPat(point, vx, vz);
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
    const x = this.x + px * sgn * (10 + Math.random() * 5);
    const z = this.z + pz * sgn * (10 + Math.random() * 5);
    if (this.kind === 'hen' || this.penned) this.targetWithinHome(x, z, this.leash);
    else { this.tx = x; this.tz = z; }
    this.state = 'run';
    this.timer = this.kind === 'cow' ? Math.hypot(this.tx - this.x, this.tz - this.z) / SPEED.cow[1] + 1 : d < 10 ? 4 : 3;
    this.blocker = false;
  }

  /** Walk to a new grazing spot chosen by the herder. */
  lead(x: number, z: number): void {
    if (this.down) return;
    this.tx = x; this.tz = z;
    this.home.set(x, 0, z);
    this.state = 'walk';
    this.blocker = false;
  }

  /** The village herd walks its stockman's route instead of picking its own targets. */
  joinHerd(): void {
    this.herded = true;
  }

  /** Follow a checked point on the herd's route at walking pace. */
  walkWithHerd(dt: number, x: number, z: number, feeding = false): void {
    this.herdWalkDt = 0;
    if (this.state === 'down') return;
    const dx = x - this.x, dz = z - this.z;
    const speed = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
    this.col.vx = dt > 0 ? dx / dt : 0;
    this.col.vz = dt > 0 ? dz / dt : 0;
    if (speed > 0.025) {
      // The herd supplies collision-checked positions, so its gait faces the actual segment.
      if (this.kind === 'cow') this.yaw = Math.atan2(dx, dz);
      else this.face(dt, dx, dz, 5);
      this.state = 'walk';
      this.playGait(dt, speed, false);
      if (this.cowTail) {
        // Permit route-step variation, but discard snaps to distant points.
        if (speed <= SPEED.cow[0] * 1.25) this.herdWalkDt = dt;
        else this.cowTail.cancel();
      }
    } else {
      this.state = 'graze';
      if (feeding) this.play('Graze', this.gaitPhase);
      else this.idle();
    }
    if (dx || dz) {
      if (dt <= 0) this.cowTail?.cancel();
      this.x = x; this.z = z; this.sync();
    }
  }

  resetHerd(x: number, z: number, yaw: number): void {
    this.state = 'graze';
    this.yaw = yaw;
    this.col.vx = this.col.vz = 0;
    this.idle();
    this.setPosition(x, z);
  }

  /** Stand in the track until hooted away. */
  block(): void { this.state = 'block'; this.blocker = true; this.timer = 0; this.idle(); }

  get down(): boolean { return this.state === 'down'; }
  setPosition(x: number, z: number): void {
    this.herdWalkDt = 0;
    this.cowTail?.cancel();
    this.x = x; this.z = z;
    this.home.set(x, 0, z);
    this.sync();
  }
  get position(): THREE.Vector3 { return _a.set(this.x, 0, this.z); }
}
