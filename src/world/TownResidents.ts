import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import { HORSE_DAY } from './HorseErrands';
import type { Place } from './Props';
import { ResidentModel } from './ResidentModel';
import { makeFootball, makeMariannaBag } from './TownLifeProps';
import { offsetTown, TOWN, townPavementContains, townPavementHeight, townPavements, townPlace } from './TownLayout';
import type { World } from './World';

type Phase = 'morning' | 'day' | 'evening' | 'night';
type GroundPoint = Pick<Place, 'x' | 'z'>;
type Side = 'Left' | 'Right';

const CULL_IN = 88;
const CULL_OUT = 102;
const WALK_SPEED = 1.27;
const LEAVE_HOME = HORSE_DAY + 4;
const SHOP_STOP = 19;
const CURB_LOOK = 1.1;
const CROSSING_STATION = 99.8;
const BALL_R = 0.11;
const BALL_GAP = 0.53;
const APPEAR_BLEND = 0.26;
const UP = new THREE.Vector3(0, 1, 0);

const distance = (a: GroundPoint, b: GroundPoint) => Math.hypot(a.x - b.x, a.z - b.z);
const bearing = (a: GroundPoint, b: GroundPoint) => Math.atan2(b.x - a.x, b.z - a.z);
const between = (a: GroundPoint, b: GroundPoint, t: number): GroundPoint => ({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) });
const blendYaw = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
const near = (p: GroundPoint, observer: GroundPoint, visible: boolean) => distance(p, observer) < (visible ? CULL_OUT : CULL_IN);

class Walk {
  readonly duration: number;
  private readonly points: GroundPoint[];
  private readonly marks = [0];
  private readonly length: number;

  constructor(waypoints: GroundPoint[], private readonly pace = WALK_SPEED) {
    this.points = [waypoints[0]];
    for (let i = 1; i < waypoints.length - 1; i++) {
      const a = waypoints[i - 1], b = waypoints[i], c = waypoints[i + 1];
      const before = between(b, a, Math.min(0.45 / distance(a, b), 0.45));
      const after = between(b, c, Math.min(0.45 / distance(b, c), 0.45));
      // Round the corner within the clearance of the straight path.
      for (let j = 0; j <= 6; j++) {
        const t = j / 6;
        this.points.push(between(between(before, b, t), between(b, after, t), t));
      }
    }
    this.points.push(waypoints[waypoints.length - 1]);
    for (let i = 1; i < this.points.length; i++) this.marks.push(this.marks[i - 1] + distance(this.points[i - 1], this.points[i]));
    this.length = this.marks[this.marks.length - 1];
    this.duration = this.length / pace + 0.55;
  }

  private point(at: number): GroundPoint {
    const i = this.marks.findIndex(mark => mark > at);
    if (i < 0) return this.points[this.points.length - 1];
    return between(this.points[i - 1], this.points[i], (at - this.marks[i - 1]) / (this.marks[i] - this.marks[i - 1]));
  }

  sample(seconds: number) {
    const t = clamp(seconds, 0, this.duration), left = this.duration - t, ramp = 0.55;
    const at = t < ramp ? this.pace * t * t / (2 * ramp)
      : left < ramp ? this.length - this.pace * left * left / (2 * ramp)
      : this.pace * (t - ramp / 2);
    return {
      p: this.point(at),
      yaw: bearing(this.point(Math.max(0, at - 0.18)), this.point(Math.min(this.length, at + 0.18))),
      pace: this.pace * Math.min(t / ramp, left / ramp, 1),
    };
  }
}

type ErrandStage =
  | { start: number; end: number; walk: Walk; carrying: boolean; clip: 'Start' | 'WalkBag' }
  | { start: number; end: number; at: GroundPoint; yaw: number; exitYaw: number; carrying: boolean; atShop?: boolean };

