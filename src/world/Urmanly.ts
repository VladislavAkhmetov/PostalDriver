import * as THREE from 'three';
import { Bucket, boxGeo, gableRoof, planeGeo } from '../core/geom';
import { pick, rand, RNG } from '../core/math';
import { boxCollider, Collider, fence, Place, T } from './Props';

/**
 * Urmanly («лесная»), the family's village: a Bashkir aul at the end of a forest road, in a valley
 * under the wooded foothills. The pieces of it: log houses gable-end to the street with carved,
 * painted window surrounds and a sun on the gable, broad painted gates, bathhouses (мунча) at the
 * bottom of the gardens, hives, a shadoof well, the spring (шишма) with its little roof, the wooden
 * mosque with its minaret rising from the roof, the cemetery (зират) under the birches, geese.
 */

/** Material keys of one paint scheme (World makes one set per FOLK_SCHEMES entry). */
export interface FolkMats { gate: string; win: string; winLit: string; gable: string; base: string; trim: string }

/** Roof sides from eave to ridge. The lower rings give the hips and tents their flared eaves. */
function mansionRoof(rings: THREE.Vector3[][]): THREE.BufferGeometry {
  const positions: number[] = [], uvs: number[] = [];
  const eave = rings[0];
  const vertex = (point: THREE.Vector3, u: number, v: number) => {
    positions.push(point.x, point.y, point.z);
    uvs.push(u / 2.3, v / .88);
  };
  let u = 0;
  for (let i = 0; i < eave.length; i++) {
    const j = (i + 1) % eave.length;
    const eaveWidth = eave[i].distanceTo(eave[j]);
    const midU = u + eaveWidth / 2;
    let v = 0;
    for (let k = 1; k < rings.length; k++) {
      const a = rings[k - 1][i], b = rings[k - 1][j], c = rings[k][j], d = rings[k][i];
      const lowerWidth = a.distanceTo(b), upperWidth = d.distanceTo(c);
      const nextV = v + Math.hypot((d.x + c.x - a.x - b.x) / 2, d.y - a.y, (d.z + c.z - a.z - b.z) / 2);
      vertex(a, midU - lowerWidth / 2, v);
      vertex(b, midU + lowerWidth / 2, v);
      vertex(c, midU + upperWidth / 2, nextV);
      if (upperWidth > 0) {
        vertex(a, midU - lowerWidth / 2, v);
        vertex(c, midU + upperWidth / 2, nextV);
        vertex(d, midU - upperWidth / 2, nextV);
      }
      v = nextV;
    }
    u += eaveWidth;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

function mansionHip(hw: number, hd: number, rise: number, ridgeX: number, ridgeZ: number): THREE.BufferGeometry {
  const ring = (x: number, y: number, z: number) => [
    new THREE.Vector3(-x, y, z), new THREE.Vector3(x, y, z),
    new THREE.Vector3(x, y, -z), new THREE.Vector3(-x, y, -z),
  ];
  return mansionRoof([
    ring(hw, 0, hd), ring(hw - .50, .25, hd - .50), ring(hw - .92, .67, hd - .92),
    ring(ridgeX, rise, ridgeZ),
  ]);
}

function mansionTent(radius: number, rise: number, sides: number): THREE.BufferGeometry {
  return mansionRoof([[radius, 0], [radius * .82, rise * .08], [radius * .63, rise * .22], [0, rise]]
    .map(([r, y]) => Array.from({ length: sides }, (_, i) => {
      const angle = i * Math.PI * 2 / sides;
      return new THREE.Vector3(r * Math.sin(angle), y, r * Math.cos(angle));
    })));
}

function mansionDrum(radius: number, height: number, sides: number): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(radius, radius, height, sides);
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.PI * radius, uv.getY(i) * height / 2);
  return geometry;
}

/** A projecting brick surround, with the rectangular panes set back behind the face of the arch. */
function mansionWindows(b: Bucket, p: Place, y: number, width: number, height: number, paired: boolean): void {
  const half = width / 2, rise = paired ? .38 : .25, rim = paired ? .15 : .10;
  const spring = height + .12;
  const outline = new THREE.Shape();
  outline.moveTo(-half, 0);
  outline.lineTo(-half, spring);
  outline.quadraticCurveTo(0, spring + 2 * rise, half, spring);
  outline.lineTo(half, 0);
  outline.lineTo(half - rim, 0);
  outline.lineTo(half - rim, spring);
  outline.quadraticCurveTo(0, spring + 2 * (rise - rim), rim - half, spring);
  outline.lineTo(rim - half, 0);
  outline.closePath();
  const arch = new THREE.ExtrudeGeometry(outline, { depth: .24, bevelEnabled: false, curveSegments: 10 });
  const uv = arch.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 2, uv.getY(i) / 2);
  b.add('brickRed', arch, T(p, 0, y, 0), '#f4dbce');

  const glass = paired ? width * .34 : width - 2 * rim - .06;
  if (paired) b.add('brickRed', boxGeo(.17, spring + rise - .15, .14, 2), T(p, 0, y + (spring + rise - .15) / 2, .07), '#e2c4b7');
  for (const x of paired ? [-width * .21, width * .21] : [0]) {
    b.add('flat', planeGeo(glass + .08, height + .08), T(p, x, y + height / 2, .035), '#422e29');
    b.add('bigWin', planeGeo(glass, height), T(p, x, y + height / 2, .047), '#ddd8d1');
    b.add('concrete', boxGeo(glass + .17, .09, .25), T(p, x, y - .025, .125), '#bcb1a6');
  }
}

