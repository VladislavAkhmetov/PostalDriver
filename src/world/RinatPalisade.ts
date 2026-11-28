import * as THREE from 'three';
import { Bucket } from '../core/geom';
import { clamp, mulberry32, pick, rand } from '../core/math';
import { Place, T } from './Props';

const SLAT_COLORS = ['#718b61', '#769066', '#6b855c', '#7a936a', '#688159', '#738b65'] as const;
const RAIL_COLORS = ['#5d7852', '#58724e'] as const;
const POST_COLORS = ['#546b4b', '#5a7250'] as const;

const placedPosts = new WeakMap<Bucket, { x: number; z: number }[]>();

function plankStripe(index: number): [number, number] {
  const m = ((index % 10) + 10) % 10;
  return [(m * 6 + 1.2) / 64, (m * 6 + 5.8) / 64];
}

/** Custom 5-sided pointed picket prism with flat face normals and single-plank UVs. */
function pointedSlatGeo(w: number, h: number, d: number, tipDrop: number, tipSkew: number, u0: number, u1: number): THREE.BufferGeometry {
  const hw = w / 2;
  const hd = d / 2;
  const hs = h - tipDrop;
  const ring: [number, number][] = [
    [-hw, 0],
    [hw, 0],
    [hw, hs],
    [tipSkew, h],
    [-hw, hs],
  ];
  const pos: number[] = [];
  const uv: number[] = [];
  const uAt = (x: number) => u0 + ((x + hw) / w) * (u1 - u0);
  const push = (x: number, y: number, z: number, u: number, v: number) => {
    pos.push(x, y, z);
    uv.push(u, v);
  };

  for (let i = 1; i < 4; i++) {
    for (const [x, y] of [ring[0], ring[i], ring[i + 1]]) push(x, y, hd, uAt(x), y / 0.8);
    for (const [x, y] of [ring[0], ring[i + 1], ring[i]]) push(x, y, -hd, uAt(x), y / 0.8);
  }
  for (let i = 0; i < 5; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % 5];
    const ua = uAt(ax);
    const ub = uAt(bx);
    push(ax, ay, hd, ua, ay / 0.8);
    push(ax, ay, -hd, ua, ay / 0.8);
    push(bx, by, -hd, ub, by / 0.8);
    push(ax, ay, hd, ua, ay / 0.8);
    push(bx, by, -hd, ub, by / 0.8);
    push(bx, by, hd, ub, by / 0.8);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

function postGeo(w: number, h: number, d: number, u0: number, u1: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), uv.getY(i) * h);
  }
  return g;
}

function railGeo(len: number, h: number, d: number, u0: number, u1: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(len, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    const rx = uv.getX(i);
    const ry = uv.getY(i);
    if (i < 8) uv.setXY(i, u0 + rx * (u1 - u0), ry * h);
    else uv.setXY(i, u0 + ry * (u1 - u0), rx * len);
  }
  return g;
}

/**
 * Low weathered green picket palisade segment for Rinat's yard: individually pointed boards
 * with wide gaps, two low thin cross rails on the yard side, and stout square posts.
 */
export function rinatPalisade(b: Bucket, p: Place, length: number, rise: number): void {
  if (length < 0.08) return;
  const seed = (Math.round(p.x * 100) * 73856093) ^ (Math.round(p.z * 100) * 19349663) ^ (Math.round(length * 100) * 83492791);
  const rng = mulberry32(seed);
  const slope = Math.atan2(rise, length);
  const groundAt = (lx: number) => (lx / length) * rise;

  // Two thin cross rails low on the yard side (-Z behind the slats) following the grade.
  const railSpan = Math.hypot(length, rise);
  const railTint = pick(rng, RAIL_COLORS);
  for (const [ry, stripe] of [[0.16, 2], [0.43, 6]] as const) {
    const [u0, u1] = plankStripe(stripe);
    b.add('boards', railGeo(railSpan, 0.055, 0.026, u0, u1), T(p, 0, ry, 0, 0, 0, slope), railTint);
  }

  // Stout square posts on the yard side, deduplicated across adjacent segment boundaries.
  let posts = placedPosts.get(b);
  if (!posts) {
    posts = [];
    placedPosts.set(b, posts);
  }
  const c = Math.cos(p.rot);
  const s = Math.sin(p.rot);
  const postW = 0.105;
  const postZ = -0.065;
  const bury = 0.10;
  const bays = Math.max(1, Math.round(length / 1.9));
  for (let i = 0; i <= bays; i++) {
    const lx = -length / 2 + (i / bays) * length;
    const wx = p.x + lx * c + postZ * s;
    const wz = p.z - lx * s + postZ * c;
    if (posts.some(q => (q.x - wx) ** 2 + (q.z - wz) ** 2 < 0.55 * 0.55)) continue;
    posts.push({ x: wx, z: wz });
    const postH = rand(rng, 0.72, 0.76);
    const [u0, u1] = plankStripe(i * 3 + 1);
    b.add('boards', postGeo(postW, postH + bury, postW, u0, u1), T(p, lx, groundAt(lx) + (postH - bury) / 2, postZ), pick(rng, POST_COLORS));
  }

  // Individually pointed boards along the street face (+Z) with 0.11–0.14 m gaps.
  const count = Math.max(1, Math.round(length / 0.195));
  const step = length / count;
  const gap = clamp(step - 0.07, 0.11, 0.14);
  const baseW = clamp(step - gap, 0.064, 0.078);
  const slatZ = 0.025;
  for (let i = 0; i < count; i++) {
    const w = baseW + rand(rng, -0.004, 0.004);
    const minX = -length / 2 + w / 2 + 0.02;
    const maxX = length / 2 - w / 2 - 0.02;
    const rawX = -length / 2 + (i + 0.5) * step + rand(rng, -0.005, 0.005);
    const lx = minX <= maxX ? clamp(rawX, minX, maxX) : 0;
    const clearance = rand(rng, 0.01, 0.025);
    const topH = rand(rng, 0.60, 0.68);
    const h = topH - clearance;
    const tipDrop = rand(rng, 0.065, 0.095);
    const tipSkew = rand(rng, -0.005, 0.005);
    const tilt = rand(rng, -0.022, 0.022);
    const [u0, u1] = plankStripe(Math.floor(rng() * 10));
    b.add(
      'boards',
      pointedSlatGeo(w, h, 0.02, tipDrop, tipSkew, u0, u1),
      T(p, lx, groundAt(lx) + clearance, slatZ, 0, 0, tilt),
      pick(rng, SLAT_COLORS),
    );
  }
}
