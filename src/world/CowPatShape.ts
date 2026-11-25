import * as THREE from 'three';

const PAT_BOTTOM = -0.018;

const SEGMENTS = 28;
const RINGS = [0.20, 0.43, 0.65, 0.85, 1];
const TURN = 2 * Math.PI;

export function makeCowPatShape(random: () => number): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const radius = 0.149 + 0.0038 * random();
  const lobePhase = TURN * random();
  const reliefPhase = TURN * random();
  const foldOffset = 0.12 * (random() - 0.5);
  const tint = 0.93 + 0.14 * random();
  const lip = new THREE.Color(0x3c3825);
  const body = new THREE.Color(0x51482e);
  const crest = new THREE.Color(0x695639);
  const color = new THREE.Color();

  function addVertex(x: number, y: number, z: number): void {
    positions.push(radius * x, y, radius * z);
    const bodyBlend = THREE.MathUtils.smoothstep(y, -0.012, 0.023);
    const crestBlend = THREE.MathUtils.smoothstep(y, 0.025, 0.056);
    color.copy(lip).lerp(body, bodyBlend).lerp(crest, crestBlend);
    const mottling = Math.sin(19 * x + 8 * z + reliefPhase) * Math.cos(16 * z - 4 * x);
    color.multiplyScalar(tint * (0.96 + 0.13 * mottling + 0.08 * random()));
    colors.push(color.r, color.g, color.b);
  }

  // A curved crest and its adjacent gully interrupt the main spreading profile.
  function surfaceHeight(x: number, z: number, fraction: number, angle: number): number {
    const foldZ = 0.12 + foldOffset + 0.18 * x - 0.35 * x * x;
    const ridge = 0.022 * Math.exp(-(((x + 0.14) / 0.52) ** 2 + ((z - foldZ) / 0.27) ** 2));
    const gully = 0.017 * Math.exp(-(((x - 0.05) / 0.55) ** 2 + ((z - foldZ + 0.31) / 0.18) ** 2));
    const ripples = 0.0055 * Math.sin(5 * angle + reliefPhase + 2.8 * fraction) * Math.sin(Math.PI * fraction);
    const smallBumps = 0.0033 * Math.sin(26 * x + 4 * z + reliefPhase) * Math.cos(20 * z - 5 * x);
    return 0.034 * (1 - fraction ** 1.65) + ridge - gully + ripples + smallBumps + 0.002 * (random() - 0.5);
  }

  const topCenter = 0;
  addVertex(0, surfaceHeight(0, 0, 0, 0), 0);

  for (let ring = 0; ring < RINGS.length; ring++) {
    const fraction = RINGS[ring];
    const stagger = ring % 2 === 0 ? 0 : 0.43;
    for (let segment = 0; segment < SEGMENTS; segment++) {
      const angle = TURN * (segment + stagger + 0.22 * (random() - 0.5)) / SEGMENTS;
      const lobe = Math.sin(5 * angle + lobePhase);
      const outline = 1 + 0.11 * lobe + 0.05 * Math.sin(3 * angle - lobePhase)
        + 0.043 * Math.cos(2 * angle + reliefPhase) + 0.03 * Math.sin(8 * angle + reliefPhase);
      const x = Math.cos(angle) * fraction * outline;
      const z = Math.sin(angle) * fraction * outline;
      // Bury the lip beneath the ground plane and vary its depth along the lobes.
      const y = fraction === 1
        ? -0.009 + 0.0035 * lobe + 0.0025 * Math.sin(9 * angle - reliefPhase)
        : surfaceHeight(x, z, fraction, angle);
      addVertex(x, y, z);
    }
  }

  const bottomCenter = positions.length / 3;
  addVertex(0, PAT_BOTTOM, 0);

  for (let ring = 0; ring < RINGS.length; ring++) {
    const start = 1 + ring * SEGMENTS;
    for (let segment = 0; segment < SEGMENTS; segment++) {
      const here = start + segment;
      const next = start + (segment + 1) % SEGMENTS;
      const innerHere = here - SEGMENTS;
      const innerNext = next - SEGMENTS;
      if (ring === 0) {
        indices.push(here, topCenter, next);
      } else if (ring % 2 === 0) {
        // Alternate diagonals to follow the staggered samples on adjacent rings.
        indices.push(here, innerHere, next, next, innerHere, innerNext);
      } else {
        indices.push(here, innerHere, innerNext, here, innerNext, next);
      }
      if (ring === RINGS.length - 1) indices.push(here, next, bottomCenter);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}