/** Rafail's two-storey brick house. The street front is local +z and the gate is off to local −x. */
export function brickMansion(b: Bucket, p: Place, cols: Collider[]): void {
  const base = .68, eave = 7.10, belt = 3.76;
  const x = .30, z = -.30, w = 10.30, d = 9.40;
  const front = z + d / 2, left = x - w / 2, right = x + w / 2;
  const plinth = '#514c4b', roof = '#a44942', fascia = '#aa9382';
  const face = (lx: number, lz: number, turn = 0): Place => {
    const pos = new THREE.Vector3().setFromMatrixPosition(T(p, lx, 0, lz));
    return { x: pos.x, y: pos.y, z: pos.z, rot: p.rot + turn };
  };

  b.add('concrete', boxGeo(w + .5, 3, d + .5), T(p, x, base - 1.5, z), plinth);
  b.add('brickRed', boxGeo(w, eave - base, d, 2), T(p, x, (base + eave) / 2, z));
  b.add('brickRed', boxGeo(w + .26, .18, d + .26, 2), T(p, x, belt, z), '#d1ada0');
  b.add('brickRed', boxGeo(w + .18, .10, d + .18, 2), T(p, x, belt + .15, z), '#e8cabc');
  b.add('brickRed', boxGeo(w + .32, .23, d + .32, 2), T(p, x, eave - .19, z), '#d1ada0');
  b.add('flat', boxGeo(w + 1.08, .14, d + 1.08), T(p, x, eave - .065, z), fascia);
  b.add('slate', mansionHip(w / 2 + .58, d / 2 + .58, 5.95, 2.15, 0), T(p, x, eave, z), roof);
  // The cross hip penetrates the main slope and lifts the silhouette at the back corner.
  b.add('slate', mansionHip(2.25, 3.40, 5.59, 0, .55), T(p, -3.15, eave + .11, -1.75), roof);
  b.add('brickRed', boxGeo(.66, 3.05, .66, 2), T(p, -2.45, 11.47, -1.96));
  b.add('concrete', boxGeo(.84, .14, .84), T(p, -2.45, 13.04, -1.96), '#75675e');

  for (const sill of [1.22, 4.24]) {
    for (const lx of [-2.59, 3.44]) mansionWindows(b, face(lx, front + .012), sill, 2.23, 1.68, true);
    for (const lz of [-2.34, 1.75]) mansionWindows(b, face(right + .012, lz, Math.PI / 2), sill, 2.21, 1.68, true);
    for (const lx of [-2.31, 2.91]) mansionWindows(b, face(lx, z - d / 2 - .012, Math.PI), sill, 2.18, 1.58, true);
  }
  for (const lz of [-2.12, 2.57]) mansionWindows(b, face(left - .012, lz, -Math.PI / 2), 4.24, 2.19, 1.68, true);

  const projections = [
    { x: .34, z: 4.26, r: 1.61, eave: 8.14, rise: 4.99, sides: 12, windowFaces: [-2, -1, 0, 1], upper: true },
    { x: -4.78, z: 2.17, r: 1.66, eave: 3.83, rise: 2.45, sides: 10, windowFaces: [-3, -2, -1], upper: false },
  ];
  cols.push(boxCollider(p, x, z, w + .5, d + .5));
  for (const drum of projections) {
    const { x: lx, z: lz, r, eave: top, rise, sides } = drum;
    b.add('concrete', mansionDrum(r + .13, 3, sides), T(p, lx, base - 1.49, lz), plinth);
    b.add('brickRed', mansionDrum(r, top - base, sides), T(p, lx, (top + base) / 2, lz));
    if (drum.upper) {
      b.add('brickRed', mansionDrum(r + .13, .16, sides), T(p, lx, belt, lz), '#d1ada0');
      b.add('brickRed', mansionDrum(r + .09, .08, sides), T(p, lx, belt + .15, lz), '#e8cabc');
    }
    b.add('brickRed', mansionDrum(r + .18, .20, sides), T(p, lx, top - .20, lz), '#d1ada0');
    b.add('flat', mansionDrum(r + .37, .14, sides), T(p, lx, top - .065, lz), fascia);
    b.add('slate', mansionTent(r + .41, rise, sides), T(p, lx, top, lz), roof);
    for (const panel of drum.windowFaces) {
      const angle = (panel + .5) * Math.PI * 2 / sides;
      const apothem = r * Math.cos(Math.PI / sides) + .012;
      const pf = face(lx + apothem * Math.sin(angle), lz + apothem * Math.cos(angle), angle);
      const width = 2 * r * Math.sin(Math.PI / sides) - .10;
      mansionWindows(b, pf, 1.22, width, 1.58, false);
      if (drum.upper) mansionWindows(b, pf, 4.24, width, 1.79, false);
    }
    cols.push({ ...boxCollider(p, lx, lz, 0, 0), r: r + .13, box: false });
  }

  const entry = face(left, -2.12, -Math.PI / 2);
  b.add('brickRed', boxGeo(1.92, 2.69, .27, 2), T(entry, 0, base + 1.26, .10), '#d1ada0');
  b.add('door', planeGeo(1.44, 2.33), T(entry, 0, base + 1.165, .24));
  for (let step = 0; step < 3; step++)
    b.add('concrete', boxGeo(2.22, .23, 1.74 - step * .46), T(entry, 0, .115 + step * .23, .77 - step * .23), '#999081');
  cols.push(boxCollider(p, left - .77, -2.12, 1.74, 2.22));
}

/** Oversized solid metal gates, local +z facing the street. */
export function mansionGate(b: Bucket, p: Place, cols: Collider[]): void {
  for (const x of [-3.7, 3.7]) {
    b.add('brickRed', boxGeo(.65, 3.5, .65), T(p, x, 1.55, 0));
    b.add('concrete', boxGeo(.85, .18, .85), T(p, x, 3.38, 0), '#d4c4aa');
  }
  for (const x of [-1.8, 1.8]) {
    b.add('flat', boxGeo(3.55, 2.8, .12), T(p, x, 1.5, 0), '#293c34');
    b.add('flat', boxGeo(3.3, .08, .08), T(p, x, 2.45, .09), '#b6a57b');
  }
  cols.push(boxCollider(p, 0, 0, 8.1, .7));
}

const LOGS = ['#a89a86', '#9a8a76', '#b8a48a', '#8e7e6a', '#a3917a'];
const PAINTED = ['#86a8c8', '#9cb88a', '#d6c48e', '#c8d0c0'];
const IRON = ['#4f7a4a', '#9a3a2c', '#45688c', '#3e6a5a', '#7a2e26'];
const SLATE = ['#a9aaa2', '#b8b8b0', '#9a9a92'];

/** A triangle facing +z, base on y = 0 from -w/2 to w/2, apex at `rise`; uv (0,0) (1,0) (0.5,1). */
function triangle(w: number, rise: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-w / 2, 0, 0, w / 2, 0, 0, 0, rise, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
  g.computeVertexNormals();
  return g;
}

export interface HouseOpts {
  /** Which way (local ±x) the yard and the gate are: the glazed veranda and the porch go there. */
  yard: 1 | -1;
  lit: boolean;
  /** Nobody lives here any more: the windows boarded up, the paint long gone. */
  abandoned?: boolean;
  w?: number;
  d?: number;
  /** Force the TV aerial on the roof (most houses have one anyway). */
  aerial?: boolean;
  /** An anonymous, occupied lot. Omit for authored houses and the empty yard. */
  variant?: UrmanlyHouseVariant;
  /** Centre and street-facing rotation of the wicket, plus the yard's terrain sampler. */
  approach?: { wicket: Place; terrainAt: (x: number, z: number) => number };
}

const HOUSE_VARIANTS = {
  'slate-veranda': {
    rise: .46, roof: 'slate', roofTint: '#a6a8a3', wall: 'logs', wallTint: '#aa9b86',
    gable: '#a69883', trim: '#ded4bf', annex: '#b7b19a', windows: 3, glazing: 4, width: 2.25, depth: .54,
  },
  'metal-seni': {
    rise: .24, roof: 'metalRoof', roofTint: '#64796a', wall: 'boards', wallTint: '#b7bda8',
    gable: '#b4b6a0', trim: '#ddd9cb', annex: '#a2ab97', windows: 2, glazing: 1, width: 1.90, depth: .34,
  },
  'hip-porch': {
    rise: .34, roof: 'metalRoof', roofTint: '#79635d', wall: 'logs', wallTint: '#998d7d',
    gable: '#998a78', trim: '#c9b9a7', annex: '#95816a', windows: 2, glazing: 0, width: 1.85, depth: .29,
  },
} as const;

