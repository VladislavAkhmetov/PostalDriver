import { clamp, lerp, noise2, smoothstep } from '../core/math';
import type { Ground } from './Ground';

export const STREET_DIVISIONS = 24;
export const STREET_JOIN = 9;
const STRIDE = STREET_DIVISIONS + 1;
const DRIVE = {
  drive: [1.7, 2.25, 0.92],
  closedDrive: [1.65, 2.3, 0.86],
  wide: [2.65, 3.2, 0.84],
  wicket: [0.50, 0.88, 0.77],
  walk: [0.87, 1.34, 0.85],
  home: [1.87, 2.45, 0.97],
} as const;

export type ApproachKind = keyof typeof DRIVE;
type Point = { x: number; z: number };
type Gate = Point & { rot: number };

interface Wear {
  gate: Gate;
  c: number;
  sn: number;
  entry: number;
  inside: number;
  entryX: number;
  insideX: number;
  kind: ApproachKind;
  seed: number;
  age: number;
}

export interface StreetCell {
  ix: number;
  iz: number;
  wear: Float32Array;
  shade: Float32Array;
  relief: Float32Array;
}

/** The two wheel paths drift independently. A fading secondary impression joins each path in places. */
export function streetRuts(s: number, lat: number): { cut: number; tone: number } {
  let cut = 0, tone = 0;
  for (const side of [-1, 1]) {
    const seed = side < 0 ? 173 : 193;
    const drift = noise2(s / 18, 1.7, seed);
    const wear = noise2(s / 11, 3.4, seed);
    const width = lerp(0.21, 0.40, noise2(s / 7, 4.8, seed));
    const center = side * lerp(0.64, 1.07, drift);
    const main = Math.exp(-(((lat - center) / width) ** 2));
    const branch = smoothstep(0.4, 0.78, noise2(s / 22, 8.3, seed));
    const overlap = Math.exp(-(((lat - center - side * lerp(0.12, 0.41, branch)) / (width * 0.74)) ** 2)) * branch;
    cut -= Math.max(main, overlap * 0.73) * lerp(0.012, 0.042, wear);
    tone += main * lerp(0.26, 0.60, wear) + overlap * 0.13;
  }
  return { cut, tone };
}

export function forestJoin(s: number, village: number): number {
  return smoothstep(village - STREET_JOIN, village, s);
}

/** A local refinement of the terrain grid. The mesh and the wheel queries use the same triangles. */
export class UrmanlyStreet {
  readonly cells = new Map<number, StreetCell>();
  private readonly approaches: Wear[] = [];
  private house: Gate | null = null;
  private minX = Infinity;
  private maxX = -Infinity;
  private minZ = Infinity;
  private maxZ = -Infinity;

  constructor(private readonly ground: Ground) {}

  addApproach(gate: Gate, from: Point, to: Point, kind: ApproachKind): void {
    const c = Math.cos(gate.rot), sn = Math.sin(gate.rot);
    const fx = from.x - gate.x, fz = from.z - gate.z;
    const tx = to.x - gate.x, tz = to.z - gate.z;
    const seed = Math.round(gate.x * 31 + gate.z * 67);
    this.approaches.push({
      gate, c, sn, kind, seed, entry: fx * sn + fz * c, inside: -(tx * sn + tz * c),
      entryX: fx * c - fz * sn, insideX: tx * c - tz * sn, age: noise2(seed * 0.13, 2.6, 347),
    });
  }

  setHouseYard(house: Gate): void {
    this.house = house;
  }

