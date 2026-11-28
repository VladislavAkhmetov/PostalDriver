import * as THREE from 'three';
import { inspectionCardPrint } from './InspectionCardPrint';

/** Mount on the cabin side of a pane whose outward direction is -Z. */
export function buildInspectionCard(
  x: number, y: number, glassZ: (x: number, y: number) => number, renderOrder = 0,
): THREE.Group {
  const width = .11, height = width / 1.43;
  const z = glassZ(x, y);
  const step = .001;
  const dx = (glassZ(x + step, y) - glassZ(x - step, y)) / (2 * step);
  const dy = (glassZ(x, y + step) - glassZ(x, y - step)) / (2 * step);
  const right = new THREE.Vector3(-1, 0, -dx).normalize();
  const up = new THREE.Vector3(0, 1, dy);
  up.addScaledVector(right, -up.dot(right)).normalize();
  const outward = new THREE.Vector3().crossVectors(right, up);
  const basis = new THREE.Matrix4().makeBasis(right, up, outward);

  const card = new THREE.Group();
  card.name = 'inspection-card';
  card.position.set(x, y, z + .00065 / -outward.z);

  const { front, back } = inspectionCardPrint();
  // Both prints share the same UVs. Viewing the back reverses the ink once.
  for (const [name, map, side, clearance] of [
    ['front', front, THREE.FrontSide, .0004],
    ['back', back, THREE.BackSide, .0009],
  ] as const) {
    const geometry = new THREE.PlaneGeometry(width, height, 4, 1).applyMatrix4(basis);
    const positions = geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      positions.setZ(i, glassZ(x + positions.getX(i), y + positions.getY(i)) - card.position.z + clearance / -outward.z);
    }
    geometry.computeVertexNormals();
    const material = new THREE.MeshLambertMaterial({ map, side, transparent: true, alphaTest: .05 });
    if (side === THREE.BackSide) {
      // Thin paper also receives daylight through the outward-facing print.
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          vec3 paperLight = vec3(0.0);
          #if NUM_DIR_LIGHTS > 0
            paperLight += directionalLights[0].color * max(-dot(normal, directionalLights[0].direction), 0.0);
          #endif
          #if NUM_HEMI_LIGHTS > 0
            paperLight += getHemisphereLightIrradiance(hemisphereLights[0], -normal);
          #endif
          reflectedLight.indirectDiffuse += 0.28 * paperLight * BRDF_Lambert(material.diffuseColor);`);
      };
    }
    const face = new THREE.Mesh(geometry, material);
    face.name = `inspection-card-${name}`;
    face.renderOrder = renderOrder;
    card.add(face);
  }
  return card;
}