export type UrmanlyHouseVariant = keyof typeof HOUSE_VARIANTS;

/**
 * A Bashkir log house (бура өй), gable-end to the street (local +z): on a stone plinth, three
 * windows in carved surrounds with open painted shutters, the boarded gable with a sun on it, an
 * iron or slate roof, a glazed veranda (сени) on the yard side with its porch. Returns its footprint.
 */
export function folkHouse(b: Bucket, p: Place, r: RNG, m: FolkMats, cols: Collider[], o: HouseOpts): { w: number; d: number } {
  const w = o.w ?? rand(r, 6.4, 7.2), d = o.d ?? rand(r, 7.6, 9), hw = rand(r, 2.7, 3.0), base = 0.6;
  // Keep the original draws even when the variant uses a fixed finish. The street's RNG also lays out later lots.
  const painted = !o.abandoned && r() < 0.22;
  const wallTint = painted ? pick(r, PAINTED) : o.abandoned ? '#8a7e6e' : pick(r, LOGS);
  const rise = w * rand(r, 0.42, 0.52);
  const iron = !o.abandoned && r() < 0.6;
  const roofTint = iron ? pick(r, IRON) : o.abandoned ? '#8e8e86' : pick(r, SLATE);
  const aerial = !o.abandoned && (o.aerial ?? r() < 0.7);
  if (o.variant && !o.abandoned) {
    anonymousHouse(b, p, cols, o, o.variant, w, d, hw, base, aerial);
    return { w, d };
  }
  // Deep concrete foundation plinth extending 2.4m down into the earth (no gaps under any terrain slope)
  b.add('concrete', boxGeo(w + 0.36, 2.4, d + 0.36), T(p, 0, base - 1.2, 0), o.abandoned ? '#8a867c' : '#948e82');
  // Rustic zavalinka skirting along the base of the log walls
  b.add('boards', boxGeo(w + 0.54, 0.44, d + 0.54), T(p, 0, base - 0.22, 0), o.abandoned ? '#726452' : '#645442');
  b.add(painted ? 'boards' : 'logs', boxGeo(w, hw, d, 2), T(p, 0, base + hw / 2, 0), wallTint);
  if (!painted) for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add('woodEnds', boxGeo(0.34, hw, 0.34, 0.6), T(p, sx * (w / 2 + 0.07), base + hw / 2, sz * (d / 2 + 0.07)), '#b0a084');
  // the frieze under the eaves in the carving's white; a board-clad house has white corner boards too
  if (!o.abandoned) {
    b.add('flat', boxGeo(w + 0.5, 0.22, 0.06), T(p, 0, base + hw - 0.08, d / 2 + 0.12), m.trim);
    if (painted) for (const sx of [-1, 1]) b.add('flat', boxGeo(0.16, hw, 0.16), T(p, sx * (w / 2 + 0.03), base + hw / 2, d / 2 + 0.03), m.trim);
  }
  const { roof, gables } = gableRoof(w, d, rise, 0.55);
  b.add(iron ? 'metalRoof' : 'slate', roof, T(p, 0, base + hw, 0), roofTint);
  b.add('boards', gables, T(p, 0, base + hw, 0), o.abandoned ? '#8a7e6e' : '#b8a888');
  if (!o.abandoned) b.add(m.gable, triangle(w, rise), T(p, 0, base + hw, d / 2 + 0.04));
  // the street windows
  const wy = base + hw * 0.52;
  const win = o.lit ? m.winLit : m.win;
  for (const x of [-w * 0.31, 0, w * 0.31]) {
    if (o.abandoned) {
      b.add('boards', planeGeo(1.1, 1.4), T(p, x, wy, d / 2 + 0.03), '#6e6354');
      for (const a of [0.7, -0.7]) b.add('boards', boxGeo(1.5, 0.14, 0.04), T(p, x, wy, d / 2 + 0.07, 0, 0, a), '#7a6e5c');
    } else b.add(win, planeGeo(1.95, 1.95), T(p, x, wy, d / 2 + 0.05));
  }
  // side windows, away from the veranda
  for (const z of [-d * 0.05, d * 0.28]) {
    if (o.abandoned) b.add('boards', planeGeo(1.0, 1.3), T(p, -o.yard * (w / 2 + 0.03), wy, z, 0, -o.yard * Math.PI / 2), '#6e6354');
    else b.add(win, planeGeo(1.75, 1.75), T(p, -o.yard * (w / 2 + 0.05), wy, z, 0, -o.yard * Math.PI / 2));
  }
  // the chimney, and on most roofs the aerial
  b.add('brickRed', boxGeo(0.55, 1.5, 0.55), T(p, -o.yard * w * 0.16, base + hw + rise * 0.6, -d * 0.1), o.abandoned ? '#8a6a5a' : undefined);
  if (aerial) {
    const top = base + hw + rise;
    b.add('flat', boxGeo(0.05, 2.8, 0.05), T(p, o.yard * w * 0.12, top + 0.7, d * 0.18), '#4a4a4a');
    for (let i = 0; i < 4; i++) b.add('flat', boxGeo(1.1 - i * 0.18, 0.03, 0.03), T(p, o.yard * w * 0.12, top + 1.2 + i * 0.35, d * 0.18), '#4a4a4a');
  }
  // the veranda on the yard side: boarded below, a band of small panes, a lean-to roof; the porch at its front
  const vw = 2.5, vd = d * 0.55, vz = -d * 0.12, vx = o.yard * (w / 2 + vw / 2);
  // Deep concrete foundation under veranda down to -1.8m
  b.add('concrete', boxGeo(vw + 0.3, 2.4, vd + 0.3), T(p, vx, base - 1.2, vz), o.abandoned ? '#8a867c' : '#948e82');
  b.add('boards', boxGeo(vw + 0.48, 0.44, vd + 0.48), T(p, vx, base - 0.22, vz), o.abandoned ? '#726452' : '#645442');
  b.add('boards', boxGeo(vw, 2.5, vd, 1), T(p, vx, base + 1.05, vz), o.abandoned ? '#7e7464' : '#d8d0b8');
  if (!o.abandoned) {
    for (let k = 0; k < 4; k++) b.add('winWhite', planeGeo(vd / 4 - 0.12, 0.8), T(p, vx + o.yard * (vw / 2 + 0.02), base + 1.6, vz - vd / 2 + (k + 0.5) * (vd / 4), 0, o.yard * Math.PI / 2));
    b.add('flat', boxGeo(0.06, 0.1, vd + 0.1), T(p, vx + o.yard * (vw / 2 + 0.03), base + 2.05, vz), m.base);
  }
  b.add('slate', boxGeo(vw + 0.6, 0.06, vd + 0.6), T(p, vx + o.yard * 0.15, base + 2.45, vz, 0, 0, -o.yard * 0.22), '#a0a098');
  // Porch foundation and multi-tier steps reaching ground level
  b.add('concrete', boxGeo(1.4, 2.2, 1.6), T(p, vx, base - 1.1, vz + vd / 2 + 0.75), '#8a8478');
  b.add('boards', boxGeo(1.36, 0.3, 1.0), T(p, vx, base - 0.15, vz + vd / 2 + 0.55), '#8a7a60');
  b.add('boards', boxGeo(1.36, 0.22, 0.5), T(p, vx, base - 0.34, vz + vd / 2 + 1.15), '#827258');
  b.add('boards', boxGeo(1.42, 0.22, 0.5), T(p, vx, base - 0.52, vz + vd / 2 + 1.5), '#74644e');
  // Porch roof and pillars
  b.add('flat', boxGeo(1.6, 0.06, 1.5), T(p, vx, base + 2.1, vz + vd / 2 + 0.7, 0.2, 0, 0), m.base);
  for (const sx of [-0.7, 0.7]) b.add('flat', boxGeo(0.08, 2.2, 0.08), T(p, vx + sx, base + 1.0, vz + vd / 2 + 1.3), m.trim);
  // Porch railing
  b.add('flat', boxGeo(0.06, 0.08, 1.3), T(p, vx + o.yard * 0.7, base + 0.75, vz + vd / 2 + 0.7), m.trim);
  for (let bi = 0; bi < 3; bi++) b.add('flat', boxGeo(0.04, 0.7, 0.04), T(p, vx + o.yard * 0.7, base + 0.38, vz + vd / 2 + 0.35 + bi * 0.38), m.trim);
  cols.push(boxCollider(p, 0, 0, w + 0.4, d + 0.4), boxCollider(p, vx, vz + 0.6, vw, vd + 1.4));
  return { w, d };
}

