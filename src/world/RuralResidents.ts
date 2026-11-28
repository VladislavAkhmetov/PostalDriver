import * as THREE from 'three';
import { clamp, mulberry32, smoothstep } from '../core/math';
import { Animal } from './Animals';
import { BarrowGrip } from './BarrowGrip';
import { feedStorage, feedTrough, hayPile } from './FarmFeed';
import { makeMilkingLantern } from './MilkingLantern';
import type { Road } from './Ground';
import { HORSE_DAY, HORSE_EVENING } from './HorseErrands';
import type { Place } from './Props';
import { ResidentModel } from './ResidentModel';
import type { World } from './World';

type Point = { x: number; z: number };
type Phase = 'morning' | 'day' | 'evening' | 'night';
type Kind = 'woman' | 'granny' | 'boy' | 'water-carrier' | 'barrow';
type Clip = 'Idle' | 'Walk' | 'Run' | 'Sit' | 'Push' | 'Milk';
type Leg = { track: Track; clip: Clip; speed: number; heading?: (progress: number) => number }
  | { at: Point; yaw: number; clip: Clip; seconds: number; talk?: boolean };

const VIEW = 110;
const WARM_VIEW = 125;
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
const facing = (a: Point, b: Point) => Math.atan2(b.x - a.x, b.z - a.z);
const deltaAngle = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const offset = (p: Point, yaw: number, x: number, z: number): Point => ({
  x: p.x + Math.cos(yaw) * x + Math.sin(yaw) * z,
  z: p.z - Math.sin(yaw) * x + Math.cos(yaw) * z,
});

function roadside(road: Road, s: number, lat: number): Point {
  const f = road.frame(s);
  return { x: f.x + f.rx * lat, z: f.z + f.rz * lat };
}

class Track {
  readonly length: number;
  private readonly along = [0];

  constructor(readonly points: Point[]) {
    for (let i = 1; i < points.length; i++) this.along.push(this.along[i - 1] + distance(points[i - 1], points[i]));
    this.length = this.along[this.along.length - 1];
  }

  at(metres: number, p: Point): void {
    const m = clamp(metres, 0, this.length);
    let lo = 0, hi = this.along.length - 1;
    while (hi - lo > 1) {
      const mid = (hi + lo) >> 1;
      if (this.along[mid] <= m) lo = mid; else hi = mid;
    }
    const a = this.points[lo], b = this.points[hi];
    const t = (m - this.along[lo]) / (this.along[hi] - this.along[lo] || 1);
    p.x = a.x + (b.x - a.x) * t;
    p.z = a.z + (b.z - a.z) * t;
  }

  reverse(): Track { return new Track(this.points.slice().reverse()); }
}

const move = (track: Track, speed: number, clip: Clip = 'Walk', heading?: (progress: number) => number): Leg =>
  ({ track, speed, clip, heading });
const rest = (at: Point, yaw: number, seconds: number, clip: Clip = 'Idle', talk = false): Leg => ({ at, yaw, seconds, clip, talk });

class Routine {
  readonly length: number;
  readonly at = { x: 0, z: 0 };
  private readonly ahead = { x: 0, z: 0 };
  private readonly behind = { x: 0, z: 0 };
  yaw = 0;
  metres = 0;
  clip: Clip = 'Idle';
  talk = false;

  constructor(private readonly legs: Leg[]) {
    this.length = legs.reduce((t, leg) => t + this.duration(leg), 0);
  }

  private duration(leg: Leg): number { return 'track' in leg ? leg.track.length / leg.speed : leg.seconds; }

  sample(seconds: number, loop = true): void {
    let t = loop ? ((seconds % this.length) + this.length) % this.length : clamp(seconds, 0, this.length);
    this.talk = false;
    this.metres = 0;
    for (const [i, leg] of this.legs.entries()) {
      const secondsInLeg = this.duration(leg);
      if (t >= secondsInLeg && i < this.legs.length - 1) {
        t -= secondsInLeg;
        if ('track' in leg) this.metres += leg.track.length;
        continue;
      }
      this.clip = leg.clip;
      if ('track' in leg) {
        const d = t * leg.speed;
        this.metres += d;
        leg.track.at(d, this.at);
        leg.track.at(d - 0.24, this.behind);
        leg.track.at(d + 0.24, this.ahead);
        this.yaw = leg.heading?.(d / leg.track.length) ?? facing(this.behind, this.ahead);
      } else {
        this.at.x = leg.at.x;
        this.at.z = leg.at.z;
        this.yaw = leg.yaw;
        this.talk = !!leg.talk;
      }
      break;
    }
  }
}

class Actor {
  readonly model: ResidentModel;
  readonly group: THREE.Group;
  private clip?: Clip;
  private phaseSeeded = false;
  private poseDebt = 0;
  private shown = false;

  constructor(group: THREE.Group, kind: Kind, name: string, private readonly offsetSeconds = 0, tint = 0) {
    this.model = new ResidentModel(kind, tint);
    this.group = this.model.group;
    this.group.name = name;
    this.group.visible = false;
    group.add(this.group);
  }

  hide(): void {
    this.group.visible = this.shown = false;
    this.poseDebt = 0;
  }

  draw(at: Point, y: number, yaw: number, clip: Clip, dt: number, range: number, seek = false): boolean {
    if (range > WARM_VIEW) { this.hide(); return false; }
    const g = this.group;
    g.position.set(at.x, y, at.z);
    const angle = deltaAngle(g.rotation.y, yaw);
    g.rotation.y = seek || !this.shown ? yaw : g.rotation.y + clamp(angle, -dt * 5, dt * 5);
    if (clip !== this.clip) {
      this.model.play(clip);
      this.clip = clip;
    }
    g.visible = this.shown = range <= VIEW;
    this.poseDebt = g.visible ? this.poseDebt + dt : 0;
    if (!g.visible || (range > 48 && this.poseDebt < 0.12 && g.children.length)) {
      if (!g.children.length) this.model.update(0);
      return false;
    }
    if (!this.phaseSeeded && g.children.length) {
      this.poseDebt += this.offsetSeconds;
      this.phaseSeeded = true;
    }
    this.model.update(this.poseDebt);
    this.poseDebt = 0;
    return true;
  }
}

function between(a: Point, b: Point, t: number): Point {
  return { x: THREE.MathUtils.lerp(a.x, b.x, t), z: THREE.MathUtils.lerp(a.z, b.z, t) };
}

/** Round corners inside the same checked corridor. Keep the exact endpoints for stops and reversals. */
function track(points: Point[], clear: (a: Point, b: Point) => boolean, radius = 0.8): Track {
  const smoothed = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], p = points[i], b = points[i + 1];
    const near = between(p, a, Math.min(0.45, radius / distance(p, a)));
    const far = between(p, b, Math.min(0.45, radius / distance(p, b)));
    const rounded = [near];
    for (const t of [0.25, 0.5, 0.75, 1]) rounded.push(between(between(near, p, t), between(p, far, t), t));
    if (rounded.every((q, j) => !j || clear(rounded[j - 1], q))) smoothed.push(...rounded);
    else smoothed.push(p);
  }
  smoothed.push(points[points.length - 1]);
  return new Track(smoothed);
}

interface Standing {
  at: Point;
  yaw: number;
  actor: Actor;
  offset: number;
}