/** One timed visit to the shop, with a stop on the pavement before each crossing. */
function shopErrand(world: World): ErrandStage[] {
  const road = world.ground.main;
  const street = (s: number, lat: number) => townPlace(road, s, lat);
  const block = TOWN.blocks[0], home = street(block.s, block.lat);
  const shop = street(TOWN.shop.s, TOWN.shop.lat);
  const homeToCurb = [
    offsetTown(home, 23, 6.39), offsetTown(home, 23, 10.6),
    offsetTown(home, 27.5, 11.5), offsetTown(home, 27.5, 27),
    street(99, -7.3), street(CROSSING_STATION, -7.3),
  ];
  const curbToShop = [
    street(CROSSING_STATION, 7.3), street(105, 7.3), street(107, 7.3),
    street(116.5, 7.3), street(116.5, 15.4), offsetTown(shop, -3.8, 5.4), offsetTown(shop, -2.6, 4.39),
  ];
  const first = new Walk(homeToCurb);
  const crossToShop = new Walk([...homeToCurb.slice(-1), ...curbToShop]);
  const backToCurb = new Walk([...curbToShop].reverse());
  const crossToHome = new Walk([curbToShop[0], ...[...homeToCurb].reverse()]);
  const stages: ErrandStage[] = [];
  let time = 0;
  const walking = (walk: Walk, carrying: boolean, clip: 'Start' | 'WalkBag') => {
    stages.push({ start: time, end: time + walk.duration, walk, carrying, clip });
    time += walk.duration;
  };
  const waiting = (before: Walk, after: Walk, seconds: number, carrying: boolean, atShop?: boolean) => {
    const arrival = before.sample(before.duration);
    stages.push({ start: time, end: time + seconds, at: arrival.p, yaw: arrival.yaw, exitYaw: after.sample(0).yaw, carrying, atShop });
    time += seconds;
  };
  walking(first, true, 'Start');
  waiting(first, crossToShop, CURB_LOOK, true);
  walking(crossToShop, true, 'WalkBag');
  waiting(crossToShop, backToCurb, SHOP_STOP, false, true);
  walking(backToCurb, true, 'WalkBag');
  waiting(backToCurb, crossToHome, CURB_LOOK, true);
  walking(crossToHome, true, 'WalkBag');
  return stages;
}

interface FootballLeg {
  from: GroundPoint;
  to: GroundPoint;
  yaw: number;
  distance: number;
  recover: number;
  duration: number;
  previousYaw: number;
  start: number;
  roll: THREE.Quaternion;
}

const TURN = 1.06;
const DRIBBLE = 1.74;
const KICK = 0.83;
const KICK_CONTACT = 0.35;
const RUN_AFTER = 0.62;
const SHORT_DRIBBLE = 1.74;
const TAPS = [0.145, 0.385, 0.635, 0.85];

function pitchLegs(pitch: Place): FootballLeg[] {
  const corners = [[-16.1, 22.8], [-7.4, 22.8], [-7.4, 27.5], [-16.1, 27.5]]
    .map(([x, z]) => offsetTown(pitch, x, z));
  const legs: FootballLeg[] = [];
  const roll = new THREE.Quaternion();
  let start = 0;
  corners.forEach((from, i) => {
    const to = corners[(i + 1) % corners.length], length = distance(from, to), yaw = bearing(from, to);
    const previousYaw = bearing(corners[(i + corners.length - 1) % corners.length], from);
    const recover = Math.max(2.05, (length - SHORT_DRIBBLE) / 2.08 + 0.35);
    const duration = TURN + DRIBBLE + RUN_AFTER + recover + 0.75;
    legs.push({ from, to, yaw, distance: length, recover, duration, previousYaw, start, roll: roll.clone() });
    roll.premultiply(ballRotation(yaw, length));
    start += duration;
  });
  return legs;
}

function ballRotation(yaw: number, meters: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)), meters / BALL_R);
}

/** Seek with non-negative mixer time, allowing the loader's crossfade to settle on a discontinuity. */
function alignAnimation(model: ResidentModel, seconds: number, settle: boolean): void {
  const duration = model.clipDuration;
  if (duration <= 0) return;
  const diff = seconds - model.clipTime;
  let advance = Math.abs(diff) < 0.00001 ? 0 : THREE.MathUtils.euclideanModulo(diff, duration);
  if (settle && advance < APPEAR_BLEND) advance += Math.ceil((APPEAR_BLEND - advance) / duration) * duration;
  model.update(advance);
}

// Restore procedural changes before the mixer evaluates again, including on paused frames.
class Pose {
  private readonly original = new Map<THREE.Object3D, THREE.Quaternion>();
  private readonly parentRotation = new THREE.Quaternion();

  reset(): void {
    for (const [bone, rotation] of this.original) bone.quaternion.copy(rotation);
    this.original.clear();
  }