function anonymousRoof(b: Bucket, p: Place, w: number, d: number, eave: number, variant: UrmanlyHouseVariant): number {
  const style = HOUSE_VARIANTS[variant];
  const rise = w * style.rise, over = .36, drop = over * rise / (w / 2);
  const at = T(p, 0, eave, 0);
  if (variant === 'hip-porch') {
    const ring = (x: number, y: number, z: number) => [
      new THREE.Vector3(-x, y, z), new THREE.Vector3(x, y, z),
      new THREE.Vector3(x, y, -z), new THREE.Vector3(-x, y, -z),
    ];
    const roof = mansionRoof([
      ring(w / 2 + over, -drop, d / 2 + over), ring(w / 2, 0, d / 2), ring(0, rise, d / 2 - w * .38),
    ]);
    b.add(style.roof, roof, at, style.roofTint);
    b.add('boards', boxGeo(w + .44, .13, d + .44), T(p, 0, eave - .15, 0), style.gable);
    return eave + rise;
  }

  const { roof, gables } = gableRoof(w, d, rise, over);
  // Continue the pitch down past the walls so the windboards and gable meet the roof.
  const pos = roof.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) === 0) pos.setY(i, -drop);
  roof.computeVertexNormals();
  if (variant === 'metal-seni') {
    const uv = gables.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), uv.getX(i));
  }
  b.add(style.roof, roof, at, style.roofTint);
  b.add('boards', gables, at, style.gable);
  const angle = Math.atan2(rise, w / 2), rake = Math.hypot(w / 2 + over, rise + drop);
  for (const face of [-1, 1]) for (const side of [-1, 1]) {
    b.add('boards', boxGeo(rake, .13, .08), T(p, side * (w / 2 + over) / 2, eave + (rise - drop) / 2 - .05,
      face * (d / 2 + over - .04), 0, 0, -side * angle), style.trim);
  }
  const ventY = eave + rise * .40, ventW = variant === 'metal-seni' ? .76 : .46;
  b.add('flat', planeGeo(ventW, .38), T(p, 0, ventY, d / 2 + .021), '#49453d');
  for (const y of [-.11, 0, .11]) {
    b.add('boards', boxGeo(ventW + .05, .035, .06), T(p, 0, ventY + y, d / 2 + .035), style.trim);
  }
  return eave + rise;
}

function plainWindow(b: Bucket, front: THREE.Matrix4, w: number, h: number, tint: string, lit: boolean): void {
  b.add(lit ? 'bigWinLit' : 'bigWin', planeGeo(w, h), front, tint);
  b.add('boards', boxGeo(w + .15, .08, .15), front.clone().multiply(new THREE.Matrix4().makeTranslation(0, -h / 2, .037)), tint);
}

