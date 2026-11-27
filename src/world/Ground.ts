import * as THREE from 'three';
import { TOWN_PITS } from './TownLayout';
import { clamp, fbm, lerp, mulberry32, noise2, smoothstep } from '../core/math';
import { shapeSosnovkaBends } from './WoodlandBends';
import { forestJoin, STREET_DIVISIONS, streetRuts, UrmanlyStreet } from './UrmanlyStreet';
import { homeForestBypassAt, homeForestCrossfall, homeForestDryRelief, homeForestProfile, homeForestShoulder, homeForestWetAt } from './HomeForest';
import { HUNTER_MIRE_PUDDLES, hunterMire, hunterMireBanks, hunterMireRelief, hunterMireSpan } from './HuntersMire';
import { kaiynlyVergeWeight, ruralTrackGroundWeight, woodlandCrossfall, woodlandDrivingWeight, woodlandEndFade, woodlandPuddles, woodlandRelief, woodlandShoulderWidth, woodlandVergeWeight, woodlandWetness } from './WoodlandRoad';

export type Surface = 'asphalt' | 'gravel' | 'dirt' | 'mud' | 'wood' | 'grass' | 'water';

export const SURF: Record<Surface, { mu: number; crr: number; rough: number }> = {
  asphalt: { mu: 0.92, crr: 0.014, rough: 0.12 },
  gravel: { mu: 0.7, crr: 0.03, rough: 0.55 },
  dirt: { mu: 0.62, crr: 0.042, rough: 0.5 },
  // lugs bite into clay (decent grip) but the wheels plough: high rolling drag
  mud: { mu: 0.54, crr: 0.14, rough: 0.4 },
  wood: { mu: 0.72, crr: 0.02, rough: 0.35 },
  // Firm turf rolls more freely than rutted dirt, while staying rough and less grippy.
  grass: { mu: 0.56, crr: 0.035, rough: 0.7 },
  water: { mu: 0.34, crr: 0.22, rough: 0.3 },
};

export interface Zone { from: number; to: number; surface: Surface; width: number; tag: string }
/** Round depression on the road; `len` stretches it along the road (rut puddles). */
export interface Spot { s: number; lat: number; r: number; depth: number; len?: number }
/** Waterlogged stretch of a dirt road that behaves (and looks) like mud. */
export interface Bog { from: number; to: number; deep: number }
export interface Sample { x: number; y: number; z: number; tx: number; tz: number; s: number; road: Road; i: number }

interface HomeForestCell { ix: number; iz: number; relief: Float32Array }
const FOREST_STRIDE = STREET_DIVISIONS + 1;
export const RURAL_TRACK_TERRAIN_DIVISIONS = 8;
const RURAL_STRIDE = RURAL_TRACK_TERRAIN_DIVISIONS + 1;
const KAIYNLY_TERRAIN_RADIUS = 27;

export interface GroundInfo {
  height: number;
  surface: Surface;
  onRoad: boolean;
  road: Road | null;
  s: number;
  lat: number;
  half: number;
  mu: number;
  crr: number;
  rough: number;
  puddle: boolean;
  /** approximate standing water depth under this point (m) */
  water: number;
  tag: string;
}

export const newGround = (): GroundInfo => ({ height: 0, surface: 'grass', onRoad: false, road: null, s: 0, lat: 0, half: 0, ...SURF.grass, puddle: false, water: 0, tag: '' });

export class PointIndex<T extends { x: number; z: number }> {
  private cells = new Map<number, T[]>();
  constructor(private cell: number) {}
  private key(ix: number, iz: number): number { return (ix + 20000) * 40000 + (iz + 20000); }
  insert(p: T): void {
    const k = this.key(Math.floor(p.x / this.cell), Math.floor(p.z / this.cell));
    let l = this.cells.get(k);
    if (!l) { l = []; this.cells.set(k, l); }
    l.push(p);
  }
  nearest(x: number, z: number, maxR: number, accept?: (item: T) => boolean): { item: T; d2: number } | null {
    const r = Math.ceil(maxR / this.cell);
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let best: T | null = null;
    let bd = maxR * maxR;
    for (let ix = cx - r; ix <= cx + r; ix++) {
      for (let iz = cz - r; iz <= cz + r; iz++) {
        const l = this.cells.get(this.key(ix, iz));
        if (!l) continue;
        for (const p of l) {
          const dx = p.x - x, dz = p.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bd && (!accept || accept(p))) { bd = d2; best = p; }
        }
      }
    }
    return best ? { item: best, d2: bd } : null;
  }
}

export class Road {
  samples: Sample[] = [];
  length: number;
  spacing: number;
  holes: Spot[] = [];
  puddles: Spot[] = [];
  zones: Zone[] = [];
  bogs: Bog[] = [];
  homeForestMarks?: { village: number; hollow: number };
  woodlandJoinAt?: number;

  constructor(public id: string, pts: THREE.Vector3[], spacing = 2) {
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    this.length = curve.getLength();
    const n = Math.ceil(this.length / spacing);
    this.spacing = this.length / n;
    const p = curve.getSpacedPoints(n);
    for (let i = 0; i <= n; i++) {
      const a = p[Math.max(0, i - 1)], b = p[Math.min(n, i + 1)];
      let tx = b.x - a.x, tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      this.samples.push({ x: p[i].x, y: 0, z: p[i].z, tx, tz, s: i * this.spacing, road: this, i });
    }
  }

  zoneAt(s: number): Zone {
    for (const z of this.zones) if (s < z.to) return z;
    return this.zones[this.zones.length - 1];
  }

  sampleAt(s: number): Sample {
    return this.samples[clamp(Math.round(s / this.spacing), 0, this.samples.length - 1)];
  }

  /** Interpolated centre point, tangent and right vector at road station s. */
  frame(s: number): { x: number; y: number; z: number; tx: number; tz: number; rx: number; rz: number } {
    const f = clamp(s / this.spacing, 0, this.samples.length - 1);
    const i = Math.min(this.samples.length - 2, Math.floor(f));
    const t = f - i;
    const a = this.samples[i], b = this.samples[i + 1];
    const tx = lerp(a.tx, b.tx, t), tz = lerp(a.tz, b.tz, t);
    const l = Math.hypot(tx, tz) || 1;
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), tx: tx / l, tz: tz / l, rx: -tz / l, rz: tx / l };
  }

  nearestS(x: number, z: number): number {
    let best = 0, bd = Infinity;
    for (const p of this.samples) {
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = p.s; }
    }
    return best;
  }

  private spotDepth(list: Spot[], s: number, lat: number): number {
    let lo = 0, hi = list.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].s < s - 7) lo = m + 1; else hi = m; }
    let h = 0;
    for (let i = lo; i < list.length && list[i].s < s + 7; i++) {
      const p = list[i];
      const d = Math.hypot((s - p.s) / (p.len ?? 1), lat - p.lat);
      if (d < p.r) h -= p.depth * (1 - (d / p.r) ** 2);
    }
    return h;
  }

  /** Depth carved by puddles alone (<= 0); lets the water sheet follow the undisturbed road. */
  puddleCut(s: number, lat: number): number {
    return this.spotDepth(this.puddles, s, lat);
  }

  inPuddle(s: number, lat: number): boolean {
    return this.spotDepth(this.puddles, s, lat) < -0.01;
  }

  deepMud(s: number): number {
    return smoothstep(0.45, 0.75, noise2(s * 0.03, 3.3, 77));
  }

  /** 0..1 how much of a bog the dirt road is at s (soft 8 m transitions). */
  bogAt(s: number): number {
    for (const b of this.bogs) {
      if (s > b.from - 8 && s < b.to + 8) return smoothstep(b.from - 8, b.from + 4, s) * (1 - smoothstep(b.to - 4, b.to + 8, s)) * b.deep;
    }
    return 0;
  }

  /** Surface the wheels actually feel: bogs turn a dirt road into mud. */
  surfaceAt(s: number, z = this.zoneAt(s)): Surface {
    return z.surface === 'dirt' && woodlandDrivingWeight(this, s, z) === 0 && this.bogAt(s) > 0.45 ? 'mud' : z.surface;
  }

  forestProfileAt(s: number, z = this.zoneAt(s)): ReturnType<typeof homeForestProfile> | undefined {
    if (!this.homeForestMarks || (z.surface !== 'dirt' && z.surface !== 'mud') || z.tag === 'fields') return undefined;
    const { village, hollow } = this.homeForestMarks;
    return homeForestProfile(s, village, hollow);
  }

  /** Long rolling whoops of an unmade road; wavelengths stay above the mesh row spacing. */
  private whoops(s: number, amp: number): number {
    const env = 0.45 + 0.55 * noise2(s * 0.013, 7.7, 41);
    return amp * env * (Math.sin(s * 0.57 + noise2(s * 0.02, 2.1, 42) * 5) * 0.6 + Math.sin(s * 0.27 + 1.3) * 0.4);
  }

  /** Two wheel ruts with a crown between them and spoil berms outside (lat in metres). */
  private ruts(a: number, depth: number, width: number): number {
    return -depth * Math.exp(-(((a - 0.72) / width) ** 2)) + depth * 0.3 * Math.exp(-((a / 0.3) ** 2)) + depth * 0.35 * Math.exp(-(((a - 1.3) / 0.22) ** 2));
  }

  /** `wash` 0..1: a forest track worn into deep ruts and lumpy washouts by rain. */
  private dirtRelief(s: number, lat: number, u: number, a: number, wash = 0): number {
    let h = this.ruts(a, 0.08 + 0.06 * noise2(s * 0.05, 1.7, 7) + wash * (0.06 + 0.08 * noise2(s * 0.03, 4.1, 17)), 0.2 + wash * 0.03);
    h += (noise2(s * 0.33, lat * 0.4, 7) - 0.5) * (0.1 + wash * 0.06);
    h -= 0.05 * u * u;
    h += this.whoops(s, 0.13 + wash * 0.07);
    return h;
  }

  private mudRelief(s: number, lat: number, a: number, deep: number): number {
    let h = this.ruts(a, 0.16 + 0.12 * deep, 0.22);
    h += (noise2(s * 0.25, lat * 0.5, 9) - 0.5) * 0.12;
    h += this.whoops(s, 0.08);
    return h;
  }

  /** Surface relief relative to the centreline height. Shared by physics and the road mesh. */
  detail(s: number, lat: number, z: Zone): number {
    const half = z.width / 2;
    const u = lat / half;
    const a = Math.abs(lat);
    const woodland = woodlandDrivingWeight(this, s, z);
    let h = 0;
    switch (z.surface) {
      case 'asphalt':
        h -= 0.035 * u * u;
        h += (noise2(s * 0.4, lat * 0.6, 3) - 0.5) * 0.012;
        break;
      case 'gravel':
        h -= 0.07 * u * u;
        h += (noise2(s * 0.5, lat * 0.5, 5) - 0.5) * 0.03;
        // packed wheel tracks, washboard corrugations and gentle swells
        h -= 0.025 * Math.exp(-(((a - 0.72) / 0.3) ** 2));
        h += Math.sin(s * 8.6 + noise2(s * 0.04, 1, 6) * 6) * 0.011 * smoothstep(0.35, 0.6, noise2(s * 0.01, 4.4, 61));
        h += this.whoops(s, 0.05);
        break;
      case 'dirt': {
        if (this.id === 'home-road' && z.tag === 'fields') return streetRuts(s - z.from, lat).cut;
        if (this.id === 'field-road') {
          const sway = (noise2(s * 0.04, 1.1, 311) - 0.5) * 0.14;
          const track = Math.abs(lat - Math.sign(lat || 1) * sway);
          const depth = 0.038 + 0.024 * noise2(s * 0.06, 2.3, 312);
          h = -depth * Math.exp(-(((track - 0.72) / 0.24) ** 2)) + 0.022 * Math.exp(-((a / 0.34) ** 2));
          h += (noise2(s * 0.35, lat * 0.45, 313) - 0.5) * 0.035;
          h += this.whoops(s, 0.045);
          break;
        }
        h = this.dirtRelief(s, lat, u, a, z.tag === 'forest' ? 1 : 0);
        const bog = woodland === 0 ? this.bogAt(s) : 0;
        if (bog > 0) h = lerp(h, this.mudRelief(s, lat, a, bog), smoothstep(0, 0.6, bog));
        break;
      }
      case 'mud':
        h = this.mudRelief(s, lat, a, this.deepMud(s));
        break;
      default:
        break;
    }
    // cross-fall that wanders from side to side on unmade roads
    if (z.surface === 'dirt' || z.surface === 'mud' || z.surface === 'gravel') h += (noise2(s * 0.018, 5.5, 91) - 0.5) * (z.surface === 'gravel' ? 0.05 : 0.09) * lat;
    if (woodland > 0) h = lerp(h, woodlandRelief(this, s, lat, half), woodland);
    const forest = this.forestProfileAt(s, z);
    if (forest) {
      const mainLat = lat - forest.main;
      const wet = homeForestWetAt(forest, lat);
      const bypassMix = homeForestBypassAt(forest, lat);
      const mainRut = lerp(homeForestDryRelief(s, mainLat), this.ruts(Math.abs(mainLat), 0.166, 0.28), wet);
      const bypassRut = homeForestDryRelief(s, lat - forest.bypass) * 0.8;
      const shelf = 0.34 * smoothstep(0.55, 4.6, forest.main - forest.bypass)
        * smoothstep(0.9, 4, forest.main - lat);
      const relief = homeForestCrossfall(s, lat) + shelf + lerp(mainRut, bypassRut, bypassMix)
        + (noise2(s * 0.29, lat * 0.4, 7) - 0.5) * lerp(0.035, 0.07, wet)
        + this.whoops(s, lerp(0.02, 0.047, wet));
      const entry = smoothstep(45, 66, s);
      h = entry < 1 ? lerp(this.detail(s, lat, this.zoneAt(44)), relief, entry) : relief;
    }
    if (this.id === 'hunters-track') {
      const mire = hunterMireSpan(s);
      if (mire > 0) h = lerp(h, hunterMireRelief(s, lat), mire);
    }
    if (this.id === 'field-road') h *= smoothstep(2, 14, s) * smoothstep(2, 14, this.length - s);
    // overlapping holes add up, but never into a bottomless crater
    h += Math.max(-0.6, this.spotDepth(this.holes, s, lat) + this.spotDepth(this.puddles, s, lat));
    // keep the deepest point above the sunk 10 m terrain grid so no grass pokes through
    return Math.max(h, -0.85);
  }
}

