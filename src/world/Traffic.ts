import * as THREE from 'three';
import { clamp, damp } from '../core/math';
import type { Ground } from './Ground';
import { Collider } from './Props';
import type { Railway } from './Railway';
import { Officer } from './Officer';
import { crewFor, isPolice } from './Cars';
import { buildVehicle, rollWheels, setBeacons, setBrake, VehicleKind, VehicleModel } from './Vehicles';
import { setHighBeam } from './Headlights';
import { normalizeMtzPaint } from './MtzModel';
import { MtzTraffic } from './MtzTraffic';

/** A drivable polyline: the asphalt run (main road up to the fork, then the stub) or the dirt run beyond. */
export interface Actor {
  x: number; z: number; vx: number; vz: number; yaw: number; hw: number; hl: number;
  /** For sirens: the path position, so cars ahead on it can give way. */
  siren?: boolean; path?: Path; d?: number; dir?: number;
}

export class Path {
  xs: number[] = []; zs: number[] = []; cum: number[] = [];
  length = 0;
  constructor(readonly name: 'asphalt' | 'dirt') {}
  push(x: number, z: number): void {
    const n = this.xs.length;
    if (n) { const d = Math.hypot(x - this.xs[n - 1], z - this.zs[n - 1]); if (d < 0.5) return; this.length += d; }
    this.xs.push(x); this.zs.push(z); this.cum.push(this.length);
  }
  frame(d: number, out: { x: number; z: number; tx: number; tz: number }): typeof out {
    d = clamp(d, 0, this.length);
    const lo = this.segmentAt(d), hi = lo + 1;
    const seg = this.cum[hi] - this.cum[lo] || 1;
    const t = (d - this.cum[lo]) / seg;
    const dx = this.xs[hi] - this.xs[lo], dz = this.zs[hi] - this.zs[lo];
    const l = Math.hypot(dx, dz) || 1;
    out.x = this.xs[lo] + dx * t; out.z = this.zs[lo] + dz * t; out.tx = dx / l; out.tz = dz / l;
    return out;
  }

  /** Cubic interpolation gives the steered rig a continuous tangent between road samples. */
  smoothFrame(d: number): { x: number; z: number; tx: number; tz: number } {
    const lo = this.segmentAt(d), hi = lo + 1;
    const pre = Math.max(0, lo - 1), post = Math.min(this.cum.length - 1, hi + 1);
    const span = this.cum[hi] - this.cum[lo];
    const a = span / (this.cum[hi] - this.cum[pre]), b = span / (this.cum[post] - this.cum[lo]);
    const t = clamp((d - this.cum[lo]) / span, 0, 1);
    const t2 = t * t, t3 = t2 * t;
    const coord = (p: number[]) => {
      const m = (p[hi] - p[pre]) * a, n = (p[post] - p[lo]) * b;
      const v = p[hi] - p[lo], u = d - (this.cum[lo] + t * span);
      const tangent = (6 * (t - t2) * v + (3 * t2 - 4 * t + 1) * m + (3 * t2 - 2 * t) * n) / span;
      return [p[lo] + (3 * t2 - 2 * t3) * v + (t3 - 2 * t2 + t) * m + (t3 - t2) * n + u * tangent, tangent];
    };
    const [x, dx] = coord(this.xs), [z, dz] = coord(this.zs);
    const l = Math.hypot(dx, dz) || 1;
    return { x, z, tx: dx / l, tz: dz / l };
  }

  private segmentAt(d: number): number {
    let lo = 0, hi = this.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.cum[m] <= d) lo = m; else hi = m; }
    return lo;
  }
}

interface Car {
  model: VehicleModel;
  path: Path;
  d: number;
  dir: 1 | -1;
  v: number;
  vmax: number;
  col: Collider;
  trailerCol: Collider;
  mtz?: MtzTraffic;
  held: number;
  honked: boolean;
  live: boolean;
  x: number; z: number; vx: number; vz: number;
  spray: THREE.Sprite[];
  /** Displacement from the rail path after being hit: position, velocity, spin, seconds left standing wrecked. */
  sh: { x: number; z: number; vx: number; vz: number; yaw: number; w: number; t: number };
  /** 0…1 how far it has pulled over to let a siren by. */
  yield: number;
  /**
   * High-beam warning of a manned post: 0 not yet decided, 1 will flash, −1 will not.
   * `warnT` is seconds into the blinks (−1 idle); `warnN` is one blink or two.
   */
  warn: -1 | 0 | 1;
  warnT: number;
  warnN: 1 | 2;
}