function anonymousHouse(b: Bucket, p: Place, cols: Collider[], o: HouseOpts, variant: UrmanlyHouseVariant,
  w: number, d: number, height: number, base: number, aerial: boolean): void {
  const style = HOUSE_VARIANTS[variant], yard = o.yard, eave = base + height;
  const skirt = variant === 'metal-seni' ? '#787d6c' : '#706153';
  b.add('concrete', boxGeo(w + .36, 2.4, d + .36), T(p, 0, base - 1.2, 0), '#948e82');
  b.add('boards', boxGeo(w + .46, .33, d + .46), T(p, 0, base - .165, 0), skirt);
  b.add(style.wall, boxGeo(w, height, d, 2), T(p, 0, base + height / 2, 0), style.wallTint);
  for (const side of [-1, 1]) for (const end of [-1, 1]) {
    const corner = style.wall === 'logs' ? .30 : .14;
    b.add(style.wall === 'logs' ? 'woodEnds' : 'boards', boxGeo(corner, height, corner, .6),
      T(p, side * (w / 2 + .035), base + height / 2, end * (d / 2 + .035)), style.wall === 'logs' ? style.wallTint : style.trim);
  }
  const top = anonymousRoof(b, p, w, d, eave, variant);
  b.add('brickRed', boxGeo(.50, 1.62, .50), T(p, -yard * w * .13, top - .40, -d * .19));
  if (aerial) {
    b.add('flat', boxGeo(.043, 1.75, .043), T(p, 0, top + .82, d * .12), '#51514c');
    for (let i = 0; i < 3; i++)
      b.add('flat', boxGeo(.90 - i * .17, .026, .026), T(p, 0, top + 1.07 + i * .23, d * .12), '#51514c');
  }

  const wy = base + height * .52, front = d / 2;
  const offsets = style.windows === 3 ? [-.29, 0, .29] : [-.239, .239];
  for (const x of offsets) {
    const repaired = variant === 'hip-porch' && x * yard > 0;
    plainWindow(b, T(p, x * w, wy, front + .025), style.windows === 3 ? 1.12 : 1.53,
      variant === 'metal-seni' ? 1.23 : 1.50, repaired ? '#ede6d7' : style.trim, o.lit);
  }
  if (variant === 'slate-veranda') {
    // A short run of recently replaced boards below the end window.
    b.add('boards', boxGeo(1.43, .28, .048, .82), T(p, -yard * w * .29, base + .17, front + .024), '#aa997c');
  }
  for (const z of [-d * .24, d * .23])
    plainWindow(b, T(p, -yard * (w / 2 + .025), wy, z, 0, -yard * Math.PI / 2), 1.09, 1.28, style.trim, o.lit);
  cols.push(boxCollider(p, 0, 0, w + .46, d + .46));

  const aw = style.width, ad = style.depth * d, az = d * .15 - ad / 2;
  const ax = yard * (w / 2 + aw / 2), entryZ = az + ad / 2;
  const outerTop = base + 2.21, drop = .43, tilt = Math.atan2(drop, aw);
  const porch = variant === 'hip-porch';
  b.add('concrete', boxGeo(aw + .26, 2.4, ad + .26), T(p, ax, base - 1.24, az), '#948e82');
  b.add('boards', boxGeo(aw + .17, .18, ad + .17), T(p, ax, base - .09, az), style.annex);
  if (porch) {
    for (const z of [az - ad / 2 + .11, entryZ - .12])
      b.add('boards', boxGeo(.14, 2.24, .14), T(p, ax + yard * (aw / 2 - .12), base + 1.12, z), style.trim);
    b.add('boards', boxGeo(.11, .12, ad - .13), T(p, ax + yard * (aw / 2 - .12), base + .91, az), style.annex);
    b.add('door', planeGeo(1.02, 1.97), T(p, yard * (w / 2 + .023), base + .985, az, 0, yard * Math.PI / 2));
  } else {
    const walls = boxGeo(aw, outerTop - base, ad);
    const pos = walls.attributes.position;
    for (let i = 0; i < pos.count; i++) if (pos.getY(i) > 0) pos.setY(i, pos.getY(i) + drop * (.5 - yard * pos.getX(i) / aw));
    walls.computeVertexNormals();
    b.add('boards', walls, T(p, ax, (outerTop + base) / 2, az), style.annex);
    const bay = ad / style.glazing;
    for (let i = 0; i < style.glazing; i++) {
      plainWindow(b, T(p, ax + yard * (aw / 2 + .023), base + 1.47, az - ad / 2 + bay * (i + .5), 0, yard * Math.PI / 2),
        Math.min(1.05, bay - .12), style.glazing === 1 ? .58 : .91, style.trim, o.lit);
    }
    b.add('flat', planeGeo(1.13, 2.06), T(p, ax, base + 1.03, entryZ + .022), style.trim);
    b.add('door', planeGeo(.96, 1.95), T(p, ax, base + .975, entryZ + .03));
  }
  cols.push(boxCollider(p, ax, az, aw + .18, ad + .18));
  b.add(style.roof, boxGeo(Math.hypot(aw, drop) + .37, .08, ad + (porch ? .93 : .42)),
    T(p, ax, outerTop + drop / 2 + .047, az + (porch ? .22 : 0), 0, 0, -yard * tilt), style.roofTint);

  const landing = .48, tread = .31, stepZ = entryZ + landing + 3 * tread;
  const frame = T(p), foot = new THREE.Vector3(ax, 0, stepZ).applyMatrix4(frame);
  const ground = Math.min(base - .12, (o.approach?.terrainAt(foot.x, foot.z) ?? p.y) - p.y);
  const stepBase = Math.min(-1.3, ground);
  for (let i = 0; i <= 3; i++) {
    const depth = i === 0 ? landing : tread;
    const z = i === 0 ? entryZ + landing / 2 : entryZ + landing + (i - .5) * tread;
    const y = base - (base - ground) * i / 4;
    b.add(i === 0 ? 'boards' : 'concrete', boxGeo(1.30, y - stepBase, depth),
      T(p, ax, (y + stepBase) / 2, z), i === 0 ? style.annex : '#9b9284');
  }
  cols.push(boxCollider(p, ax, (entryZ + stepZ) / 2, 1.30, stepZ - entryZ));
  if (o.approach) houseWalk(b, frame, ax, stepZ, o.approach);
}

/** Continue the wicket wear inside the fence, ending square against the bottom tread. */
function houseWalk(b: Bucket, frame: THREE.Matrix4, x: number, z: number, approach: NonNullable<HouseOpts['approach']>): void {
  const { wicket, terrainAt } = approach;
  const start = new THREE.Vector3(0, 0, -.48).applyMatrix4(T(wicket)).applyMatrix4(frame.clone().invert());
  if (start.z <= z) return;
  const length = Math.hypot(start.x - x, start.z - z);
  const path = new THREE.PlaneGeometry(1, 1, 4, Math.ceil(length / .27));
  path.rotateX(-Math.PI / 2);
  const pos = path.attributes.position, uv = path.attributes.uv, point = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getZ(i) + .5, across = pos.getX(i);
    const width = .60 + .12 * Math.sin(Math.PI * t) - .16 * t;
    const center = x + (start.x - x) * t * t * (3 - 2 * t);
    point.set(center + across * width, 0, z - .035 + (start.z - z + .035) * t).applyMatrix4(frame);
    pos.setXYZ(i, point.x, terrainAt(point.x, point.z) + .028, point.z);
    uv.setXY(i, point.x / 2.5, point.z / 2.5);
  }
  path.computeVertexNormals();
  b.add('dirt', path, undefined, '#bdb09b');
}

/**
 * Broad Bashkir yard gates (капка) facing local +z: a wicket and two leaves in one painted face,
 * thick posts, and a little iron roof over them all.
 */
export function folkGate(b: Bucket, p: Place, m: FolkMats, cols: Collider[], open = false): void {
  if (open) {
    // Static open leaves, folded into the yard. Visual and collision openings agree.
    for (const side of [-1, 1]) {
      b.add(m.gate, planeGeo(2.3, 2.1), T(p, side * 2.3, 1.15, -1.15, 0, side * Math.PI / 2));
      b.add('boards', boxGeo(.08, 2.1, 2.3, 1), T(p, side * 2.3, 1.15, -1.15), '#8a7a62');
      cols.push(boxCollider(p, side * 2.3, -1.15, .2, 2.3));
    }
  } else {
    b.add(m.gate, planeGeo(4.6, 2.1), T(p, 0, 1.15, 0.05));
    b.add('boards', boxGeo(4.6, 2.1, 0.08, 1), T(p, 0, 1.15, 0), '#8a7a62');
    cols.push(boxCollider(p, 0, 0, 5.1, 0.4));
  }
  for (const x of open ? [-2.42, 2.42] : [-2.42, -1.3, 2.42]) {
    b.add('flat', boxGeo(0.24, 2.9, 0.24), T(p, x, 1.45, 0), m.base);
    b.add('flat', boxGeo(0.3, 0.12, 0.3), T(p, x, 2.92, 0), m.trim);
    if (open) cols.push(boxCollider(p, x, 0, .3, .3));
  }
  b.add('flat', boxGeo(5.2, 0.16, 0.3), T(p, 0, 2.62, 0), m.trim);
  for (const s of [-1, 1]) b.add('metalRoof', boxGeo(5.6, 0.05, 0.62), T(p, 0, 3.08, s * 0.26, s * 0.6, 0, 0), '#4f7a4a');
  b.add('flat', boxGeo(5.6, 0.08, 0.08), T(p, 0, 3.25, 0), m.trim);
}

