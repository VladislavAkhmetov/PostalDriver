import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { smoothstep } from '../core/math';
import type { Ground, Road } from './Ground';
import type { Collider } from './Props';
import type { Actor } from './Traffic';

const STRIDE_SECONDS = 1.2;
const STRIDE_METERS = 1.35 * STRIDE_SECONDS;
const LOAD_DISTANCE = 155;
const DRAW_DISTANCE = 105;
const OFF_MAP = 1e9;
// Longitudinal midpoint and half track of stance pairs and the two cart axles.
const HOOF_CONTACTS = [[0.65, 0.24], [-0.65, 0.24]] as const;
const CART_CONTACTS = [...HOOF_CONTACTS, [-1.605, 0.69], [-2.907, 0.69]] as const;

type HorseKind = 'rider' | 'cart';
interface Wheel {
  node: THREE.Object3D;
  radius: number;
  rest: THREE.Quaternion;
  axle: THREE.Vector3;
}
interface Rein {
  hand: THREE.Object3D;
  bit: THREE.Object3D;
  line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
}
interface Rig {
  model: THREE.Group;
  mixer: THREE.AnimationMixer;
  driverMixer?: THREE.AnimationMixer;
  wheels: Wheel[];
  reins: Rein[];
}

interface Horse {
  kind: HorseKind;
  root: THREE.Group;
  path: THREE.CatmullRomCurve3;
  length: number;
  speed: number;
  pace: number;
  distance: number;
  progress: number;
  turn: number;
  yaw: number;
  collider: Collider;
  actor: Actor;
  rig?: Rig;
  pending: boolean;
  retry: number;
}

function roadPoint(road: Road, s: number, lat: number, along = 0): THREE.Vector3 {
  const f = road.frame(s);
  return new THREE.Vector3(f.x + f.rx * lat + f.tx * along, 0, f.z + f.rz * lat + f.tz * along);
}

/** Each part includes its start and meets the next part at its end. */
function appendRoad(points: THREE.Vector3[], road: Road, from: number, to: number, lane: (s: number) => number): void {
  const count = Math.ceil(Math.abs(to - from) / 5);
  for (let i = 0; i < count; i++) {
    const s = THREE.MathUtils.lerp(from, to, i / count);
    points.push(roadPoint(road, s, lane(s)));
  }
}

function joinRoads(points: THREE.Vector3[], start: THREE.Vector3, end: THREE.Vector3, out: THREE.Vector3, into: THREE.Vector3, handle: number): void {
  const bend = new THREE.CubicBezierCurve3(
    start, start.clone().addScaledVector(out.normalize(), handle),
    end.clone().addScaledVector(into.normalize(), -handle), end,
  );
  points.push(...bend.getSpacedPoints(12).slice(0, -1));
}

function riderRoute(ground: Ground): THREE.Vector3[] {
  const road = ground.main;
  const { sosStart, sosEnd, sosStop } = ground.marks;
  const points: THREE.Vector3[] = [];
  const start = sosStart - 99, end = sosEnd + 104, first = sosStop - 16;
  const lane = ground.sideRoads.find(road => road.id === 'village-lane')!;
  const nearLane = 12, farLane = lane.length - 16;
  const mainLane = (s: number) => {
    const atForestryTurn = 1 - smoothstep(2, 10, Math.abs(s - (sosEnd + 90)));
    return THREE.MathUtils.lerp(1.25, 1.85, smoothstep(0, 29, Math.min(s - start, end - s))) - 1.15 * atForestryTurn;
  };
  const backLane = (s: number) => {
    const byLaneSign = 1 - smoothstep(3, 13, Math.abs(s - (lane.length - 31)));
    return THREE.MathUtils.lerp(0.6, -0.7, smoothstep(0, 22, Math.min(s - nearLane, farLane - s))) + 0.8 * byLaneSign;
  };
  const mainPoint = (s: number) => roadPoint(road, s, mainLane(s));
  const lanePoint = (s: number) => roadPoint(lane, s, backLane(s));
  appendRoad(points, road, first, end, mainLane);
  // Curve across the broad mouths of the garden lane and return behind the houses.
  joinRoads(points, mainPoint(end), lanePoint(farLane), mainPoint(end + 1).sub(mainPoint(end)), lanePoint(farLane - 1).sub(lanePoint(farLane)), 4);
  appendRoad(points, lane, farLane, nearLane, backLane);
  joinRoads(points, lanePoint(nearLane), mainPoint(start), lanePoint(nearLane - 1).sub(lanePoint(nearLane)), mainPoint(start + 1).sub(mainPoint(start)), 5);
  appendRoad(points, road, start, first, mainLane);
  return points;
}

