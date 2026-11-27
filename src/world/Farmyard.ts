import * as THREE from 'three';
import { Bucket, boxGeo, gableRoof } from '../core/geom';
import { lerp, RNG, smoothstep } from '../core/math';
import { boxCollider, Collider, farm, haystack, Place, T } from './Props';
import { localAt } from './Town';

type GroundFn = (x: number, z: number) => number;

const APRON_START = -14;
const APRON_END = 41.2;
const PADDOCK = { x0: 7.0, x1: 26.0, z0: 20.5, z1: 40.0, gateZ0: 26.0, gateZ1: 29.6 } as const;

/** Lowest ground elevation across a footprint so buildings never float on slopes. */
function minGround(origin: Place, lx: number, lz: number, w: number, d: number, turn: number, ground: GroundFn): number {
  const base = localAt(origin, lx, lz, ground, turn);
  const c = Math.cos(base.rot), s = Math.sin(base.rot);
  let y = base.y;
  for (const sx of [-0.5, 0, 0.5]) {
    for (const sz of [-0.5, 0, 0.5]) {
      const wx = base.x + sx * w * c + sz * d * s;
      const wz = base.z - sx * w * s + sz * d * c;
      y = Math.min(y, ground(wx, wz));
    }
  }
  return y;
}

/** Terrain-following apron mesh following per-z [left, right] bounds with softly tapered perimeter. */
function drapeApron(
  b: Bucket,
  origin: Place,
  z0: number,
  z1: number,
  bounds: (lz: number) => [number, number],
  key: string,
  tint: string,
  ground: GroundFn,
  lift = 0.065,
  stepZ = 1.0,
  cols = 60,
): void {
  const nz = Math.max(2, Math.ceil((z1 - z0) / stepZ));
  const c = Math.cos(origin.rot), s = Math.sin(origin.rot);
  const pos: number[] = [];
  const uv: number[] = [];
  const rows: [number, number, number][][] = [];
  const lxs: number[][] = [];
  const lzs: number[] = [];

  for (let iz = 0; iz <= nz; iz++) {
    const lz = z0 + ((z1 - z0) * iz) / nz;
    const [left, right] = bounds(lz);
    const edgeZ = iz === 0 || iz === nz;
    const row: [number, number, number][] = [];
    const xs: number[] = [];
    for (let ix = 0; ix <= cols; ix++) {
      const lx = left + ((right - left) * ix) / cols;
      const wx = origin.x + lx * c + lz * s;
      const wz = origin.z - lx * s + lz * c;
      const edge = edgeZ || ix === 0 || ix === cols;
      row.push([wx, ground(wx, wz) + (edge ? -0.025 : lift), wz]);
      xs.push(lx);
    }
    rows.push(row);
    lxs.push(xs);
    lzs.push(lz);
  }

  for (let iz = 0; iz < nz; iz++) {
    const lz0 = lzs[iz], lz1 = lzs[iz + 1];
    for (let ix = 0; ix < cols; ix++) {
      const a = rows[iz][ix], b0 = rows[iz][ix + 1], c0 = rows[iz + 1][ix + 1], d = rows[iz + 1][ix];
      pos.push(...a, ...d, ...b0, ...b0, ...d, ...c0);
      uv.push(
        lxs[iz][ix] / 4, lz0 / 4,
        lxs[iz + 1][ix] / 4, lz1 / 4,
        lxs[iz][ix + 1] / 4, lz0 / 4,
        lxs[iz][ix + 1] / 4, lz0 / 4,
        lxs[iz + 1][ix] / 4, lz1 / 4,
        lxs[iz + 1][ix + 1] / 4, lz1 / 4,
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  const packed = new THREE.Color(tint);
  const colors = new Float32Array(pos.length);
  for (let i = 0; i < pos.length / 3; i++) {
    // The gravel gets darker with compacted soil beyond the entrance gates.
    const blend = z0 === APRON_START ? smoothstep(APRON_START, -2, uv[2 * i + 1] * 4) : 1;
    colors[3 * i] = lerp(0.93, packed.r, blend);
    colors[3 * i + 1] = lerp(0.93, packed.g, blend);
    colors[3 * i + 2] = lerp(0.93, packed.b, blend);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  b.addPrepared(key, geo);
}

/** Packed-earth yard outline: flares from road width at z=-14 through gate (z=-9.5) to full yard by z=0, then narrows by paddock. */
function yardBounds(lz: number): [number, number] {
  if (lz < -9.5) {
    const half = lerp(2.2, 6.5, smoothstep(-14.0, -9.5, lz));
    return [-half, half];
  }
  const left = lz < 0
    ? lerp(-6.5, -13.2, smoothstep(-9.5, -1.0, lz))
    : lerp(-13.2, -12.2, smoothstep(38.5, 41.2, lz));
  let right: number;
  if (lz < 0) right = lerp(6.5, 14.2, smoothstep(-9.5, 0.0, lz));
  else if (lz < 18.5) right = 14.2;
  else if (lz < 21.0) right = lerp(14.2, 7.2, smoothstep(18.5, 21.0, lz));
  else right = lerp(7.2, 6.2, smoothstep(39.5, 41.2, lz));
  return [left, right];
}

/** Wheel contact uses the same packed gravel outline as the visible yard. */
export function farmyardFootprint(origin: Place): (x: number, z: number) => boolean {
  const c = Math.cos(origin.rot), s = Math.sin(origin.rot);
  return (x, z) => {
    const dx = x - origin.x, dz = z - origin.z;
    const along = dx * s + dz * c;
    if (along < APRON_START || along > APRON_END) return false;
    const across = dx * c - dz * s;
    const [left, right] = yardBounds(along);
    return across >= left && across <= right;
  };
}

/** Terrain-following timber post-and-rail fence run between local (x0, z0) and (x1, z1). */
function railFence(
  b: Bucket,
  origin: Place,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  ground: GroundFn,
  cols: Collider[],
  rails = [0.48, 0.86, 1.22],
  postH = 1.35,
  tint = '#867358',
): void {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.4) return;
  const spans = Math.max(1, Math.round(len / 2.7));
  const posts: Place[] = [];
  for (let i = 0; i <= spans; i++) {
    const t = i / spans;
    const p = localAt(origin, x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, ground);
    posts.push(p);
    b.add('logs', boxGeo(0.16, postH + 0.35, 0.16, 1), T(p, 0, (postH - 0.35) / 2, 0), '#6b5944');
  }
  for (let i = 0; i < spans; i++) {
    const a = posts[i], c0 = posts[i + 1];
    const dx = c0.x - a.x, dz = c0.z - a.z, dy = c0.y - a.y;
    const segLen = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz);
    const pitch = -Math.atan2(dy, segLen);
    const mid: Place = { x: (a.x + c0.x) / 2, y: (a.y + c0.y) / 2, z: (a.z + c0.z) / 2, rot: yaw };
    for (const ry of rails) {
      b.add('boards', boxGeo(0.06, 0.12, segLen + 0.08, 1), T(mid, 0, ry, 0, pitch, 0, 0), tint);
    }
  }
  const mid = localAt(origin, (x0 + x1) / 2, (z0 + z1) / 2, ground);
  const localYaw = Math.atan2(x1 - x0, z1 - z0);
  cols.push({ x: mid.x, z: mid.z, r: len / 2 + 0.2, hw: 0.22, hd: len / 2, rot: origin.rot + localYaw, box: true });
}

/** Small kolkhoz grain store (зерносклад) with concrete loading dock, awning, sacks, and auger. */
function grainStore(b: Bucket, origin: Place, ground: GroundFn, cols: Collider[]): void {
  const W = 12.0, D = 8.0, H = 3.2, rise = 1.9;
  const gp = localAt(origin, 18.2, 8.0, ground, -Math.PI / 2);
  gp.y = minGround(origin, 18.2, 8.0, W + 0.5, D + 2.4, -Math.PI / 2, ground);

  // Concrete plinth + red-brick lower course + weathered timber upper walls.
  b.add('concrete', boxGeo(W + 0.4, 0.95, D + 0.4, 2), T(gp, 0, 0.05, 0), '#938f86');
  b.add('brickRed', boxGeo(W, 0.9, D, 2), T(gp, 0, 0.85, 0), '#9c604c');
  b.add('boards', boxGeo(W, H - 1.1, D, 2), T(gp, 0, 2.3, 0), '#9b8868');
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      b.add('logs', boxGeo(0.24, H, 0.24, 1), T(gp, sx * (W / 2 + 0.03), H / 2, sz * (D / 2 + 0.03)), '#6a5844');
    }
  }

  // Continuous slate gable roof along local X, ridge vent slats in gables.
  const { roof, gables } = gableRoof(D, W, rise, 0.55, 2);
  b.add('slate', roof, T(gp, 0, H, 0, 0, Math.PI / 2, 0), '#8f9088');
  b.add('boards', gables, T(gp, 0, H, 0, 0, Math.PI / 2, 0), '#887658');
  b.add('slate', boxGeo(W + 1.1, 0.12, 0.34), T(gp, 0, H + rise, 0), '#7a7a72');
  for (const sx of [-1, 1]) {
    b.add('boards', boxGeo(0.14, 0.72, 1.3, 1), T(gp, sx * (W / 2 + 0.03), H + 0.72, 0), '#564b3d');
  }
  for (const x of [-4.0, 4.0]) {
    for (const sz of [-1, 1]) {
      b.add('boards', boxGeo(1.5, 0.46, 0.1, 1), T(gp, x, 2.68, sz * (D / 2 + 0.03)), '#5a4e3e');
    }
  }

  // Yard-facing (+z) loading dock, sliding timber double door, and corrugated awning.
  const dockW = 9.0, dockD = 2.0, dockZ = D / 2 + dockD / 2;
  b.add('concrete', boxGeo(dockW, 1.05, dockD, 2), T(gp, 0, 0.22, dockZ), '#9a958b');
  b.add('planks', boxGeo(dockW + 0.08, 0.12, 0.18, 1), T(gp, 0, 0.72, D / 2 + dockD + 0.03), '#776246');
  // Sloped sack ramp at the south/approach end (+local x maps toward -z in yard).
  b.add('concrete', boxGeo(1.6, 0.72, 1.7, 2), T(gp, dockW / 2 + 0.78, 0.16, dockZ, 0, 0, -0.34), '#969188');

  b.add('flat', boxGeo(3.5, 0.1, 0.14), T(gp, 0.2, 3.12, D / 2 + 0.08), '#3b3a36');
  b.add('boards', boxGeo(3.0, 2.35, 0.12, 1), T(gp, -0.1, 1.9, D / 2 + 0.04), '#4d5e48');
  b.add('flat', boxGeo(0.06, 2.35, 0.14), T(gp, -0.1, 1.9, D / 2 + 0.05), '#2c2c28');
  b.add('metalRoof', boxGeo(dockW + 0.4, 0.08, 2.45), T(gp, 0, 3.35, D / 2 + 1.15, 0.2, 0, 0), '#566e54');
  for (const bx of [-4.0, 0, 4.0]) {
    b.add('flat', boxGeo(0.08, 0.08, 2.2), T(gp, bx, 3.15, D / 2 + 1.05, 0.2, 0, 0), '#4a4a44');
    b.add('flat', boxGeo(0.07, 1.05, 0.07), T(gp, bx, 2.95, D / 2 + 0.55, -0.78, 0, 0), '#4a4a44');
  }

  // Stacked burlap grain sacks on wooden pallets + fire shield on wall.
  for (const [sx, sz, h] of [[-2.7, dockZ - 0.1, 2], [-3.5, dockZ + 0.1, 3], [2.4, dockZ, 2]] as [number, number, number][]) {
    b.add('planks', boxGeo(1.1, 0.1, 0.9, 1), T(gp, sx, 0.79, sz), '#8a7656');
    for (let k = 0; k < h; k++) {
      b.add('hay', boxGeo(0.76 - k * 0.04, 0.24, 0.54, 1), T(gp, sx, 0.96 + k * 0.23, sz, 0, k * 0.12, 0), k % 2 ? '#bfa87e' : '#ccb68c');
    }
  }
  b.add('flat', boxGeo(0.9, 0.9, 0.06), T(gp, 3.6, 1.9, D / 2 + 0.04), '#a83428');
  b.add('flat', boxGeo(0.18, 0.55, 0.08), T(gp, 3.4, 1.85, D / 2 + 0.06), '#2a2a28');
  b.add('flat', boxGeo(0.24, 0.28, 0.08), T(gp, 3.8, 1.8, D / 2 + 0.06), '#d6d2c6');

  // Portable wheeled grain auger beside the dock.
  const ap = localAt(origin, 11.4, 11.8, ground, -0.22);
  b.add('rust', boxGeo(1.1, 0.42, 0.95), T(ap, 0, 0.24, 0), '#4b6870');
  b.add('hay', boxGeo(0.92, 0.12, 0.78, 1), T(ap, 0, 0.44, 0), '#d4be84');
  b.add('rust', new THREE.CylinderGeometry(0.11, 0.11, 3.8, 8), T(ap, 0.85, 1.55, 0, 0, 0, -0.78), '#7a8a88');
  b.add('flat', boxGeo(0.08, 0.08, 1.25), T(ap, 0.45, 0.34, 0), '#383834');
  for (const sz of [-0.62, 0.62]) {
    b.add('flat', new THREE.CylinderGeometry(0.28, 0.28, 0.14, 10), T(ap, 0.45, 0.3, sz, Math.PI / 2, 0, 0), '#242422');
  }

  cols.push(boxCollider(gp, 0, 0, W + 0.2, D + 0.2));
  cols.push(boxCollider(gp, 0, dockZ, dockW + 0.2, dockD + 0.2));
  cols.push(boxCollider(gp, dockW / 2 + 0.75, dockZ, 1.6, 1.8));
  cols.push(boxCollider(ap, 0.4, 0, 2.3, 1.4));
}

