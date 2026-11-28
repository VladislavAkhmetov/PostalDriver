import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { prepGeo } from '../core/geom';
import { clamp, mulberry32 } from '../core/math';
import { dateParts } from '../game/Career';
import type { Collider, Place } from './Props';
import { snowy } from './Snow';
import type { Road } from './Ground';
import type { World } from './World';

interface PlantLayout {
  x: number;
  y: number;
  z: number;
  stake: THREE.Matrix4;
  peg: THREE.Matrix4;
  yaw: number;
  leanX: number;
  leanZ: number;
  base: number;
  keep: boolean;
  leaves: { at: THREE.Vector3; rot: THREE.Euler; scale: THREE.Vector3; color: string }[];
  blossoms: THREE.Vector3[];
  fruit: { at: THREE.Vector3; ripe: THREE.Vector3; orange: boolean; scale: number }[];
}

const BED_LEN = 3.0;
const BED_DEPTH = 1.4;
const PLANT_COLS = 5;
const PLANT_ROWS = 2;
const GROWTH = [0.30, 0.50, 0.72, 0.90, 1.04];
const STAKES = [0.46, 0.68, 0.90, 1.0, 1.0];

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function pose(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  _e.set(rx, ry, rz, 'XYZ');
  _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}

function chain(parent: THREE.Matrix4, child: THREE.Matrix4): THREE.Matrix4 {
  return parent.clone().multiply(child);
}

function flatMat(side: THREE.Side = THREE.FrontSide): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ color: '#ffffff', side, vertexColors: true });
  snowy(mat, 'ground');
  return mat;
}

/** One Lambert draw for every static piece that shares a side. Vertex colours keep the painted tints. */
class Paint {
  private parts: THREE.BufferGeometry[] = [];
  constructor(private readonly material: THREE.Material) {}

  add(geo: THREE.BufferGeometry, matrix: THREE.Matrix4, color: string): void {
    this.parts.push(prepGeo(geo, matrix, color));
  }

  build(name: string): THREE.Mesh | null {
    if (this.parts.length === 0) return null;
    const merged = mergeGeometries(this.parts, false);
    for (const part of this.parts) part.dispose();
    this.parts = [];
    if (!merged) return null;
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, this.material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  }
}

function placeOnRoad(road: Road, s: number, lat: number, y: number): Place {
  const clamped = clamp(s, 0, road.length);
  const f = road.frame(clamped);
  const side = Math.sign(lat) || 1;
  return {
    x: f.x + f.rx * lat,
    y,
    z: f.z + f.rz * lat,
    rot: Math.atan2(-side * f.rx, -side * f.rz),
  };
}

function worldOffset(p: Place, lx: number, lz: number): { x: number; z: number } {
  const c = Math.cos(p.rot);
  const s = Math.sin(p.rot);
  return { x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c };
}

function roadCoords(road: Road, x: number, z: number): { s: number; lat: number } {
  const s0 = road.nearestS(x, z);
  const f = road.frame(s0);
  const dx = x - f.x;
  const dz = z - f.z;
  return { s: s0 + dx * f.tx + dz * f.tz, lat: dx * f.rx + dz * f.rz };
}

function toLocal(origin: Place, p: Place): THREE.Matrix4 {
  const dx = p.x - origin.x;
  const dz = p.z - origin.z;
  const c = Math.cos(origin.rot);
  const s = Math.sin(origin.rot);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return pose(lx, p.y - origin.y, lz, 0, p.rot - origin.rot, 0);
}

function gap(x: number, z: number, c: Collider): number {
  const dx = x - c.x;
  const dz = z - c.z;
  if (!c.box) return Math.hypot(dx, dz) - c.r;
  const cs = Math.cos(c.rot);
  const sn = Math.sin(c.rot);
  const lx = Math.abs(dx * cs - dz * sn) - c.hw;
  const lz = Math.abs(dx * sn + dz * cs) - c.hd;
  return Math.hypot(Math.max(0, lx), Math.max(0, lz)) + Math.min(0, Math.max(lx, lz));
}

/**
 * Tomatoes follow the service calendar (month 0 = January), not the raw played-day index.
 * The bed goes in after 8 May, flowers in late May, sets in early June and colours from 16 June.
 * It is cleared for the August harvest, so winter and the first snow never show ripe fruit.
 */
