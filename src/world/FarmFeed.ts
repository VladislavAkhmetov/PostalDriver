import * as THREE from 'three';
import { mulberry32 } from '../core/math';

const woodMat = new THREE.MeshLambertMaterial({ vertexColors: true });
const hayMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });

class MeshBuilder {
  private readonly pos: number[] = [];
  private readonly col: number[] = [];
  private readonly c = new THREE.Color();

  tri(
    ax: number, ay: number, az: number, ca: number,
    bx: number, by: number, bz: number, cb: number,
    cx: number, cy: number, cz: number, cc: number,
  ): void {
    this.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    for (const hex of [ca, cb, cc]) {
      this.c.setHex(hex);
      this.col.push(this.c.r, this.c.g, this.c.b);
    }
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }
}

function addBox(
  out: MeshBuilder, unit: THREE.BufferAttribute,
  x: number, y: number, z: number, w: number, h: number, d: number, hex: number,
): void {
  for (let i = 0; i < unit.count; i += 3) {
    out.tri(
      unit.getX(i) * w + x, unit.getY(i) * h + y, unit.getZ(i) * d + z, hex,
      unit.getX(i + 1) * w + x, unit.getY(i + 1) * h + y, unit.getZ(i + 1) * d + z, hex,
      unit.getX(i + 2) * w + x, unit.getY(i + 2) * h + y, unit.getZ(i + 2) * d + z, hex,
    );
  }
}

function buildHayGeometry(icoPos: THREE.BufferAttribute): THREE.BufferGeometry {
  const out = new MeshBuilder();
  const rng = mulberry32(71042);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();

  // Low, jagged, dark-toned matted core so the forkful has shadow depth without smooth blobs.
  for (const [cx, cy, cz, rx, ry, rz] of [
    [-0.07, 0.050, 0.02, 0.125, 0.044, 0.100],
    [0.075, 0.046, -0.02, 0.115, 0.040, 0.105],
    [0.0, 0.072, 0.005, 0.130, 0.050, 0.092],
  ] as const) {
    const jitter = new Map<string, number>();
    const sample = (i: number): [number, number, number] => {
      const vx = icoPos.getX(i), vy = icoPos.getY(i), vz = icoPos.getZ(i);
      const key = `${Math.round(vx * 100)},${Math.round(vy * 100)},${Math.round(vz * 100)}`;
      let s = jitter.get(key);
      if (s === undefined) { s = 0.78 + rng() * 0.42; jitter.set(key, s); }
      return [cx + vx * rx * s, Math.max(0.004, cy + vy * ry * s), cz + vz * rz * s];
    };
    const tone = (y: number) => (y < 0.05 ? 0x4b4024 : y < 0.09 ? 0x675b32 : 0x7e743c);
    for (let i = 0; i < icoPos.count; i += 3) {
      const [ax, ay, az] = sample(i), [bx, by, bz] = sample(i + 1), [cx0, cy0, cz0] = sample(i + 2);
      out.tri(ax, ay, az, tone(ay), bx, by, bz, tone(by), cx0, cy0, cz0, tone(cy0));
    }
  }

  const addWisp = (
    cx: number, cy: number, cz: number, yaw: number, pitch: number, roll: number,
    len: number, width: number, arch: number, sway: number,
    cBase: number, cMid: number, cTip: number, segs: number,
  ) => {
    q.setFromEuler(e.set(pitch, yaw, roll, 'YXZ'));
    const rings: [number, number, number][][] = [];
    const colors: number[] = [];
    const crease = width * 0.24;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const z = (t - 0.5) * len;
      const y = arch * Math.sin(t * Math.PI) - 0.012 * (2 * t - 1) ** 2;
      const x = sway * Math.sin(t * Math.PI * 1.35);
      const hw = width * 0.5 * (0.28 + 0.72 * Math.sin(t * Math.PI * 0.85 + 0.22));
      colors.push(t < 0.35 ? cBase : t < 0.72 ? cMid : cTip);
      const pts: [number, number, number][] = [];
      for (const [px, py] of [[-hw, -crease], [0, crease], [hw, -crease]] as const) {
        v.set(x + px, y + py, z).applyQuaternion(q);
        pts.push([cx + v.x, Math.max(0.004, cy + v.y), cz + v.z]);
      }
      rings.push(pts);
    }
    for (let s = 0; s < segs; s++) {
      const a = rings[s], b = rings[s + 1], ca = colors[s], cb = colors[s + 1];
      out.tri(...a[0], ca, ...b[0], cb, ...b[1], cb);
      out.tri(...a[0], ca, ...b[1], cb, ...a[1], ca);
      out.tri(...a[1], ca, ...b[1], cb, ...b[2], cb);
      out.tri(...a[1], ca, ...b[2], cb, ...a[2], ca);
    }
  };

  // Muted green, weathered straw, and brown undertones across crossed forkful wisps.
  const baseTones = [0x4e4225, 0x5c4d2a, 0x5f6434, 0x6a5a32];
  const midTones = [0x747b43, 0x897a41, 0x9b8646, 0x8d894b, 0xac954f];
  const tipTones = [0xbca55c, 0xcab368, 0xd4be75, 0x9b924e, 0xa88b47];
  const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rng() * arr.length)];

  for (let i = 0; i < 34; i++) {
    const layer = i / 34;
    const ang = i * 2.39996 + (rng() - 0.5) * 0.35;
    const rad = (1 - layer * 0.45) * (0.03 + rng() * 0.085);
    addWisp(
      Math.cos(ang) * rad, 0.042 + layer * 0.112, Math.sin(ang) * rad * 0.72,
      ang + (rng() - 0.5) * 1.1, (rng() - 0.45) * 0.45, (rng() - 0.5) * 0.9,
      0.15 + rng() * 0.08, 0.024 + rng() * 0.018, 0.015 + rng() * 0.022, (rng() - 0.5) * 0.024,
      pick(baseTones), pick(midTones), pick(tipTones), 3,
    );
  }

  // High-contrast straw-shaped stray fibres breaking up the silhouette.
  const fibreDark = [0x473a20, 0x564c28, 0x616736];
  const fibreLight = [0xd8c37a, 0xcab266, 0xe0cd86];
  for (let i = 0; i < 42; i++) {
    const ang = i * 1.93 + rng() * 0.4;
    const rad = 0.02 + rng() * 0.10;
    const light = i % 3 !== 0;
    addWisp(
      Math.cos(ang) * rad, 0.035 + rng() * 0.135, Math.sin(ang) * rad * 0.72,
      ang + (rng() - 0.5) * 0.8, (rng() - 0.35) * 0.72, (rng() - 0.5) * 1.2,
      0.12 + rng() * 0.09, 0.009 + rng() * 0.007, 0.008 + rng() * 0.024, (rng() - 0.5) * 0.018,
      light ? pick(midTones) : pick(fibreDark), pick(light ? fibreLight : fibreDark), pick(light ? fibreLight : midTones), 2,
    );
  }
  return out.build();
}

