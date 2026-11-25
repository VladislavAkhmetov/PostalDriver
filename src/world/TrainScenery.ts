import * as THREE from 'three';
import { barn, folkHouse, munca } from './Urmanly';
import { Atmosphere } from './Atmosphere';
import { TrainDoor } from './TrainDoor';
import { Bucket, boxGeo, crossQuads, planeGeo } from '../core/geom';
import { FOLK_SCHEMES, folkGableTex, folkWindowTex, paint, type Textures } from '../core/textures';
import type { RetroRenderer } from '../core/Renderer';
import { fbm, mulberry32, rand, smoothstep, type RNG } from '../core/math';
import { T as placeTransform, bench, fence, haystack, pole, well, woodpile, type Collider, type Place } from './Props';

/** Sideways from the train. The last house carries the same carved blue sun as the courtyard. */
const SPEED = 16;
const EYE = 2.48;
const DOOR_DISTANCE = 0.8;
const REST_YAW = -Math.PI / 2 - 0.07;
const REST_PITCH = -0.045;
const MORNING_ROUTE_S = 560;
const POLE_X = 5.35;
const POLE_Z = SPEED * 2;
const BLUE_X = 26;
const BLUE_Z = SPEED * 9.55;
const SHED_X = 22.5;
const SHED_Z = SPEED * 6.75;
const GREY_X = 47;
const GREY_Z = SPEED * 7.4;