function tomatoStage(day: number): number {
  if (day < 3) return -1;
  const { m, d } = dateParts(day);
  if (m === 4) return d < 12 ? -1 : d < 14 ? 0 : d < 23 ? 1 : 2;
  if (m === 5) return d < 4 ? 2 : d < 16 ? 3 : 4;
  if (m === 6) return 4;
  return -1;
}

/**
 * Campaign season continuity in village yards (#87):
 * - Sosnovka: a daughter's tomato bed planted after day 2, sparser if seedlings were
 *   bruised on Ded Mityai's bicycle and fuller if delivered intact, growing over weeks.
 * - Kainly: wedding preparation on day 10, festive yard/gate decoration on day 11
 *   (nothing across the carriageway), one ribbon remnant on day 12, then put away.
 */
export class SeasonYards {
  readonly group = new THREE.Group();

  private sosGroup: THREE.Group | null = null;
  private sosFull: THREE.Object3D[][] = [];
  private sosSparse: THREE.Object3D[][] = [];
  private kainly: { root: THREE.Group; prep: THREE.Group; celebration: THREE.Group; remnant: THREE.Group } | null = null;
  private lastDay = NaN;
  private lastDelivered = false;
  private readonly opaque = flatMat();
  private readonly cloth = flatMat(THREE.DoubleSide);

  constructor(private readonly world: World) {
    this.group.name = 'season-yards';
    this.world.group.add(this.group);
    this.buildSosnovka();
    this.buildKainly();
    this.setDay(0, false);
  }

  /** Update seasonal yard state for the given campaign day (0 for sandbox). */
  setDay(day: number, seedlingsDelivered: boolean): void {
    const d = Math.floor(day);
    if (d === this.lastDay && seedlingsDelivered === this.lastDelivered) return;
    this.lastDay = d;
    this.lastDelivered = seedlingsDelivered;
    this.updateSosnovka(d, seedlingsDelivered);
    this.updateKainly(d);
  }

  private updateSosnovka(day: number, seedlingsDelivered: boolean): void {
    if (!this.sosGroup) return;
    const stage = tomatoStage(day);
    this.sosGroup.visible = stage >= 0;
    const chosen = seedlingsDelivered ? this.sosFull : this.sosSparse;
    for (const list of [this.sosFull, this.sosSparse]) {
      for (let i = 0; i < list.length; i++) {
        for (const mesh of list[i]) mesh.visible = list === chosen && i === stage;
      }
    }
  }

  private updateKainly(day: number): void {
    if (!this.kainly) return;
    const prep = day === 10;
    const celebration = day === 11;
    const remnant = day === 12;
    this.kainly.root.visible = prep || celebration || remnant;
    this.kainly.prep.visible = prep;
    this.kainly.celebration.visible = celebration;
    this.kainly.remnant.visible = remnant;
  }

  private findSosnovkaBed(): { place: Place; bedTopY: number; skirtBottomY: number } | null {
    const g = this.world.ground;
    const road = g.main;
    const { sosStart, sosEnd, sosStop } = g.marks;
    const sab = road.frame(sosStop + 95);
    const sabX = sab.x - sab.rx * 24.5;
    const sabZ = sab.z - sab.rz * 24.5;
    const yards = this.world.sosGates.map((gate) => {
      const rc = roadCoords(road, gate.x, gate.z);
      return { s: rc.s, side: Math.sign(rc.lat) || 1 };
    }).filter((yard) => yard.s > sosStart + 14 && yard.s < sosEnd - 14);
    const score = (yard: { s: number; side: number }, picket: boolean) =>
      (picket ? 0 : 1000) + (yard.side < 0 ? 0 : 120) + Math.abs(yard.s - (sosStop - 22));
    const ranked = yards.map((yard) => ({ ...yard, picket: this.openPicket(road, yard.s, yard.side) }))
      .sort((a, b) => score(a, a.picket) - score(b, b.picket));

    for (const yard of ranked) {
      const half = road.zoneAt(yard.s).width / 2;
      const fence = half + 6.6;
      for (const along of [6.2, 5.4, 7.0]) {
        for (const inset of [1.35, 1.7, 2.0]) {
          const bedS = yard.s + along * yard.side;
          const bedLat = yard.side * (fence + inset);
          if (Math.abs(bedLat) > half + 9.15) continue;
          const place = placeOnRoad(road, bedS, bedLat, 0);
          place.y = this.world.surfaceHeightAt(place.x, place.z);
          const fit = this.bedFits(place, sabX, sabZ);
          if (!fit) continue;
          return { place, bedTopY: Math.max(place.y + 0.12, fit.maxY + 0.07), skirtBottomY: fit.minY - 0.08 };
        }
      }
    }
    return null;
  }

