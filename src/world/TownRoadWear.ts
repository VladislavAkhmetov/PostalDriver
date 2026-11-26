import * as THREE from 'three';
import type { Bucket } from '../core/geom';
import type { Ground } from './Ground';
import { TOWN_PITS } from './TownLayout';

type Footprint = [s: number, lat: number, halfLength: number, halfWidth: number];
type Patch = [...Footprint, age: 0 | 1 | 2];
type Ring = { radius: number; lift: number; shade: number };
type WearVertex = { s: number; lat: number; lift: number; shade: number };

// Gaps at the post pocket, the ends of the square and the hospital/shop/bus junctions.
const PATCHES: Patch[] = [
  [42, -1.69, 2.55, 0.91, 1], [53, 1.88, 1.46, 0.92, 0],
  [66, -1.58, 1.32, 0.82, 2], [87.5, 1.6, 1.14, 0.84, 0], [96, -1.86, 1.64, 1.07, 1],
  [140.5, -1.65, 2.2, 0.9, 2], [150, 1.72, 1.43, 1.13, 1], [162, -1.77, 1.72, 1.08, 0],
  [173.5, 1.85, 2.81, 0.77, 2], [184.5, -1.72, 1.4, 1.12, 1], [196, 1.81, 2.01, 0.96, 0],
  [212, -1.85, 2.21, 1.02, 2], [226, 1.59, 1.78, 0.83, 1], [239, -1.85, 1.98, 0.98, 0],
];
const PATCH_OUTLINE: [number, number][] = [
  [-1, -0.68], [-0.62, -0.92], [0.37, -1], [0.89, -0.81], [1, -0.35],
  [0.87, 0.47], [0.67, 0.94], [0.13, 1], [-0.71, 0.86], [-0.9, 0.45],
];
const AGES = [
  { edge: 0.76, seam: 0.37, fill: 0.45, blue: 1.09 },
  { edge: 0.81, seam: 0.49, fill: 0.58, blue: 1.02 },
  { edge: 0.9, seam: 0.62, fill: 0.7, blue: 0.95 },
];

