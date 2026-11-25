import * as THREE from 'three';
import { Bucket, mat } from '../core/geom';
import type { Ground } from './Ground';

type Point = [x: number, y: number, z: number];

const box = new THREE.BoxGeometry(1, 1, 1);
const oval = new THREE.SphereGeometry(0.5, 8, 4);
const body = new THREE.SphereGeometry(0.5, 10, 6);
const round = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
const taper = new THREE.CylinderGeometry(0.5, 0.36, 1, 7);
const collar = new THREE.TorusGeometry(1, 0.14, 5, 16);
const materials = { flat: new THREE.MeshLambertMaterial({ vertexColors: true }) };

const leather = '#413027';
const iron = '#827f71';
const boots = '#302c29';
const wood = '#8f7353';
const darkWood = '#665034';
const bitZ = 1.22;
const bitY = 1.39;
const up = new THREE.Vector3(0, 1, 0);

class Parts {
  private readonly bucket = new Bucket();
  private readonly frame;

  constructor(private readonly ground: Ground, s: number, lat: number, angle: number) {
    const f = ground.main.frame(s);
    const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
    this.frame = { x, y: ground.terrainAt(x, z), z, rot: Math.atan2(f.tx, f.tz) + angle };
  }

  floor(x: number, z: number): number {
    const p = this.frame;
    const c = Math.cos(p.rot), s = Math.sin(p.rot);
    return this.ground.terrainAt(p.x + x * c + z * s, p.z - x * s + z * c) - p.y;
  }

  shape(g: THREE.BufferGeometry, color: string, p: Point, size: Point, rx = 0, ry = 0, rz = 0): void {
    this.bucket.add('flat', g, mat(...p, rx, ry, rz, ...size), color);
  }

  segment(g: THREE.BufferGeometry, color: string, from: Point, to: Point, width: number, depth = width): void {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
    const axis = b.clone().sub(a);
    const length = axis.length();
    const rot = new THREE.Quaternion().setFromUnitVectors(up, axis.divideScalar(length));
    const transform = new THREE.Matrix4().compose(a.lerp(b, 0.5), rot, new THREE.Vector3(width, length, depth));
    this.bucket.add('flat', g, transform, color);
  }

  curve(color: string, points: Point[], radius: number, steps: number): void {
    const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
    const geometry = new THREE.TubeGeometry(path, steps, radius, 4, false);
    this.bucket.add('flat', geometry, undefined, color);
    geometry.dispose();
  }

  build(name: string): THREE.Group {
    const group = this.bucket.build(materials, name);
    const p = this.frame;
    group.position.set(p.x, p.y, p.z);
    group.rotation.y = p.rot;
    group.updateMatrix();
    group.matrixAutoUpdate = false;
    return group;
  }
}

interface Coat { body: string; neck: string; mane: string; muzzle: string }

function horse(p: Parts, coat: Coat): void {
  // Local +Z is forward. The belly hangs low and the withers are about 1.37 m up.
  p.shape(body, coat.body, [0, 1.03, -0.08], [0.76, 0.67, 1.63]);
  p.shape(body, coat.body, [0, 1.04, -0.59], [0.65, 0.65, 0.68], -0.16);
  p.shape(body, coat.neck, [0, 1.10, 0.46], [0.63, 0.59, 0.64], 0.18);
  p.shape(body, coat.neck, [0, 1.37, 0.62], [0.43, 0.76, 0.51], 0.51);
  p.shape(oval, coat.mane, [0, 1.53, 0.47], [0.17, 0.67, 0.25], 0.66);
  p.shape(body, coat.neck, [0, 1.56, 1.00], [0.39, 0.35, 0.56], 0.50);
  p.shape(oval, coat.muzzle, [0, 1.40, 1.23], [0.28, 0.22, 0.31], 0.46);
  p.shape(oval, coat.mane, [0, 1.71, 0.95], [0.20, 0.11, 0.21], 0.32);
  p.curve(coat.mane, [[0, 1.23, -0.86], [0.02, 1.04, -1.02], [0.08, 0.75, -1.06], [0.09, 0.45, -1.12]], 0.066, 6);
  p.shape(oval, coat.mane, [0.077, 0.65, -1.09], [0.15, 0.50, 0.14], -0.15);

  for (const side of [-1, 1]) {
    const x = side * 0.23;
    p.segment(taper, coat.neck, [side * 0.133, 1.88, 0.93], [side * 0.105, 1.68, 0.89], 0.11, 0.119);
    p.shape(oval, '#302322', [side * 0.172, 1.615, 1.047], [0.055, 0.053, 0.062]);
    p.shape(oval, '#493430', [side * 0.113, 1.42, 1.34], [0.047, 0.039, 0.048]);
    for (const front of [false, true]) {
      const shoulder = front ? 0.46 : -0.58;
      const stance = side === 1 ? 0.08 : -0.04;
      const footZ = (front ? 0.48 : -0.66) + stance;
      const y = p.floor(x, footZ);
      const knee: Point = [x, front ? 0.44 : 0.48, shoulder + (front ? stance * 0.5 : -0.18)];
      p.segment(taper, coat.body, knee, [x, front ? 1.07 : 1.04, shoulder], front ? 0.22 : 0.25, front ? 0.24 : 0.31);
      p.shape(oval, coat.body, knee, [0.144, 0.17, 0.16]);
      p.segment(taper, coat.mane, [x, y + 0.085, footZ], knee, 0.105);
      p.shape(round, '#382c26', [x, y + 0.048, footZ + 0.017], [0.127, 0.114, 0.17]);
    }

    const bit: Point = [side * 0.145, bitY, bitZ];
    p.segment(box, leather, bit, [side * 0.158, 1.69, 0.91], 0.029, 0.025);
    p.shape(round, iron, bit, [0.071, 0.022, 0.071], 0, 0, Math.PI / 2);
  }
  p.curve(leather, [[-0.132, 1.39, 1.25], [-0.112, 1.50, 1.27], [0, 1.54, 1.27],
    [0.112, 1.50, 1.27], [0.132, 1.39, 1.25]], 0.017, 8);
}