  turn(bone: THREE.Object3D, delta: THREE.Quaternion): void {
    if (!this.original.has(bone)) this.original.set(bone, bone.quaternion.clone());
    bone.parent?.getWorldQuaternion(this.parentRotation);
    bone.quaternion.premultiply(this.parentRotation.clone().invert().multiply(delta).multiply(this.parentRotation));
    bone.updateWorldMatrix(false, true);
  }

  limb(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3): void {
    const shoulder = upper.getWorldPosition(new THREE.Vector3());
    const elbow = lower.getWorldPosition(new THREE.Vector3());
    const wrist = end.getWorldPosition(new THREE.Vector3());
    const a = elbow.distanceTo(shoulder), b = wrist.distanceTo(elbow);
    const toward = target.clone().sub(shoulder);
    const reach = clamp(toward.length(), Math.abs(a - b) + 0.002, a + b - 0.002);
    toward.normalize();
    const bend = elbow.clone().sub(shoulder);
    bend.addScaledVector(toward, -bend.dot(toward)).normalize();
    const along = (a * a - b * b + reach * reach) / (2 * reach);
    const joint = shoulder.clone().addScaledVector(toward, along).addScaledVector(bend, Math.sqrt(Math.max(0, a * a - along * along)));
    this.turn(upper, new THREE.Quaternion().setFromUnitVectors(elbow.sub(shoulder).normalize(), joint.clone().sub(shoulder).normalize()));
    const tip = shoulder.addScaledVector(toward, reach);
    this.turn(lower, new THREE.Quaternion().setFromUnitVectors(
      end.getWorldPosition(wrist).sub(joint).normalize(), tip.sub(joint).normalize(),
    ));
  }
}

export class TownResidents {
  private readonly guy = new ResidentModel('guy');
  private readonly footballer = new ResidentModel('footballer');
  private readonly guyPose = new Pose();
  private readonly footballPose = new Pose();
  private readonly pitch: FootballLeg[];
  private readonly roundRoll: THREE.Quaternion;
  private readonly errand: ErrandStage[];
  private readonly mechanic: Place;
  private readonly crossing: ReturnType<World['ground']['main']['frame']>;
  private readonly paving;
  private bag?: THREE.Group;
  private ball?: THREE.Group;
  private lastTime?: number;
  private lastPhase?: Phase;
  private previousObserver?: GroundPoint;
  private delayed = 0;
  private clearFor = 0;

  constructor(private readonly world: World, private readonly garageCar: Place) {
    const road = world.ground.main, yard = TOWN.blocks[1];
    this.errand = shopErrand(world);
    this.pitch = pitchLegs(townPlace(road, yard.s, yard.lat));
    const last = this.pitch[this.pitch.length - 1];
    this.roundRoll = ballRotation(last.yaw, last.distance).multiply(last.roll);
    this.crossing = road.frame(CROSSING_STATION);
    this.paving = Object.values(townPavements(road));
    this.mechanic = offsetTown(garageCar, 1.14, 1.43);
    this.mechanic.rot -= Math.PI / 2;
    this.guy.group.name = 'town:guy';
    this.footballer.group.name = 'town:footballer';
    this.guy.group.visible = this.footballer.group.visible = false;
    world.group.add(this.guy.group, this.footballer.group);
  }

  update(dt: number, time: number, phase: Phase, px: number, pz: number): void {
    const observer = { x: px, z: pz };
    const elapsed = time - (this.lastTime ?? time);
    const seek = this.lastTime === undefined || elapsed < 0 || (dt <= 0 && elapsed !== 0)
      || elapsed > Math.max(0.33, dt * 2) || phase !== this.lastPhase;
    const step = seek ? 0 : clamp(elapsed, 0, Math.min(dt, 0.1));
    if (seek) {
      this.delayed = 0;
      this.clearFor = 0;
      this.previousObserver = undefined;
    }
    this.updateGuy(time, step, phase, observer, seek);
    this.updateFootball(time, step, phase, observer, seek);
    if (step > 0 || seek) this.previousObserver = observer;
    this.lastTime = time;
    this.lastPhase = phase;
  }

  private heightAt(x: number, z: number): number {
    let y = this.world.surfaceHeightAt(x, z);
    for (const pad of this.paving) if (townPavementContains(pad, x, z)) y = Math.max(y, townPavementHeight(pad, x, z) + 0.045);
    return y;
  }