/** Mityai's sidecar bike: exposed wheels, tank and bars read from a passing cab. */
export function neighbourMotorcycle(b: Bucket, p: Place, cols: Collider[]): void {
  for (const x of [-.85, .85]) {
    b.add('flat', new THREE.TorusGeometry(.34, .09, 6, 14), T(p, x, .43, 0), '#242522');
    b.add('flat', new THREE.CylinderGeometry(.22, .22, .06, 10), T(p, x, .43, 0, Math.PI / 2), '#8b8980');
  }
  b.add('flat', boxGeo(1.65, .12, .16), T(p, 0, .53, 0), '#44463b');
  b.add('flat', boxGeo(.55, .38, .42), T(p, .15, .98, 0), '#883c2e');
  b.add('flat', boxGeo(.65, .15, .4), T(p, -.42, 1.05, 0), '#292822');
  b.add('flat', boxGeo(.4, .35, .35), T(p, -.05, .64, 0), '#777970');
  b.add('flat', boxGeo(.08, .85, .1), T(p, .78, .8, 0, 0, 0, .15), '#676b61');
  b.add('flat', boxGeo(.08, .08, .72), T(p, .65, 1.24, 0), '#777970');
  b.add('flat', boxGeo(1.2, .45, .65), T(p, -.15, .65, .75), '#4f624b');
  b.add('flat', boxGeo(.48, .12, .46), T(p, -.4, .89, .75), '#302f28');
  b.add('flat', new THREE.TorusGeometry(.3, .09, 6, 14), T(p, -.3, .39, 1.1), '#242522');
  cols.push(boxCollider(p, 0, .45, 2.6, 1.9));
}

/** Rinat's unfinished cot: pale timber and a clear row of slats, no animation. */
export function neighbourCot(b: Bucket, p: Place, cols: Collider[]): void {
  b.add('boards', boxGeo(1.55, .12, .85), T(p, 0, .52, 0), '#d7bd8c');
  for (const x of [-.72, .72]) for (const z of [-.37, .37])
    b.add('boards', boxGeo(.09, 1.3, .09), T(p, x, .7, z), '#e0c99e');
  for (const z of [-.37, .37]) {
    b.add('boards', boxGeo(1.55, .09, .09), T(p, 0, 1.3, z), '#e0c99e');
    for (let x = -.55; x <= .56; x += .22)
      b.add('boards', boxGeo(.045, .72, .045), T(p, x, .91, z), '#e0c99e');
  }
  for (const x of [-.72, .72]) b.add('boards', boxGeo(.08, .6, .8), T(p, x, .96, 0), '#d7bd8c');
  b.add('boards', boxGeo(.8, .06, .15), T(p, 1.05, .08, .05, 0, .3), '#bda575');
  cols.push(boxCollider(p, 0, 0, 1.65, .95));
}

/** The bathhouse at the bottom of the garden: a squat log box, a tiny window, a stovepipe. */
export function munca(b: Bucket, p: Place, r: RNG, cols: Collider[]): void {
  const w = rand(r, 2.8, 3.4), d = rand(r, 3.2, 4), h = 2.1;
  b.add('logs', boxGeo(w, h, d, 1.6), T(p, 0, h / 2 - 0.05, 0), pick(r, ['#8e7e6a', '#7e705e', '#9a8a76']));
  const { roof, gables } = gableRoof(w, d, 0.9, 0.3);
  b.add(r() < 0.5 ? 'slate' : 'boards', roof, T(p, 0, h - 0.05, 0), '#8a8a82');
  b.add('boards', gables, T(p, 0, h - 0.05, 0), '#7a6a56');
  b.add('winWhite', planeGeo(0.45, 0.4), T(p, w / 2 + 0.02, 1.3, -d * 0.2, 0, Math.PI / 2));
  b.add('door', planeGeo(0.8, 1.6), T(p, 0, 0.8, d / 2 + 0.02));
  b.add('rust', new THREE.CylinderGeometry(0.1, 0.1, 1.4, 6), T(p, -w * 0.2, h + 0.9, -d * 0.2));
  b.add('flat', new THREE.ConeGeometry(0.2, 0.18, 6), T(p, -w * 0.2, h + 1.68, -d * 0.2), '#3a3a38');
  b.add('woodEnds', boxGeo(1.6, 0.9, 0.6, 1.3), T(p, -w / 2 - 0.45, 0.45, 0, 0, Math.PI / 2, 0));
  cols.push(boxCollider(p, 0, 0, w, d));
}

/** A row of hives along local x: framed boxes on legs in bright paint, and an old log hive (колода) at the end. */
export function hives(b: Bucket, p: Place, n: number, r: RNG, cols: Collider[]): void {
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 1.2;
    const tint = pick(r, ['#e6c84a', '#6a9ac8', '#f0ece0', '#86b07a', '#d87a4a']);
    for (const lx of [-0.2, 0.2]) b.add('flat', boxGeo(0.06, 0.35, 0.06), T(p, x + lx, 0.17, 0), '#5c5040');
    b.add('boards', boxGeo(0.5, 0.55, 0.46), T(p, x, 0.62, 0), tint);
    b.add('flat', boxGeo(0.62, 0.07, 0.58), T(p, x, 0.93, 0, 0.06, 0, 0), '#8a8a82');
    b.add('flat', boxGeo(0.28, 0.04, 0.02), T(p, x, 0.42, 0.24), '#1a1a18');
  }
  const lx = ((n + 1) / 2) * 1.2;
  b.add('logs', new THREE.CylinderGeometry(0.28, 0.3, 1.2, 8), T(p, lx, 0.6, 0), '#8a7a62');
  b.add('boards', new THREE.ConeGeometry(0.42, 0.3, 4), T(p, lx, 1.35, 0, 0, Math.PI / 4, 0), '#7a6a56');
  cols.push(boxCollider(p, 0.6, 0, n * 1.2 + 1.4, 0.7));
}

/**
 * A shadoof well (журавль), the beam along local z: the log crib at z = 0, the post behind it, the
 * long arm up over the crib with the pole hanging from it, a log counterweight on the short arm.
 */
export function shadoof(b: Bucket, p: Place, cols: Collider[]): void {
  b.add('logs', boxGeo(1.1, 0.85, 1.1, 1), T(p, 0, 0.42, 0), '#8e7e6a');
  b.add('boards', boxGeo(1.2, 0.06, 0.6), T(p, 0, 0.9, -0.25), '#7a6a56');
  const post = -4.0, H = 4.2, th = 0.77, La = 5.6, Ls = 2.6;
  b.add('flat', new THREE.CylinderGeometry(0.13, 0.17, H, 6), T(p, 0, H / 2, post), '#5a4834');
  b.add('flat', boxGeo(0.06, 0.4, 0.06), T(p, 0.1, H + 0.1, post, 0, 0, 0.3), '#5a4834');
  b.add('flat', boxGeo(0.06, 0.4, 0.06), T(p, -0.1, H + 0.1, post, 0, 0, -0.3), '#5a4834');
  const ay = Math.sin(th), az = Math.cos(th), mid = (La - Ls) / 2;
  b.add('flat', new THREE.CylinderGeometry(0.06, 0.09, La + Ls, 5), T(p, 0, H + ay * mid, post + az * mid, Math.PI / 2 - th, 0, 0), '#6a5640');
  const tipY = H + ay * La, tipZ = post + az * La;
  b.add('flat', new THREE.CylinderGeometry(0.025, 0.025, tipY - 1.2, 4), T(p, 0, (tipY + 1.2) / 2, tipZ), '#5a4834');
  b.add('rust', new THREE.CylinderGeometry(0.14, 0.11, 0.3, 7), T(p, 0, 1.05, tipZ), '#7a7a72');
  b.add('logs', boxGeo(0.4, 0.4, 0.9), T(p, 0, H - ay * Ls - 0.1, post - az * Ls), '#7a6a56');
  cols.push({ x: p.x, z: p.z, r: 0.75, hw: 0, hd: 0, rot: 0, box: false });
  const pc = boxCollider(p, 0, post, 0.4, 0.4);
  cols.push({ ...pc, box: false, r: 0.25 });
}

