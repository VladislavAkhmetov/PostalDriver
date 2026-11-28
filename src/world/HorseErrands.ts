import * as THREE from 'three';
import { Bucket } from '../core/geom';
import { clamp, mulberry32 } from '../core/math';
import type { Ground } from './Ground';
import { boxCollider, haystack, type Collider } from './Props';

// The story's village phase turns from morning to day after 360 mission seconds.
// Fixed sandbox light selects an anchor, then the errand advances in simulation seconds.
export const HORSE_DAY = 360;
export const HORSE_EVENING = 1080;
export const HORSE_NIGHT = 2160;
const RAMP = 1.5;
const LOGS = 8;
const HANDLING = 16;
const MOUNT = 2;
const PAIR_TIME = 3;

interface Handling {
  unloading: boolean;
  elapsed: number;
  pair: number;
  travel: number;
}

interface Walk {
  start: number;
  end: number;
  from: number;
  to: number;
}

export class Errand {
  readonly outbound: Walk;
  readonly inbound: Walk;
  readonly loading: number;

  constructor(readonly cart: boolean, readonly pace: number, stop: number, length: number) {
    this.outbound = this.walk(cart ? 16 : 8, 0, stop);
    this.loading = Math.max(HORSE_DAY, this.outbound.end + 5);
    this.inbound = this.walk(cart ? this.loading + HANDLING + 4 : HORSE_EVENING + 4, stop, length);
  }

  private walk(start: number, from: number, to: number): Walk {
    return { start, end: start + (to - from) / this.pace + RAMP, from, to };
  }

  distanceAt(time: number): number {
    const walk = time < this.inbound.start ? this.outbound : this.inbound;
    if (time <= walk.start) return walk.from;
    if (time >= walk.end) return walk.to;
    const elapsed = time - walk.start, left = walk.end - time;
    if (elapsed < RAMP) return walk.from + this.pace * elapsed ** 2 / (2 * RAMP);
    if (left < RAMP) return walk.to - this.pace * left ** 2 / (2 * RAMP);
    return walk.from + this.pace * (elapsed - RAMP / 2);
  }

  handlingAt(time: number): Handling {
    const unloading = time >= this.inbound.end + 4;
    const elapsed = time - (unloading ? this.inbound.end + 4 : this.loading);
    const pairs = clamp((elapsed - MOUNT) / PAIR_TIME, 0, LOGS / 2);
    const pair = Math.floor(pairs);
    return { unloading, elapsed, pair, travel: pairs - pair };
  }
}

export function makeHayMeadow(ground: Ground, at: THREE.Vector3, yaw: number, colliders: Collider[]): THREE.Group {
  const bucket = new Bucket();
  const rng = mulberry32(30);
  const look = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const verge = new THREE.Vector3(look.z, 0, -look.x);
  // Group the stacks well beyond the garden-side shoulder, across the lane from the rider's stop.
  for (const [side, along] of [[-16, 0], [-18.5, 6], [-19.5, -5]]) {
    const { x, z } = at.clone().addScaledVector(verge, side).addScaledVector(look, along);
    haystack(bucket, { x, z, y: ground.height(x, z), rot: rng() * 6 }, rng, colliders);
  }
  const group = bucket.build({ hay: new THREE.MeshLambertMaterial({ color: 0xbc9b50, vertexColors: true, flatShading: true }),
    flat: new THREE.MeshLambertMaterial({ vertexColors: true }) }, 'SosnovkaHayMeadow');
  return group;
}

type Stack = { group: THREE.Group; logs: THREE.Mesh[]; lashings: THREE.Mesh[]; collider?: Collider };
export type Firewood = { source: Stack; aboard: Stack; home: Stack; inHand: THREE.Group };

