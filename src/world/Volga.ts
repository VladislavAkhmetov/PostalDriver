import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { headlights } from './Headlights';
import type { VehicleModel } from './Vehicles';

const length = 4.735;
const width = 2.003107;
const variantExtension = 'KHR_materials_variants';
const paints = { stock: '#a79372', white: '#e8e6df', gray: '#74797c' };
type Paint = keyof typeof paints;
type Part = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

const wheels = [
  { name: 'Wheel_Front_Left', position: new THREE.Vector3(.814993, .332809, 1.509984) },
  { name: 'Wheel_Front_Right', position: new THREE.Vector3(-.832537, .334119, 1.509555) },
  { name: 'Wheel_Rear_Left', position: new THREE.Vector3(.813166, .313760, -1.268606) },
  { name: 'Wheel_Rear_Right', position: new THREE.Vector3(-.830085, .315449, -1.267226) },
];
const headPoints = [new THREE.Vector3(.724, .712, 2.249), new THREE.Vector3(-.742, .708, 2.248)];
const tailPoints = [new THREE.Vector3(.786, .782, -2.317), new THREE.Vector3(-.809, .782, -2.317)];

interface VolgaTemplate {
  body: Part;
  brake: Part;
  wheels: Part[];
  materials: Record<Paint, THREE.MeshStandardMaterial>;
}

let template: VolgaTemplate | undefined;
let loading: Promise<VolgaTemplate | undefined> | undefined;

function loadVolga() {
  const base = import.meta.env?.BASE_URL ?? '/';
  return loading ??= new GLTFLoader().loadAsync(`${base}models/traffic/volga.glb`).then(async ({ scene, parser }) => {
    const part = (name: string) => {
      const mesh = scene.getObjectByName(name);
      if (!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial) || !mesh.material.map) {
        throw new Error(`Missing Volga mesh: ${name}`);
      }
      return mesh as Part;
    };
    const body = part('Body');
    const brake = part('Brake_Lenses');
    if (!brake.material.emissiveMap) throw new Error('Missing Volga stop-lamp mask');
    const wheelMeshes = wheels.map(({ name, position }) => {
      const mesh = part(name);
      const radius = mesh.userData.radius;
      if (mesh.position.distanceTo(position) > 1e-5 || !Number.isFinite(radius) || Math.abs(radius - position.y) > 1e-5) {
        throw new Error(`Invalid Volga axle: ${name}`);
      }
      return mesh;
    });

    const variants: { name: string }[] = parser.json.extensions[variantExtension].variants;
    const mappings: { material: number; variants: number[] }[] = body.userData.gltfExtensions[variantExtension].mappings;
    const material = async (paint: Paint) => {
      const index = variants.findIndex(({ name }) => name === paint);
      const entry = mappings.find(({ variants }) => variants.includes(index));
      if (!entry) throw new Error(`Missing Volga paint: ${paint}`);
      const variant = await parser.getDependency('material', entry.material);
      if (!(variant instanceof THREE.MeshStandardMaterial) || !variant.map) throw new Error(`Invalid Volga paint: ${paint}`);
      const mesh = new THREE.Mesh(body.geometry, variant);
      parser.assignFinalMaterial(mesh);
      return mesh.material;
    };
    const [white, gray] = await Promise.all([material('white'), material('gray')]);
    return (template = { body, brake, wheels: wheelMeshes, materials: { stock: body.material, white, gray } });
  }).catch(error => {
    console.warn('Could not load the traffic Volga', error);
    return undefined;
  });
}

const box = new THREE.BoxGeometry();
const tire = new THREE.CylinderGeometry(1, 1, .275, 16).rotateZ(Math.PI / 2);
const hub = new THREE.CylinderGeometry(1, 1, .285, 12).rotateZ(Math.PI / 2);
const rearLens = new THREE.PlaneGeometry(.135, .14).rotateY(Math.PI);
const rubber = new THREE.MeshLambertMaterial({ color: '#252323' });
const metal = new THREE.MeshLambertMaterial({ color: '#908d83' });
const glass = new THREE.MeshLambertMaterial({ color: '#505255' });
const fallbackPaints = {
  stock: new THREE.MeshLambertMaterial({ color: paints.stock }),
  white: new THREE.MeshLambertMaterial({ color: paints.white }),
  gray: new THREE.MeshLambertMaterial({ color: paints.gray }),
};

function fallbackBody(paint: Paint, tail: THREE.MeshLambertMaterial) {
  const body = new THREE.Group();
  const block = (material: THREE.Material, w: number, h: number, l: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(box, material);
    mesh.scale.set(w, h, l);
    mesh.position.set(0, y, z);
    body.add(mesh);
  };
  const paintMaterial = fallbackPaints[paint];
  block(paintMaterial, 1.91, .49, 4.58, .58, 0);
  block(glass, 1.61, .53, 2.07, 1.085, -.21);
  block(paintMaterial, 1.64, .12, 1.83, 1.38, -.21);
  for (const position of tailPoints) {
    const lens = new THREE.Mesh(rearLens, tail);
    lens.position.copy(position);
    body.add(lens);
  }
  return body;
}

export function buildVolga(color: string): VehicleModel {
  const paint = color === 'white' || color === 'gray' ? color : 'stock';
  const group = new THREE.Group();
  group.name = 'veh:volga';
  group.userData.color = color;
  const axles = wheels.map(({ name, position }) => {
    const pivot = new THREE.Group();
    pivot.name = name;
    pivot.position.copy(position);
    group.add(pivot);
    return { pivot, r: position.y };
  });

  const tail = new THREE.MeshLambertMaterial({ color: '#8d211b', emissive: '#ff2a18', emissiveIntensity: 0 });
  const lights = headlights(group, headPoints, tailPoints);
  const install = (model: VolgaTemplate) => {
    const body = model.body.clone();
    body.material = model.materials[paint];
    tail.color.set(0xffffff);
    tail.map = model.brake.material.map;
    tail.normalMap = model.brake.material.normalMap;
    tail.normalScale.copy(model.brake.material.normalScale);
    tail.emissiveMap = model.brake.material.emissiveMap;
    tail.needsUpdate = true;
    const brake = new THREE.Mesh(model.brake.geometry, tail);
    brake.name = model.brake.name;
    for (const [i, { pivot }] of axles.entries()) {
      const wheel = model.wheels[i].clone();
      wheel.name += '_Mesh';
      wheel.position.set(0, 0, 0);
      pivot.clear().add(wheel);
    }
    group.add(body, brake);
  };

  if (template) install(template);
  else {
    const fallback = fallbackBody(paint, tail);
    group.add(fallback);
    for (const { pivot, r } of axles) {
      const tyre = new THREE.Mesh(tire, rubber);
      const cap = new THREE.Mesh(hub, metal);
      tyre.scale.set(1, r, r);
      cap.scale.set(1, r * .57, r * .57);
      pivot.add(tyre, cap);
    }
    void loadVolga().then(model => {
      if (!model) return;
      group.remove(fallback);
      install(model);
    });
  }

  return {
    group, kind: 'volga', length, width, axles, tail, beacons: [], lights,
    rear: new THREE.Vector3(0, 0, (wheels[2].position.z + wheels[3].position.z) / 2),
  };
}
