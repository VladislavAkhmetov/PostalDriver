import * as THREE from 'three';
import { crossQuads } from '../core/geom';
import { mulberry32, rand } from '../core/math';
import { paint } from '../core/textures';

function meadowTexture(): THREE.Texture {
  const tile = 96;
  return paint(2 * tile, 64, (g, _, h, rng) => {
    const crowns = [27, 49, 65];
    const leaves = ['#738949', '#849b51', '#91a85c', '#a4b76d'];
    for (let i = 0; i < 60; i++) {
      const crown = crowns[i % crowns.length];
      const root = crown + rand(rng, -12, 11);
      const tip = crown + rand(rng, -18, 19) + 4;
      const top = rand(rng, 6, 39) + (i % 3 === 1 ? 0 : 6);
      const blade = rand(rng, 1.6, 4.5);
      const bow = 0.6 * root + 0.4 * tip - (tip - root) * 0.38;
      g.fillStyle = leaves[Math.floor(rng() * leaves.length)];
      g.beginPath();
      g.moveTo(root - blade, h + 1);
      g.quadraticCurveTo(bow - blade, top + (h - top) * 0.32, tip, top);
      g.quadraticCurveTo(bow + blade, top + (h - top) * 0.42, root + blade, h + 1);
      g.fill();
    }
    for (const [x, y, lean] of [[35, 10, 4], [52, 6, 3], [71, 20, 6]]) {
      g.strokeStyle = '#9fae70';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(x - lean, h);
      g.quadraticCurveTo(x - lean, y + 13, x, y);
      g.stroke();
      g.fillStyle = '#b8c18a';
      g.beginPath();
      g.ellipse(x, y + 2, 1.5, 3.7, 0.36, 0, 2 * Math.PI);
      g.fill();
    }

    // The second tile is the same tuft with two loose groups of buttercups.
    g.drawImage(g.canvas, 0, 0, tile, h, tile, 0, tile, h);
    g.translate(tile, 0);
    for (const [x, y, size] of [[25, 36, 2.6], [31, 41, 2.1], [65, 31, 3], [72, 34, 2.3], [76, 40, 1.9]]) {
      g.strokeStyle = '#79894a';
      g.lineWidth = 1.3;
      g.beginPath();
      g.moveTo(x - 3, h - 5);
      g.quadraticCurveTo(x - 2, y + 6, x, y);
      g.stroke();
      g.fillStyle = '#d0b14d';
      g.beginPath();
      g.ellipse(x, y, size, size * 0.64, -0.24, 0, 2 * Math.PI);
      g.fill();
      g.fillStyle = '#e6cd68';
      g.beginPath();
      g.ellipse(x - 0.45, y - 0.65, size * 0.71, size * 0.40, -0.24, 0, 2 * Math.PI);
      g.fill();
    }
  }, { seed: 751, repeat: false });
}

// [x, z, half-width, half-length, tufts, chance of flowers]
const ISLANDS = [
  [12, 5, 1.1, 2.5, 9, 0], [24, 24, 2.8, 1.4, 10, 0],
  [9, 43, 1.0, 2.0, 9, 0.25], [19, 47, 3.0, 1.5, 16, 0.20],
  [33, 53, 3.8, 2.8, 18, 0], [11, 57, 1.7, 2.7, 13, 0.30],
  [25, 65, 3.0, 1.8, 14, 0.14], [15, 72, 1.4, 2.5, 11, 0.24],
  [32, 74, 3.3, 2.3, 14, 0],
  [12, 140, 2, 1.2, 9, 0], [17, 152, 2.6, 1.5, 12, 0.18],
  [9, 156, 1.1, 1.7, 8, 0.25], [31, 165, 2.8, 1.9, 9, 0],
];

// [z, half-length along the river, depth inland, tufts]
const BANK_ISLANDS = [
  [81, 2, 2.4, 13], [89, 3.5, 1.1, 17], [97, 1.3, 1.2, 9],
  [105, 2, 1.4, 14], [114, 3.1, 2.2, 18], [125, 1.9, 1.7, 11],
];

export function createTrainMeadow(
  landY: (x: number, z: number) => number,
  riverBanks: (z: number) => [near: number, far: number],
): { group: THREE.Group; texture: THREE.Texture } {
  const group = new THREE.Group();
  group.name = 'train-meadow';
  const texture = meadowTexture();
  const rng = mulberry32(1426);
  const material = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.35 });
  const tufts: { x: number; z: number; wet: boolean }[][] = [[], []];
  const add = (x: number, z: number, flowers: number, wet = false) => {
    const [near, far] = riverBanks(z);
    if (x < 6.6 || x > 41.4 || z < -9.4 || z > 175.4 || (x > near - 1.4 && x < far + 1.4)) return;
    tufts[rng() < flowers ? 1 : 0].push({ x, z, wet });
  };

  for (const [x, z, rx, rz, count, flowers] of ISLANDS) {
    for (let i = 0; i < count; i++) {
      const angle = rand(rng, 0, 2 * Math.PI);
      const radius = rand(rng, 0.12, 1);
      add(x + Math.cos(angle) * rx * radius, z + Math.sin(angle) * rz * radius, flowers);
    }
  }

  // Broken bands follow the near bank with room for the exposed shore and reeds.
  for (const [z, span, depth, count] of BANK_ISLANDS) {
    for (let i = 0; i < count; i++) {
      const along = z + rand(rng, -span, span);
      const [shore] = riverBanks(along);
      if (shore < 42) add(shore - rand(rng, 2, 2 + depth), along, 0, true);
    }
  }

  const pose = new THREE.Object3D();
  const tint = new THREE.Color();
  tufts.forEach((patch, tile) => {
    if (!patch.length) return;
    const geometry = crossQuads(1);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) + tile) * 0.5);
    const mesh = new THREE.InstancedMesh(geometry, material, patch.length);
    mesh.name = tile ? 'flowering-grass' : 'meadow-grass';
    patch.forEach(({ x, z, wet }, i) => {
      const height = rand(rng, 0.29, 0.48);
      // Face the train side of the valley, with enough yaw variation to break the outline.
      pose.rotation.y = -Math.PI / 2 + rand(rng, -0.62, 0.62);
      pose.position.set(x, landY(x, z) - 0.035, z);
      pose.scale.set(height * rand(rng, 1.5, 2.55), height, 1);
      pose.updateMatrix();
      mesh.setMatrixAt(i, pose.matrix);
      tint.set(wet ? '#e4eddb' : '#fff8df').multiplyScalar(rand(rng, 0.83, 1.06));
      mesh.setColorAt(i, tint);
    });
    group.add(mesh);
  });
  return { group, texture };
}
