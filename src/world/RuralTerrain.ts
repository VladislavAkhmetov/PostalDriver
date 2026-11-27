import * as THREE from 'three';
import { RURAL_TRACK_TERRAIN_DIVISIONS, type Ground } from './Ground';
import { smoothstep } from '../core/math';

// Match the coarse terrain chunks so both meshes cull at the same grid boundaries.
const CHUNK_SIZE = 24;
const DIVISIONS = RURAL_TRACK_TERRAIN_DIVISIONS;
const STRIDE = DIVISIONS + 1;

interface TerrainChunk {
  position: number[];
  normal: number[];
  color: number[];
  uv: number[];
  fieldZone: number[];
  indices: number[];
}

export function addRuralTerrain(
  group: THREE.Group,
  material: THREE.Material,
  ground: Ground,
  colors: Float32Array,
  normals: Float32Array,
  fieldZones: Float32Array,
): void {
  const { nx, nz, minX, minZ, step, heights, ruralTrackTerrainCells } = ground;
  const spacing = step / DIVISIONS;
  const chunksPerRow = Math.ceil((nx - 1) / CHUNK_SIZE);
  const chunks = new Map<number, TerrainChunk>();

  const reliefAt = (gx: number, gz: number): number => {
    const ix = Math.floor(gx / DIVISIONS), iz = Math.floor(gz / DIVISIONS);
    if (ix < 0 || ix >= nx - 1 || iz < 0 || iz >= nz - 1) return 0;
    const key = iz * nx + ix;
    const fine = ruralTrackTerrainCells.get(key);
    if (!fine) return 0;
    const i = gx - ix * DIVISIONS, j = gz - iz * DIVISIONS;
    const u = i / DIVISIONS, v = j / DIVISIONS;
    const a = heights[key], b = heights[key + 1], c = heights[key + nx], d = heights[key + nx + 1];
    const coarse = i + j <= DIVISIONS
      ? a + (b - a) * u + (c - a) * v
      : d + (c - d) * (1 - u) + (b - d) * (1 - v);
    return fine[j * STRIDE + i] - Math.fround(coarse);
  };

  for (const [key, fine] of ruralTrackTerrainCells) {
    if (ground.homeForestCells.has(key) || ground.urmanlyStreet.cells.has(key)) continue;
    const ix = key % nx, iz = Math.floor(key / nx);
    const chunkKey = Math.floor(iz / CHUNK_SIZE) * chunksPerRow + Math.floor(ix / CHUNK_SIZE);
    let chunk = chunks.get(chunkKey);
    if (!chunk) {
      chunk = { position: [], normal: [], color: [], uv: [], fieldZone: [], indices: [] };
      chunks.set(chunkKey, chunk);
    }

    const start = chunk.position.length / 3;
    for (let j = 0; j <= DIVISIONS; j++) for (let i = 0; i <= DIVISIONS; i++) {
      const gx = ix * DIVISIONS + i, gz = iz * DIVISIONS + j;
      const x = minX + gx * spacing, z = minZ + gz * spacing;
      const p = j * STRIDE + i, y = fine[p];
      const upper = i + j <= DIVISIONS;
      const a = upper ? key : key + nx + 1;
      const b = upper ? key + 1 : key + nx;
      const c = upper ? key + nx : key + 1;
      const wb = (upper ? i : DIVISIONS - i) / DIVISIONS;
      const wc = (upper ? j : DIVISIONS - j) / DIVISIONS;
      const wa = 1 - wb - wc;
      const sample = (values: Float32Array, size: number, offset = 0): number =>
        values[a * size + offset] * wa + values[b * size + offset] * wb + values[c * size + offset] * wc;

      // Use the stored height precision so uncut vertices keep the original normals.
      const cut = Math.fround(sample(heights, 1)) - y;
      const blend = smoothstep(0, 0.05, cut);
      const ny = sample(normals, 3, 1);
      const reliefScale = ny * blend / (2 * spacing);
      const dx = blend > 0 ? (reliefAt(gx + 1, gz) - reliefAt(gx - 1, gz)) * reliefScale : 0;
      const dz = blend > 0 ? (reliefAt(gx, gz + 1) - reliefAt(gx, gz - 1)) * reliefScale : 0;
      chunk.position.push(x, y, z);
      chunk.normal.push(sample(normals, 3) - dx, ny, sample(normals, 3, 2) - dz);
      chunk.color.push(sample(colors, 3), sample(colors, 3, 1), sample(colors, 3, 2));
      chunk.uv.push(x / 6, z / 6);
      chunk.fieldZone.push(sample(fieldZones, 2), sample(fieldZones, 2, 1));
      if (i < DIVISIONS && j < DIVISIONS) {
        const v = start + p;
        chunk.indices.push(v, v + STRIDE, v + 1, v + 1, v + STRIDE, v + STRIDE + 1);
      }
    }
  }

  for (const chunk of chunks.values()) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(chunk.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(chunk.normal, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(chunk.color, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(chunk.uv, 2));
    geometry.setAttribute('fieldZone', new THREE.Float32BufferAttribute(chunk.fieldZone, 2));
    geometry.setIndex(chunk.indices);
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'terrain:rural';
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
}
