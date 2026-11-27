import * as THREE from 'three';
import { Bucket, boxGeo, mat } from '../core/geom';
import { clamp, lerp, smoothstep } from '../core/math';
import { paint } from '../core/textures';
import { cloneFreightModel, FREIGHT_LENGTH, loadFreightModel, type FreightModel, type FreightTemplate } from './FreightTrain';
import { RAIL_HALF, type Ground, type Road } from './Ground';
import { Collider } from './Props';

const U = RAIL_HALF;    // half-length of the modelled line
const STEP = 5;         // profile spacing
const BANK_CREST = 2.1;
const BALLAST_HALF = 1.7;
const BALLAST_TOP = -0.13;
const BANK_TOP = -0.3;
const RAIL_GAUGE_HALF = 0.76;
const RAIL_TOP = 0.065;
const EDGE_EPSILON = 1e-7;
const DECK_ROAD_CLEARANCE = 0.035;
const DECK = {
  main: { half: 1.3, top: 0, depth: 0.06 },
  side: { half: 1.5, top: -0.02, depth: 0.1 },
};
/** Metres along the line over which the rails climb from a side road's level crossing back onto the embankment. */
const CROSS_RAMP = 45;
const TRAIN_V = 16;     // ~58 km/h freight
const JOINT_SPACING = 25;
const DIESEL_RANGE = 240;
const WAGON_RANGE = 210;
const JOINT_RANGE = 165;
const SHAKE_RANGE = 45;
// Axle centres along each game model's local Z, measured from its origin.
const AXLES: Record<FreightModel, readonly number[]> = {
  teplovoz: [6.09, 4.22, 2.35, -2.35, -4.22, -6.09],
  vagon1: [4.83, 2.65, -3.17, -5.35],
  vagon2: [4.99, 2.81, -3.18, -5.36],
  cisterna1: [4.48, 2.52, -2.51, -4.47],
  cisterna2: [4.49, 2.53, -2.51, -4.47],
};
const FIRST_TRAIN_WAIT = 45;
const MIN_TRAIN_WAIT = 240;
const TRAIN_WAIT_VARIATION = 120;
/** Average approach speed that just beats the booms, m/s (65 km/h). */
const RACE_V = 18;

interface Car { group: THREE.Group; model: FreightModel; len: number; off: number }
interface RailSegment {
  deck: keyof typeof DECK | null;
  bottom: number;
  foot0: number;
  foot1: number;
  bank: boolean;
}

export interface RailEmitter {
  /** Offset from the listener in world metres. */
  dx: number;
  dz: number;
  gain: number;
  pitch: number;
  cutoff: number;
}

export interface RailSound {
  bell: RailEmitter;
  horn: RailEmitter;
  /** 0–1 ground vibration at the listener, zero beyond 45 m. */
  shake: number;
  diesel: readonly [RailEmitter, RailEmitter];
  wagons: RailEmitter;
  joint: RailEmitter;
  hitCount: number;
  /** Seconds since each axle crossed the joint during this simulation step. */
  hitAges: Float32Array;
  hitWeights: Float32Array;
}

function railEmitter(): RailEmitter {
  return { dx: 0, dz: 0, gain: 0, pitch: 1, cutoff: 0 };
}

function railGain(distance: number, range: number, near: number): number {
  return (1 - smoothstep(range * 0.65, range, distance)) * near / (near + distance);
}

/**
 * Single-track railway crossing the asphalt road: embankment, sleepers, rails,
 * barrier booms, alternating red lamps and a freight train that times its run
 * to the player's approach.
 */
export class Railway {
  readonly group = new THREE.Group();
  readonly sCross: number;
  readonly cx: number; readonly cz: number;
  readonly dx: number; readonly dz: number;
  private h: Float32Array;
  private cars: Car[] = [];
  // Reused every update. Consumers read it before the next simulation step.
  private readonly sound: RailSound = {
    bell: railEmitter(), horn: railEmitter(), shake: 0, diesel: [railEmitter(), railEmitter()], wagons: railEmitter(), joint: railEmitter(),
    hitCount: 0, hitAges: new Float32Array(0), hitWeights: new Float32Array(0),
  };
  private readonly pendingTrainModels = new Map<FreightModel, FreightTemplate>();
  private trainLen = 0;
  private head = 0;
  private dir = 1;
  private active = false;
  private cooldown = FIRST_TRAIN_WAIT;
  private hornDone = false;
  /** 0 open … 1 closed. */
  private boomK = 0;
  private warn = false;
  private booms: { pivot: THREE.Object3D; col: Collider; lat: number }[] = [];
  private redMats: THREE.MeshBasicMaterial[] = [];
  private moonMats: THREE.MeshBasicMaterial[] = [];
  private trainCols: Collider[] = [];
  private lampMat: THREE.MeshLambertMaterial;
  /**
   * Unguarded level crossings where the side roads (the forest road home) cross the line: where
   * along it (u), half the length of the deck along the rails, and the road and point it crosses at.
   */
  private crossings: { u: number; hz: number; road: Road; s: number; y: number }[] = [];
  private segments: RailSegment[] = [];