/** Merged visual wear on the district centre's main street. */
export function buildTownRoadWear(b: Bucket, ground: Ground): void {
  const road = ground.main;
  const positions: number[] = [], uvs: number[] = [], colors: number[] = [];

  function roadPoint(s: number, lat: number): THREE.Vector3 {
    const f = road.frame(s), zone = road.zoneAt(s);
    return new THREE.Vector3(f.x + f.rx * lat, f.y + road.detail(s, lat, zone) + 0.03, f.z + f.rz * lat);
  }

  function layTriangle(triangle: WearVertex[], width: number, blue: number): void {
    // World.buildRoads uses 2 m rows and 20 columns here. Interpolate on its triangles,
    // including the diagonal, so uneven grades never push asphalt through a stamp.
    const step = width / 20, left = -width / 2;
    const firstS = Math.floor(Math.min(...triangle.map(p => p.s)) / 2) * 2;
    const lastS = Math.max(...triangle.map(p => p.s));
    const firstColumn = Math.floor((Math.min(...triangle.map(p => p.lat)) - left) / step);
    const lastColumn = Math.floor((Math.max(...triangle.map(p => p.lat)) - left) / step);
    for (let s = firstS; s < lastS; s += 2) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const leftLat = left + column * step, rightLat = leftLat + step;
        let cell = clip(triangle, p => p.s - s);
        cell = clip(cell, p => s + 2 - p.s);
        cell = clip(cell, p => p.lat - leftLat);
        cell = clip(cell, p => rightLat - p.lat);
        if (cell.length < 3) continue;
        const a = roadPoint(s, leftLat), b = roadPoint(s, rightLat);
        const c = roadPoint(s + 2, rightLat), d = roadPoint(s + 2, leftLat);
        const u = (p: WearVertex) => (p.lat - leftLat) / step;
        const v = (p: WearVertex) => (p.s - s) / 2;
        const diagonal = (p: WearVertex) => 1 - u(p) - v(p);
        for (const front of [true, false]) {
          const face = clip(cell, p => diagonal(p) * (front ? 1 : -1));
          for (let i = 1; i < face.length - 1; i++) {
            const [p, q, r] = [face[0], face[i], face[i + 1]];
            if ((q.lat - p.lat) * (r.s - p.s) - (q.s - p.s) * (r.lat - p.lat) < 1e-8) continue;
            for (const point of [p, q, r]) {
              const x = u(point), y = v(point);
              const at = front
                ? a.clone().multiplyScalar(1 - x - y).addScaledVector(b, x).addScaledVector(d, y)
                : c.clone().multiplyScalar(x + y - 1).addScaledVector(b, 1 - y).addScaledVector(d, 1 - x);
              positions.push(at.x, at.y + point.lift, at.z);
              uvs.push(0.5 + point.lat / width, point.s / 8);
              colors.push(point.shade, point.shade * 1.015, point.shade * blue);
            }
          }
        }
      }
    }
  }

  function stamp([s, lat, halfLength, halfWidth]: Footprint, outline: [number, number][],
    rings: Ring[], seed: number, blue: number): void {
    const count = outline.length;
    const perimeter = outline.map(([x, y]) => [
      lat + halfWidth * x, s + halfLength * y,
    ] as const);
    if (perimeter.some(([l, at]) => {
      const zone = road.zoneAt(at);
      return at <= 0 || at >= ground.marks.town || zone.tag !== 'town' || road.surfaceAt(at, zone) !== 'asphalt'
        || Math.abs(l) >= zone.width / 2 - 0.24;
    })) return;

    const vertices: WearVertex[] = [];
    const width = road.zoneAt(s).width;
    const triangle = (a: number, b: number, c: number) => layTriangle([vertices[a], vertices[b], vertices[c]], width, blue);
    for (const { radius, lift, shade } of rings) {
      for (let i = 0; i < count; i++) {
        const [l, at] = perimeter[i];
        const aggregate = 1 + 0.11 * Math.sin(seed * 1.9 + i * 3.17 + radius * 4.4);
        vertices.push({ s: s + (at - s) * radius, lat: lat + (l - lat) * radius, lift, shade: shade * aggregate });
      }
    }
    for (let ring = 0; ring < rings.length - 1; ring++) {
      const outer = ring * count, inner = outer + count;
      for (let i = 0; i < count; i++) {
        const next = (i + 1) % count;
        triangle(outer + i, outer + next, inner + i);
        triangle(outer + next, inner + next, inner + i);
      }
    }
    const last = (rings.length - 1) * count, centre = vertices.length;
    const core = rings[rings.length - 1];
    vertices.push({ s, lat, lift: core.lift, shade: core.shade });
    for (let i = 0; i < count; i++) triangle(centre, last + i, last + (i + 1) % count);
  }

  PATCHES.forEach(([s, lat, length, width, age], i) => {
    const { edge, seam, fill, blue } = AGES[age];
    const skew = 0.11 * Math.sin(i * 2.3);
    const outline: [number, number][] = PATCH_OUTLINE.map(([x, y], k) => [
      x + y * skew + 0.065 * Math.sin(i * 1.8 + k * 3.15),
      y + 0.08 * Math.cos(i * 2.9 + k * 2.1),
    ]);
    stamp([s, lat, length, width], outline, [
      { radius: 1, lift: 0.024, shade: edge },
      { radius: 0.955, lift: 0.027, shade: seam },
      { radius: 0.85, lift: 0.029, shade: fill },
      { radius: 0.46, lift: 0.029, shade: fill + 0.045 },
    ], i, blue);
  });
  TOWN_PITS.forEach((pit, i) => {
    const outline: [number, number][] = Array.from({ length: 13 }, (_, k) => {
      const a = k / 13 * Math.PI * 2;
      const chip = 0.89 + 0.11 * Math.sin(k * 2.7 + i * 3.2) + 0.1 * Math.sin(k * 1.73 - i);
      return [Math.cos(a) * chip, Math.sin(a) * chip];
    });
    // The broken lip and dark inner wall give the impression of a shallow cut.
    stamp(pit, outline, [
      { radius: 1, lift: 0.026, shade: 0.78 },
      { radius: 0.87, lift: 0.046, shade: 0.92 },
      { radius: 0.64, lift: 0.023, shade: 0.26 },
      { radius: 0.4, lift: 0.02, shade: 0.18 },
    ], i + 17, 0.98);
  });

  if (positions.length === 0) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  b.addPrepared('asphalt', geo);
}

function clip(polygon: WearVertex[], signedDistance: (point: WearVertex) => number): WearVertex[] {
  const out: WearVertex[] = [];
  let before = polygon[polygon.length - 1];
  for (const p of polygon) {
    const a = signedDistance(before), b = signedDistance(p);
    if ((a < 0) !== (b < 0)) {
      const t = a / (a - b);
      out.push({
        s: before.s + (p.s - before.s) * t,
        lat: before.lat + (p.lat - before.lat) * t,
        lift: before.lift + (p.lift - before.lift) * t,
        shade: before.shade + (p.shade - before.shade) * t,
      });
    }
    if (b >= 0) out.push(p);
    before = p;
  }
  return out;
}