interface BenchGroup { seat: Place; actors: (Standing & { lift: number })[]; phase: number }
interface Pair { people: Standing[]; phase: number }
interface NyuraFrame {
  camera: THREE.PerspectiveCamera;
  departure: 'lesson' | 'morning' | 'sandbox' | null;
  horn: boolean;
  badWeather: boolean;
  day?: number;
}
interface Nyura {
  actor: Actor;
  path: Track;
  yard: number;
  roadYaw: number;
  towardTown: Point;
  cover: THREE.Mesh[];
  metres: number;
  inside: boolean;
  greeted: boolean;
  leaveGateAt: number;
  passed: boolean;
  departure: NyuraFrame['departure'];
  hornWas: boolean;
  wave: number;
}
interface BarrowTeam {
  woman: Actor;
  cart: Actor;
  cartRig?: CartRig;
  handGrip?: BarrowGrip;
}

interface Farm extends BarrowTeam {
  neighbour: Actor;
  cow?: Animal;
  cowAt: Point;
  cowYaw: number;
  rest: Point;
  park: Point;
  parkYaw: number;
  trip: Routine;
  unloadAt: number;
  yard: Routine;
  settle: Routine;
  milkingTools: THREE.Group;
  storage: THREE.Group;
  trough: THREE.Group;
  load: THREE.Group;
  deposited: THREE.Group;
}

interface StreetBarrow extends BarrowTeam {
  route: Routine;
  cycle: number;
  departure: number;
}

interface CartPose { axle: Point; yaw: number; pitch: number; grip: boolean }

const STREET_PERIOD = 360;
const BARROW_AXLE_LEAD = 1.135;
const BARROW_PITCH = 0.33;
const BARROW_MARGIN = 0.44;
const UNLOAD_SECONDS = 6;
const UNLOAD_STEP_BACK = 0.13;
const PARK_SECONDS = 0.65;
// 29 May, the maternity case in Cases.ts.
const MATERNITY_DAY = 8;

function feedingTime(day: number): number {
  if (day === 0) return HORSE_DAY;
  return day % 3 === 1 ? HORSE_DAY + 42 + day % 4 * 12 : Infinity;
}

// Capsule enclosing the pusher and the pitched author's cart, measured from the wheel axle.
function barrowFootprint(axle: Point, yaw: number, stepBack = 0): [Point, Point] {
  return [offset(axle, yaw, 0, -1.36 - stepBack), offset(axle, yaw, 0, 0.55)];
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const x = b.x - a.x, z = b.z - a.z;
  const t = clamp(((p.x - a.x) * x + (p.z - a.z) * z) / (x * x + z * z), 0, 1);
  return distance(p, between(a, b, t));
}

const hands = ['Left', 'Right'] as const;
const UP = new THREE.Vector3(0, 1, 0);
const wShoulder = new THREE.Vector3(), wElbow = new THREE.Vector3(), wWrist = new THREE.Vector3();
const elbow = new THREE.Vector3(), wrist = new THREE.Vector3();
const axis = new THREE.Vector3(), pole = new THREE.Vector3(), boneOrigin = new THREE.Vector3();
const aimFrom = new THREE.Vector3(), aimTo = new THREE.Vector3();
const swing = new THREE.Quaternion(), parentWorld = new THREE.Quaternion(), parentInverse = new THREE.Quaternion();

function aimBone(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3): void {
  if (!bone.parent) return;
  bone.getWorldPosition(boneOrigin);
  swing.setFromUnitVectors(aimFrom.subVectors(from, boneOrigin).normalize(), aimTo.subVectors(to, boneOrigin).normalize());
  bone.parent.getWorldQuaternion(parentWorld);
  bone.quaternion.premultiply(parentInverse.copy(parentWorld).invert().multiply(swing).multiply(parentWorld));
  bone.updateWorldMatrix(false, true);
}

/** Keep the authored elbow bend while bringing the hand to a physical contact point. */
function reach(actor: Actor, side: typeof hands[number], target: THREE.Vector3): void {
  const model = actor.model, upper = model.bone(`${side}Arm`), lower = model.bone(`${side}ForeArm`), hand = model.bone(`${side}Hand`);
  if (!upper || !lower || !hand) return;
  placeLimb(upper, lower, hand, target);
}

function placeLimb(
  upper: THREE.Object3D, lower: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3, elbowDirection?: THREE.Vector3,
): void {
  upper.getWorldPosition(wShoulder);
  lower.getWorldPosition(wElbow);
  hand.getWorldPosition(wWrist);
  const a = wElbow.distanceTo(wShoulder), b = wWrist.distanceTo(wElbow);
  axis.subVectors(target, wShoulder);
  if (a < 0.01 || b < 0.01 || axis.lengthSq() < 1e-6) return;
  const d = clamp(axis.length(), Math.abs(a - b) + 0.001, a + b - 0.001);
  axis.normalize();
  // The grip supplies its own bend hint to align the forearm with the palm.
  if (elbowDirection) pole.copy(elbowDirection);
  else pole.subVectors(wElbow, wShoulder);
  pole.addScaledVector(axis, -pole.dot(axis));
  if (pole.lengthSq() < 1e-6) pole.copy(UP).negate().addScaledVector(axis, axis.y);
  pole.normalize();
  const along = (a * a + d * d - b * b) / (2 * d);
  elbow.copy(wShoulder).addScaledVector(axis, along).addScaledVector(pole, Math.sqrt(Math.max(0, a * a - along * along)));
  wrist.copy(wShoulder).addScaledVector(axis, d);
  aimBone(upper, wElbow, elbow);
  hand.getWorldPosition(wWrist);
  aimBone(lower, wWrist, wrist);
}

const shoe = new THREE.Vector3();
const shoeRotation = new THREE.Quaternion();

/** Retain the talking animation above the seat and put the soles down on the individual slopes. */
function plantSeatedFeet(actor: Actor, lift: number, seatY: number, ground: World['ground']): void {
  const model = actor.model;
  for (const side of hands) {
    const upper = model.bone(`${side}UpLeg`), lower = model.bone(`${side}Leg`), foot = model.bone(`${side}Foot`);
    if (!upper || !lower || !foot?.parent) continue;
    foot.getWorldQuaternion(shoeRotation);
    foot.getWorldPosition(shoe);
    shoe.y += clamp(ground.height(shoe.x, shoe.z) - seatY, -0.09, 0.09) - lift;
    placeLimb(upper, lower, foot, shoe);
    foot.parent.getWorldQuaternion(parentWorld);
    foot.quaternion.copy(parentWorld.invert().multiply(shoeRotation));
  }
}

interface CartRig {
  wheel: THREE.Object3D;
  axle: THREE.Vector3;
  radius: number;
  base: THREE.Quaternion;
  previousAxle: THREE.Vector3;
  previousMetres: number;
  travelled: number;
}
const cartRotation = new THREE.Quaternion(), roll = new THREE.Quaternion();
const cartAxis = new THREE.Vector3(1, 0, 0);
const wheelWorld = new THREE.Vector3(), axleOffset = new THREE.Vector3();
const udderPoint = new THREE.Vector3();
const loadPosition = new THREE.Vector3();
const feedPosition = new THREE.Vector3();
const NYURA_WAVE = 2.4;
const nyuraAt = { x: 0, z: 0 }, nyuraAhead = { x: 0, z: 0 }, nyuraBehind = { x: 0, z: 0 };
const nyuraEye = new THREE.Vector3(), nyuraSight = new THREE.Vector3(), nyuraPalm = new THREE.Vector3(), nyuraWrist = new THREE.Vector3();
const nyuraRay = new THREE.Raycaster();