const PALE = new THREE.Color('#d8ca9d');
const YOUNG = new THREE.Color('#b9c497');
const MEADOW = new THREE.Color('#97a374');
const FLOOR = new THREE.Color('#6e7a4a');
const DAMP = new THREE.Color('#8d9864');
const STUBBLE = new THREE.Color('#ae906b');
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
  return THREE.MathUtils.clamp(vFov * 0.83, 40, 65);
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
    c.multiplyScalar(contact(pos.getX(i), pos.getZ(i)));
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
  // Pool the low morning light between the trunks, before the meadow opens.
  const canopy = fbm(x * 0.12 + z * 0.08, z * 0.27, 3, 31);
  out.multiplyScalar(1 - wood * (0.18 + 0.36 * smoothstep(0.3, 0.63, canopy)));
  const open = smoothstep(34, 48, z) * (1 - smoothstep(98, 112, z)) * smoothstep(11, 18, x) * (1 - smoothstep(78, 118, x));
  out.lerp(PALE, open * (0.72 + 0.28 * n));
  // Long strips of last year's stubble and turned soil run obliquely away from the track.
  const cross = x + z * 0.16 + 3 * Math.sin(z * 0.035);
  const plot = smoothstep(31, 33, cross) * (1 - smoothstep(61, 64, cross));
  const rows = 0.5 + 0.5 * Math.sin(cross * 0.95);
  out.lerp(STUBBLE, open * plot * (0.46 + 0.25 * rows));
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
  private readonly door = new TrainDoor();
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.18, 2000);
  private readonly atmo: Atmosphere;
  private readonly tex: THREE.Texture[] = [];
  private prevT = -1;
  private dead = false;

  constructor(T: Textures) {
    this.camera.rotation.order = 'YXZ';
    this.door.rotation.set(REST_PITCH, REST_YAW, 0, 'YXZ');
    this.scene.add(this.door);
    this.atmo = new Atmosphere(this.scene);
    this.atmo.update(40, MORNING_ROUTE_S, this.camera.position);
    this.atmo.sun.castShadow = false;

    const tuftMap = paint(32, 64, (g, w, h, r) => {
      g.clearRect(0, 0, w, h);
      for (let i = 0; i < 16; i++) {
        const x = Math.floor(4 + r() * (w - 8));
        const top = Math.floor(4 + r() * 28);
        const lean = (r() - 0.5) * 20;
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
    const cols: Collider[] = [];
    const scheme = FOLK_SCHEMES[1];
    const gable = folkGableTex(scheme, 321);
    const window = folkWindowTex(scheme, 311);
    this.tex.push(gable, window);
    mats.gable = lambert(gable, { alphaTest: 0.5, side: DS });
    mats.carving = lambert(window, { alphaTest: 0.5, side: DS });
    mats.winWhite = lambert(T.winWhite, { alphaTest: 0.5 });
    mats.rust = lambert(T.rust);
    const housePaint = { ...scheme, gate: 'boards', win: 'carving', winLit: 'carving', gable: 'gable' };
    folkHouse(bucket, at(BLUE_X, BLUE_Z, -1.18), mulberry32(23), housePaint, cols,
      { w: 7.2, d: 8.5, yard: 1, lit: false, aerial: true });
    barn(bucket, at(SHED_X + 6, SHED_Z, -1.32), mulberry32(52), cols);
    munca(bucket, at(GREY_X, GREY_Z, -1.9), mulberry32(44), cols);

    const yard = at(BLUE_X - 7.5, BLUE_Z + 4.2);
    put('flat', boxGeo(3.4, 0.02, 0.03), placeTransform(yard, 0, 1.65, 0), '#5c5144');
    for (const [x, tint] of [[-0.85, '#f3f0e6'], [0.15, '#9a3c34'], [1.05, '#e7e2d4']] as [number, string][]) {
      put('flat', planeGeo(0.72, 0.95), placeTransform(yard, x, 1.15, 0, 0, -Math.PI / 2), tint);
    }
    put('dirt', boxGeo(4.6, 0.14, 1.25, 1.2), placeTransform(at(BLUE_X, BLUE_Z), -1.2, 0.05, 4.6), '#b08a62');
    put('flat', boxGeo(4.3, 0.04, 1.05), placeTransform(at(BLUE_X, BLUE_Z), -1.2, 0.14, 4.6), '#c3d29a');
    put('dirt', boxGeo(3.2, 0.14, 1.15, 1.2), placeTransform(at(BLUE_X, BLUE_Z), 2.4, 0.05, 4.5), '#a68460');
    put('flat', boxGeo(2.9, 0.04, 0.95), placeTransform(at(BLUE_X, BLUE_Z), 2.4, 0.14, 4.5), '#b7c888');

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
    scatter(rng, lists.tuft, 95, 4.3, 8.4, -16, 200, 1, 0.19, 0.36, '#e7f0c6', () => true);
    scatter(rng, lists.tuft, 54, 14, 48, 40, 100, 1.7, 0.13, 0.33, '#f3f6d8', (x) => x > 13);
    scatter(rng, lists.spruce, 420, 134, 222, -110, 260, 4.5, 14, 22, '#b7c3bb', () => true);
    scatter(rng, lists.pine, 120, 140, 216, -105, 260, 5.5, 15, 23, '#c5d0c6', () => true);
    scatter(rng, lists.birch, 60, 125, 188, -100, 250, 6, 12, 18, '#c9d6b4', () => true);

    const aspect: Record<TreeKind, number> = { spruce: 0.46, pine: 0.52, birch: 0.52, bush: 1.05, bloom: 0.95, tuft: 1.5 };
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
    // The blue gable draws the passenger's gaze for the last few metres.
    const motion = this.reducedMotion.matches ? 0 : 1;
    const following = smoothstep(7.7, 9.9, t) * motion;
    const bearing = Math.atan2(BLUE_Z - SPEED * t, BLUE_X);
    const settle = motion * Math.sin(t * 2.04 + 0.48 * Math.sin(t * 0.83));
    const lift = motion * (Math.sin(t * 2.85 + 0.55) + 0.32 * Math.sin(t * 4.1));
    this.camera.position.set(
      0.42 + settle * 0.016,
      EYE + lift * 0.009,
      SPEED * t + settle * 0.015,
    );
    this.camera.rotation.set(
      REST_PITCH + lift * 0.0017 + following * 0.017,
      REST_YAW - THREE.MathUtils.clamp(bearing, -0.32, 0.32) * following * 0.18 + settle * 0.002,
      settle * 0.002,
    );
    this.camera.aspect = width / height;
    this.camera.fov = frameFov(this.camera.aspect);
    this.camera.updateProjectionMatrix();
    const glassHeight = 2 * DOOR_DISTANCE * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const clearing = smoothstep(1.35, 3.4, t);
    const shade = (1 - clearing) * (0.13 + 0.15 * Math.sin(3.7 * t + 0.8) ** 2);
    this.door.light(0.98 - shade);
    this.door.layout(this.camera.aspect);
    this.door.scale.set(glassHeight * this.camera.aspect, glassHeight, 1);
    this.door.position.set(0.42, EYE, SPEED * t);
    this.door.translateZ(-DOOR_DISTANCE);
    this.atmo.update(dt, MORNING_ROUTE_S, this.camera.position);

    renderer.setGrade(this.atmo.grade);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    this.door.removeFromParent();
    this.door.dispose();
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
