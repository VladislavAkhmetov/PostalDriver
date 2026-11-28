import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { VehicleModel } from './Vehicles';

interface MtzModel {
  model: VehicleModel;
  trailer: THREE.Group;
  steering: THREE.Object3D[];
  turntable: THREE.Object3D;
  trailerAxles: VehicleModel['axles'];
  hitchZ: number;
  tongueLength: number;
  trailerWheelbase: number;
  tractorWheelbase: number;
  trailerWidth: number;
  trailerLength: number;
  trailerRearZ: number;
}

// Metres, printed by scripts/models/prepare-mtz.py and checked against the GLBs.
const hitchY = 0.580782426, hitchZ = -1.838248639;
const eyeY = 0.155296485, tongueLength = 2.236715514;
const tractorWheelbase = 2.37, tractorLength = 3.845731892, tractorWidth = 1.975145878;
const trailerWheelbase = 2.359068863, trailerLength = 4.083783854, trailerWidth = 2.25;
const trailerRearZ = -3.453328507;
const tractorFrontZ = 1.445268270, tractorRearZ = -0.924731730;
const tractorR = [0.469241430, 0.776940729] as const;
const trailerR = [0.425485941, 0.426236641] as const;
const tractorTrack = [[-0.707708387, 0.709169958], [-0.768902085, 0.768363611]] as const;
const trailerTrack = [0.834242000, 0.867862628] as const;
const knuckleX = 0.484626395;

const tractorParts = ['Body', 'FrontAxle', 'RearAxle', 'HitchHardware'] as const;
const trailerParts = ['Body', 'FrontAxle', 'RearAxle', 'Drawbar'] as const;
const joints = ['Knuckle_L', 'Knuckle_R'] as const;
const wheels = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'] as const;

const paintColors = {
  red: { body: '#a84338', rim: '#a84338', trailer: '#234836' },
  stock: { body: '#315979', rim: '#a2a3a2', trailer: '#938058' },
} as const;
type Paint = keyof typeof paintColors;
type ScanMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

export function normalizeMtzPaint(color: string): Paint {
  return color === 'red' ? 'red' : 'stock';
}

interface Scan {
  meshes: Map<string, ScanMesh>;
  material: THREE.MeshStandardMaterial;
  mask: THREE.Texture;
  luminance: number;
  paintMaterials: Map<string, THREE.MeshStandardMaterial>;
}

let scans: [Scan, Scan] | undefined;
let loading: Promise<[Scan, Scan] | undefined> | undefined;

async function loadScan(file: string, parts: readonly string[]): Promise<Scan> {
  const { scene, parser } = await new GLTFLoader().loadAsync(
    `${import.meta.env?.BASE_URL ?? '/'}models/traffic/${file}.glb`,
  );
  const meshes = new Map<string, ScanMesh>();
  for (const name of parts) {
    const mesh = scene.getObjectByName(name) as ScanMesh | undefined;
    if (!mesh?.isMesh) throw new Error(`${file} misses a mesh named ${name}`);
    meshes.set(name, mesh);
  }
  const material = meshes.get('Body')!.material;
  const { paintMaskTexture, paintLuminance } = material.userData;
  if (!Number.isInteger(paintMaskTexture) || !(paintLuminance > 0)) throw new Error(`${file} misses its paint mask`);
  const mask = await parser.getDependency('texture', paintMaskTexture) as THREE.Texture;
  return { meshes, material, mask, luminance: paintLuminance, paintMaterials: new Map() };
}

function loadScans() {
  return loading ??= Promise.all([
    loadScan('mtz80', [...tractorParts, ...joints, ...wheels]),
    loadScan('mtz-trailer', [...trailerParts, ...wheels]),
  ]).then(result => (scans = result)).catch(error => {
    console.warn('Could not load the MTZ traffic kit', error);
    return undefined;
  });
}

// The colour mask preserves dirt and bare metal. On each rotating wheel,
// also restrict it to the rim so the sidewall keeps its original rubber.
const paintCoverage = {
  body: '1.0',
  tractorRim: '1.0 - smoothstep(0.66, 0.74, length(vMtzPaintPosition.yz) / mtzRimRadius)',
};