function milkingTools(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'urmanly-milking-stool-and-pail';
  group.visible = false;
  const wood = new THREE.MeshLambertMaterial({ color: 0x766046 });
  const metal = new THREE.MeshLambertMaterial({ color: 0x92958d, side: THREE.DoubleSide });
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.151, 0.151, 0.034, 8), wood);
  seat.position.set(0, 0.218, 0.04);
  group.add(seat);
  for (const a of [0, Math.PI * 2 / 3, Math.PI * 4 / 3]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.023, 0.215, 5), wood);
    leg.position.set(Math.cos(a) * 0.114, 0.107, 0.04 + Math.sin(a) * 0.114);
    group.add(leg);
  }
  const pail = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.102, 0.20, 12, 1, true), metal);
  pail.position.set(0, 0.104, 0.69);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.103, 0.103, 0.014, 12), metal);
  base.position.set(0, 0.014, 0.69);
  const lantern = makeMilkingLantern();
  lantern.position.set(0.73, 0, 0.15);
  group.add(pail, base, lantern);
  return group;
}

function cartRig(g: THREE.Group): CartRig | undefined {
  const wheel = g.getObjectByName('Wheel');
  if (!wheel) return;
  g.updateWorldMatrix(true, true);
  const axle = g.worldToLocal(wheel.getWorldPosition(new THREE.Vector3()));
  // The standing GLB is level, with the wheel already touching the ground.
  return {
    wheel, axle, radius: Math.max(0.07, axle.y), base: wheel.quaternion.clone(),
    previousAxle: new THREE.Vector3(), previousMetres: NaN, travelled: 0,
  };
}

export class RuralResidents {
  private readonly group = new THREE.Group();
  private readonly carrier?: { actor: Actor; route: Routine };
  private readonly nyura?: Nyura;
  private readonly boy?: { actor: Actor; route: Routine; delay: number };
  private readonly farm?: Farm;
  private readonly streetBarrow?: StreetBarrow;
  private readonly benches: BenchGroup[] = [];
  private readonly pairs: Pair[] = [];
  private readonly observer = { x: 0, z: 0, vx: 0, vz: 0, honk: false };
  private lastTime = NaN;
  private lastPhase?: Phase;
  private lastDay?: number;
  private speaking = false;
  private elderRestYaw = 0;

  constructor(private readonly world: World) {
    this.group.name = 'rural-residents';
    world.group.add(this.group);
    const g = world.ground;
    // Ground uses a fixed cartographic seed. This passive layout uses its own stream, with no draws from World.
    const r = mulberry32((Math.round(g.main.length * 100) ^ 370069) >>> 0);
    this.carrier = this.buildCarrier();
    this.nyura = this.buildNyura();
    this.farm = this.buildFarm();
    this.streetBarrow = this.buildStreetBarrow();
    this.boy = this.buildBoy(r);
    this.buildGatherings(r);
  }

  private clear(a: Point, b: Point, margin: number, benches = false): boolean {
    const mid = between(a, b, 0.5), length = distance(a, b);
    const colliders = this.world.colliders.query(mid.x, mid.z, length * 0.5 + margin);
    const steps = Math.max(1, Math.ceil(length / 0.25));
    for (let i = 0; i <= steps; i++) {
      const p = between(a, b, i / steps);
      for (const c of colliders) {
        const x = p.x - c.x, z = p.z - c.z;
        if (Math.abs(x) > c.r + margin || Math.abs(z) > c.r + margin) continue;
        if (c.box) {
          const co = Math.cos(c.rot), si = Math.sin(c.rot);
          const dx = Math.max(0, Math.abs(x * co - z * si) - c.hw);
          const dz = Math.max(0, Math.abs(x * si + z * co) - c.hd);
          if (dx * dx + dz * dz < margin * margin) return false;
        } else if (Math.hypot(x, z) < c.r + margin) return false;
      }
      if (benches) for (const seat of this.world.benches) {
        const x = p.x - seat.x, z = p.z - seat.z;
        if (Math.abs(x) > 1.5 || Math.abs(z) > 1.5) continue;
        const co = Math.cos(seat.rot), si = Math.sin(seat.rot);
        if (Math.abs(x * co - z * si) < 0.9 + margin && Math.abs(x * si + z * co) < 0.2 + margin) return false;
      }
    }
    return true;
  }

  /** Route the verge in road station order, preferring the shoulder. Check every edge against the built World. */
  private verge(road: Road, fromS: number, toS: number, from: Point, to: Point, side: number): Point[] {
    type Step = { point: Point; cost: number; prev?: Step };
    let nodes: Step[] = [{ point: from, cost: 0 }];
    const length = Math.abs(toS - fromS), n = Math.ceil(length / 2);
    for (let i = 1; i <= n; i++) {
      const s = THREE.MathUtils.lerp(fromS, toS, i / n);
      const half = road.zoneAt(s).width / 2;
      const options = i === n ? [to] : [1.1, 1.65, 0.6, 2.2, 2.75, 0.08, -0.45].map(l => roadside(road, s, side * (half + l)));
      const next: Step[] = [];
      for (const [j, point] of options.entries()) {
        let best: Step | undefined;
        for (const prev of nodes) {
          const cost = prev.cost + distance(prev.point, point) + j * 0.15;
          if ((!best || cost < best.cost) && this.clear(prev.point, point, 0.34, true)) best = { point, cost, prev };
        }
        if (best) next.push(best);
      }
      if (!next.length) return [];
      nodes = next;
    }
    const path: Point[] = [];
    for (let node: Step | undefined = nodes[0]; node; node = node.prev) path.push(node.point);
    return path.reverse();
  }

  private buildCarrier(): RuralResidents['carrier'] {
    const w = this.world, g = w.ground, road = g.homeRoad;
    const house = w.villageHomes.find(h => h.id === 'mityai');
    if (!house) return;
    const wellS = g.homeMarks.village + 104;
    const half = road.zoneAt(wellS).width / 2;
    const well = roadside(road, wellS, half + 3);
    const wellStop = roadside(road, wellS + 1.35, half + 2.7);
    // At the true gate of the house. The courtyard beyond is occupied by Mityai's sidecar.
    const door = roadside(road, house.s + 0.9, house.side * (half + 4.33));
    const doorVerge = roadside(road, house.s + 1.3, house.side * (half + 1.58));
    const end = road.length - 5;
    const turn = roadside(road, end, half + 1.05);
    const familyGate = w.yardPoint(-1.05, 11.1);
    const approach = [w.yardPoint(-1.05, 14.2), familyGate, w.yardPoint(-1.58, 7.1), w.yardPoint(-1.70, 3.0)];
    const talker = w.home.person.group.position;
    const talk = w.yardPoint(-2.85, 0.7);
    const clear = (a: Point, b: Point) => this.clear(a, b, 0.34, true);
    const toWell = this.verge(road, house.s + 1.3, wellS + 1.35, doorVerge, wellStop, house.side);
    const toFamily = this.verge(road, house.s + 1.3, end, doorVerge, turn, house.side);
    const wellPoints = [door, ...toWell];
    const familyPoints = [door, ...toFamily, ...approach, talk];
    if (!toWell.length || !toFamily.length || ![wellPoints, familyPoints].every(points => points.every((p, i) => !i || clear(points[i - 1], p)))) return;
    const wellTrack = track(wellPoints, clear), familyTrack = track(familyPoints, clear);
    const doorYaw = facing(doorVerge, door);
    const route = new Routine([
      rest(talk, facing(talk, talker), 23, 'Idle', true), move(familyTrack.reverse(), 1.02),
      rest(door, doorYaw, 12), move(wellTrack, 1.05),
      rest(wellStop, facing(wellStop, well), 19), move(wellTrack.reverse(), 0.98),
      rest(door, doorYaw, 24), move(familyTrack, 1.04),
    ]);
    return { actor: new Actor(this.group, 'water-carrier', 'urmanly-water-carrier'), route };
  }

