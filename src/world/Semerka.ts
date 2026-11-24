import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { addPlate, MUHA_PLATE } from './Plates';
import modelUrl from '../assets/cars/semerka.glb?url';

let template: { scene: THREE.Group; width: number; length: number } | undefined;

export async function loadSemerka(): Promise<void> {
  const { scene } = await new GLTFLoader().loadAsync(modelUrl);
  const size = new THREE.Box3().setFromObject(scene, true).getSize(new THREE.Vector3());
  template = { scene, width: size.x, length: size.z };
}

/** Maloy's VAZ-2107 uses its supplied exterior and stands by the shop. */
export function buildSemerka(): { group: THREE.Group; width: number; length: number } {
  if (!template) throw new Error('loadCars() must finish before building the VAZ-2107');
  const group = template.scene.clone(true);
  group.name = 'Semerka';
  // Front bumper mount and recessed rear panel between the tail lights.
  addPlate(group, MUHA_PLATE, new THREE.Vector3(0, 0.425, 2.061));
  addPlate(group, MUHA_PLATE, new THREE.Vector3(0, 0.711, -1.966), true);
  return { group, width: template.width, length: template.length };
}