function cartRoute(ground: Ground): THREE.Vector3[] {
  const road = ground.main;
  const { zarStart, zarStop } = ground.marks;
  const points: THREE.Vector3[] = [];
  const start = zarStart - 35, end = road.length - 6, first = zarStop - 15;
  const radius = 4.35;
  const right = (s: number) => THREE.MathUtils.lerp(radius, 1.95, smoothstep(0, 20, Math.min(s - start, end - s)));
  const turn = (s: number, dir: 1 | -1) => {
    for (let i = 0; i < 12; i++) {
      const a = Math.PI * i / 12;
      points.push(roadPoint(road, s, dir * radius * Math.cos(a), dir * radius * Math.sin(a)));
    }
  };
  // The two ends widen into the verge, leaving room for a continuous forward turn.
  appendRoad(points, road, first, end, right);
  turn(end, 1);
  appendRoad(points, road, end, start, s => -right(s));
  turn(start, -1);
  appendRoad(points, road, start, first, right);
  return points;
}

function requireNode(model: THREE.Object3D, name: string): THREE.Object3D {
  const node = model.getObjectByName(name);
  if (!node) throw new Error(`Missing horse attachment ${name}`);
  return node;
}

function playStride(asset: GLTF, name: string): [THREE.AnimationMixer, THREE.AnimationClip] {
  const clip = asset.animations.find(clip => clip.name === name);
  if (!clip?.tracks.length) throw new Error(`Missing horse animation ${name}`);
  const first = Math.min(...clip.tracks.map(track => track.times[0]));
  const span = clip.duration - first;
  if (!(span > 0)) throw new Error(`Empty horse animation ${name}`);
  for (const track of clip.tracks) track.shift(-first).scale(STRIDE_SECONDS / span);
  clip.duration = STRIDE_SECONDS;
  const mixer = new THREE.AnimationMixer(asset.scene);
  mixer.clipAction(clip).play();
  mixer.update(0);
  return [mixer, clip];
}

function collectWheels(model: THREE.Group, clip: THREE.AnimationClip): Wheel[] {
  const animated = new Set(clip.tracks.map(track => THREE.PropertyBinding.parseTrackName(track.name).nodeName));
  const wheels: Wheel[] = [];
  model.traverse(node => {
    const radius: unknown = node.userData.radius;
    if (!node.name.startsWith('Wheel_') || typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0 || animated.has(node.name)) return;
    const restParent = node.parent!.getWorldQuaternion(new THREE.Quaternion());
    const axle = new THREE.Vector3(1, 0, 0).applyQuaternion(restParent.invert());
    wheels.push({ node, radius, rest: node.quaternion.clone(), axle });
  });
  return wheels;
}

function fitRig(horse: GLTF, driver?: GLTF): Rig {
  const model = horse.scene;
  // Bind the horse before adding a second skeleton with potentially matching bone names.
  const [mixer, clip] = playStride(horse, 'Walk');
  model.updateMatrixWorld(true);
  const wheels = collectWheels(model, clip);
  const reins: Rein[] = [];
  let driverMixer: THREE.AnimationMixer | undefined;
  if (driver) {
    if (wheels.length !== 4) throw new Error('Expected four rolling cart wheels');
    const seat = requireNode(model, 'DriverSeat');
    const ends = ['L', 'R'].map(side => ({
      hand: requireNode(driver.scene, `Hand${side}`),
      bit: requireNode(model, `Bit${side}`),
      side,
    }));
    [driverMixer] = playStride(driver, 'DriverWalk');
    seat.add(driver.scene);
    const material = new THREE.LineBasicMaterial({ color: 0x4c3325 });
    for (const { hand, bit, side } of ends) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3).setUsage(THREE.DynamicDrawUsage));
      const line = new THREE.Line(geometry, material);
      line.name = `Rein${side}`;
      line.frustumCulled = false;
      model.add(line);
      reins.push({ hand, bit, line });
    }
  }
  model.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (material instanceof THREE.MeshStandardMaterial) material.metalness = 0;
    }
    node.castShadow = true;
    node.receiveShadow = true;
    // The enclosing route actor handles distance culling for all moving bones.
    if (node instanceof THREE.SkinnedMesh) node.frustumCulled = false;
  });
  return { model, mixer, driverMixer, wheels, reins };
}

function disposeModels(...models: THREE.Group[]): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const images = new Set<ImageBitmap>();
  for (const model of models) model.traverse(node => {
    if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose();
    if (node instanceof THREE.Mesh || node instanceof THREE.Line) {
      geometries.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        materials.add(material);
      }
    }
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) images.add(texture.image);
    texture.dispose();
  }
  for (const image of images) image.close();
  for (const geometry of geometries) geometry.dispose();
}