/** Authored route of the demo: Klyuchevsk → Sosnovka → Zarechye. */
const ROUTE: [number, number][] = [
  [0, 40], [0, -150], [10, -300], [60, -520], [40, -760], [-30, -980], [-20, -1180], [0, -1300],
  [120, -1360], [300, -1400], [480, -1480], [620, -1600], [700, -1780],
  [760, -1980], [720, -2200], [800, -2400], [950, -2550],
  [1050, -2750], [1080, -2950], [1060, -3150], [1120, -3350], [1200, -3550], [1230, -3800], [1260, -3900],
];

export interface Poi { id: string; name: string; kind: 'khutor' | 'forestry' | 'apiary' | 'kolkhoz' | 'cemetery'; road: Road; s: number; mainS: number }

/** How far the coarse road-distance field reaches, metres: past the foot of the hills round the map. */
const FIELD_R = 480;
/** The single-track railway: half the length of the modelled line, metres, and its angle off square across the highway. */
export const RAIL_HALF = 900;
const RAIL_ANGLE = 0.32;

/**
 * The branch road straight on from the fork (the old asphalt stub, run on into gravel): distances
 * along it. Past the asphalt, open steppe with the shikhan standing over it; a pine wood on sand with
 * the turn to the sand quarry; a dirt track along the lake's shore and the turn to the closed pioneer
 * camp; then the Tatar village of Kainly, where the road ends.
 */
export interface BranchMarks { gravel: number; bor: number; borEnd: number; quarry: number; lake: number; camp: number; kaiStart: number; kaiStop: number; end: number }

/** Where the branch runs, world x/z, on from the stub's end (79, −1754): south-west, keeping north of the river. */
const BRANCH: [number, number][] = [
  [95, -1900], [60, -2060], [-30, -2200], [-150, -2310], [-280, -2390], [-400, -2440],
  [-520, -2470], [-640, -2440], [-760, -2380], [-880, -2300], [-980, -2230],
];

export interface Marks {
  junction: number; sosStart: number; sosEnd: number; sosStop: number; forest: number; mud: number; bridge: number;
  zarStart: number; zarEnd: number; zarStop: number; town: number; potholesFrom: number; potholesTo: number;
  church: number; farm: number; tower: number;
  /** The sawmill on the forest road between the hunters' track and the mud, inside the forestry ring. */
  sawmill: number;
  /** Where the forest road to Urmanly, the family's village, leaves the highway (just past the GAI post). */
  home: number;
}

export class Ground {
  main: Road;
  stub: Road;
  /** Unmade side tracks: bypasses that rejoin the main road, and a dead end into the woods. */
  sideRoads: Road[] = [];
  /** Named detours for the map and hints. */
  detours: { road: Road; name: string; at: number }[] = [];
  /** Places worth the drive on the new back roads: where along which road, and what stands there. */
  pois: Poi[] = [];
  /**
   * The forest road home: from the highway (s = 0, at marks.home, just past the GAI post) west
   * through the wood, down into a wet hollow and up again, to Urmanly, the family's little village,
   * ending at their gate. Into town from it, the GAI post is the first thing on the way. The first working morning's drive in to the post office is the game's lesson
   * (FirstMorning.ts), so the road has a bit of everything on it.
   */
  homeRoad!: Road;
  /** Along the home road: the hollow's centre, and where the village street starts. */
  homeMarks = { hollow: 0, village: 0 };
  readonly urmanlyStreet = new UrmanlyStreet(this);
  /** Refined forest floor, replacing the coarse triangles in these cells. */
  readonly homeForestCells = new Map<number, HomeForestCell>();
  /** Dead-end tracks off the branch road (quarry, pioneer camp), and where on the branch each starts. */
  branchSpurs: Road[] = [];
  private branchAttach = new Map<Road, number>();
  branch!: BranchMarks;
  /** Two-way dirt field road linking the quarry spur (before the pit) to forestry-ring near the forestry. */
  fieldRoad!: Road;
  fieldLink!: { quarryS: number; quarrySide: 1 | -1; forestryS: number; forestrySide: 1 | -1 };
  fieldBelt!: { ax: number; az: number; dx: number; dz: number; nx: number; nz: number; len: number; beltPerp: number; beltHalfW: number; gaps: [number, number][] };
  /** The lake by the branch road: centre, radius and water level. */
  lake = { x: 0, z: 0, r: 95, y: 0 };
  /** The shikhan, a lone limestone hill over the steppe: centre and radius of its foot. */
  shikhan = { x: -330, z: -1950, r: 150 };
  /** The sand quarry's pit at the end of its track. */
  quarryPit = { x: 0, z: 0, r: 38 };
  /** Main-road distance where each side track starts and ends (null for a dead end). */
  private attach = new Map<Road, [number, number | null]>();
  private readonly sharedJunctionTips: Sample[] = [];
  roads: Road[];
  marks: Marks;
  private index = new PointIndex<Sample>(8);
  riverPts: { x: number; z: number }[] = [];
  private riverIndex = new PointIndex<{ x: number; z: number }>(40);
  waterY = 0;
  bedY = 0;
  /** 0..1 how soaked the roads are (rain now or recently); set by the game loop. */
  wet = 0;
  farmyardContains?: (x: number, z: number) => boolean;
  /** Wheel support from the crossing, ballast and bank, including the road approach. */
  railSupportAt: ((x: number, z: number, terrainY: number, groundY: number, onLane: boolean) => number) | null = null;
  /** 0..1 how much snow lies (winter); set by the game loop. Packed snow and ice on the roads, frozen mud, ice on the water. */
  snow = 0;
  /** The spring thaw (распутица): the lowland's mud deeper, the dirt roads soft. */
  thaw = false;
  churchPos = new THREE.Vector2();
  /** The railway line across the asphalt a little past the GAI post: the crossing (main-road distance and point) and its direction. */
  railLine = { s: 0, cx: 0, cz: 0, dx: 0, dz: 0 };
  private bumps: { x: number; z: number; r: number; h: number }[] = [];
  // terrain grid
  minX = 0; minZ = 0; step = 10; nx = 0; nz = 0;
  heights = new Float32Array(0);
  /** Fine height vertices in row order, keyed by the coarse cell's top-left vertex. */
  readonly ruralTrackTerrainCells = new Map<number, Float32Array>();
  private readonly ruralCrossfalls = new Map<Road, Float32Array>();
  private readonly deadEnds: Set<Road>;
  // coarse nearest-road field
  private fCell = 16; private fNx = 0; private fNz = 0;
  private fDist = new Float32Array(0);
  private fS = new Float32Array(0);
  private fRoad = new Uint8Array(0);

  constructor() {
    this.main = new Road('main', ROUTE.map(([x, z]) => new THREE.Vector3(x, 0, z)), 2);
    const L = this.main.length;
    const k = L / 4400;
    const junction = this.main.nearestS(0, -1300);
    const bridge = 3440 * k;
    this.marks = {
      town: 260 * k, junction, sosStart: 1990 * k, sosEnd: 2330 * k, sosStop: 2210 * k,
      forest: 2360 * k, mud: 3060 * k, bridge, zarStart: 3880 * k, zarEnd: L - 25, zarStop: 4190 * k,
      potholesFrom: 430 * k, potholesTo: 1250 * k, church: 4080 * k, farm: 3600 * k, tower: 3790 * k, sawmill: 2810 * k, home: 260 * k + 422,
    };
    const m = this.marks;
    {
      const s = m.town + 520, f = this.main.frame(s);
      this.railLine = {
        s, cx: f.x, cz: f.z,
        dx: f.rx * Math.cos(RAIL_ANGLE) + f.tx * Math.sin(RAIL_ANGLE),
        dz: f.rz * Math.cos(RAIL_ANGLE) + f.tz * Math.sin(RAIL_ANGLE),
      };
    }
    // ~30 % asphalt to the junction, then ~70 % unmade: washed-out forest track,
    // Sosnovka's dirt street, the river-lowland mud, and the meadow track to Zarechye
    this.main.zones = [
      { from: 0, to: m.town, surface: 'asphalt', width: 7, tag: 'town' },
      { from: m.town, to: junction, surface: 'asphalt', width: 6, tag: 'rural' },
      { from: junction, to: m.sosStart - 60, surface: 'dirt', width: 4.4, tag: 'forest' },
      { from: m.sosStart - 60, to: m.sosEnd + 25, surface: 'dirt', width: 5, tag: 'fields' },
      { from: m.sosEnd + 25, to: m.mud, surface: 'dirt', width: 4.4, tag: 'forest' },
      { from: m.mud, to: bridge - 17, surface: 'mud', width: 4.8, tag: 'mud' },
      { from: bridge - 17, to: bridge + 17, surface: 'wood', width: 4.8, tag: 'bridge' },
      { from: bridge + 17, to: bridge + 190, surface: 'dirt', width: 4.4, tag: 'forest' },
      { from: bridge + 190, to: L + 1, surface: 'dirt', width: 5, tag: 'fields' },
    ];

    shapeSosnovkaBends(this.main, this.marks);

    // asphalt road continuing straight past the junction
    const jf = this.main.frame(junction);
    const pf = this.main.frame(junction - 40);
    const dx = pf.tx, dz = pf.tz, px = -dz, pz = dx;
    this.stub = new Road('stub', [
      new THREE.Vector3(jf.x - dx * 6, 0, jf.z - dz * 6),
      new THREE.Vector3(jf.x + dx * 130 + px * 8, 0, jf.z + dz * 130 + pz * 8),
      new THREE.Vector3(jf.x + dx * 280 - px * 6, 0, jf.z + dz * 280 - pz * 6),
      new THREE.Vector3(jf.x + dx * 460, 0, jf.z + dz * 460),
      ...BRANCH.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    ], 2);
    this.roads = [this.main, this.stub];
    this.buildSideRoads();
    this.buildBranch();
    const homeGradeGuide = this.buildHomeRoad();
    this.buildFieldRoad();

    this.scatterSpots();
    for (const r of this.roads) {
      for (const s of r.samples) {
        if (r === this.fieldRoad && (s.i === 0 || s.i === r.samples.length - 1)) continue;
        this.index.insert(s);
      }
    }

    // river crossing under the bridge, roughly perpendicular to the road
    const bf = this.main.frame(bridge);
    for (let t = -1700; t <= 1700; t += 20) {
      const mnd = Math.sin(t * 0.0045 + 1) * 70 * smoothstep(60, 420, Math.abs(t));
      const p = { x: bf.x + bf.rx * t + bf.tx * mnd, z: bf.z + bf.rz * t + bf.tz * mnd };
      this.riverPts.push(p);
      this.riverIndex.insert(p);
    }
    const cf = this.main.frame(m.church);
    this.churchPos.set(cf.x + cf.rx * 165, cf.z + cf.rz * 165);
    this.bumps.push({ x: this.churchPos.x, z: this.churchPos.y, r: 75, h: 9 });
    this.bedY = this.hills(bf.x, bf.z) - 4.5;
    this.waterY = this.bedY + 0.55;
    this.lake.y = this.hills(this.lake.x, this.lake.z) - 1.2;

    this.deadEnds = new Set(this.roads.filter((road) => this.deadEnd(road)));
    this.assignHeights(homeGradeGuide);
    // the road field first: the foothills rise with distance from every road
    this.sizeGrid();
    this.buildField();
    this.buildGrid();
    this.buildRuralTrackTerrain();
    this.buildHomeForestCells();
  }