type TrafficVehicle = readonly [kind: VehicleKind, color: string, speed: number];
const SIDECAR_ASPHALT: TrafficVehicle = ['sidecar', '#495a43', 16];
const SIDECAR_DIRT: TrafficVehicle = ['sidecar', '#495a43', 8];
const KINDS_ASPHALT: TrafficVehicle[] = [
  ['zil', '#5a7aa0', 14], ['zil', '#6a8a5a', 14], ['gaz53', '#4a6a4a', 13], ['milk', '#3e6a9a', 13], ['kamaz', '#d8822a', 16],
  // passenger cars: modelled foreign bodies in 90s paint and liveries
  ['sedan', '#7a1e24', 20], ['sedan', '#2e4a6a', 20], ['compact', '#3e5a3a', 18],
  ['suv', '#18191b', 23], ['taxi', '#e0b42a', 19], ['militia', '#ecece6', 18], ['militiaSuv', '#ecece6', 17],
  ['kosmich404', 'stock', 19], ['paz', 'white-blue', 13], ['mtz80', 'stock', 8],
  // pixel-art Zhiguli, Bobik, LiAZ bus and an ambulance (Soviet.ts; the colour names the paint variant)
  ['vaz2101', 'yellow', 18], ['vaz2101', 'grey', 18], ['vaz2105', 'green', 19], ['vaz2105', 'baklaj', 19], ['vaz2106', 'blue', 20], ['vaz2106', 'red', 20],
  ['bobik', 'khaki', 17], ['liaz', 'yellow', 13], ['liaz', 'red', 13], ['ambulance', 'skoraya', 22],
  ['uaz', '#4e5e3e', 15], ['zil', '#c8a040', 14], ['volga', 'stock', 20], ['volga', 'stock', 20], SIDECAR_ASPHALT,
];
const KINDS_DIRT: TrafficVehicle[] = [
  ['mtz80', 'stock', 6], ['gaz53', '#4a6a4a', 8], ['bobik', 'khaki', 10], ['bobik', 'yellow', 9], ['vaz2101', 'grey', 8], ['vaz2106', 'blue', 8], ['milk', '#3e6a9a', 7], ['zil', '#6a8a5a', 8], ['uaz', '#4e5e3e', 9], ['volga', 'stock', 9],
  // the GAI's 4×4 patrols the forest track too; its saloons stay on the asphalt
  ['militiaSuv', '#ecece6', 9], SIDECAR_DIRT,
];

export interface TrafficSound { gain: number; pitch: number; heavy: number; honk: number }

/** The player's van footprint (half width, half length) for traffic to keep clear of. */
const VAN_HW = 1.0, VAN_HL = 2.25;
const TRAFFIC_MASS = 1300, SIDECAR_MASS = 420; // kg, including the rider
const MTZ_MASS = 5400; // tractor and empty trailer
/** Comfortable braking (m/s²) traffic plans with, and what it can do in an emergency. */
const DECEL = 3.2, DECEL_MAX = 8;
/** Speed that still lets a car stop within `gap` metres (plus whatever the leader is doing). */
export const stopSpeed = (gap: number, lead = 0) => Math.sqrt(2 * DECEL * Math.max(0, gap) + lead * lead);

/**
 * How far an oncoming car is when it blinks its high beams.
 * Soft per-lamp glare carries the one or two short flashes in the 360p frame.
 * The blinks finish before the cars pass; at night they can start farther away.
 * Closer than MIN the car has already cleared the post inside a gap too short
 * to read as anything but glare, and it stays dark.
 * Closing speed on the asphalt is about 30–40 m/s. The post is usually much
 * further ahead than the car: only a car already between the van and the post
 * may flash. The tight case is the road home, which meets the highway 86 m
 * before the lay-by — 76 sits just inside that, so the first car past the
 * booth still blinks as you turn onto the asphalt.
 */
const WARN_AT = 76;
const WARN_AT_NIGHT = 108;
const WARN_MIN = 32;
/** A car this close behind one that already flashed stays dark: not every one in a row. */
const WARN_GAP = 85;
/** Metres past the post before a flash counts — abreast of the booth is not "already by". */
const WARN_PAST = 8;
const FLASH_ON = 0.16;
const FLASH_OFF = 0.18;

function beamPulse(t: number, n: number): number {
  const period = FLASH_ON + FLASH_OFF;
  const i = Math.floor(t / period);
  if (i >= n) return 0;
  return t - i * period < FLASH_ON ? 1 : 0;
}
function flashEnd(n: number): number {
  return n * (FLASH_ON + FLASH_OFF) - FLASH_OFF;
}

export class Traffic {
  readonly group = new THREE.Group();
  readonly paths: Path[];
  private cars: Car[] = [];
  private pool = new Map<string, VehicleModel[]>();
  private rigs = new WeakMap<VehicleModel, MtzTraffic>();
  private readonly height = (x: number, z: number) => this.ground.height(x, z);
  private spawnT = 3;
  private introducedSidecar = false;
  private readonly f = { x: 0, z: 0, tx: 0, tz: 0 };
  private readonly junction: number;
  private honkQ = 0;

