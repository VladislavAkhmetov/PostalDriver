import * as THREE from 'three';
import { Bucket, boxGeo, gableRoof, mat, planeGeo } from '../core/geom';
import { pick, rand, RNG } from '../core/math';
import { CARVED_STYLES, carvedShell, entranceCanopy, houseBuilder, verandaWalls, verandaWindow } from './CarvedHouse';
import { ResidentProp } from './ResidentModel';

export interface Place { x: number; y: number; z: number; rot: number }

export interface Collider {
  x: number; z: number; r: number; hw: number; hd: number; rot: number; box: boolean;
  /** Yielding things (bushes, haystacks, people): little bounce, little damage. */
  soft?: boolean;
  /** Mass of a movable obstacle in kg; the van shoves it instead of being stopped dead. */
  mass?: number;
  /** World-space velocity of the obstacle (m/s) so moving obstacles impart impulse on collision. */
  vx?: number;
  vz?: number;
  /** A movable obstacle is told it was hit: unit normal pointing away from the van, impulse (N·s), closing speed (m/s). */
  hit?: (nx: number, nz: number, impulse: number, speed: number) => void;
}

export function T(p: Place, lx = 0, ly = 0, lz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return mat(p.x, p.y, p.z, 0, p.rot, 0).multiply(mat(lx, ly, lz, rx, ry, rz, sx, sy, sz));
}

/** Oriented box collider in world space for a local box centred at (lx, lz). */
export function boxCollider(p: Place, lx: number, lz: number, w: number, d: number): Collider {
  const c = Math.cos(p.rot), s = Math.sin(p.rot);
  return { x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c, r: Math.hypot(w, d) / 2, hw: w / 2, hd: d / 2, rot: p.rot, box: true };
}

export function izba(b: Bucket, p: Place, r: RNG, lit: boolean, cols: Collider[]): void {
  const w = rand(r, 5.6, 7), d = rand(r, 6.6, 8.6), height = rand(r, 2.6, 3.0);
  const kind = r();
  const brick = kind > .86;
  // The old brick walls skipped the wall tint and shutter rolls. Subsequent yards share this stream.
  const variation = brick ? (kind - .86) / .14 : r();
  r(); // roof pitch
  r(); // roof material
  r(); // roof tint
  r(); // gable tint
  r(); // window material
  r(); // trim tint
  r(); // shutter tint
  if (!brick) r(); // shutters
  const aerial = r() < .6;
  const style = CARVED_STYLES[Math.floor(kind * CARVED_STYLES.length)], base = .55;
  const frame = T(p), house = houseBuilder(b, frame);
  carvedShell(b, frame, { w, d, height, base, style, variation, yard: 1, lit, aerial, ordinary: true });

  const x = w / 2 + .75, z = -d * .18, porchD = 1.8, outerTop = base + 2.12, drop = .36;
  const trim = style === 2 ? '#488e76' : '#e3d8c1';
  house.box('boards', 1.5, .37, porchD, x, base - .185, z, '#a69276');
  if (style === 3) {
    verandaWalls(house, 1, x, z, 1.5, porchD, base, outerTop, drop, '#ac9276');
    verandaWindow(b, T(p, x + .77, base + 1.43, z, 0, Math.PI / 2), 1.57, .91, trim, lit);
    house.add('door', planeGeo(.96, 1.96), mat(x, base + .98, z + porchD / 2 + .013));
    house.box('boards', 1.16, .30, .39, x, .15, z + porchD / 2 + .195, '#b19a7a');
  } else {
    house.add('door', planeGeo(.98, 1.99), mat(w / 2 + .015, base + .995, z, 0, Math.PI / 2));
    for (const end of [-1, 1]) {
      house.box('flat', .082, 1.99, .08, w / 2 + .025, base + .995, z + end * .51, trim);
      house.box('boards', .095, 2.13, .095, x + .64, base + 1.065, z + end * .76, trim);
    }
    house.box('flat', .085, .08, 1.10, w / 2 + .027, base + 2.02, z, trim);
    house.box('boards', .39, .30, 1.21, x + .66, .15, z, '#b19a7a');
  }
  entranceCanopy(house, style, 1, x, z, 1.5, porchD, outerTop, drop);
  cols.push(boxCollider(p, 0, 0, w + 0.4, d + 0.4));
}