  /**
   * Back roads off the main route. Each is described in the main road's own frame:
   * [s, along, lat] = point at main distance s, shifted along the tangent and sideways.
   */
  private buildSideRoads(): void {
    const m = this.marks, main = this.main;
    const pt = (s: number, along: number, lat: number) => {
      const f = main.frame(s);
      return new THREE.Vector3(f.x + f.tx * along + f.rx * lat, 0, f.z + f.tz * along + f.rz * lat);
    };
    const add = (id: string, name: string, tag: string, width: number, anchors: [number, number, number][], rejoin: boolean, surface: Surface = 'dirt') => {
      const road = new Road(id, anchors.map(([s, a, l]) => pt(s, a, l)), 2);
      road.zones = [{ from: 0, to: 1e9, surface, width, tag }];
      this.sideRoads.push(road);
      this.attach.set(road, [anchors[0][0], rejoin ? anchors[anchors.length - 1][0] : null]);
      this.detours.push({ road, name, at: anchors[0][0] });
      return road;
    };
    const J = m.junction;
    // a logging track round the two worst bogs of the forest road: dry, but narrow and long
    add('forest-bypass', 'лесной объезд', 'forest', 3.8, [
      [J + 150, 0, 0], [J + 185, 0, -16], [J + 235, 0, -48], [J + 330, 0, -76], [J + 440, 0, -82], [J + 540, 0, -62], [J + 610, 0, -30], [J + 650, 0, -9], [J + 685, 0, 0],
    ], true);
    // the lane behind Sosnovka's gardens
    add('village-lane', 'задворки Сосновки', 'fields', 4.0, [
      [m.sosStart - 110, 0, 0], [m.sosStart - 80, 0, 22], [m.sosStart - 20, 0, 80], [m.sosStop, 0, 96], [m.sosEnd - 30, 0, 84], [m.sosEnd + 40, 0, 40], [m.sosEnd + 90, 0, 10], [m.sosEnd + 120, 0, 0],
    ], true);
    // a cart track skirting the lowland mud before the bridge
    add('mud-bypass', 'объезд по косогору', 'forest', 3.6, [
      [m.mud - 90, 0, 0], [m.mud - 55, 0, 20], [m.mud + 20, 0, 58], [m.mud + 130, 0, 64], [m.mud + 230, 0, 56], [m.bridge - 150, 0, 38], [m.bridge - 125, 0, 14], [m.bridge - 105, 0, 0],
    ], true);
    // a dead end: hunters' track into the forest, ends at a clearing
    add('hunters-track', 'охотничья просека', 'forest', 3.4, [
      [m.forest + 250, 0, 0], [m.forest + 250, 24, 16], [m.forest + 250, 70, 40], [m.forest + 250, 100, 96], [m.forest + 250, 60, 160], [m.forest + 250, 90, 230], [m.forest + 250, 150, 290], [m.forest + 250, 130, 360],
    ], false);

    // ---- roads that leave the main one at a right angle, to places off the route
    // Which side of the road a spur takes: the one with the quieter ground.
    const sideFor = (s0: number, depth: number): 1 | -1 => {
      const f0 = main.frame(s0);
      const score = (sd: number) => {
        let sum = 0, prev = this.hills(f0.x, f0.z);
        for (let t = 20; t <= depth; t += 20) {
          const h = this.hills(f0.x + f0.rx * sd * t, f0.z + f0.rz * sd * t);
          sum += Math.abs(h - prev);
          prev = h;
        }
        return sum;
      };
      return score(1) <= score(-1) ? 1 : -1;
    };
    const named = (id: string, kind: Poi['kind'], name: string, road: Road, s: number, mainS: number) => this.pois.push({ id, name, kind, road, s, mainS });
    /** A U-shaped back road: out at a right angle, along the main road for a while, and back. */
    const loop = (id: string, name: string, tag: string, width: number, A: number, B: number, depth: number, surface: Surface, kind: Poi['kind'], force?: 1 | -1) => {
      const sd = force ?? sideFor((A + B) / 2, depth);
      const r = add(id, name, tag, width, [
        [A, 0, 0], [A + 12, 0, sd * 14], [A + 28, 0, sd * 60], [A + 50, 0, sd * depth * 0.55], [A + 90, 0, sd * depth * 0.9], [A + 160, 0, sd * depth],
        [B - 160, 0, sd * depth], [B - 90, 0, sd * depth * 0.9], [B - 50, 0, sd * depth * 0.55], [B - 28, 0, sd * 60], [B - 12, 0, sd * 14], [B, 0, 0],
      ], true, surface);
      named(id, kind, name, r, r.length / 2, (A + B) / 2);
      return r;
    };
    /** A right-angled spur that ends at its destination. */
    const spur = (id: string, name: string, tag: string, width: number, s0: number, depth: number, surface: Surface, kind: Poi['kind']) => {
      const sd = sideFor(s0, depth);
      const r = add(id, name, tag, width, [
        [s0, 0, 0], [s0 + 2, 0, sd * 22], [s0 + 12, 0, sd * depth * 0.35], [s0 + 6, 0, sd * depth * 0.7], [s0 + 16, 0, sd * depth],
      ], false, surface);
      named(id, kind, name, r, r.length - 18, s0);
      return r;
    };
    // Back roads never start inside a village: its houses line the road 13-16 m off.
    // (The ranges are World's village list; each spur is kept 40 m clear of them.)
    // the farmstead lane, between the railway and the hamlet before the fork
    spur('khutor-road', 'Берёзовка', 'fields', 4.6, J - 400, 380, 'gravel', 'khutor');
    // through the woods between Sosnovka and the mud: the forestry's service ring
    loop('forestry-ring', 'лесничество', 'forest', 3.8, m.sosEnd + 90, m.mud - 130, 320, 'dirt', 'forestry', -1);
    // dead ends: the cemetery in the wood before Sosnovka, bee-keeper's by the river, the old kolkhoz farm
    spur('cemetery', 'кладбище', 'forest', 3.8, m.sosStart - 200, 260, 'gravel', 'cemetery');
    spur('kolkhoz', 'колхозная ферма', 'fields', 4.2, m.bridge + 150, 360, 'gravel', 'kolkhoz');
    spur('apiary', 'пасека у реки', 'forest', 3.4, m.bridge + 390, 380, 'dirt', 'apiary');
    for (const [road, [, rejoin]] of this.attach) {
      if (road.id === 'mud-bypass' && rejoin !== null) this.sharedJunctionTips.push(road.samples[road.samples.length - 1]);
      if (road.id === 'apiary') this.sharedJunctionTips.push(road.samples[0]);
    }
    this.roads.push(...this.sideRoads);
  }

  /**
   * The branch road on from the fork: its surfaces, the shikhan and the lake beside it, and the two
   * dead-end tracks off it. Distances are found on the road itself, from the world points it was laid
   * through, so the layout follows the route above.
   */
  private buildBranch(): void {
    const st = this.stub, L = st.length;
    const S = (x: number, z: number) => st.nearestS(x, z);
    const bor = S(-30, -2200) - 60, borEnd = S(-280, -2390) + 20, kaiStart = S(-700, -2410);
    this.branch = {
      gravel: 490, bor, borEnd, quarry: S(-90, -2255), lake: S(-400, -2440), camp: S(-575, -2458),
      kaiStart, kaiStop: S(-850, -2320), end: L,
    };
    const b = this.branch;
    st.zones = [
      { from: 0, to: b.gravel, surface: 'asphalt', width: 6, tag: 'rural' },
      { from: b.gravel, to: bor, surface: 'gravel', width: 5, tag: 'steppe' },
      { from: bor, to: borEnd, surface: 'gravel', width: 4.6, tag: 'bor' },
      { from: borEnd, to: kaiStart - 30, surface: 'dirt', width: 4.4, tag: 'meadow' },
      { from: kaiStart - 30, to: L + 1, surface: 'gravel', width: 5, tag: 'fields' },
    ];
    // the lake on the side away from the shikhan (south, toward the river), its north shore by the track
    const lf = st.frame(b.lake);
    const side = lf.rz < 0 ? 1 : -1;
    this.lake.x = lf.x + lf.rx * side * (this.lake.r + 27);
    this.lake.z = lf.z + lf.rz * side * (this.lake.r + 27);
    // the shikhan: a broad foot and a steeper crown a little off-centre
    const sh = this.shikhan;
    this.bumps.push({ x: sh.x, z: sh.z, r: sh.r, h: 52 }, { x: sh.x + 18, z: sh.z - 12, r: 55, h: 32 });
    const pt = (s: number, along: number, lat: number) => {
      const f = st.frame(s);
      return new THREE.Vector3(f.x + f.tx * along + f.rx * lat, 0, f.z + f.tz * along + f.rz * lat);
    };
    const spur = (id: string, tag: string, width: number, s0: number, lat: [number, number][], surface: Surface) => {
      const road = new Road(id, [pt(s0, 0, 0), ...lat.map(([a, l]) => pt(s0, a, l))], 2);
      road.zones = [{ from: 0, to: 1e9, surface, width, tag }];
      this.branchSpurs.push(road);
      this.branchAttach.set(road, s0);
      return road;
    };
    // into the pine wood on the river side: the sand quarry, a pit dug into the sandy ground
    const q = spur('quarry', 'bor', 3.8, b.quarry, [[2, side * 18], [20, side * 80], [10, side * 150], [25, side * 205]], 'gravel');
    // the pit opens just past the end of the track, so the track runs down its rim rather than across it
    const qe = q.samples[q.samples.length - 1];
    this.quarryPit.x = qe.x + qe.tx * 30; this.quarryPit.z = qe.z + qe.tz * 30;
    this.bumps.push({ x: this.quarryPit.x, z: this.quarryPit.z, r: this.quarryPit.r, h: -11 });
    // across the track from the lake, up through the woods to the camp gate
    spur('camp-road', 'forest', 3.8, b.camp, [[2, -side * 20], [15, -side * 90], [5, -side * 170], [20, -side * 250]], 'dirt');
    this.roads.push(...this.branchSpurs);
  }

  /**
   * The road to Urmanly: about a kilometre of forest track off the highway (west of it, clear of
   * the route and inside the map's frame). A gravel mouth, the forest, a hollow with mud in its
   * bottom (a dip made in the hills), and the village street to the family's gate.
   */
  private buildHomeRoad(): { x: number; z: number }[] {
    const f = this.main.frame(this.marks.home);
    const pts: [number, number][] = [
      [f.x, f.z],
      [f.x - 16, f.z + 1.5],
      [f.x - 75, f.z - 3],
      [-110, -660], [-190, -650], [-260, -600], [-320, -530], [-400, -480],
      [-480, -470], [-560, -500], [-630, -560], [-690, -630], [-735, -700],
    ];
    const road = new Road('home-road', pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), 2);
    const L = road.length;
    const hollow = Math.round(L * 0.47), village = L - 330;
    this.homeMarks = { hollow, village };
    road.homeForestMarks = this.homeMarks;
    road.zones = [
      { from: 0, to: 16, surface: 'asphalt', width: 6.0, tag: 'town' },
      { from: 16, to: 45, surface: 'gravel', width: 4.8, tag: 'town' },
      { from: 45, to: hollow - 32, surface: 'dirt', width: 4, tag: 'forest' },
      { from: hollow - 32, to: hollow + 32, surface: 'mud', width: 4, tag: 'mud' },
      { from: hollow + 32, to: village, surface: 'dirt', width: 4, tag: 'forest' },
      { from: village, to: 1e9, surface: 'dirt', width: 4.6, tag: 'fields' },
    ];
    // the hollow: a dip in the hills the road runs down into and climbs out of
    const h = road.frame(hollow);
    this.bumps.push({ x: h.x, z: h.z, r: 60, h: -5 });