  /** The line where Ground laid it (its valley is kept through the foothills). */
  constructor(private ground: Ground) {
    const line = ground.railLine;
    this.sCross = line.s;
    this.cx = line.cx; this.cz = line.cz;
    this.dx = line.dx; this.dz = line.dz;
    // embankment profile: rolling max of the terrain, smoothed, meeting the road at the crossing
    const n = Math.round((2 * U) / STEP) + 1;
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) { const [x, z] = this.at(-U + i * STEP); raw[i] = ground.terrainAt(x, z); }
    const m1 = new Float32Array(n), m2 = new Float32Array(n);
    for (let i = 0; i < n; i++) { let m = -1e9; for (let k = -4; k <= 4; k++) m = Math.max(m, raw[clamp(i + k, 0, n - 1)]); m1[i] = m; }
    for (let i = 0; i < n; i++) { let s = 0; for (let k = -8; k <= 8; k++) s += m1[clamp(i + k, 0, n - 1)]; m2[i] = s / 17; }
    const yc = ground.height(this.cx, this.cz) + 0.04;
    this.h = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = -U + i * STEP;
      this.h[i] = lerp(yc, m2[i] + 0.7, smoothstep(10, 75, Math.abs(u)));
      // never bury the rails under a rise away from the road deck
      if (Math.abs(u) > 8) this.h[i] = Math.max(this.h[i], raw[i] + 0.45);
    }
    const sm = Float32Array.from(this.h);
    for (let i = 2; i < n - 2; i++) if (Math.abs(-U + i * STEP) > 12) sm[i] = (this.h[i - 2] + this.h[i - 1] + this.h[i] * 2 + this.h[i + 1] + this.h[i + 2]) / 6;
    this.h = sm;
    this.levelCrossings();
    this.cutDecks(raw);
    this.lampMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: '#fff0c0', emissiveIntensity: 0 });
  }

  /**
   * Find where the side roads cross the line, for signing and pole clearance.
   */
  private levelCrossings(): void {
    for (const road of this.ground.roads) {
      if (road === this.ground.main) continue;
      let prev: { d: number; along: number; y: number; s: number; cos: number } | null = null;
      for (const p of road.samples) {
        const ox = p.x - this.cx, oz = p.z - this.cz;
        const along = ox * this.dx + oz * this.dz, d = -ox * this.dz + oz * this.dx;
        const cos = p.tx * this.dx + p.tz * this.dz;
        if (prev && Math.sign(d) !== Math.sign(prev.d) && Math.abs(along) < U - 4) {
          const t = prev.d / (prev.d - d);
          const cosC = lerp(prev.cos, cos, t);
          const sin = Math.sqrt(Math.max(0, 1 - cosC * cosC));
          const half = road.zoneAt(lerp(prev.s, p.s, t)).width / 2;
          this.crossings.push({
            u: lerp(prev.along, along, t), s: lerp(prev.s, p.s, t), y: lerp(prev.y, p.y, t), road,
            // the road and its shoulders, measured along the rails (a shallow crossing is a long one)
            hz: (half + 3.4) / Math.max(0.34, sin),
          });
        }
        prev = { d, along, y: p.y, s: p.s, cos };
      }
    }
  }

  /**
   * Wherever the line actually lies on a road, drop the rails to that road and remember the span.
   * A crossing record alone misses a shallow pass that never quite changes sign, and a short deck
   * leaves the bank standing in the lane. The bank then climbs back over CROSS_RAMP metres.
   */
  private cutDecks(raw: Float32Array): void {
    const n = this.h.length;
    const emb = Float32Array.from(this.h);
    const on = new Uint8Array(n);
    const g = this.ground;
    for (let i = 0; i < n; i++) {
      const [x, z] = this.at(-U + i * STEP);
      const q = g.nearestRoad(x, z, 24);
      if (!q) continue;
      const half = q.sample.road.zoneAt(q.s).width / 2;
      if (Math.abs(q.lat) > half + 3.4) continue;
      on[i] = 1;
      this.h[i] = q.sample.road.frame(q.s).y + 0.05;
    }
    const wide = Uint8Array.from(on);
    for (let i = 0; i < n; i++) if (on[i]) {
      if (i > 0) wide[i - 1] = 1;
      if (i + 1 < n) wide[i + 1] = 1;
    }
    for (let i = 0; i < n; i++) if (wide[i] && !on[i]) this.h[i] = i > 0 && on[i - 1] ? this.h[i - 1] : this.h[Math.min(n - 1, i + 1)];
    const left = new Float32Array(n), leftY = new Float32Array(n);
    const right = new Float32Array(n), rightY = new Float32Array(n);
    let best = 1e9, hy = 0;
    for (let i = 0; i < n; i++) {
      if (wide[i]) { best = 0; hy = this.h[i]; } else best += STEP;
      left[i] = best; leftY[i] = hy;
    }
    best = 1e9; hy = 0;
    for (let i = n - 1; i >= 0; i--) {
      if (wide[i]) { best = 0; hy = this.h[i]; } else best += STEP;
      right[i] = best; rightY[i] = hy;
    }
    for (let i = 0; i < n; i++) {
      if (wide[i]) continue;
      const useLeft = left[i] <= right[i];
      const du = useLeft ? left[i] : right[i];
      if (du <= CROSS_RAMP) this.h[i] = lerp(useLeft ? leftY[i] : rightY[i], emb[i], smoothstep(6, CROSS_RAMP, du));
    }
    for (let i = 0; i < n - 1; i++) {
      let deck: RailSegment['deck'] = null;
      if (wide[i] || wide[i + 1]) {
        const [x, z] = this.at(-U + (i + 0.5) * STEP);
        deck = g.nearestRoad(x, z, 24)?.sample.road === g.main ? 'main' : 'side';
      }
      const bottom = Math.min(raw[i], raw[i + 1]) - 0.8;
      const t0 = this.h[i] + BANK_TOP, t1 = this.h[i + 1] + BANK_TOP;
      this.segments.push({
        deck, bottom, foot0: bankFoot(t0, bottom), foot1: bankFoot(t1, bottom),
        bank: (t0 + t1) / 2 - bottom > 0.1,
      });
    }
  }

  private segmentIndex(u: number): number {
    return clamp(Math.floor((u + U) / STEP), 0, this.segments.length - 1);
  }

  /** Road and wheel heights at a crossing use the same eased approach to the planks. */
  crossingRoadHeight(x: number, z: number, roadY: number): number {
    return this.sampleRail(x, z, 'road', roadY) ?? roadY;
  }

  supportAt(x: number, z: number, terrainY: number, groundY: number, onLane: boolean): number {
    return this.sampleRail(x, z, 'support', groundY, terrainY, onLane) ?? groundY;
  }

  private sampleRail(
    x: number, z: number, surface: 'road' | 'support',
    groundY = 0, terrainY = 0, onLane = false,
  ): number | null {
    const ox = x - this.cx, oz = z - this.cz;
    const d = Math.abs(-ox * this.dz + oz * this.dx);
    if (d > 6 + EDGE_EPSILON) return null;
    const u = ox * this.dx + oz * this.dz;
    if (Math.abs(u) > U) return null;
    const i = this.segmentIndex(u);
    const t = (u + U) / STEP - i;
    const segment = this.segments[i];
    const h = lerp(this.h[i], this.h[i + 1], t);
    if (segment.deck) {
      const profile = DECK[segment.deck];
      const top = h + profile.top;
      const deck = d <= profile.half + EDGE_EPSILON ? top : null;
      if (surface === 'road' || onLane) {
        const from = this.segments[i - 1]?.deck ? 1 : smoothstep(0, 0.5, t);
        const to = this.segments[i + 1]?.deck ? 1 : smoothstep(0, 0.5, 1 - t);
        const apron = 1 - smoothstep(profile.half + 0.5, profile.half + 2.5, d);
        const blend = from * to * apron;
        const approachY = lerp(groundY, top - DECK_ROAD_CLEARANCE, blend);
        if (surface === 'road') return approachY;
        if (blend > 0) groundY = Math.max(terrainY, approachY);
      }
      return deck === null ? groundY : Math.max(terrainY, groundY, deck);
    }
    if (surface === 'road') return null;
    const bank = this.bankHeight(segment, i, t, d, h);
    if (bank === null) return null;
    return Math.max(terrainY, groundY, bank);
  }

  private bankHeight(segment: RailSegment, i: number, t: number, d: number, h: number): number | null {
    if (d <= BALLAST_HALF + EDGE_EPSILON) return h + BALLAST_TOP;
    if (!segment.bank) return null;
    const crest = h + BANK_TOP;
    if (d <= BANK_CREST + EDGE_EPSILON) return crest;
    const { bottom, foot0, foot1 } = segment;
    const foot = lerp(foot0, foot1, t);
    if (d > foot + EDGE_EPSILON) return null;
    const side = Math.min(d, foot);
    // The side's two triangles meet on the diagonal from the first crest to the last toe.
    const diagonal = lerp(BANK_CREST, foot1, t);
    const diagonalY = lerp(this.h[i] + BANK_TOP, bottom, t);
    if (side <= diagonal) return lerp(crest, diagonalY, (side - BANK_CREST) / (diagonal - BANK_CREST));
    return lerp(diagonalY, bottom, (side - diagonal) / (foot - diagonal));
  }

  /** True when a post here would stand in a carriageway. */
  private poleOnRoad(x: number, z: number): boolean {
    const q = this.ground.nearestRoad(x, z, 16);
    if (!q) return false;
    return Math.abs(q.lat) < q.sample.road.zoneAt(q.s).width / 2 + 1.05;
  }

  at(u: number): [number, number] { return [this.cx + this.dx * u, this.cz + this.dz * u]; }

  heightAt(u: number): number {
    const f = clamp((u + U) / STEP, 0, this.h.length - 1.001);
    const i = Math.floor(f);
    return lerp(this.h[i], this.h[i + 1], f - i);
  }

  /** Distance from the track centreline (for keeping trees and props off it). */
  dist(x: number, z: number): number {
    const ox = x - this.cx, oz = z - this.cz;
    const u = ox * this.dx + oz * this.dz;
    if (Math.abs(u) > U) return 1e9;
    return Math.abs(-ox * this.dz + oz * this.dx);
  }

  /** True while the booms are down or coming down. */
  get blocked(): boolean { return this.warn || this.boomK > 0.05; }

  buildStatic(b: Bucket, cols: Collider[], sign: (t: THREE.Texture) => string): void {
    const yaw = Math.atan2(this.dx, this.dz);
    for (let u = -U; u < U; u += STEP) {
      const i = this.segmentIndex(u);
      const h0 = this.h[i], h1 = this.h[i + 1];
      const um = u + STEP / 2;
      const [x, z] = this.at(um);
      const hm = (h0 + h1) / 2;
      const slope = (h1 - h0) / STEP;
      const sloped = (xx: number, y: number, zz: number) => {
        const matrix = mat(xx, y, zz, 0, yaw, 0);
        matrix.elements[9] = slope; // local y rises with z; the footprint stays within the segment
        return matrix;
      };
      const { deck, bank, bottom, foot0, foot1 } = this.segments[i];
      const onRoad = deck !== null;
      if (!onRoad) {
        if (bank) b.add('gravel', embankment(STEP, h0 + BANK_TOP, h1 + BANK_TOP, bottom, foot0, foot1), mat(x, 0, z, 0, yaw, 0), '#9a8e7e');
        b.add('gravel', boxGeo(BALLAST_HALF * 2, 0.22, STEP), sloped(x, hm + BALLAST_TOP - 0.11, z), '#8a8274');
      } else {
        const { half, top, depth } = DECK[deck];
        b.add(deck === 'main' ? 'flat' : 'planks', boxGeo(half * 2, depth, STEP),
          sloped(x, hm + top - depth / 2, z), deck === 'main' ? '#3a3a38' : '#7a6a52');
      }
      for (const s of [-1, 1]) {
        const ox = this.dz * s * RAIL_GAUGE_HALF, oz = -this.dx * s * RAIL_GAUGE_HALF;
        b.add('flat', boxGeo(0.08, 0.14, STEP + 0.02), sloped(x + ox, hm - 0.02, z + oz), '#5a5450');
        b.add('flat', boxGeo(0.07, 0.02, STEP + 0.02), sloped(x + ox, hm + RAIL_TOP - 0.01, z + oz), '#b4b0a8');
      }
      if (!onRoad && Math.abs(u) < 720) {
        for (let k = 0; k < STEP; k += 0.9) {
          const uu = u + k;
          const [sx, sz] = this.at(uu);
          b.add('flat', boxGeo(2.6, 0.12, 0.24), mat(sx, this.heightAt(uu) - 0.12, sz, 0, yaw, 0), '#4a3c30');
        }
      }
    }
    // telegraph poles along the line, off the carriageway and clear of each crossing
    for (let u = -U + 20; u < U; u += 50) {
      if (Math.abs(u) < 30) continue;
      if (this.crossings.some((c) => Math.abs(u - c.u) < c.hz + 10)) continue;
      const [x, z] = this.at(u);
      for (const side of [1, -1]) {
        const px = x + this.dz * 4.2 * side, pz = z - this.dx * 4.2 * side;
        if (this.poleOnRoad(px, pz)) continue;
        const y = this.ground.terrainAt(px, pz);
        b.add('flat', new THREE.CylinderGeometry(0.1, 0.13, 7.5, 6), mat(px, y + 3.6, pz), '#5a4834');
        b.add('flat', boxGeo(1.4, 0.08, 0.08), mat(px, y + 7, pz, 0, yaw + Math.PI / 2, 0), '#5a4834');
        break;
      }
    }
    this.buildCrossingGear(b, cols, sign);
    this.buildCrossSigns(b, cols);
    this.buildTrain();
  }

  /**
   * The St Andrew's cross on either approach to each unguarded crossing: two crossed boards, white
   * with a red edge, on a post at the right-hand verge, facing the traffic.
   */
  private buildCrossSigns(b: Bucket, cols: Collider[]): void {
    for (const c of this.crossings) {
      const road = c.road;
      for (const side of [-1, 1]) {
        // a few metres short of the deck, along the road
        const s = clamp(c.s - side * (c.hz + 8), 0, road.length);
        const f = road.frame(s);
        const lat = side * (road.zoneAt(s).width / 2 + 1.5);
        let x = f.x + f.rx * lat, z = f.z + f.rz * lat;
        // a bend can put the computed verge back in the lane; step out until it is clear
        for (let step = 0; step < 5 && this.poleOnRoad(x, z); step++) {
          const q = this.ground.nearestRoad(x, z, 16);
          if (!q) break;
          const outward = Math.sign(q.lat) || Math.sign(lat) || 1;
          const f2 = q.sample.road.frame(q.s);
          const half2 = q.sample.road.zoneAt(q.s).width / 2;
          x = f2.x + f2.rx * outward * (half2 + 1.7 + step);
          z = f2.z + f2.rz * outward * (half2 + 1.7 + step);
        }
        const y = this.ground.terrainAt(x, z);
        const rot = Math.atan2(-f.tx * side, -f.tz * side);
        b.add('flat', boxGeo(0.1, 2.5, 0.1), mat(x, y + 1.25, z, 0, rot, 0), '#e8e4da');
        for (const a of [0.62, -0.62]) {
          const m = mat(x, y + 2.15, z, 0, rot, 0);
          b.add('flat', boxGeo(1.35, 0.24, 0.03), m.clone().multiply(mat(0, 0, 0.07, 0, 0, a)), '#c82a20');
          b.add('flat', boxGeo(1.25, 0.14, 0.03), m.clone().multiply(mat(0, 0, 0.085 + (a > 0 ? 0.004 : 0), 0, 0, a)), '#f0ece4');
        }
        cols.push({ x, z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
      }
    }
  }

  private buildCrossingGear(b: Bucket, cols: Collider[], sign: (t: THREE.Texture) => string): void {
    const road = this.ground.main;
    const half = road.zoneAt(this.sCross).width / 2;
    const striped = new THREE.MeshLambertMaterial({ map: paint(64, 8, (g, w, h) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#f0ece4' : '#c82a20'; g.fillRect(i * 8, 0, 8, h); } }, { repeat: true }) });
    const post = new THREE.MeshLambertMaterial({ color: '#e8e4da' });
    const dark = new THREE.MeshLambertMaterial({ color: '#1e1e1e', side: THREE.DoubleSide });
    const warnTex = paint(64, 64, (g, w) => {
      g.clearRect(0, 0, w, w);
      g.fillStyle = '#c62a22'; g.beginPath(); g.moveTo(w / 2, 3); g.lineTo(w - 2, w - 6); g.lineTo(2, w - 6); g.closePath(); g.fill();
      g.fillStyle = '#f4f2ea'; g.beginPath(); g.moveTo(w / 2, 13); g.lineTo(w - 11, w - 11); g.lineTo(11, w - 11); g.closePath(); g.fill();
      // fence pictogram: crossing with a barrier
      g.fillStyle = '#111'; g.fillRect(20, 30, 24, 3); g.fillRect(20, 38, 24, 3);
      for (let x = 21; x < 44; x += 6) g.fillRect(x, 28, 2, 18);
    }, { repeat: false });
    const warnKey = sign(warnTex);
    // approaching from each side: boom on the driver's right, lamp post before it
    for (const side of [-1, 1]) {
      const s = this.sCross - side * 9.5;
      const f = road.frame(s);
      const lat = side * (half + 0.9);
      const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
      const y = this.ground.terrainAt(x, z);
      const base = new THREE.Group();
      base.position.set(x, y, z);
      // local +x points across the road toward the centreline
      base.rotation.y = Math.atan2(f.rz * side, -f.rx * side);
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.1, 0.3), post);
      pole.position.y = 0.55;
      const hub = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.42), dark);
      hub.position.y = 1.05;
      const pivot = new THREE.Group();
      pivot.position.y = 1.05;
      const len = half + 0.6;
      const armGeo = new THREE.BoxGeometry(len, 0.13, 0.09);
      armGeo.translate(len / 2, 0, 0);
      const uv = armGeo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * (len / 3));
      const arm = new THREE.Mesh(armGeo, striped);
      const weight = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.25, 0.2), dark);
      weight.position.x = -0.45;
      pivot.add(arm, weight);
      base.add(pole, hub, pivot);
      this.group.add(base);
      const col: Collider = { x: 1e9, z: 1e9, r: len / 2 + 0.5, hw: len / 2, hd: 0.25, rot: base.rotation.y, box: true };
      this.booms.push({ pivot, col, lat });
      cols.push({ x, z, r: 0.4, hw: 0, hd: 0, rot: 0, box: false });

      // signal post with two red lamps and the white lunar lamp, striped mast
      const sf = road.frame(this.sCross - side * 12.5);
      const sl = side * (half + 1.6);
      const sx = sf.x + sf.rx * sl, sz = sf.z + sf.rz * sl;
      const sy = this.ground.terrainAt(sx, sz);
      const sig = new THREE.Group();
      sig.position.set(sx, sy, sz);
      sig.rotation.y = Math.atan2(-sf.tx * side, -sf.tz * side);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.2, 6), striped);
      mast.position.y = 1.6;
      const head = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.36, 0.14), dark);
      head.position.set(0, 2.7, 0.08);
      sig.add(mast, head);
      for (const lx of [-0.3, 0.3]) {
        const m = new THREE.MeshBasicMaterial({ color: '#3a1010' });
        const l = new THREE.Mesh(new THREE.CircleGeometry(0.12, 10), m);
        l.position.set(lx, 2.7, 0.16);
        const visor = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.16, 10, 1, true, Math.PI / 2, Math.PI), dark);
        visor.rotation.x = Math.PI / 2;
        visor.position.set(lx, 2.72, 0.24);
        sig.add(l, visor);
        this.redMats.push(m);
      }
      const mm = new THREE.MeshBasicMaterial({ color: '#40403a' });
      const moon = new THREE.Mesh(new THREE.CircleGeometry(0.09, 10), mm);
      moon.position.set(0, 2.98, 0.16);
      this.moonMats.push(mm);
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.7), new THREE.MeshLambertMaterial({ map: warnTex, alphaTest: 0.5 }));
      plate.position.set(0, 2.1, 0.08);
      sig.add(moon, plate);
      this.group.add(sig);
      cols.push({ x: sx, z: sz, r: 0.25, hw: 0, hd: 0, rot: 0, box: false });

      // advance warning sign 150 m out
      const wf = road.frame(this.sCross - side * 150);
      const wl = side * (half + 1.9);
      const wx = wf.x + wf.rx * wl, wz = wf.z + wf.rz * wl;
      const wy = this.ground.terrainAt(wx, wz);
      const rot = Math.atan2(-wf.tx * side, -wf.tz * side);
      b.add('flat', boxGeo(0.07, 2.6, 0.07), mat(wx, wy + 1.3, wz, 0, rot, 0), '#8a8a86');
      b.add(warnKey, new THREE.PlaneGeometry(1.0, 1.0), mat(wx, wy + 2.2, wz, 0, rot, 0).multiply(mat(0, 0, 0.05)));
    }
  }

  private buildTrain(): void {
    const mats = { body: new THREE.MeshLambertMaterial({ vertexColors: true }), lamp: this.lampMat };
    type AddPart = (key: string, g: THREE.BufferGeometry, x: number, y: number, z: number, c: string) => void;
    // The procedural cars keep the complete train visible while GLBs load or if a file fails.
    const make = (model: FreightModel, fill: (add: AddPart, len: number) => void): Car => {
      const b = new Bucket();
      const len = FREIGHT_LENGTH[model];
      fill((key, g, x, y, z, c) => b.add(key, g, mat(x, y, z), c), len);
      const group = b.build(mats, 'train');
      group.visible = false;
      this.group.add(group);
      return { group, model, len, off: 0 };
    };
    const bogies = (add: AddPart, L: number) => {
      for (const z of [-L / 2 + 2, L / 2 - 2]) {
        add('body', boxGeo(2.4, 0.6, 2.6), 0, 0.55, z, '#222220');
        for (const s of [-1, 1]) for (const dz of [-0.8, 0.8]) add('body', new THREE.CylinderGeometry(0.45, 0.45, 0.12, 12).rotateZ(Math.PI / 2), s * RAIL_GAUGE_HALF, 0.45, z + dz, '#2a2826');
      }
      add('body', boxGeo(2.8, 0.25, L - 0.4), 0, 1.05, 0, '#2a2826');
    };
    // 2TE10-style diesel: green with a yellow stripe and a red nose
    const loco = () => make('teplovoz', (add, L) => {
      bogies(add, L);
      add('body', boxGeo(3.1, 2.9, L - 3), 0, 2.65, -1.2, '#3e5c3a');
      add('body', boxGeo(3.1, 2.6, 3.2), 0, 2.5, L / 2 - 2.0, '#3e5c3a');
      add('body', boxGeo(3.12, 0.35, L - 0.5), 0, 2.05, 0, '#d8b23a');
      add('body', boxGeo(3.1, 1.2, 0.6), 0, 1.8, L / 2 - 0.3, '#b8322c');
      add('body', boxGeo(2.6, 0.9, 0.08), 0, 3.3, L / 2 - 0.42, '#2a3640');
      add('body', boxGeo(3.0, 0.3, L - 2), 0, 4.2, -0.6, '#5a5e5a');
      add('lamp', new THREE.CylinderGeometry(0.18, 0.18, 0.1, 10).rotateX(Math.PI / 2), 0, 3.95, L / 2 - 0.5, '#fff6d8');
      for (const s of [-1, 1]) add('lamp', boxGeo(0.2, 0.2, 0.06), s * 1.0, 1.6, L / 2 + 0.01, '#fff6d8');
    });
    const boxcar = (model: 'vagon1' | 'vagon2') => make(model, (add, L) => {
      bogies(add, L);
      add('body', boxGeo(3.0, 3.0, L - 0.6), 0, 2.7, 0, model === 'vagon1' ? '#7a4a32' : '#6a3e2c');
      add('body', new THREE.CylinderGeometry(1.6, 1.6, L - 0.6, 10, 1, false, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2).scale(0.95, 0.18, 1), 0, 4.2, 0, '#6a6a64');
      for (const s of [-1, 1]) add('body', boxGeo(0.04, 2.4, 2.4), s * 1.51, 2.55, 0, '#4a3a2c');
      for (let z = -L / 2 + 1; z < L / 2 - 0.5; z += 1.5) for (const s of [-1, 1]) add('body', boxGeo(0.05, 3.0, 0.08), s * 1.52, 2.7, z, '#5a4232');
    });
    const tank = (model: 'cisterna1' | 'cisterna2') => make(model, (add, L) => {
      bogies(add, L);
      add('body', new THREE.CylinderGeometry(1.45, 1.45, L - 1.4, 12).rotateX(Math.PI / 2), 0, 2.75, 0, '#1e1e1e');
      add('body', new THREE.CylinderGeometry(0.5, 0.5, 0.5, 8), 0, 4.3, 0, '#2a2a28');
      add('body', boxGeo(2.98, 0.3, 1.2), 0, 2.75, 0, '#d8b23a');
    });
    const gondola = (model: 'vagon1' | 'vagon2') => make(model, (add, L) => {
      bogies(add, L);
      add('body', boxGeo(3.1, 2.0, L - 0.4), 0, 2.2, 0, '#5a4a3a');
      add('body', boxGeo(2.9, 0.4, L - 0.8), 0, 3.15, 0, '#1e1c1a');
      for (let z = -L / 2 + 1; z < L / 2 - 0.5; z += 1.6) for (const s of [-1, 1]) add('body', boxGeo(0.06, 2.0, 0.1), s * 1.56, 2.2, z, '#3e3226');
    });
    const timber = (model: 'vagon1' | 'vagon2') => make(model, (add, L) => {
      bogies(add, L);
      add('body', boxGeo(2.9, 0.2, L - 0.4), 0, 1.3, 0, '#3a3430');
      for (let r = 0; r < 3; r++) for (let i = 0; i < 6 - r; i++) add('body', new THREE.CylinderGeometry(0.22, 0.22, L - 1.5, 7).rotateX(Math.PI / 2), -1.1 + i * 0.44 + r * 0.22, 1.62 + r * 0.38, 0, '#8a6a4a');
      for (const z of [-4, 0, 4]) for (const s of [-1, 1]) add('body', boxGeo(0.12, 1.8, 0.12), s * 1.4, 2.1, z, '#2a2826');
    });
    const consist = [
      loco(), loco(),
      boxcar('vagon1'), boxcar('vagon2'), tank('cisterna1'), tank('cisterna2'), tank('cisterna1'),
      gondola('vagon1'), boxcar('vagon2'), timber('vagon1'), timber('vagon2'), boxcar('vagon1'),
      tank('cisterna2'), gondola('vagon2'), gondola('vagon1'), boxcar('vagon2'), timber('vagon1'), boxcar('vagon2'),
    ];
    let off = 0;
    // Each model length already includes both coupler heads.
    for (const c of consist) { c.off = off + c.len / 2; off += c.len; }
    // the second section runs reversed, cab to the rear
    consist[1].group.userData.flip = true;
    this.cars = consist;
    this.trainLen = off;
    const axleCount = consist.reduce((n, car) => n + AXLES[car.model].length, 0);
    this.sound.hitAges = new Float32Array(axleCount);
    this.sound.hitWeights = new Float32Array(axleCount);
    for (let i = 0; i < consist.length; i++) {
      const hd = consist[i].len / 2 + 0.45;
      const hw = 1.6;
      this.trainCols.push({ x: 1e9, z: 1e9, r: Math.hypot(hw, hd) + 0.5, hw, hd, rot: 0, box: true, vx: 0, vz: 0 });
    }
    for (const model of new Set(consist.map((car) => car.model))) {
      void loadFreightModel(model).then((template) => {
        if (template) this.pendingTrainModels.set(model, template);
      });
    }
  }

  private applyTrainModels(): void {
    for (const { model, group } of this.cars) {
      const template = this.pendingTrainModels.get(model);
      if (!template) continue;
      const visual = cloneFreightModel(template, this.lampMat);
      for (const fallback of group.children) (fallback as THREE.Mesh).geometry.dispose();
      group.clear().add(visual);
    }
    this.pendingTrainModels.clear();
  }

  /** Booms and train cars that can block the player; registered once as dynamic colliders. */
  dynamicColliders(): Collider[] { return [...this.booms.map((b) => b.col), ...this.trainCols]; }

  update(dt: number, t: number, px: number, pz: number, pvx: number, pvz: number, dark: number): RailSound {
    // Fit loaded models between passes so cars keep their appearance throughout the crossing.
    if (!this.active && this.pendingTrainModels.size) this.applyTrainModels();
    const ox = px - this.cx, oz = pz - this.cz;
    // schedule a train for a race: the lamps start flashing (≈20.6 s before the
    // head) just as a van averaging 65 km/h from here would reach the crossing.
    // Brisker drivers are across before the warning; slower ones wait for the
    // freight to pass. (Hurrying means passing the GAI radar, though.)
    this.cooldown -= dt;
    // measured along the road from the town side: the road winds, a straight
    // line would start the race while the van is still at the post office
    const dRoad = this.cooldown <= 0 && !this.active ? this.sCross - this.ground.main.nearestS(px, pz) : -1;
    if (!this.active && this.cooldown <= 0 && dRoad > 40 && dRoad < 400) {
      const lead = clamp((dRoad / RACE_V + 330 / TRAIN_V) * TRAIN_V, 380, U - 20);
      this.dir = Math.random() < 0.5 ? 1 : -1;
      this.head = -this.dir * lead;
      this.active = true;
      this.hornDone = false;
    }
    const previousHead = this.head;
    let tail = 0;
    if (this.active) {
      this.head += this.dir * TRAIN_V * dt;
      tail = this.head - this.dir * this.trainLen;
      if (this.dir * tail > U + 20) {
        this.active = false;
        this.cooldown = MIN_TRAIN_WAIT + Math.random() * TRAIN_WAIT_VARIATION;
      }
    }
    // crossing logic: warn when the head is within ~20 s, open once the tail is clear
    const headTo = this.active ? -this.dir * this.head : -1e9;   // >0 while approaching
    const tailTo = this.active ? -this.dir * tail : -1e9;
    this.warn = this.active && headTo < 330 && tailTo > -25;
    const lamps = this.warn && Math.floor(t * 1.6) % 2 === 0;
    this.redMats.forEach((m, i) => m.color.set(this.warn && (lamps ? i % 2 === 0 : i % 2 === 1) ? '#ff3a22' : '#3a1010'));
    const moon = !this.warn && Math.floor(t * 1.0) % 2 === 0;
    this.moonMats.forEach((m) => m.color.set(moon ? '#f2f0e0' : '#40403a'));
    const delay = this.warn && headTo < 300 ? 1 : 0;
    this.boomK = clamp(this.boomK + (delay ? dt / 5 : -dt / 4), 0, 1);
    const road = this.ground.main;
    for (const bm of this.booms) {
      bm.pivot.rotation.z = lerp(1.35, 0, smoothstep(0, 1, this.boomK));
      if (this.boomK > 0.7) {
        const side = Math.sign(bm.lat);
        const s = this.sCross - side * 9.5;
        const f = road.frame(s);
        const lat = side * (road.zoneAt(s).width / 4);
        const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
        // arm the boom's collider only once the van is clear of it, so a boom coming down
        // on a van stopped under it never shoves it aside
        const armed = bm.col.x < 1e8;
        if (armed || Math.hypot(px - x, pz - z) > bm.col.hw + 3) { bm.col.x = x; bm.col.z = z; }
      } else { bm.col.x = 1e9; bm.col.z = 1e9; }
    }
    // place the cars
    const yaw = Math.atan2(this.dx * this.dir, this.dz * this.dir);
    const tvx = this.dx * this.dir * TRAIN_V;
    const tvz = this.dz * this.dir * TRAIN_V;
    const rvx = tvx - pvx, rvz = tvz - pvz;
    const sound = this.sound;
    sound.diesel[0].gain = sound.diesel[1].gain = sound.shake = sound.hitCount = 0;
    const wagons = sound.wagons;
    wagons.gain = wagons.dx = wagons.dz = 0;
    let wagonWeight = 0;
    let nearestWagon = WAGON_RANGE;
    const joint = sound.joint;
    const listenerU = ox * this.dx + oz * this.dz;
    // Joints are fixed in world space, with one at the main crossing.
    const jointU = clamp(Math.round(listenerU / JOINT_SPACING) * JOINT_SPACING, -U, U);
    joint.dx = this.dx * jointU - ox;
    joint.dz = this.dz * jointU - oz;
    const jointDistance = Math.hypot(joint.dx, joint.dz);
    const sounding = this.active && dt > 0;
    joint.gain = sounding ? railGain(jointDistance, JOINT_RANGE, 34) : 0;
    joint.cutoff = lerp(1880, 5700, 1 - smoothstep(4, JOINT_RANGE, jointDistance));
    const previousPastJoint = this.dir * (previousHead - jointU);
    const pastJoint = this.dir * (this.head - jointU);
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      const u = this.head - this.dir * c.off;
      const col = this.trainCols[i];
      if (!this.active || Math.abs(u) > U) {
        c.group.visible = false;
        col.x = 1e9;
        col.z = 1e9;
        col.vx = 0;
        col.vz = 0;
        continue;
      }
      const x = this.cx + this.dx * u, z = this.cz + this.dz * u;
      const y = this.heightAt(u) + RAIL_TOP;
      const pitch = -Math.atan2(this.heightAt(u + this.dir * 4) - this.heightAt(u - this.dir * 4), 8);
      c.group.visible = true;
      c.group.position.set(x, y, z);
      const flip = c.group.userData.flip === true;
      c.group.rotation.set(flip ? -pitch : pitch, yaw + (flip ? Math.PI : 0), 0, 'YXZ');
      const dx = x - px, dz = z - pz;
      const d = Math.hypot(dx, dz);
      if (d < 85) {
        col.x = x;
        col.z = z;
        col.rot = yaw;
        col.vx = tvx;
        col.vz = tvz;
      } else {
        col.x = 1e9;
        col.z = 1e9;
        col.vx = 0;
        col.vz = 0;
      }
      if (!sounding) continue;
      const loco = c.model === 'teplovoz';
      const edge = 1 - smoothstep(U - 35, U, Math.abs(u));
      sound.shake = Math.max(sound.shake, (1 - smoothstep(5, SHAKE_RANGE, d)) * (loco ? 1 : 0.38) * edge);
      if (loco && d < DIESEL_RANGE) {
        const diesel = sound.diesel[i];
        diesel.dx = dx;
        diesel.dz = dz;
        diesel.gain = railGain(d, DIESEL_RANGE, 38) * edge;
        const radial = (dx * rvx + dz * rvz) / Math.max(d, 5);
        diesel.pitch = 343 / (343 + clamp(radial, -60, 75));
        diesel.cutoff = lerp(950, 4550, 1 - smoothstep(12, DIESEL_RANGE, d));
      } else if (!loco && d < WAGON_RANGE) {
        const gain = railGain(d, WAGON_RANGE, 44) * edge;
        const weight = gain * gain;
        wagons.dx += dx * weight;
        wagons.dz += dz * weight;
        wagonWeight += weight;
        wagons.gain = Math.max(wagons.gain, gain);
        nearestWagon = Math.min(nearestWagon, d);
      }
      if (joint.gain === 0 || pastJoint < c.off - c.len / 2 || previousPastJoint >= c.off + c.len / 2) continue;
      const axles = AXLES[c.model];
      for (let j = 0; j < axles.length; j++) {
        const axle = c.off - axles[j];
        if (previousPastJoint >= axle || pastJoint < axle) continue;
        const hit = sound.hitCount++;
        sound.hitAges[hit] = (pastJoint - axle) / TRAIN_V;
        sound.hitWeights[hit] = (loco ? 1 : 0.82) * (j % 2 === 0 ? 1 : 0.88) * edge;
      }
    }
    if (wagonWeight > 0) {
      wagons.dx /= wagonWeight;
      wagons.dz /= wagonWeight;
      wagons.cutoff = lerp(360, 1850, 1 - smoothstep(10, WAGON_RANGE, nearestWagon));
    }
    this.lampMat.emissiveIntensity = 0.6 + dark * 1.2;
    const { bell, horn } = sound;
    horn.gain = 0;
    // One crossing blast per pass, on approach to whichever crossing is nearest the listener.
    if (sounding && !this.hornDone) {
      let hornU = 0;
      let bestDist = Math.abs(listenerU);
      for (const c of this.crossings) {
        const cd = Math.abs(listenerU - c.u);
        if (cd < bestDist) {
          bestDist = cd;
          hornU = c.u;
        }
      }
      const approach = this.dir * (hornU - this.head);
      if (approach <= 380 && approach >= (hornU === 0 ? 180 : 60)) {
        const [lx, lz] = this.at(this.head);
        const locoD = Math.hypot(px - lx, pz - lz);
        if (locoD < 500) {
          this.hornDone = true;
          horn.gain = 1 - locoD / 600;
          horn.dx = lx - px;
          horn.dz = lz - pz;
          horn.cutoff = 2000 + 1000 * horn.gain;
        }
      }
    }
    bell.dx = -ox;
    bell.dz = -oz;
    bell.gain = dt > 0 && (this.boomK > 0 || this.warn) ? clamp(1 - Math.hypot(ox, oz) / 260, 0, 1) : 0;
    bell.cutoff = 1300 + 2000 * bell.gain;
    return sound;
  }
}

