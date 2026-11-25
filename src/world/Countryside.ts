import * as THREE from 'three';
import { damp, mulberry32 } from '../core/math';
import type { Animal } from './Animals';
import type { Effects } from './Effects';
import type { Ground, Road } from './Ground';
import { makeMan, makePerson, type Person } from './People';
import type { Collider } from './Props';
import { buildVehicle, rollWheels, type VehicleModel } from './Vehicles';
import type { World } from './World';
import type { HerdSave } from '../game/Autosave';

/**
 * The life of the district around the road, by the calendar and the weather (docs/design.md,
 * «Деревня живёт»): old women on the benches by the gates, the Sosnovka herd going out to pasture,
 * a tractor ploughing, combines far off on the stubble with a lorry waiting at the edge,
 * fishermen on the ice of the lake, Sabantuy on its Saturday in June. Nothing here asks anything of
 * the driver; it is there, or it isn't, as the season has it.
 */

/** The pelvis over a bench's feet, as for the driver (Passenger.ts). */
const SEAT_HIPS_Y = 0.465;
function sit(p: Person): Person {
  p.human.seat(SEAT_HIPS_Y);
  return p;
}

/** (month 0…11, day) within [from, to], inclusive, the year round. */
const within = (m: number, d: number, from: [number, number], to: [number, number]) => {
  const k = m * 32 + d, a = from[0] * 32 + from[1], b = to[0] * 32 + to[1];
  return a <= b ? k >= a && k <= b : k >= a || k <= b;
};

export interface CountryEnv { phase: 'morning' | 'day' | 'evening' | 'night'; rain: number; dark: number; snow: number }

type Point = { x: number; z: number };
type Observer = Point & { speed: number; yaw?: number };
interface Conversation { people: Person[]; rot: number; time: number }
interface Gate { at: THREE.Vector3; s: number; side: number }
interface Yard { gate: THREE.Vector3; inside: THREE.Vector3; home: THREE.Vector3 }
interface VergeStep { point: THREE.Vector3; prev: VergeStep | null; cost: number }

const HERD_PACE = 0.86;
const HERD_SPACING = 6;
const COW_CLEARANCE = 1.15;
const OFF_MAP = 1e9;

/** A route measured in metres, shared by animals travelling at the same pace. */
class HerdTrack {
  readonly length: number;
  private readonly ends: number[] = [0];

  constructor(readonly points: THREE.Vector3[]) {
    for (let i = 1; i < points.length; i++) this.ends.push(this.ends[i - 1] + points[i - 1].distanceTo(points[i]));
    this.length = this.ends[this.ends.length - 1];
  }

  at(distance: number, out: THREE.Vector3): THREE.Vector3 {
    if (distance <= 0) return out.copy(this.points[0]);
    if (distance >= this.length) return out.copy(this.points[this.points.length - 1]);
    let lo = 1, hi = this.ends.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.ends[mid] < distance) lo = mid + 1;
      else hi = mid;
    }
    return out.lerpVectors(this.points[lo - 1], this.points[lo], (distance - this.ends[lo - 1]) / (this.ends[lo] - this.ends[lo - 1]));
  }
}

interface Walker {
  track: HerdTrack;
  delay: number;
  pauses?: { at: number; length: number }[];
}

function walkerDistance(walker: Walker, progress: number): number {
  let metres = progress - walker.delay;
  for (const pause of walker.pauses ?? []) metres -= THREE.MathUtils.clamp(metres - pause.at, 0, pause.length);
  return metres;
}

interface Trip {
  tracks: Walker[];
  length: number;
}

interface Herd {
  cows: Animal[];
  keeper: Person;
  keeperCol: Collider;
  keeperDown: number;
  morning: Trip;
  evening: Trip;
  grazing: THREE.Vector3[];
  next: THREE.Vector3[];
  stage: 'unplaced' | 'home' | 'out' | 'meadow' | 'in' | 'returned';
  progress: number;
  grazeTime: number;
  gathering: boolean;
}

function colliderDistance(x: number, z: number, c: Collider): number {
  const dx = x - c.x, dz = z - c.z;
  if (!c.box) return Math.hypot(dx, dz) - c.r;
  const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  const lx = Math.abs(dx * cs - dz * sn) - c.hw, lz = Math.abs(dx * sn + dz * cs) - c.hd;
  return Math.hypot(Math.max(0, lx), Math.max(0, lz)) + Math.min(0, Math.max(lx, lz));
}

/** A machine working a field: up one furrow, over, and back down the next. */
interface Machine {
  group: THREE.Group;
  model?: VehicleModel;
  /** The field's first furrow, end to end, and the step across to the next. */
  a: THREE.Vector3; b: THREE.Vector3; step: THREE.Vector3;
  passes: number;
  pass: number;
  t: number;
  speed: number;
  yaw: number;
  dust: string;
  puffT: number;
  /** Seconds left of the turn at a headland. */
  turn: number;
}

export class Countryside {
  private sitters: { p: Person; waved: boolean }[] = [];
  private sittersOut = true;
  private conversations: Conversation[] = [];
  private conversationsOut = false;
  private readonly wrist = new THREE.Vector3();
  private readonly elbow = new THREE.Vector3(1, -1, 0);
  /** Where the fields were found (for tests). */
  readonly found: string[] = [];
  private fishers: THREE.Object3D[] = [];
  private tractor: Machine | null = null;
  private combines: Machine[] = [];
  private lorry: THREE.Group | null = null;
  private maidan: THREE.Group | null = null;
  private crowd: Person[] = [];
  private herd: Herd | null = null;
  private herdDate = -1;
  private herdObserver: Point | undefined;
  private pendingHerdPhase?: CountryEnv['phase'];
  private benchSeason = false;
  private grazing = false;
  private pastureSnowedIn = false;
  private plough = false;
  private harvest = false;
  private ice = false;
  private sabantuy = false;
  constructor(private world: World, private ground: Ground, private fx: Effects) {
    const r = mulberry32(4242);
    this.buildSitters(r);
    this.buildConversations(mulberry32(199806));
    this.buildMachines();
    this.buildHerd();
    this.buildIce(r);
    this.buildSabantuy(r);
  }