  private buildNyura(): Nyura | undefined {
    const road = this.world.ground.homeRoad;
    const home = this.world.villageHomes.find(h => h.id === 'mityai');
    if (!home) return;
    const f = road.frame(home.s), fence = road.zoneAt(home.s).width / 2 + 4.6;
    const at = (along: number, depth: number) => ({
      x: f.x + f.tx * along + f.rx * home.side * (fence + depth),
      z: f.z + f.tz * along + f.rz * home.side * (fence + depth),
    });
    const gate = at(-1.35, -0.75), insideGate = at(-1.35, 0.9), yard = at(0.7, 7);
    const shelter = at(-5.3, 10.63);
    const rear = [yard, at(0.48, 9.9), at(-0.52, 10.55), shelter];
    const clear = (a: Point, b: Point) => this.clear(a, b, 0.34, true);
    const clearPath = (points: Point[]) => points.every((b, i) => !i || clear(points[i - 1], b));
    // Leave the carrier's stopping point and the driveway centre clear.
    const front = [
      [gate, insideGate, at(0.7, 2.6), yard],
      [gate, insideGate, at(1.75, 0.9), at(1.75, 3.9), yard],
      [gate, insideGate, at(1.57, 2.65), at(3.7, 2.9), at(3.7, 6.75), yard],
    ].find(clearPath);
    if (!front || !clearPath(rear)) return;
    const toYard = track(front, clear, 0.45);
    const toShelter = track(rear, clear, 0.45);
    const cover = (this.world.group.getObjectByName('static')?.children ?? []).filter((object): object is THREE.Mesh => {
      if (!(object instanceof THREE.Mesh) || !/^static:(logs|boards|concrete|metalRoof|slate)@/.test(object.name)) return false;
      const bounds = object.geometry.boundingSphere;
      return !!bounds && distance(bounds.center, shelter) < bounds.radius + 18;
    });
    return {
      actor: new Actor(this.group, 'granny', 'urmanly-nyura', 0, 2),
      path: new Track([...toYard.points, ...toShelter.points.slice(1)]), yard: toYard.length,
      roadYaw: facing(gate, roadside(road, home.s + 10, 0)), towardTown: { x: -f.tx, z: -f.tz },
      cover, metres: NaN, inside: false, greeted: false, leaveGateAt: 0, passed: false, departure: null, hornWas: false, wave: 0,
    };
  }

  private buildBoy(r: () => number): RuralResidents['boy'] {
    const g = this.world.ground, road = g.homeRoad, springS = g.homeMarks.village + 14;
    const half = road.zoneAt(springS).width / 2;
    const spring = roadside(road, springS, -(half + 8.5));
    const flock = this.world.fauna.filter(a => a.kind === 'goose' && distance(a, spring) < 16);
    if (!flock.length) return;
    const center = {
      x: flock.reduce((sum, goose) => sum + goose.x, 0) / flock.length,
      z: flock.reduce((sum, goose) => sum + goose.z, 0) / flock.length,
    };
    const clear = (a: Point, b: Point) => this.clear(a, b, 0.38, true);
    const at = (ds: number, verge: number) => roadside(road, springS + ds, -(half + verge));
    for (const shift of [0, -2, 2, -4, 4]) {
      const seat = at(shift - 2, 3.8);
      const a = at(shift - 8, 2.3), b = at(shift + 1, 1.32), c = at(shift + 9, 1.85);
      if (!clear(seat, a) || !clear(a, b) || !clear(b, c) || !clear(c, seat)) continue;
      const route = new Routine([
        rest(seat, facing(seat, center), 17 + r() * 8, 'Sit'),
        move(new Track([seat, a]), 0.88),
        rest(a, facing(a, b), 2),
        move(track([a, b, c], clear), 2.45, 'Run'),
        rest(c, facing(c, center), 3.5),
        move(track([c, b, seat], clear), 0.99),
      ]);
      return { actor: new Actor(this.group, 'boy', 'urmanly-boy-by-the-spring', 0, Math.floor(r() * 4)), route, delay: r() * 5 };
    }
    return undefined;
  }

  private buildFarm(): Farm | undefined {
    const g = this.world.ground, road = g.homeRoad;
    const house = this.world.villageHomes.find(h => h.id === 'rinat');
    if (!house) return;
    const edge = road.zoneAt(house.s).width / 2 + 4.6;
    const frame = road.frame(house.s);
    const clear = (a: Point, b: Point) => this.clear(a, b, BARROW_MARGIN);
    const walkClear = (a: Point, b: Point) => this.clear(a, b, 0.37);
    for (const sign of [-1, 1]) {
      for (const shift of [0, 0.65, -0.65, 1.3, -1.3]) {
        // The cot stays at the open gate. Use the clear side of the house behind it.
        const p = (ds: number, depth: number) => ({
          x: frame.x + frame.tx * sign * ds + frame.rx * house.side * (edge + depth + shift),
          z: frame.z + frame.tz * sign * ds + frame.rz * house.side * (edge + depth + shift),
        });
        // Turn the stall towards the street so the moving hands and pail show in profile.
        const stallAngle = -0.86;
        const cowAt = p(3.85, 4.75), seat = p(4.34, 3.89);
        const cowYaw = facing(p(4, 4.75), p(2, 4.75)) + stallAngle;
        const milk = offset(cowAt, stallAngle, seat.x - cowAt.x, seat.z - cowAt.z);
        const milkYaw = facing(seat, p(4.34, 4.75)) + stallAngle;
        const park = p(3.9, 8.9), unloading = p(2.05, 3.85);
        const loading = p(3.9, 10.45), feeding = p(2.95, 3.55);
        const parkYaw = facing(park, p(2.05, 8.9));
        const restAt = offset(park, parkYaw, 0, -BARROW_AXLE_LEAD);
        const outbound = track([park, p(2.05, 8.9), unloading], clear, 1.25);
        const inbound = track([unloading, p(2.05, 2.2), p(6.55, 2.2), p(6.55, 8.9), park], clear, 1.35);
        const unloadAt = outbound.length / 0.72;
        const trip = new Routine([
          move(outbound, 0.72, 'Push'), rest(unloading, facing(p(2.05, 4.85), unloading), UNLOAD_SECONDS),
          move(inbound, 0.75, 'Push'),
        ]);
        let fits = this.clear(cowAt, cowAt, 1.05) && this.clear(loading, loading, 0.63) && this.clear(feeding, feeding, 0.47);
        const samples = Math.ceil(trip.length / 0.1);
        for (let i = 0; i <= samples && fits; i++) {
          trip.sample(trip.length * i / samples, false);
          const [rear, front] = barrowFootprint(trip.at, trip.yaw, trip.clip === 'Idle' ? UNLOAD_STEP_BACK : 0);
          fits = clear(rear, front) && distanceToSegment(cowAt, rear, front) >= 1.39
            && distanceToSegment(feeding, rear, front) >= 0.74
            && distanceToSegment(loading, rear, front) >= 0.79;
        }
        const walkToCow = [restAt, p(5.9, 6.95), p(5.7, 5), p(5.55, 4.25), milk];
        if (!fits || !walkToCow.every((q, i) => !i || walkClear(walkToCow[i - 1], q))) continue;
        const checkAt = walkToCow[2];
        const checkYard = track(walkToCow.slice(0, 3), walkClear, 0.55);
        const yard = new Routine([
          move(checkYard, 0.86), rest(checkAt, facing(checkAt, cowAt), 32),
          move(checkYard.reverse(), 0.86), rest(restAt, parkYaw, 1),
        ]);
        const settle = new Routine([
          move(track(walkToCow, walkClear, 0.45), 0.88),
          rest(milk, milkYaw, 1, 'Milk'),
        ]);
        const tools = milkingTools();
        const storage = feedStorage(), trough = feedTrough();
        for (const [prop, at, yaw] of [[tools, milk, milkYaw], [storage, loading, parkYaw], [trough, feeding, cowYaw]] as const) {
          prop.position.set(at.x, g.height(at.x, at.z), at.z);
          prop.rotation.y = yaw;
          this.group.add(prop);
        }
        const load = hayPile('urmanly-farm-barrow-hay');
        load.visible = false;
        this.group.add(load);
        const deposited = hayPile('urmanly-farm-deposited-hay');
        deposited.position.y = 0.18;
        deposited.visible = false;
        trough.add(deposited);
        return {
          woman: new Actor(this.group, 'woman', 'urmanly-farm-woman'),
          neighbour: new Actor(this.group, 'woman', 'urmanly-farm-neighbour', 0, 1),
          cart: new Actor(this.group, 'barrow', 'urmanly-farm-wheelbarrow'),
          cowAt, cowYaw, rest: restAt, park, parkYaw, trip, unloadAt, yard, settle,
          milkingTools: tools, storage, trough, load, deposited,
        };
      }
    }
    return undefined;
  }

