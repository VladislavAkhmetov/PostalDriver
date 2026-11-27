import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import type { Ground, Road, Sample } from './Ground';
import { woodlandEndFade, woodlandLine, woodlandPuddles, woodlandRoadWeight, woodlandShoulderWidth, woodlandVergeWeight, woodlandWetness } from './WoodlandRoad';

// The central hunters' mire, Urmanly and the field link keep their dedicated meshes.
export const woodlandLane = (road: Road, s: number) => woodlandEndFade(road, s) < 1
  || (road.zoneAt(s).surface === 'dirt' && woodlandRoadWeight(road, s) > 0);
export const woodlandVerge = (road: Road, s: number) => woodlandVergeWeight(road, s) > 0 || woodlandEndFade(road, s) < 1;

const VERGE_DIVISIONS = 8;
const LANE_DIVISIONS = 16;
interface Cell {
  div: number;
  relief: Float32Array;
  protect: Sample[];
  pads: Ground['pads'];
}

export class WoodlandSurface {
  readonly cells = new Map<number, Cell>();
  constructor(private readonly g: Ground) {
    for (const road of g.roads) for (const p of road.samples) {
      if (!woodlandVerge(road, p.s) || woodlandEndFade(road, p.s) === 0) continue;
      const w = road.zoneAt(p.s).width / 2;
      const l = w + woodlandShoulderWidth(road, p.s, -1), r = w + woodlandShoulderWidth(road, p.s, 1);
      const rx = -p.tz, rz = p.tx;
      this.cover(p.x - rx * l, p.z - rz * l, p.x + rx * r, p.z + rz * r, 2, (key) => {
        if (g.homeForestCells.has(key) || g.urmanlyStreet.cells.has(key) || this.cells.has(key)) return;
        this.cells.set(key, { div: VERGE_DIVISIONS, relief: new Float32Array(0), protect: [], pads: [] });
      });
      this.cover(p.x, p.z, p.x, p.z, w + 2.5, (key) => {
        const cell = this.cells.get(key);
        if (cell) cell.div = LANE_DIVISIONS;
      });
    }
    for (const road of g.roads) for (const p of woodlandPuddles(road)) {
      const f = road.frame(p.s), x = f.x + f.rx * p.lat, z = f.z + f.rz * p.lat;
      const along = p.r * (p.len ?? 1);
      this.cover(x - f.tx * along, z - f.tz * along, x + f.tx * along, z + f.tz * along, p.r + 1, (key) => {
        const cell = this.cells.get(key);
        if (cell) cell.div = 2 * LANE_DIVISIONS;
      });
    }
    // Keep existing tops above the blended ground where another route joins them.
    for (const road of g.roads) for (const p of road.samples) {
      if (p.i === road.samples.length - 1 || (road === g.homeRoad && p.s > 45) || woodlandLane(road, p.s + road.spacing / 2)) continue;
      const q = road.samples[p.i + 1];
      this.cover(p.x, p.z, q.x, q.z, road.zoneAt(p.s).width / 2 + 0.6, (key) => this.cells.get(key)?.protect.push(p));
    }
    for (const pad of g.pads) {
      if (!pad.surface) continue;
      this.cover(pad.x, pad.z, pad.x, pad.z, pad.r, (key) => {
        this.cells.get(key)?.pads.push(pad);
      });
    }
    for (const cell of this.cells.values()) cell.relief = new Float32Array((cell.div + 1) ** 2);
  }

