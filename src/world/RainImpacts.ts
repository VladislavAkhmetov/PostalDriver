import * as THREE from 'three';
import { clamp } from '../core/math';
import type { Ground } from './Ground';
import type { RainFrame } from './Rain';

const CAPACITY = 64;
const FALL_TIME = 0.058;
const CELL = 1;

const vertexShader = /* glsl */ `
  uniform vec2 halfViewport;
  uniform vec3 tint;
  attribute vec3 tail;
  attribute vec3 head;
  attribute vec2 style;
  varying vec2 vProfile;
  varying vec4 vColor;
  #include <fog_pars_vertex>

  void main() {
    vec4 a = modelViewMatrix * vec4(tail, 1.0);
    vec4 b = modelViewMatrix * vec4(head, 1.0);
    if (max(a.z, b.z) > -0.5) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec4 ca = projectionMatrix * a;
    vec4 cb = projectionMatrix * b;
    vec2 axis = (cb.xy / cb.w - ca.xy / ca.w) * halfViewport;
    vec2 normal = vec2(-axis.y, axis.x) / max(0.001, length(axis));
    vec4 mvPosition = mix(a, b, position.x);
    gl_Position = projectionMatrix * mvPosition;
    // Negative opacity marks the incoming thread. Rebounding drops spread after contact.
    float halfWidth = style.x < 0.0 ? 0.62 : mix(0.80, 1.06, style.y);
    gl_Position.xy += normal * (position.y * halfWidth) / halfViewport * gl_Position.w;
    vProfile = position.xy;
    vColor = vec4(tint * mix(vec3(0.46, 0.41, 0.33), vec3(0.67, 0.78, 0.83), style.y), abs(style.x));
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  varying vec2 vProfile;
  varying vec4 vColor;
  #include <fog_pars_fragment>

  void main() {
    float sides = 1.0 - smoothstep(0.18, 1.0, abs(vProfile.y));
    float ends = smoothstep(0.0, 0.42, vProfile.x) * (1.0 - smoothstep(0.73, 1.0, vProfile.x));
    gl_FragColor = vec4(vColor.rgb, vColor.a * sides * ends);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

interface RoadSurface {
  positions: ArrayLike<number>;
  cover?: THREE.BufferAttribute;
  wood: boolean;
}

interface SurfaceHit {
  y: number;
  slopeX: number; slopeZ: number;
  cover: number; wood: boolean;
}

interface Jet {
  x: number; z: number;
  rise: number; peak: number;
}

interface Impact extends SurfaceHit {
  x: number; z: number;
  wx: number; wz: number;
  age: number; life: number;
  jets: Jet[];
}

const cellKey = (x: number, z: number): number => x * 65536 + z;

export class RainImpacts {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly bridge: ReturnType<Ground['main']['frame']>;
  private readonly slabY: number;
  private readonly surfaces: RoadSurface[] = [];
  private readonly cells = new Map<number, number[]>();
  private indexed = false;
  private readonly jetSurface: SurfaceHit = { y: 0, slopeX: 0, slopeZ: 0, cover: 0, wood: false };
  private readonly impacts: Impact[] = Array.from({ length: CAPACITY }, () => ({
    x: 0, y: 0, z: 0, slopeX: 0, slopeZ: 0, cover: 0, wood: false,
    wx: 0, wz: 0, age: 0, life: 0,
    jets: Array.from({ length: 3 }, () => ({ x: 0, z: 0, rise: 0, peak: 0 })),
  }));
  private readonly strokes = new Float32Array(CAPACITY * 3 * 8);
  private readonly strokeBuffer = new THREE.InstancedInterleavedBuffer(this.strokes, 8).setUsage(THREE.DynamicDrawUsage);
  private cursor = 0;
  private pending = 0;

  constructor(ground: Ground) {
    this.bridge = ground.main.frame(ground.marks.bridge);
    // World.buildRiver: the 35 cm slab sits 22 cm below the deck datum.
    this.slabY = ground.waterY + 2.4 - 0.22 + 0.35 / 2;

    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex([0, 2, 1, 1, 2, 3]);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], 3));
    geometry.setAttribute('tail', new THREE.InterleavedBufferAttribute(this.strokeBuffer, 3, 0));
    geometry.setAttribute('head', new THREE.InterleavedBufferAttribute(this.strokeBuffer, 3, 3));
    geometry.setAttribute('style', new THREE.InterleavedBufferAttribute(this.strokeBuffer, 2, 6));
    geometry.instanceCount = 0;
    const uniforms = {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      halfViewport: { value: new THREE.Vector2(1, 1) },
      tint: { value: new THREE.Color() },
    };
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      uniforms, vertexShader, fragmentShader, fog: true, transparent: true, depthWrite: false,
    }));
    this.mesh.name = 'rain:impacts';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    const viewport = new THREE.Vector4();
    this.mesh.onBeforeRender = (renderer) => {
      renderer.getCurrentViewport(viewport);
      uniforms.halfViewport.value.set(viewport.z * 0.5, viewport.w * 0.5);
    };
  }

  /** Index the rendered, world-space road triangles once, including flattened puddle bowls. */
  private indexRoads(scene: THREE.Object3D): void {
    scene.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const wood = node.name.startsWith('road:wood@');
      const cover = node.geometry.getAttribute('puddleMask') as THREE.BufferAttribute | undefined;
      if (!wood && !(cover && /^road:(dirt|mud)@/.test(node.name))) return;
      const positions = node.geometry.getAttribute('position').array;
      const id = this.surfaces.length;
      this.surfaces.push({ positions, cover, wood });
      for (let i = 0; i < positions.length; i += 9) {
        const ax = positions[i], bx = positions[i + 3], cx = positions[i + 6];
        const az = positions[i + 2], bz = positions[i + 5], cz = positions[i + 8];
        const x0 = Math.floor(Math.min(ax, bx, cx) / CELL), x1 = Math.floor(Math.max(ax, bx, cx) / CELL);
        const z0 = Math.floor(Math.min(az, bz, cz) / CELL), z1 = Math.floor(Math.max(az, bz, cz) / CELL);
        for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
          const key = cellKey(x, z);
          const cell = this.cells.get(key);
          if (cell) cell.push(id, i);
          else this.cells.set(key, [id, i]);
        }
      }
    });
    this.indexed = true;
  }

  private surfaceAt(x: number, z: number, out: SurfaceHit): boolean {
    const bridge = this.bridge;
    const dx = x - bridge.x, dz = z - bridge.z;
    const along = Math.abs(dx * bridge.tx + dz * bridge.tz);
    const across = Math.abs(dx * bridge.rx + dz * bridge.rz);
    // Raised wheel guards start at 2.31 m. Keep the spray inside them.
    if (along < 17.1 && across >= 2.18 && across < 2.79) return false;
    let y = along < 16.9 && across < 2.18 ? this.slabY : -Infinity;
    let wood = true, cover = 0, slopeX = 0, slopeZ = 0;

    const cell = this.cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (cell) for (let j = 0; j < cell.length; j += 2) {
      const surface = this.surfaces[cell[j]], p = surface.positions, i = cell[j + 1];
      const ux = p[i + 3] - p[i], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vz = p[i + 8] - p[i + 2];
      const det = ux * vz - uz * vx;
      if (Math.abs(det) < 1e-6) continue;
      const rx = x - p[i], rz = z - p[i + 2];
      const u = (rx * vz - rz * vx) / det, v = (ux * rz - uz * rx) / det;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const uy = p[i + 4] - p[i + 1], vy = p[i + 7] - p[i + 1];
      const top = p[i + 1] + u * uy + v * vy;
      if (top < y) continue;
      y = top;
      slopeX = (uy * vz - uz * vy) / det;
      slopeZ = (ux * vy - uy * vx) / det;
      wood = surface.wood;
      const mask = surface.cover;
      const k = i / 3;
      cover = mask ? (1 - u - v) * mask.getX(k) + u * mask.getX(k + 1) + v * mask.getX(k + 2) : 0;
    }
    if (y === -Infinity) return false;
    out.y = y + 0.012;
    out.wood = wood;
    out.cover = cover;
    out.slopeX = slopeX;
    out.slopeZ = slopeZ;
    return true;
  }

  private launchJets(hit: Impact, scale: number): void {
    const angle = Math.random() * 2 * Math.PI;
    const { wood, jets } = hit;
    for (let j = 0; j < (wood ? 3 : 2); j++) {
      const jet = jets[j];
      const reach = (wood ? 0.092 : 0.067) * scale * (1 - j * 0.12);
      jet.x = Math.cos(angle + j * 2.35) * reach;
      jet.z = Math.sin(angle + j * 2.35) * reach;
      jet.peak = (wood ? 0.075 : 0.044) * scale * (0.75 + j * 0.17);
      jet.rise = hit.slopeX * jet.x + hit.slopeZ * jet.z;
      // Clear the next triangle at ruts and bridge seams. Sample the jet's end once at launch.
      const end = this.jetSurface;
      if (this.surfaceAt(hit.x + jet.x, hit.z + jet.z, end)) {
        jet.rise = Math.max(jet.rise, end.y - hit.y + 0.004);
      }
    }
  }

  update(dt: number, f: RainFrame, density: number, gust: number, snowing: boolean, scene: THREE.Object3D | null): void {
    if (snowing) {
      for (const hit of this.impacts) hit.life = 0;
      this.pending = 0;
      this.mesh.visible = false;
      this.mesh.geometry.instanceCount = 0;
      return;
    }
    const strength = clamp((f.rain - 0.024) / 0.976, 0, 1);
    const rate = 175 * density * Math.sqrt(strength);
    if (rate > 0 && scene) {
      if (!this.indexed) this.indexRoads(scene);
      const step = Math.min(dt, 0.10);
      const total = this.pending + step * rate;
      const births = Math.floor(total);
      this.pending = total - births;
      const sin = Math.sin(f.yaw), cos = Math.cos(f.yaw);
      const soilWet = clamp((f.wet - 0.18) / 0.3, 0, 1);
      for (let j = births - 1; j >= 0; j--) {
        // Preserve the subframe birth times when several drops appear in one update.
        const age = (j + this.pending) / rate;
        const reach = 3.2 + Math.random() * 9.3;
        const side = (Math.random() * 2 - 1) * (1.45 + reach * 0.13);
        const x = f.cam.x - sin * reach + cos * side - f.vx * age;
        const z = f.cam.z - cos * reach - sin * side - f.vz * age;
        if (-(x - f.px) * sin - (z - f.pz) * cos < 2.7) continue;

        const hit = this.impacts[this.cursor];
        if (!this.surfaceAt(x, z, hit) || hit.cover > 0.25 || (!hit.wood && Math.random() >= soilWet)) continue;
        hit.x = x;
        hit.z = z;
        hit.age = age - dt;
        const scale = 0.8 + 0.45 * Math.random();
        hit.life = (hit.wood ? 0.155 : 0.12) * scale;
        this.launchJets(hit, scale);
        hit.wx = gust * 5.5;
        hit.wz = gust * 3.2;
        this.cursor = (this.cursor + 1) % CAPACITY;
      }
    } else {
      this.pending = 0;
    }

    const fade = Math.min(1, strength * 14);
    let count = 0;
    for (const hit of this.impacts) {
      if (!hit.life) continue;
      hit.age += dt;
      if (hit.age >= FALL_TIME + hit.life) { hit.life = 0; continue; }
      if (!fade) continue;
      const dx = hit.x - f.px, dz = hit.z - f.pz;
      if (dx * dx + dz * dz < 2.65 ** 2) continue;
      if (hit.age < FALL_TIME) {
        const remaining = FALL_TIME - hit.age;
        const headX = hit.x - hit.wx * remaining, headZ = hit.z - hit.wz * remaining;
        const headY = hit.y + remaining * 10.5;
        this.stroke(count++, headX - hit.wx * 0.009, headY + 0.095, headZ - hit.wz * 0.009,
          headX, headY, headZ, -(hit.wood ? 0.44 : 0.35) * fade, hit.wood);
        continue;
      }
      const t = (hit.age - FALL_TIME) / hit.life;
      const tail = Math.max(0, t - 0.36);
      const opacity = fade * (hit.wood ? 0.84 : 0.74) * Math.min(1, t * 8) * (1 - t * t);
      const branches = hit.wood ? 3 : 2;
      for (let j = 0; j < branches; j++) {
        const jet = hit.jets[j];
        const yTail = hit.y + tail * (jet.rise + jet.peak * 4 * (1 - tail));
        const yHead = hit.y + t * (jet.rise + jet.peak * 4 * (1 - t));
        this.stroke(count++, hit.x + jet.x * tail, yTail, hit.z + jet.z * tail,
          hit.x + jet.x * t, yHead, hit.z + jet.z * t, opacity * (1 - j * 0.1), hit.wood);
      }
    }

    this.mesh.visible = count > 0;
    this.mesh.geometry.instanceCount = count;
    if (!count) return;
    this.mesh.material.uniforms.tint.value.copy(f.tint);
    this.strokeBuffer.needsUpdate = true;
  }

  private stroke(i: number, tailX: number, tailY: number, tailZ: number,
    headX: number, headY: number, headZ: number, opacity: number, wood: boolean): void {
    const k = i * 8, data = this.strokes;
    data[k] = tailX; data[k + 1] = tailY; data[k + 2] = tailZ;
    data[k + 3] = headX; data[k + 4] = headY; data[k + 5] = headZ;
    data[k + 6] = opacity; data[k + 7] = wood ? 1 : 0;
  }
}
