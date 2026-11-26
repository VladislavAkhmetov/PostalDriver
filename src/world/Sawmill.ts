import * as THREE from 'three';
import { damp } from '../core/math';
import { buildDevyatka } from './Devyatka';
import type { Ground } from './Ground';
import { Person } from './People';
import type { Collider } from './Props';
import type { Actor, Traffic } from './Traffic';

/**
 * Mars and Snickers block the track by the sawmill with their green 2109 and a sawlog.
 * The yard is part of the static world. The twins and their roadblock appear only on story days.
 */
export class SawmillBlock {
  readonly group = new THREE.Group();
  /** Middle of the block on the road. */
  readonly pos = new THREE.Vector3();
  readonly mars = new Person('mars', {});
  readonly snickers = new Person('snickers', {});
  private readonly twins = [this.mars, this.snickers];
  private readonly cols: Collider[] = [];
  private readonly actors: Actor[] = [];
  private readonly back: number;
  on = false;

  constructor(ground: Ground, readonly s: number, private people: Person[], private dynamic: Collider[], private traffic: Traffic) {
    const f = ground.main.frame(s);
    const ry = Math.atan2(f.tx, f.tz);
    const at = (along: number, lat: number) => {
      const x = f.x + f.tx * along + f.rx * lat, z = f.z + f.tz * along + f.rz * lat;
      return new THREE.Vector3(x, ground.height(x, z), z);
    };
    this.pos.copy(at(0, 0));
    const car = buildDevyatka();
    const carAt = at(0, 0.55), carYaw = ry + Math.PI / 2 + 0.12;
    car.group.position.copy(carAt);
    car.group.rotation.y = carYaw;
    this.group.add(car.group);
    this.cols.push({ x: carAt.x, z: carAt.z, r: Math.hypot(car.width, car.length) / 2,
      hw: car.width / 2, hd: car.length / 2, rot: carYaw, box: true });
    this.actors.push({ x: carAt.x, z: carAt.z, vx: 0, vz: 0, yaw: carYaw, hw: car.width / 2, hl: car.length / 2 });
    // The log closes the gap between the hatchback and the opposite verge.
    {
      const p = at(0, -4.6);
      const yaw = ry + 1.2;
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 6.4, 8), new THREE.MeshLambertMaterial({ color: '#7a5e44' }));
      log.rotation.set(Math.PI / 2, 0, 0);
      const holder = new THREE.Group();
      holder.position.set(p.x, p.y + 0.3, p.z);
      holder.rotation.y = yaw;
      holder.add(log);
      this.group.add(holder);
      this.cols.push({ x: p.x, z: p.z, r: 3.3, hw: 0.36, hd: 3.2, rot: yaw, box: true });
    }
    this.back = ry + Math.PI;
    const place = (person: Person, along: number, lat: number) => {
      const p = at(along, lat);
      person.group.position.copy(p);
      person.group.rotation.y = this.back;
      this.group.add(person.group);
      this.cols.push({ x: p.x, z: p.z, r: 0.35, hw: 0, hd: 0, rot: 0, box: false });
    };
    place(this.mars, -3.8, 0.8);
    place(this.snickers, -2.6, 2.8);
    this.group.visible = false;
  }

  /** Put the block on the road for the day, or take it away. */
  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (!on) this.stopMarsGesture();
    this.group.visible = on;
    const swap = <T>(list: T[], items: T[]) => {
      for (const it of items) {
        const i = list.indexOf(it);
        if (on && i < 0) list.push(it);
        if (!on && i >= 0) list.splice(i, 1);
      }
    };
    swap(this.dynamic, this.cols);
    swap(this.traffic.actors, this.actors);
    swap(this.people, this.twins);
    this.traffic.closedAt = on ? this.s : null;
  }

  marsGesture(clip: 'Point' | 'Gesture'): void {
    this.mars.gesture(clip, clip === 'Point' ? 'Gesture' : 'Point', 'Talking');
  }

  stopMarsGesture(): void { this.mars.stopGesture(); }

  /** The twins keep their eyes on the van while it is near. */
  update(dt: number, van: THREE.Vector3): void {
    if (!this.on) return;
    for (const twin of this.twins) {
      const g = twin.group;
      const dx = van.x - g.position.x, dz = van.z - g.position.z;
      const want = Math.hypot(dx, dz) < 70 ? Math.atan2(dx, dz) : this.back;
      let d = want - g.rotation.y;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      g.rotation.y = damp(g.rotation.y, g.rotation.y + d, 2.5, dt);
    }
  }
}