export class HorseTraffic {
  readonly group = new THREE.Group();
  private readonly horses: Horse[];
  private readonly loader = new GLTFLoader();
  private readonly point = new THREE.Vector3();
  private readonly behind = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly wheelRotation = new THREE.Quaternion();
  private readonly modelInverse = new THREE.Matrix4();
  private readonly reinCurve = new THREE.QuadraticBezierCurve3();
  private disposed = false;

  constructor(
    ground: Ground, private readonly colliders: Collider[], private readonly actors: Actor[],
    private readonly supportHeight: (x: number, z: number) => number = (x, z) => ground.height(x, z),
  ) {
    this.group.name = 'HorseTraffic';
    this.horses = [
      this.makeHorse('rider', 'SosnovkaRider', riderRoute(ground), 1.46, 0.36, 1.12),
      this.makeHorse('cart', 'ZarechyeCart', cartRoute(ground), 1.25, 0.79, 2.42),
    ];
  }

  private makeHorse(kind: HorseKind, name: string, points: THREE.Vector3[], pace: number, hw: number, hl: number): Horse {
    const path = new THREE.CatmullRomCurve3(points, true);
    path.arcLengthDivisions = points.length * 24;
    const length = path.getLength();
    const root = new THREE.Group();
    root.name = name;
    root.rotation.order = 'YXZ';
    root.visible = false;
    this.group.add(root);
    const collider: Collider = { x: OFF_MAP, z: OFF_MAP, r: Math.hypot(hw, hl), hw, hd: hl, rot: 0, box: true, soft: true, vx: 0, vz: 0 };
    const actor: Actor = { x: OFF_MAP, z: OFF_MAP, vx: 0, vz: 0, yaw: 0, hw, hl };
    this.colliders.push(collider);
    this.actors.push(actor);
    const horse: Horse = { kind, root, path, length, pace, speed: pace, distance: 0, progress: 0, turn: 0, yaw: 0, collider, actor, pending: false, retry: 0 };
    this.place(horse);
    horse.turn = 0;
    return horse;
  }

  private async load(horse: Horse): Promise<void> {
    horse.pending = true;
    const names = horse.kind === 'cart' ? ['cart', 'driver'] : ['rider'];
    const results = await Promise.allSettled(names.map(name => this.loader.loadAsync(`${import.meta.env.BASE_URL}horses/${name}.glb`)));
    const assets = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    try {
      if (this.disposed) {
        disposeModels(...assets.map(asset => asset.scene));
        return;
      }
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      horse.rig = fitRig(assets[0], assets[1]);
      horse.root.add(horse.rig.model);
    } catch (error) {
      // If either cart file fails, discard the other before the next attempt.
      disposeModels(...assets.map(asset => asset.scene).filter(model => !model.parent));
      horse.retry = 15;
      console.warn(`Could not load horse traffic: ${horse.kind}`, error);
    } finally {
      horse.pending = false;
    }
  }

  private pathPoint(horse: Horse, offset: number, target: THREE.Vector3): THREE.Vector3 {
    return horse.path.getPointAt(THREE.MathUtils.euclideanModulo(horse.progress + offset, horse.length) / horse.length, target);
  }

  private place(horse: Horse): void {
    const p = this.pathPoint(horse, 0, this.point);
    // A short chord smooths the heading through the sampled route and across its seam.
    const back = this.pathPoint(horse, horse.kind === 'cart' ? -1.45 : -0.55, this.behind);
    const front = this.pathPoint(horse, 0.55, this.ahead);
    const yaw = Math.atan2(front.x - back.x, front.z - back.z);
    horse.turn += Math.atan2(Math.sin(yaw - horse.yaw), Math.cos(yaw - horse.yaw));
    horse.yaw = yaw;
    horse.root.position.set(p.x, 0, p.z);
    horse.root.rotation.y = yaw;
  }

  private groundRig(horse: Horse): void {
    const { position, rotation } = horse.root;
    const tx = Math.sin(horse.yaw), tz = Math.cos(horse.yaw);
    const groundAt = (lat: number, along: number) => this.supportHeight(
      position.x + tz * lat + tx * along, position.z - tx * lat + tz * along,
    );
    const contacts = horse.kind === 'cart' ? CART_CONTACTS : HOOF_CONTACTS;
    let sumY = 0, sumZ = 0, sumZZ = 0, sumZY = 0, sumXX = 0, sumXY = 0;
    for (const [along, halfTrack] of contacts) {
      const left = groundAt(-halfTrack, along), right = groundAt(halfTrack, along);
      const center = (left + right) / 2;
      sumY += center;
      sumZ += along;
      sumZZ += along * along;
      sumZY += along * center;
      sumXX += 2 * halfTrack * halfTrack;
      sumXY += halfTrack * (right - left);
    }
    // Fit one plane through the support points so all wheels and hooves influence the pose.
    const n = contacts.length;
    const slope = (n * sumZY - sumZ * sumY) / (n * sumZZ - sumZ * sumZ);
    position.y = (sumY - sumZ * slope) / n + 0.014;
    rotation.x = -Math.atan(slope);
    rotation.z = Math.atan(sumXY / sumXX);
  }

