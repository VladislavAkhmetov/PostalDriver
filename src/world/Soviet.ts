import * as THREE from 'three';
import { addPlate, plateFor, type PlateUse } from './Plates';
import { headlights } from './Headlights';
import type { VehicleModel } from './Vehicles';
import vazObj from '../assets/soviet/vaz.obj?raw';
import bobikObj from '../assets/soviet/bobik.obj?raw';
import busObj from '../assets/soviet/bus.obj?raw';
import ambObj from '../assets/soviet/ambulance.obj?raw';
import t2101g from '../assets/soviet/vaz2101_albedo_grey.png?url';
import t2101y from '../assets/soviet/vaz2101_albedo_yellow.png?url';
import t2105g from '../assets/soviet/vaz2105_albedo_green.png?url';
import t2105b from '../assets/soviet/vaz2105_albedo_baklaj.png?url';
import t2106b from '../assets/soviet/vaz2106_albedo_blue.png?url';
import t2106r from '../assets/soviet/vaz2106_albedo_red.png?url';
import tBobik from '../assets/soviet/bobik_albedo.png?url';
import tBobikY from '../assets/soviet/bobik_yellow_albedo.png?url';
import tBusY from '../assets/soviet/bus_yellow_albedo.png?url';
import tBusR from '../assets/soviet/bus_red_albedo.png?url';
import tAmb from '../assets/soviet/buhanka_skoraya_albedo.png?url';

/**
 * Pixel-art Soviet traffic on MadMedicSoft's CC0 models (src/assets/soviet/CREDITS.md):
 * "Kopeyka" (2101), "Pyatyorka" (2105), "Shestyorka" (2106), the "Bobik" off-roader (469),
 * the "Lunokhod" bus (677) and an ambulance van. Each model is one mesh with a 128×64 (bus 256²) atlas,
 * so the paint variant is just a texture. Local forward is +Z, wheels on y = 0.
 */
export type SovietKind = 'vaz2101' | 'vaz2105' | 'vaz2106' | 'bobik' | 'liaz' | 'ambulance';
type SpecKey = SovietKind;
export const isSovietKind = (k: string): k is SovietKind => k in SPEC;

interface Spec {
  obj: string;
  /** Target length in metres; the rest follows the model's proportions. */
  length: number;
  /** +1 when the model's nose points to +Z, -1 when to -Z. */
  front: 1 | -1;
  textures: Record<string, string>;
  /** Lamp heights as a fraction of the body height. */
  lampY: number;
}
const SPEC: Record<SpecKey, Spec> = {
  vaz2101: { obj: vazObj, length: 4.07, front: 1, textures: { yellow: t2101y, grey: t2101g }, lampY: 0.4 },
  vaz2105: { obj: vazObj, length: 4.13, front: 1, textures: { green: t2105g, baklaj: t2105b }, lampY: 0.4 },
  vaz2106: { obj: vazObj, length: 4.17, front: 1, textures: { blue: t2106b, red: t2106r }, lampY: 0.4 },
  bobik: { obj: bobikObj, length: 4.03, front: 1, textures: { khaki: tBobik, yellow: tBobikY }, lampY: 0.38 },
  liaz: { obj: busObj, length: 10.6, front: 1, textures: { yellow: tBusY, red: tBusR }, lampY: 0.2 },
  ambulance: { obj: ambObj, length: 4.4, front: 1, textures: { skoraya: tAmb }, lampY: 0.3 },
};

// ---------------- OBJ parsing and wheel splitting ----------------

interface Wheel { cx: number; cy: number; cz: number; radius: number; width: number }
interface Template { body: THREE.BufferGeometry; wheels: Wheel[]; box: THREE.Box3 }

/**
 * Minimal OBJ reader (triangles/quads, v + vt). The models are one welded mesh whose
 * wheels are separate little half-buried prisms: find them as small, low, off-centre
 * islands of faces, group them per axle and side, drop them from the body and
 * remember where each wheel sits, so full round tyres can be put there and spin.
 */
