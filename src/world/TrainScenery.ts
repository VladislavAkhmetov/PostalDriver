import * as THREE from 'three';
import { Atmosphere } from './Atmosphere';
import { Bucket, boxGeo, crossQuads, gableRoof, planeGeo } from '../core/geom';
import { paint, type Textures } from '../core/textures';
import type { RetroRenderer } from '../core/Renderer';
import { fbm, mulberry32, rand, smoothstep, type RNG } from '../core/math';
import { T as placeTransform, bench, fence, haystack, pole, well, woodpile, type Collider, type Place } from './Props';

/**
 * Side window of a moving elektrichka, early May, Bashkortostan.
 * The pass fills the renderer's viewport; the shot is composed for a mask
 * covering the margins, leaving the glass at about x 20–83% and y 8–90%.
 *
 * The train runs along +Z. The eye looks along +X.
 *   t = 0       edge of the conifers
 *   t = 1…3     one concrete pole close to the glass
 *   t = 3…6     open pale field (backdrop for dark red type on the glass)
 *   t = 6…9     village edge, weathered blue roof seen through trees
 */

const SPEED = 16;
const EYE = 2.48;
const HOUR = 9.5;
const POLE_X = 5.35;
const POLE_Z = SPEED * 2;
const BLUE_X = 34;
const BLUE_Z = SPEED * 7.55;
const SHED_X = 22.5;
const SHED_Z = SPEED * 6.75;
const GREY_X = 47;
const GREY_Z = SPEED * 8.55;

const SUN_ELEV = Math.sin(((HOUR - 6) / 12) * Math.PI) * 58 * (Math.PI / 180);
const SUN_AZ = (90 + HOUR * 15) * (Math.PI / 180);
const SUN = new THREE.Vector3(
  Math.cos(SUN_ELEV) * Math.sin(SUN_AZ),
  Math.sin(SUN_ELEV),
  -Math.cos(SUN_ELEV) * Math.cos(SUN_AZ),
);

const PALE = new THREE.Color('#efe4c2');
const YOUNG = new THREE.Color('#d7e4a4');
const MEADOW = new THREE.Color('#b9c88e');
const FLOOR = new THREE.Color('#6e7a4a');
const DAMP = new THREE.Color('#8d9864');
const YARD = new THREE.Color('#c6bc9a');

type Put = (key: string, g: THREE.BufferGeometry, m?: THREE.Matrix4, color?: THREE.ColorRepresentation) => void;
type TreeKind = 'spruce' | 'pine' | 'birch' | 'bush' | 'bloom' | 'tuft';

interface Sprout {
  x: number;
  z: number;
  h: number;
  tint: THREE.ColorRepresentation;
}

/** Gentle May ground: cess, a grass ditch, then a rolling field and a far ridge. */
function landY(x: number, z: number): number {
  const field = (fbm(x * 0.011, z * 0.01, 3, 5) - 0.5) * 0.72;
  const fine = (fbm(x * 0.075, z * 0.066, 2, 8) - 0.5) * 0.07;
  const ridge = smoothstep(98, 200, x) * (5 + 20 * fbm(z * 0.009, x * 0.011, 3, 4));
  const cess = smoothstep(7.6, 3.1, x) * 0.24;
  const ditch = Math.exp(-((x - 8.7) ** 2) / 6.2) * 0.3;
  return field * smoothstep(7, 18, x) + fine + ridge + cess - ditch;
}

function contact(x: number, z: number): number {
  const well = (cx: number, cz: number, rx: number, rz: number) => {
    const k = Math.hypot((x - cx) / rx, (z - cz) / rz);
    return k < 1 ? 0.8 + 0.2 * k : 1;
  };
  return Math.min(
    well(BLUE_X, BLUE_Z, 7.2, 5.6),
    well(SHED_X, SHED_Z, 3.6, 3.2),
    well(GREY_X, GREY_Z, 5.2, 4.4),
    well(POLE_X, POLE_Z, 1.1, 1.1),
  );
}