    // Keep the original stations and grade guide at the junction, crossings and village. Move
    // the travelled centreline between the crossings, with zero offset and tangent at each tie-in.
    const gradeGuide = road.samples.map(({ x, z }) => ({ x, z }));
    const lobe = (s: number, from: number, to: number) => {
      const t = (s - from) / (to - from);
      return t > 0 && t < 1 ? Math.sin(Math.PI * t) ** 2 : 0;
    };
    const offsets = road.samples.map(({ s }) => 14 * lobe(s, 198, 310) - 8 * lobe(s, 270, 366)
      - 12 * lobe(s, hollow - 29, hollow + 96));
    road.samples.forEach((p, i) => {
      p.x -= p.tz * offsets[i];
      p.z += p.tx * offsets[i];
    });
    road.samples.forEach((p, i, samples) => {
      if (!offsets[i - 1] && !offsets[i] && !offsets[i + 1]) return;
      const a = samples[i - 1], b = samples[i + 1];
      const d = Math.hypot(b.x - a.x, b.z - a.z);
      p.tx = (b.x - a.x) / d;
      p.tz = (b.z - a.z) / d;
    });

    for (const [d, offset, r, depth, len] of [
      [-13, -0.75, 0.53, 0.13, 7],
      [-4, 0.48, 0.91, 0.17, 5.2],
      [5, -0.32, 1.12, 0.21, 3.8],
      [14, 0.73, 0.61, 0.16, 7.8],
      [23, -0.7, 0.57, 0.15, 6.9],
    ]) {
      const s = hollow + d;
      road.puddles.push({ s, lat: homeForestProfile(s, village, hollow).main + offset, r, depth, len });
    }
    this.homeRoad = road;
    this.roads.push(road);
    return gradeGuide;
  }

  /**
   * Two-way country field track linking the quarry spur (well before the pit/excavator) to
   * forestry-ring near the forestry (clear of its yard), meandering gently along a windbreak
   * shelterbelt between open agricultural fields.
   */
  private buildFieldRoad(): void {
    const quarry = this.branchSpurs.find((r) => r.id === 'quarry')!;
    const forestry = this.sideRoads.find((r) => r.id === 'forestry-ring')!;
    const forestryPoi = this.pois.find((p) => p.road === forestry)!;
    const quarryS = clamp(quarry.length * 0.48, 85, quarry.length - 75);
    const forestryS = forestryPoi.s + 72;
    const qf = quarry.frame(quarryS);
    const ff = forestry.frame(forestryS);
    const dx = ff.x - qf.x, dz = ff.z - qf.z;
    const dist = Math.hypot(dx, dz) || 1;
    const ux = dx / dist, uz = dz / dist;
    let nx = uz, nz = -ux;
    if (nz > 0) { nx = -nx; nz = -nz; }
    const quarrySide: 1 | -1 = dx * qf.rx + dz * qf.rz >= 0 ? 1 : -1;
    const forestrySide: 1 | -1 = -dx * ff.rx - dz * ff.rz >= 0 ? 1 : -1;

    const chord = (t: number, lat: number) =>
      new THREE.Vector3(qf.x + dx * t + nx * lat, 0, qf.z + dz * t + nz * lat);
    const pts: THREE.Vector3[] = [
      new THREE.Vector3(qf.x, 0, qf.z),
      new THREE.Vector3(qf.x + qf.rx * quarrySide * 15, 0, qf.z + qf.rz * quarrySide * 15),
      chord(0.14, -2.0),
      chord(0.28, 4.5),
      chord(0.43, -6.0),
      chord(0.58, 5.0),
      chord(0.72, -5.5),
      chord(0.86, 1.5),
      new THREE.Vector3(ff.x + ff.rx * forestrySide * 15, 0, ff.z + ff.rz * forestrySide * 15),
      new THREE.Vector3(ff.x, 0, ff.z),
    ];
    const road = new Road('field-road', pts, 2);
    const L = road.length;
    road.zones = [
      { from: 0, to: 52, surface: 'dirt', width: 4.0, tag: 'bor' },
      { from: 52, to: L - 52, surface: 'dirt', width: 4.4, tag: 'fields' },
      { from: L - 52, to: L + 1, surface: 'dirt', width: 4.0, tag: 'forest' },
    ];
    this.fieldRoad = road;
    this.fieldLink = { quarryS, quarrySide, forestryS, forestrySide };
    quarry.woodlandJoinAt = quarryS;
    forestry.woodlandJoinAt = forestryS;
    const t0 = 0.13, t1 = 0.85;
    this.fieldBelt = {
      ax: qf.x + dx * t0, az: qf.z + dz * t0,
      dx: ux, dz: uz, nx, nz, len: dist * (t1 - t0),
      beltPerp: 18, beltHalfW: 5.5,
      gaps: [[0.18, 0.24], [0.42, 0.48], [0.65, 0.71], [0.83, 0.89]],
    };
    this.roads.push(road);
    this.detours.push({ road, name: 'полевая перемычка', at: 0 });
  }

  /** Water level at a point: the lake's own where it lies, the river's elsewhere. */
  waterAt(x: number, z: number): number {
    const L = this.lake;
    return (x - L.x) ** 2 + (z - L.z) ** 2 < (L.r + 40) ** 2 ? L.y : this.waterY;
  }

  /** Distance to open water: the river or the lake's shore. */
  waterDist(x: number, z: number): number {
    const L = this.lake;
    return Math.min(this.riverDist(x, z), Math.max(0, Math.hypot(x - L.x, z - L.z) - L.r));
  }

  private scatterSpots(): void {
    const r = mulberry32(4242);
    const m = this.marks;
    const main = this.main;
    // potholes on the rural asphalt, clustered
    for (const [s, lat, halfLength, r] of TOWN_PITS) {
      main.holes.push({ s, lat, r, len: halfLength / r, depth: 0.035 });
    }
    let s = m.potholesFrom;
    while (s < m.potholesTo) {
      const n = 1 + Math.floor(r() * 4);
      for (let i = 0; i < n; i++) main.holes.push({ s: s + (r() - 0.5) * 6, lat: (r() - 0.5) * 4.6, r: 0.45 + r() * 0.7, depth: 0.06 + r() * 0.08 });
      s += 14 + r() * 36;
    }
    // unmade roads: frequent potholes and wheel-swallowing holes, mostly in the ruts
    const rutLat = () => (r() < 0.7 ? (r() < 0.5 ? -0.72 : 0.72) + (r() - 0.5) * 0.4 : (r() - 0.5) * 3.2);
    const forest = (s2: number) => main.zoneAt(s2).tag === 'forest';
    const dirt = (s2: number) => main.zoneAt(s2).surface === 'dirt';
    for (let s2 = m.junction + 15; s2 < main.length - 20; s2 += forest(s2) ? 5 + r() * 11 : 10 + r() * 20) {
      if (!dirt(s2)) continue;
      main.holes.push({ s: s2, lat: rutLat(), r: 0.5 + r() * 0.6, depth: 0.08 + r() * 0.12 });
    }
    // the washed-out forest track: huge pits (most of them full of water) and
    // erosion gullies cut straight across the road by spring meltwater
    for (let s2 = m.junction + 30; s2 < main.length - 30; s2 += forest(s2) ? 18 + r() * 30 : 55 + r() * 60) {
      if (!dirt(s2)) continue;
      const big = forest(s2) ? 1 : 0.6;
      const pit = { s: s2, lat: (r() - 0.5) * 2.4, r: (1.1 + r() * 1.0) * (0.75 + big * 0.25), depth: (0.24 + r() * 0.18) * big };
      if (r() < 0.65) main.puddles.push(pit); else main.holes.push(pit);
    }
    for (let s2 = m.junction + 80; s2 < main.length - 30; s2 += 70 + r() * 90) {
      if (!forest(s2)) continue;
      main.holes.push({ s: s2, lat: (r() - 0.5) * 0.8, r: 2.4 + r() * 0.8, depth: 0.16 + r() * 0.12, len: 0.22 + r() * 0.1 });
    }
    main.holes.sort((a, b) => a.s - b.s);
    // bogs: waterlogged hollows on the forest track and in the river meadows
    main.bogs = [
      { from: m.junction + 240, to: m.junction + 275, deep: 0.8 },
      { from: m.junction + 520, to: m.junction + 560, deep: 0.9 },
      { from: m.forest + 170, to: m.forest + 205, deep: 0.85 },
      { from: m.forest + 430, to: m.forest + 478, deep: 1 },
      { from: m.bridge + 55, to: m.bridge + 92, deep: 0.9 },
      { from: m.zarStart - 95, to: m.zarStart - 66, deep: 0.7 },
    ];
    // puddles: round ones in hollows, long ones lying in the ruts
    const addP = (from: number, to: number, gap: number, deep = 0.13) => {
      for (let s2 = from; s2 < to; s2 += gap * (0.6 + r())) {
        if (r() < 0.45) main.puddles.push({ s: s2, lat: (r() < 0.5 ? -0.72 : 0.72) + (r() - 0.5) * 0.2, r: 0.5 + r() * 0.25, depth: deep * 0.9, len: 4 + r() * 6 });
        else main.puddles.push({ s: s2, lat: (r() - 0.5) * 2.2, r: 1.0 + r() * 1.5, depth: deep + r() * 0.07 });
      }
    };
    addP(m.junction + 40, m.sosStart - 60, 22, 0.15);
    addP(m.sosStart - 60, m.sosEnd + 25, 30, 0.12);
    addP(m.sosEnd + 25, m.mud, 20, 0.15);
    addP(m.mud + 10, m.bridge - 20, 14, 0.16);
    addP(m.bridge + 25, m.bridge + 190, 20, 0.15);
    addP(m.bridge + 190, m.zarStart, 30);
    addP(m.zarStart, m.zarEnd, 34, 0.11);
    // every bog is a chain of flooded ruts
    for (const bg of main.bogs) for (let s2 = bg.from; s2 < bg.to; s2 += 3.5 + r() * 3) {
      main.puddles.push({ s: s2, lat: (r() < 0.5 ? -0.72 : 0.72) + (r() - 0.5) * 0.16, r: 0.45 + r() * 0.2, depth: 0.14, len: 3 + r() * 4 });
    }
    main.puddles.sort((a, b) => a.s - b.s);
    this.scatterSide(r);
    this.formWoodlandSpots();
  }

  /** Replace forest obstacles after the legacy rolls have been consumed for every road. */
  private formWoodlandSpots(): void {
    for (const road of this.roads) {
      const pools = woodlandPuddles(road);
      if (pools.length === 0 && !woodlandDrivingWeight(road, road.length / 2)) continue;
      const legacy = (s: number) => {
        const zone = road.zoneAt(s);
        if (road === this.main) return zone.tag !== 'forest' && woodlandDrivingWeight(road, s, zone) < 0.04;
        if (road.id === 'hunters-track') return s >= 170 && s <= 232;
        return false;
      };
      road.holes = road.holes.filter(({ s }) => legacy(s));
      road.puddles = [...road.puddles.filter(({ s }) => legacy(s)), ...pools].sort((a, b) => a.s - b.s);
      // The patrol uses the second hollow as a pursuit obstacle. Player wheels sample its width.
      road.bogs = road === this.main ? road.bogs.filter(({ from }) =>
        from === this.marks.junction + 520 || legacy(from)) : [];
    }
  }

  /** Holes, puddles and a bog or two on each side track: rougher the deeper in the woods. */
  private scatterSide(r: () => number): void {
    // the branch: a few holes in the gravel, puddles in the lakeside ruts
    const st = this.stub, b = this.branch;
    for (let s = b.gravel + 20; s < b.end - 20; s += 14 + r() * 24) {
      if (s > b.kaiStart - 30 && s < b.kaiStart + 40) continue;
      st.holes.push({ s, lat: (r() < 0.6 ? (r() < 0.5 ? -0.8 : 0.8) : (r() - 0.5) * 3), r: 0.4 + r() * 0.5, depth: 0.06 + r() * 0.08 });
    }
    for (let s = b.borEnd + 10; s < b.kaiStart - 40; s += 18 * (0.6 + r())) {
      st.puddles.push({ s, lat: (r() < 0.5 ? -0.72 : 0.72) + (r() - 0.5) * 0.2, r: 0.5 + r() * 0.25, depth: 0.12, len: 4 + r() * 5 });
    }
    st.holes.sort((a, c) => a.s - c.s);
    st.puddles.sort((a, c) => a.s - c.s);
    for (const road of [...this.sideRoads, ...this.branchSpurs]) {
      const forest = road.zones[0].tag === 'forest';
      const rutLat = () => (r() < 0.7 ? (r() < 0.5 ? -0.7 : 0.7) + (r() - 0.5) * 0.4 : (r() - 0.5) * 2.8);
      for (let s = 25; s < road.length - 15; s += (forest ? 6 : 12) + r() * 12) {
        road.holes.push({ s, lat: rutLat(), r: 0.45 + r() * 0.6, depth: 0.08 + r() * 0.12 });
      }
      for (let s = 40; s < road.length - 30; s += (forest ? 24 : 50) + r() * 40) {
        const pit = { s, lat: (r() - 0.5) * 2.0, r: 1.0 + r() * 0.9, depth: 0.22 + r() * 0.16 };
        if (r() < 0.65) road.puddles.push(pit); else road.holes.push(pit);
      }
      for (let s = 20; s < road.length - 10; s += 22 * (0.6 + r())) {
        road.puddles.push({ s, lat: (r() < 0.5 ? -0.7 : 0.7) + (r() - 0.5) * 0.2, r: 0.45 + r() * 0.25, depth: 0.13, len: 4 + r() * 6 });
      }
      // one waterlogged hollow in the middle of the long ones
      if (road.length > 300) {
        const c = road.length * (0.4 + r() * 0.2);
        road.bogs.push({ from: c - 14, to: c + 14, deep: 0.8 });
        for (let s = c - 14; s < c + 14; s += 3.5 + r() * 3) road.puddles.push({ s, lat: (r() < 0.5 ? -0.7 : 0.7) + (r() - 0.5) * 0.16, r: 0.45 + r() * 0.2, depth: 0.14, len: 3 + r() * 4 });
      }
      road.holes.sort((a, b) => a.s - b.s);
      road.puddles.sort((a, b) => a.s - b.s);
    }
    // Replace only obstacles in and around the authored trial, after consuming the seeded rolls.
    const hunters = this.sideRoads.find((road) => road.id === 'hunters-track')!;
    const outsideMire = (spot: Spot) => {
      const reach = spot.r * (spot.len ?? 1);
      return spot.s + reach < 158 || spot.s - reach > 244;
    };
    hunters.holes = hunters.holes.filter(outsideMire);
    hunters.puddles = [
      ...hunters.puddles.filter(outsideMire),
      ...HUNTER_MIRE_PUDDLES.map((puddle) => ({ ...puddle })),
    ].sort((a, b) => a.s - b.s);
    hunters.bogs = hunters.bogs.filter((bog) => bog.to + 8 < 158 || bog.from - 8 > 244);
    // Keep both parent-road junction mouths clear of deep ruts, puddles and bogs.
    const quarry = this.branchSpurs.find((q) => q.id === 'quarry');
    const forestry = this.sideRoads.find((q) => q.id === 'forestry-ring');
    const clearMouth = (road: Road | undefined, s0: number) => {
      if (!road) return;
      road.holes = road.holes.filter((h) => Math.abs(h.s - s0) >= 9);
      road.puddles = road.puddles.filter((p) => Math.abs(p.s - s0) >= 9);
      road.bogs = road.bogs.filter((bg) => bg.to < s0 - 12 || bg.from > s0 + 12);
    };
    clearMouth(quarry, this.fieldLink.quarryS);
    clearMouth(forestry, this.fieldLink.forestryS);
    // Gentle dry-earth irregularities on the field link (isolated RNG so existing roads stay identical).
    const fr = mulberry32(90210);
    for (let s = 20; s < this.fieldRoad.length - 20; s += 16 + fr() * 24) {
      this.fieldRoad.holes.push({ s, lat: (fr() < 0.5 ? -0.72 : 0.72) + (fr() - 0.5) * 0.3, r: 0.45 + fr() * 0.35, depth: 0.03 + fr() * 0.03 });
    }
    this.fieldRoad.holes.sort((a, b) => a.s - b.s);
  }

  /** Graded ground such as a forecourt. Paved pads also supply wheel support and grip. */
  readonly pads: { x: number; z: number; c: number; s: number; r: number; hw: number; hd: number; y: number;
    surface: Surface | null; grade: { x: number; z: number } }[] = [];

  /** Grade a terrain rectangle in its local frame and blend its edges back into the surrounding ground. */
  addPad(x: number, z: number, rot: number, hw: number, hd: number, y: number, blend = 14, clipZ = Infinity,
    surface: Surface | null = 'asphalt', grade = { x: 0, z: 0 }): void {
    const c = Math.cos(rot), s = Math.sin(rot);
    const r = Math.hypot(hw, hd);
    this.pads.push({ x, z, c, s, r, hw, hd, y, surface, grade });
    const ix0 = Math.max(0, Math.floor((x - r - blend - this.minX) / this.step));
    const ix1 = Math.min(this.nx - 1, Math.ceil((x + r + blend - this.minX) / this.step));
    const iz0 = Math.max(0, Math.floor((z - r - blend - this.minZ) / this.step));
    const iz1 = Math.min(this.nz - 1, Math.ceil((z + r + blend - this.minZ) / this.step));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = this.minX + ix * this.step - x, wz = this.minZ + iz * this.step - z;
        const lx = wx * c - wz * s, lz = wx * s + wz * c;
        const d = Math.hypot(Math.max(0, Math.abs(lx) - hw), Math.max(0, Math.abs(lz) - hd));
        if (d >= blend || lz > clipZ) continue;
        const i = iz * this.nx + ix;
        this.heights[i] = lerp(y + grade.x * lx + grade.z * lz - 0.03, this.heights[i], smoothstep(0, blend, d));
      }
    }
  }

  hills(x: number, z: number): number {
    let h = (fbm(x * 0.0016, z * 0.0016, 4, 1) - 0.5) * 36 + (fbm(x * 0.009, z * 0.009, 3, 2) - 0.5) * 4;
    for (const b of this.bumps) {
      const d2 = (x - b.x) ** 2 + (z - b.z) ** 2;
      h += b.h * Math.exp(-d2 / (b.r * b.r));
    }
    return h;
  }

  riverDist(x: number, z: number): number {
    const n = this.riverIndex.nearest(x, z, 260);
    return n ? Math.sqrt(n.d2) : 260;
  }

  /** Natural terrain incl. the river valley, without the channel. */
  base(x: number, z: number, dr = this.riverDist(x, z)): number {
    const h = this.hills(x, z);
    const f = 1 - smoothstep(14, 200, dr);
    const v = lerp(h, this.bedY + 1.5, f * 0.92);
    // the lake: a shallow bowl under its level, a low shore easing back into the hills
    const L = this.lake, dl = Math.hypot(x - L.x, z - L.z);
    if (dl > L.r + 70) return v;
    if (dl < L.r) return Math.min(v, L.y - 0.4 - 1.6 * (1 - (dl / L.r) ** 2));
    return lerp(L.y + 0.6, v, smoothstep(L.r, L.r + 70, dl));
  }

  private assignHeights(homeGradeGuide: { x: number; z: number }[]): void {
    for (const road of this.roads) {
      const guide = road === this.homeRoad ? homeGradeGuide : road.samples;
      const raw = guide.map((p) => this.base(p.x, p.z));
      let ys = raw;
      const R = 20;
      for (let pass = 0; pass < 2; pass++) {
        const out = new Array<number>(ys.length);
        for (let i = 0; i < ys.length; i++) {
          let sum = 0, n = 0;
          for (let j = Math.max(0, i - R); j <= Math.min(ys.length - 1, i + R); j++) { sum += ys[j]; n++; }
          out[i] = sum / n;
        }
        ys = out;
      }
      const crossfalls = new Float32Array(ys.length);
      road.samples.forEach((p, i) => {
        p.y = ys[i];
        const rural = this.ruralTrackGradeWeight(road, p.s);
        if (rural <= 0) return;
        // Suppress metre-scale bumps while following hills and hollows along the track.
        const near = (raw[Math.max(0, i - 2)] + 2 * raw[Math.max(0, i - 1)] + 3 * raw[i]
          + 2 * raw[Math.min(raw.length - 1, i + 1)] + raw[Math.min(raw.length - 1, i + 2)]) / 9;
        p.y = lerp(ys[i], near - 0.045, rural);
        const left = this.base(p.x + p.tz * 3, p.z - p.tx * 3);
        const right = this.base(p.x - p.tz * 3, p.z + p.tx * 3);
        crossfalls[i] = clamp((right - left) / 6, -0.063, 0.063) * rural;
      });
      if (crossfalls.some((fall) => fall !== 0)) this.ruralCrossfalls.set(road, crossfalls);
    }
    const deck = this.waterY + 2.4;
    for (const p of this.main.samples) {
      const d = Math.abs(p.s - this.marks.bridge);
      if (d < 17) p.y = deck;
      else if (d < 64) p.y = lerp(deck, p.y, smoothstep(17, 64, d));
    }
    const jy = this.main.frame(this.marks.junction).y;
    for (const p of this.stub.samples) p.y = lerp(jy, p.y, smoothstep(0, 50, p.s));
    // the road home leaves the main street at its level (stays level through intersection and gas station apron)
    {
      const ya = this.main.frame(this.marks.home).y;
      for (const p of this.homeRoad.samples) {
        const d = p.s - this.homeMarks.hollow;
        const crest = 2 * smoothstep(22, 72, d) * (1 - smoothstep(77, 104, d));
        p.y = lerp(ya, p.y, smoothstep(20, 60, p.s)) + crest;
      }
    }
    // the branch's dead ends meet it at its own level
    for (const road of this.branchSpurs) {
      const ya = this.stub.frame(this.branchAttach.get(road)!).y;
      for (const p of road.samples) p.y = lerp(ya, p.y, smoothstep(0, 40, p.s));
    }
    // Lay the meeting woodland grades out from the long direction of the parent carriageway.
    for (const road of this.sideRoads) {
      const [a, b] = this.attach.get(road)!;
      const start = this.main.frame(a), end = b === null ? null : this.main.frame(b);
      const blendStart = woodlandVergeWeight(road, 0) > 0 && road.zoneAt(0).surface === 'dirt';
      const blendEnd = end && woodlandVergeWeight(road, road.length) > 0;
      const join = (p: Sample, station: number, f: ReturnType<Road['frame']>, refined: boolean, distance: number) => {
        if (distance >= 40) return p.y;
        const advance = (p.x - f.x) * f.tx + (p.z - f.z) * f.tz;
        const y = refined ? this.main.frame(station + advance).y : f.y;
        return lerp(y, p.y, smoothstep(0, 40, distance));
      };
      for (const p of road.samples) {
        p.y = join(p, a, start, blendStart, p.s);
        if (b !== null && end) p.y = join(p, b, end, Boolean(blendEnd), road.length - p.s);
      }
    }
    // field-road meets quarry and forestry-ring at their exact edge surface levels
    {
      const quarry = this.branchSpurs.find((r) => r.id === 'quarry')!;
      const forestry = this.sideRoads.find((r) => r.id === 'forestry-ring')!;
      const { quarryS, quarrySide, forestryS, forestrySide } = this.fieldLink;
      const qz = quarry.zoneAt(quarryS);
      const fz = forestry.zoneAt(forestryS);
      const yq = quarry.frame(quarryS).y + quarry.detail(quarryS, quarrySide * (qz.width / 2), qz);
      const yf = forestry.frame(forestryS).y + forestry.detail(forestryS, forestrySide * (fz.width / 2), fz);
      for (const p of this.fieldRoad.samples) {
        p.y = lerp(yq, p.y, smoothstep(0, 40, p.s));
        p.y = lerp(yf, p.y, smoothstep(0, 40, this.fieldRoad.length - p.s));
      }
    }
    // a dead end runs out onto the ground it stops on: no ledge down (or wall up) past its last metre;
    // the quarry track stops on the pit's rim and keeps its drop
    for (const road of this.roads) {
      if (road.id === 'hunters-track') {
        for (const p of road.samples) {
          const k = woodlandEndFade(road, p.s);
          if (k < 1) p.y = lerp(this.base(p.x, p.z), p.y, k);
        }
        continue;
      }
      if (!this.deadEnds.has(road)) continue;
      const last = road.samples[road.samples.length - 1];
      if (Math.abs(this.base(last.x, last.z) - last.y) > 1.5) continue;
      for (const p of road.samples) {
        const k = smoothstep(0, 20, road.length - p.s);
        if (k < 1) p.y = lerp(this.base(p.x, p.z), p.y, k);
      }
    }
    // Urmanly: the forest grade is averaged over ~80 m and then the grid is cut a metre
    // below it, so the street stands above its yards. Follow the ground under the houses.
    {
      const hr = this.homeRoad, vS = this.homeMarks.village;
      const raw = hr.samples.map((p) => this.base(p.x, p.z));
      const R = 5;
      for (let i = 0; i < hr.samples.length; i++) {
        const k = smoothstep(vS - 36, vS + 10, hr.samples[i].s);
        if (k <= 0) continue;
        let sum = 0, n = 0;
        for (let j = Math.max(0, i - R); j <= Math.min(raw.length - 1, i + R); j++) { sum += raw[j]; n++; }
        hr.samples[i].y = lerp(hr.samples[i].y, sum / n, k);
      }
    }
  }

  nearestRoad(x: number, z: number, maxR: number, only?: Road): { sample: Sample; s: number; lat: number; along: number; d: number } | null {
    let n = this.index.nearest(x, z, maxR, only && ((p) => p.road === only));
    if (!n) return null;
    const isPastTip = (p: Sample) => {
      if (p.i !== 0 && p.i !== p.road.samples.length - 1) return false;
      const advance = (x - p.x) * p.tx + (z - p.z) * p.tz;
      return p.i === 0 ? advance < -1 : advance > 1;
    };
    if (isPastTip(n.item)) {
      if (only) return null;
      const road = n.item.road;
      const junction = this.attach.get(road);
      if (!junction || (n.item.i !== 0 && junction[1] === null)) return null;
      // An adjoining track must not shadow the parent road when its end sample is closer.
      n = this.index.nearest(x, z, maxR, (p) => p.road === this.main);
      if (!n) return null;
    }
    const p = n.item;
    const vx = x - p.x, vz = z - p.z;
    let along = vx * p.tx + vz * p.tz;
    const last = p.road.samples.length - 1;
    let lat = vx * -p.tz + vz * p.tx;
    if ((p.road === this.homeRoad && p.s > 188 && p.s < this.homeMarks.hollow + 106)
      || (p.i > 0 && p.i < last && (p.road.id === 'hunters-track' || this.ruralTrackGradeWeight(p.road, p.s) > 0
        || (p.road.zoneAt(p.s).surface === 'dirt' && woodlandVergeWeight(p.road, p.s) > 0)))) {
      // Intersect the mesh row normals to recover the station and lateral offset on a bend.
      const a = p.road.samples[p.i - 1], b = p.road.samples[p.i + 1];
      const other = along >= 0 ? b : a;
      const tangentAtOther = (x - other.x) * other.tx + (z - other.z) * other.tz;
      const t = clamp(along / (along - tangentAtOther || 1), 0, 1);
      along = (other.s - p.s) * t;
      const tx = lerp(p.tx, other.tx, t), tz = lerp(p.tz, other.tz, t);
      lat = (-(x - lerp(p.x, other.x, t)) * tz + (z - lerp(p.z, other.z, t)) * tx) / Math.hypot(tx, tz);
    }
    return { sample: p, s: p.s + along, lat, along, d: Math.sqrt(n.d2) };
  }

  private centerY(p: Sample, along: number): number {
    const road = p.road;
    const j = clamp(along >= 0 ? p.i + 1 : p.i - 1, 0, road.samples.length - 1);
    return lerp(p.y, road.samples[j].y, clamp(Math.abs(along) / road.spacing, 0, 1));
  }

  private sharedJunctionHeight(x: number, z: number, height: number, hit: NonNullable<ReturnType<Ground['nearestRoad']>>): number {
    for (const tip of this.sharedJunctionTips) {
      const d2 = (x - tip.x) ** 2 + (z - tip.z) ** 2;
      if (d2 >= 28 ** 2) continue;
      const main = hit.sample.road === this.main ? hit : this.nearestRoad(x, z, 12, this.main);
      if (!main) return height;
      const mainZone = this.main.zoneAt(main.s);
      const mainEdge = Math.abs(main.lat) - mainZone.width / 2;
      if (mainEdge <= 0.3 && main === hit) return height;
      const branch = hit.sample.road === tip.road ? hit : this.nearestRoad(x, z, 12, tip.road);
      if (!branch) return height;
      const branchZone = tip.road.zoneAt(branch.s);
      const branchEdge = Math.max(0, Math.abs(branch.lat) - branchZone.width / 2);
      const intoBranch = tip.i === 0 ? branch.s : tip.s - branch.s;
      // Protect the parent wheel ruts and hand the shoulder over as the lanes separate.
      const branchMix = smoothstep(0.3, 2.8, mainEdge - branchEdge) * smoothstep(-1, 2, intoBranch);
      if (branchMix === 1 && branch === hit) return height;
      const mainY = main === hit ? height : this.woodlandRoadHeight(this.main, main.s, main.lat, mainZone);
      const shared = branchMix === 0 ? mainY
        : lerp(mainY, branch === hit ? height : this.woodlandRoadHeight(tip.road, branch.s, branch.lat, branchZone), branchMix);
      // Both shoulders can still overlap beyond the shared road strips.
      return lerp(shared, height, smoothstep(22, 28, Math.sqrt(d2)));
    }
    return height;
  }

  private ruralTrackGradeWeight(road: Road, s: number): number {
    const weight = ruralTrackGroundWeight(road, s);
    if (weight === 0 || road !== this.main) return weight;
    // Keep the stops level with their existing frontage.
    const stop = Math.min(Math.abs(s - this.marks.sosStop), Math.abs(s - this.marks.zarStop));
    return weight * smoothstep(4, 27, stop);
  }

  private ruralCrossfallAt(road: Road, s: number): number {
    const falls = this.ruralCrossfalls.get(road);
    if (!falls) return 0;
    const f = clamp(s / road.spacing, 0, falls.length - 1);
    const i = Math.min(falls.length - 2, Math.floor(f));
    return lerp(falls[i], falls[i + 1], f - i);
  }

  private ruralTrackTipFade(road: Road, s: number): number {
    if (!this.deadEnds.has(road) || road.id === 'hunters-track') return 1;
    return smoothstep(1, 13, road.length - s);
  }

  /**
   * Roads whose far end leads nowhere (no other road within a few metres of it): the hunters'
   * track, the cemetery lane, the end of the branch. Near such an end the terrain must come back up
   * to the road, or past the last metre of it there is a drop the van can't climb back out of.
   */
  private deadEnd(road: Road): boolean {
    const p = road.samples[road.samples.length - 1];
    return !this.roads.some((r) => r !== road && r.samples.some((q) => (q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 64));
  }

  private sizeGrid(): void {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const r of this.roads) for (const p of r.samples) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    const M = 460;
    this.minX = Math.floor((minX - M) / this.step) * this.step;
    this.minZ = Math.floor((minZ - M) / this.step) * this.step;
    this.nx = Math.ceil((maxX + M - this.minX) / this.step) + 1;
    this.nz = Math.ceil((maxZ + M - this.minZ) / this.step) + 1;
    this.heights = new Float32Array(this.nx * this.nz);
  }

  /**
   * Distance to the nearest road, smoothly interpolated over the coarse field (the foothills'
   * slopes are built on it, so it must not step from cell to cell). Capped at FIELD_R.
   */
  roadDist(x: number, z: number): number {
    const c = this.fCell;
    const fx = clamp((x - this.minX) / c - 0.5, 0, this.fNx - 1.001), fz = clamp((z - this.minZ) / c - 0.5, 0, this.fNz - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz;
    const k = iz * this.fNx + ix;
    const d = (i: number) => Math.min(this.fDist[i], FIELD_R);
    return lerp(lerp(d(k), d(k + 1), tx), lerp(d(k + this.fNx), d(k + this.fNx + 1), tx), tz);
  }

  /**
   * 0 by the roads … 1 out in the foothills of the Urals round the whole map: the land rises into
   * low wooded ridges once it is well clear of every road. The valleys stay low: the river's
   * meadows and the lake's shore.
   */
  foothill(x: number, z: number, dr = this.riverDist(x, z)): number {
    let k = smoothstep(100, 330, this.roadDist(x, z));
    if (k <= 0) return 0;
    k *= smoothstep(70, 255, dr);
    const L = this.lake;
    k *= smoothstep(L.r + 40, L.r + 170, Math.hypot(x - L.x, z - L.z));
    // the shikhan stands alone over its open steppe: the hills keep their distance
    const sh = this.shikhan;
    k *= smoothstep(sh.r * 1.3, sh.r * 2.8, Math.hypot(x - sh.x, z - sh.z));
    // the railway keeps to a valley of its own between the hills
    const R = this.railLine, ox = x - R.cx, oz = z - R.cz;
    if (Math.abs(ox * R.dx + oz * R.dz) < RAIL_HALF + 150) k *= smoothstep(45, 170, Math.abs(-ox * R.dz + oz * R.dx));
    return k;
  }

  /** The foothills' height over the plain at full strength: long, rounded ridges running roughly north–south, as the Urals do. */
  private footRise(x: number, z: number): number {
    const ridge = 1 - Math.abs(2 * fbm(x * 0.0024 + 7.3, z * 0.0009 - 2.1, 3, 61) - 1);
    const swell = fbm(x * 0.0011 - 4.2, z * 0.0011 + 1.7, 2, 67);
    const bumps = fbm(x * 0.007, z * 0.007, 3, 71) - 0.5;
    return 18 + 42 * ridge * ridge + 26 * swell + 8 * bumps;
  }

  private buildGrid(): void {
    for (let iz = 0; iz < this.nz; iz++) {
      for (let ix = 0; ix < this.nx; ix++) {
        const x = this.minX + ix * this.step, z = this.minZ + iz * this.step;
        const dr = this.riverDist(x, z);
        let h = this.base(x, z, dr);
        const fh = this.foothill(x, z, dr);
        if (fh > 0) h += fh * fh * (3 - 2 * fh) * this.footRise(x, z);
        if (dr < 18) h = Math.min(h, lerp(this.waterY - 1.3, this.waterY + 0.9, smoothstep(4, 18, dr)));
        const hit = this.nearestRoad(x, z, 30);
        if (hit) {
          const zone = hit.sample.road.zoneAt(hit.s);
          if (zone.surface !== 'wood') {
            // unmade roads carve deep relief, so sink the coarse terrain grid further below them;
            // over a dead end's last stretch the track fades out into the ground instead.
            // Urmanly is the exception: the street and the yards share one grade.
            const road = hit.sample.road;
            const forest = road.forestProfileAt(hit.s, zone);
            const half = forest ? (hit.lat < 0 ? forest.left : forest.right) : zone.width / 2;
            const fade = this.deadEnds.has(road) ? smoothstep(0, 12, road.length - hit.s) : 1;
            const street = this.centerY(hit.sample, hit.along);
            const d = Math.abs(hit.lat);
            const village = road === this.homeRoad ? smoothstep(this.homeMarks.village - 30, this.homeMarks.village + 8, hit.s) : 0;
            const rail = this.railLine;
            const railDist = Math.abs((z - rail.cz) * rail.dx - (x - rail.cx) * rail.dz);
            const bench = (forest?.weight ?? 0) * smoothstep(5, 12, railDist);
            const sink = (road === this.fieldRoad ? 0.32 : zone.surface === 'asphalt' ? 0.5 : lerp(1.15, 0.58, bench)) * fade;
            const shelf = forest ? 0.2 * bench * smoothstep(0.55, 4.6, forest.main - forest.bypass)
              * smoothstep(2.5, 5, forest.main - hit.lat) : 0;
            const bedDepth = road.id === 'hunters-track' ? lerp(sink, 0.74, hunterMireBanks(hit.s)) : sink;
            const legacy = lerp(street - bedDepth + shelf, h, smoothstep(half + lerp(2.6, 8.5, bench), half + 18, d));
            let carved = legacy;
            if (forest) {
              // Grade the woodland floor across the lane. The finer triangles below carry its actual ruts.
              const woodland = forest.weight * smoothstep(14.2, 24, railDist);
              const crossfall = homeForestCrossfall(hit.s, clamp(hit.lat, -12, 12));
              const apron = homeForestShoulder(hit.s, Math.sign(hit.lat) || 1, 1);
              const floor = lerp(street - 0.025 + shelf + crossfall, h, smoothstep(half + apron, half + 22, d));
              carved = lerp(legacy, floor, woodland);
            }
            const woodland = woodlandVergeWeight(road, hit.s);
            if (woodland > 0) {
              const fall = woodlandCrossfall(road, hit.s) * clamp(hit.lat, -10, 10);
              const bed = lerp(zone.surface === 'asphalt' ? 0.28 : 0.43, 0.11, smoothstep(half + 1, half + 9, d));
              const floor = lerp(street + fall - bed, h, smoothstep(half + 9, half + 23, d));
              carved = lerp(legacy, lerp(h, floor, woodlandEndFade(road, hit.s)), woodland);
            }
            carved = lerp(carved, h, smoothstep(0, 0.7, ruralTrackGroundWeight(road, hit.s)));
            if (village <= 0) h = carved;
            else {
              const lane = 1 - smoothstep(half + 2.6, half + 9, d);
              const yard = street - (0.04 + 0.09 * lane) * fade;
              const graded = lerp(yard, h, smoothstep(22, 29, hit.d));
              h = lerp(carved, graded, village);
            }
          }
        }
        this.heights[iz * this.nx + ix] = h;
      }
    }
  }

  terrainAt(x: number, z: number): number {
    return this.gridHeight(x, z, true);
  }

  private gridHeight(x: number, z: number, ruralTrack: boolean): number {
    const fx = clamp((x - this.minX) / this.step, 0, this.nx - 1.001);
    const fz = clamp((z - this.minZ) / this.step, 0, this.nz - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const i = iz * this.nx + ix;
    const cut = ruralTrack ? this.ruralTrackTerrainCells.get(i) : undefined;
    if (cut) {
      const u = tx * RURAL_TRACK_TERRAIN_DIVISIONS, v = tz * RURAL_TRACK_TERRAIN_DIVISIONS;
      const a = Math.floor(u), b = Math.floor(v);
      return this.interpolateTerrain(cut, b * RURAL_STRIDE + a, RURAL_STRIDE, u - a, v - b);
    }
    return this.interpolateTerrain(this.heights, i, this.nx, tx, tz);
  }

  private interpolateTerrain(h: Float32Array, i: number, stride: number, tx: number, tz: number): number {
    // match the triangle split used by the rendered grid
    if (tx + tz <= 1) return h[i] + (h[i + 1] - h[i]) * tx + (h[i + stride] - h[i]) * tz;
    return h[i + stride + 1] + (h[i + stride] - h[i + stride + 1]) * (1 - tx) + (h[i + 1] - h[i + stride + 1]) * (1 - tz);
  }

  /** Refine track beds and their near ground with the same triangles the renderer uses. */
  private buildRuralTrackTerrain(): void {
    const div = RURAL_TRACK_TERRAIN_DIVISIONS;
    const cells = new Map<number, Set<Road>>();
    for (const road of this.roads) for (const p of road.samples) {
      const kaiynly = kaiynlyVergeWeight(road, p.s) > 0;
      if (!kaiynly && ruralTrackGroundWeight(road, p.s) <= 0) continue;
      const r = kaiynly ? KAIYNLY_TERRAIN_RADIUS : road.zoneAt(p.s).width / 2 + 4;
      const ix0 = Math.floor((p.x - r - this.minX) / this.step), ix1 = Math.floor((p.x + r - this.minX) / this.step);
      const iz0 = Math.floor((p.z - r - this.minZ) / this.step), iz1 = Math.floor((p.z + r - this.minZ) / this.step);
      for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
        const key = iz * this.nx + ix;
        let roads = cells.get(key);
        if (!roads) cells.set(key, roads = new Set());
        roads.add(road);
      }
    }
    for (const [key, roads] of cells) {
      const iz = Math.floor(key / this.nx), ix = key % this.nx;
      const heights = new Float32Array(RURAL_STRIDE ** 2);
      const hasStub = roads.has(this.stub);
      let changed = false;
      for (let j = 0; j <= div; j++) for (let i = 0; i <= div; i++) {
        const x = this.minX + (ix + i / div) * this.step, z = this.minZ + (iz + j / div) * this.step;
        let y = this.gridHeight(x, z, false);
        const ground = y;
        for (const road of roads) {
          const hit = this.nearestRoad(x, z, 8, road);
          if (!hit) continue;
          const { s, lat } = hit;
          const weight = ruralTrackGroundWeight(road, s);
          const zone = road.zoneAt(s), half = zone.width / 2, a = Math.abs(lat);
          if (weight > 0 && a < half + 2.7) {
            const taper = 1 - smoothstep(half + 0.45, half + 2.7, a);
            const edge = road.detail(s, lat < 0 ? -half : half, zone);
            const bed = lerp(-0.91, edge - 0.10, smoothstep(half - 0.35, half + 0.6, a));
            const grade = this.centerY(hit.sample, hit.along) + this.ruralCrossfallAt(road, s) * lat;
            const cut = Math.max(0, ground - (grade + bed)) * Math.sqrt(weight) * taper * this.ruralTrackTipFade(road, s);
            y = Math.min(y, ground - cut);
          }
        }
        if (hasStub) y = this.kaiynlyTerrainVertex(x, z, y);
        heights[j * RURAL_STRIDE + i] = y;
        changed ||= y !== ground;
      }
      if (changed) this.ruralTrackTerrainCells.set(key, heights);
    }
  }

  private kaiynlyTerrainVertex(x: number, z: number, ground: number): number {
    const road = this.stub;
    const hit = this.index.nearest(x, z, KAIYNLY_TERRAIN_RADIUS, (p) => p.road === road);
    if (!hit) return ground;
    const p = hit.item;
    const s = p.s + (x - p.x) * p.tx + (z - p.z) * p.tz;
    const station = Math.min(s, road.length);
    const pastEnd = Math.max(0, s - road.length);
    const weight = kaiynlyVergeWeight(road, station) * (1 - smoothstep(1, 8, pastEnd));
    if (weight === 0) return ground;

    const f = road.frame(station);
    const lat = (x - f.x) * f.rx + (z - f.z) * f.rz;
    const a = Math.abs(lat), side = lat < 0 ? -1 : 1;
    const blend = weight * (1 - smoothstep(17, 25, a));
    if (blend === 0) return ground;
    const zone = road.zoneAt(station), half = zone.width / 2;
    const d = Math.max(0, a - half);
    const natural = this.base(x, z);
    if (d >= 10) return lerp(ground, natural, blend);

    let top = f.y + road.detail(s, clamp(lat, -half, half), zone) - 0.015;
    if (d > 0) {
      const edgeLat = side * half, probe = edgeLat + side * 5;
      const slope = (this.base(f.x + f.rx * probe, f.z + f.rz * probe)
        - this.base(f.x + f.rx * edgeLat, f.z + f.rz * edgeLat)) / 5;
      const width = 5.6 + 3.1 * smoothstep(0.015, 0.08, Math.abs(slope))
        + 1.4 * (noise2(station * 0.025, side * 3.7, 529) - 0.5);
      top = lerp(top + clamp(slope, -0.08, 0.065) * d, natural, smoothstep(0, width, d));
    }
    // Leave space for the independent gravel strip, including the wheel cuts and the
    // triangles which straddle its edge. Close that space where the road runs out.
    const bed = lerp(0.32, 0.14, smoothstep(0.3, half, a)) * (1 - smoothstep(0, 1.85, d));
    const clearance = lerp(bed, Math.min(bed, 0.037), smoothstep(-6, 0, s - road.length))
      * (1 - smoothstep(0, 1, pastEnd));
    return lerp(ground, top - clearance, blend);
  }

  private kaiynlyShoulderHeight(s: number, lat: number, cy: number, ground: number, zone: Zone, weight: number): number {
    const road = this.stub, side = lat < 0 ? -1 : 1;
    const half = zone.width / 2, a = Math.abs(lat), d = a - half;
    const edge = cy + road.detail(s, side * half, zone) - 0.015;
    const graded = Math.max(ground, lerp(edge, ground, smoothstep(0, 1.85, d)));
    if (weight === 1) return graded;
    const legacy = lerp(edge, ground, smoothstep(0, 2.6, d));
    const entry = smoothstep(0, 8, s - zone.from);
    if (entry === 1) return lerp(legacy, graded, weight);
    // Continue the incoming dirt shoulder as the two lane widths meet.
    const incoming = road.zoneAt(zone.from - 1), incomingHalf = incoming.width / 2;
    const incomingEdge = cy + road.detail(s, side * incomingHalf, incoming);
    const incomingVerge = lerp(incomingEdge, ground, smoothstep(0, 2.6, a - incomingHalf));
    const incomingAtEdge = lerp(incomingEdge, ground, smoothstep(0, 2.6, half - incomingHalf));
    const apron = incomingVerge + (edge - incomingAtEdge) * (1 - smoothstep(0, 0.9, d));
    return lerp(lerp(apron, legacy, entry), graded, weight);
  }

  /** Ground and the woodland road strip meet at this shared cross-section. */
  woodlandRoadHeight(road: Road, s: number, lat: number, zone = road.zoneAt(s)): number {
    const { x, y, z, rx, rz } = road.frame(s);
    const half = zone.width / 2;
    const side = lat < 0 ? -1 : 1;
    const offset = road === this.main ? 0 : -0.015;
    const end = woodlandEndFade(road, s);
    const crossfall = this.ruralCrossfallAt(road, s);
    const rural = ruralTrackGroundWeight(road, s);
    const tip = 1 - rural * (1 - this.ruralTrackTipFade(road, s));
    const laneY = (lateral: number) => y + crossfall * lateral + road.detail(s, lateral, zone) + offset;
    if (Math.abs(lat) <= half && end === 1) {
      const lane = laneY(lat);
      return tip === 1 ? lane : lerp(this.gridHeight(x + rx * lat, z + rz * lat, false), lane, tip);
    }
    const ground = this.terrainAt(x + rx * lat, z + rz * lat);
    if (end === 0) return ground;
    if (Math.abs(lat) <= half) {
      return lerp(ground, laneY(lat), end);
    }
    const beyond = Math.abs(lat) - half;
    const width = woodlandShoulderWidth(road, s, side);
    const weight = woodlandVergeWeight(road, s);
    const fall = woodlandCrossfall(road, s) * side * beyond * weight;
    const edge = laneY(side * half);
    const dip = smoothstep(0.6, 3.5, beyond) * (1 - smoothstep(3.5, width, beyond));
    const swale = (noise2(s * 0.085, side * 5.3, 418) - 0.52) * 0.24 * dip * weight;
    const blend = end * (1 - smoothstep(0, width, beyond));
    const oldVerge = lerp(ground, edge + fall + swale, blend);
    if (rural <= 0) return oldVerge;
    const bank = this.gridHeight(x + rx * lat, z + rz * lat, false);
    const naturalVerge = lerp(bank, edge + crossfall * side * beyond, blend * tip);
    return lerp(oldVerge, naturalVerge, rural);
  }

  private buildHomeForestCells(): void {
    const road = this.homeRoad, { village } = this.homeMarks;
    // Include a margin so the fine and coarse grids share the same boundary heights.
    for (const p of road.samples) {
      if (p.s < 34 || p.s > village + 2) continue;
      const ix0 = Math.floor((p.x - 20 - this.minX) / this.step), ix1 = Math.floor((p.x + 20 - this.minX) / this.step);
      const iz0 = Math.floor((p.z - 20 - this.minZ) / this.step), iz1 = Math.floor((p.z + 20 - this.minZ) / this.step);
      for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
        const k = iz * this.nx + ix;
        if (!this.homeForestCells.has(k)) this.homeForestCells.set(k, { ix, iz, relief: new Float32Array(FOREST_STRIDE ** 2) });
      }
    }
    for (const { ix, iz, relief } of this.homeForestCells.values()) {
      for (let j = 0; j < FOREST_STRIDE; j++) for (let i = 0; i < FOREST_STRIDE; i++) {
        const x = this.minX + (ix + i / STREET_DIVISIONS) * this.step;
        const z = this.minZ + (iz + j / STREET_DIVISIONS) * this.step;
        const hit = this.nearestRoad(x, z, 18);
        if (hit?.sample.road !== road || hit.s <= 37 || hit.s >= village) continue;
        const { s, lat } = hit;
        const zone = road.zoneAt(s), forest = road.forestProfileAt(s, zone);
        const side = lat < 0 ? -1 : 1;
        const half = forest ? (side < 0 ? forest.left : forest.right) : zone.width / 2;
        const beyond = Math.max(0, Math.abs(lat) - half);
        const rail = this.railLine;
        const railDist = Math.abs((hit.sample.z - rail.cz) * rail.dx - (hit.sample.x - rail.cx) * rail.dz);
        // The original coarse rail bed is deeper here. Carry the forest grade further into it.
        const width = homeForestShoulder(s, side, 1) + 4 * (1 - smoothstep(12, 27, railDist));
        if (beyond >= width) continue;
        const verge = 1 - smoothstep(0, width, beyond);
        const edge = side * Math.min(Math.abs(lat), half);
        const crossfall = homeForestCrossfall(s, lat) - homeForestCrossfall(s, edge);
        const roadY = this.centerY(hit.sample, hit.along) + road.detail(s, edge, zone) - 0.015
          + crossfall * smoothstep(45, 66, s);
        const blend = verge * smoothstep(37, 45, s) * (1 - forestJoin(s, village));
        relief[j * FOREST_STRIDE + i] = (roadY - this.terrainAt(x, z)) * blend;
      }
    }
  }

  /** Height added to the coarse terrain by the rendered home-forest triangles. */
  homeForestReliefAt(x: number, z: number): number {
    const gx = (x - this.minX) / this.step, gz = (z - this.minZ) / this.step;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    const cell = this.homeForestCells.get(iz * this.nx + ix);
    if (!cell || cell.ix !== ix || cell.iz !== iz) return 0;
    const lx = (gx - ix) * STREET_DIVISIONS, lz = (gz - iz) * STREET_DIVISIONS;
    const i = Math.floor(lx), j = Math.floor(lz), u = lx - i, v = lz - j;
    const k = j * FOREST_STRIDE + i, r = cell.relief;
    if (u + v <= 1) return r[k] + (r[k + 1] - r[k]) * u + (r[k + FOREST_STRIDE] - r[k]) * v;
    return r[k + FOREST_STRIDE + 1] + (r[k + FOREST_STRIDE] - r[k + FOREST_STRIDE + 1]) * (1 - u)
      + (r[k + 1] - r[k + FOREST_STRIDE + 1]) * (1 - v);
  }

  private buildField(): void {
    const c = this.fCell;
    this.fNx = Math.ceil((this.nx * this.step) / c) + 1;
    this.fNz = Math.ceil((this.nz * this.step) / c) + 1;
    const n = this.fNx * this.fNz;
    this.fDist = new Float32Array(n).fill(1e9);
    this.fS = new Float32Array(n);
    this.fRoad = new Uint8Array(n);
    const R = FIELD_R, rc = Math.ceil(R / c);
    this.roads.forEach((road, ri) => {
      for (let i = 0; i < road.samples.length; i += 3) {
        const p = road.samples[i];
        const cx = Math.floor((p.x - this.minX) / c), cz = Math.floor((p.z - this.minZ) / c);
        for (let iz = Math.max(0, cz - rc); iz <= Math.min(this.fNz - 1, cz + rc); iz++) {
          for (let ix = Math.max(0, cx - rc); ix <= Math.min(this.fNx - 1, cx + rc); ix++) {
            const x = this.minX + (ix + 0.5) * c, z = this.minZ + (iz + 0.5) * c;
            const d = Math.hypot(x - p.x, z - p.z);
            const k = iz * this.fNx + ix;
            if (d < this.fDist[k]) { this.fDist[k] = d; this.fS[k] = p.s; this.fRoad[k] = ri; }
          }
        }
      }
    });
  }

  /** Coarse distance to the nearest road (16 m cells) for layout decisions. */
  field(x: number, z: number): { d: number; s: number; road: Road } {
    const ix = clamp(Math.floor((x - this.minX) / this.fCell), 0, this.fNx - 1);
    const iz = clamp(Math.floor((z - this.minZ) / this.fCell), 0, this.fNz - 1);
    const k = iz * this.fNx + ix;
    return { d: this.fDist[k], s: this.fS[k], road: this.roads[this.fRoad[k]] };
  }

  isVillageStreet(road: Road, zone: Zone): boolean {
    return road === this.homeRoad && zone.tag === 'fields';
  }

  query(x: number, z: number, out: GroundInfo): GroundInfo {
    const tH = this.terrainAt(x, z);
    const groundY = tH + this.homeForestReliefAt(x, z);
    out.road = null;
    out.onRoad = false;
    out.puddle = false;
    out.water = 0;
    out.tag = '';
    out.height = groundY;
    out.s = 0;
    out.lat = 0;
    out.half = 0;
    let surf: Surface = groundY < this.waterAt(x, z) - 0.05 ? 'water' : 'grass';
    let forestWet = 0, forestBypass = 0;
    let forestRoad = false;
    let mire = 0, woodlandWet = 0, trailEnd = 1;
    const streetCell = this.urmanlyStreet.cellAt(x, z);
    if (streetCell && this.urmanlyStreet.sample(streetCell, x, z, out, groundY) > 0.53) {
      surf = 'dirt';
      out.onRoad = true;
    }
    const hit = this.nearestRoad(x, z, 12);
    if (hit) {
      const road = hit.sample.road;
      const zone = road.zoneAt(hit.s);
      const forest = road.forestProfileAt(hit.s, zone);
      const side = hit.lat < 0 ? -1 : 1;
      const half = forest ? (side < 0 ? forest.left : forest.right) : zone.width / 2;
      const a = Math.abs(hit.lat);
      out.road = road; out.s = hit.s; out.lat = hit.lat; out.half = half; out.tag = zone.tag;
      if (!this.isVillageStreet(road, zone) || this.urmanlyStreet.cells.size === 0) {
        const cy = this.centerY(hit.sample, hit.along);
        const join = road === this.homeRoad ? forestJoin(hit.s, this.homeMarks.village) : 0;
        const end = woodlandEndFade(road, hit.s);
        const woodland = woodlandVergeWeight(road, hit.s) > 0 || end < 1 || ruralTrackGroundWeight(road, hit.s) > 0;
        if (a <= half) {
          if (!forest && end > 0) {
            const roadY = woodland ? this.woodlandRoadHeight(road, hit.s, hit.lat, zone)
              : cy + road.detail(hit.s, hit.lat, zone) + (road !== this.main ? -0.015 : 0);
            out.height = lerp(roadY, out.height, join);
          }
          surf = road.surfaceAt(hit.s, zone);
          if (forest && forest.weight > 0) {
            forestRoad = true;
            forestWet = homeForestWetAt(forest, hit.lat);
            forestBypass = homeForestBypassAt(forest, hit.lat);
            surf = forestWet > 0.48 ? 'mud' : 'dirt';
          }
          if (road.id === 'hunters-track') {
            mire = hunterMire(hit.s, hit.lat);
            if (mire > 0.45) surf = 'mud';
          }
          if (zone.surface === 'dirt') {
            woodlandWet = woodlandWetness(road, hit.s, hit.lat);
            if (woodlandWet > 0.43) surf = 'mud';
          }
          trailEnd = end;
          out.onRoad = end > 0.45;
          if (!out.onRoad) surf = 'grass';
          const cut = road.puddleCut(hit.s, hit.lat);
          out.puddle = cut < -0.01;
          out.water = Math.max(0, -cut * 0.75 - 0.03);
        } else if (road === this.stub && zone.surface === 'gravel' && zone.tag === 'fields') {
          const weight = kaiynlyVergeWeight(road, Math.min(hit.s, road.length));
          const shoulder = this.kaiynlyShoulderHeight(hit.s, hit.lat, cy, groundY, zone, weight);
          out.height = lerp(shoulder, groundY, smoothstep(0, 1, hit.s - road.length));
          if (!out.onRoad && a <= half + 2.6) surf = 'grass';
        } else if (woodland && a <= half + woodlandShoulderWidth(road, hit.s, side)) {
          out.height = end === 0 ? groundY : this.woodlandRoadHeight(road, hit.s, hit.lat, zone);
          if (!out.onRoad) surf = 'grass';
        } else if (!forest && zone.surface !== 'wood' && a <= half + 2.6) {
          const edge = cy + road.detail(hit.s, side * half, zone);
          const shoulder = smoothstep(half, half + 2.6, a);
          out.height = lerp(edge, out.height, lerp(shoulder, 1, join));
          if (!out.onRoad) surf = 'grass';
        }
      }
      out.height = this.sharedJunctionHeight(x, z, out.height, hit);
    }
    if (surf === 'grass' && this.farmyardContains?.(x, z)) surf = 'gravel';
    let onPad = false;
    for (const pad of this.pads) {
      if (!pad.surface) continue;
      const dx = x - pad.x, dz = z - pad.z;
      if (dx * dx + dz * dz > pad.r * pad.r) continue;
      const lx = dx * pad.c - dz * pad.s, lz = dx * pad.s + dz * pad.c;
      if (Math.abs(lx) <= pad.hw && Math.abs(lz) <= pad.hd) {
        out.height = pad.y + pad.grade.x * lx + pad.grade.z * lz;
        surf = pad.surface;
        forestRoad = false;
        mire = 0;
        woodlandWet = 0;
        trailEnd = 1;
        onPad = true;
      }
    }
    if (this.railSupportAt) {
      out.height = this.railSupportAt(x, z, tH, out.height, out.onRoad && !onPad);
    }
    const p = SURF[surf];
    out.surface = surf;
    out.mu = p.mu;
    out.crr = p.crr;
    out.rough = p.rough;
    if (trailEnd < 1) {
      out.crr = lerp(SURF.grass.crr, SURF.dirt.crr, trailEnd);
      out.mu = lerp(SURF.grass.mu, SURF.dirt.mu, trailEnd);
      out.rough = lerp(SURF.grass.rough, SURF.dirt.rough, trailEnd);
    } else if (forestRoad) {
      const firmDrag = lerp(SURF.dirt.crr, 0.034, forestBypass);
      out.crr = lerp(firmDrag, SURF.mud.crr, forestWet) + 0.10 * forestWet ** 2 * (this.thaw ? 1.45 : 1);
      out.mu = lerp(lerp(SURF.dirt.mu, 0.66, forestBypass), SURF.mud.mu - 0.03, forestWet);
      out.rough = lerp(lerp(SURF.dirt.rough, 0.34, forestBypass), SURF.mud.rough, forestWet);
    } else if (mire > 0) {
      out.crr = lerp(SURF.dirt.crr, 0.29, mire) + (this.thaw ? 0.04 * mire ** 2 : 0);
      out.mu = lerp(SURF.dirt.mu, 0.49, mire);
      out.rough = lerp(SURF.dirt.rough, SURF.mud.rough, mire);
      if (surf === 'dirt') out.crr = lerp(out.crr, SURF.dirt.crr, this.snow);
    } else if (woodlandWet > 0) {
      const clay = 0.085 + 0.07 * (out.road?.bogAt(out.s) ?? 0);
      out.crr = lerp(SURF.dirt.crr, SURF.mud.crr, woodlandWet) + clay * woodlandWet ** 2 * (this.thaw ? 1.35 : 1);
      out.mu = lerp(SURF.dirt.mu, 0.49, woodlandWet);
      out.rough = lerp(SURF.dirt.rough, SURF.mud.rough, woodlandWet);
      if (surf === 'dirt') out.crr = lerp(out.crr, SURF.dirt.crr, this.snow);
    } else if (surf === 'mud' && out.road) {
      const zone = out.road.zoneAt(out.s);
      // the deep holes of the mud section suck harder than 1st gear in high range can
      // pull (~7 kN): rush them or engage the low range. Roadside bogs stay milder.
      const core = zone.surface === 'mud';
      const deep = core ? out.road.deepMud(out.s) : out.road.bogAt(out.s) * 0.7;
      out.crr += deep * (core ? 0.25 : 0.12) * (this.thaw ? 1.45 : 1);
      out.mu -= deep * 0.03;
    }
    // the thaw: dirt roads are porridge
    if (this.thaw && surf === 'dirt') { out.mu *= 0.86; out.crr *= 1.35; }
    if (this.snow > 0.02) {
      const k = this.snow;
      // packed snow over ice on the asphalt; loose snow on gravel and dirt; the lowland's mud frozen hard
      if (surf === 'asphalt') out.mu *= 1 - 0.4 * k;
      else if (surf === 'gravel' || surf === 'dirt' || surf === 'wood') out.mu *= 1 - 0.26 * k;
      else if (surf === 'mud') { out.mu = lerp(out.mu, SURF.dirt.mu * 0.72, k); out.crr = lerp(out.crr, SURF.dirt.crr * 1.3, k); out.rough = lerp(out.rough, SURF.dirt.rough, k); }
      else if (surf === 'grass') { out.mu *= 1 - 0.2 * k; out.crr += 0.03 * k; }
      // in hard frost the river and the lake carry the van: smooth ice
      else if (surf === 'water' && k > 0.75) { out.mu = 0.16; out.crr = 0.02; out.rough = 0.05; out.surface = 'grass'; out.height = Math.max(out.height, this.waterAt(x, z) + 0.02); }
      out.water *= 1 - k;
      if (k > 0.5) out.puddle = false;
    }
    // soaked ground: slicker clay, softer ruts; asphalt only loses a little
    if (this.wet > 0) {
      const w = this.wet;
      // Wet turf loses grip, but the root mat does not churn up like a muddy rut.
      if (surf === 'grass') { out.mu *= 1 - 0.14 * w; out.crr += 0.01 * w; }
      else if (surf === 'dirt' || surf === 'mud') { out.mu *= 1 - 0.14 * w; out.crr += (surf === 'dirt' ? 0.012 : 0.02) * w; }
      else if (surf === 'gravel') out.mu *= 1 - 0.06 * w;
      else if (surf === 'asphalt') out.mu *= 1 - 0.08 * w;
    }
    if (out.puddle) out.crr += 0.03;
    return out;
  }

  height(x: number, z: number): number {
    return this.query(x, z, scratch).height;
  }
}

const scratch = newGround();