function parseTemplate(text: string): Template {
  const v: number[][] = [], vt: number[][] = [];
  const faces: { v: number[]; t: number[] }[] = [];
  for (const line of text.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') v.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'vt') vt.push([+p[1], +p[2]]);
    else if (p[0] === 'f') {
      const ids = p.slice(1).map((q) => q.split('/').map((n) => (n ? parseInt(n, 10) - 1 : -1)));
      for (let i = 1; i + 1 < ids.length; i++) faces.push({ v: [ids[0][0], ids[i][0], ids[i + 1][0]], t: [ids[0][1], ids[i][1], ids[i + 1][1]] });
    }
  }
  const box = new THREE.Box3();
  for (const q of v) box.expandByPoint(new THREE.Vector3(q[0], q[1], q[2]));
  // islands of faces joined by shared vertices
  const par = v.map((_, i) => i);
  const find = (a: number): number => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  for (const f of faces) { par[find(f.v[1])] = find(f.v[0]); par[find(f.v[2])] = find(f.v[0]); }
  const islands = new Map<number, number[]>();
  faces.forEach((f, i) => { const k = find(f.v[0]); (islands.get(k) ?? islands.set(k, []).get(k)!).push(i); });
  const H = box.max.y - box.min.y, L = box.max.z - box.min.z, hw = (box.max.x - box.min.x) / 2;
  const parts: { faces: number[]; cx: number; cy: number; cz: number }[] = [];
  const wheelFaces = new Set<number>();
  for (const idx of islands.values()) {
    if (idx.length > 8) continue;
    const b = new THREE.Box3();
    for (const i of idx) for (const j of faces[i].v) b.expandByPoint(new THREE.Vector3(v[j][0], v[j][1], v[j][2]));
    const c = b.getCenter(new THREE.Vector3());
    if (b.max.y - box.min.y > 0.55 * H || b.max.z - b.min.z > 0.25 * L || Math.abs(c.x) < 0.35 * hw) continue;
    parts.push({ faces: idx, cx: c.x, cy: c.y, cz: c.z });
  }
  // group the islands into wheels: same side of the car, same axle position
  const groups: { side: number; z: number; faces: number[]; bb: THREE.Box3 }[] = [];
  for (const p of parts) {
    const side = Math.sign(p.cx);
    let g = groups.find((q) => q.side === side && Math.abs(q.z - p.cz) < 0.07 * L);
    if (!g) { g = { side, z: p.cz, faces: [], bb: new THREE.Box3() }; groups.push(g); }
    g.faces.push(...p.faces);
  }
  const make = (idx: number[]): THREE.BufferGeometry => {
    const pos: number[] = [], uv: number[] = [];
    for (const i of idx) {
      faces[i].v.forEach((j, k) => {
        pos.push(v[j][0], v[j][1], v[j][2]);
        const t = faces[i].t[k];
        uv.push(t >= 0 ? vt[t][0] : 0, t >= 0 ? vt[t][1] : 0);
      });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    return g;
  };
  const wheels: Wheel[] = [];
  for (const g of groups) {
    const b = new THREE.Box3();
    for (const i of g.faces) { wheelFaces.add(i); for (const j of faces[i].v) b.expandByPoint(new THREE.Vector3(v[j][0], v[j][1], v[j][2])); }
    // only the lower part of each tyre is modelled: the axle is one radius above its lowest point
    const radius = (b.max.z - b.min.z) / 2;
    wheels.push({ cx: (b.min.x + b.max.x) / 2, cy: b.min.y + radius, cz: (b.min.z + b.max.z) / 2, radius, width: b.max.x - b.min.x });
  }
  const bodyIdx = faces.map((_, i) => i).filter((i) => !wheelFaces.has(i));
  return { body: make(bodyIdx), wheels, box };
}

const TYRE = new THREE.MeshLambertMaterial({ color: '#1b1b1a' });
const HUB = new THREE.MeshLambertMaterial({ color: '#58585a' });
const wheelGeos = new Map<string, THREE.BufferGeometry>();
const wheelGeo = (r: number, w: number) => {
  const key = `${r.toFixed(2)}:${w.toFixed(2)}`;
  let g = wheelGeos.get(key);
  if (!g) { g = new THREE.CylinderGeometry(r, r, w, 10, 1).rotateZ(Math.PI / 2); wheelGeos.set(key, g); }
  return g;
};

const templates = new Map<string, Template>();
const maps = new Map<string, THREE.Texture>();
const MATS = new Map<string, THREE.MeshLambertMaterial>();
let loading: Promise<void> | null = null;

export function loadSoviet(): Promise<void> {
  return (loading ??= (async () => {
    const tl = new THREE.TextureLoader();
    const urls = new Set<string>();
    for (const s of Object.values(SPEC)) for (const u of Object.values(s.textures)) urls.add(u);
    await Promise.all([...urls].map(async (u) => {
      const t = await tl.loadAsync(u);
      t.colorSpace = THREE.SRGBColorSpace;
      t.magFilter = THREE.NearestFilter;
      t.minFilter = THREE.NearestFilter;
      maps.set(u, t);
    }));
    for (const s of Object.values(SPEC)) if (!templates.has(s.obj)) templates.set(s.obj, parseTemplate(s.obj));
  })());
}

const mat = (url: string) => {
  let m = MATS.get(url);
  if (!m) { m = new THREE.MeshLambertMaterial({ map: maps.get(url) }); MATS.set(url, m); }
  return m;
};

let plateSeq = 0;
const PLATE_USE: Record<SovietKind, PlateUse> = {
  vaz2101: 'olderCar', vaz2105: 'olderCar', vaz2106: 'olderCar', bobik: 'olderCar',
  liaz: 'heavy', ambulance: 'fleet',
};

export function buildSoviet(kind: SovietKind, variant: string, seed = plateSeq++ % 32, options?: { openHood?: boolean }): VehicleModel {
  return assemble(kind, kind, variant, seed, options?.openHood === true && kind === 'vaz2101');
}

interface HoodVertex {
  position: THREE.Vector3;
  uv: THREE.Vector2;
}

let openVaz: { body: THREE.BufferGeometry; hood: THREE.BufferGeometry } | undefined;

function splitVazHood(source: THREE.BufferGeometry) {
  const position = source.attributes.position, uv = source.attributes.uv;
  const body: HoodVertex[] = [], hood: HoodVertex[] = [];
  const clip = (vertices: HoodVertex[], edge: number, side: number) => {
    const output: HoodVertex[] = [];
    vertices.forEach((a, i) => {
      const b = vertices[(i + 1) % vertices.length];
      const da = side * (a.position.x - edge), db = side * (b.position.x - edge);
      if (da >= 0) output.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = da / (da - db);
        output.push({ position: a.position.clone().lerp(b.position, t), uv: a.uv.clone().lerp(b.uv, t) });
      }
    });
    return output;
  };
  const triangulate = (out: HoodVertex[], polygon: HoodVertex[]) => {
    for (let i = 1; i + 1 < polygon.length; i++) out.push(polygon[0], polygon[i], polygon[i + 1]);
  };
  for (let i = 0; i < position.count; i += 3) {
    const triangle = [i, i + 1, i + 2].map(j => ({
      position: new THREE.Vector3().fromBufferAttribute(position, j),
      uv: new THREE.Vector2(uv.getX(j), uv.getY(j)),
    }));
    // The two sloping strips at the top of this OBJ are the hood and fender tops.
    if (!triangle.every(({ position: p }) => Math.abs(p.x) === 25 && p.y >= 2 && p.z >= 33)) {
      body.push(...triangle);
      continue;
    }
    triangulate(body, clip(triangle, -21, -1));
    triangulate(body, clip(triangle, 21, 1));
    triangulate(hood, clip(clip(triangle, -21, 1), 21, -1));
  }
  const geometry = (vertices: HoodVertex[]) => {
    const result = new THREE.BufferGeometry();
    result.setAttribute('position', new THREE.Float32BufferAttribute(vertices.flatMap(v => v.position.toArray()), 3));
    result.setAttribute('uv', new THREE.Float32BufferAttribute(vertices.flatMap(v => v.uv.toArray()), 2));
    result.computeVertexNormals();
    return result;
  };
  return { body: geometry(body), hood: geometry(hood) };
}