function fenceTint(r: RNG, solid: boolean): string {
  return pick(r, solid
    ? ['#8a7a62', '#9a8a6c', '#6f8a5a', '#7d9cc0', '#a89070']
    : ['#c8c2b2', '#a8a090', '#86a878', '#7d9cc0', '#d8d0bc']);
}

/** Solid board fence (glukhoy zabor) — the usual street side of a Russian yard. */
export function boardFence(b: Bucket, p: Place, len: number, r: RNG): void {
  const tint = fenceTint(r, true);
  b.add('boards', boxGeo(len, 1.75, 0.06, 1), T(p, 0, 0.88, 0), tint);
  for (let x = -len / 2; x <= len / 2 + 0.01; x += 2.5) b.add('flat', boxGeo(0.12, 1.95, 0.12), T(p, x, 0.95, 0.06), '#4c4236');
}

/** Tall plank yard gates with a wicket and a little gable over the posts. */
export function yardGate(b: Bucket, p: Place, r: RNG, cols: Collider[]): void {
  const tint = pick(r, ['#8a7a62', '#5f7f9e', '#6f8a5a', '#9a5a42']);
  b.add('boards', boxGeo(3.2, 1.95, 0.08, 1), T(p, 0, 1.05, 0), tint);
  b.add('boards', boxGeo(1.0, 1.85, 0.08, 1), T(p, 2.25, 1.0, 0), tint);
  for (const x of [-1.7, 1.65, 2.85]) b.add('flat', boxGeo(0.2, 2.6, 0.2), T(p, x, 1.3, 0), '#4c4236');
  b.add('boards', boxGeo(4.9, 0.12, 0.6), T(p, 0.55, 2.66, 0), '#6a5a48');
  cols.push(boxCollider(p, 0.55, 0, 4.9, 0.4));
}