  private cover(ax: number, az: number, bx: number, bz: number, margin: number, visit: (key: number) => void): void {
    const g = this.g;
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - margin - g.minX) / g.step));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz) - margin - g.minZ) / g.step));
    const x1 = Math.min(g.nx - 2, Math.floor((Math.max(ax, bx) + margin - g.minX) / g.step));
    const z1 = Math.min(g.nz - 2, Math.floor((Math.max(az, bz) + margin - g.minZ) / g.step));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) visit(iz * g.nx + ix);
  }

  private groundLimit(cell: Cell, x: number, z: number, y: number): number {
    for (const pad of cell.pads) {
      const dx = x - pad.x, dz = z - pad.z;
      const lx = dx * pad.c - dz * pad.s, lz = dx * pad.s + dz * pad.c;
      const edge = Math.min(pad.hw - Math.abs(lx), pad.hd - Math.abs(lz));
      if (edge >= 0) y = Math.min(y, pad.y + pad.grade.x * lx + pad.grade.z * lz - 0.03);
    }
    for (const p of cell.protect) {
      const ds = (x - p.x) * p.tx + (z - p.z) * p.tz;
      const lat = (z - p.z) * p.tx - (x - p.x) * p.tz;
      if (ds < -0.5 || ds > p.road.spacing + 0.5 || Math.abs(lat) > p.road.zoneAt(p.s).width / 2) continue;
      const s = clamp(p.s + ds, p.s, p.s + p.road.spacing);
      const zone = p.road.zoneAt(s);
      if (woodlandLane(p.road, s)) continue;
      const edge = zone.width / 2 - Math.abs(lat);
      const frame = p.road.frame(s);
      const top = frame.y + p.road.detail(s, lat, zone) + (p.road === this.g.main ? 0 : -0.015);
      y = lerp(y, Math.min(y, top - 0.055), smoothstep(0.02, 0.32, edge));
    }
    return y;
  }

  heightAt(x: number, z: number): number {
    const g = this.g;
    return g.terrainAt(x, z) + this.reliefAt((x - g.minX) / g.step, (z - g.minZ) / g.step);
  }

  private reliefAt(x: number, z: number): number {
    const ix = Math.floor(x), iz = Math.floor(z);
    const cell = this.cells.get(iz * this.g.nx + ix);
    if (!cell || ix < 0 || ix >= this.g.nx - 1) return 0;
    const { div, relief } = cell;
    const tx = (x - ix) * div, tz = (z - iz) * div;
    const i = Math.floor(tx), j = Math.floor(tz);
    return sampleTriangle(relief, j * (div + 1) + i, div + 1, tx - i, tz - j, 1, 0);
  }

  addMeshes(group: THREE.Group, mat: THREE.Material, colors: Float32Array, normals: Float32Array, field: Float32Array): void {
    const g = this.g;
    const chunks = new Map<string, { p: number[]; c: number[]; uv: number[]; fz: number[]; n: number[]; road: number[]; idx: number[] }>();
    for (const [key, cell] of this.cells) {
      const ix = key % g.nx, iz = Math.floor(key / g.nx);
      const chunkKey = `${Math.floor(ix / 8)},${Math.floor(iz / 8)}`;
      let chunk = chunks.get(chunkKey);
      if (!chunk) chunks.set(chunkKey, chunk = { p: [], c: [], uv: [], fz: [], n: [], road: [], idx: [] });
      const start = chunk.p.length / 3;
      const left = this.cells.get(key - 1), right = this.cells.get(key + 1);
      const front = this.cells.get(key - g.nx), back = this.cells.get(key + g.nx);
      const missingCorners = [[0, 0, -g.nx - 1], [1, 0, -g.nx + 1], [0, 1, g.nx - 1], [1, 1, g.nx + 1]]
        .filter(([, , offset]) => !this.cells.has(key + offset));
      const { div, relief } = cell;
      const stride = div + 1, step = g.step / div;
      for (let j = 0; j <= div; j++) for (let i = 0; i <= div; i++) {
        const u = i / div, v = j / div;
        const x = g.minX + (ix + u) * g.step, z = g.minZ + (iz + v) * g.step;
        const base = g.terrainAt(x, z);
        const hit = g.nearestRoad(x, z, 12);
        let y = base, track = 0, edge = 0, strength = 0, wet = 0;
        if (hit) {
          const road = hit.sample.road;
          const s = clamp(hit.s, 0, road.length), lat = hit.lat;
          const half = road.zoneAt(s).width / 2;
          edge = Math.abs(lat) - half;
          const width = woodlandShoulderWidth(road, s, lat < 0 ? -1 : 1);
          const fade = woodlandEndFade(road, s);
          const lane = woodlandLane(road, s);
          // Keep the exact coarse triangle on edges bordering unrefined or special terrain.
          let seam = Math.min(left ? Infinity : i * step, right ? Infinity : (div - i) * step,
            front ? Infinity : j * step, back ? Infinity : (div - j) * step);
          for (const [cx, cz] of missingCorners) seam = Math.min(seam, Math.hypot(u - cx, v - cz) * g.step);
          const rim = smoothstep(0, 1.2, seam);
          if (fade > 0 && edge <= width && (lane || woodlandVerge(road, s))) {
            const weight = lane ? woodlandRoadWeight(road, s) : woodlandVergeWeight(road, s);
            strength = fade * rim * (lane ? 1 : -weight);
            const tuck = lane ? 0 : 0.027 * (1 - smoothstep(0, 0.65, edge));
            const grade = g.woodlandRoadHeight(road, s, lat) - tuck;
            y = lerp(base, this.groundLimit(cell, x, z, grade), rim);
            if (lane) track = lat - woodlandLine(road, s);
            wet = weight * woodlandWetness(road, s, lat);
          }
        }
        relief[j * stride + i] = y - base;
        chunk.p.push(x, y, z);
        chunk.uv.push(x / 6, z / 6);
        chunk.road.push(track, edge, strength, wet);
        for (let k = 0; k < 3; k++) chunk.c.push(sampleTriangle(colors, key, g.nx, u, v, 3, k));
        for (let k = 0; k < 2; k++) chunk.fz.push(sampleTriangle(field, key, g.nx, u, v, 2, k));
        if (i < div && j < div) {
          const a = start + j * stride + i, b = a + 1, c = a + stride, d = c + 1;
          chunk.idx.push(a, c, b, b, c, d);
        }
      }
      // Intermediate edge vertices share the geometry and wear of their coarser neighbours.
      const stitch = (neighbor: Cell | undefined, first: number, step: number) => {
        if (!neighbor || neighbor.div >= div) return;
        const ratio = div / neighbor.div;
        for (let i = 1; i < div; i++) {
          const part = i % ratio;
          if (!part) continue;
          const a = first + i * step, from = part * step, to = (ratio - part) * step, t = part / ratio;
          relief[a] = lerp(relief[a - from], relief[a + to], t);
          const pos = (start + a) * 3 + 1;
          chunk.p[pos] = lerp(chunk.p[pos - from * 3], chunk.p[pos + to * 3], t);
          for (let k = 0; k < 4; k++) {
            const road = (start + a) * 4 + k;
            chunk.road[road] = lerp(chunk.road[road - from * 4], chunk.road[road + to * 4], t);
          }
        }
      };
      stitch(front, 0, 1);
      stitch(back, div * stride, 1);
      stitch(left, 0, stride);
      stitch(right, div, stride);
    }
    for (const [key, { div }] of this.cells) {
      const ix = key % g.nx, iz = Math.floor(key / g.nx);
      const chunk = chunks.get(`${Math.floor(ix / 8)},${Math.floor(iz / 8)}`)!;
      const left = this.cells.has(key - 1), right = this.cells.has(key + 1);
      const front = this.cells.has(key - g.nx), back = this.cells.has(key + g.nx);
      for (let j = 0; j <= div; j++) for (let i = 0; i <= div; i++) {
        const u = i / div, v = j / div, x = ix + u, z = iz + v;
        const boundary = i === 0 || i === div || j === 0 || j === div;
        const d = 1 / (boundary ? LANE_DIVISIONS : div);
        const corner = (i === 0 || i === div) && (j === 0 || j === div);
        const diagonal = key + (i === 0 ? -1 : 1) + (j === 0 ? -g.nx : g.nx);
        const outer = (i === 0 && !left) || (i === div && !right) || (j === 0 && !front) || (j === div && !back)
          || (corner && !this.cells.has(diagonal));
        const ny = sampleTriangle(normals, key, g.nx, u, v, 3, 1);
        const scale = ny / (2 * d * g.step);
        const dx = outer ? 0 : (this.reliefAt(x + d, z) - this.reliefAt(x - d, z)) * scale;
        const dz = outer ? 0 : (this.reliefAt(x, z + d) - this.reliefAt(x, z - d)) * scale;
        chunk.n.push(sampleTriangle(normals, key, g.nx, u, v, 3, 0) - dx, ny,
          sampleTriangle(normals, key, g.nx, u, v, 3, 2) - dz);
      }
    }
    for (const chunk of chunks.values()) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(chunk.p, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(chunk.c, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(chunk.uv, 2));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(chunk.n, 3));
      geo.setAttribute('fieldZone', new THREE.Float32BufferAttribute(chunk.fz, 2));
      geo.setAttribute('woodland', new THREE.Float32BufferAttribute(chunk.road, 4));
      geo.setIndex(chunk.idx);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'terrain:woodland';
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
  }
}