  /** Sosnovka's herd gap is open; a plank gate collider at +5.2 m means the frontage is not picket. */
  private openPicket(road: Road, houseS: number, side: number): boolean {
    const fence = road.zoneAt(houseS).width / 2 + 6.6;
    const spot = placeOnRoad(road, houseS + 5.2, side * fence, 0);
    return !this.world.colliders.query(spot.x, spot.z, 1.2)
      .some((c) => c.box && c.hw >= 2.2 && gap(spot.x, spot.z, c) < 0.8);
  }

  private bedFits(place: Place, sabX: number, sabZ: number): { minY: number; maxY: number } | null {
    const samples: [number, number][] = [[0, 0], [-1.85, -1.05], [1.85, -1.05], [1.85, 1.05], [-1.85, 1.05]];
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [lx, lz] of samples) {
      const pt = worldOffset(place, lx, lz);
      const nr = this.world.ground.nearestRoad(pt.x, pt.z, 12);
      if (nr && Math.abs(nr.lat) < nr.sample.road.zoneAt(nr.s).width / 2 + 4.2) return null;
      const y = this.world.surfaceHeightAt(pt.x, pt.z);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (maxY - minY > 0.42) return null;
    if (Math.hypot(place.x - sabX, place.z - sabZ) < 16) return null;
    for (const gate of this.world.sosGates) {
      if (Math.hypot(place.x - gate.x, place.z - gate.z) < 3.2) return null;
    }
    for (const bench of this.world.benches) {
      if (Math.hypot(place.x - bench.x, place.z - bench.z) < 2.4) return null;
    }
    return { minY, maxY };
  }

  private plantLayouts(place: Place, bedTopY: number): PlantLayout[] {
    const r = mulberry32(8701);
    const plants: PlantLayout[] = [];
    const keep = [true, false, true, false, true, false, true, false, true, false];
    let idx = 0;
    for (let row = 0; row < PLANT_ROWS; row++) {
      const rowZ = row === 0 ? -0.30 : 0.30;
      for (let col = 0; col < PLANT_COLS; col++) {
        const lx = ((col - (PLANT_COLS - 1) / 2) / (PLANT_COLS - 1)) * (BED_LEN - 0.68) + (r() - 0.5) * 0.07;
        const lz = rowZ + (r() - 0.5) * 0.06;
        const wp = worldOffset(place, lx, lz);
        const y = Math.max(this.world.surfaceHeightAt(wp.x, wp.z) + 0.05, bedTopY - 0.015) - place.y;
        const stake = pose(0.07, -0.04, -0.05, (r() - 0.5) * 0.08, 0, (r() - 0.5) * 0.08);
        const peg = pose(0.02, 0.01, 0.02, 1.15 + (r() - 0.5) * 0.3, r() * Math.PI, 0.3);
        const yaw = r() * Math.PI * 2;
        const leafSpec: [number, number, number, number, number, number, string][] = [
          [0, 0.56, 0, 1.12, 0.92, 1.12, '#4d8934'],
          [0.10, 0.42, 0.06, 0.96, 0.78, 0.90, '#3b7328'],
          [-0.09, 0.36, -0.07, 0.92, 0.74, 0.92, '#4d8934'],
          [0.02, 0.24, 0.09, 0.85, 0.68, 0.85, '#3b7328'],
        ];
        const leaves = leafSpec.map(([px, py, pz, sx, sy, sz, color]) => ({
          at: new THREE.Vector3(px, py, pz),
          rot: new THREE.Euler(r() * 0.6, r() * Math.PI, r() * 0.6),
          scale: new THREE.Vector3(sx, sy, sz),
          color,
        }));
        const blossoms: THREE.Vector3[] = [];
        for (let b = 0; b < 3; b++) {
          const ang = b * 2.1 + r() * 0.6;
          blossoms.push(new THREE.Vector3(Math.cos(ang) * 0.14, 0.36 + b * 0.10, Math.sin(ang) * 0.14));
        }
        const fruit: PlantLayout['fruit'] = [];
        for (let f = 0; f < 4; f++) {
          const ang = f * 1.55 + r() * 0.5;
          const rad = 0.13 + (f % 2) * 0.03;
          const fy = 0.24 + f * 0.085;
          fruit.push({
            at: new THREE.Vector3(Math.cos(ang) * rad, fy, Math.sin(ang) * rad),
            ripe: new THREE.Vector3(Math.cos(ang + 0.35) * (rad + 0.01), fy + 0.02, Math.sin(ang + 0.35) * (rad + 0.01)),
            orange: f === 3,
            scale: 0.95 + (f % 2) * 0.16,
          });
        }
        plants.push({
          x: lx, y, z: lz, stake, peg, yaw,
          base: 0.92 + r() * 0.16,
          leanX: (r() - 0.5) * 0.28,
          leanZ: (r() - 0.5) * 0.28,
          keep: keep[idx],
          leaves, blossoms, fruit,
        });
        idx++;
      }
    }
    return plants;
  }

