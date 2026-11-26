import * as THREE from 'three';
import { Bucket, boxGeo } from '../core/geom';
import { RNG, clamp, smoothstep } from '../core/math';
import { Collider, Place, T } from './Props';
import { clothesLineHeight, clothesLines, localAt } from './Town';

type LaundryWeather = {
  rain: number;
  wind: number;
  dark: number;
  phase?: 'morning' | 'day' | 'evening' | 'night';
};

const ITEMS = [
  { kind: 'towel', x: -2.62, z: -0.6, width: 0.68, length: 0.91, color: '#aaa988' },
  { kind: 'sheet', x: 1.45, z: 0, width: 2.18, length: 1.31, color: '#efe8d3' },
  { kind: 'pillow', x: -2.35, z: 0, width: 1.08, length: 0.69, color: '#ded9bb' },
  { kind: 'shirt', x: -0.72, z: 0.6, width: 1.55, length: 1.05, color: '#b66a56' },
] as const;
const COLUMNS = 12;
const ROWS = 12;
const SHIRT_WIDTH = [0.46, 0.75, 0.98, 1, 0.98, 0.58, 0.54, 0.54, 0.55, 0.56, 0.58, 0.6, 0.61];

/** One existing yard rack with baked pegs and basin, and a single moving cloth mesh. */
export class TownLaundry {
  readonly group = new THREE.Group();
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  private readonly position: THREE.BufferAttribute;
  private readonly rest: Float32Array;
  private readonly cloth: THREE.Mesh;
  private nearby = false;
  private underCover = false;
  private lastPhase?: LaundryWeather['phase'];
  private nextFlutter = 0;
  private moving = false;