  private sprayMat: THREE.SpriteMaterial;
  /** Hardest hit on any car since the last read, m/s (for the sound). */
  crashed = 0;
  /** Big things the police put on the road (chase car, roadblock); cars give way to them and let sirens by. */
  actors: Actor[] = [];
  /** Main-road distance where the forest track is shut for the day (the sawmill), or null. */
  closedAt: number | null = null;
  /**
   * Manned posts drivers warn about, by source ('gai', and whatever posts come later).
   * Each entry is a world point: it counts once it sits within POST_REACH of a traffic
   * path, so a new road warns on its own as soon as that road carries traffic.
   */
  private postSrc = new Map<string, { x: number; z: number }[]>();
  private pins: { path: Path; d: number }[] = [];
  private pinKey = '';
  /** +1/−1, the way the van was last driving along a traffic path. 0 until it has. */
  private heading = 0;

  constructor(private ground: Ground, private rail: Railway | null, dynamic: Collider[], sprayTex: THREE.Texture,
    private readonly buildMtzDriver?: () => THREE.Group) {
    this.sprayMat = new THREE.SpriteMaterial({ map: sprayTex, transparent: true, depthWrite: false, opacity: 0, color: '#c8ccce' });
    const main = ground.main, stub = ground.stub;
    this.junction = ground.marks.junction;
    const a = new Path('asphalt');
    for (let s = 0; s <= this.junction; s += 2) { const f = main.frame(s); a.push(f.x, f.z); }
    const s0 = stub.nearestS(main.frame(this.junction).x, main.frame(this.junction).z);
    this.stubFrom = s0 + 4 - this.junction;
    for (let s = s0 + 4; s <= stub.length; s += 2) { const f = stub.frame(s); a.push(f.x, f.z); }
    const b = new Path('dirt');
    for (let s = this.junction; s <= main.length; s += 2) { const f = main.frame(s); b.push(f.x, f.z); }
    this.paths = [a, b];
    for (let i = 0; i < 6; i++) {
      const col: Collider = { x: 1e9, z: 1e9, r: 4, hw: 1, hd: 3, rot: 0, box: true, mass: TRAFFIC_MASS };
      const trailerCol: Collider = { ...col, mass: MTZ_MASS };
      dynamic.push(col, trailerCol);
      const spray = [0, 1, 2].map(() => { const sp = new THREE.Sprite(this.sprayMat.clone()); sp.visible = false; this.group.add(sp); return sp; });
      this.cars.push({ model: null as unknown as VehicleModel, path: a, d: 0, dir: 1, v: 0, vmax: 10, col, trailerCol, held: 0, honked: false, live: false, x: 0, z: 0, vx: 0, vz: 0, spray, sh: { x: 0, z: 0, vx: 0, vz: 0, yaw: 0, w: 0, t: 0 }, yield: 0, warn: 0, warnT: -1, warnN: 1 });
      const car = this.cars[this.cars.length - 1];
      // a hit shoves the car off its line, spins it a little and leaves it standing for a while
      col.hit = (nx, nz, j, sp) => {
        const h = car.sh, m = col.mass ?? TRAFFIC_MASS;
        h.vx += (nx * j) / m; h.vz += (nz * j) / m;
        h.w += (Math.random() < 0.5 ? -1 : 1) * Math.min(1.6, (j / m) * 0.25);
        h.t = 8 + Math.min(10, sp);
        this.crashed = Math.max(this.crashed, sp);
      };
      trailerCol.hit = col.hit;
    }
  }

  private model(kind: VehicleKind, color: string): VehicleModel {
    if (kind === 'mtz80') color = normalizeMtzPaint(color);
    const key = kind + color;
    const free = this.pool.get(key);
    if (free && free.length) return free.pop()!;
    const m = buildVehicle(kind, color, Math.floor(Math.random() * 8));
    m.group.userData.color = color;
    if (m.kind === 'mtz80' && this.buildMtzDriver) m.group.add(this.buildMtzDriver());
    if (isPolice(kind)) {
      // a crew behind the tinted glass, posed once
      const crew = crewFor(kind);
      for (const place of [crew.driver, crew.partner]) {
        const o = new Officer(false);
        o.setMode('sit');
        o.group.position.copy(place.seat);
        o.group.scale.setScalar(crew.scale);
        o.update(3);
        m.group.add(o.group);
      }
    }
    this.group.add(m.group);
    if (m.articulation) {
      const rig = new MtzTraffic(m, m.articulation);
      this.rigs.set(m, rig);
      this.group.add(rig.group);
    }
    return m;
  }

  private release(c: Car): void {
    c.live = false;
    c.col.x = 1e9; c.col.z = 1e9;
    c.trailerCol.x = c.trailerCol.z = 1e9;
    c.trailerCol.vx = c.trailerCol.vz = 0;
    if (c.mtz) c.mtz.group.visible = false;
    c.mtz = undefined;
    for (const sp of c.spray) sp.visible = false;
    if (!c.model) return;
    setHighBeam(c.model.lights, 0);
    c.model.group.visible = false;
    const key = c.model.kind + c.model.group.userData.color;
    const list = this.pool.get(key) ?? [];
    list.push(c.model);
    this.pool.set(key, list);
  }