  // ------------------------------------------------------------ the calendar

  /** A new day: what the season has out today. */
  setDay(m: number, d: number): void {
    this.benchSeason = within(m, d, [3, 20], [9, 31]);
    this.grazing = within(m, d, [3, 25], [9, 31]);
    this.plough = within(m, d, [8, 10], [10, 8]) || within(m, d, [3, 15], [4, 31]);
    this.harvest = within(m, d, [7, 1], [9, 12]);
    this.ice = within(m, d, [11, 1], [2, 10]);
    // the second Saturday of June (13 June 1998): the maidan in Sosnovka for the day
    this.sabantuy = m === 5 && d >= 12 && d <= 14;
    this.world.setGrazing(this.grazing);
    this.pastureSnowedIn = false;
    if (this.tractor) this.tractor.group.visible = this.plough;
    for (const c of this.combines) c.group.visible = this.harvest;
    if (this.lorry) this.lorry.visible = this.harvest;
    for (const f of this.fishers) f.visible = this.ice;
    if (this.world.lakeFisher) this.world.setAway(this.world.lakeFisher, this.ice);
    if (this.maidan) this.maidan.visible = this.sabantuy;
    for (const p of this.crowd) this.world.setAway(p, !this.sabantuy);
    const h = this.herd;
    if (h && this.herdDate !== m * 32 + d) {
      this.herdDate = m * 32 + d;
      this.pendingHerdPhase = undefined;
      h.stage = 'unplaced';
      h.keeperDown = 0;
      h.keeperCol.x = h.keeperCol.z = OFF_MAP;
      this.world.setAway(h.keeper, true);
    }
  }

  // ------------------------------------------------------------ building

  private person(p: Person): Person {
    this.world.group.add(p.group);
    this.world.people.push(p);
    return p;
  }

  /** Fixed seats around town and the roadside sellers. */
  private buildSitters(r: () => number): void {
    const coats = ['#6a4a5a', '#4a5a6a', '#5a5a3a', '#7a5a4a', '#4a4a5a', '#6a3a3a'];
    const scarves = ['#c8452e', '#e0c050', '#3a6a8a', '#e8e0d0', '#8a3a6a', '#4a8a5a'];
    // the fixed seats (World.townSeats): the old women at the panel blocks' entrances and the seed
    // seller, the domino players in the yard, the roadside sellers in the villages
    const shirts = ['#5a5a4a', '#4a5a6a', '#6a5a4a', '#3a4a3a', '#7a7a6a'];
    for (const t of this.world.townSeats) {
      const p = sit(t.who === 'man'
        ? makeMan(shirts[Math.floor(r() * shirts.length)], r() < 0.5 ? '#2e2a30' : '#3a3a32', r() < 0.6 ? '#8e8880' : '#3a2e26')
        : makePerson(coats[Math.floor(r() * coats.length)], scarves[Math.floor(r() * scarves.length)], r() < 0.4, 'dress'));
      p.group.position.set(t.at.x, t.at.y, t.at.z);
      p.group.rotation.y = t.at.rot;
      this.person(p);
      this.world.nearOnly(p);
      this.sitters.push({ p, waved: false });
    }
  }

  private buildConversations(r: () => number): void {
    const g = this.ground, m = g.marks, b = g.branch;
    const villages: [Road, number, number][] = [
      [g.main, m.sosStart, m.sosEnd], [g.main, m.zarStart, m.zarEnd],
      [g.stub, b.kaiStart, b.end], [g.homeRoad, g.homeMarks.village, g.homeRoad.length],
    ];
    const coats = ['#6a4a5a', '#4a5a6a', '#5a5a3a', '#7a5a4a', '#4a4a5a', '#6a3a3a'];
    const scarves = ['#b55242', '#c8a460', '#537283', '#d4c9b0', '#865e7e', '#638362'];
    const story = this.world.stops.map(s => s.pos);
    for (const [road, start, end] of villages) {
      const benches = this.world.benches.filter(p => {
        const at = g.nearestRoad(p.x, p.z, 14);
        return at?.sample.road === road && at.s >= start && at.s <= end
          && story.every(s => Math.hypot(s.x - p.x, s.z - p.z) > 30);
      });
      if (!benches.length) continue;
      const first = Math.floor(r() * benches.length);
      const second = (first + Math.floor(benches.length / 2)) % benches.length;
      for (const i of new Set([first, second])) {
        const seat = benches[i];
        const people = (r() < 0.45 ? [-0.60, 0, 0.60] : [-0.44, 0.44]).map(lx => {
          const p = sit(makePerson(coats[Math.floor(r() * coats.length)], scarves[Math.floor(r() * scarves.length)], r() < 0.5));
          p.group.position.set(seat.x + lx * Math.cos(seat.rot), seat.y, seat.z - lx * Math.sin(seat.rot));
          p.group.rotation.y = seat.rot - Math.sign(lx) * 0.53;
          this.person(p);
          this.world.nearOnly(p, 150);
          this.world.setAway(p, true);
          return p;
        });
        this.conversations.push({ people, rot: seat.rot, time: r() * people.length * 5 });
      }
    }
  }