  private accessWear(a: Wear, x: number, z: number): number {
    const dx = x - a.gate.x, dz = z - a.gate.z;
    const along = dx * a.sn + dz * a.c;
    if (along < -a.inside - 0.5 || along > a.entry + 1.2) return 0;
    const across = dx * a.c - dz * a.sn;
    const [gateWidth, mouthWidth, strength] = DRIVE[a.kind];
    const t = along >= 0 ? clamp(along / a.entry, 0, 1) : clamp(-along / a.inside, 0, 1);
    const center = (along >= 0 ? a.entryX : a.insideX) * t * t;
    const closed = a.kind === 'wicket' || a.kind === 'wide' || a.kind === 'closedDrive';
    const end = 1 - smoothstep(a.entry - 0.4, a.entry + 1.2, along);
    const back = smoothstep(-a.inside - 0.42, closed ? -0.15 : -a.inside * 0.5, along);
    const edge = noise2(x * 1.32, z * 1.32, a.seed) - 0.5;
    const flare = lerp(0.86, 1.13, a.age);
    const width = lerp(gateWidth, (along < 0 ? gateWidth * 0.74 : mouthWidth) * flare, t)
      + edge * 0.42 * smoothstep(0.1, 1.5, Math.abs(along));
    return end * back * strength * (1 - smoothstep(width - 0.38, width + 0.36, Math.abs(across - center)));
  }

  bake(): void {
    const g = this.ground, road = g.homeRoad, v = g.homeMarks.village;
    const bins = new Map<number, { ix: number; iz: number; approaches: Wear[]; house: boolean; lane: boolean }>();
    const mark = (x: number, z: number, r: number, kind: 'lane' | 'house' | Wear) => {
      const ix0 = Math.floor((x - r - g.minX) / g.step), ix1 = Math.floor((x + r - g.minX) / g.step);
      const iz0 = Math.floor((z - r - g.minZ) / g.step), iz1 = Math.floor((z + r - g.minZ) / g.step);
      for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
        const k = iz * g.nx + ix;
        let bin = bins.get(k);
        if (!bin) bins.set(k, bin = { ix, iz, approaches: [], house: false, lane: false });
        if (kind === 'lane') bin.lane = true;
        else if (kind === 'house') bin.house = true;
        else bin.approaches.push(kind);
      }
    };
    for (let s = v - STREET_JOIN; s < road.length; s += 2) {
      const f = road.frame(s);
      mark(f.x, f.z, 5.4, 'lane');
    }
    for (const a of this.approaches) {
      mark(a.gate.x, a.gate.z, Math.max(Math.hypot(a.entry, a.entryX), Math.hypot(a.inside, a.insideX)) + DRIVE[a.kind][1] + 1.6, a);
    }
    if (this.house) mark(this.house.x, this.house.z, 9, 'house');