/** Enclosed cow paddock with gate, trampled earth floor, lean-to shelter, trough, and hay feeder. */
function cowPaddock(b: Bucket, origin: Place, ground: GroundFn, cols: Collider[]): void {
  const { x0, x1, z0, z1, gateZ0, gateZ1 } = PADDOCK;
  drapeApron(b, origin, z0 + 0.15, z1 - 0.15, () => [x0 + 0.15, x1 - 0.15], 'gravel', '#7e6b4f', ground, 0.045, 2.0, 10);

  // Perimeter rails: west side leaves opening for the closed wooden paddock gate.
  railFence(b, origin, x0, z0, x0, gateZ0, ground, cols);
  railFence(b, origin, x0, gateZ1, x0, z1, ground, cols);
  railFence(b, origin, x0, z1, x1, z1, ground, cols);
  railFence(b, origin, x1, z1, x1, z0, ground, cols);
  railFence(b, origin, x1, z0, x0, z0, ground, cols);

  // Closed braced wooden gate on turnout-facing west edge.
  const gp0 = localAt(origin, x0, gateZ0, ground);
  const gp1 = localAt(origin, x0, gateZ1, ground);
  const gLen = gateZ1 - gateZ0;
  const pitch = -Math.atan2(gp1.y - gp0.y, gLen);
  const gMid: Place = { x: (gp0.x + gp1.x) / 2, y: (gp0.y + gp1.y) / 2, z: (gp0.z + gp1.z) / 2, rot: origin.rot };
  for (const gp of [gp0, gp1]) b.add('logs', boxGeo(0.22, 1.9, 0.22, 1), T(gp, 0, 0.78, 0), '#5d4d3a');
  for (const ry of [0.45, 0.85, 1.25]) b.add('boards', boxGeo(0.07, 0.14, gLen - 0.1, 1), T(gMid, 0, ry, 0, pitch, 0, 0), '#7a654b');
  b.add('boards', boxGeo(0.06, 0.11, Math.hypot(gLen - 0.2, 0.85), 1), T(gMid, 0, 0.85, 0, pitch + 0.24, 0, 0), '#6b5740');
  b.add('flat', boxGeo(0.1, 0.1, 0.35), T(gp1, 0, 0.92, -0.15), '#32302d');
  cols.push(boxCollider(origin, x0, (gateZ0 + gateZ1) / 2, 0.45, gLen));

  // Open-front cattle shelter lean-to at back-right of paddock, facing -z.
  const sx = 21.8, sz = 37.8, sw = 6.4, sd = 2.8;
  const sp = localAt(origin, sx, sz, ground, Math.PI);
  sp.y = minGround(origin, sx, sz, sw, sd, Math.PI, ground);
  for (const px of [-sw / 2 + 0.15, 0, sw / 2 - 0.15]) {
    b.add('logs', boxGeo(0.18, 2.75, 0.18, 1), T(sp, px, 1.25, -sd / 2 + 0.12), '#685742');
    b.add('logs', boxGeo(0.18, 2.25, 0.18, 1), T(sp, px, 1.0, sd / 2 - 0.12), '#685742');
  }
  b.add('boards', boxGeo(sw, 2.2, 0.08, 2), T(sp, 0, 1.05, -sd / 2 + 0.1), '#7c6b54');
  for (const side of [-1, 1]) b.add('boards', boxGeo(0.08, 2.35, sd, 1), T(sp, side * (sw / 2 - 0.1), 1.1, 0), '#74644e');
  b.add('slate', boxGeo(sw + 0.7, 0.08, sd + 0.7, 2), T(sp, 0, 2.45, 0, 0.19, 0, 0), '#94948c');
  b.add('hay', boxGeo(sw - 0.7, 0.26, sd - 0.7, 1), T(sp, 0, 0.14, 0.1), '#cbb67e');
  cols.push(boxCollider(sp, 0, 0, sw, sd));

  // Wooden water trough + standpipe near near-left corner.
  const tp = localAt(origin, 10.2, 22.8, ground);
  b.add('planks', boxGeo(3.2, 0.52, 0.76, 1), T(tp, 0, 0.26, 0), '#6d5b45');
  b.add('flat', boxGeo(2.96, 0.06, 0.56), T(tp, 0, 0.49, 0), '#3a4e54');
  b.add('rust', new THREE.CylinderGeometry(0.05, 0.05, 1.25, 6), T(tp, -1.75, 0.62, 0), '#6d6256');
  b.add('rust', boxGeo(0.28, 0.07, 0.07), T(tp, -1.6, 1.15, 0), '#6d6256');
  cols.push(boxCollider(tp, 0, 0, 3.4, 0.9));

  // Slatted hay feeder loaded with hay.
  const fp = localAt(origin, 22.0, 24.5, ground, 0.25);
  b.add('planks', boxGeo(2.5, 0.55, 1.2, 1), T(fp, 0, 0.35, 0), '#74624c');
  for (const fx of [-1.15, 0, 1.15]) b.add('logs', boxGeo(0.12, 1.1, 1.16, 1), T(fp, fx, 0.55, 0), '#665542');
  b.add('hay', boxGeo(2.2, 0.62, 0.95, 1), T(fp, 0, 0.76, 0), '#d0bc82');
  cols.push(boxCollider(fp, 0, 0, 2.6, 1.3));
}

