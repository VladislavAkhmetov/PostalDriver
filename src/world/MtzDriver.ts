import * as THREE from 'three';
import { Human } from './People';

let driver: THREE.Group | undefined;

function poseDriver(): THREE.Group {
  const trousers = '#3e4139';
  const human = new Human('man', {
    colors: { Shirt: '#99967b', Pants: trousers, Hair: '#40352c', Skin: '#d2a083', Socks: '#2a2420' },
    paint: [{ mat: 'Skin', below: 0.85, joints: /Leg[LR]$/, color: trousers }],
  });
  const body = human.group;
  human.seat(0);
  human.tick(0);
  human.spin('Abdomen', new THREE.Vector3(1, 0, 0), 0.17);
  human.look(0, -0.08);

  // Body_Scan is in tractor metres, +Z forward. The seat meets its backrest at
  // y=1.665, z=-.554, and the roof underside over the seat is at y=2.48.
  // Put the hips ahead of the backrest and keep the boots inside the lower cab shell.
  const hips = human.at('Hips');
  body.scale.setScalar(0.73);
  body.position.set(0, 1.68, -0.405).addScaledVector(hips, -body.scale.x);
  for (const side of ['L', 'R'] as const) {
    const sign = side === 'L' ? 1 : -1;
    // Wrists sit behind the lower rim, with fingers reaching over it.
    const wrist = body.worldToLocal(new THREE.Vector3(sign * 0.216, 1.985, -0.147));
    human.reach(side, wrist, new THREE.Vector3(sign * 0.55, -1, -0.15));
    human.orientPalm(side, new THREE.Vector3(-sign * 0.47, 0.13, 0.87), new THREE.Vector3(0, -1, 0));
  }
  body.updateMatrixWorld(true);

  // Bake one pose for all MTZs. Pooled instances need neither a skeleton nor a mixer.
  const group = new THREE.Group();
  group.name = 'MtzDriver';
  const vertex = new THREE.Vector3(), normalTip = new THREE.Vector3();
  body.traverse(object => {
    const skin = object as THREE.SkinnedMesh;
    if (!skin.isSkinnedMesh) return;
    const geometry = skin.geometry.clone();
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i);
      normalTip.fromBufferAttribute(normal, i).add(vertex);
      skin.applyBoneTransform(i, vertex);
      // Transform a second point to obtain the skinned normal without translation.
      skin.applyBoneTransform(i, normalTip).sub(vertex).normalize();
      position.setXYZ(i, vertex.x, vertex.y, vertex.z);
      normal.setXYZ(i, normalTip.x, normalTip.y, normalTip.z);
    }
    geometry.deleteAttribute('skinIndex');
    geometry.deleteAttribute('skinWeight');
    geometry.applyMatrix4(skin.matrixWorld);
    const mesh = new THREE.Mesh(geometry, skin.material);
    mesh.receiveShadow = true;
    group.add(mesh);
  });
  human.disposeAnimation();
  return group;
}

export function buildMtzDriver(): THREE.Group {
  driver ??= poseDriver();
  return driver.clone();
}
