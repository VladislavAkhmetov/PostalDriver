import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { prepGeo } from '../core/geom';

export const FREIGHT_LENGTH = { teplovoz: 17, vagon1: 14, vagon2: 14, cisterna1: 12, cisterna2: 12 } as const;
export type FreightModel = keyof typeof FREIGHT_LENGTH;

interface Lamp {
  position: THREE.Vector3;
  radius: number;
}

export interface FreightTemplate {
  scene: THREE.Group;
  lamps: Lamp[];
}

const loader = new GLTFLoader();
const templates = new Map<FreightModel, Promise<FreightTemplate | null>>();
const lens = prepGeo(new THREE.CircleGeometry(1, 16), undefined, '#fff6d8');

export function loadFreightModel(model: FreightModel): Promise<FreightTemplate | null> {
  let template = templates.get(model);
  if (!template) {
    const base = import.meta.env?.BASE_URL ?? '/';
    template = loader.loadAsync(`${base}models/freight/${model}.glb`).then(({ scene }) => {
      const bounds = new THREE.Box3().setFromObject(scene);
      const size = bounds.getSize(new THREE.Vector3());
      if (size.toArray().some((axis) => !Number.isFinite(axis) || axis <= 0)) {
        throw new Error('Missing freight geometry');
      }
      return { scene, lamps: model === 'teplovoz' ? findHeadlamps(scene, bounds, size) : [] };
    }).catch((error) => {
      console.warn(`Could not load freight model: ${model}`, error);
      return null;
    });
    templates.set(model, template);
  }
  return template;
}

function findHeadlamps(scene: THREE.Group, bounds: THREE.Box3, size: THREE.Vector3): Lamp[] {
  // Aim at the roof light and the two lower markers on the supplied cab face.
  // Sample the front at each lens because the coupler extends beyond the cab.
  const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, 0, -1));
  const centerX = (bounds.min.x + bounds.max.x) / 2;
  const lamps: Lamp[] = [];
  for (const [x, y, radius] of [[0, 0.827, 0.058], [-0.344, 0.376, 0.045], [0.344, 0.381, 0.045]]) {
    ray.ray.origin.set(centerX + x * size.x, bounds.min.y + y * size.y, bounds.max.z + 0.1);
    const hit = ray.intersectObject(scene)[0];
    if (hit) {
      hit.point.z += 0.025;
      lamps.push({ position: hit.point, radius: radius * size.x });
    }
  }
  return lamps;
}

export function cloneFreightModel(template: FreightTemplate, lampMat: THREE.Material): THREE.Group {
  const group = template.scene.clone();
  for (const { position, radius } of template.lamps) {
    const light = new THREE.Mesh(lens, lampMat);
    light.position.copy(position);
    light.scale.setScalar(radius);
    group.add(light);
  }
  return group;
}