  /** A strip of ploughland or stubble parallel to the road, clear of roads, for a machine to work. */
  private findField(kind: 'plough' | 'stubble', lat: [number, number], s: [number, number], len: number, open = true): { a: THREE.Vector3; b: THREE.Vector3; step: THREE.Vector3 } | null {
    const g = this.ground;
    // along the main road first (within `s`), then the farm roads and the branch, end to end
    const runs: [Road, number, number][] = [[g.main, s[0], s[1]], ...g.roads.filter((rd) => rd !== g.main && rd !== g.homeRoad).map((rd): [Road, number, number] => [rd, 40, rd.length - 40])];
    for (const [main, s0, s1] of runs) for (let sAt = s0; sAt < s1; sAt += 40) {
      // seen from the road outside a village: the houses do not stand between (the terrain is checked below)
      if (open && main === g.main && this.world.hamlets.some(([h0, h1]) => sAt > h0 - 25 && sAt < h1 + 25)) continue;
      const f = main.frame(sAt);
      for (const side of [1, -1]) {
        for (let l = lat[0]; l <= lat[1]; l += 20) {
          const cx = f.x + f.rx * l * side, cz = f.z + f.rz * l * side;
          // most of the strip must be that field (a corner of meadow is fine), none of it on a road
          let hits = 0, road = false;
          for (let k = -2; k <= 2; k++) for (const w of [0, 18 * side]) {
            const x = cx + f.tx * (k * len / 4) + f.rx * w, z = cz + f.tz * (k * len / 4) + f.rz * w;
            if (this.world.fieldKind(x, z) === kind) hits++;
            if (g.nearestRoad(x, z, 25)) road = true;
          }
          if (road || hits < 7) continue;
          // and in sight from the cab: no rise between the road and the machine
          const h0 = g.terrainAt(f.x, f.z) + 2, h1 = g.terrainAt(cx, cz) + 3;
          let seen = true;
          for (let t = 0.1; t < 0.95 && seen; t += 0.1) {
            const x = f.x + (cx - f.x) * t, z = f.z + (cz - f.z) * t;
            if (g.terrainAt(x, z) > h0 + (h1 - h0) * t) seen = false;
          }
          if (!seen) continue;
          if (!open) this.found.push('(near a village)');
          const a = new THREE.Vector3(cx - f.tx * len / 2, 0, cz - f.tz * len / 2);
          const b = new THREE.Vector3(cx + f.tx * len / 2, 0, cz + f.tz * len / 2);
          // each next furrow a little further from the road
          const step = new THREE.Vector3(f.rx * side, 0, f.rz * side).multiplyScalar(kind === 'plough' ? 3.2 : 6);
          this.found.push(`${kind}@${main.id}:${Math.round(sAt)}:${l * side}`);
          return { a, b, step };
        }
      }
    }
    return null;
  }

  private machine(group: THREE.Group, at: { a: THREE.Vector3; b: THREE.Vector3; step: THREE.Vector3 }, speed: number, dust: string, passes: number, phase = 0, model?: VehicleModel): Machine {
    this.world.group.add(group);
    group.visible = false;
    return { group, model, ...at, passes, pass: 0, t: phase, speed, yaw: 0, dust, puffT: 0, turn: 0 };
  }

  private buildMachines(): void {
    const m = this.ground.marks;
    // the tractor on the ploughland between the town and the forest
    const pl = this.findField('plough', [60, 150], [m.town + 300, m.sosStart - 100], 110)
      ?? this.findField('plough', [60, 180], [m.sosEnd + 100, m.zarStart - 100], 110)
      ?? this.findField('plough', [60, 200], [m.town + 200, m.zarEnd - 100], 110, false);
    if (pl) {
      const t = buildVehicle('tractor', '#3a6aa8', 5);
      if (t.lights) t.lights.visible = false;
      this.tractor = this.machine(t.group, pl, 2.2, '#6e5642', 7, 0, t);
    }
    // two combines on the stubble, well off the road, and the lorry for the grain at the field's edge
    const st = this.findField('stubble', [120, 340], [m.town + 200, m.zarEnd - 100], 150)
      ?? this.findField('stubble', [120, 340], [m.town + 200, m.zarEnd - 100], 150, false);
    if (st) {
      this.combines.push(this.machine(combine(), st, 1.6, '#c8b88a', 6, 0));
      const st2 = { a: st.a.clone().addScaledVector(st.step, 4), b: st.b.clone().addScaledVector(st.step, 4), step: st.step };
      this.combines.push(this.machine(combine(), st2, 1.6, '#c8b88a', 6, 0.45));
      const lorry = buildVehicle('gaz53', '#4a6a4a', 2);
      if (lorry.lights) lorry.lights.visible = false;
      const e = st.a.clone().addScaledVector(st.step, -1.4);
      lorry.group.position.set(e.x, this.ground.terrainAt(e.x, e.z), e.z);
      lorry.group.rotation.y = Math.atan2(st.b.x - st.a.x, st.b.z - st.a.z);
      lorry.group.visible = false;
      this.world.group.add(lorry.group);
      this.lorry = lorry.group;
    }
  }