  private buildStreetBarrow(): StreetBarrow | undefined {
    const { ground, people } = this.world, road = ground.homeRoad;
    const house = this.world.villageHomes.find(h => h.id === 'mityai');
    if (!house) return;
    const { s, side } = house;
    const at = (station: number, verge: number) => roadside(road, station, side * (road.zoneAt(station).width / 2 + verge));
    const fits = (axle: Point, yaw: number) => {
      const [rear, front] = barrowFootprint(axle, yaw);
      return [rear, axle, front].every(p => {
        const hit = ground.nearestRoad(p.x, p.z, 16, road);
        return hit && side * hit.lat >= road.zoneAt(hit.s).width / 2 + BARROW_MARGIN + 0.06;
      }) && this.clear(rear, front, BARROW_MARGIN, true)
        && people.every(p => distanceToSegment(p.group.position, rear, front) >= BARROW_MARGIN + 0.32);
    };
    const safe = (route: Routine) => {
      const samples = Math.ceil(route.length / 0.12);
      for (let i = 0; i <= samples; i++) {
        route.sample(route.length * i / samples, false);
        if (!fits(route.at, route.yaw)) return false;
      }
      return true;
    };

    // The sidecar blocks the straight approach. Go around its street-facing end, then through the open gate.
    const gateLane = 1.55, outwardLane = 1.4, returnLane = 2.9;
    const control = (station: number, verge: number) => {
      const { x, z } = at(station, verge);
      return new THREE.Vector2(x, z);
    };
    for (const crossDepth of [2.97, 3.03, 2.91]) {
      const depth = (along: number, inward: number) => at(s + along, 4.6 + inward);
      const bypass = Array.from({ length: 25 }, (_, i) => {
        const t = i * Math.PI / 48;
        return depth(3.70 + 1.2 * Math.cos(t), crossDepth + 1.2 * (1 - Math.sin(t)));
      });
      const aroundLeaf = Array.from({ length: 25 }, (_, i) => {
        const t = i * Math.PI / 48;
        return depth(2.56 - 1.68 * Math.sin(t), crossDepth - 1.68 * (1 - Math.cos(t)));
      });
      const gateS = s + 0.88, vergeS = gateS + 1.5;
      const mouth = new THREE.CubicBezierCurve(
        control(gateS, 2.9), control(gateS, 2.06), control(gateS + 0.6, gateLane), control(vergeS, gateLane),
      );
      const yard = depth(4.90, 5.8);
      const approach = [yard, ...bypass, ...aroundLeaf, ...mouth.getPoints(32).map(({ x, y: z }) => ({ x, z }))];
      const gateTrack = new Track(approach);
      if (!safe(new Routine([move(gateTrack, 0.8), move(gateTrack.reverse(), 0.8)]))) continue;

      for (const reach of [46, 42, 38, 34]) {
        const targetS = s + reach;
        if (targetS > road.length - 12) continue;
        const verge = (lane: number, transitionStart: number, transitionEnd: number) => {
          const count = Math.ceil(targetS - vergeS);
          return Array.from({ length: count }, (_, i) => {
            const station = THREE.MathUtils.lerp(vergeS, targetS, (i + 1) / count);
            const blend = THREE.MathUtils.smoothstep(station - s, transitionStart, transitionEnd);
            return at(station, THREE.MathUtils.lerp(gateLane, lane, blend));
          });
        };
        const outward = new Track([...approach, ...verge(outwardLane, 8, 19)]);
        const inbound = new Track([...approach, ...verge(returnLane, 16, 30)]).reverse();
        const f = road.frame(targetS), middle = at(targetS, (outwardLane + returnLane) / 2);
        const radius = (returnLane - outwardLane) / 2;
        const arc = new Track(Array.from({ length: 33 }, (_, i) => {
          const t = i * Math.PI / 32, along = radius * Math.sin(t), across = -side * radius * Math.cos(t);
          return { x: middle.x + f.tx * along + f.rx * across, z: middle.z + f.tz * along + f.rz * across };
        }));
        const stop = outward.points[outward.points.length - 1];
        const turnHeading = (progress: number) => {
          const t = progress * Math.PI, along = Math.cos(t), across = side * Math.sin(t);
          return Math.atan2(f.tx * along + f.rx * across, f.tz * along + f.rz * across);
        };
        const route = new Routine([
          move(outward, 0.8, 'Push'), rest(stop, turnHeading(0), 20),
          move(arc, 0.52, 'Push', turnHeading), move(inbound, 0.8, 'Push'),
        ]);
        if (!safe(route)) continue;
        return {
          woman: new Actor(this.group, 'woman', 'urmanly-street-barrow-worker', 0, 3),
          cart: new Actor(this.group, 'barrow', 'urmanly-street-wheelbarrow'),
          route, cycle: NaN, departure: Infinity,
        };
      }
    }
    return undefined;
  }