  /**
   * The nearest car in the way of something driving `dir` along `path` at distance `d` and
   * lateral offset `lat`, within `range`: centre distance, its length and its speed along
   * our direction (negative when oncoming). Used by the police so the patrol never drives through traffic.
   */
  lead(path: Path, d: number, dir: number, lat: number, range: number): { gap: number; v: number; len: number; oncoming: boolean } | null {
    let best: { gap: number; v: number; len: number; oncoming: boolean } | null = null;
    let bestEdge = Infinity;
    for (const o of this.cars) {
      if (!o.live || o.path !== path) continue;
      const front = o.model.length / 2;
      const rear = o.mtz?.rearExtent ?? front;
      const len = front + rear;
      const gap = dir * (o.d - d + o.dir * (front - rear) / 2);
      if (o.mtz ? gap + len / 2 < 0 || gap - len / 2 > range : gap < 0 || gap > range) continue;
      if (Math.abs(this.laneOf(o) - lat) > 2.3) continue;
      const edge = gap - len / 2;
      if (edge < bestEdge) {
        bestEdge = edge;
        best = { gap, v: o.dir === dir ? o.v : -o.v, len, oncoming: o.dir !== dir };
      }
    }
    return best;
  }

  /** Where the player is on the traffic network: path, distance along it, lateral offset. */
  locate(px: number, pz: number): { path: Path; d: number; lat: number } | null {
    const hit = this.ground.nearestRoad(px, pz, 14);
    if (!hit) return null;
    const road = hit.sample.road;
    if (road === this.ground.main) return this.onMain(hit.s, hit.lat);
    if (road !== this.ground.stub) {
      // another road (the road home, a village street) where it meets the highway: still on the
      // highway if on its carriageway; off it, nowhere on the traffic's network
      const main = this.ground.main, s = main.nearestS(px, pz), f = main.frame(s);
      const dx = px - f.x, dz = pz - f.z, lat = dx * f.rx + dz * f.rz;
      return Math.abs(lat) < 6 && Math.abs(dx * f.tx + dz * f.tz) < 3 ? this.onMain(s, lat) : null;
    }
    // on the stub: find the path distance by matching the nearest polyline vertex
    const p = this.paths[0];
    let best = 0, bd = Infinity;
    for (let i = Math.floor(this.junction / 2); i < p.xs.length; i++) {
      const dd = (p.xs[i] - px) ** 2 + (p.zs[i] - pz) ** 2;
      if (dd < bd) { bd = dd; best = i; }
    }
    return { path: p, d: p.cum[best], lat: hit.lat };
  }

  private onMain(s: number, lat: number): { path: Path; d: number; lat: number } {
    return s < this.junction ? { path: this.paths[0], d: s, lat } : { path: this.paths[1], d: s - this.junction, lat };
  }

  /** Asphalt path distance → branch-road distance, past the fork (the asphalt path runs on along the branch). */
  private stubFrom = 0;

  private zoneSpeed(c: Car): number {
    if (c.path.name === 'asphalt') {
      // on along the branch, past its asphalt: gravel and the lakeside dirt are taken slower
      if (c.d <= this.junction + 20) return c.vmax;
      const z = this.ground.stub.zoneAt(c.d + this.stubFrom);
      return z.surface === 'asphalt' ? c.vmax : Math.min(c.vmax, z.surface === 'dirt' ? 7 : 10);
    }
    const z = this.ground.main.zoneAt(this.junction + c.d);
    return Math.min(c.vmax, z.surface === 'mud' ? 3.5 : z.surface === 'wood' ? 3 : z.tag === 'forest' ? 6 : 8);
  }

  private laneOf(c: Car): number { return this.laneAt(c.path, c.d, c.dir); }

  /** Lateral offset of the right-hand lane for a car heading dir along path at d. */
  laneAt(path: Path, d: number, dir: number): number {
    const s = path.name === 'dirt' ? this.junction + d : d;
    const w = path.name === 'dirt' || s < this.junction ? this.ground.main.zoneAt(s).width : 6;
    return dir * Math.min(1.7, w / 4 + 0.15);
  }

  private mtzLane(c: Car): (d: number) => { x: number; z: number } {
    return d => {
      const f = c.path.smoothFrame(d);
      // A fixed track through each road avoids sidestepping at width boundaries.
      const lat = c.dir * ((c.path.name === 'dirt' ? 1.3 : 1.65) + c.yield * 1.1);
      return { x: f.x - f.tz * lat, z: f.z + f.tx * lat };
    };
  }

  private fleetColor(kind: VehicleKind, path: Path, d: number, defaultColor: string): string {
    const { sosStart, sosEnd, farm, town } = this.ground.marks;
    if (path.name === 'asphalt') {
      return kind === 'volga' ? d < town + 150 ? 'white' : 'gray' : defaultColor;
    }
    const s = this.junction + d;
    const nearSosnovka = s >= sosStart - 100 && s <= sosEnd + 100;
    const nearFarm = Math.abs(s - farm) < 225;
    if (kind === 'mtz80') {
      const inSosnovka = nearSosnovka && this.ground.main.zoneAt(s).tag === 'fields';
      return inSosnovka || nearFarm ? 'red' : 'stock';
    }
    return kind === 'volga' && (nearSosnovka || nearFarm) ? 'gray' : defaultColor;
  }