const BAY_DARK = new THREE.MeshLambertMaterial({ color: '#322d24' });
const ENGINE = new THREE.MeshLambertMaterial({ color: '#686868' });
const RUBBER = new THREE.MeshLambertMaterial({ color: '#242523' });
const BATTERY = new THREE.MeshLambertMaterial({ color: '#485450' });
const HOOD_BACK = new THREE.MeshLambertMaterial({ color: '#846027', side: THREE.DoubleSide });

function addVazEngineBay(group: THREE.Group, lid: THREE.BufferGeometry, material: THREE.Material, scale: number, minY: number): void {
  const pivot = new THREE.Group();
  pivot.name = 'town:garage:raised-hood';
  // The VAZ-2101 hinges at the nose, so access to the bay is from the sides.
  pivot.position.set(0, (2 - minY) * scale, 66 * scale);
  pivot.rotation.x = 1.12;
  const skin = lid.clone().translate(0, -2, -66).scale(scale, scale, scale);
  const back = skin.clone().translate(0, -0.025, 0);
  pivot.add(new THREE.Mesh(skin, material), new THREE.Mesh(back, HOOD_BACK));
  group.add(pivot);

  const bay = new THREE.Group();
  bay.name = 'town:garage:engine-bay';
  group.add(bay);
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, mat: THREE.Material) => {
    const part = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    part.position.set(x, y, z);
    bay.add(part);
  };
  box(0, 0.40, 1.48, 1.38, 0.08, 1.04, BAY_DARK);
  box(0, 0.63, 1.02, 1.36, 0.31, 0.08, BAY_DARK); // firewall
  for (const side of [-1, 1]) box(side * 0.674, 0.61, 1.49, 0.07, 0.31, 0.96, BAY_DARK);
  box(-0.05, 0.56, 1.44, 0.44, 0.25, 0.63, ENGINE);
  box(0, 0.65, 1.88, 0.88, 0.19, 0.11, ENGINE); // radiator
  box(0.46, 0.65, 1.56, 0.25, 0.22, 0.27, BATTERY);
  for (const z of [1.49, 1.65]) box(0.49, 0.775, z, 0.045, 0.035, 0.045, ENGINE);
  box(0.53, 0.69, 1.24, 0.19, 0.23, 0.18, ENGINE);
  box(0.55, 0.82, 1.23, 0.10, 0.035, 0.10, RUBBER);
  const filter = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.065, 12), RUBBER);
  filter.position.set(-0.08, 0.715, 1.45);
  bay.add(filter);

  const supportTop = new THREE.Vector3(-0.58, 0.10, -0.78).applyEuler(pivot.rotation).add(pivot.position);
  const supportBottom = new THREE.Vector3(-0.61, 0.70, 1.82);
  const support = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, supportTop.distanceTo(supportBottom), 6), ENGINE);
  support.position.copy(supportTop).lerp(supportBottom, 0.5);
  support.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), supportTop.sub(supportBottom).normalize());
  bay.add(support);
}