const [storagePlatformGeo, troughGeo, hayGeo] = (() => {
  const boxGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const icoGeo = new THREE.IcosahedronGeometry(1, 0);
  const boxPos = boxGeo.attributes.position as THREE.BufferAttribute;
  const icoPos = (icoGeo.index ? icoGeo.toNonIndexed() : icoGeo).attributes.position as THREE.BufferAttribute;

  const platform = new MeshBuilder();
  for (const [x, hex] of [[-0.44, 0x67533b], [0, 0x6f5a40], [0.44, 0x67533b]] as const) {
    addBox(platform, boxPos, x, 0.055, 0, 0.085, 0.06, 0.60, hex);
  }
  for (const [z, hex] of [[-0.235, 0x776246], [-0.078, 0x826c4e], [0.078, 0x715d42], [0.235, 0x7d674a]] as const) {
    addBox(platform, boxPos, 0, 0.1075, z, 1.10, 0.045, 0.125, hex);
  }

  const trough = new MeshBuilder();
  addBox(trough, boxPos, 0, 0.16, 0, 0.74, 0.055, 0.54, 0x6d593f);
  for (const side of [-1, 1]) {
    addBox(trough, boxPos, side * 0.30, 0.08, 0, 0.08, 0.16, 0.56, 0x645139);
    addBox(trough, boxPos, side * 0.37, 0.235, 0, 0.065, 0.15, 0.55, side < 0 ? 0x7b6548 : 0x745f43);
    addBox(trough, boxPos, 0, 0.235, side * 0.27, 0.80, 0.15, 0.055, side < 0 ? 0x766145 : 0x806a4c);
  }

  const hay = buildHayGeometry(icoPos);
  boxGeo.dispose();
  icoGeo.dispose();
  return [platform.build(), trough.build(), hay] as const;
})();

export function hayPile(name: string): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  const mesh = new THREE.Mesh(hayGeo, hayMat);
  mesh.name = `${name}-mesh`;
  group.add(mesh);
  return group;
}

export function feedStorage(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'urmanly-farm-hay-storage';
  const platform = new THREE.Mesh(storagePlatformGeo, woodMat);
  platform.name = 'platform';
  group.add(platform);
  for (const [x, y, z, size, yaw, tilt] of [
    [-0.24, 0.125, 0.00, 1.02, 0.35, 0.04],
    [0.25, 0.125, 0.01, 0.90, -2.05, -0.05],
    [-0.08, 0.235, -0.01, 0.90, 1.72, 0.06],
  ] as const) {
    const hay = hayPile('stored-hay');
    hay.position.set(x, y, z);
    hay.scale.setScalar(size);
    hay.rotation.set(0, yaw, tilt);
    group.add(hay);
  }
  return group;
}

export function feedTrough(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'urmanly-farm-feed-trough';
  const trough = new THREE.Mesh(troughGeo, woodMat);
  trough.name = 'trough';
  group.add(trough);
  return group;
}