  private put(group: THREE.Group, p: GroundPoint, yaw: number, extraY = 0): void {
    group.position.set(p.x, this.heightAt(p.x, p.z) + extraY, p.z);
    group.rotation.y = yaw;
  }

  private crossingBusy(observer: GroundPoint, step: number): boolean {
    const frame = this.crossing, x = observer.x - frame.x, z = observer.z - frame.z;
    const along = x * frame.tx + z * frame.tz;
    const lateral = x * frame.rx + z * frame.rz;
    if (Math.abs(along) < 8 && Math.abs(lateral) < 8.2) return true;
    if (!this.previousObserver || step === 0 || Math.abs(lateral) > 5.5 || Math.abs(along) > 120) return false;
    const vx = (observer.x - this.previousObserver.x) / step, vz = (observer.z - this.previousObserver.z) / step;
    const toward = -Math.sign(along) * (vx * frame.tx + vz * frame.tz);
    return toward > 0.2 && Math.abs(along) / toward < 9.2;
  }

  private updateGuy(time: number, step: number, phase: Phase, observer: GroundPoint, seek: boolean): void {
    const group = this.guy.group;
    const wasVisible = group.visible;
    group.visible = false;
    if (this.bag) this.bag.visible = false;

    if (phase === 'morning') {
      if (!near(this.mechanic, observer, wasVisible)) return;
      group.visible = true;
      this.put(group, this.mechanic, this.mechanic.rot, 0.06);
      this.guyPose.reset();
      this.guy.play('Repair');
      this.animateGuy(time, step, seek || !wasVisible);
      this.repair();
      return;
    }
    if (phase !== 'day') return;

    let shoppingTime = time - LEAVE_HOME - this.delayed;
    let stage = this.errand.find(part => shoppingTime >= part.start && shoppingTime < part.end);
    // If the van is approaching, spend the clock advance waiting on the kerb.
    // Check the previous stop as well, so a frame that straddles its exit still yields.
    const stop = this.errand.find(part => !('walk' in part) && !part.atShop
      && shoppingTime >= part.start && shoppingTime - step < part.end);
    if (stop && this.crossingBusy(observer, step)) {
      this.clearFor = 0.55;
    } else {
      this.clearFor = Math.max(0, this.clearFor - step);
    }
    if (stop && this.clearFor > 0 && step > 0) {
      const excess = Math.min(step, shoppingTime - stop.start);
      this.delayed += excess;
      shoppingTime -= excess;
      stage = stop;
    }
    if (!stage || (!('walk' in stage) && stage.atShop)) return;
    const local = shoppingTime - stage.start;
    const motion = 'walk' in stage ? stage.walk.sample(local) : { p: stage.at, yaw: blendYaw(stage.yaw, stage.exitYaw, smoothstep(0, 0.85, local)), pace: 0 };
    if (!near(motion.p, observer, wasVisible)) return;

    group.visible = true;
    this.put(group, motion.p, motion.yaw);
    // At the shop drive lip, bridge the height of the two footfalls instead of snapping the hips.
    const dx = Math.sin(motion.yaw) * 0.22, dz = Math.cos(motion.yaw) * 0.22;
    group.position.y = (this.heightAt(motion.p.x - dx, motion.p.z - dz) + 2 * group.position.y
      + this.heightAt(motion.p.x + dx, motion.p.z + dz)) / 4;
    this.guyPose.reset();
    const walking = 'walk' in stage;
    this.guy.play('walk' in stage ? local < 0.52 && stage.clip === 'Start' ? 'Start' : 'WalkBag' : 'Idle');
    this.animateGuy(local, walking ? step * lerp(0.53, 1.08, motion.pace / WALK_SPEED) : step, seek || !wasVisible);
    if (!walking) {
      const head = this.guy.bone('Head');
      const turn = Math.sin(time * 3.5) * 0.65;
      if (head) this.guyPose.turn(head, new THREE.Quaternion().setFromAxisAngle(UP, turn));
    }
    if (stage.carrying) this.holdBag(time, motion.pace > 0.2);
  }

  private animateGuy(time: number, step: number, seek: boolean): void {
    const loading = this.guy.clipDuration === 0;
    this.guy.update(step);
    if (seek || loading) alignAnimation(this.guy, time, true);
  }

