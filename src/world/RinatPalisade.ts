import * as THREE from 'three';
import { Bucket } from '../core/geom';
import { clamp, mulberry32, pick, rand } from '../core/math';
import { Place, T } from './Props';

const SLAT_COLORS = ['#fff46c', '#fae966', '#fff77c', '#f3e164', '#fced74', '#efe06c'] as const;
const RAIL_COLORS = ['#e4d15c', '#dac656'] as const;
const POST_COLORS = ['#d6c252', '#cbb74c'] as const;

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
 * Yellow painted-wood village picket palisade segment for Rinat's yard: taller, denser
 * individually pointed boards with ~0.048–0.06 m gaps, two cross rails behind, and taller square posts.
 */
export function rinatPalisade(b: Bucket, p: Place, length: number, rise: number, standingPosts = true): void {
  if (length < 0.08) return;
  const seed = (Math.round(p.x * 100) * 73856093) ^ (Math.round(p.z * 100) * 19349663) ^ (Math.round(length * 100) * 83492791);
  const rng = mulberry32(seed);
  const slope = Math.atan2(rise, length);
  const groundAt = (lx: number) => (lx / length) * rise;

  // Two cross rails on the yard side (-Z behind the slats) following the grade.
  const railSpan = Math.hypot(length, rise);
  const railTint = pick(rng, RAIL_COLORS);
  for (const [ry, stripe] of [[0.24, 2], [0.74, 6]] as const) {
    const [u0, u1] = plankStripe(stripe);
    b.add('paintedBoards', railGeo(railSpan, 0.072, 0.032, u0, u1), T(p, 0, ry, -0.002, 0, 0, slope), railTint);
  }

  // Square posts on the yard side, deduplicated across adjacent segment boundaries.
  let posts = placedPosts.get(b);
  if (!posts) {
    posts = [];
    placedPosts.set(b, posts);
  }
  const c = Math.cos(p.rot);
  const s = Math.sin(p.rot);
  const postW = 0.11;
  const postZ = -0.068;
  const bury = 0.12;
  const bays = Math.max(1, Math.round(length / 1.9));
  for (let i = 0; standingPosts && i <= bays; i++) {
    const lx = -length / 2 + (i / bays) * length;
    const wx = p.x + lx * c + postZ * s;
    const wz = p.z - lx * s + postZ * c;
    if (posts.some(q => (q.x - wx) ** 2 + (q.z - wz) ** 2 < 0.55 * 0.55)) continue;
    posts.push({ x: wx, z: wz });
    const postH = rand(rng, 1.07, 1.11);
    const [u0, u1] = plankStripe(i * 3 + 1);
    b.add('paintedBoards', postGeo(postW, postH + bury, postW, u0, u1), T(p, lx, groundAt(lx) + (postH - bury) / 2, postZ), pick(rng, POST_COLORS));
  }

  // Individually pointed 0.96–1.015 m boards (top 0.97–1.033 m) along the street face (+Z) with 0.048–0.06 m gaps.
  const count = Math.max(1, Math.round(length / 0.162));
  const step = length / count;
  const gap = count > 1 ? clamp(step * 0.34, 0.048, 0.06) : Math.max(0, length - 0.108);
  const minW = Math.min(0.10, Math.max(0.055, step - gap));
  const baseW = count > 1 ? clamp(step - gap, minW, 0.115) : clamp(length - 0.03, 0.06, 0.108);
  const slatZ = 0.026;
  for (let i = 0; i < count; i++) {
    const w = baseW + rand(rng, -0.003, 0.003);
    const minX = -length / 2 + w / 2 + 0.015;
    const maxX = length / 2 - w / 2 - 0.015;
    const rawX = -length / 2 + (i + 0.5) * step + rand(rng, -0.003, 0.003);
    const lx = minX <= maxX ? clamp(rawX, minX, maxX) : 0;
    const clearance = rand(rng, 0.01, 0.018);
    const h = rand(rng, 0.96, 1.015);
    const tipDrop = rand(rng, 0.095, 0.125);
    const tipSkew = rand(rng, -0.006, 0.006);
    const tilt = rand(rng, -0.018, 0.018);
    const [u0, u1] = plankStripe(Math.floor(rng() * 10));
    b.add(
      'paintedBoards',
      pointedSlatGeo(w, h, 0.022, tipDrop, tipSkew, u0, u1),
      T(p, lx, groundAt(lx) + clearance, slatZ, 0, 0, tilt),
      pick(rng, SLAT_COLORS),
    );
  }
}
