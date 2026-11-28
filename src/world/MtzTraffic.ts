import * as THREE from 'three';
import { clamp } from '../core/math';
import type { Collider } from './Props';
import type { VehicleModel } from './Vehicles';

export interface MtzRig {
  trailer: THREE.Group;
  steering: THREE.Object3D[];
  turntable: THREE.Object3D;
  trailerAxles: VehicleModel['axles'];
  hitchZ: number;
  tongueLength: number;
  trailerWheelbase: number;
  tractorWheelbase: number;
  trailerWidth: number;
  trailerLength: number;
  trailerRearZ: number;
}
type Wheel = { pivot: THREE.Object3D; r: number; rest: THREE.Vector3; last: THREE.Vector3 };
type LanePoint = (d: number) => { x: number; z: number };
type Height = (x: number, z: number) => number;

function wheelsIn(axles: { pivot: THREE.Object3D; r: number }[], frame: THREE.Object3D): Wheel[] {
  return axles.map(a => ({
    ...a, rest: frame.worldToLocal(a.pivot.getWorldPosition(new THREE.Vector3())), last: new THREE.Vector3(),
  }));
}

function markerHeight(frame: THREE.Object3D, name: string): number | undefined {
  const marker = frame.getObjectByName(name);
  return marker && frame.worldToLocal(marker.getWorldPosition(new THREE.Vector3())).y;
}

export class MtzTraffic {
  readonly group: THREE.Group;
  readonly rearExtent: number;
  private readonly trailerCenterZ: number;

  private readonly wheels: Wheel[];
  private readonly tractorFront: Wheel[];
  private readonly tractorRear: Wheel[];
  private readonly trailerFront: Wheel[];
  private readonly trailerRear: Wheel[];
  private readonly rearZ: number;
  private readonly hitchY: number;
  private readonly eyeY: number;
  private readonly tongueRadius: number;

  private readonly hitch = new THREE.Vector3();
  private readonly lastHitch = new THREE.Vector3();
  private readonly front = new THREE.Vector3();
  private readonly rear = new THREE.Vector3();
  private readonly sample = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly turnQ = new THREE.Quaternion();
  private trailerYaw = 0;

  constructor(private readonly tractor: VehicleModel, readonly rig: MtzRig) {
    const { trailer, turntable } = rig;
    this.group = trailer;
    const tractorWheels = wheelsIn(tractor.axles, tractor.group);
    this.tractorFront = tractorWheels.filter(wheel => rig.steering.some(joint => joint.getObjectById(wheel.pivot.id)));
    this.tractorRear = tractorWheels.filter(wheel => !this.tractorFront.includes(wheel));
    this.rearZ = this.tractorRear.reduce((sum, wheel) => sum + wheel.rest.z, 0) / this.tractorRear.length;

    this.trailerFront = wheelsIn(rig.trailerAxles.filter(a => turntable.getObjectById(a.pivot.id)), turntable);
    this.trailerRear = wheelsIn(rig.trailerAxles.filter(a => !turntable.getObjectById(a.pivot.id)), trailer);
    this.wheels = [...tractorWheels, ...this.trailerFront, ...this.trailerRear];
    this.eyeY = markerHeight(turntable, 'MtzTowEye') ?? 0;
    this.hitchY = markerHeight(tractor.group, 'MtzHitch') ?? turntable.position.y + this.eyeY;
    this.tongueRadius = Math.hypot(rig.tongueLength, this.eyeY);
    this.trailerCenterZ = rig.trailerRearZ + rig.trailerLength / 2;
    this.rearExtent = Math.max(tractor.length / 2, -rig.hitchZ + rig.tongueLength - rig.trailerRearZ);
  }

  /** Replay the approach, so a rig entering a bend already has the right articulation. */
  reset(lane: LanePoint, d: number, dir: number, height: Height): void {
    const history = Math.ceil((this.rig.tongueLength + this.rig.trailerWheelbase) * 5);
    this.poseTractor(lane, d - dir * history, dir, height, 0, 0, 0);
    const yaw = this.tractor.group.rotation.y;
    this.front.set(this.hitch.x - Math.sin(yaw) * this.rig.tongueLength, this.hitch.y,
      this.hitch.z - Math.cos(yaw) * this.rig.tongueLength);
    this.rear.copy(this.front).addScaledVector(this.offset.set(Math.sin(yaw), 0, Math.cos(yaw)), -this.rig.trailerWheelbase);
    this.poseTrailer(this.hitch, height);
    for (let i = history * 4 - 1; i >= 0; i--) {
      this.poseTractor(lane, d - dir * i / 4, dir, height, 0, 0, 0);
      this.poseTrailer(this.hitch, height);
    }
    this.lastHitch.copy(this.hitch);
    this.updateWheels(false);
  }

  move(lane: LanePoint, d: number, dir: number, height: Height, dx: number, dz: number, yawOffset: number): void {
    this.poseTractor(lane, d, dir, height, dx, dz, yawOffset);
    const distance = this.lastHitch.distanceTo(this.hitch);
    if (distance < 1e-7) return;
    const steps = Math.ceil(distance / 0.25);
    for (let i = 1; i <= steps; i++) {
      this.sample.lerpVectors(this.lastHitch, this.hitch, i / steps);
      this.poseTrailer(this.sample, height);
    }
    this.lastHitch.copy(this.hitch);
    this.updateWheels(true);
  }

  /** The box covers the trailer body. Its yaw and velocity are independent of the tractor. */
  collider(col: Collider, dt: number): void {
    this.center.set(0, 0, this.trailerCenterZ).applyQuaternion(this.group.quaternion).add(this.group.position);
    col.vx = dt > 0 ? (this.center.x - col.x) / dt : 0;
    col.vz = dt > 0 ? (this.center.z - col.z) / dt : 0;
    col.x = this.center.x; col.z = this.center.z; col.rot = this.trailerYaw;
  }