/** Vertical field of view that keeps the glass opening near 62° wide on a landscape frame. */
function frameFov(aspect: number): number {
  const windowFrac = 0.63;
  const tanHalfH = Math.tan((62 * Math.PI) / 360) / windowFrac;
  const vFov = 2 * Math.atan(tanHalfH / Math.max(0.42, aspect)) * (180 / Math.PI);
  return THREE.MathUtils.clamp(vFov, 48, 74);
}

function displace(
  geo: THREE.BufferGeometry,
  height: (x: number, z: number) => number,
  tint: (x: number, z: number, ny: number, out: THREE.Color) => void,
  uvScale: number,
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, height(x, z));
    uv.setXY(i, x / uvScale, z / uvScale);
  }
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  let facing = 0;
  for (let i = 0; i < nrm.count; i++) facing += nrm.getY(i);
  if (facing < 0) {
    for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
  }
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    tint(pos.getX(i), pos.getZ(i), nrm.getY(i), c);
    const nd = nrm.getX(i) * SUN.x + nrm.getY(i) * SUN.y + nrm.getZ(i) * SUN.z;
    c.multiplyScalar((0.88 + 0.18 * THREE.MathUtils.clamp(nd, 0, 1)) * contact(pos.getX(i), pos.getZ(i)));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeBoundingSphere();
}

function fieldTint(x: number, z: number, _ny: number, out: THREE.Color): void {
  const n = fbm(x * 0.021, z * 0.018, 3, 21);
  out.copy(MEADOW).lerp(YOUNG, smoothstep(0.38, 0.72, n));
  const wood = smoothstep(30, 10, z) * smoothstep(52, 8, x);
  out.lerp(FLOOR, wood * 0.85);
  const open = smoothstep(34, 48, z) * (1 - smoothstep(98, 112, z)) * smoothstep(11, 18, x) * (1 - smoothstep(78, 118, x));
  out.lerp(PALE, open * (0.72 + 0.28 * n));
  const yard = smoothstep(104, 116, z) * (1 - smoothstep(156, 172, z)) * smoothstep(16, 26, x) * (1 - smoothstep(58, 72, x));
  out.lerp(YARD, yard * 0.55);
  if (Math.abs(x - 8.7) < 2.4) out.lerp(DAMP, 0.5 * (1 - Math.abs(x - 8.7) / 2.4));
}

function ballastY(x: number, z: number): number {
  const edge = smoothstep(3.5, 5.15, x);
  const crown = 0.38 + (fbm(x * 0.35, z * 0.12, 2, 2) - 0.5) * 0.045;
  return crown * (1 - edge) + (landY(x, z) + 0.035) * edge;
}