/**
 * One step of the railway embankment, local z along the line (-len/2 … len/2) and y absolute: a crest
 * 4.2 m wide from height t0 to t1, sides falling at 1 : 1.6 (steeper on a tall bank, so it never
 * spreads past 6 m either side) down to `bottom`, below the ground.
 */
function bankFoot(top: number, bottom: number): number {
  return Math.min(BANK_CREST + Math.max(0, top - bottom) * 1.6, 6);
}

function embankment(len: number, t0: number, t1: number, bottom: number, f0: number, f1: number): THREE.BufferGeometry {
  const crest = BANK_CREST;
  const z0 = -len / 2, z1 = len / 2;
  const pos: number[] = [], uv: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], ua: number[], ub: number[], uc: number[], ud: number[]) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    uv.push(...ua, ...ub, ...uc, ...ua, ...uc, ...ud);
  };
  for (const side of [-1, 1]) {
    const sl0 = Math.hypot(f0 - crest, t0 - bottom) / 2, sl1 = Math.hypot(f1 - crest, t1 - bottom) / 2;
    const a = [side * crest, t0, z0], b = [side * crest, t1, z1], c = [side * f1, bottom, z1], d = [side * f0, bottom, z0];
    // wound so the face looks outward on either side
    if (side > 0) quad(a, b, c, d, [0, z0 / 2], [0, z1 / 2], [sl1, z1 / 2], [sl0, z0 / 2]);
    else quad(a, d, c, b, [0, z0 / 2], [sl0, z0 / 2], [sl1, z1 / 2], [0, z1 / 2]);
  }
  quad([-crest, t0, z0], [-crest, t1, z1], [crest, t1, z1], [crest, t0, z0], [0, z0 / 2], [0, z1 / 2], [crest, z1 / 2], [crest, z0 / 2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