function scanPaint(scan: Scan, color: string, part: keyof typeof paintCoverage, rimRadius = 0): THREE.MeshStandardMaterial {
  const key = `${part}:${color}:${rimRadius}`;
  const cached = scan.paintMaterials.get(key);
  if (cached) return cached;
  const paint = scan.material.clone();
  const tone = new THREE.Color(color);
  paint.onBeforeCompile = shader => {
    shader.uniforms.mtzPaintMask = { value: scan.mask };
    shader.uniforms.mtzPaint = { value: tone };
    shader.uniforms.mtzPaintReference = { value: scan.luminance };
    shader.uniforms.mtzRimRadius = { value: rimRadius };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMtzPaintPosition;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMtzPaintPosition = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>
        varying vec3 vMtzPaintPosition;
        uniform sampler2D mtzPaintMask;
        uniform vec3 mtzPaint;
        uniform float mtzPaintReference;
        uniform float mtzRimRadius;`)
      .replace('#include <map_fragment>', `
        #include <map_fragment>
        float coverage = texture2D(mtzPaintMask, vMapUv).r * (${paintCoverage[part]});
        float shade = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / mtzPaintReference;
        diffuseColor.rgb = mix(diffuseColor.rgb, mtzPaint * min(shade, 3.0), coverage);
      `);
  };
  paint.customProgramCacheKey = () => `mtz-masked-paint:${part}`;
  scan.paintMaterials.set(key, paint);
  return paint;
}

function groupAt(parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(x, y, z);
  parent.add(group);
  return group;
}

const matte = (color: string) => new THREE.MeshLambertMaterial({ color });
const fallbackLivery = ({ body, rim, trailer }: typeof paintColors[Paint]) =>
  ({ body: matte(body), rim: matte(rim), trailer: matte(trailer) });
const fallbackPaint = { red: fallbackLivery(paintColors.red), stock: fallbackLivery(paintColors.stock) };
const rubber = matte('#282624'), glass = matte('#242a29'), steel = matte('#3e3d38');
const box = new THREE.BoxGeometry();
const cylinder = new THREE.CylinderGeometry(1, 1, 1, 16).rotateZ(Math.PI / 2);
const ring = new THREE.TorusGeometry(.07, .022, 6, 14).rotateX(Math.PI / 2);

function shape(parent: THREE.Object3D, mat: THREE.Material, x: number, y: number, z: number,
  sx: number, sy: number, sz: number, geometry = box as THREE.BufferGeometry): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function drawFallback(group: THREE.Group, bed: THREE.Group, turn: THREE.Group, color: Paint) {
  const { body: paint, trailer: board } = fallbackPaint[color];
  shape(group, steel, 0, .63, .10, .60, .38, 3.12);
  shape(group, paint, 0, 1.22, 1.04, .68, .73, 1.68);
  shape(group, paint, 0, 1.20, -.65, 1.05, .54, 1.22);
  shape(group, glass, 0, 1.92, -.58, 1.00, .84, .94);
  shape(group, paint, 0, 2.43, -.58, 1.07, .18, 1.03);
  shape(group, steel, -.36, 1.80, .72, .10, 1.04, .10);
  for (const x of [-.70, .70]) shape(group, paint, x, 1.66, -.91, .56, .095, 1.32);
  for (const y of [hitchY-.039, hitchY+.039]) shape(group, steel, 0, y, hitchZ+.02, .15, .025, .36);
  shape(group, steel, 0, hitchY, hitchZ, .046, .116, .046);
  shape(group, steel, 0, tractorR[0], tractorFrontZ, 1.25, .11, .11);

  const bedCenter = trailerRearZ + trailerLength / 2;
  shape(bed, steel, 0, .47, bedCenter, trailerWidth-.10, .12, trailerLength-.06);
  for (const sign of [-1, 1]) {
    shape(bed, board, sign*(trailerWidth-.08)*.5, .80, bedCenter, .08, .61, trailerLength);
    shape(bed, board, 0, .80, bedCenter+sign*(trailerLength-.08)*.5, trailerWidth, .61, .08);
  }
  shape(bed, steel, 0, trailerR[1]-trailerR[0], -trailerWheelbase, 1.68, .095, .097);
  shape(turn, steel, 0, 0, 0, 1.61, .095, .097);
  shape(turn, steel, 0, .32, 0, .92, .13, .67);
  for (const sign of [-1, 1]) {
    const start = new THREE.Vector3(sign*.57, .27, .44);
    const delta = new THREE.Vector3(0, eyeY, tongueLength-.05).sub(start);
    const center = start.addScaledVector(delta, .5);
    const beam = shape(turn, steel, center.x, center.y, center.z, .063, .065, delta.length());
    beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), delta.normalize());
  }
  shape(turn, steel, 0, eyeY, tongueLength, 1, 1, 1, ring);
}

function fallbackTire(pivot: THREE.Object3D, radius: number, width: number, rim: THREE.Material) {
  const fallback = groupAt(pivot, 'Fallback');
  shape(fallback, rubber, 0, 0, 0, width, radius, radius, cylinder);
  shape(fallback, rim, 0, 0, 0, width+.016, radius*.51, radius*.51, cylinder);
}

function install(scan: Scan, slots: Record<string, THREE.Object3D>, paints: Record<string, THREE.MeshStandardMaterial>) {
  for (const [name, part] of scan.meshes) {
    const mesh = new THREE.Mesh(part.geometry, paints[name] ?? part.material);
    mesh.name = `${name}_Scan`;
    mesh.castShadow = mesh.receiveShadow = true;
    slots[name].add(mesh);
  }
}

export function buildMtzModel(color: string): MtzModel {
  const paint = normalizeMtzPaint(color);
  const group = new THREE.Group();
  group.name = 'veh:mtz80';
  group.userData.color = paint;
  const trailer = new THREE.Group();
  trailer.name = 'veh:mtz-trailer';
  trailer.userData.color = paint === 'red' ? 'green' : 'ochre';
  trailer.position.set(0, trailerR[0], hitchZ - tongueLength);
  const turntable = groupAt(trailer, 'Turntable');
  groupAt(group, 'MtzHitch', 0, hitchY, hitchZ);
  groupAt(turntable, 'MtzTowEye', 0, eyeY, tongueLength);

  const tractorSlots: Record<string, THREE.Object3D> = {
    Body: group, FrontAxle: group, RearAxle: group, HitchHardware: group,
  };
  const trailerSlots: Record<string, THREE.Object3D> = {
    Body: trailer, RearAxle: trailer, FrontAxle: turntable, Drawbar: turntable,
  };
  const steering = joints.map((name, i) => {
    const joint = groupAt(group, name, (i === 0 ? -1 : 1) * knuckleX, tractorR[0], tractorFrontZ);
    tractorSlots[name] = joint;
    return joint;
  });
  const axles: VehicleModel['axles'] = [];
  const trailerAxles: VehicleModel['axles'] = [];
  wheels.forEach((name, i) => {
    const axle = i < 2 ? 0 : 1;
    const side = i % 2;
    const sign = side === 0 ? -1 : 1;
    const x = tractorTrack[axle][side];
    const tractorWheel = axle === 0
      ? groupAt(steering[side], name, x-steering[side].position.x)
      : groupAt(group, name, x, tractorR[1], tractorRearZ);
    const trailerWheel = axle === 0
      ? groupAt(turntable, name, sign*trailerTrack[0])
      : groupAt(trailer, name, sign*trailerTrack[1], trailerR[1]-trailerR[0], -trailerWheelbase);
    tractorSlots[name] = tractorWheel;
    trailerSlots[name] = trailerWheel;
    axles.push({ pivot: tractorWheel, r: tractorR[axle] });
    trailerAxles.push({ pivot: trailerWheel, r: trailerR[axle] });
  });

  const swap = ([tractorScan, trailerScan]: [Scan, Scan]) => {
    const colors = paintColors[paint];
    const frontRim = scanPaint(tractorScan, colors.rim, 'tractorRim', tractorR[0]);
    const rearRim = scanPaint(tractorScan, colors.rim, 'tractorRim', tractorR[1]);
    install(tractorScan, tractorSlots, {
      ...(paint === 'red' && { Body: scanPaint(tractorScan, colors.body, 'body') }),
      Wheel_FL: frontRim, Wheel_FR: frontRim, Wheel_RL: rearRim, Wheel_RR: rearRim,
    });
    install(trailerScan, trailerSlots, paint === 'stock' ? { Body: scanPaint(trailerScan, colors.trailer, 'body') } : {});
  };
  if (scans) swap(scans);
  else {
    const fallbacks = [groupAt(group, 'Fallback'), groupAt(trailer, 'Fallback'), groupAt(turntable, 'Fallback')];
    drawFallback(fallbacks[0], fallbacks[1], fallbacks[2], paint);
    for (let i = 0; i < wheels.length; i++) {
      fallbackTire(axles[i].pivot, axles[i].r, i < 2 ? .29 : .42, fallbackPaint[paint].rim);
      fallbackTire(trailerAxles[i].pivot, trailerAxles[i].r, .22, steel);
    }
    if (typeof window !== 'undefined') void loadScans().then(kit => {
      if (!kit) return;
      swap(kit);
      for (const fallback of fallbacks) fallback.removeFromParent();
      for (const { pivot } of [...axles, ...trailerAxles]) pivot.getObjectByName('Fallback')?.removeFromParent();
    });
  }

  const model: VehicleModel = {
    group, length: tractorLength, width: tractorWidth, kind: 'mtz80', axles,
    tail: new THREE.MeshLambertMaterial({ color: '#7b2821', emissive: '#ff2d18', emissiveIntensity: 0 }),
    beacons: [], rear: new THREE.Vector3(0, 0, tractorRearZ),
  };
  return { model, trailer, steering, turntable, trailerAxles, hitchZ, tongueLength, trailerWheelbase,
    tractorWheelbase, trailerWidth, trailerLength, trailerRearZ };
}