function stack(y: number, z: number, tied: boolean): Stack {
  const group = new THREE.Group();
  group.position.set(-.045, y, z);
  const bark = [0x66503c, 0x755b40, 0x594b39].map(color => new THREE.MeshLambertMaterial({ color, flatShading: true }));
  const cut = new THREE.MeshLambertMaterial({ color: 0xc2a16f, flatShading: true });
  const split = new THREE.MeshLambertMaterial({ color: 0xa5855d, flatShading: true });
  const rng = mulberry32(305);
  const logs: THREE.Mesh[] = [];
  for (const [row, offsets] of [[0, [-.255, -.085, .085, .255]], [1, [-.17, 0, .17]], [2, [0]]] as const) {
    for (const offset of offsets) {
      // A split section with pale end grain and irregular bark facets. Log axes run across the bed.
      const end = [[-.089, 0], [-.042, .128], [.016, .147], [.078, .098], [.095, .015]];
      const length = .78 + rng() * .14;
      const vertices = end.flatMap(([z, y], i) => [-length / 2 + rng() * .035, y, z + (i % 2 ? .008 : 0)]);
      vertices.push(...end.flatMap(([z, y]) => [length / 2 - rng() * .04, y * (.88 + rng() * .14), z]));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      const indices: number[] = [];
      for (let i = 0; i < 5; i++) {
        const j = (i + 1) % 5;
        geometry.addGroup(indices.length, 6, i === 4 ? 2 : 0);
        indices.push(i, j + 5, i + 5, i, j, j + 5);
      }
      geometry.addGroup(indices.length, 18, 1);
      for (let i = 1; i < 4; i++) indices.push(0, i + 1, i, 5, i + 5, i + 6);
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      const log = new THREE.Mesh(geometry, [bark[logs.length % bark.length], cut, split]);
      log.castShadow = log.receiveShadow = true;
      log.position.set((rng() - .5) * .11, row === 2 ? .20 : row * .109, offset);
      log.rotation.y = (rng() - .5) * .10;
      logs.push(log);
      group.add(log);
    }
  }
  const lashings: THREE.Mesh[] = [];
  if (tied) {
    const hemp = new THREE.MeshLambertMaterial({ color: 0x8b744e });
    for (const x of [-.25, .25]) {
      const profile = [[-.34, .235], [-.25, .15], [-.17, .255], [-.077, .283], [-.03, .346],
        [.048, .35], [.117, .26], [.212, .235], [.34, .235]];
      const line = new THREE.CatmullRomCurve3(profile.map(([z, y]) => new THREE.Vector3(x, y, z)));
      const rope = new THREE.Mesh(new THREE.TubeGeometry(line, 24, .018, 5), hemp);
      lashings.push(rope);
      group.add(rope);
    }
  }
  return { group, logs, lashings };
}

export function makeFirewood(ground: Ground, pickup: THREE.Vector3, pickupYaw: number, home: THREE.Vector3, homeYaw: number): Firewood {
  function groundStack(at: THREE.Vector3, yaw: number, offset: number, name: string): Stack {
    const pile = stack(0, 0, false);
    const x = at.x + Math.cos(yaw) * offset - Math.sin(yaw) * 2.85;
    const z = at.z - Math.sin(yaw) * offset - Math.cos(yaw) * 2.85;
    pile.group.position.set(x, ground.height(x, z) + .02, z);
    pile.group.rotation.y = yaw;
    pile.group.name = name;
    pile.collider = { ...boxCollider({ x, z, y: pile.group.position.y, rot: yaw }, 0, 0, 1.02, .8), soft: true };
    return pile;
  }
  const aboard = stack(.637, -2.89, true);
  aboard.group.name = 'CartFirewood';
  const inHand = new THREE.Group();
  inHand.name = 'FirewoodBeingCarried';
  inHand.visible = false;
  inHand.add(aboard.logs[0].clone(), aboard.logs[1].clone());
  return { source: groundStack(pickup, pickupYaw, 2.05, 'FirewoodPickup'),
    aboard, home: groundStack(home, homeYaw, 2.05, 'FirewoodAtHome'), inHand };
}

export function showFirewood(wood: Firewood, handling: Handling): void {
  const { unloading, pair, travel } = handling;
  const lifted = travel > .16 ? 2 : 0;
  const laid = travel >= .84 ? 2 : 0;
  const removed = pair * 2 + lifted, placed = pair * 2 + laid;
  const visible = (pile: Stack, count: number) => {
    pile.logs.forEach((log, i) => { log.visible = i < count; });
    for (const rope of pile.lashings) rope.visible = count === LOGS;
    if (pile.collider) {
      pile.collider.x = count ? pile.group.position.x : 1e9;
      pile.collider.z = count ? pile.group.position.z : 1e9;
    }
  };
  visible(wood.source, unloading ? 0 : LOGS - removed);
  visible(wood.aboard, unloading ? LOGS - removed : placed);
  visible(wood.home, unloading ? placed : 0);
}

const bend = new THREE.Vector3();
const direction = new THREE.Vector3();
const joint = new THREE.Vector3();
const correction = new THREE.Quaternion();
const original = new THREE.Quaternion();
const vertical = new THREE.Vector3(0, 1, 0);

/** The GLB's arm and leg segments point down their local +Y axes. */
function aim(bone: THREE.Object3D, target: THREE.Vector3): void {
  bone.getWorldQuaternion(original);
  direction.copy(target).sub(bone.getWorldPosition(joint)).normalize().applyQuaternion(original.invert());
  correction.setFromUnitVectors(vertical, direction);
  bone.quaternion.multiply(correction);
}

function solveLimb(upper: THREE.Object3D, lower: THREE.Object3D, tip: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3): void {
  const start = upper.getWorldPosition(new THREE.Vector3());
  const a = lower.position.length(), b = tip.position.length();
  const axis = target.clone().sub(start);
  const reach = clamp(axis.length(), Math.abs(a - b) + .001, a + b - .001);
  axis.normalize();
  const along = (a * a - b * b + reach * reach) / (2 * reach);
  bend.copy(pole).addScaledVector(axis, -pole.dot(axis)).normalize();
  bend.multiplyScalar(Math.sqrt(Math.max(0, a * a - along * along))).addScaledVector(axis, along).add(start);
  aim(upper, bend);
  aim(lower, axis.multiplyScalar(reach).add(start));
}

type Limb = [THREE.Object3D, THREE.Object3D, THREE.Object3D];