/** Build a closed double gate and wicket and return the wicket's ground-level centre. */
export function yardEntrance(b: Bucket, start: Place, end: Place, solid: boolean, tintRoll: RNG, cols: Collider[]): Place {
  const dx = end.x - start.x, dz = end.z - start.z;
  const span = Math.hypot(dx, dz);
  const p = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2, rot: Math.atan2(-dz, dx) };
  // Follow the grade across the opening while keeping the posts and stiles plumb.
  const grade = T(p).multiply(new THREE.Matrix4().makeShear((end.y - start.y) / span, 0, 0, 0, 0, 0));
  const at = (x: number, y: number, z: number) => grade.clone().multiply(mat(x, y, z));
  const tint = fenceTint(tintRoll, solid);
  const paint = new THREE.Color(tint), fadedWood = new THREE.Color('#e0d6c0');
  const postTint = paint.clone().multiplyScalar(solid ? 0.56 : 0.52);
  const railTint = paint.clone().lerp(fadedWood, 0.22).multiplyScalar(0.75);
  const metal = '#363730';
  const height = solid ? 1.75 : 1.30;
  const foot = 0.04;
  const front = solid ? 0.04 : 0.03, back = solid ? -0.04 : 0;
  const stileWidth = 0.105, stileHeight = solid ? height : height * 0.875, railHeight = 0.11;
  const lower = foot + height * 0.28, upper = foot + height * 0.74;
  const left = -span / 2, right = span / 2, divider = right - 1.15;
  const seam = (left + divider) / 2;

  for (const x of [left, divider, right]) {
    const postHeight = height + 0.22;
    b.add('flat', boxGeo(0.20, postHeight + 0.12, 0.20), at(x, (postHeight - 0.12) / 2, 0), postTint);
    b.add('flat', boxGeo(0.25, 0.06, 0.25), at(x, postHeight, 0), postTint);
  }

  const ring = new THREE.TorusGeometry(0.075, 0.018, 6, 12);
  const pull = new THREE.TorusGeometry(0.095, 0.022, 6, 12, Math.PI).rotateZ(Math.PI / 2).rotateY(Math.PI / 2);
  const picketPaint = paint.clone().multiply(new THREE.Color('#e8e4d8'));
  const weatheredPicket = paint.clone().multiply(new THREE.Color('#bdb7a8'));
  const leaf = (lo: number, hi: number, hingeSide: -1 | 1, wicket = false) => {
    const width = hi - lo, x = (lo + hi) / 2;
    const hinge = hingeSide < 0 ? lo : hi;
    const inset = wicket ? 0.12 : 0.17;
    let latch = hingeSide < 0 ? hi - inset : lo + inset;
    if (solid) {
      b.add('boards', boxGeo(width, height, front - back), at(x, foot + height / 2, 0), tint);
    } else {
      // Pointed boards span the original leaf. The open gaps show only the real rear joinery.
      const count = Math.round(width / 0.20), gap = 0.07;
      const picketWidth = (width - (count - 1) * gap) / count;
      const half = picketWidth / 2, pitch = picketWidth + gap;
      const outline = new THREE.Shape();
      outline.moveTo(-half, 0);
      outline.lineTo(half, 0);
      outline.lineTo(half, stileHeight);
      outline.lineTo(0, height);
      outline.lineTo(-half, stileHeight);
      outline.closePath();
      const picket = new THREE.ExtrudeGeometry(outline, { depth: front - back, bevelEnabled: false });
      for (let i = 0; i < count; i++) {
        b.add('flat', picket, at(lo + half + i * pitch, foot, back), i % 5 === 2 ? weatheredPicket : picketPaint);
      }
      latch = lo + half + Math.round((latch - lo - half) / pitch) * pitch;
    }

    const trim = paint.clone().lerp(fadedWood, wicket ? 0.65 : 0.36);
    for (const side of [-1, 1]) {
      // At the meeting edges one of the stiles catches the light across the gap.
      const stileTint = wicket || (hingeSide < 0 && side > 0) ? trim : railTint;
      b.add('flat', boxGeo(stileWidth, stileHeight, 0.06), at(x + side * (width - stileWidth) / 2, foot + stileHeight / 2, back - 0.03), stileTint);
    }

    // The rails butt against the stiles. Flat cuts let the brace bear on both rail faces.
    const bayWidth = width - 2 * stileWidth, braceRise = upper - lower - railHeight;
    const braceWidth = 0.11 / Math.sin(Math.atan2(upper - lower, bayWidth));
    const brace = boxGeo(braceWidth, braceRise, 0.05);
    const slope = -hingeSide * (bayWidth - braceWidth) / braceRise;
    const braceFrame = at(x, (lower + upper) / 2, back - 0.025).multiply(new THREE.Matrix4().makeShear(0, 0, slope, 0, 0, 0));
    const braceTint = paint.clone().lerp(fadedWood, hingeSide < 0 ? 0.40 : 0.30).multiplyScalar(solid ? 0.90 : 0.77);
    b.add('flat', brace, braceFrame, braceTint);
    for (const y of [lower, upper]) {
      b.add('flat', boxGeo(bayWidth, railHeight, 0.065), at(x, y, back - 0.0325), railTint);
      b.add('flat', boxGeo(0.28, 0.085, 0.03), at(hinge, y, back - 0.073), metal);
    }
    const y = foot + height * 0.58;
    b.add('flat', boxGeo(0.11, wicket ? 0.24 : 0.18, 0.016), at(latch, y, front + 0.008), metal);
    b.add('flat', wicket ? pull : ring, at(latch, y, front + (wicket ? 0.012 : 0.030)), '#a99c7e');
  };
  leaf(left + 0.11, seam - 0.034, -1);
  leaf(seam + 0.034, divider - 0.11, 1);
  leaf(divider + 0.11, right - 0.11, 1, true);
  cols.push(boxCollider(p, 0, 0, span, 0.4));
  const wicket = new THREE.Vector3().setFromMatrixPosition(at((divider + right) / 2, 0, 0));
  return { x: wicket.x, y: wicket.y, z: wicket.z, rot: p.rot };
}

export function shed(b: Bucket, p: Place, r: RNG, cols: Collider[]): void {
  const w = rand(r, 2.6, 4), d = rand(r, 2.8, 4.5), h = rand(r, 2, 2.6);
  b.add('boards', boxGeo(w, h, d, 2), T(p, 0, h / 2 - 0.1, 0), pick(r, ['#9a8e7a', '#7f7464', '#a89880']));
  b.add('slate', boxGeo(w + 0.5, 0.06, d + 0.5), T(p, 0, h + 0.1, 0, 0.18, 0, 0), '#a0a098');
  cols.push(boxCollider(p, 0, 0, w, d));
}