  private spawn(c: Car, pl: { path: Path; d: number }, pdir: 1 | -1, introduceSidecar: boolean): boolean {
    // The Kosmich represents one car with its own registration.
    const kinds = (pl.path.name === 'asphalt' ? KINDS_ASPHALT : KINDS_DIRT).filter(([kind]) =>
      kind !== 'kosmich404' || !this.cars.some(car => car.live && car.model.kind === kind));
    const [kind, defaultColor, vmax] = introduceSidecar ? SIDECAR_ASPHALT : kinds[Math.floor(Math.random() * kinds.length)];
    let dir: 1 | -1 = pdir === 1 ? -1 : 1;
    let d = pl.d + pdir * 230;
    if (!introduceSidecar) {
      // Mostly oncoming; sometimes a slower vehicle ahead or a faster one behind.
      const r = Math.random();
      if (r < 0.62) d = pl.d + pdir * (300 + Math.random() * 80);
      else {
        dir = pdir;
        d = r < 0.85 || vmax < 10 ? pl.d + pdir * (260 + Math.random() * 60) : pl.d - pdir * (220 + Math.random() * 40);
      }
    }
    if (d < 10 || d > pl.path.length - 10) return false;
    // the track is shut: nobody sets off toward the block (they would only stand in front of it)
    if (this.closedAt !== null && pl.path.name === 'dirt' && dir * (this.closedAt - this.junction - d) > 0) return false;
    // keep spacing to other cars on the same path
    if (this.cars.some((o) => o.live && o.path === pl.path && Math.abs(o.d - d) < 40)) return false;
    const color = this.fleetColor(kind, pl.path, d, defaultColor);
    c.model = this.model(kind, color);
    c.model.group.userData.flash = Math.random() < 0.4;
    c.model.group.visible = true;
    c.path = pl.path; c.d = d; c.dir = dir; c.vmax = introduceSidecar ? vmax : vmax * (0.85 + Math.random() * 0.25);
    c.sh.x = c.sh.z = c.sh.vx = c.sh.vz = c.sh.yaw = c.sh.w = c.sh.t = 0;
    c.v = this.zoneSpeed(c) * 0.9; c.held = 0; c.honked = false; c.live = true;
    c.yield = 0; c.warn = 0; c.warnT = -1; c.warnN = 1;
    c.col.hw = c.model.width / 2; c.col.hd = c.model.length / 2; c.col.r = Math.hypot(c.col.hw, c.col.hd);
    c.col.mass = kind === 'mtz80' ? MTZ_MASS : kind === 'sidecar' ? SIDECAR_MASS : TRAFFIC_MASS;
    c.mtz = this.rigs.get(c.model);
    if (c.mtz) {
      const { trailerWidth, trailerLength } = c.mtz.rig;
      c.trailerCol.hw = trailerWidth / 2;
      c.trailerCol.hd = trailerLength / 2;
      c.trailerCol.r = Math.hypot(c.trailerCol.hw, c.trailerCol.hd);
      c.mtz.reset(this.mtzLane(c), d, dir, this.height);
      c.mtz.collider(c.trailerCol, 0);
      c.mtz.group.visible = true;
    }
    return true;
  }