/**
 * The village spring (шишма), facing local +z: a log crib in the bank with a pipe running into a
 * wooden trough, a little gabled roof on four posts over it, wet stones, a bench.
 */
export function spring(b: Bucket, p: Place, m: FolkMats, cols: Collider[]): void {
  b.add('logs', boxGeo(2.4, 1.1, 0.5, 1), T(p, 0, 0.55, -1.0), '#7e705e');
  b.add('rust', new THREE.CylinderGeometry(0.05, 0.05, 0.6, 6), T(p, 0, 0.8, -0.55, Math.PI / 2, 0, 0), '#6a6a66');
  b.add('flat', boxGeo(0.06, 0.45, 0.06), T(p, 0, 0.55, -0.24), '#9ab4c0');
  b.add('boards', boxGeo(1.8, 0.4, 0.55), T(p, 0, 0.3, 0.05), '#6a5a46');
  b.add('flat', boxGeo(1.6, 0.04, 0.4), T(p, 0, 0.47, 0.05), '#6a8a98');
  for (const [x, z] of [[-1.2, -1.1], [1.2, -1.1], [-1.2, 1.0], [1.2, 1.0]]) b.add('flat', boxGeo(0.14, 2.4, 0.14), T(p, x, 1.2, z), m.base);
  const { roof, gables } = gableRoof(3.0, 2.6, 0.9, 0.25);
  b.add('metalRoof', roof, T(p, 0, 2.4, 0, 0, Math.PI / 2, 0), '#4f7a4a');
  b.add('boards', gables, T(p, 0, 2.4, 0, 0, Math.PI / 2, 0), m.trim);
  b.add('flat', boxGeo(2.8, 0.2, 0.05), T(p, 0, 2.3, 1.08), m.trim);
  for (let i = 0; i < 9; i++) {
    const a = i * 0.7, d = 0.9 + (i % 3) * 0.35;
    b.add('flat', new THREE.DodecahedronGeometry(0.16 + (i % 2) * 0.08, 0), T(p, Math.cos(a) * d * 1.3, 0.04, 0.6 + Math.sin(a) * d * 0.5), '#6e6e66');
  }
  b.add('planks', boxGeo(1.5, 0.06, 0.36, 1), T(p, 1.9, 0.44, 0.6, 0, 0.2, 0), '#8a7a5e');
  for (const x of [1.35, 2.45]) b.add('flat', boxGeo(0.08, 0.44, 0.3), T(p, x, 0.22, 0.6 + (x - 1.9) * 0.2), '#5c5040');
  cols.push(boxCollider(p, 0, -0.1, 2.6, 2.4));
}

/**
 * The village mosque (мәсжет), its front to local +z: a log prayer hall on a plinth with tall
 * windows, a gabled iron roof, and over the entrance end the minaret rising from the roof itself —
 * a square base on the ridge, an octagonal drum with a gallery, a tented top and the crescent.
 */
export function mosque(b: Bucket, p: Place, m: FolkMats, cols: Collider[]): void {
  const W = 8, D = 11.5, H = 3.6, base = 0.7, roofC = '#3f7a4a';
  b.add('concrete', boxGeo(W + 0.4, 1.1, D + 0.4), T(p, 0, base - 0.55, 0), '#a49e90');
  b.add('logs', boxGeo(W, H, D, 2), T(p, 0, base + H / 2, 0), '#b8a48a');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add('woodEnds', boxGeo(0.34, H, 0.34, 0.6), T(p, sx * (W / 2 + 0.07), base + H / 2, sz * (D / 2 + 0.07)), '#b0a084');
  const rise = 2.6;
  const { roof, gables } = gableRoof(W, D, rise, 0.5);
  b.add('metalRoof', roof, T(p, 0, base + H, 0), roofC);
  b.add('boards', gables, T(p, 0, base + H, 0), '#e8e2d2');
  b.add(m.gable, triangle(W, rise), T(p, 0, base + H, D / 2 + 0.04));
  // tall windows down the sides, crowned in white
  for (const z of [-3.6, -1.2, 1.2, 3.6]) for (const sx of [-1, 1]) {
    b.add('winGreen', planeGeo(1.0, 1.9), T(p, sx * (W / 2 + 0.03), base + 1.9, z, 0, sx * Math.PI / 2));
    b.add('flat', boxGeo(0.06, 0.12, 1.3), T(p, sx * (W / 2 + 0.06), base + 2.95, z), m.trim);
  }
  // the entrance: double door, a porch under a little roof
  b.add('flat', boxGeo(1.7, 2.3, 0.06), T(p, 0, base + 1.15, D / 2 + 0.03), '#3f7a4a');
  b.add('flat', boxGeo(0.06, 2.3, 0.08), T(p, 0, base + 1.15, D / 2 + 0.07), m.trim);
  b.add('boards', boxGeo(3.2, 0.5, 1.8), T(p, 0, base - 0.3, D / 2 + 0.9), '#9a8a70');
  b.add('metalRoof', boxGeo(3.4, 0.06, 2.0), T(p, 0, base + 2.7, D / 2 + 1.0, 0.22, 0, 0), roofC);
  for (const x of [-1.4, 1.4]) b.add('flat', boxGeo(0.12, 2.6, 0.12), T(p, x, base + 1.2, D / 2 + 1.85), m.trim);
  // the minaret on the ridge over the entrance end
  const mz = D / 2 - 1.6, ridge = base + H + rise;
  b.add('boards', boxGeo(2.2, 1.9, 2.2), T(p, 0, ridge - 0.4, mz), '#e8e2d2');
  b.add('flat', boxGeo(2.5, 0.14, 2.5), T(p, 0, ridge + 0.55, mz), roofC);
  b.add('boards', new THREE.CylinderGeometry(0.85, 0.95, 2.4, 8), T(p, 0, ridge + 1.8, mz), '#e8e2d2');
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    b.add('flat', planeGeo(0.32, 0.9), T(p, Math.sin(a) * 0.92, ridge + 1.95, mz + Math.cos(a) * 0.92, 0, a, 0), '#2e3a44');
  }
  b.add('flat', new THREE.CylinderGeometry(1.25, 1.25, 0.14, 8), T(p, 0, ridge + 3.05, mz), roofC);
  b.add('flat', new THREE.CylinderGeometry(1.2, 1.2, 0.45, 8, 1, true), T(p, 0, ridge + 3.35, mz), m.trim);
  b.add('boards', new THREE.CylinderGeometry(0.6, 0.68, 1.3, 8), T(p, 0, ridge + 3.8, mz), '#e8e2d2');
  b.add('metalRoof', new THREE.ConeGeometry(0.78, 2.6, 8), T(p, 0, ridge + 5.75, mz), roofC);
  b.add('flat', new THREE.CylinderGeometry(0.03, 0.03, 0.9, 4), T(p, 0, ridge + 7.4, mz), '#d8b850');
  b.add('flat', new THREE.SphereGeometry(0.09, 6, 4), T(p, 0, ridge + 7.5, mz), '#d8b850');
  b.add('flat', new THREE.TorusGeometry(0.26, 0.045, 4, 10, Math.PI * 1.5), T(p, 0, ridge + 8.1, mz, 0, 0, Math.PI * 0.5), '#d8b850');
  cols.push(boxCollider(p, 0, 0.6, W + 0.4, D + 1.6));
}