export function woodpile(b: Bucket, p: Place): void {
  b.add('woodEnds', boxGeo(2.6, 1.3, 0.8, 1.3), T(p, 0, 0.6, 0));
  b.add('slate', boxGeo(2.9, 0.05, 1.1), T(p, 0, 1.35, 0, 0.12, 0, 0), '#9a9a92');
}

export function fence(b: Bucket, p: Place, len: number, r: RNG): void {
  const tint = fenceTint(r, false);
  b.add('picket', planeGeo(len, 1.3, 0, 0, len / 1.6, 1), T(p, 0, 0.6, 0), tint);
  for (let x = -len / 2; x <= len / 2 + 0.01; x += 2.4) b.add('flat', boxGeo(0.1, 1.5, 0.1), T(p, x, 0.65, 0.05), '#5c5040');
}

export function well(b: Bucket, p: Place, cols: Collider[]): void {
  b.add('logs', boxGeo(1.1, 0.9, 1.1, 1), T(p, 0, 0.45, 0), '#9a8a76');
  for (const x of [-0.5, 0.5]) b.add('flat', boxGeo(0.08, 1.8, 0.08), T(p, x, 1.3, 0), '#5c5040');
  const { roof } = gableRoof(1.2, 1.2, 0.5, 0.15, 1);
  b.add('boards', roof, T(p, 0, 2.1, 0, 0, Math.PI / 2, 0), '#8a7a62');
  cols.push({ x: p.x, z: p.z, r: 0.8, hw: 0, hd: 0, rot: 0, box: false });
}

export function bench(b: Bucket, p: Place): void {
  b.add('planks', boxGeo(1.8, 0.06, 0.4, 1), T(p, 0, 0.45, 0), '#a89878');
  for (const x of [-0.7, 0.7]) b.add('flat', boxGeo(0.08, 0.45, 0.35), T(p, x, 0.22, 0), '#5c5040');
}

export function haystack(b: Bucket, p: Place, r: RNG, cols: Collider[]): void {
  const h = rand(r, 3.4, 4.6), rad = rand(r, 1.8, 2.4);
  const tint = pick(r, ['#ffffff', '#e8e0d0', '#d8ccb8']);
  const addFallback = (bucket: Bucket, at: Place) => {
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      pts.push(new THREE.Vector2(rad * Math.sin((1 - t) * Math.PI * 0.55 + 0.25) * (1 - t * 0.15), t * h));
    }
    pts.push(new THREE.Vector2(0.01, h));
    bucket.add('hay', new THREE.LatheGeometry(pts, 8), T(at, 0, -0.1, 0), tint);
    bucket.add('flat', boxGeo(0.06, 1.4, 0.06), T(at, 0, h + 0.4, 0, 0.1, 0, 0.05), '#4a3a2a');
  };
  if (typeof window !== 'undefined' && b.addModel) {
    b.addModel(materials => {
      const fallback = new Bucket();
      addFallback(fallback, { x: 0, y: 0, z: 0, rot: 0 });
      // The Urmanly meadow sits about 70 m behind the roadside gardens.
      const prop = new ResidentProp('hay', fallback.build(materials, 'ProceduralHaystack'), 96,
        { width: rad * 2, length: rad * 2, height: h, y: -.1 });
      prop.position.set(p.x, p.y, p.z);
      prop.rotation.y = p.rot + (rad - 1.8) * 9.5;
      return prop;
    });
  } else addFallback(b, p);
  cols.push({ x: p.x, z: p.z, r: rad * 0.9, hw: 0, hd: 0, rot: 0, box: false });
}

export function khrushchyovka(b: Bucket, p: Place, cols: Collider[]): void {
  const L = 60, H = 15, D = 12;
  b.add('concrete', boxGeo(L, H, D, 4), T(p, 0, H / 2 - 0.2, 0), '#d8d4ca');
  b.add('facadeLit', planeGeo(L, H), T(p, 0, H / 2 - 0.2, D / 2 + 0.02));
  b.add('facadeLit', planeGeo(L, H), T(p, 0, H / 2 - 0.2, -D / 2 - 0.02, 0, Math.PI, 0));
  b.add('flat', boxGeo(L + 0.4, 0.4, D + 0.4), T(p, 0, H, 0), '#5a5a58');
  for (const x of [-22, -7, 8, 23]) {
    b.add('door', planeGeo(1.4, 2.2), T(p, x, 1.0, D / 2 + 0.05));
    b.add('concrete', boxGeo(2.4, 0.15, 1.4), T(p, x, 2.5, D / 2 + 0.7), '#bcb8ae');
  }
  cols.push(boxCollider(p, 0, 0, L, D));
}