function ribbon(samples: { x: number; z: number; half: number }[], lift: number): THREE.BufferGeometry {
  const n = samples.length;
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  const col = new Float32Array(n * 2 * 3);
  const idx: number[] = [];
  let span = 0;
  const tint = new THREE.Color('#e4d2b4');
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(n - 1, i + 1)];
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const px = -tz;
    const pz = tx;
    if (i > 0) span += Math.hypot(s.x - samples[i - 1].x, s.z - samples[i - 1].z);
    for (const side of [-1, 1]) {
      const x = s.x + px * s.half * side;
      const z = s.z + pz * s.half * side;
      const o = (i * 2 + (side < 0 ? 0 : 1)) * 3;
      pos[o] = x;
      pos[o + 1] = landY(x, z) + lift;
      pos[o + 2] = z;
      const uo = (i * 2 + (side < 0 ? 0 : 1)) * 2;
      uv[uo] = span / 1.7;
      uv[uo + 1] = side < 0 ? 0 : 1;
      tint.set('#e4d2b4').lerp(new THREE.Color('#c8b292'), fbm(x * 0.4, z * 0.4, 2, 9));
      col[o] = tint.r;
      col[o + 1] = tint.g;
      col[o + 2] = tint.b;
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    idx.push(a, b, d, a, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  let facing = 0;
  for (let i = 0; i < nrm.count; i++) facing += nrm.getY(i);
  if (facing < 0) {
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
    geo.setIndex(idx);
    geo.computeVertexNormals();
  }
  geo.computeBoundingSphere();
  return geo;
}

function cottage(put: Put, p: Place, o: { w: number; d: number; h: number; roof: string; wall: string; logs: boolean; windows: boolean; aerial: boolean }): void {
  const { w, d, h: hw } = o;
  const base = 0.42;
  const wall = o.logs ? 'logs' : 'boards';
  put('concrete', boxGeo(w + 0.36, 0.72, d + 0.36), placeTransform(p, 0, base - 0.28, 0), '#9a9488');
  put(wall, boxGeo(w, hw, d, 1.55), placeTransform(p, 0, base + hw / 2, 0), o.wall);
  if (o.logs) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      put('woodEnds', boxGeo(0.3, hw, 0.3, 0.55), placeTransform(p, sx * (w / 2 + 0.05), base + hw / 2, sz * (d / 2 + 0.05)), '#c4b496');
    }
  }
  const rise = w * (o.windows ? 0.48 : 0.34);
  const { roof, gables } = gableRoof(w, d, rise, 0.4, 1.35);
  put('metalRoof', roof, placeTransform(p, 0, base + hw, 0), o.roof);
  put('boards', gables, placeTransform(p, 0, base + hw, 0), '#e4dcc8');
  put('flat', boxGeo(0.16, 0.09, d + 0.85), placeTransform(p, -(w / 2 + 0.1), base + hw + 0.02, 0), '#f5f1e6');
  put('flat', boxGeo(0.16, 0.09, d + 0.85), placeTransform(p, w / 2 + 0.1, base + hw + 0.02, 0), '#f5f1e6');
  const face = -Math.PI / 2;
  if (o.windows) {
    const wy = base + hw * 0.56;
    for (const z of [-d * 0.2, d * 0.14]) {
      put('flat', planeGeo(1.28, 1.66), placeTransform(p, -w / 2 - 0.03, wy, z, 0, face), '#f7f3ea');
      put('winBlue', planeGeo(1.02, 1.36), placeTransform(p, -w / 2 - 0.055, wy, z, 0, face));
    }
    put('door', planeGeo(0.84, 1.86), placeTransform(p, -w / 2 - 0.055, base + 0.96, d * 0.38, 0, face));
    put('brickRed', boxGeo(0.46, 1.2, 0.46), placeTransform(p, w * 0.16, base + hw + rise * 0.58, -d * 0.06), '#c48472');
  } else {
    put('door', planeGeo(0.78, 1.7), placeTransform(p, -w / 2 - 0.04, base + 0.88, 0.15, 0, face));
  }
  if (o.aerial) {
    const top = base + hw + rise;
    put('flat', boxGeo(0.04, 1.45, 0.04), placeTransform(p, -w * 0.18, top + 0.4, d * 0.1), '#3a3a38');
    for (let i = 0; i < 3; i++) put('flat', boxGeo(0.64 - i * 0.14, 0.025, 0.025), placeTransform(p, -w * 0.18, top + 0.62 + i * 0.24, d * 0.1), '#3a3a38');
  }
}

function plant(list: Sprout[], x: number, z: number, h: number, tint: THREE.ColorRepresentation): void {
  list.push({ x, z, h, tint });
}

function scatter(
  rng: RNG,
  into: Sprout[],
  n: number,
  x0: number, x1: number, z0: number, z1: number,
  minDist: number,
  h0: number, h1: number,
  tint: THREE.ColorRepresentation,
  accept: (x: number, z: number) => boolean,
): void {
  const taken = into;
  let guard = 0;
  let made = 0;
  while (made < n && guard++ < n * 50) {
    const x = rand(rng, x0, x1);
    const z = rand(rng, z0, z1);
    if (!accept(x, z)) continue;
    let clear = true;
    for (let i = 0; i < taken.length; i++) {
      const dx = taken[i].x - x;
      const dz = taken[i].z - z;
      if (dx * dx + dz * dz < minDist * minDist) { clear = false; break; }
    }
    if (!clear) continue;
    plant(taken, x, z, rand(rng, h0, h1), tint);
    made++;
  }
}

/** Tall shapes stay out of the pale field and out of the gap in front of the blue roof. */
function openGlass(x: number, z: number): boolean {
  if (z > 30 && z < 104 && x < 132) return false;
  if (x > 8 && x < BLUE_X - 1.2 && Math.abs(z - BLUE_Z) < 6.5) return false;
  return x > 7;
}