  private buildSosnovka(): void {
    const spot = this.findSosnovkaBed();
    if (!spot) return;
    const { place, bedTopY, skirtBottomY } = spot;
    const root = new THREE.Group();
    root.name = 'season-yards:sosnovka-tomatoes';
    root.position.set(place.x, place.y, place.z);
    root.rotation.y = place.rot;
    this.group.add(root);
    this.sosGroup = root;

    const top = bedTopY - place.y;
    const bot = skirtBottomY - place.y;
    const wallH = Math.max(0.22, top + 0.04 - bot);
    const wallY = bot + wallH / 2;
    const shell = new Paint(this.opaque);
    const longB = new THREE.BoxGeometry(BED_LEN, wallH, 0.07);
    const shortB = new THREE.BoxGeometry(0.07, wallH, BED_DEPTH - 0.06);
    const post = new THREE.BoxGeometry(0.09, wallH + 0.06, 0.09);
    for (const sz of [-1, 1]) shell.add(longB, pose(0, wallY, sz * (BED_DEPTH / 2 - 0.035)), '#765f45');
    for (const sx of [-1, 1]) shell.add(shortB, pose(sx * (BED_LEN / 2 - 0.035), wallY, 0), '#765f45');
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      shell.add(post, pose(sx * (BED_LEN / 2 - 0.04), wallY + 0.015, sz * (BED_DEPTH / 2 - 0.04)), '#5a4834');
    }
    const soilH = Math.max(0.14, top - bot);
    shell.add(new THREE.BoxGeometry(BED_LEN - 0.12, soilH, BED_DEPTH - 0.12), pose(0, bot + soilH / 2, 0), '#3b2b1e');
    for (const rowZ of [-0.30, 0.30]) {
      shell.add(new THREE.BoxGeometry(BED_LEN - 0.24, 0.045, 0.36), pose(0, top + 0.015, rowZ), '#312318');
    }
    const shellMesh = shell.build('sosnovka-tomato-bed');
    if (shellMesh) root.add(shellMesh);