export function postOffice(b: Bucket, p: Place, cols: Collider[]): void {
  const W = 16, H = 7.4, D = 10;
  // A real shell: the ground-floor window and entrance now serve the small interior.
  // Keep the original footprint, upper storey and vehicle collider.
  for (const x of [-7.85, 7.85]) b.add('brickWhite', boxGeo(.3, H, D, 2), T(p, x, H / 2 - .2, 0));
  b.add('brickWhite', boxGeo(W, H, .3, 2), T(p, 0, H / 2 - .2, -4.85));
  const spans = [
    [-8, -4.25, -.2, 7.2], [-4.25, -2.55, -.2, 1.4], [-4.25, -2.55, 2.75, 7.2],
    [-2.55, -.8, -.2, 7.2], [-.8, .8, -.2, .5], [-.8, .8, 2.8, 7.2], [.8, 8, -.2, 7.2],
  ];
  for (const [left, right, bottom, top] of spans) {
    b.add('brickWhite', boxGeo(right - left, top - bottom, .3, 2), T(p, (left + right) / 2, (bottom + top) / 2, 4.85));
  }
  b.add('flat', boxGeo(15.4, .2, 9.4), T(p, 0, 3.5, 0), '#b8b4a8');
  b.add('flat', boxGeo(W + 0.5, 0.35, D + 0.5), T(p, 0, H - 0.05, 0), '#6a6a66');
  b.add('pochta', planeGeo(8, 1), T(p, 0, 3.35, D / 2 + 0.04));
  b.add('concrete', boxGeo(3.4, 0.35, 1.6), T(p, 0, 0.0, D / 2 + 0.8), '#a8a49c');
  b.add('concrete', boxGeo(2.4, 0.3, .8), T(p, 0, .325, D / 2 + .4), '#a8a49c');
  b.add('concrete', boxGeo(3.6, 0.12, 1.8), T(p, 0, 2.9, D / 2 + 0.9), '#bcb8ae');
  for (const x of [-6, 3.4, 6]) {
    b.add('bigWinLit', planeGeo(1.7, 1.7), T(p, x, 1.9, D / 2 + 0.04));
  }
  for (const x of [-6, -3.4, 0, 3.4, 6]) b.add('bigWin', planeGeo(1.7, 1.7), T(p, x, 5.2, D / 2 + 0.04));
  cols.push(boxCollider(p, 0, 0, W, D));
}

export function shop(b: Bucket, p: Place, cols: Collider[]): void {
  const W = 10, H = 3.6, D = 8;
  b.add('plaster', boxGeo(W, H, D, 2), T(p, 0, H / 2 - 0.2, 0), '#e8e0cc');
  const { roof, gables } = gableRoof(D, W, 1.4, 0.4);
  b.add('metalRoof', roof, T(p, 0, H - 0.2, 0, 0, Math.PI / 2, 0), '#8a3a2c');
  b.add('plaster', gables, T(p, 0, H - 0.2, 0, 0, Math.PI / 2, 0), '#e8e0cc');
  b.add('shop', planeGeo(4.6, 1.1), T(p, 0, 2.8, D / 2 + 0.04));
  b.add('door', planeGeo(1.3, 2.2), T(p, -2.6, 1.0, D / 2 + 0.04));
  b.add('bigWinLit', planeGeo(1.8, 1.4), T(p, 0.6, 1.4, D / 2 + 0.04));
  b.add('bigWinLit', planeGeo(1.8, 1.4), T(p, 3.2, 1.4, D / 2 + 0.04));
  b.add('concrete', boxGeo(3, 0.3, 1.4), T(p, -2.6, -0.05, D / 2 + 0.7), '#a8a49c');
  cols.push(boxCollider(p, 0, 0, W, D));
}