  private sampleRig(horse: Horse, rig: Rig): void {
    const phase = (horse.distance % STRIDE_METERS) / STRIDE_METERS * STRIDE_SECONDS;
    rig.mixer.setTime(phase);
    rig.driverMixer?.setTime(phase);
    for (const { node, radius, axle, rest } of rig.wheels) {
      // Inside wheels travel less on bends. Positive spin around X rolls toward +Z.
      const travel = horse.distance - node.position.x * horse.turn;
      this.wheelRotation.setFromAxisAngle(axle, (travel / radius) % (2 * Math.PI));
      node.quaternion.multiplyQuaternions(this.wheelRotation, rest);
    }
    if (!rig.reins.length) return;
    horse.root.updateMatrixWorld(true);
    const local = this.modelInverse.copy(rig.model.matrixWorld).invert();
    const curve = this.reinCurve;
    for (const { hand, bit, line } of rig.reins) {
      curve.v0.setFromMatrixPosition(hand.matrixWorld).applyMatrix4(local);
      curve.v2.setFromMatrixPosition(bit.matrixWorld).applyMatrix4(local);
      curve.v1.addVectors(curve.v0, curve.v2).multiplyScalar(.5);
      curve.v1.y -= Math.min(.23, curve.v0.distanceTo(curve.v2) * .13);
      const positions = line.geometry.attributes.position;
      for (let i = 0; i < positions.count; i++) {
        const p = curve.getPoint(i / (positions.count - 1), this.point);
        positions.setXYZ(i, p.x, p.y, p.z);
      }
      positions.needsUpdate = true;
    }
  }

  update(dt: number, cam: { x: number; z: number }, van: { x: number; z: number }, vanYaw: number): void {
    if (this.disposed) return;
    for (const horse of this.horses) {
      const { root, actor, collider } = horse;
      if (dt > 0 && Number.isFinite(dt)) {
        const tx = Math.sin(horse.yaw), tz = Math.cos(horse.yaw);
        const dx = van.x - root.position.x, dz = van.z - root.position.z;
        const ahead = dx * tx + dz * tz;
        const across = Math.abs(dx * tz - dz * tx);
        const parallel = Math.abs(Math.cos(vanYaw - horse.yaw));
        const crosswise = Math.abs(Math.sin(vanYaw - horse.yaw));
        const vanWidth = parallel + 2.25 * crosswise;
        const stopAt = 1.45 + 2.25 * parallel + crosswise;
        const target = horse.rig && ahead > 0 && across < actor.hw + vanWidth + 0.2
          ? horse.pace * smoothstep(stopAt, stopAt + 2, ahead) : horse.pace;
        horse.speed = Math.min(target, horse.speed + 0.65 * dt);
        const step = dt * horse.speed;
        horse.distance += step;
        horse.progress = (horse.progress + step) % horse.length;
        this.place(horse);
        horse.retry = Math.max(0, horse.retry - dt);
      }
      const distance = Math.hypot(root.position.x - cam.x, root.position.z - cam.z);
      if (distance < LOAD_DISTANCE && !horse.rig && !horse.pending && horse.retry === 0) void this.load(horse);
      const visible = root.visible = distance < DRAW_DISTANCE && !!horse.rig;
      if (visible && horse.rig) {
        this.groundRig(horse);
        this.sampleRig(horse, horse.rig);
      }
      if (visible) {
        // The cart root is under the horse. Centre the traffic and collision footprint on the whole team.
        const offset = horse.kind === 'cart' ? -0.95 : 0;
        const tx = Math.sin(horse.yaw), tz = Math.cos(horse.yaw);
        actor.x = collider.x = root.position.x + tx * offset;
        actor.z = collider.z = root.position.z + tz * offset;
        actor.yaw = collider.rot = horse.yaw;
        actor.vx = collider.vx = tx * horse.speed;
        actor.vz = collider.vz = tz * horse.speed;
      } else {
        actor.x = collider.x = OFF_MAP;
        actor.z = collider.z = OFF_MAP;
        actor.vx = actor.vz = collider.vx = collider.vz = 0;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    for (const { root, rig, actor, collider } of this.horses) {
      const col = this.colliders.indexOf(collider), motor = this.actors.indexOf(actor);
      if (col !== -1) this.colliders.splice(col, 1);
      if (motor !== -1) this.actors.splice(motor, 1);
      if (rig) {
        rig.mixer.uncacheRoot(rig.model);
        if (rig.driverMixer) rig.driverMixer.uncacheRoot(rig.driverMixer.getRoot());
        disposeModels(rig.model);
      }
      root.clear();
    }
  }
}
