import * as THREE from 'three';
import { mulberry32 } from '../core/math';
import { makeCowPatShape } from './CowPatShape';

const LIMIT = 48;
const GRAVITY = 9.81;
const AIR_WIDTH = 0.6;
const AIR_BOTTOM = -0.047;
const FORM_TIME = 0.13;
const SETTLE_TIME = 0.14;

type Pat = {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  shape: Float32Array;
  vx: number;
  vy: number;
  age: number;
  vz: number;
  settleLeft: number;
  stretch: number;
};

function flightScale(age: number): number {
  return THREE.MathUtils.smoothstep(age, 0, FORM_TIME);
}

export class CowPats {
  readonly group = new THREE.Group();
  private readonly pats: Pat[] = [];
  private readonly active = new Set<Pat>();
  private readonly random = mulberry32(4817);
  private material?: THREE.MeshLambertMaterial;
  private next = 0;

  constructor(private readonly heightAt: (x: number, z: number) => number = () => 0) {}

  release(origin: THREE.Vector3, vx: number, vz: number): void {
    let pat = this.pats[this.next];
    if (!pat) {
      const geometry = makeCowPatShape(this.random);
      const material = this.material ??= new THREE.MeshLambertMaterial({ vertexColors: true });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'cowpat';
      mesh.castShadow = mesh.receiveShadow = true;
      const shape = (geometry.attributes.position.array as Float32Array).slice();
      pat = { mesh, shape, vx: 0, vy: 0, vz: 0, age: 0, settleLeft: 0, stretch: 0 };
      this.pats[this.next] = pat;
      this.group.add(mesh);
    }
    this.next = (this.next + 1) % LIMIT;

    const { mesh, shape } = pat;
    const positions = mesh.geometry.attributes.position;
    (positions.array as Float32Array).set(shape);
    // Draw out a compact soft mass before it spreads onto the ground.
    for (let i = 0; i < positions.count; i++) {
      const y = positions.getY(i);
      if (y >= 0) continue;
      const r = Math.min(1, Math.hypot(positions.getX(i), positions.getZ(i)) / 0.155);
      positions.setY(i, THREE.MathUtils.lerp(AIR_BOTTOM, y, r));
    }
    positions.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingSphere();
    mesh.matrixAutoUpdate = true;
    mesh.position.copy(origin);
    mesh.rotation.y = this.random() * 2 * Math.PI;
    mesh.scale.set(0.18, 0.32, 0.18);
    pat.age = 0;
    pat.vx = vx * 0.6;
    pat.vz = vz * 0.6;
    pat.vy = -0.7;
    pat.settleLeft = 0;
    this.active.add(pat);
  }

  update(dt: number): void {
    if (dt <= 0 || this.active.size === 0) return;
    for (const pat of this.active) {
      let left = dt;
      while (pat.settleLeft === 0 && left > 0) {
        left -= this.fall(pat, Math.min(left, 0.05));
      }
      if (pat.settleLeft === 0) continue;
      pat.settleLeft = Math.max(0, pat.settleLeft - left);
      const fraction = pat.settleLeft / SETTLE_TIME;
      const remaining = fraction * fraction;
      const width = THREE.MathUtils.lerp(1, AIR_WIDTH, remaining);
      pat.mesh.scale.set(width, 1 + pat.stretch * remaining, width);
      if (pat.settleLeft === 0) {
        pat.mesh.updateMatrix();
        pat.mesh.matrixAutoUpdate = false;
        this.active.delete(pat);
      }
    }
  }

  private fall(pat: Pat, dt: number): number {
    const p = pat.mesh.position;
    const x = p.x + pat.vx * dt, z = p.z + pat.vz * dt;
    const y = p.y + (pat.vy - 0.5 * GRAVITY * dt) * dt;
    const formed = flightScale(pat.age + dt);
    const height = 0.32 + 1.3 * formed;
    if (y + AIR_BOTTOM * height > this.heightAt(x, z)) {
      pat.age += dt;
      const width = THREE.MathUtils.lerp(0.18, AIR_WIDTH, formed);
      pat.mesh.scale.set(width, height, width);
      p.set(x, y, z);
      pat.vy -= GRAVITY * dt;
      return dt;
    }

    // Locate first contact within the step before fixing the landing point.
    let lo = 0, hi = dt;
    for (let i = 0; i < 7; i++) {
      const t = (lo + hi) / 2;
      const floor = this.heightAt(p.x + pat.vx * t, p.z + pat.vz * t);
      const bottom = AIR_BOTTOM * (0.32 + 1.3 * flightScale(pat.age + t));
      if (p.y + (pat.vy - 0.5 * GRAVITY * t) * t + bottom > floor) lo = t;
      else hi = t;
    }
    this.land(pat, p.x + pat.vx * hi, p.z + pat.vz * hi);
    return hi;
  }

  private land(pat: Pat, x: number, z: number): void {
    const { mesh, shape } = pat;
    const floor = this.heightAt(x, z);
    const c = Math.cos(mesh.rotation.y), s = Math.sin(mesh.rotation.y);
    const positions = mesh.geometry.attributes.position;
    let relief = 0;
    // Form the footprint over the local relief once. The buried skirt keeps the edges in contact.
    for (let i = 0; i < positions.count; i++) {
      const dx = shape[i * 3], dz = shape[i * 3 + 2];
      const offset = this.heightAt(x + c * dx + s * dz, z - s * dx + c * dz) - floor;
      positions.setY(i, shape[i * 3 + 1] + offset);
      relief = Math.max(relief, Math.abs(offset));
    }
    positions.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingSphere();
    mesh.position.set(x, floor, z);
    mesh.scale.set(1, 1, 1);
    pat.settleLeft = SETTLE_TIME;
    pat.stretch = Math.min(0.48, 0.012 / Math.max(0.001, relief));
  }
}