export function busStop(b: Bucket, p: Place, cols: Collider[]): void {
  b.add('concrete', boxGeo(4.2, 2.5, 0.22), T(p, 0, 1.25, -0.9), '#c8c4b8');
  b.add('mosaic', planeGeo(3.8, 1.7), T(p, 0, 1.45, -0.78));
  for (const x of [-2.0, 2.0]) b.add('concrete', boxGeo(0.2, 2.5, 1.8), T(p, x, 1.25, 0), '#c8c4b8');
  b.add('concrete', boxGeo(4.8, 0.22, 2.3), T(p, 0, 2.6, 0.05), '#b8b4aa');
  b.add('planks', boxGeo(3.2, 0.06, 0.4, 1), T(p, 0, 0.45, -0.55), '#8a7a5e');
  cols.push(boxCollider(p, 0, -0.5, 4.4, 1.2));
}

/** A row of n brick garages along local x, doors to +z; returns each one's wall height (its roof sits on it). */
export function garages(b: Bucket, p: Place, n: number, r: RNG, cols: Collider[]): number[] {
  const hs: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 3.4;
    const h = 2.5 + r() * 0.3;
    hs.push(h);
    b.add(r() < 0.5 ? 'brickRed' : 'brickWhite', boxGeo(3.3, h, 6, 2), T(p, x, h / 2 - 0.1, 0));
    b.add('garage', planeGeo(2.6, 2.1), T(p, x, 1.0, 3.02), pick(r, ['#ffffff', '#c8d0e0', '#e0c8b8', '#b8d0b0']));
    b.add('rust', boxGeo(3.4, 0.1, 6.4), T(p, x, h - 0.05, 0, 0.05, 0, 0));
  }
  cols.push(boxCollider(p, 0, 0, n * 3.4, 6));
  return hs;
}

export function waterTower(b: Bucket, p: Place, cols: Collider[]): void {
  b.add('rust', new THREE.CylinderGeometry(0.9, 1.1, 16, 8, 1, true), T(p, 0, 8, 0));
  b.add('rust', new THREE.CylinderGeometry(2.3, 2.3, 4, 10), T(p, 0, 18, 0));
  b.add('rust', new THREE.ConeGeometry(2.5, 1.3, 10), T(p, 0, 20.6, 0), '#b0a090');
  for (let y = 1; y < 16; y += 0.5) b.add('flat', boxGeo(0.5, 0.03, 0.03), T(p, 0, y, 1.15), '#3a3a3a');
  cols.push({ x: p.x, z: p.z, r: 1.3, hw: 0, hd: 0, rot: 0, box: false });
}

export function church(b: Bucket, p: Place, cols: Collider[]): void {
  b.add('plaster', boxGeo(9, 8, 13, 2), T(p, 0, 3.8, 0), '#ece6d8');
  b.add('flat', boxGeo(2.2, 3, 0.1), T(p, 0, 1.4, 6.52), '#2a2622');
  for (const z of [-3.5, 0.5, 4]) for (const s of [-1, 1]) b.add('flat', boxGeo(0.1, 2, 1.1), T(p, s * 4.52, 4.6, z), '#2a2622');
  b.add('plaster', boxGeo(4.4, 7, 4.4, 2), T(p, 0, 10.8, 4.2), '#ece6d8');
  b.add('plaster', new THREE.CylinderGeometry(1.8, 1.8, 3, 8), T(p, 0, 15.5, 4.2), '#e6e0d2');
  b.add('metalRoof', new THREE.SphereGeometry(1.95, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), T(p, 0, 17, 4.2, 0, 0, 0, 1, 1.4, 1), '#4f7a5a');
  b.add('flat', boxGeo(0.12, 2.4, 0.12), T(p, 0, 20.8, 4.2), '#b89a4a');
  b.add('flat', boxGeo(1.1, 0.12, 0.12), T(p, 0, 21.3, 4.2), '#b89a4a');
  b.add('plaster', new THREE.CylinderGeometry(3.2, 3.2, 3, 8), T(p, 0, 9.2, -2), '#e0dacb');
  b.add('metalRoof', new THREE.SphereGeometry(3.3, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), T(p, 0, 10.6, -2, 0, 0, 0, 1, 0.9, 1), '#5a6a5a');
  cols.push(boxCollider(p, 0, 0, 9, 13));
}