  private buildHerd(): void {
    const layout = this.herdLayout();
    if (!layout) return;
    const { yards, streets, meadow, grazing, keeperYard, keeperMeadow } = layout;
    const outward = yards.map((yard, i) => {
      const street = [...streets[i]].reverse();
      const toMeadow = new HerdTrack([yard.home, yard.inside, yard.gate, ...street, meadow]);
      return { track: new HerdTrack([...toMeadow.points, grazing[i]]), rally: toMeadow.length };
    });
    const first = Math.max(...outward.map(({ rally }, i) => rally + i * HERD_SPACING));
    const morning: Walker[] = outward.map(({ track, rally }, i) => ({ track, delay: first - rally - i * HERD_SPACING }));
    const returning = outward.map(({ track }) => new HerdTrack([...track.points].reverse()));
    const evening = returning.map((track, i) => ({ track, delay: Math.max(0, i * HERD_SPACING + grazing[0].distanceTo(meadow) - grazing[i].distanceTo(meadow)) }));

    // Start behind the first cow, then wait before each opening to let its cow join ahead.
    const last = yards.length - 1;
    const firstStep = keeperYard.distanceTo(yards[last].home);
    const pauses = streets.slice(0, -1).reverse().map(street => ({
      at: firstStep + outward[last].rally - new HerdTrack(street).length - street[0].distanceTo(meadow) - 2.8,
      length: HERD_SPACING,
    }));
    morning.push({
      track: new HerdTrack([keeperYard, ...morning[last].track.points.slice(0, -1), ...keeperMeadow]),
      delay: morning[last].delay + Math.max(0, 3.3 - firstStep),
      pauses,
    });
    // After the last cow peels off on the way home, the stockman stops by its gate.
    const keeperRest = keeperMeadow[keeperMeadow.length - 1];
    evening.push({
      track: new HerdTrack([keeperRest, ...returning[last].points.slice(0, -3)]),
      delay: evening[last].delay + Math.max(0, 3.3 - keeperRest.distanceTo(grazing[last])),
    });

    const trip = (tracks: Walker[]): Trip => ({
      tracks,
      length: Math.max(...tracks.map(({ track, delay, pauses }) => track.length + delay + (pauses?.reduce((sum, p) => sum + p.length, 0) ?? 0))),
    });
    const cows = yards.map(({ home }) => {
      const c = this.world.spawnAnimal('cow', home.x, home.z, 0);
      c.joinHerd();
      return c;
    });
    const keeper = this.person(makeMan('#57634b', '#343a3f', '#564732'));
    this.world.nearOnly(keeper, 170);
    this.world.setAway(keeper, true);
    const keeperCol: Collider = { x: OFF_MAP, z: OFF_MAP, r: 0.4, hw: 0, hd: 0, rot: 0, box: false, mass: 80, soft: true };
    const herd: Herd = {
      cows, keeper, keeperCol, keeperDown: 0, morning: trip(morning), evening: trip(evening),
      grazing, stage: 'unplaced', progress: 0, grazeTime: 0, gathering: false,
      next: morning.map(() => new THREE.Vector3()),
    };
    keeperCol.hit = (_nx, _nz, _impulse, speed) => {
      if (speed < 2.2 || herd.keeperDown > 0) return;
      herd.keeperDown = 15;
      keeperCol.x = keeperCol.z = OFF_MAP;
      keeper.human.play('Death', { once: true, fade: 0.15 });
      this.world.villagers.onHit?.(speed);
    };
    this.world.colliders.dynamic.push(keeperCol);
    this.herd = herd;
  }

  /** Reserve a continuous path on one verge and four real openings off it. */
  private herdLayout(): {
    yards: Yard[]; streets: THREE.Vector3[][]; meadow: THREE.Vector3; grazing: THREE.Vector3[];
    keeperYard: THREE.Vector3; keeperMeadow: THREE.Vector3[];
  } | null {
    const g = this.ground, road = g.main, { sosStart, sosEnd } = g.marks;
    const dynamic = new Set(this.world.colliders.dynamic);
    const open = (p: Point, radius: number) => {
      const near = g.nearestRoad(p.x, p.z, 12);
      if (near && Math.abs(near.lat) < near.sample.road.zoneAt(near.s).width / 2 + radius + 0.25) return false;
      return this.world.colliders.query(p.x, p.z, radius).every(c => dynamic.has(c) || colliderDistance(p.x, p.z, c) >= radius);
    };
    const clear = (a: THREE.Vector3, b: THREE.Vector3, radius = COW_CLEARANCE) => {
      const n = Math.max(1, Math.ceil(a.distanceTo(b) / 0.45));
      const p = new THREE.Vector3();
      for (let i = 0; i <= n; i++) if (!open(p.lerpVectors(a, b, i / n), radius)) return false;
      return true;
    };
    const gates: Gate[] = this.world.sosGates.map(p => {
      const s0 = road.nearestS(p.x, p.z), f = road.frame(s0);
      const x = p.x - f.x, z = p.z - f.z;
      return { at: new THREE.Vector3(p.x, 0, p.z), s: s0 + x * f.tx + z * f.tz, side: Math.sign(x * f.rx + z * f.rz) };
    });
    const along = (s: number, lat: number) => {
      const f = road.frame(s);
      return new THREE.Vector3(f.x + f.rx * lat, 0, f.z + f.rz * lat);
    };
    const exits = [sosStart, sosEnd].flatMap(exit => [-1, 1].map(side => {
      const dir = exit === sosStart ? 1 : -1;
      const candidates = gates.filter(gate => gate.side === side && (gate.s - exit) * dir > 0)
        .sort((a, b) => (a.s - b.s) * dir);
      return { exit, side, dir, candidates, span: Math.abs((candidates[3]?.s ?? Infinity) - exit) };
    })).sort((a, b) => a.span - b.span);

    for (const { exit, side, dir, candidates } of exits) {
      if (candidates.length < 4) continue;
      for (const outside of [12, 22, 34]) {
        const entry = exit - dir * outside;
        const f = road.frame(entry);
        const outward = new THREE.Vector3(side * f.rx, 0, side * f.rz);
        const cross = new THREE.Vector3(f.tx, 0, f.tz);
        for (const margin of [2.2, 2.65, 3.15, 1.65]) {
          const verge = (s: number) => along(s, side * (road.zoneAt(s).width / 2 + margin));
          const start = verge(entry);
          const meadow = start.clone().addScaledVector(outward, 14);
          const grazing = [0, 1, 2, 3].map(i => meadow.clone().addScaledVector(outward, 5.5 + i * 4));
          const tail = grazing[3];
          if (!clear(start, tail) || grazing.some(p => !open(p, COW_CLEARANCE + 1.45) || g.nearestRoad(p.x, p.z, 12) || this.world.fieldKind(p.x, p.z))) continue;
          const rest = tail.clone().addScaledVector(outward, 3.3);
          const keeperMeadow = [1, -1].map(sign => {
            const turn = meadow.clone().addScaledVector(cross, sign * 3.5);
            const end = rest.clone().addScaledVector(cross, sign * 3.5);
            return [meadow, turn, end, rest];
          }).find(points => points.slice(1).every((p, i) => clear(points[i], p, 0.45)) && clear(rest, tail, 0.45));
          if (!keeperMeadow) continue;
          const yards: Yard[] = [], streets: THREE.Vector3[][] = [];
          const street = [start];
          let s = entry;
          let keeperYard: THREE.Vector3 | undefined;
          for (const gate of candidates) {
            const vergeSteps = this.herdVerge(street[street.length - 1], s, gate.s, side, along, clear);
            if (!vergeSteps.length) break;
            let endpoint = vergeSteps[0], yard: Yard | null = null;
            for (const step of vergeSteps) {
              yard = this.herdYard(gate, step.point, clear);
              if (yard) { endpoint = step; break; }
            }
            const steps = [];
            for (let step = endpoint; step.prev; step = step.prev) steps.push(step.point);
            street.push(...steps.reverse());
            s = gate.s;
            if (!yard) continue;
            if (yards.length === 3) {
              const frame = road.frame(gate.s);
              keeperYard = [1, -1].map(sign => yard.home.clone().addScaledVector(new THREE.Vector3(frame.tx, 0, frame.tz), sign * 2.6))
                .find(p => clear(yard.home, p, 0.45));
              if (!keeperYard) continue;
            }
            yards.push(yard);
            streets.push([...street]);
            if (yards.length === 4 && keeperYard) return { yards, streets, meadow, grazing, keeperYard, keeperMeadow: keeperMeadow.slice(1) };
          }
        }
      }
    }
    return null;
  }