function sampleTriangle(array: Float32Array, a: number, stride: number, u: number, v: number, size: number, k: number): number {
  const b = array[(a + 1) * size + k], c = array[(a + stride) * size + k];
  if (u + v <= 1) return array[a * size + k] * (1 - u - v) + b * u + c * v;
  return array[(a + stride + 1) * size + k] * (u + v - 1) + c * (1 - u) + b * (1 - v);
}

export function shadeWoodland(mat: THREE.MeshLambertMaterial): void {
  const ground = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    ground.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 woodland;\nvarying vec4 vWoodland;\nvarying vec2 vWoodsXZ;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvWoodland = woodland;\nvWoodsXZ = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec4 vWoodland;
        varying vec2 vWoodsXZ;
        float woodsHash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }
        float woodsNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f *= f * (3.0 - 2.0 * f);
          return mix(mix(woodsHash(i), woodsHash(i + vec2(1, 0)), f.x),
            mix(woodsHash(i + vec2(0, 1)), woodsHash(i + vec2(1)), f.x), f.y);
        }`)
      // The field shader paints the terrain first. Lay the local road wear over it before snow.
      .replace('\n  {\n    float k = clamp(uSnow * smoothstep', `
        float grainBlur = smoothstep(0.2, 0.8, length(fwidth(vWoodsXZ)) * 17.2);
        if (abs(vWoodland.z) > 0.001) {
          vec2 p = vWoodsXZ;
          float clumps = woodsNoise(p * 1.13) * 0.68 + woodsNoise(p * 3.9) * 0.32;
          float broad = woodsNoise(p * 0.19);
          float grit = mix(woodsNoise(p * 17.2), 0.5, grainBlur);
          float edge = vWoodland.y + (clumps - 0.5) * 1.25;
          float rut = abs(abs(vWoodland.x + (clumps - 0.5) * 0.15) - 0.72);
          float line = 1.0 - smoothstep(0.09, 0.26 + 0.10 * broad, rut);
          float moss = smoothstep(0.42, 0.67, clumps + smoothstep(-0.65, 1.0, edge) * 0.16);
          float fringe = 1.0 - smoothstep(-0.48, 1.65 + 0.65 * broad, edge);
          float wet = vWoodland.w;
          float soft = fringe * mix(0.63 * (1.0 - moss) + 0.18, 0.99, max(line, wet * 0.7));
          float hard = (1.0 - smoothstep(0.10, 1.34, edge)) * mix(0.18, 0.75, 1.0 - moss);
          float soilMask = abs(vWoodland.z) * (vWoodland.z > 0.0 ? soft : hard);
          vec3 drySoil = mix(vec3(0.091, 0.062, 0.039), vec3(0.17, 0.132, 0.091), broad * 0.57 + grit * 0.43);
          vec3 silt = mix(vec3(0.043, 0.033, 0.026), vec3(0.079, 0.061, 0.047), clumps * 0.57 + grit * 0.43);
          vec3 soil = mix(drySoil * (1.0 - line * 0.17), silt, wet);
          if (vWoodland.z < 0.0) soil *= vec3(0.82, 0.91, 1.02);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * soil, soilMask);
        }
  {
    float k = clamp(uSnow * (1.0 - 0.2 * max(0.0, vWoodland.z) * (1.0 - smoothstep(-0.55, 0.6, vWoodland.y))) * smoothstep`);
  };
  mat.customProgramCacheKey = () => 'woodland-ground-field-snow';
}