  private holdBag(time: number, walking: boolean): void {
    const hand = this.guy.bone('RightHand');
    if (!hand) return;
    if (!this.bag) {
      this.bag = makeMariannaBag();
      this.bag.name = 'town:guy:marianna-bag';
      hand.add(this.bag);
    }
    const yaw = this.guy.group.rotation.y;
    const outward = new THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
    const wrist = hand.getWorldPosition(new THREE.Vector3());
    const knee = this.guy.bone('RightLeg'), upper = this.guy.bone('RightArm'), lower = this.guy.bone('RightForeArm');
    if (knee && upper && lower) {
      const clearance = wrist.clone().sub(knee.getWorldPosition(new THREE.Vector3())).dot(outward);
      const extra = clamp(0.15 - clearance, 0, 0.09);
      if (extra > 0) this.guyPose.limb(upper, lower, hand, wrist.clone().addScaledVector(outward, extra));
    }
    const grip = hand.getWorldPosition(wrist);
    const middle = this.guy.bone('RightHandMiddle1');
    const handAngle = hand.getWorldQuaternion(new THREE.Quaternion());
    if (middle) grip.lerp(middle.getWorldPosition(new THREE.Vector3()), 0.63);
    else grip.add(new THREE.Vector3(0, 0.063, 0).applyQuaternion(handAngle));
    this.bag.position.copy(hand.worldToLocal(grip));
    const scale = hand.getWorldScale(new THREE.Vector3());
    this.bag.scale.set(1 / scale.x, 1 / scale.y, 1 / scale.z);
    // The handle follows the palm while the flexible bag hangs down, edge-on to the leg.
    const sway = walking ? 0.10 * Math.sin(this.guy.clipTime * Math.PI * 2 / Math.max(0.5, this.guy.clipDuration)) : 0.025 * Math.sin(time * 2);
    const upright = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.19 + sway, yaw + Math.PI / 2, -0.09, 'YXZ'));
    this.bag.quaternion.copy(handAngle.invert().multiply(upright));
    this.bag.visible = true;
  }

  private repair(): void {
    const t = this.guy.clipTime;
    const spine = this.guy.bone('Spine');
    const yaw = this.mechanic.rot;
    if (spine) {
      const across = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      this.guyPose.turn(spine, new THREE.Quaternion().setFromAxisAngle(across, 0.76));
    }
    for (const side of ['Left', 'Right'] as const) {
      const upper = this.guy.bone(side + 'Arm'), lower = this.guy.bone(side + 'ForeArm'), hand = this.guy.bone(side + 'Hand');
      if (!upper || !lower || !hand) continue;
      const left = side === 'Left';
      const sweep = Math.sin(t * (left ? 4.2 : 3.3) + (left ? 0.3 : 1.8));
      const reach = offsetTown(this.garageCar, (left ? 0.4 : 0.51) + 0.045 * sweep, (left ? 1.49 : 1.24) + 0.075 * sweep);
      const target = new THREE.Vector3(reach.x, this.garageCar.y + 0.82 + 0.035 * sweep, reach.z);
      const animated = hand.getWorldPosition(new THREE.Vector3());
      target.lerp(animated, 0.07);
      this.guyPose.limb(upper, lower, hand, target);
    }
  }

  private updateFootball(time: number, step: number, phase: Phase, observer: GroundPoint, seek: boolean): void {
    const group = this.footballer.group;
    const wasVisible = group.visible;
    const last = this.pitch[this.pitch.length - 1];
    const period = last.start + last.duration;
    const cycle = THREE.MathUtils.euclideanModulo(time, period);
    const leg = this.pitch.findLast(part => part.start <= cycle) ?? this.pitch[0];
    group.visible = (phase === 'day' || phase === 'evening') && near(leg.from, observer, group.visible);
    if (this.ball) this.ball.visible = false;
    if (!group.visible) return;

    const local = cycle - leg.start, strike = local - TURN - DRIBBLE;
    let yaw = leg.yaw, travel = 0, roll = 0, hop = 0, clip = 'Idle';
    let clipPhase: number | undefined;
    let contact: { side: Side; strength: number } | undefined;
    if (local < TURN) {
      yaw = blendYaw(leg.previousYaw, yaw, smoothstep(0.04, TURN - 0.18, local));
      if (local < TURN - 0.21) clip = 'Dribble';
    } else if (strike < 0) {
      const u = (local - TURN) / DRIBBLE;
      clip = 'Dribble';
      clipPhase = u;
      travel = SHORT_DRIBBLE * smoothstep(0, 1, u);
      // The ball coasts between the four pushes in the source dribble.
      const taps = TAPS.reduce((sum, tap) => {
        const t = clamp((u - tap) / Math.min(1 - tap, 0.21), 0, 1);
        return sum + t * (2 - t);
      }, 0);
      roll = SHORT_DRIBBLE * (0.23 * u + 0.77 * taps / 4);
      TAPS.forEach((tap, index) => {
        const strength = 1 - smoothstep(0.005, 0.063, Math.abs(u - tap));
        if (strength > 0) contact = { side: index % 2 === 0 ? 'Left' : 'Right', strength };
      });
    } else {
      const release = strike - KICK * KICK_CONTACT;
      const coast = clamp(release / (leg.recover * 0.85), 0, 1);
      roll = lerp(SHORT_DRIBBLE, leg.distance, coast * (2 - coast));
      const bounce = clamp(release / 0.39, 0, 1);
      hop = 0.12 * 4 * bounce * (1 - bounce);
      travel = lerp(SHORT_DRIBBLE, leg.distance, smoothstep(RUN_AFTER, RUN_AFTER + leg.recover, strike));
      if (strike < KICK) {
        clip = 'Kick';
        clipPhase = strike / KICK;
        contact = { side: 'Left', strength: 1 - smoothstep(0.018, 0.1, Math.abs(clipPhase - KICK_CONTACT)) };
      } else if (strike < RUN_AFTER + leg.recover - 0.05) {
        clip = 'Dribble';
      }
    }

    const rooted = this.footballer.group;
    const fwdX = Math.sin(yaw), fwdZ = Math.cos(yaw);
    const actor = between(leg.from, leg.to, travel / leg.distance);
    actor.x -= fwdX * BALL_GAP + fwdZ * 0.12;
    actor.z -= fwdZ * BALL_GAP - fwdX * 0.12;
    this.put(rooted, actor, yaw);

    this.footballPose.reset();
    this.footballer.play(clip);
    this.footballer.update(0);
    const duration = this.footballer.clipDuration;
    const settle = seek || !wasVisible;
    if (clipPhase !== undefined) alignAnimation(this.footballer, Math.min(clipPhase * duration, duration - 0.00001), settle);
    else if (settle) alignAnimation(this.footballer, local, true);
    else this.footballer.update(step * (clip === 'Dribble' && local < TURN ? 0.58 : 1));
    if (!this.footballer.bone('Hips')) return;

    if (!this.ball) {
      this.ball = makeFootball();
      this.ball.name = 'town:football';
      this.world.group.add(this.ball);
    }
    this.ball.visible = true;
    this.put(this.ball, between(leg.from, leg.to, roll / leg.distance), 0, BALL_R + hop);
    const axis = new THREE.Vector3(this.roundRoll.x, this.roundRoll.y, this.roundRoll.z).normalize();
    const angle = 2 * Math.acos(clamp(this.roundRoll.w, -1, 1)) * Math.floor(time / period);
    this.ball.quaternion.copy(ballRotation(leg.yaw, roll).multiply(leg.roll))
      .multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
    if (contact && contact.strength > 0) this.footContact(contact.side, contact.strength, this.ball.position, fwdX, fwdZ);
  }

  private footContact(side: Side, strength: number, ball: THREE.Vector3, fx: number, fz: number): void {
    const thigh = this.footballer.bone(side + 'UpLeg'), shin = this.footballer.bone(side + 'Leg');
    const ankle = this.footballer.bone(side + 'Foot'), toe = this.footballer.bone(side + 'ToeBase');
    if (!thigh || !shin || !ankle || !toe) return;
    const toeAt = toe.getWorldPosition(new THREE.Vector3());
    const wanted = ball.clone().add(new THREE.Vector3(-fx * 0.13, -0.033, -fz * 0.13));
    const correction = wanted.sub(toeAt);
    // Keep the asset's swing and plant. A short reach adjustment places the toe at the skin of the ball.
    correction.clampLength(0, 0.32).multiplyScalar(strength);
    const footAngle = ankle.getWorldQuaternion(new THREE.Quaternion());
    this.footballPose.limb(thigh, shin, ankle, ankle.getWorldPosition(new THREE.Vector3()).add(correction));
    this.footballPose.turn(ankle, footAngle.multiply(ankle.getWorldQuaternion(new THREE.Quaternion()).invert()));
  }
}