  /** Try several offsets at each station so the verge can wind past wells and signposts. */
  private herdVerge(start: THREE.Vector3, from: number, to: number, side: number,
    along: (s: number, lat: number) => THREE.Vector3, clear: (a: THREE.Vector3, b: THREE.Vector3) => boolean): VergeStep[] {
    const road = this.ground.main;
    const count = Math.max(1, Math.ceil(Math.abs(to - from) / 1.8));
    let previous: VergeStep[] = [{ point: start, prev: null, cost: 0 }];
    for (let i = 1; i <= count && previous.length; i++) {
      const s = THREE.MathUtils.lerp(from, to, i / count);
      const half = road.zoneAt(s).width / 2;
      const next: VergeStep[] = [];
      for (const margin of [1.55, 1.9, 2.25, 2.65, 3.05, 3.45, 3.85, 4.25, 4.65, 5.05]) {
        const point = along(s, side * (half + margin));
        let best: VergeStep | undefined;
        for (const prev of previous) {
          const cost = prev.cost + point.distanceTo(prev.point) + Math.abs(margin - 2.8) * 0.11;
          if ((!best || cost < best.cost) && clear(prev.point, point)) best = { point, prev, cost };
        }
        if (best) next.push(best);
      }
      previous = next;
    }
    return previous.sort((a, b) => a.cost - b.cost);
  }

  private herdYard(gate: Gate, street: THREE.Vector3, clear: (a: THREE.Vector3, b: THREE.Vector3) => boolean): Yard | null {
    const f = this.ground.main.frame(gate.s);
    const outward = new THREE.Vector3(gate.side * f.rx, 0, gate.side * f.rz);
    const along = new THREE.Vector3(f.tx, 0, f.tz);
    const inside = gate.at.clone().addScaledVector(outward, 1.65);
    if (!clear(street, gate.at) || !clear(gate.at, inside)) return null;
    for (const offset of [0, 2.1, -2.1, 3.2, -3.2]) {
      const home = inside.clone().addScaledVector(outward, 1.2).addScaledVector(along, offset);
      if (clear(inside, home)) return { gate: gate.at, inside, home };
    }
    return null;
  }