export function farm(b: Bucket, p: Place, r: RNG, cols: Collider[]): void {
  const L = 44, D = 11, H = 3.6;
  const roofTint = r() < 0.5 ? '#96968e' : '#8e8f87';
  // Concrete plinth keeps walls grounded on gentle terrain slopes.
  b.add('concrete', boxGeo(L + 0.35, 0.9, D + 0.35, 2), T(p, 0, -0.05, 0), '#8f8b82');
  b.add('brickWhite', boxGeo(L, H, D, 2), T(p, 0, H / 2 - 0.2, 0), '#c8c2b4');
  for (let x = -L / 2 + 4; x <= L / 2 - 4; x += 4) {
    for (const s of [-1, 1]) b.add('brickWhite', boxGeo(0.36, H - 0.3, 0.12, 2), T(p, x, H / 2 - 0.1, s * (D / 2 + 0.04)), '#bcb6a8');
  }
  const doorBays = new Set([-12, 8]);
  // Yard-facing (+z) bays: wide double service doors, milk-room door, and high barn windows.
  for (let x = -L / 2 + 2; x <= L / 2 - 2; x += 4) {
    if (doorBays.has(x)) {
      b.add('concrete', boxGeo(3.1, 0.26, 0.9), T(p, x, -0.04, D / 2 + 0.44), '#9b978d');
      b.add('flat', boxGeo(2.86, 2.55, 0.12), T(p, x, 1.28, D / 2 + 0.03), '#4a4238');
      b.add('boards', boxGeo(2.6, 2.42, 0.14, 1), T(p, x, 1.22, D / 2 + 0.05), '#5a6852');
      b.add('flat', boxGeo(0.05, 2.42, 0.16), T(p, x, 1.22, D / 2 + 0.06), '#2a2824');
      for (const sx of [-0.65, 0.65]) b.add('flat', boxGeo(1.15, 0.07, 0.16), T(p, x + sx, 1.25, D / 2 + 0.06, 0, 0, sx * 0.65), '#46503f');
      b.add('metalRoof', boxGeo(3.1, 0.08, 0.72), T(p, x, 2.68, D / 2 + 0.34, 0.18, 0, 0), '#6d746c');
    } else if (x === 16) {
      b.add('concrete', boxGeo(1.5, 0.22, 0.72), T(p, x, -0.02, D / 2 + 0.36), '#9b978d');
      b.add('flat', boxGeo(1.26, 2.1, 0.1), T(p, x, 1.05, D / 2 + 0.03), '#4a4238');
      b.add('door', planeGeo(1.08, 1.98), T(p, x, 1.0, D / 2 + 0.09));
      b.add('metalRoof', boxGeo(1.6, 0.07, 0.65), T(p, x, 2.35, D / 2 + 0.3, 0.18, 0, 0), '#6d746c');
      b.add('lamp', boxGeo(0.24, 0.14, 0.14), T(p, x, 2.22, D / 2 + 0.1));
    } else {
      b.add('flat', boxGeo(1.62, 0.98, 0.12), T(p, x, 2.35, D / 2 + 0.03), '#d4cec0');
      b.add('flat', boxGeo(1.4, 0.78, 0.14), T(p, x, 2.35, D / 2 + 0.04), '#262b30');
      b.add('flat', boxGeo(0.06, 0.78, 0.16), T(p, x, 2.35, D / 2 + 0.045), '#bcb6a8');
      b.add('concrete', boxGeo(1.7, 0.1, 0.2), T(p, x, 1.84, D / 2 + 0.07), '#a6a298');
    }
  }
  for (let x = -16; x <= 16; x += 8) {
    b.add('flat', boxGeo(1.5, 0.88, 0.12), T(p, x, 2.35, -D / 2 - 0.03), '#d4cec0');
    b.add('flat', boxGeo(1.32, 0.7, 0.14), T(p, x, 2.35, -D / 2 - 0.04), '#262b30');
  }
  for (const sx of [-1, 1]) {
    b.add('boards', boxGeo(0.14, 2.35, 2.4, 1), T(p, sx * (L / 2 + 0.03), 1.18, 0), '#5f5646');
    b.add('boards', boxGeo(0.14, 0.85, 1.2, 1), T(p, sx * (L / 2 + 0.03), H + 0.52, 0), '#564c3e');
  }
  // Sound continuous slate gable roof with boarded gable ends and ridge vents.
  const rise = 1.85;
  const { roof, gables } = gableRoof(D, L, rise, 0.65, 2);
  b.add('slate', roof, T(p, 0, H - 0.2, 0, 0, Math.PI / 2, 0), roofTint);
  b.add('boards', gables, T(p, 0, H - 0.2, 0, 0, Math.PI / 2, 0), '#7a6e5a');
  b.add('slate', boxGeo(L + 1.3, 0.14, 0.36), T(p, 0, H - 0.2 + rise, 0), '#7e7e76');
  for (const vx of [-10, 10]) {
    b.add('boards', boxGeo(0.95, 0.75, 0.95, 1), T(p, vx, H - 0.2 + rise + 0.15, 0), '#6c604e');
    b.add('slate', boxGeo(1.25, 0.09, 1.25), T(p, vx, H - 0.2 + rise + 0.56, 0), '#86867e');
  }
  cols.push(boxCollider(p, 0, 0, L, D));
}

