import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { headlights } from './Headlights';
import type { VehicleModel } from './Vehicles';

const radius = 0.35815;
const originX = -0.0647042, originZ = 0.1532789;
const at = (x: number, y: number, z: number) => new THREE.Vector3(x - originX, y, z - originZ);
const wheels = [
  { name: 'Wheel_Rear', position: at(0.502, radius, -0.59) },
  { name: 'Wheel_Front', position: at(0.502, radius, 1.003) },
  { name: 'Wheel_Sidecar', position: at(-0.91277, radius, -0.01858) },
];

let template: THREE.Group | undefined;
let loading: Promise<THREE.Group | undefined> | undefined;

function loadSidecar() {
  const base = import.meta.env?.BASE_URL ?? '/';
  return loading ??= new GLTFLoader().loadAsync(`${base}models/residents/traffic-sidecar.glb`).then(({ scene }) => {
    for (const { name, position } of wheels) {
      const wheel = scene.getObjectByName(name);
      if (!wheel || wheel.position.distanceTo(position) > 1e-5) throw new Error(`Invalid sidecar axle: ${name}`);
    }
    if (!scene.getObjectByName('Rider') || !scene.getObjectByName('Helmet')) {
      throw new Error('Missing sidecar rider');
    }
    return (template = scene);
  }).catch(error => {
    console.warn('Could not load the traffic sidecar', error);
    return undefined;
  });
}

const matte = (color: string) => new THREE.MeshLambertMaterial({ color });
const rubber = matte('#242321'), metal = matte('#827e72'), lens = matte('#e3d9bc');
const jacket = matte('#536979'), trousers = matte('#393534'), helmet = matte('#c9bd98'), skin = matte('#b48e68');
const box = new THREE.BoxGeometry();
const oval = new THREE.SphereGeometry(0.5, 12, 8);
const dome = new THREE.SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
const tire = new THREE.TorusGeometry(radius - 0.061, 0.061, 8, 20).rotateY(Math.PI / 2);
const spare = tire.clone().rotateZ(Math.PI / 2);
const hub = new THREE.CylinderGeometry(.16, .16, .08, 12).rotateZ(Math.PI / 2);
const tailLens = new THREE.PlaneGeometry(.146, .079).rotateY(Math.PI);

function fallbackBody(color: string) {
  const group = new THREE.Group();
  const paint = matte(color);
  const put = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number,
    width: number, height: number, depth: number, pitch = 0) => {
    const part = new THREE.Mesh(geometry, material);
    part.position.copy(at(x, y, z));
    part.scale.set(width, height, depth);
    part.rotation.x = pitch;
    group.add(part);
  };
  put(oval, paint, -.42, .52, -.07, .86, .68, 1.72);
  put(box, rubber, -.42, .78, -.19, .62, .09, .95);
  put(spare, rubber, -.43, .90, -.65, .90, .90, .90);
  put(box, paint, -.91, .77, -.02, .23, .09, .74);
  put(box, metal, -.21, .32, -.02, 1.42, .06, .09);
  put(box, metal, .502, .46, .16, .42, .36, .46);
  put(oval, paint, .502, .87, .42, .36, .33, .60);
  put(box, rubber, .502, .90, -.38, .29, .10, .83);
  put(box, metal, .502, .71, .89, .08, .75, .10, .33);
  put(box, metal, .52, 1.13, .46, .73, .034, .036);
  put(oval, lens, .502, .98, .84, .19, .19, .11);
  put(oval, jacket, .502, 1.24, -.08, .37, .64, .25, .45);
  put(oval, skin, .502, 1.65, .08, .18, .23, .19);
  put(dome, helmet, .502, 1.67, .06, .23, .28, .27);
  for (const side of [-1, 1]) {
    const x = .502 + side * .21;
    put(oval, trousers, x, .85, -.10, .15, .37, .18, 1.0);
    put(oval, trousers, x, .57, -.014, .12, .49, .12);
    put(box, rubber, x, .36, .03, .12, .08, .20);
    put(oval, jacket, .502 + side * .25, 1.24, .27, .10, .36, .11, .91);
    put(oval, skin, .52 + side * .35, 1.15, .46, .09, .10, .12);
  }
  return { group, paint };
}

export function buildSidecar(color: string): VehicleModel {
  const group = new THREE.Group();
  group.name = 'veh:sidecar';
  group.userData.color = color;
  const axles = wheels.map(({ name, position }) => {
    const pivot = new THREE.Group();
    pivot.name = name;
    pivot.position.copy(position);
    group.add(pivot);
    return { pivot, r: radius };
  });

  const tail = new THREE.MeshLambertMaterial({ color: '#742b22', emissive: '#ff2a18', emissiveIntensity: 0 });
  const rearLamp = at(.502, .786, -.970);
  const brake = new THREE.Mesh(tailLens, tail);
  brake.position.copy(rearLamp);
  group.add(brake);
  const lights = headlights(group, [at(.502, .981, .883)], [rearLamp, at(-.908, .573, -.544)]);

  const install = (model: THREE.Group) => {
    const body = model.clone(true);
    for (const { pivot } of axles) {
      const wheel = body.getObjectByName(pivot.name)!;
      wheel.position.set(0, 0, 0);
      pivot.clear().add(wheel);
    }
    group.add(body);
  };

  if (template) install(template);
  else {
    const fallback = fallbackBody(color);
    group.add(fallback.group);
    for (const { pivot } of axles) pivot.add(new THREE.Mesh(tire, rubber), new THREE.Mesh(hub, metal));
    void loadSidecar().then(model => {
      if (!model) return;
      install(model);
      group.remove(fallback.group);
      fallback.paint.dispose();
    });
  }

  return { group, length: 2.45, width: 1.9263, kind: 'sidecar', axles, tail, beacons: [], lights,
    rear: at(.502, 0, -.59) };
}