  update(dt: number, t: number, px: number, pz: number, pvx: number, pvz: number, wet: number, pyaw = 0): TrafficSound {
    const vfx = -Math.sin(pyaw), vfz = -Math.cos(pyaw);
    const pl = this.locate(px, pz);
    let along = 0;
    if (pl) {
      const f = pl.path.frame(pl.d, this.f);
      along = pvx * f.tx + pvz * f.tz;
      if (along > 1.5) this.heading = 1;
      else if (along < -1.5) this.heading = -1;
    }
    // The first drive from Urmanly to Klyuchevsk gets one oncoming sidecar on the highway.
    // Wait until the van has made the turn. The same stretch works in either direction.
    this.spawnT -= dt;
    const introduceSidecar = dt > 0 && !this.introducedSidecar && pl?.path.name === 'asphalt' &&
      Math.abs(pl.lat) <= 3 && Math.abs(along) > 1.5 &&
      pl.d >= this.ground.marks.town + 25 && pl.d <= this.ground.marks.home + 25;
    if (pl && (introduceSidecar || this.spawnT <= 0)) {
      const limit = pl.path.name === 'asphalt' ? 5 : 2;
      const live = this.cars.filter((c) => c.live && c.path === pl.path).length;
      const free = this.cars.find((c) => !c.live);
      const spawned = free && live < limit && this.spawn(free, pl, along < -1 ? -1 : 1, introduceSidecar);
      if (spawned && free.model.kind === 'sidecar') this.introducedSidecar = true;
      if (spawned || this.spawnT <= 0) this.spawnT = pl.path.name === 'asphalt' ? 7 + Math.random() * 12 : 25 + Math.random() * 30;
    }
    let best = { gain: 0, pitch: 1, heavy: 0, honk: 0 };
    for (const c of this.cars) {
      if (!c.live) continue;
      // despawn when far away, off the path ends, or the player is on another path
      const gapP = pl && pl.path === c.path ? c.d - pl.d : 1e9;
      if (Math.abs(gapP) > 460 || c.d < 2 || c.d > c.path.length - 2) { this.release(c); continue; }
      const lane = this.laneOf(c);
      // target speed: road, the van in our way, other traffic, crossing booms
      let target = this.zoneSpeed(c);
      const ahead = c.dir * gapP;
      // anything big that moves or stands on the road in world space, the van first:
      // its rotated footprint against the corridor this car is about to drive through
      const hf = c.path.frame(c.d, this.f);
      const hx0 = c.mtz ? Math.sin(c.model.group.rotation.y) : c.dir * hf.tx;
      const hz0 = c.mtz ? Math.cos(c.model.group.rotation.y) : c.dir * hf.tz;
      const cx = c.mtz ? c.model.group.position.x : hf.x - hf.tz * lane;
      const cz = c.mtz ? c.model.group.position.z : hf.z + hf.tx * lane;
      const hd = c.model.length / 2, hw = c.model.width / 2;
      let contact = false;
      const watch = (ax: number, az: number, avx: number, avz: number, afx: number, afz: number, ahw: number, ahl: number, margin = 0.6) => {
        const rx = ax - cx, rz = az - cz;
        const fwd = rx * hx0 + rz * hz0, lat = Math.abs(rz * hx0 - rx * hz0);
        const ca = Math.abs(afx * hx0 + afz * hz0), sa = Math.sqrt(Math.max(0, 1 - ca * ca));
        const pLat = ahw * ca + ahl * sa, pLong = ahl * ca + ahw * sa;
        if (fwd > 0 && fwd < 80 && lat < hw + pLat + margin) {
          const gap = fwd - hd - pLong;
          const lead = Math.max(0, avx * hx0 + avz * hz0);
          target = Math.min(target, stopSpeed(gap - 3.5, lead));
          if (gap < 1.2 && lead < 0.5) contact = true;
        }
      };
      watch(px, pz, pvx, pvz, vfx, vfz, VAN_HW, VAN_HL);
      // the patrol car in a chase, and whatever the police have parked across the road
      for (const a of this.actors) watch(a.x, a.z, a.vx, a.vz, Math.sin(a.yaw), Math.cos(a.yaw), a.hw, a.hl);
      // an emergency vehicle with its siren on, coming up behind: pull over to the verge and slow right down
      const sirenBehind = this.actors.some((a) => a.siren && a.path === c.path && a.dir === c.dir && c.dir * (c.d - (a.d ?? 0)) > 4 && c.dir * (c.d - (a.d ?? 0)) < 170);
      if (sirenBehind) target = Math.min(target, 5);
      for (const o of this.cars) {
        if (o === c || !o.live || o.path !== c.path) continue;
        if (o.dir !== c.dir || (o.mtz && o.sh.t > 0)) {
          if (o.mtz) {
            const b = o.trailerCol;
            watch(b.x, b.z, b.vx ?? 0, b.vz ?? 0, Math.sin(b.rot), Math.cos(b.rot), b.hw, b.hd, 0);
          }
          if (o.dir !== c.dir) continue;
        }
        const g = c.dir * (o.d - c.d);
        if (g > 0 && g < 60) {
          const clearance = g - (o.mtz?.rearExtent ?? o.model.length / 2) - hd;
          target = Math.min(target, stopSpeed(clearance - 4, o.v));
          if (o.mtz && clearance < 1.2 && o.v < 0.5) contact = true;
        }
      }
      if (this.rail && this.rail.blocked && c.path.name === 'asphalt') {
        const toX = c.dir * (this.rail.sCross - c.d);
        if (toX > 0 && toX < 80) target = Math.min(target, stopSpeed(toX - 12 - hd));
      }
      // brake as hard as the plan needs (up to an emergency stop), accelerate gently;
      // touching the van means standing still, never shoving it
      const braking = target < c.v - 0.4;
      if (contact || c.sh.t > 0) c.v = 0;
      else if (c.v > target) c.v = Math.max(target, c.v - clamp((c.v - target) * 2, DECEL * 0.6, DECEL_MAX) * dt);
      else c.v = Math.min(target, c.v + dt * (c.vmax > 12 ? 1.6 : 0.9));
      setBrake(c.model, braking || c.v < 0.3);
      if (!c.mtz) rollWheels(c.model, c.v * dt);
      if (!c.mtz || c.v > 0) c.yield = damp(c.yield, sirenBehind ? 1 : 0, 1.6, dt);
      if (c.model.beacons.length) setBeacons(c.model, t, c.model.group.userData.flash);
      c.held = c.v < 0.5 && target < 0.5 && pl && ahead > 0 && ahead < 30 ? c.held + dt : 0;
      if (c.held > 2.5 && !c.honked) { c.honked = true; this.honkQ = Math.max(this.honkQ, clamp(1 - Math.abs(gapP) / 80, 0.2, 1)); }
      if (c.held === 0 && c.v > 2) c.honked = false;
      c.d += c.dir * c.v * dt;

      const f = c.path.frame(c.d, this.f);
      const laneP = lane + c.dir * c.yield * 1.1;
      let x = f.x - f.tz * laneP, z = f.z + f.tx * laneP;
      let hx = c.dir * f.tx, hz = c.dir * f.tz;
      const g = c.model.group;
      // after a hit the car slides and spins off its line, friction soon stops it
      const sh = c.sh;
      if (sh.t > 0) {
        sh.t -= dt;
        sh.x = clamp(sh.x + sh.vx * dt, -9, 9); sh.z = clamp(sh.z + sh.vz * dt, -9, 9); sh.yaw += sh.w * dt;
        const k = Math.exp(-2.4 * dt);
        sh.vx *= k; sh.vz *= k; sh.w *= k;
      }
      if (c.mtz) {
        c.mtz.move(this.mtzLane(c), c.d, c.dir, this.height, sh.x, sh.z, sh.yaw);
        c.mtz.collider(c.trailerCol, dt);
        c.vx = dt > 0 ? (g.position.x - cx) / dt : 0;
        c.vz = dt > 0 ? (g.position.z - cz) / dt : 0;
        x = g.position.x; z = g.position.z;
        hx = Math.sin(g.rotation.y); hz = Math.cos(g.rotation.y);
      } else {
        const L2 = c.model.length * 0.35;
        const yf = this.height(x + hx * L2, z + hz * L2), yb = this.height(x - hx * L2, z - hz * L2);
        g.position.set(x + sh.x, (yf + yb) / 2 + 0.02, z + sh.z);
        g.rotation.set(-Math.atan2(yf - yb, L2 * 2), Math.atan2(hx, hz) + sh.yaw, 0, 'YXZ');
        c.vx = hx * c.v + sh.vx; c.vz = hz * c.v + sh.vz;
      }
      c.col.x = c.x = g.position.x; c.col.z = c.z = g.position.z; c.col.rot = g.rotation.y;
      c.col.vx = c.vx; c.col.vz = c.vz;

      // road spray kicked up behind the wheels on a wet road
      const sprayK = clamp(wet - 0.35, 0, 1) * clamp((c.v - 4) / 12, 0, 1);
      c.spray.forEach((sp, i) => {
        sp.visible = sprayK > 0.02;
        if (!sp.visible) return;
        const trailer = c.mtz && c.trailerCol;
        const back = (trailer ? trailer.hd : -c.model.rear.z) + 0.6 + i * 1.3;
        const side = (i - 1) * (trailer ? trailer.hw * 2 : c.model.width) * 0.35;
        const fx = trailer ? Math.sin(trailer.rot) : hx, fz = trailer ? Math.cos(trailer.rot) : hz;
        const sprayY = c.mtz ? c.mtz.group.position.y : g.position.y + 0.5;
        sp.position.set((trailer ? trailer.x : x) - fx * back + fz * side, sprayY + i * 0.25,
          (trailer ? trailer.z : z) - fz * back - fx * side);
        sp.scale.setScalar(1.6 + i * 1.1 + Math.sin(t * 7 + i) * 0.2);
        (sp.material as THREE.SpriteMaterial).opacity = sprayK * (0.42 - i * 0.1);
      });

      // loudest car for the pass-by sound, with a little Doppler
      const ox = x - px, oz = z - pz;
      const dist = Math.hypot(ox, oz);
      const k = c.model.kind;
      const heavy = k === 'sidecar' ? 0.15 : k === 'volga' || k === 'kosmich404' || k === 'gai' || k === 'sedan' || k === 'compact' || k === 'taxi' || k === 'militia' || k === 'militiaSuv' ? 0.3
        : k === 'uaz' || k === 'suv' ? 0.5 : k === 'tractor' || k === 'mtz80' ? 0.8 : 1;
      const gain = clamp(1 - dist / 140, 0, 1) ** 2 * (0.5 + heavy * 0.5) * clamp(c.v / 6, 0.3, 1);
      if (gain > best.gain) {
        const closing = -((c.vx - pvx) * ox + (c.vz - pvz) * oz) / Math.max(dist, 1);
        best = { gain, pitch: clamp(343 / (343 - closing), 0.85, 1.15) * (0.7 + c.v / 40), heavy, honk: 0 };
      }
    }
    best.honk = this.honkQ;
    this.honkQ = 0;
    this.flashWarnings(dt, pl);
    return best;
  }