  private buildGatherings(r: () => number): void {
    const w = this.world, g = w.ground, m = g.marks, branch = g.branch;
    const villages = [
      { id: 'urmanly', road: g.homeRoad, start: g.homeMarks.village, end: g.homeRoad.length, groups: [1, 2, 3], targets: [0.17, 0.51, 0.79] },
      { id: 'sosnovka', road: g.main, start: m.sosStart, end: m.sosEnd, groups: [2, 1], targets: [0.23, 0.79] },
      { id: 'zarechye', road: g.main, start: m.zarStart, end: m.zarEnd, groups: [3], targets: [0.41] },
      { id: 'kainly', road: g.stub, start: branch.kaiStart, end: branch.end, groups: [1, 2], targets: [0.25, 0.71] },
    ];
    const reserved = new Set<Place>();
    for (const village of villages) {
      const { id, road, start, end, groups, targets } = village;
      const choices = w.benches.flatMap(seat => {
        const hit = g.nearestRoad(seat.x, seat.z, 14);
        const free = w.stops.every(stop => distance(seat, stop.pos) > 29);
        return free && hit?.sample.road === road && hit.s >= start && hit.s <= end ? [{ seat, s: hit.s }] : [];
      });
      const available = () => choices.filter(({ seat }) => !reserved.has(seat) && [...reserved].every(other => distance(other, seat) > 11));
      for (const [i, count] of groups.entries()) {
        const s = start + (end - start) * targets[i] + (r() - 0.5) * 12;
        const candidate = available().sort((a, b) => Math.abs(a.s - s) - Math.abs(b.s - s))
          .find(({ seat }) => this.clear(offset(seat, seat.rot, 0, 0.56), offset(seat, seat.rot, 0, 0.56), 0.72));
        if (!candidate) continue;
        const { seat } = candidate;
        reserved.add(seat);
        const people = Array.from({ length: count }, (_, j) => {
          const lx = (j - (count - 1) / 2) * 0.56;
          const kind = (i + j) % 3 ? 'woman' : 'granny';
          const tint = id === 'urmanly' ? (i + j) % 4 : 1 + Math.floor(r() * 3);
          return {
            at: offset(seat, seat.rot, lx, 0.013),
            yaw: seat.rot - Math.sign(lx) * 0.44 + (r() - 0.5) * 0.16,
            offset: r() * 2,
            lift: kind === 'granny' ? 0.086 : 0.061,
            actor: new Actor(this.group, kind, `${id}-bench-${count}-${i + 1}-${j + 1}-${kind}`, r() * 2.1, tint),
          };
        });
        this.benches.push({ seat, actors: people, phase: r() * 29 });
      }
      const target = start + (end - start) * (id === 'urmanly' ? 0.32 : 0.59);
      for (const { seat } of available().sort((a, b) => Math.abs(a.s - target) - Math.abs(b.s - target))) {
        const a = offset(seat, seat.rot, -1.57, 0.48), b = offset(seat, seat.rot, -2.50, 0.62);
        if (!this.clear(a, b, 0.42, true)) continue;
        reserved.add(seat);
        const people = [a, b].map((at, j) => {
          const kind = j ? 'woman' : 'granny';
          return { at, yaw: facing(at, j ? a : b), offset: r() * Math.PI,
            actor: new Actor(this.group, kind, `${id}-gate-talk-${kind}`, r() * 1.6, id === 'urmanly' ? j : 1 + Math.floor(r() * 3)) };
        });
        this.pairs.push({ people, phase: r() * 30 });
        break;
      }
    }
    for (let i = w.benches.length - 1; i >= 0; i--) if (reserved.has(w.benches[i])) w.benches.splice(i, 1);
  }

  update(dt: number, time: number, phase: Phase, px: number, pz: number, nyuraFrame?: NyuraFrame): void {
    const day = nyuraFrame?.day ?? 0;
    const badWeather = nyuraFrame?.badWeather ?? false;
    const dayChanged = day !== this.lastDay;
    const seek = dayChanged || Math.abs(time - this.lastTime) > Math.max(0.5, dt * 2);
    const phaseStart = phase !== this.lastPhase;
    const newMorning = time < this.lastTime || ((phaseStart || dayChanged) && phase === 'morning');
    const streetSeek = seek || phaseStart || time < this.lastTime;
    this.lastTime = time;
    this.lastPhase = phase;
    this.lastDay = day;
    this.observer.x = px;
    this.observer.z = pz;
    if (nyuraFrame) this.updateNyura(dt, time, phase, newMorning, nyuraFrame);
    this.updateStreetBarrow(dt, time, phase, streetSeek);
    this.updateCarrier(dt, time, phase, seek);
    this.updateFarm(dt, time, phase, day, seek || phaseStart);
    const boy = this.boy;
    if (boy) {
      if (phase === 'night' || badWeather) boy.actor.hide();
      else {
        boy.route.sample(time + boy.delay + day * 7);
        this.drawRoutine(boy.actor, boy.route, dt, seek);
      }
    }
    this.updateGatherings(dt, time, phase, day, badWeather, seek);
  }

  private drawRoutine(actor: Actor, routine: Routine, dt: number, seek: boolean): boolean {
    const range = distance(routine.at, this.observer);
    if (range > WARM_VIEW) { actor.hide(); return false; }
    return actor.draw(routine.at, this.world.ground.height(routine.at.x, routine.at.z), routine.yaw, routine.clip, dt, range, seek);
  }

  private updateNyura(dt: number, time: number, phase: Phase, newMorning: boolean, frame: NyuraFrame): void {
    const n = this.nyura;
    if (!n) return;
    const { actor, path } = n;
    const gate = path.points[0], van = this.observer;
    const gateRange = distance(gate, van);
    const beyondGate = (van.x - gate.x) * n.towardTown.x + (van.z - gate.z) * n.towardTown.z;
    const lesson = frame.departure === 'lesson';
    const morningDrive = frame.departure === 'morning';
    const free = frame.departure === 'sandbox';
    const startsAtHome = (lesson || morningDrive || (free && phase === 'morning')) && (newMorning || frame.departure !== n.departure);
    if (newMorning || startsAtHome) { n.greeted = n.passed = n.hornWas = false; n.wave = 0; }
    n.departure = frame.departure;
    const honked = frame.horn && !n.hornWas;
    n.hornWas = frame.horn;
    if (free ? n.greeted && (gateRange > 27 || time >= n.leaveGateAt) : frame.departure && beyondGate > (lesson ? 45 : 9)) n.passed = true;
    const lessonWaiting = lesson && !n.passed;
    const middayBreak = phase === 'day' && time >= HORSE_DAY + 240 && time < HORSE_DAY + 420;
    const indoors = !lessonWaiting && (phase === 'night' || frame.badWeather || middayBreak);
    const waiting = lessonWaiting || (phase === 'morning' && !n.passed && (free || morningDrive && time < 90));
    n.wave = Math.max(0, n.wave - dt);
    if (dt > 0 && !indoors && n.metres === 0 && !n.wave &&
      ((waiting && !n.greeted && gateRange < 26) || (lessonWaiting && honked && gateRange < 40))) {
      n.greeted = true;
      n.leaveGateAt = time + 12;
      n.wave = NYURA_WAVE;
    }
    const destination = indoors ? path.length : waiting || n.wave > 0 ? 0 : n.yard;
    frame.camera.getWorldPosition(nyuraEye);
    // The morning drive opens in the family's yard, with Nyura already at her morning post.
    if (startsAtHome || !Number.isFinite(n.metres) || distance(nyuraEye, gate) > WARM_VIEW + path.length) {
      n.metres = destination;
      n.inside = indoors;
    }
    if (n.inside && (indoors || this.nyuraShelterInView(n, frame.camera))) { actor.hide(); return; }
    n.inside = false;
    const remaining = destination - n.metres, maxStep = 0.85 * dt;
    const step = clamp(remaining, -maxStep, maxStep);
    n.metres = Math.abs(remaining) <= maxStep ? destination : n.metres + step;
    if (indoors && n.metres === path.length && !this.nyuraShelterInView(n, frame.camera)) {
      n.inside = true;
      actor.hide();
      return;
    }
    path.at(n.metres, nyuraAt);
    const y = this.world.ground.height(nyuraAt.x, nyuraAt.z);
    let yaw = actor.group.rotation.y;
    if (step) {
      path.at(n.metres - Math.sign(step) * 0.18, nyuraBehind);
      path.at(n.metres + Math.sign(step) * 0.18, nyuraAhead);
      yaw = facing(nyuraBehind, nyuraAhead);
    } else if (n.metres === 0) yaw = gateRange < 40 ? facing(gate, van) : n.roadYaw;
    const animated = actor.draw(nyuraAt, y, yaw, step ? 'Walk' : 'Idle', dt, distance(nyuraAt, nyuraEye));
    const hand = n.wave && animated && actor.model.bone('RightHand');
    if (hand) {
      // The scan has Idle and Walk but no wave. Blend a short wrist gesture over the idle pose.
      const elapsed = NYURA_WAVE - n.wave;
      const weight = smoothstep(0, 0.32, elapsed) * smoothstep(0, 0.4, n.wave);
      const palm = actor.group.localToWorld(nyuraPalm.set(-0.31 + 0.075 * Math.sin(elapsed * 13), 1.33, 0.14));
      reach(actor, 'Right', hand.getWorldPosition(nyuraWrist).lerp(palm, weight));
    }
  }