function worker(p: Parts, hip: Point, coat: string, cap: string, gripY: number, gripZ: number): void {
  const [, y, z] = hip;
  const skin = '#ba8a6b';
  p.shape(body, coat, [0, y + 0.27, z + 0.04], [0.48, 0.57, 0.31], 0.12);
  p.shape(box, coat, [0, y + 0.07, z], [0.36, 0.20, 0.26], 0.12);
  p.shape(round, skin, [0, y + 0.53, z + 0.065], [0.12, 0.12, 0.12]);
  p.shape(oval, skin, [0, y + 0.67, z + 0.078], [0.23, 0.28, 0.22]);
  p.shape(oval, skin, [0, y + 0.65, z + 0.181], [0.076, 0.072, 0.067]);
  p.shape(oval, cap, [0, y + 0.77, z + 0.088], [0.257, 0.116, 0.262], -0.07);
  p.shape(oval, cap, [0, y + 0.735, z + 0.216], [0.229, 0.038, 0.148], -0.10);

  for (const side of [-1, 1]) {
    const elbow: Point = [side * 0.245, y + 0.24, z + 0.20];
    const grip: Point = [side * 0.171, gripY, gripZ];
    p.segment(taper, coat, elbow, [side * 0.19, y + 0.43, z + 0.044], 0.153);
    p.segment(taper, coat, grip, elbow, 0.126);
    p.shape(oval, skin, grip, [0.092, 0.087, 0.105]);

    const lead: Point = [side * 0.285, (gripY + bitY) / 2 - 0.055, (gripZ + bitZ) / 2];
    p.curve(leather, [grip, lead, [side * 0.145, bitY, bitZ]], 0.018, 8);
  }
}

function mountedRider(p: Parts): void {
  horse(p, { body: '#875237', neck: '#8d593b', mane: '#392b25', muzzle: '#634638' });
  p.curve(leather, [[-0.22, 1.33, -0.06], [-0.39, 1.03, -0.06], [-0.29, 0.77, -0.06],
    [0, 0.695, -0.06], [0.29, 0.77, -0.06], [0.39, 1.03, -0.06], [0.22, 1.33, -0.06]], 0.025, 12);
  p.shape(oval, '#736f53', [0, 1.34, -0.14], [0.72, 0.15, 0.67]);
  p.shape(oval, leather, [0, 1.407, -0.15], [0.53, 0.15, 0.53]);
  p.shape(oval, '#5b4030', [0, 1.455, -0.36], [0.46, 0.12, 0.15]);
  p.shape(oval, '#5b4030', [0, 1.456, 0.065], [0.39, 0.15, 0.15]);
  worker(p, [0, 1.48, -0.155], '#546978', '#48453e', 1.83, 0.29);

  for (const side of [-1, 1]) {
    const x = side * 0.39;
    const knee: Point = [x, 1.16, 0.12];
    const ankle: Point = [side * 0.405, 0.83, 0.04];
    p.segment(box, leather, [side * 0.22, 1.41, 0.04], [side * 0.373, 1.11, 0.04], 0.08, 0.041);
    p.segment(box, leather, [side * 0.373, 1.11, 0.04], [side * 0.42, 0.80, 0.07], 0.045, 0.03);
    p.segment(taper, '#4b4841', knee, [side * 0.115, 1.49, -0.13], 0.21);
    p.segment(taper, boots, ankle, [x, 1.18, 0.125], 0.13);
    p.shape(oval, boots, [side * 0.405, 0.818, 0.116], [0.158, 0.125, 0.266]);
    p.curve(iron, [[side * 0.409, 0.857, 0.072], [side * 0.492, 0.782, 0.078], [side * 0.48, 0.756, 0.087],
      [side * 0.331, 0.756, 0.087], [side * 0.323, 0.787, 0.068], [side * 0.409, 0.857, 0.072]], 0.012, 10);
  }
}