export class TrainScenery {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.18, 2000);
  private readonly atmo: Atmosphere;
  private readonly tex: THREE.Texture[] = [];
  private prevT = -1;
  private dead = false;

  constructor(T: Textures) {
    this.camera.rotation.order = 'YXZ';
    this.atmo = new Atmosphere(this.scene);
    this.atmo.setDayWeather('Ясно');
    this.atmo.setClock(HOUR);
    this.atmo.update(40, 2000, this.camera.position);
    this.atmo.sun.castShadow = false;
    this.atmo.sun.intensity = 1.85;
    this.atmo.hemi.intensity = 1.3;

    const tuftMap = paint(32, 64, (g, w, h, r) => {
      g.clearRect(0, 0, w, h);
      for (let i = 0; i < 16; i++) {
        const x = Math.floor(4 + r() * (w - 8));
        const top = Math.floor(4 + r() * 28);
        const lean = (r() - 0.5) * 7;
        g.fillStyle = r() < 0.4 ? '#e3ecc0' : r() < 0.75 ? '#c5d892' : '#8fb068';
        for (let y = top; y < h; y++) {
          const blade = x + Math.floor((lean * (h - y)) / Math.max(1, h - top));
          g.fillRect(blade, y, 1, 1);
        }
        if (r() < 0.34) {
          g.fillStyle = r() < 0.55 ? '#f4e48a' : '#fff8dc';
          g.fillRect(Math.floor(x + lean - 1), top, 3, 2);
        }
      }
    }, { seed: 5, repeat: false });
    const bloomMap = paint(64, 64, (g, w, h, r) => {
      g.clearRect(0, 0, w, h);
      const greens = ['#6f9a48', '#93bc62', '#c5dca0', '#4e7836'];
      for (let i = 0; i < 240; i++) {
        const a = r() * Math.PI;
        const d = Math.sqrt(r());
        const x = w / 2 + Math.cos(a) * (r() < 0.5 ? -1 : 1) * w * 0.44 * d;
        const y = h - 2 - Math.sin(a) * h * 0.8 * d;
        g.fillStyle = greens[Math.floor(r() * greens.length)];
        g.fillRect(Math.floor(x), Math.floor(y), 2, 2);
      }
      for (let i = 0; i < 80; i++) {
        const a = r() * Math.PI;
        const d = Math.sqrt(r()) * 0.9;
        const x = w / 2 + Math.cos(a) * (r() < 0.5 ? -1 : 1) * w * 0.34 * d;
        const y = h * 0.52 - Math.sin(a) * h * 0.42 * d;
        g.fillStyle = r() < 0.82 ? '#f7f5f0' : '#f4e0e6';
        g.fillRect(Math.floor(x), Math.floor(y), 2, 2);
      }
    }, { seed: 6, repeat: false });
    this.tex.push(tuftMap, bloomMap);

    const lambert = (map?: THREE.Texture | null, extra: THREE.MeshLambertMaterialParameters = {}) =>
      new THREE.MeshLambertMaterial({ map: map ?? null, vertexColors: true, ...extra });
    const DS = THREE.DoubleSide;
    const mats: Record<string, THREE.Material> = {
      flat: lambert(null, { side: DS }),
      logs: lambert(T.logs),
      boards: lambert(T.boards, { side: DS }),
      concrete: lambert(T.concrete),
      woodEnds: lambert(T.woodEnds),
      brickRed: lambert(T.brickRed),
      planks: lambert(T.planks),
      metalRoof: lambert(T.metalRoof, { side: DS }),
      slate: lambert(T.slate, { side: DS }),
      hay: lambert(T.hay),
      dirt: lambert(T.dirt),
      picket: lambert(T.picket, { alphaTest: 0.5, side: DS }),
      winBlue: lambert(T.winBlue, { alphaTest: 0.5, side: DS }),
      door: lambert(T.door),
    };
    const bucket = new Bucket();
    const put: Put = (key, g, m, color) => {
      bucket.add(key, g, m, color);
      g.dispose();
    };

    const groundGeo = new THREE.PlaneGeometry(236, 340, 96, 128);
    groundGeo.rotateX(-Math.PI / 2);
    groundGeo.translate(122, 0, 90);
    displace(groundGeo, landY, fieldTint, 2.4);
    const ground = new THREE.Mesh(groundGeo, lambert(T.grass));
    ground.name = 'may-field';
    ground.matrixAutoUpdate = false;
    this.scene.add(ground);

    const ballastGeo = new THREE.PlaneGeometry(3.3, 340, 8, 80);
    ballastGeo.rotateX(-Math.PI / 2);
    ballastGeo.translate(3.55, 0, 90);
    displace(ballastGeo, ballastY, (x, z, _ny, out) => {
      out.set('#f3f0e6').lerp(new THREE.Color('#d5d0c4'), fbm(x * 0.5, z * 0.2, 2, 3));
    }, 1.8);
    const ballastMat = lambert(T.gravel);
    ballastMat.polygonOffset = true;
    ballastMat.polygonOffsetFactor = -1.5;
    ballastMat.polygonOffsetUnits = -1.5;
    const ballast = new THREE.Mesh(ballastGeo, ballastMat);
    ballast.name = 'cess';
    ballast.renderOrder = 1;
    ballast.matrixAutoUpdate = false;
    this.scene.add(ballast);

    const lane: { x: number; z: number; half: number }[] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      lane.push({
        x: 14 + t * 15 + Math.sin(t * Math.PI) * 2.2,
        z: 104 + t * 26,
        half: 0.78 + Math.sin(t * 5.2) * 0.14,
      });
    }
    const laneMat = lambert(T.dirt);
    laneMat.polygonOffset = true;
    laneMat.polygonOffsetFactor = -2;
    laneMat.polygonOffsetUnits = -2;
    const laneMesh = new THREE.Mesh(ribbon(lane, 0.04), laneMat);
    laneMesh.name = 'lane';
    laneMesh.renderOrder = 1;
    laneMesh.matrixAutoUpdate = false;
    this.scene.add(laneMesh);

    const at = (x: number, z: number, rot = 0): Place => ({ x, y: landY(x, z), z, rot });
    cottage(put, at(BLUE_X, BLUE_Z), { w: 8.6, d: 6.6, h: 2.82, roof: '#9ec8e2', wall: '#eadcc6', logs: true, windows: true, aerial: true });
    cottage(put, at(SHED_X, SHED_Z), { w: 4.4, d: 3.5, h: 2.15, roof: '#a85b42', wall: '#d2c2a8', logs: false, windows: false, aerial: false });
    cottage(put, at(GREY_X, GREY_Z), { w: 6.4, d: 5.5, h: 2.5, roof: '#c9ccc4', wall: '#dccdb6', logs: true, windows: true, aerial: false });

    const yard = at(BLUE_X - 7.5, BLUE_Z + 4.2);
    put('flat', boxGeo(3.4, 0.02, 0.03), placeTransform(yard, 0, 1.65, 0), '#5c5144');
    for (const [x, tint] of [[-0.85, '#f3f0e6'], [0.15, '#9a3c34'], [1.05, '#e7e2d4']] as [number, string][]) {
      put('flat', planeGeo(0.72, 0.95), placeTransform(yard, x, 1.15, 0, 0, -Math.PI / 2), tint);
    }
    put('dirt', boxGeo(4.6, 0.14, 1.25, 1.2), placeTransform(at(BLUE_X, BLUE_Z), -1.2, 0.05, 4.6), '#b08a62');
    put('flat', boxGeo(4.3, 0.04, 1.05), placeTransform(at(BLUE_X, BLUE_Z), -1.2, 0.14, 4.6), '#c3d29a');
    put('dirt', boxGeo(3.2, 0.14, 1.15, 1.2), placeTransform(at(BLUE_X, BLUE_Z), 2.4, 0.05, 4.5), '#a68460');
    put('flat', boxGeo(2.9, 0.04, 0.95), placeTransform(at(BLUE_X, BLUE_Z), 2.4, 0.14, 4.5), '#b7c888');

    const cols: Collider[] = [];
    const propRng = mulberry32(1998);
    pole(bucket, { x: POLE_X, y: landY(POLE_X, POLE_Z) - 0.2, z: POLE_Z, rot: 0 }, mulberry32(11), true);
    fence(bucket, { ...at(18.6, BLUE_Z - 8.5), rot: Math.PI / 2 }, 9, propRng);
    fence(bucket, { ...at(18.2, BLUE_Z + 9.2), rot: Math.PI / 2 }, 7.5, propRng);
    well(bucket, at(BLUE_X - 6.2, BLUE_Z - 9.4, 0.4), cols);
    bench(bucket, at(BLUE_X - 8.4, BLUE_Z + 3.2, 0.8));
    woodpile(bucket, at(SHED_X + 3.1, SHED_Z + 1.6, 0.6));
    haystack(bucket, at(40, BLUE_Z - 16, 0.3), propRng, cols);
    this.scene.add(bucket.build(mats, 'yards'));

    const treeMat = (map: THREE.Texture) => new THREE.MeshLambertMaterial({ map, alphaTest: 0.5, side: DS });
    const spruce = treeMat(T.spruce);
    const pine = treeMat(T.pine);
    const birch = treeMat(T.birchSummer);
    const bush = treeMat(T.bushSummer);
    const bloom = treeMat(bloomMap);
    const tuft = treeMat(tuftMap);
    const lists: Record<TreeKind, Sprout[]> = { spruce: [], pine: [], birch: [], bush: [], bloom: [], tuft: [] };
    const front: [number, number, number, 'spruce' | 'pine'][] = [
      [8.6, -1.4, 16, 'spruce'], [10.8, 2.6, 17.5, 'spruce'], [7.8, 5.8, 13.5, 'pine'],
      [12.4, -5.2, 15.5, 'spruce'], [14.6, 0.6, 12.5, 'spruce'], [11.2, 8.4, 14.5, 'pine'],
      [16.2, -3.4, 18, 'spruce'], [9.2, -7.6, 13, 'spruce'], [18.4, 4.8, 12, 'spruce'],
      [13.8, 12.2, 15, 'pine'], [20.2, -6.4, 16.5, 'spruce'], [21.6, 2.2, 13.5, 'spruce'],
      [15.4, -11.5, 17, 'pine'], [24.2, 8.6, 14, 'spruce'], [17.6, 16.2, 12.5, 'spruce'],
    ];
    for (const [x, z, h, kind] of front) plant(lists[kind], x, z, h, '#f4f6f2');
    const rng = mulberry32(502);
    scatter(rng, lists.spruce, 14, 16, 40, -20, 24, 4.8, 11, 18, '#e7eee8', (x, z) => z < 26 && x > 14);
    scatter(rng, lists.pine, 6, 18, 38, -16, 22, 5.5, 13, 19, '#eef2ea', (x, z) => z < 24);
    const frameZ = [BLUE_Z - 13, BLUE_Z - 8.2, BLUE_Z + 9.4, BLUE_Z + 15.5, BLUE_Z + 23];
    const frameX = [15.2, 18.4, 14.4, 19.2, 16.6];
    const frameH = [11, 13.5, 12, 10.5, 14];
    for (let i = 0; i < frameZ.length; i++) plant(lists.birch, frameX[i], frameZ[i], frameH[i], i % 2 ? '#e7f0c4' : '#d5e4a6');
    plant(lists.birch, 46, BLUE_Z - 3, 13, '#dbe8b4');
    plant(lists.birch, 44, BLUE_Z + 6, 11.5, '#e8f2c8');
    plant(lists.spruce, 50, BLUE_Z + 1.5, 15, '#d5ddd6');
    plant(lists.birch, 28, GREY_Z - 6, 12, '#dceab8');
    plant(lists.birch, 24, GREY_Z + 7, 10, '#eaf3cc');
    plant(lists.pine, 36, GREY_Z + 4, 14, '#e4ece6');
    scatter(rng, lists.birch, 8, 14, 42, 150, 188, 6, 9, 15, '#e4efc0', (x, z) => openGlass(x, z));
    scatter(rng, lists.bush, 10, 12, 36, 106, 160, 3.2, 1.6, 2.8, '#d5e6ae', (x, z) => z > 106);
    plant(lists.bloom, 12.4, 21.5, 3.2, '#f4f6ee');
    plant(lists.bloom, 13.2, BLUE_Z - 10, 3.4, '#f7f8f2');
    plant(lists.bloom, 15.6, BLUE_Z + 12, 2.9, '#f3f6ee');
    plant(lists.bloom, 17.4, GREY_Z - 5, 3.1, '#f6f4ef');
    scatter(rng, lists.tuft, 70, 4.3, 8.4, -16, 200, 1.25, 0.38, 0.72, '#e7f0c6', () => true);
    scatter(rng, lists.tuft, 36, 14, 48, 40, 100, 2.4, 0.28, 0.55, '#f3f6d8', (x) => x > 13);
    scatter(rng, lists.spruce, 420, 134, 222, -110, 260, 4.5, 14, 22, '#b7c3bb', () => true);
    scatter(rng, lists.pine, 120, 140, 216, -105, 260, 5.5, 15, 23, '#c5d0c6', () => true);
    scatter(rng, lists.birch, 60, 125, 188, -100, 250, 6, 12, 18, '#c9d6b4', () => true);

    const aspect: Record<TreeKind, number> = { spruce: 0.46, pine: 0.52, birch: 0.52, bush: 1.05, bloom: 0.95, tuft: 0.72 };
    const matOf: Record<TreeKind, THREE.Material> = { spruce, pine, birch, bush, bloom, tuft };
    const geoOf: Record<TreeKind, THREE.BufferGeometry> = {
      spruce: crossQuads(3), pine: crossQuads(3), birch: crossQuads(3),
      bush: crossQuads(2), bloom: crossQuads(2), tuft: crossQuads(2),
    };
    const spin = mulberry32(77);
    (Object.keys(lists) as TreeKind[]).forEach((kind) => {
      const items = lists[kind];
      if (!items.length) return;
      const mesh = new THREE.InstancedMesh(geoOf[kind], matOf[kind], items.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const p = new THREE.Vector3();
      const s = new THREE.Vector3();
      const up = new THREE.Vector3(0, 1, 0);
      const tint = new THREE.Color();
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const y = landY(it.x, it.z) - (kind === 'tuft' ? 0.02 : 0.12);
        const wide = it.h * aspect[kind] * (kind === 'tuft' ? 0.75 + spin() * 0.5 : 1);
        q.setFromAxisAngle(up, spin() * Math.PI * 2);
        mesh.setMatrixAt(i, m.compose(p.set(it.x, y, it.z), q, s.set(wide, it.h, wide)));
        mesh.setColorAt(i, tint.set(it.tint));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.name = kind;
      this.scene.add(mesh);
    });
  }

  render(renderer: RetroRenderer, elapsedSeconds: number): void {
    if (this.dead || !Number.isFinite(elapsedSeconds)) return;
    const { x: width, y: height } = renderer.internal;

    const t = Math.max(0, elapsedSeconds);
    const dt = this.prevT < 0 ? 0.016 : Math.min(0.05, Math.max(0, t - this.prevT));
    this.prevT = t;
    const joint = Math.sin(t * 10.6) * 0.006;
    const heave = Math.sin(t * 2.35) * 0.013;
    this.camera.position.set(
      0.42 + Math.sin(t * 1.55) * 0.017,
      EYE + joint + heave,
      SPEED * t,
    );
    this.camera.rotation.set(
      -0.092 + Math.sin(t * 1.15) * 0.0025,
      -Math.PI / 2 + Math.sin(t * 0.55) * 0.006,
      Math.sin(t * 1.4) * 0.004,
    );
    this.camera.aspect = width / height;
    this.camera.fov = frameFov(this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.atmo.update(dt, 2000, this.camera.position);
    this.atmo.sun.intensity = 1.85;
    this.atmo.hemi.intensity = 1.3;

    this.atmo.fog.near = 46;
    this.atmo.fog.far = 260;
    renderer.setGrade(this.atmo.grade);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      if (mesh.geometry) geos.add(mesh.geometry);
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((m) => mats.add(m));
      else if (material) mats.add(material);
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    this.tex.forEach((tex) => tex.dispose());
    this.scene.clear();
  }
}