  /**
   * A manned post. `source` keeps its own list, so the lay-by, a radar set out
   * in a village and a later post on another road don't wipe each other.
   * An empty list clears that source. Points are world XZ; a post the traffic
   * paths don't pass (no cars there yet) simply never warns.
   */
  setPosts(source: string, posts: readonly { x: number; z: number }[]): void {
    const prev = this.postSrc.get(source);
    if (!posts.length) {
      if (!prev) return;
      this.postSrc.delete(source);
      // not '' — an empty list builds the same key, and would keep the old pins
      this.pinKey = '\0';
      return;
    }
    if (prev && prev.length === posts.length && prev.every((p, i) => p.x === posts[i].x && p.z === posts[i].z)) return;
    this.postSrc.set(source, posts.map((p) => ({ x: p.x, z: p.z })));
    this.pinKey = '';
  }

  /** Shoulder: the inspector stands a few metres off the centre line. */
  private static readonly POST_REACH = 12;

  /** Posts dropped onto the traffic paths. Cached until a source moves. */
  private posted(): { path: Path; d: number }[] {
    const raw: { x: number; z: number }[] = [];
    for (const list of this.postSrc.values()) raw.push(...list);
    raw.sort((a, b) => a.x - b.x || a.z - b.z);
    const key = raw.map((p) => `${p.x.toFixed(1)},${p.z.toFixed(1)}`).join(';');
    if (key === this.pinKey) return this.pins;
    this.pinKey = key;
    const reach = Traffic.POST_REACH;
    this.pins = [];
    for (const p of raw) {
      const hit = this.nearestOnPaths(p.x, p.z, reach);
      if (hit) this.pins.push(hit);
    }
    return this.pins;
  }