export function pole(b: Bucket, p: Place, r: RNG, concrete: boolean): { top: THREE.Vector3[] } {
  const lean = (r() - 0.5) * 0.06;
  const H = concrete ? 8.4 : 8;
  if (concrete) b.add('concrete', boxGeo(0.22, H, 0.22, 2), T(p, 0, H / 2, 0, lean, 0, 0), '#bdbab0');
  else b.add('flat', new THREE.CylinderGeometry(0.1, 0.14, H, 6), T(p, 0, H / 2, 0, lean, 0, 0), '#5a4834');
  b.add('flat', boxGeo(1.7, 0.1, 0.1), T(p, 0, H - 0.4, lean * H * 0.95, 0, 0, 0), concrete ? '#7a7a76' : '#5a4834');
  const tops: THREE.Vector3[] = [];
  for (const x of [-0.7, 0.7]) {
    b.add('flat', boxGeo(0.08, 0.16, 0.08), T(p, x, H - 0.25, lean * H * 0.95), '#e8e8e0');
    tops.push(new THREE.Vector3().setFromMatrixPosition(T(p, x, H - 0.17, lean * H * 0.95)));
  }
  return { top: tops };
}

export function streetLamp(b: Bucket, p: Place): void {
  b.add('concrete', boxGeo(0.22, 8, 0.22, 2), T(p, 0, 4, 0), '#bdbab0');
  b.add('flat', boxGeo(0.08, 0.08, 1.8), T(p, 0, 7.8, 0.9, -0.15, 0, 0), '#6a6a66');
  b.add('lamp', boxGeo(0.3, 0.14, 0.6), T(p, 0, 7.7, 1.75));
}

export function signPost(b: Bucket, p: Place, key: string, w: number, h: number, height: number, posts: number): void {
  const xs = posts === 2 ? [-w * 0.35, w * 0.35] : [0];
  for (const x of xs) b.add('flat', boxGeo(0.07, height + h / 2, 0.07), T(p, x, (height + h / 2) / 2, -0.04), '#8a8a86');
  b.add(key, planeGeo(w, h), T(p, 0, height, 0));
  b.add('flat', planeGeo(w, h), T(p, 0, height, -0.02, 0, Math.PI, 0), '#8f8f8a');
}

// ---------------- dynamic characters ----------------

function lambert(color: THREE.ColorRepresentation): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}

export function makeCow(r: RNG): THREE.Group {
  const g = new THREE.Group();
  const base = pick(r, ['#6a4a32', '#8a6040', '#2e2a28', '#c8b8a0']);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.75, 1.7), lambert(base));
  body.position.y = 1.05;
  const patch = new THREE.Mesh(new THREE.BoxGeometry(0.77, 0.4, 0.6), lambert('#ece6da'));
  patch.position.set(0, 1.12, rand(r, -0.4, 0.4));
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.38, 0.55), lambert(base));
  head.position.set(0, 1.25, 1.05);
  head.rotation.x = 0.5;
  const muzzle = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.18, 0.14), lambert('#c89a8a'));
  muzzle.position.set(0, 1.07, 1.3);
  g.add(body, patch, head, muzzle);
  for (const [x, z] of [[-0.25, 0.6], [0.25, 0.6], [-0.25, -0.6], [0.25, -0.6]]) {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.7, 0.14), lambert(base));
    l.position.set(x, 0.35, z);
    g.add(l);
  }
  const horn = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.05), lambert('#e0d8c0'));
  horn.position.set(0, 1.45, 0.95);
  g.add(horn);
  return g;
}