  private nyuraShelterInView(n: Nyura, camera: THREE.PerspectiveCamera): boolean {
    const shelter = n.path.points[n.path.points.length - 1];
    if (distance(shelter, nyuraEye) > VIEW) return false;
    const y = this.world.ground.height(shelter.x, shelter.z);
    // Enter and leave behind the house, or while the camera is looking elsewhere.
    for (const lift of [0.18, 0.85, 1.55]) {
      nyuraSight.set(shelter.x, y + lift, shelter.z).project(camera);
      if (Math.abs(nyuraSight.x) > 1.08 || Math.abs(nyuraSight.y) > 1.08 || Math.abs(nyuraSight.z) > 1) continue;
      nyuraSight.set(shelter.x, y + lift, shelter.z).sub(nyuraEye);
      nyuraRay.far = nyuraSight.length() - 0.3;
      nyuraRay.set(nyuraEye, nyuraSight.normalize());
      if (!nyuraRay.intersectObjects(n.cover, false).length) return true;
    }
    return false;
  }

  private updateCarrier(dt: number, time: number, phase: Phase, seek: boolean): void {
    const carrier = this.carrier;
    if (!carrier) return;
    const elder = this.world.home.person;
    const route = carrier.route;
    route.sample(time);
    const shown = phase !== 'night' && this.drawRoutine(carrier.actor, route, dt, seek);
    if (phase === 'night') carrier.actor.hide();
    const canTalk = !elder.busy || this.speaking && elder.human.clip.startsWith('Talking');
    const talk = dt > 0 && shown && carrier.actor.group.children.length > 0
      && route.talk && elder.group.visible && !this.world.isAway(elder) && canTalk
      && distance(elder.group.position, carrier.actor.group.position) < 1.8;
    if (talk) {
      if (!this.speaking) this.elderRestYaw = elder.group.rotation.y;
      const target = facing(elder.group.position, route.at);
      elder.group.rotation.y += clamp(deltaAngle(elder.group.rotation.y, target), -2.6 * dt, 2.6 * dt);
      elder.wave = 0;
      if (Math.sin(time * 0.88) > -0.28) elder.talk(0.3);
    } else if (this.speaking) {
      if (!this.world.isAway(elder)) elder.group.rotation.y = this.elderRestYaw;
      elder.stopTalking();
    }
    this.speaking = talk;
  }

  private streetDeparture(route: Routine, start: number): number {
    const carrier = this.carrier?.route;
    // At fixed daytime, the carrier's own cycle keeps running. Pick a clear departure in each window.
    for (let delay = 8; delay + route.length + 100 <= STREET_PERIOD; delay += 8) {
      if (!carrier) return start + delay;
      const steps = Math.ceil(route.length / 0.25);
      let clear = true;
      for (let i = 0; i <= steps && clear; i++) {
        const t = route.length * i / steps;
        route.sample(t, false);
        carrier.sample(start + delay + t);
        const [rear, front] = barrowFootprint(route.at, route.yaw);
        clear = distanceToSegment(carrier.at, rear, front) >= 0.94;
      }
      if (clear) return start + delay;
    }
    return Infinity;
  }

  private updateStreetBarrow(dt: number, time: number, phase: Phase, seek: boolean): void {
    const team = this.streetBarrow;
    if (!team) return;
    team.handGrip?.release();
    const cycle = Math.floor((time - HORSE_DAY) / STREET_PERIOD);
    if (phase === 'day' && cycle >= 0 && cycle !== team.cycle) {
      team.cycle = cycle;
      team.departure = this.streetDeparture(team.route, HORSE_DAY + cycle * STREET_PERIOD);
    }
    const elapsed = time - team.departure;
    const route = team.route;
    if (phase === 'day' && cycle >= 0 && elapsed >= 0 && elapsed <= route.length) {
      route.sample(elapsed, false);
      const p = offset(route.at, route.yaw, 0, -BARROW_AXLE_LEAD);
      const ground = this.world.ground;
      const range = distance(p, this.observer);
      team.woman.draw(p, ground.height(p.x, p.z), route.yaw, route.clip, dt, range, true);
      team.cart.draw(route.at, ground.height(route.at.x, route.at.z), route.yaw, 'Idle', 0, range, true);
      if (range <= VIEW && team.woman.group.children.length && team.cart.group.children.length) {
        this.updateCart(team, route.metres, seek, { axle: route.at, yaw: route.yaw, pitch: BARROW_PITCH, grip: true });
        return;
      }
    }
    team.woman.hide();
    team.cart.hide();
    if (team.cartRig) team.cartRig.previousMetres = NaN;
  }