  /** Closest point on any traffic path, or null when nothing passes within `reach` metres. */
  private nearestOnPaths(x: number, z: number, reach: number): { path: Path; d: number } | null {
    const r2 = reach * reach;
    let best = r2, bestD = 0, bestPath: Path | null = null;
    for (const path of this.paths) {
      const { xs, zs, cum } = path;
      for (let i = 1; i < xs.length; i++) {
        const ax = xs[i - 1], az = zs[i - 1];
        const dx = xs[i] - ax, dz = zs[i] - az;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-4) continue;
        let u = ((x - ax) * dx + (z - az) * dz) / l2;
        if (u < 0) u = 0; else if (u > 1) u = 1;
        const px = ax + dx * u, pz = az + dz * u;
        const dd = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dd < best) { best = dd; bestPath = path; bestD = cum[i - 1] + u * (cum[i] - cum[i - 1]); }
      }
    }
    return bestPath ? { path: bestPath, d: bestD } : null;
  }

  /**
   * Oncoming, already past a manned post the van has not reached, and close
   * enough for the blink to read. `head` is the van's direction along the path.
   */
  private inWarningZone(c: Car, pl: { path: Path; d: number }, head: number, posts: { path: Path; d: number }[], reach: number): boolean {
    if (c.path !== pl.path || c.dir === head || c.sh.t > 0) return false;
    const gap = head * (c.d - pl.d);
    if (gap < WARN_MIN || gap > reach) return false;
    return posts.some((p) => p.path === c.path && head * (p.d - pl.d) > WARN_PAST && head * (p.d - c.d) > WARN_PAST);
  }

  /** Play a warning already started, and start one for a car that has just come into the window. */
  private flashWarnings(dt: number, pl: { path: Path; d: number } | null): void {
    const night = this.cars.find((c) => c.model)?.model.tail.userData.night ?? 0;
    const reach = night > 0.35 ? WARN_AT_NIGHT : WARN_AT;
    const posts = pl && this.heading !== 0 ? this.posted() : [];
    const due: Car[] = [];
    for (const c of this.cars) {
      if (!c.live) continue;
      if (c.warnT >= 0) {
        c.warnT += dt;
        const done = c.warnT >= flashEnd(c.warnN);
        setHighBeam(c.model.lights, done ? 0 : beamPulse(c.warnT, c.warnN), night);
        if (done) c.warnT = -1;
        continue;
      }
      setHighBeam(c.model.lights, 0, night);
      if (c.warn !== 0 || !pl || this.heading === 0) continue;
      if (this.inWarningZone(c, pl, this.heading, posts, reach)) due.push(c);
    }
    const head = this.heading;
    // the car the van will meet first decides first, so it can keep the one behind it dark
    due.sort((a, b) => head * (a.d - b.d));
    for (const c of due) {
      let pred: Car | null = null, pd = Infinity;
      for (const o of this.cars) {
        if (!o.live || o === c || o.path !== c.path || o.dir !== c.dir || o.warn === 0) continue;
        const closer = head * (c.d - o.d);
        if (closer > 0 && closer < pd) { pd = closer; pred = o; }
      }
      const blocked = pred !== null && pd < WARN_GAP && pred.warn === 1;
      const yes = !blocked && !isPolice(c.model.kind) && c.model.kind !== 'gai' && Math.random() < 0.55;
      c.warn = yes ? 1 : -1;
      if (!yes) continue;
      c.warnN = Math.random() < 0.72 ? 2 : 1;
      c.warnT = 0;
      setHighBeam(c.model.lights, 1, night);
    }
  }
}