  constructor(b: Bucket, p: Place, r: RNG, cols: Collider[], groundY: (x: number, z: number) => number) {
    clothesLines(b, p, r, cols, true);
    addLaundryBasin(b, localAt(p, 2.35, 1.03, groundY));

    const positions: number[] = [], colors: number[] = [], indices: number[] = [];
    const indigo = new THREE.Color('#536d8d'), gold = new THREE.Color('#af8b57');
    const fadedShirt = new THREE.Color('#d8a88f'), tint = new THREE.Color();
    for (const item of ITEMS) {
      const base = new THREE.Color(item.color), first = positions.length / 3;
      const shirt = item.kind === 'shirt';
      const pegOffset = item.width * (shirt ? 0.18 : 0.42);
      for (const x of [item.x - pegOffset, item.x + pegOffset]) {
        b.add('flat', boxGeo(0.042, 0.098, 0.047), T(p, x, clothesLineHeight(x) + 0.025, item.z, 0, 0, 0.12), '#af8658');
      }
      for (let row = 0; row <= ROWS; row++) {
        const v = row / ROWS;
        const width = item.width * (shirt ? SHIRT_WIDTH[row] : 1 - 0.035 * v);
        for (let col = 0; col <= COLUMNS; col++) {
          const u = col / COLUMNS, across = u - 0.5;
          const x = item.x + across * width;
          const fold = Math.sin(u * 24 + v * 1.2);
          const hem = Math.sin(u * 14 + 0.7) * 0.035 * v * v;
          const neck = shirt && row === 0 ? Math.max(0, 1 - Math.abs(across) * 6) * 0.11 : 0;
          positions.push(x, clothesLineHeight(x) - v * item.length + hem - neck,
            item.z + v * (0.027 + fold * 0.048));

          tint.copy(base);
          if (item.kind === 'pillow') {
            if (row === 2 || row === 3 || row === 8 || row === 9) tint.copy(indigo);
            if (row === 6 || row === 11) tint.copy(gold);
          } else if (shirt && ((col === COLUMNS / 2 && row < 10) || (row < 2 && Math.abs(across) < 0.18))) {
            tint.lerp(fadedShirt, 0.62);
          }
          const seam = row === ROWS || col === 0 || col === COLUMNS ? 0.82 : 1;
          const weave = 1 + 0.09 * fold + 0.028 * Math.sin(row * 2.3 + col * 3.8);
          tint.multiplyScalar(seam * weave).toArray(colors, colors.length);

          if (row < ROWS && col < COLUMNS) {
            const a = first + row * (COLUMNS + 1) + col, d = a + COLUMNS + 1;
            indices.push(a, d, a + 1, a + 1, d, d + 1);
          }
        }
      }
    }

    this.rest = new Float32Array(positions);
    this.position = new THREE.BufferAttribute(this.rest.slice(), 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    this.geometry.setIndex(indices);
    this.geometry.computeVertexNormals();
    (this.geometry.attributes.normal as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.geometry.computeBoundingSphere();
    this.geometry.boundingSphere!.radius += 0.28;
    this.cloth = new THREE.Mesh(this.geometry, this.material);
    this.group.name = 'town:laundry';
    this.group.position.set(p.x, p.y, p.z);
    this.group.rotation.y = p.rot;
    this.group.add(this.cloth);
  }

  /** Call with elapsed seconds and the same camera position and weather used by the world. */
  update(time: number, viewer: Pick<THREE.Vector3, 'x' | 'z'>, weather: LaundryWeather): void {
    const distance = Math.hypot(viewer.x - this.group.position.x, viewer.z - this.group.position.z);
    const wasNear = this.nearby;
    this.nearby = distance < (wasNear ? 128 : 112);
    // Washing caught in a shower stays on the line until the next visit or time jump.
    if (!wasNear || !this.nearby || this.lastPhase !== weather.phase) {
      this.underCover = weather.rain > (this.underCover ? 0.43 : 0.61);
    }
    this.lastPhase = weather.phase;
    this.cloth.visible = this.nearby && !this.underCover && weather.phase !== 'night';
    if (!this.cloth.visible) return;
    const pieces = weather.phase === 'evening' ? 1 : weather.phase === 'morning' ? 2 : ITEMS.length;
    this.geometry.setDrawRange(0, pieces * COLUMNS * ROWS * 6);
    if (time < this.nextFlutter) return;
    this.nextFlutter = time + (distance > 45 ? 1 / 12 : 1 / 24);

    const rain = clamp(weather.rain, 0, 1);
    this.material.color.setRGB(1 - 0.42 * rain, 1 - 0.32 * rain, 1 - 0.21 * rain);
    const wind = clamp(weather.wind, 0, 1);
    const calm = weather.phase === 'morning' || weather.phase === 'evening' ? 0.8 : 1;
    const strength = (0.025 + 0.17 * wind) * (1 - 0.68 * rain) * calm * (1 - smoothstep(42, 82, distance));
    if (strength === 0 && !this.moving) return;
    this.moving = strength > 0;
    const speed = 1.45 + wind * 0.72;
    const perItem = (ROWS + 1) * (COLUMNS + 1);
    // Row zero lies on the rope, so movement builds toward the hem.
    for (let i = 0; i < pieces * perItem; i++) {
      const v = Math.floor((i % perItem) / (COLUMNS + 1)) / ROWS;
      const j = i * 3, x = this.rest[j];
      const gust = Math.sin(time * speed - x * 1.7 + v * 1.9);
      const flutter = Math.sin(time * (speed + 1.6) + x * 5.3 - v * 4.8) * 0.22;
      const sway = strength * v * v;
      this.position.setXYZ(i, x + sway * 0.13 * gust, this.rest[j + 1] + sway * 0.15 * gust,
        this.rest[j + 2] + sway * (0.38 + 0.62 * gust + flutter));
    }
    this.position.needsUpdate = true;
    this.geometry.computeVertexNormals();
  }
}

function addLaundryBasin(b: Bucket, p: Place): void {
  const lathe = (profile: [number, number][], tint: string) => {
    b.add('flat', new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 14), T(p, 0, 0, 0), tint);
  };
  lathe([[0, 0.013], [0.24, 0.013], [0.29, 0.055], [0.36, 0.23], [0.37, 0.252]], '#4e797a');
  lathe([[0.37, 0.252], [0.358, 0.266], [0.337, 0.25]], '#b8c9bd');
  lathe([[0.337, 0.25], [0.265, 0.073], [0.225, 0.049], [0, 0.049]], '#718f8c');
}