/** Silo tower, hay ricks, milk-can stand, trailer, yard lamps, and connected entrance gate wings. */
function farmProps(b: Bucket, origin: Place, ground: GroundFn, r: RNG, cols: Collider[]): void {
  // Concrete silage tower behind cowshed.
  const sl = localAt(origin, -21.5, 42.0, ground);
  b.add('concrete', new THREE.CylinderGeometry(2.1, 2.1, 8.6, 12), T(sl, 0, 4.1, 0), '#b6b2a4');
  b.add('metalRoof', new THREE.ConeGeometry(2.35, 1.35, 12), T(sl, 0, 9.05, 0), '#7f857c');
  b.add('rust', boxGeo(0.42, 7.6, 0.14), T(sl, 2.15, 4.2, 0), '#6c5a4a');
  b.add('rust', new THREE.CylinderGeometry(0.22, 0.22, 5.2, 8), T(sl, 1.6, 3.2, -3.1, 0.68, 0, 0), '#737974');
  cols.push({ x: sl.x, z: sl.z, r: 2.3, hw: 0, hd: 0, rot: 0, box: false });

  // Loafed straw/hay ricks and a stack along far-left edge.
  for (const [lx, lz, turn, tint] of [[-17.2, 46.2, 0.08, '#cbb67c'], [-11.5, 45.8, -0.06, '#d4c08a']] as [number, number, number, string][]) {
    const hp = localAt(origin, lx, lz, ground, turn);
    b.add('hay', boxGeo(4.8, 2.1, 3.0, 2), T(hp, 0, 1.0, 0), tint);
    b.add('hay', boxGeo(4.4, 0.8, 2.2, 2), T(hp, 0, 2.35, 0), tint);
    cols.push(boxCollider(hp, 0, 0, 4.9, 3.1));
  }
  const hs = localAt(origin, -8.4, 45.5, ground, 0.5);
  haystack(b, hs, r, cols);

  // Milk-can stand and churns by the cowshed's milk-room door.
  const mp = localAt(origin, -12.1, 30.0, ground);
  b.add('planks', boxGeo(0.95, 0.36, 2.2, 1), T(mp, 0, 0.18, 0), '#7c694e');
  for (const cz of [-0.65, -0.2, 0.25, 0.68]) {
    const cx = cz === -0.2 ? 0.15 : -0.1;
    b.add('flat', new THREE.CylinderGeometry(0.17, 0.18, 0.58, 8), T(mp, cx, 0.65, cz), '#aeb4b8');
    b.add('flat', new THREE.CylinderGeometry(0.12, 0.15, 0.1, 8), T(mp, cx, 0.98, cz), '#8f969a');
  }
  cols.push(boxCollider(mp, 0, 0, 1.05, 2.3));

  // Two-wheeled kolkhoz tractor trailer parked neatly on far-left turnout edge.
  const tr = localAt(origin, -10.5, 39.2, ground, 0.42);
  b.add('boards', boxGeo(1.9, 0.62, 3.4, 1), T(tr, 0, 0.86, 0), '#537059');
  b.add('planks', boxGeo(1.78, 0.1, 3.28, 1), T(tr, 0, 0.54, 0), '#6d5c44');
  b.add('flat', boxGeo(0.12, 0.1, 1.5), T(tr, 0, 0.46, -2.35, 0.18, 0, 0), '#3d3c38');
  b.add('flat', boxGeo(0.28, 0.24, 0.28), T(tr, 0, 0.12, -3.0), '#6d5c44');
  for (const sx of [-1.02, 1.02]) {
    b.add('flat', new THREE.CylinderGeometry(0.42, 0.42, 0.24, 10), T(tr, sx, 0.42, 0.15, 0, 0, Math.PI / 2), '#242422');
  }
  cols.push(boxCollider(tr, 0, -0.2, 2.2, 4.2));

  // Diesel drums and supply pallets tucked against buildings.
  const dr = localAt(origin, -12.1, 2.2, ground);
  for (let i = 0; i < 3; i++) {
    b.add('rust', new THREE.CylinderGeometry(0.29, 0.29, 0.88, 8), T(dr, 0, 0.44, -0.7 + i * 0.7), i === 1 ? '#5b724f' : '#784132');
  }
  cols.push(boxCollider(dr, 0, 0, 0.75, 2.2));

  const cr = localAt(origin, 12.9, 2.4, ground);
  b.add('planks', boxGeo(1.0, 0.55, 1.2, 1), T(cr, 0, 0.28, 0), '#897454');
  cols.push(boxCollider(cr, 0, 0, 1.1, 1.3));

  // Yard lamp poles along perimeter edges.
  for (const [px, pz, armTurn] of [[-12.3, 20.0, Math.PI / 2], [12.6, 17.8, -Math.PI / 2]] as [number, number, number][]) {
    const lp = localAt(origin, px, pz, ground, armTurn);
    b.add('flat', new THREE.CylinderGeometry(0.1, 0.14, 7.6, 6), T(lp, 0, 3.6, 0), '#5a4834');
    b.add('flat', boxGeo(0.08, 0.08, 1.6), T(lp, 0, 7.2, 0.8, -0.15, 0, 0), '#5b5b56');
    b.add('lamp', boxGeo(0.3, 0.14, 0.55), T(lp, 0, 7.1, 1.55));
    cols.push({ x: lp.x, z: lp.z, r: 0.28, hw: 0, hd: 0, rot: 0, box: false });
  }

  // Entrance fence wings connected back to cowshed (-13.0, -8.0) and grain store (14.2, 2.0), leaving |x| <= 6.2 open.
  railFence(b, origin, -13.0, -7.9, -13.0, -9.5, ground, cols, [0.5, 0.9, 1.3], 1.45, '#7e6c52');
  railFence(b, origin, -13.0, -9.5, -6.2, -9.5, ground, cols, [0.5, 0.9, 1.3], 1.45, '#7e6c52');
  railFence(b, origin, 6.2, -9.5, 14.2, -9.5, ground, cols, [0.5, 0.9, 1.3], 1.45, '#7e6c52');
  railFence(b, origin, 14.2, -9.5, 14.2, 2.1, ground, cols, [0.5, 0.9, 1.3], 1.45, '#7e6c52');

  for (const gx of [-6.2, 6.2]) {
    const gp = localAt(origin, gx, -9.5, ground);
    b.add('logs', boxGeo(0.28, 2.35, 0.28, 1), T(gp, 0, 1.05, 0), '#5a4a38');
    b.add('metalRoof', boxGeo(0.4, 0.12, 0.4), T(gp, 0, 2.26, 0), '#4f6d52');
    const dir = Math.sign(gx);
    const hinge = localAt(origin, gx, -9.5, ground, dir * 0.16);
    const leafLen = 2.5;
    const leafMidZ = 0.14 + leafLen / 2;
    for (const hy of [0.46, 1.16]) {
      b.add('flat', boxGeo(0.14, 0.06, 0.28), T(hinge, 0, hy, 0.14), '#32302d');
    }
    b.add('boards', boxGeo(0.08, 1.32, leafLen, 1), T(hinge, 0, 0.84, leafMidZ), '#567258');
    for (const rz of [0.22, leafLen + 0.06]) {
      b.add('logs', boxGeo(0.11, 1.38, 0.1, 1), T(hinge, 0, 0.84, rz), '#4a5e48');
    }
    b.add('boards', boxGeo(0.1, 0.09, Math.hypot(leafLen - 0.1, 0.9), 1), T(hinge, 0, 0.84, leafMidZ, 0.36, 0, 0), '#4a5e48');
    cols.push(boxCollider(gp, 0, 0, 0.45, 0.45));
    cols.push(boxCollider(hinge, 0, leafMidZ, 0.35, leafLen + 0.1));
  }
}