    const layouts = this.plantLayouts(place, bedTopY);
    const stakeGeo = new THREE.CylinderGeometry(0.020, 0.026, 0.96, 5);
    stakeGeo.translate(0, 0.48, 0);
    const pegGeo = new THREE.CylinderGeometry(0.016, 0.020, 0.24, 5);
    pegGeo.translate(0, 0.12, 0);
    const stemGeo = new THREE.CylinderGeometry(0.015, 0.022, 0.62, 5);
    stemGeo.translate(0, 0.31, 0);
    const puffGeo = new THREE.DodecahedronGeometry(0.16, 0);
    const blossomGeo = new THREE.DodecahedronGeometry(0.036, 0);
    const fruitGeo = new THREE.DodecahedronGeometry(0.056, 0);
    const bake = (delivered: boolean, stage: number): THREE.Object3D[] => {
      const paint = new Paint(this.opaque);
      const fullness = delivered ? 1 : 0.78;
      const stakeY = STAKES[stage] * (delivered ? 1 : 0.88);
      for (const plant of layouts) {
        const alive = delivered || plant.keep;
        const at = pose(plant.x, plant.y, plant.z);
        if (!alive) {
          paint.add(pegGeo, chain(at, plant.peg), '#947a58');
          continue;
        }
        paint.add(stakeGeo, chain(at, chain(plant.stake, pose(0, 0, 0, 0, 0, 0, 1, stakeY, 1))), '#947a58');
        const s = GROWTH[stage] * plant.base * fullness;
        const sx = s * (delivered ? 1 : 0.85);
        const foliage = chain(at, pose(0, 0, 0, delivered ? 0 : plant.leanX, plant.yaw, delivered ? 0 : plant.leanZ, sx, s, sx));
        paint.add(stemGeo, foliage, '#3b6826');
        for (const leaf of plant.leaves) {
          paint.add(puffGeo, chain(foliage, pose(leaf.at.x, leaf.at.y, leaf.at.z, leaf.rot.x, leaf.rot.y, leaf.rot.z, leaf.scale.x, leaf.scale.y, leaf.scale.z)), leaf.color);
        }
        const showFlower = stage === 2 || stage === 3;
        const showGreen = stage === 3;
        const showRipe = stage >= 4;
        plant.blossoms.forEach((p, i) => {
          if (showFlower && (delivered || i % 2 === 0)) paint.add(blossomGeo, chain(foliage, pose(p.x, p.y, p.z)), '#ebd034');
        });
        plant.fruit.forEach((fruit, i) => {
          if (showGreen && (delivered || i % 2 === 0)) paint.add(fruitGeo, chain(foliage, pose(fruit.at.x, fruit.at.y, fruit.at.z, 0, 0, 0, 0.84, 0.84, 0.84)), '#6aa336');
          if (showRipe && (delivered || i < 2)) {
            paint.add(fruitGeo, chain(foliage, pose(fruit.ripe.x, fruit.ripe.y, fruit.ripe.z, 0, 0, 0, fruit.scale, fruit.scale, fruit.scale)), fruit.orange ? '#d86c22' : '#d42d1e');
          }
        });
      }
      const batch = paint.build(`sosnovka-tomato-bed:stage-${stage}`);
      return batch ? [batch] : [];
    };