export class FirewoodDriver {
  private readonly arms: Limb[];
  private readonly legs: Limb[];
  private readonly rest: THREE.Quaternion[][];
  private gait?: THREE.Quaternion[][];

  constructor(private readonly driver: THREE.Group) {
    const bones = (names: string[], side: string): Limb => names.map(name => {
      const key = THREE.PropertyBinding.sanitizeNodeName(`${name}.${side}`);
      const bone = driver.getObjectByName(key);
      if (!bone) throw new Error(`Missing firewood driver bone ${key}`);
      return bone;
    }) as Limb;
    this.arms = ['L', 'R'].map(side => bones(['UpperArm', 'Forearm', 'Palm'], side));
    this.legs = ['L', 'R'].map(side => bones(['Thigh', 'Shin', 'Boot'], side));
    this.rest = this.legs.map(leg => leg.map(bone => bone.quaternion.clone()));
  }

  restoreGait(): void {
    const gait = this.gait;
    if (!gait) return;
    this.arms.forEach((arm, i) => arm.forEach((bone, j) => bone.quaternion.copy(gait[i][j])));
    this.gait = undefined;
  }

  pose(ground: Ground, model: THREE.Group, wood: Firewood, handling: Handling): number {
    const { elapsed, unloading, pair, travel } = handling;
    wood.inHand.visible = false;
    this.driver.position.set(0, 0, 0);
    this.driver.rotation.set(0, 0, 0);
    this.legs.forEach((leg, i) => leg.forEach((bone, j) => bone.quaternion.copy(this.rest[i][j])));
    if (elapsed <= 0 || elapsed >= HANDLING) return 0;
    const standing = THREE.MathUtils.smoothstep(Math.min(elapsed, HANDLING - elapsed), 0, MOUNT);
    this.gait = this.arms.map(arm => arm.map(bone => bone.quaternion.clone()));
    const feet = this.legs.map(leg => leg[2].getWorldPosition(new THREE.Vector3()));
    const hands = this.arms.map(arm => arm[2].getWorldPosition(new THREE.Vector3()));
    const from = unloading ? wood.aboard : wood.source, to = unloading ? wood.home : wood.aboard;
    const fromIndex = Math.max(0, LOGS - 2 * pair - 2), toIndex = Math.min(LOGS - 2, 2 * pair);
    const localLog = (pile: Stack, index: number) =>
      model.worldToLocal(pile.logs[index].getWorldPosition(new THREE.Vector3())).add(new THREE.Vector3(0, .08, 0));
    const start = localLog(from, fromIndex).lerp(localLog(from, fromIndex + 1), .5);
    const end = localLog(to, toIndex).lerp(localLog(to, toIndex + 1), .5);
    const carried = THREE.MathUtils.smoothstep(travel, .16, .84);
    const returning = 1 - THREE.MathUtils.smoothstep(travel, 0, .16);
    const across = carried + returning;
    const grip = start.lerp(end, across);
    grip.y += (travel > .16 ? .48 : .25) * Math.sin(Math.PI * across);
    if (travel > .16 && travel < .84) {
      wood.inHand.position.copy(grip);
      wood.inHand.children[0].position.set(0, -.08, -.08);
      wood.inHand.children[1].position.set(0, -.08, .08);
      wood.inHand.visible = true;
    }

    // Step down on the seat side, turn between the pile and the bed, and follow the load with both hands.
    const reach = 1 - Math.sin(Math.PI * across);
    const workX = 1.29, workZ = -2.62;
    const platform = model.localToWorld(new THREE.Vector3(workX, 0, workZ));
    platform.y = ground.height(platform.x, platform.z);
    const groundY = model.worldToLocal(platform).y;
    this.driver.position.set((workX - .465) * standing, (groundY - .36 - .13 * reach) * standing, (workZ + 2.2583) * standing);
    const yaw = (Math.PI + Math.atan2(workX - grip.x, workZ - grip.z)) * standing;
    this.driver.rotation.y = yaw;
    this.driver.rotation.x = .21 * reach * standing;
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const pole = model.localToWorld(forward.clone()).sub(model.getWorldPosition(new THREE.Vector3()));
    this.legs.forEach((leg, i) => {
      const side = i === 0 ? -1 : 1;
      const target = model.localToWorld(new THREE.Vector3(workX + .12 * side, groundY + .12, workZ - .12 * side));
      solveLimb(...leg, feet[i].lerp(target, standing), pole);
    });
    this.arms.forEach((arm, i) => {
      const side = i === 0 ? -1 : 1;
      const grab = grip.clone().add(new THREE.Vector3(Math.cos(yaw) * side * .20, .025, -Math.sin(yaw) * side * .20));
      const wrist = grab.clone().addScaledVector(forward, -.09).add(new THREE.Vector3(0, .045, 0));
      solveLimb(...arm, hands[i].lerp(model.localToWorld(wrist), standing), new THREE.Vector3(0, -1, 0));
      if (standing > .01) aim(arm[2], model.localToWorld(grab));
    });
    return standing;
  }
}