function assemble(key: SpecKey, kind: VehicleModel['kind'], variant: string, seed: number, openHood: boolean): VehicleModel & { height: number } {
  const spec = SPEC[key];
  const tpl = templates.get(spec.obj);
  if (!tpl) throw new Error('loadSoviet() must finish before building these cars');
  const url = spec.textures[variant] ?? Object.values(spec.textures)[0];
  const material = mat(url);
  const size = tpl.box.getSize(new THREE.Vector3()), c = tpl.box.getCenter(new THREE.Vector3());
  const k = spec.length / size.z;
  const hood = openHood ? (openVaz ??= splitVazHood(tpl.body)) : undefined;
  // normalise: wheels on y = 0, centred, scaled to the real length
  const root = new THREE.Group();
  root.position.set(-c.x, -tpl.box.min.y, -c.z);
  root.add(new THREE.Mesh(hood?.body ?? tpl.body, material));
  const axles: VehicleModel['axles'] = [];
  for (const w of tpl.wheels) {
    const pivot = new THREE.Group();
    pivot.position.set(w.cx, w.cy, w.cz);
    pivot.add(new THREE.Mesh(wheelGeo(w.radius, Math.max(w.width, 2)), [TYRE, HUB, HUB]));
    root.add(pivot);
    axles.push({ pivot, r: w.radius * k });
  }
  const inner = new THREE.Group();
  inner.add(root);
  inner.scale.setScalar(k);
  if (spec.front < 0) inner.rotation.y = Math.PI;
  const group = new THREE.Group();
  group.add(inner);
  if (hood) addVazEngineBay(group, hood.hood, material, k, tpl.box.min.y);
  const w = size.x * k, h = size.y * k, L = spec.length;
  const tail = new THREE.MeshLambertMaterial({ color: '#a01810', emissive: '#ff2a18', emissiveIntensity: 0 });
  // brake lights: two small glowing lenses over the painted tail lamps
  for (const s of [1, -1]) {
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.1, h * 0.06), tail);
    lens.position.set(s * w * 0.4, h * spec.lampY, -L / 2 - 0.012);
    lens.rotation.y = Math.PI;
    group.add(lens);
  }
  const registration = plateFor(seed * 53 + Object.keys(SPEC).indexOf(key) + 17, PLATE_USE[key]);
  for (const back of [false, true]) {
    addPlate(group, registration,
      new THREE.Vector3(0, Math.max(0.28, h * spec.lampY - 0.1), back ? -L / 2 - 0.016 : L / 2 + 0.016), back);
  }
  const lights = headlights(group,
    [new THREE.Vector3(w * 0.36, h * spec.lampY, L / 2 - 0.05), new THREE.Vector3(-w * 0.36, h * spec.lampY, L / 2 - 0.05)],
    [new THREE.Vector3(w * 0.4, h * spec.lampY, -L / 2 + 0.05), new THREE.Vector3(-w * 0.4, h * spec.lampY, -L / 2 + 0.05)]);
  group.userData.color = variant;
  return { group, kind, axles, tail, beacons: [], length: L, width: w, rear: new THREE.Vector3(0, 0, -L * 0.32), lights, height: h };
}