  private updateFarm(dt: number, time: number, phase: Phase, day: number, seek: boolean): void {
    const f = this.farm;
    if (!f) return;
    f.handGrip?.release();
    const range = distance(f.rest, this.observer);
    f.storage.visible = f.trough.visible = range <= VIEW;
    const departure = feedingTime(day);
    const elapsed = time - departure;
    const unloading = elapsed - f.unloadAt;
    const poured = smoothstep(0.9, 3.5, unloading);
    f.deposited.visible = poured > 0;
    f.deposited.scale.setScalar(0.3 + 0.7 * poured);
    if (phase === 'night' || range > WARM_VIEW + 12) {
      f.woman.hide();
      f.neighbour.hide();
      f.cart.hide();
      f.milkingTools.visible = false;
      f.load.visible = false;
      if (f.cartRig) f.cartRig.previousMetres = NaN;
      if (f.cow) {
        f.cow.stabled = true;
        f.cow.update(0, this.observer);
      }
      return;
    }
    const ground = this.world.ground;
    const working = phase === 'day' && elapsed >= 0 && elapsed < f.trip.length;
    const tipped = working ? smoothstep(0, 1.4, unloading) * (1 - smoothstep(3.5, UNLOAD_SECONDS, unloading)) : 0;
    if (!f.cow) {
      f.cow = new Animal('cow', f.cowAt.x, f.cowAt.z, f.cowYaw, ground, 0, { cowModel: 'cow1' });
      f.cow.group.name = 'urmanly-farm-cow';
      f.cow.joinHerd();
      this.group.add(f.cow.group);
      this.world.colliders.dynamic.push(f.cow.col);
    }
    f.cow.stabled = false;
    f.cow.walkWithHerd(dt, f.cowAt.x, f.cowAt.z, phase === 'day' && poured > 0.8 && unloading < 85);
    f.cow.update(dt, this.observer);

    const evening = phase === 'evening';
    const maternity = day === MATERNITY_DAY;
    const actor = maternity ? f.neighbour : f.woman;
    (maternity ? f.woman : f.neighbour).hide();
    const dayChores = Number.isFinite(departure) ? HORSE_DAY + 220 : HORSE_DAY + 36;
    const choreTime = phase === 'morning' ? 28 + day % 4 * 8 : dayChores + day % 4 * 36;
    const routine = evening ? f.settle : f.yard;
    // Sampling past the day's single trip reconstructs the state after a seek or a save reload.
    f.trip.sample(elapsed, false);
    routine.sample(evening ? time - HORSE_EVENING : time < choreTime ? routine.length : time - choreTime, false);
    if (!maternity || evening) {
      const p = working ? offset(f.trip.at, f.trip.yaw, 0, -BARROW_AXLE_LEAD - tipped * UNLOAD_STEP_BACK) : routine.at;
      const yaw = working ? f.trip.yaw : routine.yaw;
      const clip = working ? f.trip.clip : f.cow.down && routine.clip === 'Milk' ? 'Idle' : routine.clip;
      const animated = actor.draw(p, ground.height(p.x, p.z), yaw, clip, dt, range, seek || working);
      if (animated && clip === 'Milk') this.milk(actor, f.cow, time);
    } else actor.hide();
    f.milkingTools.visible = range < VIEW && evening;
    const axle = working ? f.trip.at : f.park;
    const yaw = working ? f.trip.yaw : f.parkYaw;
    f.cart.draw(axle, ground.height(axle.x, axle.z), yaw, 'Idle', 0, range, true);
    if (range <= VIEW) {
      const lowering = phase === 'day' && elapsed >= f.trip.length
        ? 1 - smoothstep(f.trip.length, f.trip.length + PARK_SECONDS, elapsed) : 0;
      const pitch = working ? BARROW_PITCH + tipped * 0.16 : BARROW_PITCH * lowering;
      this.updateCart(f, f.trip.metres, seek || !working, { axle, yaw, pitch, grip: working });
    } else if (f.cartRig) f.cartRig.previousMetres = NaN;
    f.load.visible = !!f.cartRig && f.cart.group.visible && working && poured < 1;
    if (f.load.visible) {
      f.cart.group.localToWorld(loadPosition.set(0, 0.64, 0.13));
      f.trough.localToWorld(feedPosition.set(0, 0.25, 0));
      f.load.position.copy(loadPosition).lerp(feedPosition, poured);
      f.load.position.y += 0.13 * Math.sin(poured * Math.PI);
      f.load.rotation.copy(f.cart.group.rotation);
      f.load.scale.setScalar(1 - 0.6 * poured);
    }
  }

  private updateCart(f: BarrowTeam, metres: number, seek: boolean, { axle, yaw, pitch, grip }: CartPose): void {
    const g = f.cart.group;
    // Recover calibrated contact coordinates before applying the cart's first pose.
    if (!f.cartRig) {
      g.rotation.set(0, 0, 0);
      f.cartRig = cartRig(g);
    }
    const rig = f.cartRig;
    if (!rig) return;
    const ground = this.world.ground;
    const reset = seek || !Number.isFinite(rig.previousMetres) || Math.abs(rig.previousMetres - metres) > 0.3;
    wheelWorld.set(axle.x, ground.height(axle.x, axle.z) + rig.radius, axle.z);
    g.rotation.set(pitch, yaw, 0, 'YXZ');
    cartRotation.copy(g.quaternion);
    axleOffset.copy(rig.axle).applyQuaternion(cartRotation);
    g.position.copy(wheelWorld).sub(axleOffset);
    if (reset) rig.travelled = metres;
    else rig.travelled += rig.previousAxle.distanceTo(wheelWorld);
    rig.previousAxle.copy(wheelWorld);
    rig.previousMetres = metres;
    rig.wheel.quaternion.copy(rig.base).multiply(roll.setFromAxisAngle(cartAxis, rig.travelled / rig.radius));
    g.updateWorldMatrix(true, true);
    if (grip) {
      f.handGrip ??= BarrowGrip.from(f.woman.model);
      f.handGrip?.hold(g, placeLimb);
    }
  }

  private milk(actor: Actor, cow: Animal, time: number): void {
    const udder = cow.group.getObjectByName('Udder');
    if (!udder) return;
    for (const [i, side] of hands.entries()) {
      // Adjacent teats on the accessible side of the udder, with a short alternating pull.
      udderPoint.set(-0.105, -0.105 - 0.032 * (0.5 + 0.5 * Math.sin(time * 5.5 + i * Math.PI)), i ? 0.084 : -0.073);
      udder.localToWorld(udderPoint);
      reach(actor, side, udderPoint);
    }
  }

  private updateGatherings(dt: number, time: number, phase: Phase, day: number, badWeather: boolean, seek: boolean): void {
    const out = !badWeather && (phase === 'morning' || phase === 'evening');
    const shiftForDay = day + (phase === 'evening' ? 1 : 0);
    for (const [index, { seat, actors, phase: shift }] of this.benches.entries()) {
      const range = distance(seat, this.observer);
      for (const [i, person] of actors.entries()) {
        const away = day !== 0 && i === actors.length - 1 && (shiftForDay + index) % 3 === 0;
        if (!out || away || range > WARM_VIEW) { person.actor.hide(); continue; }
        const attention = 0.10 * Math.sin((time + shift) * 0.35 + person.offset);
        const toward = i === 1 && actors.length === 3 ? 0.25 * Math.sin((time + shift) * 0.18) : 0;
        const animated = person.actor.draw(person.at, seat.y + person.lift, person.yaw + attention + toward, 'Sit', dt, range, seek);
        if (animated && dt > 0) plantSeatedFeet(person.actor, person.lift, seat.y, this.world.ground);
      }
    }
    for (const pair of this.pairs) for (const person of pair.people) {
      const range = distance(person.at, this.observer);
      if (!out || range > WARM_VIEW) { person.actor.hide(); continue; }
      const y = this.world.ground.height(person.at.x, person.at.z);
      const attention = 0.18 * Math.sin((time + pair.phase) * 0.44 + person.offset);
      person.actor.draw(person.at, y, person.yaw + attention, 'Idle', dt, range, seek);
    }
  }
}