  /** Three fishermen on the lake ice, each on his box over a hole. */
  private buildIce(r: () => number): void {
    const L = this.ground.lake;
    for (let i = 0; i < 3; i++) {
      const a = 0.6 + i * 0.7 + r() * 0.3, rad = L.r * (0.45 + r() * 0.3);
      const x = L.x + Math.cos(a) * rad, z = L.z + Math.sin(a) * rad;
      const g = new THREE.Group();
      g.position.set(x, L.y + 0.02, z);
      g.rotation.y = r() * 6.28;
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.42, 0.32), new THREE.MeshLambertMaterial({ color: '#6a5a3a' }));
      box.position.y = 0.21;
      g.add(box);
      const hole = new THREE.Mesh(new THREE.CircleGeometry(0.12, 8), new THREE.MeshBasicMaterial({ color: '#1a2228' }));
      hole.rotation.x = -Math.PI / 2;
      hole.position.set(0, 0.01, 0.6);
      g.add(hole);
      const man = sit(makeMan(['#3a3a40', '#4a3a2a', '#2a3a2a'][i], '#2a2a2a', '#5a4a3a'));
      g.add(man.group);
      this.world.people.push(man);
      g.visible = false;
      this.world.group.add(g);
      this.fishers.push(g);
    }
  }

  /** Sabantuy in Sosnovka: the greased pole with the prize at the top, flags on strings, people round it. */
  private buildSabantuy(r: () => number): void {
    const g = this.ground, m = g.marks, main = g.main;
    const s = m.sosStop + 95;
    const half = main.zoneAt(s).width / 2;
    const f = main.frame(s);
    const c = new THREE.Vector3(f.x - f.rx * (half + 22), 0, f.z - f.rz * (half + 22));
    c.y = g.terrainAt(c.x, c.z);
    const grp = new THREE.Group();
    grp.position.copy(c);
    const lam = (col: string) => new THREE.MeshLambertMaterial({ color: col });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.13, 9, 6), lam('#c8b890'));
    pole.position.y = 4.5;
    grp.add(pole);
    const prize = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.4, 0.4), lam('#8a6a3a'));
    prize.position.y = 9.1;
    grp.add(prize);
    // strings of little flags from the top down to four stakes
    const colors = ['#c8302a', '#2a6ab0', '#e8c020', '#3a9a4a', '#f0f0e8'];
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2 + 0.4, R = 9;
      const end = new THREE.Vector3(Math.cos(a) * R, 1.2, Math.sin(a) * R), top = new THREE.Vector3(0, 8.6, 0);
      for (let i = 1; i < 9; i++) {
        const p = top.clone().lerp(end, i / 9);
        p.y -= Math.sin((i / 9) * Math.PI) * 0.6;
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.36), new THREE.MeshLambertMaterial({ color: colors[(i + k) % colors.length], side: THREE.DoubleSide }));
        flag.position.copy(p);
        flag.rotation.y = a;
        grp.add(flag);
      }
      const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.3, 4), lam('#5a4632'));
      stake.position.set(end.x, 0.65, end.z);
      grp.add(stake);
    }
    grp.visible = false;
    this.world.group.add(grp);
    this.maidan = grp;
    // people round the pole, faces to it
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + r() * 0.3, R = 4.2 + r() * 2;
      const x = c.x + Math.cos(a) * R, z = c.z + Math.sin(a) * R;
      const p = i % 3 === 0 ? makeMan(['#3a5a8a', '#8a3a2a', '#4a6a3a'][i % 3], '#2e2a30') : makePerson(['#c8452e', '#3a6a9a', '#8a3a6a'][i % 3], ['#e0c050', '#e8e0d0', '#4a8a5a'][i % 3], false, i % 2 ? 'dress' : 'woman');
      p.group.position.set(x, g.terrainAt(x, z), z);
      p.group.rotation.y = Math.atan2(c.x - x, c.z - z);
      this.person(p);
      this.world.setAway(p, true);
      this.crowd.push(p);
    }
  }

  // ------------------------------------------------------------ per frame

  update(dt: number, van: Observer, env: CountryEnv): void {
    this.herdObserver = van;
    // Keep the town sitters' weather and greeting behaviour.
    const out = this.benchSeason && env.rain < 0.12 && env.dark < 0.5 && env.snow < 0.2;
    if (out !== this.sittersOut) { this.sittersOut = out; for (const s of this.sitters) this.world.setAway(s.p, !out); }
    if (out) for (const s of this.sitters) {
      const d = Math.hypot(s.p.group.position.x - van.x, s.p.group.position.z - van.z);
      if (d < 20 && !s.waved) { s.waved = true; s.p.wave = 2.2; }
      else if (d > 60) s.waved = false;
    }
    this.converse(dt, van, this.benchSeason && env.phase === 'evening' && env.rain < 0.03 && env.snow < 0.2);
    if (this.tractor && this.plough) this.work(this.tractor, dt, van, env.rain < 0.2);
    if (this.harvest) for (const c of this.combines) this.work(c, dt, van, env.rain < 0.2);
    if (this.herd && this.grazing) {
      const snowedIn = env.snow > (this.pastureSnowedIn ? 0.2 : 0.4);
      if (snowedIn !== this.pastureSnowedIn) {
        this.pastureSnowedIn = snowedIn;
        for (const cow of this.herd.cows) cow.stabled = snowedIn;
        this.world.setAway(this.herd.keeper, snowedIn);
        if (snowedIn) this.herd.keeperCol.x = this.herd.keeperCol.z = OFF_MAP;
        else this.alignHerd(env.phase, undefined, true);
      }
      if (!snowedIn) this.herdUpdate(dt, van, env.phase);
    }
  }

  private converse(dt: number, observer: Point, out: boolean): void {
    if (out !== this.conversationsOut) {
      this.conversationsOut = out;
      for (const c of this.conversations) for (const p of c.people) this.world.setAway(p, !out);
    }
    if (!out || dt <= 0) return;
    for (const c of this.conversations) {
      c.time = (c.time + dt) % (c.people.length * 5);
      const speaking = Math.floor(c.time / 5), beat = c.time % 5;
      const target = c.people[speaking === 0 ? 1 : 0].group.position;
      for (const [i, p] of c.people.entries()) {
        const at = p.group.position;
        if (!p.group.visible || Math.hypot(at.x - observer.x, at.z - observer.z) > 80) continue;
        const other = i === speaking ? target : c.people[speaking].group.position;
        const turn = Math.atan2(other.x - at.x, other.z - at.z) - c.rot;
        const side = Math.sign(Math.sin(turn));
        const base = p.group.rotation.y - c.rot;
        p.human.look(side * 0.9 - base, Math.sin(c.time * 2 + i) * 0.04);
        if (i === speaking && beat < 1.6) {
          p.human.at('PalmR', this.wrist);
          const rise = Math.sin(Math.PI * beat / 1.6);
          this.wrist.y += 0.15 * rise;
          this.wrist.z += 0.09 * rise;
          p.human.reach('R', this.wrist, this.elbow, 0.65);
        }
      }
    }
  }

  private work(mc: Machine, dt: number, van: { x: number; z: number }, dusty: boolean): void {
    const len = mc.a.distanceTo(mc.b);
    if (mc.turn > 0) mc.turn -= dt;
    else {
      mc.t += (dt * mc.speed) / len;
      if (mc.t >= 1) { mc.t = 0; mc.pass = (mc.pass + 1) % mc.passes; mc.turn = 4; }
    }
    // odd passes come back the other way, one furrow over
    const back = mc.pass % 2 === 1;
    const k = back ? 1 - mc.t : mc.t;
    const x = mc.a.x + (mc.b.x - mc.a.x) * k + mc.step.x * mc.pass, z = mc.a.z + (mc.b.z - mc.a.z) * k + mc.step.z * mc.pass;
    const dirX = (mc.b.x - mc.a.x) * (back ? -1 : 1), dirZ = (mc.b.z - mc.a.z) * (back ? -1 : 1);
    const want = mc.turn > 0 ? Math.atan2(dirX, dirZ) + Math.PI * (mc.turn / 4) : Math.atan2(dirX, dirZ);
    mc.yaw += Math.atan2(Math.sin(want - mc.yaw), Math.cos(want - mc.yaw)) * Math.min(1, dt * 2);
    mc.group.position.set(x, this.ground.terrainAt(x, z), z);
    mc.group.rotation.y = mc.yaw;
    if (mc.model && mc.turn <= 0) rollWheels(mc.model, mc.speed * dt);
    // a trail of dust (or of soil) behind, when the van is near enough to see it
    mc.puffT -= dt;
    if (dusty && mc.turn <= 0 && mc.puffT < 0 && Math.hypot(x - van.x, z - van.z) < 650) {
      mc.puffT = 0.28;
      const hx = Math.sin(mc.yaw), hz = Math.cos(mc.yaw);
      this.fx.puff(x - hx * 3, mc.group.position.y + 1, z - hz * 3, -hx * 0.4, 0.5, -hz * 0.4, 1.6, 6, 3.5, 0.32, mc.dust);
    }
  }

  private herdUpdate(dt: number, van: Observer, phase: CountryEnv['phase']): void {
    const h = this.herd;
    if (!h || !this.grazing || dt <= 0) return;
    if (this.pendingHerdPhase === phase) {
      // A clock change beside the herd must not move it through the fences.
      if (phase === 'morning' && h.stage === 'returned') this.placeHerd(h, phase);
      else if (!this.herdInView(h, van)) this.placeHerd(h, phase);
    }
    if (h.stage === 'unplaced') this.placeHerd(h, phase);
    if (h.keeperDown > 0) {
      h.keeperDown = Math.max(0, h.keeperDown - dt);
      if (h.keeperDown === 0) h.keeper.human.play('Idle', { fade: 0.25 });
    }
    if (h.stage === 'home') {
      // Finish the walk even if daylight or the return shift arrives before the last gate.
      h.stage = 'out';
      h.progress = 0;
    }
    if (h.stage === 'meadow') {
      h.gathering ||= phase === 'evening' || phase === 'night';
      if (!this.grazeHerd(h, dt, van) || !h.gathering) return;
      h.stage = 'in';
      h.progress = 0;
      return;
    }
    if (h.stage === 'out' || h.stage === 'in') {
      const trip = h.stage === 'out' ? h.morning : h.evening;
      if (!this.walkHerd(h, trip, dt, van)) return;
      h.stage = h.stage === 'out' ? 'meadow' : 'returned';
    }
    if (h.stage === 'returned' && phase === 'night' && !this.world.isAway(h.keeper)) {
      this.world.setAway(h.keeper, true);
      h.keeperCol.x = h.keeperCol.z = OFF_MAP;
    }
  }

  get savedHerd(): HerdSave | undefined {
    const h = this.herd;
    if (!h || h.stage === 'unplaced' || h.stage === 'home') return;
    return { stage: h.stage, metres: h.progress };
  }

  private herdInView(h: Herd, observer: Point): boolean {
    const near = (p: Point) => Math.hypot(p.x - observer.x, p.z - observer.z) < 170;
    return h.cows.some(near) || near(h.keeper.group.position);
  }

  /** Restore a saved trip or align an offscreen herd with a new clock. */
  alignHerd(phase: CountryEnv['phase'], save?: HerdSave, fresh = false): void {
    const h = this.herd;
    if (!h || !this.grazing || this.pastureSnowedIn) return;
    if (!save || !Number.isFinite(save.metres) || !['out', 'in', 'meadow', 'returned'].includes(save.stage)) {
      const observer = this.herdObserver;
      if (!fresh && observer && h.stage !== 'unplaced' && this.herdInView(h, observer)) {
        this.pendingHerdPhase = phase;
        return;
      }
      this.placeHerd(h, phase);
      return;
    }
    const outbound = save.stage === 'out';
    this.placeHerd(h, outbound ? 'morning' : save.stage === 'returned' ? 'night' : 'day');
    if (save.stage === 'meadow' || save.stage === 'returned') return;
    const trip = outbound ? h.morning : h.evening;
    h.stage = save.stage;
    h.progress = THREE.MathUtils.clamp(save.metres, 0, trip.length);
    const heading = new THREE.Vector3();
    for (const [i, walker] of trip.tracks.entries()) {
      const track = walker.track;
      const arc = THREE.MathUtils.clamp(walkerDistance(walker, h.progress), 0, track.length);
      const p = track.at(arc, h.next[i]);
      if (arc < track.length) track.at(arc + 0.25, heading).sub(p);
      else track.at(arc - 0.25, heading).sub(p).negate();
      const yaw = Math.atan2(heading.x, heading.z);
      if (i < h.cows.length) h.cows[i].resetHerd(p.x, p.z, yaw);
      else { h.keeper.group.rotation.y = yaw; this.moveKeeper(h, p, 0); }
    }
  }

  private placeHerd(h: Herd, phase: CountryEnv['phase']): void {
    this.pendingHerdPhase = undefined;
    h.keeperDown = 0;
    h.stage = phase === 'morning' ? 'home' : phase === 'night' ? 'returned' : 'meadow';
    h.progress = h.grazeTime = 0;
    h.gathering = false;
    const atHome = h.stage === 'home';
    const trip = atHome || h.stage === 'meadow' ? h.morning : h.evening;
    for (const [i, { track }] of trip.tracks.entries()) {
      const end = atHome ? 0 : track.points.length - 1;
      const at = track.points[end], towards = track.points[atHome ? 1 : end - 1];
      const yaw = Math.atan2(towards.x - at.x, towards.z - at.z);
      if (i < h.cows.length) h.cows[i].resetHerd(at.x, at.z, yaw);
      else {
        h.keeper.group.rotation.y = yaw;
        h.keeper.human.play('Idle', { fade: 0 });
        this.moveKeeper(h, at, 0);
      }
    }
    this.world.setAway(h.keeper, false);
  }

  private walkHerd(h: Herd, trip: Trip, dt: number, van: Observer): boolean {
    const step = Math.min(trip.length, h.progress + HERD_PACE * dt);
    let clear = h.keeperDown === 0 && h.cows.every(c => !c.down);
    for (const [i, walker] of trip.tracks.entries()) {
      const from = h.cows[i] ?? h.keeper.group.position;
      const p = walker.track.at(walkerDistance(walker, step), h.next[i]);
      if (clear && this.blockedByVan(from, p, i < h.cows.length ? 0.95 : 0.4, van)) clear = false;
    }
    if (clear) h.progress = step;
    for (const [i, cow] of h.cows.entries()) {
      const p = clear ? h.next[i] : cow;
      cow.walkWithHerd(dt, p.x, p.z);
    }
    this.moveKeeper(h, clear ? h.next[h.cows.length] : h.keeper.group.position, dt);
    return h.progress >= trip.length;
  }

  private grazeHerd(h: Herd, dt: number, van: Observer): boolean {
    h.grazeTime = (h.grazeTime + dt) % 32;
    let gathered = h.keeperDown === 0;
    for (const [i, cow] of h.cows.entries()) {
      const base = h.grazing[i], t = (h.grazeTime + 4.7 * i) % 32;
      const drift = h.gathering ? 0 : Math.max(0, Math.min(t - 3, 4, 22 - t)) * 0.31;
      const angle = 2.4 * i + 0.7;
      const tx = base.x + Math.cos(angle) * drift, tz = base.z + Math.sin(angle) * drift;
      const dx = tx - cow.x, dz = tz - cow.z, d = Math.hypot(dx, dz);
      const k = Math.min(1, 0.58 * dt / Math.max(1e-6, d));
      const p = k === 1 ? h.next[i].set(tx, 0, tz) : h.next[i].set(cow.x + dx * k, 0, cow.z + dz * k);
      if (this.blockedByVan(cow, p, 0.95, van)) p.set(cow.x, 0, cow.z);
      cow.walkWithHerd(dt, p.x, p.z, !h.gathering);
      if (cow.down || cow.x !== base.x || cow.z !== base.z) gathered = false;
    }
    this.moveKeeper(h, h.keeper.group.position, dt);
    return gathered;
  }

  private moveKeeper(h: Herd, p: Point, dt: number): void {
    if (h.keeperDown > 0) return;
    const g = h.keeper.group, c = h.keeperCol;
    const dx = p.x - g.position.x, dz = p.z - g.position.z;
    const moving = dt > 0 && Math.hypot(dx, dz) > dt * 0.025;
    if (moving) {
      const angle = Math.atan2(dx, dz) - g.rotation.y;
      g.rotation.y += Math.atan2(Math.sin(angle), Math.cos(angle)) * Math.min(1, dt * 5);
    }
    const clip = moving ? 'Walk' : 'Idle';
    if (h.keeper.human.clip !== clip) h.keeper.human.play(clip, { fade: 0.25, speed: moving ? HERD_PACE / 1.25 : 1 });
    if (dx || dz) g.position.set(p.x, this.ground.height(p.x, p.z), p.z);
    c.x = p.x; c.z = p.z;
    c.vx = dt > 0 ? dx / dt : 0; c.vz = dt > 0 ? dz / dt : 0;
  }

  /** A van parked across the verge can hold the cattle up until there is room to pass. */
  private blockedByVan(from: Point, to: Point, r: number, van: Observer): boolean {
    if ((from.x === to.x && from.z === to.z) || Math.hypot(to.x - van.x, to.z - van.z) > 5) return false;
    const f = this.ground.nearestRoad(van.x, van.z, 12)?.sample;
    const body: Collider = { x: van.x, z: van.z, r: 3, hw: 1.05, hd: 2.5, rot: van.yaw ?? (f ? Math.atan2(f.tx, f.tz) : 0), box: true };
    const next = colliderDistance(to.x, to.z, body);
    return next < r + 0.2 && next < colliderDistance(from.x, from.z, body);
  }
}