    for (const delivered of [true, false]) {
      const lists = delivered ? this.sosFull : this.sosSparse;
      for (let stage = 0; stage < 5; stage++) {
        const meshes = bake(delivered, stage);
        lists.push(meshes);
        for (const mesh of meshes) root.add(mesh);
      }
    }
    longB.dispose(); shortB.dispose(); post.dispose();
    stakeGeo.dispose(); pegGeo.dispose(); stemGeo.dispose(); puffGeo.dispose(); blossomGeo.dispose(); fruitGeo.dispose();
  }

  private findKainlyGate(): {
    gate: Place; gateBaseY: number; table: Place; postHalf: number; headerY: number;
  } | null {
    const g = this.world.ground;
    const road = g.stub;
    const { kaiStart, kaiStop, end } = g.branch;
    const farida = this.world.stops.find((st) => st.id === 'kainly')?.pos;
    const gates: { s: number; lat: number; side: number; folk: boolean; gate: Place; baseY: number }[] = [];
    for (const bench of this.world.benches) {
      const rc = roadCoords(road, bench.x, bench.z);
      if (rc.s < kaiStart + 10 || rc.s > end - 18) continue;
      const side = Math.sign(rc.lat) || 1;
      const half = road.zoneAt(rc.s).width / 2;
      if (Math.abs(Math.abs(rc.lat) - (half + 5.9)) > 1.6) continue;
      const gateS = rc.s + 2.6;
      const fence = road.zoneAt(gateS).width / 2 + 6.6;
      const guess = placeOnRoad(road, gateS, side * fence, 0);
      const col = this.world.colliders.query(guess.x, guess.z, 2.4)
        .find((c) => c.box && c.hw >= 2.2 && c.hw <= 2.8 && c.hd < 0.4 && gap(guess.x, guess.z, c) < 1.3);
      if (!col) continue;
      const folk = Math.abs(col.hw - 2.55) < 0.06;
      const gate: Place = { x: col.x, y: this.world.surfaceHeightAt(col.x, col.z), z: col.z, rot: col.rot };
      const f = road.frame(gateS);
      const toward = Math.sin(gate.rot) * (f.x - gate.x) + Math.cos(gate.rot) * (f.z - gate.z);
      if (toward < 0) gate.rot += Math.PI;
      gates.push({ s: gateS, lat: side * fence, side, folk, gate, baseY: g.terrainAt(col.x, col.z) });
    }
    gates.sort((a, b) => (Number(!a.folk) - Number(!b.folk)) * 500 + (Number(a.side > 0) - Number(b.side > 0)) * 40 + Math.abs(a.s - kaiStop) - Math.abs(b.s - kaiStop));

    for (const gate of gates) {
      for (const ds of [-4.6, 4.6, -6.2, 6.2]) {
        for (const out of [1.7, 2.15]) {
          const tableS = gate.s + ds;
          const half = road.zoneAt(tableS).width / 2;
          const tableLat = gate.side * (Math.abs(gate.lat) - out);
          if (Math.abs(tableLat) < half + 3.6 || Math.sign(tableLat) !== gate.side) continue;
          const table = placeOnRoad(road, tableS, tableLat, 0);
          table.y = this.world.surfaceHeightAt(table.x, table.z);
          if (this.tableFits(table, farida)) {
            return {
              gate: gate.gate, gateBaseY: gate.baseY, table, postHalf: gate.folk ? 2.42 : 2.35,
              headerY: gate.folk ? 2.62 : 1.78,
            };
          }
        }
      }
    }
    return null;
  }

  private tableFits(place: Place, farida?: { x: number; z: number }): boolean {
    for (const [lx, lz] of [[0, 0], [-1.05, -0.55], [1.05, -0.55], [1.05, 0.55], [-1.05, 0.55]] as [number, number][]) {
      const pt = worldOffset(place, lx, lz);
      const nr = this.world.ground.nearestRoad(pt.x, pt.z, 10);
      if (nr && Math.abs(nr.lat) < nr.sample.road.zoneAt(nr.s).width / 2 + 3.4) return false;
    }
    if (farida && Math.hypot(place.x - farida.x, place.z - farida.z) < 4.5) return false;
    if (this.world.benches.some((bench) => Math.hypot(place.x - bench.x, place.z - bench.z) < 2.4)) return false;
    return !this.world.colliders.query(place.x, place.z, 1.6).some((c) => gap(place.x, place.z, c) < 0.45);
  }

  private buildKainly(): void {
    const spot = this.findKainlyGate();
    if (!spot) return;
    const { gate, gateBaseY, table, postHalf, headerY } = spot;
    const root = new THREE.Group();
    root.name = 'season-yards:kainly-wedding';
    this.group.add(root);

    const prep = new THREE.Group();
    prep.name = 'kainly-wedding:prep';
    const celebration = new THREE.Group();
    celebration.name = 'kainly-wedding:celebration';
    const remnant = new THREE.Group();
    remnant.name = 'kainly-wedding:remnant';
    root.add(prep, celebration, remnant);
    this.kainly = { root, prep, celebration, remnant };

    const anchor = (parent: THREE.Group) => {
      const g = new THREE.Group();
      g.position.set(gate.x, gateBaseY, gate.z);
      g.rotation.y = gate.rot;
      parent.add(g);
      return g;
    };
    this.dressGate(anchor(prep), table, gate, postHalf, headerY, false);
    this.dressGate(anchor(celebration), table, gate, postHalf, headerY, true);

    const rem = anchor(remnant);
    const ribbon = new Paint(this.cloth);
    const ribY = Math.min(1.92, headerY - 0.30);
    ribbon.add(new THREE.BoxGeometry(0.28, 0.06, 0.28), pose(postHalf, ribY, 0), '#b4352c');
    ribbon.add(new THREE.BoxGeometry(0.08, 0.07, 0.08), pose(postHalf, ribY, 0.16), '#b4352c');
    ribbon.add(new THREE.PlaneGeometry(0.065, 0.48), pose(postHalf - 0.04, ribY - 0.24, 0.18, 0.05, 0, -0.14), '#b4352c');
    ribbon.add(new THREE.PlaneGeometry(0.06, 0.32), pose(postHalf + 0.05, ribY - 0.16, 0.18, 0.04, 0, 0.22), '#b4352c');
    const tied = ribbon.build('kainly-wedding:remnant-ribbon');
    if (tied) rem.add(tied);
  }

  private dressGate(parent: THREE.Group, table: Place, gate: Place, postHalf: number, headerY: number, festive: boolean): void {
    const solid = new Paint(this.opaque);
    const hang = new Paint(this.cloth);
    const origin: Place = { x: gate.x, y: parent.position.y, z: gate.z, rot: gate.rot };
    this.addTable(solid, hang, toLocal(origin, table), table, festive);
    const lift = (lx: number, lz: number) => {
      const wp = worldOffset(gate, lx, lz);
      return this.world.surfaceHeightAt(wp.x, wp.z) - parent.position.y;
    };
    if (festive) this.addWeddingBirches(solid, hang, postHalf, lift);
    else this.addPrepBirches(solid, postHalf, lift);
    if (festive) this.addBunting(solid, hang, postHalf, headerY);
    const body = solid.build(festive ? 'kainly-wedding:celebration-yard' : 'kainly-wedding:prep-yard');
    const flags = hang.build(festive ? 'kainly-wedding:celebration-cloth' : 'kainly-wedding:prep-cloth');
    if (body) parent.add(body);
    if (flags) parent.add(flags);
  }

  private addTable(solid: Paint, hang: Paint, local: THREE.Matrix4, table: Place, festive: boolean): void {
    let minLeg = 0;
    for (const lx of [-0.78, 0.78]) for (const lz of [-0.34, 0.34]) {
      const wp = worldOffset(table, lx, lz);
      minLeg = Math.min(minLeg, this.world.surfaceHeightAt(wp.x, wp.z) - table.y);
    }
    const topY = 0.76;
    const legH = topY - (minLeg - 0.06);
    const put = (geo: THREE.BufferGeometry, m: THREE.Matrix4, color: string, cloth = false) =>
      (cloth ? hang : solid).add(geo, chain(local, m), color);
    for (const lx of [-0.78, 0.78]) for (const lz of [-0.34, 0.34]) {
      put(new THREE.BoxGeometry(0.07, legH, 0.07), pose(lx, minLeg - 0.06 + legH / 2, lz), '#6c563f');
    }
    put(new THREE.BoxGeometry(1.86, 0.05, 0.86), pose(0, topY, 0), '#6c563f');
    const cloth = festive ? '#f0ebe0' : '#e6dfd0';
    put(new THREE.BoxGeometry(1.90, 0.04, 0.90), pose(0, topY + 0.025, 0), cloth);
    const skirt = festive ? 0.24 : 0.14;
    put(new THREE.BoxGeometry(1.90, skirt, 0.02), pose(0, topY + 0.02 - skirt / 2, 0.45), cloth);
    if (festive) put(new THREE.BoxGeometry(0.46, 0.015, 0.92), pose(0, topY + 0.048, 0), '#cf2822', true);
    put(new THREE.BoxGeometry(0.18, 0.06, 0.18), pose(-0.52, topY + 0.07, 0), '#ce9e38');
    put(new THREE.CylinderGeometry(0.10, 0.09, 0.30, 8), pose(-0.52, topY + 0.25, 0), '#ce9e38');
    put(new THREE.CylinderGeometry(0.04, 0.06, 0.11, 8), pose(-0.52, topY + 0.45, 0), '#ce9e38');
    if (festive) {
      put(new THREE.CylinderGeometry(0.22, 0.18, 0.03, 10), pose(0.02, topY + 0.06, 0.02), '#f0ebe0');
      put(new THREE.ConeGeometry(0.16, 0.20, 8), pose(0.02, topY + 0.17, 0.02), '#d99828');
      for (const cx of [0.44, 0.62]) put(new THREE.CylinderGeometry(0.07, 0.05, 0.06, 8), pose(cx, topY + 0.07, 0.08), '#f0ebe0');
    } else {
      put(new THREE.CylinderGeometry(0.20, 0.15, 0.14, 10), pose(0.05, topY + 0.11, 0.02), '#f0ebe0');
      put(new THREE.SphereGeometry(0.21, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.55), pose(0.05, topY + 0.14, 0.02), '#e6dfd0');
      put(new THREE.BoxGeometry(0.38, 0.03, 0.28), pose(0.52, topY + 0.06, -0.04), '#5a5d62');
      put(new THREE.CylinderGeometry(0.08, 0.08, 0.09, 10), pose(0.66, topY + 0.08, 0.24), '#cf2822', true);
      put(new THREE.BoxGeometry(0.26, 0.012, 0.05), pose(0.50, topY + 0.05, 0.26, 0, 0.25, 0), '#cf2822', true);
    }
    const bench = (bz: number) => {
      const wp = worldOffset(table, 0, bz);
      const by = this.world.surfaceHeightAt(wp.x, wp.z) - table.y;
      put(new THREE.BoxGeometry(1.60, 0.05, 0.34), pose(0, by + 0.44, bz), '#8d7456');
      for (const lx of [-0.62, 0.62]) put(new THREE.BoxGeometry(0.07, 0.48, 0.30), pose(lx, by + 0.20, bz), '#6c563f');
    };
    bench(-0.66);
    if (festive) bench(0.66);
  }

  private addBirch(solid: Paint, hang: Paint | null, height: number, at: THREE.Matrix4): void {
    solid.add(new THREE.CylinderGeometry(0.022, 0.045, height, 6), chain(at, pose(0, height / 2, 0)), '#dcd6c8');
    for (const ry of [0.35, 0.85, 1.45]) {
      if (ry >= height - 0.5) continue;
      solid.add(new THREE.CylinderGeometry(0.041, 0.042, 0.04, 6), chain(at, pose(0, ry, 0)), '#2e2b27');
    }
    const crown = new THREE.DodecahedronGeometry(0.32, 0);
    for (const [cx, cy, cz, sc] of [[0, height - 0.35, 0, 1.15], [-0.20, height - 0.65, 0.12, 0.90], [0.22, height - 0.80, -0.10, 0.86], [0, height - 1.15, 0.14, 0.78]] as [number, number, number, number][]) {
      solid.add(crown, chain(at, pose(cx, cy, cz, 0, 0, 0, sc, sc, sc)), '#4c8236');
    }
    if (!hang) return;
    const ties = ['#cf2822', '#f5f0e4', '#e3b834'];
    for (let i = 0; i < 3; i++) {
      const ry = height * 0.42 + i * 0.38;
      const side = i % 2 === 0 ? 1 : -1;
      hang.add(new THREE.BoxGeometry(0.11, 0.04, 0.11), chain(at, pose(0, ry, 0)), ties[i]);
      hang.add(new THREE.PlaneGeometry(0.07, 0.42), chain(at, pose(side * 0.09, ry - 0.21, 0.06, 0, 0, side * -0.18)), ties[i]);
    }
  }

  private addPrepBirches(solid: Paint, postHalf: number, lift: (lx: number, lz: number) => number): void {
    for (const [bx, lean] of [[postHalf + 0.75, -0.22], [postHalf + 1.15, -0.26]] as [number, number][]) {
      this.addBirch(solid, null, 2.6, pose(bx, lift(bx, 0.42), 0.42, -0.24, 0, lean));
    }
    for (const [kx, kz] of [[-postHalf - 0.58, 0.36], [-postHalf - 0.96, 0.44]] as [number, number][]) {
      solid.add(new THREE.CylinderGeometry(0.15, 0.12, 0.32, 8), pose(kx, lift(kx, kz) + 0.16, kz), '#5e7278');
    }
  }

  private addWeddingBirches(solid: Paint, hang: Paint, postHalf: number, lift: (lx: number, lz: number) => number): void {
    for (const sx of [-1, 1]) {
      const bx = sx * (postHalf + 0.24);
      this.addBirch(solid, hang, 3.35, pose(bx, lift(bx, 0.20), 0.20, 0, 0, -sx * 0.04));
    }
  }

  private addBunting(solid: Paint, hang: Paint, postHalf: number, headerY: number): void {
    const flag = new THREE.BufferGeometry();
    flag.setAttribute('position', new THREE.Float32BufferAttribute([-0.11, 0, 0, 0.11, 0, 0, 0, -0.26, 0], 3));
    flag.computeVertexNormals();
    const colours = ['#cf2822', '#f5f0e4', '#e3b834', '#2d7a46'];
    const span = (x0: number, x1: number, y: number, z: number, sag: number, count: number) => {
      solid.add(new THREE.BoxGeometry(Math.abs(x1 - x0), 0.035, 0.03), pose((x0 + x1) / 2, y, z), '#cf2822');
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        hang.add(flag, pose(x0 + (x1 - x0) * t, y - Math.sin(t * Math.PI) * sag, z + 0.02), colours[i % colours.length]);
      }
    };
    span(-postHalf, postHalf, headerY - 0.08, 0.22, 0.16, 9);
    for (const sx of [-1, 1]) {
      span(sx * (postHalf + 0.35), sx * (postHalf + 3.9), 1.62, 0.14, 0.12, 6);
      solid.add(new THREE.BoxGeometry(0.18, 0.14, 0.08), pose(sx * postHalf, headerY - 0.16, 0.18), '#cf2822');
    }
  }
}