  private poseTractor(lane: LanePoint, d: number, dir: number, height: Height, dx: number, dz: number, yawOffset: number): void {
    const station = d + dir * this.rearZ;
    const { x, z } = lane(station);
    const a = lane(station - dir * 2), b = lane(station - dir), c = lane(station + dir), e = lane(station + dir * 2);
    const yaw = Math.atan2(c.x - b.x, c.z - b.z) + yawOffset;
    const turn = Math.atan2((b.z - a.z) * (e.x - c.x) - (b.x - a.x) * (e.z - c.z),
      (b.x - a.x) * (e.x - c.x) + (b.z - a.z) * (e.z - c.z));
    const curvature = turn / Math.max(0.5, Math.hypot(c.x - b.x, c.z - b.z) + 1);
    const group = this.tractor.group;
    const sx = Math.sin(yaw), cz = Math.cos(yaw);
    const originX = x - sx * this.rearZ + dx, originZ = z - cz * this.rearZ + dz;
    const frontY = this.axleHeight(this.tractorFront, originX, originZ, yaw, height);
    const rearY = this.axleHeight(this.tractorRear, originX, originZ, yaw, height);
    const pitch = -Math.atan2(frontY - rearY, this.rig.tractorWheelbase);
    group.position.set(originX, rearY + Math.sin(pitch) * this.rearZ, originZ);
    group.rotation.set(pitch, yaw, 0, 'YXZ');
    this.hitch.set(0, this.hitchY, this.rig.hitchZ).applyQuaternion(group.quaternion).add(group.position);
    for (const joint of this.rig.steering) {
      const wheel = this.tractorFront.find(w => joint.getObjectById(w.pivot.id));
      const track = wheel?.rest.x ?? joint.position.x;
      joint.rotation.y = clamp(Math.atan2(curvature * this.rig.tractorWheelbase, 1 - curvature * track), -0.62, 0.62);
    }
  }

  private poseTrailer(hitch: THREE.Vector3, height: Height): void {
    const frontYaw = Math.atan2(hitch.x - this.front.x, hitch.z - this.front.z);
    const sx = Math.sin(frontYaw), cz = Math.cos(frontYaw);
    let y = this.front.y, x = this.front.x, z = this.front.z, span = this.rig.tongueLength;
    // Iterate the terrain sample and horizontal drawbar projection with the same prior axle position.
    for (let i = 0; i < 4; i++) {
      y = this.axleHeight(this.trailerFront, x, z, frontYaw, height);
      const rise = clamp(hitch.y - y, -this.tongueRadius * 0.95, this.tongueRadius * 0.95);
      y = hitch.y - rise;
      span = Math.sqrt(this.tongueRadius ** 2 - rise ** 2);
      x = hitch.x - sx * span; z = hitch.z - cz * span;
    }

    // Each axle follows the point pulling it. The unsteered rear axle cuts across the bend.
    const yaw = Math.atan2(x - this.rear.x, z - this.rear.z);
    const rx = x - Math.sin(yaw) * this.rig.trailerWheelbase, rz = z - Math.cos(yaw) * this.rig.trailerWheelbase;
    const { turntable, trailerWheelbase } = this.rig;
    const rearY = this.axleHeight(this.trailerRear, rx, rz, yaw, height, trailerWheelbase) + turntable.position.y;
    const pitch = -Math.atan2(y - rearY, trailerWheelbase);
    this.front.set(x, y, z);
    this.rear.set(rx, rearY, rz);
    this.trailerYaw = yaw;
    this.group.rotation.set(pitch, yaw, 0, 'YXZ');
    this.group.position.copy(this.front).sub(this.offset.copy(turntable.position).applyQuaternion(this.group.quaternion));

    // The drawbar and front axle share the turntable. Aim the eye at the actual 3D hitch.
    const drawbarPitch = Math.atan2(this.eyeY, this.rig.tongueLength) - Math.atan2(hitch.y - y, span);
    this.turnQ.setFromEuler(this.euler.set(drawbarPitch, frontYaw, 0, 'YXZ'));
    turntable.quaternion.copy(this.group.quaternion).invert().multiply(this.turnQ);
  }

  private axleHeight(wheels: Wheel[], x: number, z: number, yaw: number, height: Height, zShift = 0): number {
    const sx = Math.sin(yaw), cz = Math.cos(yaw);
    let y = 0;
    for (const { rest, r } of wheels) {
      const dz = rest.z + zShift;
      y += height(x + rest.x * cz + dz * sx, z - rest.x * sx + dz * cz) - (rest.y - r);
    }
    return y / wheels.length;
  }

  private updateWheels(roll: boolean): void {
    for (const wheel of this.wheels) {
      wheel.pivot.getWorldPosition(this.sample);
      if (roll) {
        const dx = this.sample.x - wheel.last.x, dy = this.sample.y - wheel.last.y, dz = this.sample.z - wheel.last.z;
        const frame = wheel.pivot.parent!;
        frame.getWorldQuaternion(this.turnQ);
        this.offset.set(0, 0, 1).applyQuaternion(this.turnQ);
        // A collision can move a tire sideways. Only its longitudinal travel spins it.
        const ds = dx * this.offset.x + dy * this.offset.y + dz * this.offset.z;
        if (Math.hypot(dx, dz) > 1e-6) wheel.pivot.rotation.x = (wheel.pivot.rotation.x + ds / wheel.r) % (Math.PI * 2);
      } else {
        wheel.pivot.rotation.x = 0;
      }
      wheel.last.copy(this.sample);
    }
  }
}