/** A combine harvester of the time: red body and bunker, glazed cab up front, the wide header and its reel. */
function combine(): THREE.Group {
  const g = new THREE.Group();
  const lam = (c: string) => new THREE.MeshLambertMaterial({ color: c });
  const red = lam('#a8322a'), dark = lam('#2a2a2a'), header = lam('#c8a83a'), glass = lam('#3a4a52');
  const box = (w: number, h: number, l: number, x: number, y: number, z: number, m: THREE.Material) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m);
    b.position.set(x, y, z);
    g.add(b);
    return b;
  };
  box(2.8, 2.2, 6.0, 0, 2.0, -0.4, red);
  box(2.4, 1.1, 2.4, 0, 3.6, -0.9, lam('#b84a3a'));
  box(1.7, 1.4, 1.5, -0.3, 3.5, 2.0, glass);
  box(1.8, 0.15, 1.7, -0.3, 4.25, 2.0, red);
  box(5.6, 0.6, 1.6, 0, 0.75, 3.8, header);
  const reel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 5.4, 8), header);
  reel.rotation.z = Math.PI / 2;
  reel.position.set(0, 1.5, 4.2);
  g.add(reel);
  const auger = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 4.2, 6), red);
  auger.rotation.z = Math.PI / 2 - 0.25;
  auger.position.set(-2.6, 3.4, -0.8);
  g.add(auger);
  for (const [x, z, rr, w] of [[-1.5, 1.6, 0.85, 0.6], [1.5, 1.6, 0.85, 0.6], [-1.3, -2.8, 0.55, 0.4], [1.3, -2.8, 0.55, 0.4]] as [number, number, number, number][]) {
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(rr, rr, w, 10), dark);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(x, rr, z);
    g.add(wheel);
  }
  box(0.12, 1.0, 0.12, 0.9, 3.6, -2.6, dark);
  return g;
}