function hitchedCart(p: Parts): void {
  horse(p, { body: '#b48757', neck: '#ae8052', mane: '#47372b', muzzle: '#765940' });
  p.shape(collar, leather, [0, 1.145, 0.72], [0.295, 0.397, 0.33], -0.30);
  p.curve(wood, [[-0.365, 0.94, 0.75], [-0.31, 1.37, 0.73], [0, 1.65, 0.69],
    [0.31, 1.37, 0.73], [0.365, 0.94, 0.75]], 0.037, 10);
  p.shape(oval, leather, [0, 1.342, -0.18], [0.58, 0.11, 0.23]);

  // Two axles under a plank bed. The wheel centres follow the local ground under each tyre.
  const deckY = 0.617;
  const frontZ = -1.48, rearZ = -3.91, deckZ = (frontZ + rearZ) / 2;
  const wheelR = 0.33, track = 0.79;
  for (const z of [-3.48, -1.91]) {
    const hubs = [-track, track].map(x => {
      const y = p.floor(x, z) + wheelR - 0.009;
      const outside = Math.sign(x);
      p.shape(round, '#343432', [x, y, z], [wheelR * 2, 0.17, wheelR * 2], 0, 0, Math.PI / 2);
      p.shape(round, '#655e54', [x + outside * 0.073, y, z], [0.445, 0.04, 0.445], 0, 0, Math.PI / 2);
      p.shape(round, '#939084', [x + outside * 0.101, y, z], [0.185, 0.046, 0.185], 0, 0, Math.PI / 2);
      p.shape(box, darkWood, [x * 0.64, (y + deckY) / 2, z], [0.13, deckY - y, 0.22]);
      return [x, y, z] as Point;
    });
    p.segment(round, '#4a4843', hubs[0], hubs[1], 0.095);
  }
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 0.219;
    p.shape(box, i % 2 ? wood : '#9c805e', [x, deckY - 0.039, deckZ], [0.214, 0.078, frontZ - rearZ]);
  }

  for (const side of [-1, 1]) {
    p.shape(box, darkWood, [side * 0.49, 0.505, deckZ], [0.115, 0.13, 2.30]);
    p.shape(box, darkWood, [side * 0.375, 0.81, -2.24], [0.12, 0.41, 0.19]);
    const shaftEnd: Point = [side * 0.37, 0.936, 0.75];
    p.segment(box, wood, [side * 0.48, 0.49, -1.98], shaftEnd, 0.082);
    p.shape(oval, leather, shaftEnd, [0.108, 0.12, 0.11]);
    p.segment(box, leather, [side * 0.305, 1.34, -0.19], [side * 0.404, 0.75, -0.19], 0.044);
    p.segment(taper, '#525246', [side * 0.17, 0.96, -1.85], [side * 0.125, 1.058, -2.23], 0.181);
    p.segment(taper, boots, [side * 0.168, deckY + 0.054, -1.80], [side * 0.17, 0.97, -1.85], 0.124);
    p.shape(oval, boots, [side * 0.168, deckY + 0.058, -1.731], [0.15, 0.125, 0.244]);
  }
  p.shape(box, wood, [0, 0.997, -2.24], [0.93, 0.084, 0.36]);
  worker(p, [0, 1.072, -2.235], '#646c4c', '#524438', 1.43, -1.766);

  for (const [x, y, z, length, angle] of [
    [-0.27, 0.72, -3.23, 1.01, -0.08],
    [-0.027, 0.72, -3.25, 0.98, 0.12],
    [0.217, 0.72, -3.22, 1.10, -0.14],
    [0.025, 0.89, -3.24, 0.89, -0.16],
  ]) {
    p.shape(round, '#5f4c36', [x, y, z], [0.235, length, 0.235], Math.PI / 2, angle);
    const endZ = Math.cos(angle) * length / 2, endX = Math.sin(angle) * length / 2;
    for (const side of [-1, 1]) {
      p.shape(round, '#bd9a6f', [x + side * endX, y, z + side * endZ], [0.198, 0.016, 0.198], Math.PI / 2, angle);
    }
  }
  const chockZ = -3.85;
  p.shape(box, darkWood, [-track, p.floor(-track, chockZ) + 0.052, chockZ], [0.20, 0.16, 0.22], 0.27);
}

/** Add the returned group to World.group. Each roadside vignette bakes down to one culled mesh. */
export function buildHorseScenes(ground: Ground): THREE.Group {
  const scenes = new THREE.Group();
  scenes.name = 'horse-scenes';

  // Meadow before the village, well clear of the cattle crossing inside Sosnovka.
  const rider = new Parts(ground, ground.marks.sosStart - 40, 19, 0.60);
  mountedRider(rider);
  scenes.add(rider.build('sosnovka-rider'));

  // The open side of the outer yard, angled to show both horse and bed on approach.
  const cart = new Parts(ground, ground.marks.zarStart + 10, 15, 0.60);
  hitchedCart(cart);
  scenes.add(cart.build('zarechye-horse-cart'));
  return scenes;
}