/** Build the 1990s Bashkir kolkhoz farmyard around `origin` (18 m before gravel end, +z along road, +x right). */
export function buildFarmyard(
  b: Bucket,
  origin: Place,
  ground: (x: number, z: number) => number,
  r: RNG,
  cols: Collider[],
): void {
  // Continuous packed-earth/gravel apron covering entrance flare, road shoulders, service doors, and turning yard.
  drapeApron(b, origin, APRON_START, APRON_END, yardBounds, 'gravel', '#ab9674', ground);

  // Long existing cowshed parallel along the left (-x) side, yard-facing service doors toward +x.
  const fp = localAt(origin, -18.5, 14.0, ground, Math.PI / 2);
  fp.y = minGround(origin, -18.5, 14.0, 44, 11, Math.PI / 2, ground);
  farm(b, fp, r, cols);

  grainStore(b, origin, ground, cols);
  cowPaddock(b, origin, ground, cols);
  farmProps(b, origin, ground, r, cols);
}

/** Five cow homes inside the enclosed paddock (keep roam/leash <= 2 m). */
export function farmCowPlaces(origin: Place, ground: (x: number, z: number) => number): Place[] {
  const spots: [number, number, number][] = [
    [12.4, 27.5, 0.4],
    [17.2, 26.2, -1.1],
    [12.8, 34.2, 2.1],
    [18.0, 32.0, -2.4],
    [21.8, 29.8, -0.8],
  ];
  return spots.map(([lx, lz, turn]) => localAt(origin, lx, lz, ground, turn));
}