/**
 * The cemetery (зират), centred on p, gate to local +z: a picket fence round it, a gate with an
 * arch and a crescent over it, the graves inside in their own little painted railings, with
 * board markers and posts topped by crescents. Returns spots inside for birches.
 */
export function zirat(b: Bucket, p: Place, r: RNG, cols: Collider[], ground: (x: number, z: number) => number): { x: number; z: number }[] {
  const W = 22, D = 18;
  const at = (lx: number, lz: number, turn = 0): Place => {
    const c = Math.cos(p.rot), s = Math.sin(p.rot);
    const x = p.x + lx * c + lz * s, z = p.z - lx * s + lz * c;
    return { x, y: ground(x, z), z, rot: p.rot + turn };
  };
  const side = (lx: number, lz: number, len: number, turn: number) => {
    const fp = at(lx, lz, turn);
    fence(b, fp, len, r);
    cols.push({ x: fp.x, z: fp.z, r: len / 2 + 0.3, hw: len / 2, hd: 0.15, rot: fp.rot, box: true });
  };
  side(-6.5, D / 2, 9, 0);
  side(6.5, D / 2, 9, 0);
  side(0, -D / 2, W, 0);
  side(-W / 2, 0, D, Math.PI / 2);
  side(W / 2, 0, D, Math.PI / 2);
  // the gate arch
  const g = at(0, D / 2);
  for (const x of [-2, 2]) b.add('flat', boxGeo(0.16, 2.8, 0.16), T(g, x, 1.4, 0), '#5f8fc4');
  b.add('flat', boxGeo(4.4, 0.4, 0.08), T(g, 0, 2.7, 0), '#5f8fc4');
  b.add('flat', new THREE.CylinderGeometry(0.02, 0.02, 0.6, 4), T(g, 0, 3.2, 0), '#c8c8c0');
  b.add('flat', new THREE.TorusGeometry(0.22, 0.04, 4, 10, Math.PI * 1.5), T(g, 0, 3.6, 0, 0, 0, Math.PI * 0.5), '#d8d8d0');
  // graves in rows, each in its railing, the markers at the head (west end)
  const free: { x: number; z: number }[] = [];
  for (let row = 0; row < 3; row++) for (let k = 0; k < 6; k++) {
    const lx = -8 + k * 3.2 + (r() - 0.5) * 0.6, lz = -5.5 + row * 4.6;
    if (r() < 0.25) { free.push(at(lx, lz)); continue; }
    const gp = at(lx, lz, Math.PI / 2);
    const tint = pick(r, ['#5f8fc4', '#86b07a', '#c8c8c0', '#3a6a5a']);
    for (const s of [-1, 1]) {
      b.add('flat', boxGeo(2.2, 0.06, 0.04), T(gp, 0, 0.6, s * 0.6), tint);
      b.add('flat', boxGeo(0.04, 0.06, 1.2), T(gp, s * 1.1, 0.6, 0), tint);
      for (const x of [-1.1, 0, 1.1]) b.add('flat', boxGeo(0.04, 0.62, 0.04), T(gp, x, 0.31, s * 0.6), tint);
    }
    b.add('flat', boxGeo(1.9, 0.18, 0.9), T(gp, 0, 0.06, 0), '#6a6a4a');
    if (r() < 0.55) {
      b.add('boards', boxGeo(0.22, 1.5, 0.12), T(gp, -0.85, 0.75, 0), '#8a7a62');
      b.add('flat', new THREE.TorusGeometry(0.12, 0.025, 4, 8, Math.PI * 1.5), T(gp, -0.85, 1.65, 0, 0, Math.PI / 2, Math.PI * 0.5), '#c8c8c0');
    } else {
      b.add('boards', boxGeo(0.12, 1.1, 0.5), T(gp, -0.85, 0.55, 0), '#8a7a62');
      b.add('boards', new THREE.ConeGeometry(0.3, 0.3, 4), T(gp, -0.85, 1.22, 0, 0, Math.PI / 4, 0), '#7a6a56');
    }
  }
  cols.push(boxCollider(p, 0, 0, W, D));
  return free;
}

/** A starling house on a tall pole. */
export function birdhouse(b: Bucket, p: Place): void {
  b.add('flat', new THREE.CylinderGeometry(0.04, 0.07, 6.5, 5), T(p, 0, 3.25, 0, 0.03, 0, 0), '#6a5a48');
  b.add('boards', boxGeo(0.26, 0.38, 0.26), T(p, 0, 6.6, 0.1), '#8a7a62');
  b.add('slate', boxGeo(0.36, 0.04, 0.36), T(p, 0, 6.82, 0.1, 0.2, 0, 0), '#7a7a72');
  b.add('flat', new THREE.CircleGeometry(0.05, 6), T(p, 0, 6.65, 0.235), '#1a1a18');
}

/** A livestock barn with a hay loft: plank walls, a pitched slate roof, hay showing in the open gable. */
export function barn(b: Bucket, p: Place, r: RNG, cols: Collider[]): void {
  const w = rand(r, 4.4, 5.6), d = rand(r, 5.5, 7), h = 2.4;
  b.add('boards', boxGeo(w, h, d, 2), T(p, 0, h / 2 - 0.05, 0), pick(r, ['#8a7e6a', '#7a6e5c', '#968a74']));
  const { roof, gables } = gableRoof(w, d, 1.5, 0.35);
  b.add('slate', roof, T(p, 0, h - 0.05, 0), '#9a9a92');
  b.add('boards', gables, T(p, 0, h - 0.05, 0), '#7a6e5c');
  b.add('hay', triangle(w * 0.6, 0.9), T(p, 0, h + 0.05, d / 2 + 0.03), '#e8dcc0');
  b.add('door', planeGeo(1.4, 1.9), T(p, w * 0.15, 0.95, d / 2 + 0.02));
  cols.push(boxCollider(p, 0, 0, w, d));
}