    const end = road.frame(road.length);
    for (const [k, bin] of bins) {
      const { ix, iz } = bin;
      const wear = new Float32Array(STRIDE ** 2), shade = new Float32Array(wear.length), relief = new Float32Array(wear.length);
      let visible = false;
      for (let j = 0; j < STRIDE; j++) for (let i = 0; i < STRIDE; i++) {
        const x = g.minX + (ix + i / STREET_DIVISIONS) * g.step;
        const z = g.minZ + (iz + j / STREET_DIVISIONS) * g.step;
        const p = j * STRIDE + i;
        const hit = bin.lane ? g.nearestRoad(x, z, 6) : null;
        const n = noise2(x * 0.91, z * 0.91, 285);
        const dust = lerp(0.82, 1.16, noise2(x * 0.19, z * 0.19, 289)) * lerp(0.92, 1.08, n);
        let bare = 0, soil = dust;
        if (hit?.sample.road === road && hit.s > v - STREET_JOIN) {
          const lat = hit.lat, s = hit.s - v;
          const side = lat < 0 ? 4.3 : 9.2;
          const edge = 2.34 + (noise2(s * 0.073, side, 313) - 0.5) * 0.76
            + (noise2(s * 0.31, side, 317) - 0.5) * 0.42;
          const lateral = Math.abs(lat);
          const fringe = lateral - edge + (n - 0.5) * 0.98;
          const turf = smoothstep(0.58, 0.79, noise2(s * 0.48, lat * 1.48, 333)) * smoothstep(1.56, 2.73, lateral);
          const finish = 1 - smoothstep(-2, 0.95, (x - end.x) * end.tx + (z - end.z) * end.tz);
          const begin = forestJoin(hit.s, v);
          bare = (1 - smoothstep(-0.39, 0.44, fringe)) * (1 - 0.84 * turf) * begin * finish;
          if (bare > 0) {
            const rut = streetRuts(s, lat);
            const depth = begin * (1 - smoothstep(road.length - 8, road.length - 1, hit.s));
            relief[p] = rut.cut * depth * bare;
            soil *= 1 - rut.tone * lerp(0.75, 1.2, n);
          }
        }
        for (const a of bin.approaches) {
          const use = this.accessWear(a, x, z);
          if (use <= 0) continue;
          soil = lerp(soil, dust * lerp(0.67, 1.02, a.age), use * (1 - bare * 0.65));
          bare += (1 - bare) * use;
        }
        if (bin.house && this.house) {
          const dx = x - this.house.x, dz = z - this.house.z;
          const c = Math.cos(this.house.rot), sn = Math.sin(this.house.rot);
          const d = Math.hypot((dx * c - dz * sn) / 6.1, (dx * sn + dz * c) / 5.7);
          const use = (1 - smoothstep(0.7, 1.22, d + (n - 0.5) * 0.3)) * 0.83;
          soil = lerp(soil, dust * 0.62, use);
          bare += (1 - bare) * use;
        }
        wear[p] = bare;
        shade[p] = soil;
        if (bare > 0) visible = true;
      }
      if (!visible) continue;
      this.cells.set(k, { ix, iz, wear, relief, shade });
      this.minX = Math.min(this.minX, g.minX + ix * g.step);
      this.maxX = Math.max(this.maxX, g.minX + (ix + 1) * g.step);
      this.minZ = Math.min(this.minZ, g.minZ + iz * g.step);
      this.maxZ = Math.max(this.maxZ, g.minZ + (iz + 1) * g.step);
    }
  }

  cellAt(x: number, z: number): StreetCell | undefined {
    if (x < this.minX || x >= this.maxX || z < this.minZ || z >= this.maxZ) return;
    const g = this.ground;
    const ix = Math.floor((x - g.minX) / g.step), iz = Math.floor((z - g.minZ) / g.step);
    return this.cells.get(iz * g.nx + ix);
  }

  reliefAtVertex(i: number, j: number): number {
    const ix = Math.floor(i / STREET_DIVISIONS), iz = Math.floor(j / STREET_DIVISIONS);
    const cell = this.cells.get(iz * this.ground.nx + ix);
    return cell?.relief[(j - iz * STREET_DIVISIONS) * STRIDE + i - ix * STREET_DIVISIONS] ?? 0;
  }

  sample(cell: StreetCell, x: number, z: number, out: { height: number }, base: number): number {
    const g = this.ground;
    const gx = ((x - g.minX) / g.step - cell.ix) * STREET_DIVISIONS;
    const gz = ((z - g.minZ) / g.step - cell.iz) * STREET_DIVISIONS;
    const ix = clamp(Math.floor(gx), 0, STREET_DIVISIONS - 1), iz = clamp(Math.floor(gz), 0, STREET_DIVISIONS - 1);
    const u = clamp(gx - ix, 0, 1), v = clamp(gz - iz, 0, 1);
    const i = iz * STRIDE + ix;
    const h = cell.relief, w = cell.wear;
    if (u + v <= 1) {
      out.height = base + h[i] + (h[i + 1] - h[i]) * u + (h[i + STRIDE] - h[i]) * v;
      return w[i] + (w[i + 1] - w[i]) * u + (w[i + STRIDE] - w[i]) * v;
    }
    const d = i + STRIDE + 1;
    out.height = base + h[d] + (h[d - 1] - h[d]) * (1 - u) + (h[d - STRIDE] - h[d]) * (1 - v);
    return w[d] + (w[d - 1] - w[d]) * (1 - u) + (w[d - STRIDE] - w[d]) * (1 - v);
  }
}
