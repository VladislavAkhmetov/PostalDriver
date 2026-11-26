import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { smoothstep } from '../core/math';
import type { Ground, Road } from './Ground';
import type { Collider } from './Props';
import type { Actor } from './Traffic';
import { Errand, FirewoodDriver, makeFirewood, makeHayMeadow, showFirewood, type Firewood } from './HorseErrands';

const STRIDE_SECONDS = 1.2;
const STRIDE_METERS = 1.35 * STRIDE_SECONDS;
const LOAD_DISTANCE = 155;
const DRAW_DISTANCE = 105;
const OFF_MAP = 1e9;
const TURN_SAMPLE = 2;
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
  walk: THREE.AnimationAction;
  stand: THREE.AnimationAction;
  driverMixer?: THREE.AnimationMixer;
  driverWork?: FirewoodDriver;
  wheels: Wheel[];
  reins: Rein[];
}

interface Horse {
  kind: HorseKind;
  root: THREE.Group;
  path: THREE.CatmullRomCurve3;
  length: number;
  speed: number;
  distance: number;
  progress: number;
  turn: number;
  turns: number[];
  yaw: number;
  errand: Errand;
  time: number;
  firewood?: Firewood;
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
function appendRoad(points: THREE.Vector3[], road: Road, from: number, to: number, lane: (s: number) => number, step = 5): void {
  const count = Math.max(1, Math.ceil(Math.abs(to - from) / step));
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

function riderRoute(ground: Ground) {
  const road = ground.main;
  const { sosStart, sosEnd, sosStop } = ground.marks;
  const points: THREE.Vector3[] = [];
  const start = sosStart - 99, end = sosEnd + 104, home = sosStop - 17;
  const lane = ground.sideRoads.find(road => road.id === 'village-lane')!;
  const nearLane = 12, farLane = lane.length - 16;
  const meadow = lane.length - 190;
  const mainLane = (s: number) => {
    const atHome = 1 - smoothstep(3, 17, Math.abs(s - home));
    return THREE.MathUtils.lerp(1.25, 1.85, smoothstep(0, 29, Math.min(s - start, end - s))) + 2.7 * atHome;
  };
  const backLane = (s: number) => {
    const byLaneSign = 1 - smoothstep(3, 13, Math.abs(s - (lane.length - 31)));
    const atMeadow = 1 - smoothstep(2, 15, Math.abs(s - meadow));
    return THREE.MathUtils.lerp(0.6, -0.7, smoothstep(0, 22, Math.min(s - nearLane, farLane - s))) + 0.8 * byLaneSign + 4.4 * atMeadow;
  };
  const mainPoint = (s: number) => roadPoint(road, s, mainLane(s));
  const lanePoint = (s: number) => roadPoint(lane, s, backLane(s));
  appendRoad(points, road, home, end, mainLane);
  // Curve across the broad mouths of the garden lane and return behind the houses.
  joinRoads(points, mainPoint(end), lanePoint(farLane), mainPoint(end + 1).sub(mainPoint(end)), lanePoint(farLane - 1).sub(lanePoint(farLane)), 4);
  appendRoad(points, lane, farLane, meadow, backLane);
  const stopIndex = points.length;
  appendRoad(points, lane, meadow, nearLane, backLane);
  joinRoads(points, lanePoint(nearLane), mainPoint(start), lanePoint(nearLane - 1).sub(lanePoint(nearLane)), mainPoint(start + 1).sub(mainPoint(start)), 5);
  appendRoad(points, road, start, home, mainLane);
  return { points, stopIndex };
}

function cartRoute(ground: Ground) {
  const road = ground.main;
  const { zarStart } = ground.marks;
  const points: THREE.Vector3[] = [];
  // Opposite verges on the open approach, short of the yards and the bog.
  // The bulb near zarStart+113 put an axle past the rendered shoulder.
  const start = zarStart - 52, end = zarStart - 6;
  const home = zarStart - 18, pickup = zarStart - 34;
  const radius = 4.35;
  const right = (s: number) => THREE.MathUtils.lerp(radius, 1.95, smoothstep(0, 20, Math.min(s - start, end - s)));
  const outboundLane = (s: number) => Math.max(right(s), 1.95 + 2.85 * (1 - smoothstep(3, 14, Math.abs(s - pickup))));
  const homeLane = (s: number) => -Math.max(right(s), 1.95 + 2.85 * (1 - smoothstep(3, 18, Math.abs(s - home))));
  const turn = (s: number, dir: 1 | -1) => {
    for (let i = 0; i < 18; i++) {
      const a = Math.PI * i / 18;
      points.push(roadPoint(road, s, dir * radius * Math.cos(a), dir * radius * Math.sin(a)));
    }
  };
  // Two-metre samples keep the closed spline from bulging past the shoulder edge.
  appendRoad(points, road, home, start, homeLane, 2);
  turn(start, -1);
  appendRoad(points, road, start, pickup, outboundLane, 2);
  const stopIndex = points.length;
  appendRoad(points, road, pickup, end, outboundLane, 2);
  turn(end, 1);
  appendRoad(points, road, end, home, homeLane, 2);
  return { points, stopIndex };
}

function requireNode(model: THREE.Object3D, name: string): THREE.Object3D {
  const node = model.getObjectByName(name);
  if (!node) throw new Error(`Missing horse attachment ${name}`);
  return node;
}

function playStride(asset: GLTF, name: string): [THREE.AnimationMixer, THREE.AnimationClip, THREE.AnimationAction] {
  const clip = asset.animations.find(clip => clip.name === name);
  if (!clip?.tracks.length) throw new Error(`Missing horse animation ${name}`);
  const first = Math.min(...clip.tracks.map(track => track.times[0]));
  const span = clip.duration - first;
  if (!(span > 0)) throw new Error(`Empty horse animation ${name}`);
  for (const track of clip.tracks) track.shift(-first).scale(STRIDE_SECONDS / span);
  clip.duration = STRIDE_SECONDS;
  const mixer = new THREE.AnimationMixer(asset.scene);
  return [mixer, clip, mixer.clipAction(clip).play()];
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
  const [mixer, clip, walk] = playStride(horse, 'Walk');
  const stance = clip.tracks.map(track => {
    const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(track.name);
    const bone = requireNode(model, nodeName);
    const value = bone[propertyName as 'position' | 'quaternion' | 'scale'];
    const rest = track.clone();
    rest.times = new Float32Array([0]);
    rest.values = new Float32Array(value.toArray());
    return rest;
  });
  const stand = mixer.clipAction(new THREE.AnimationClip('Stand', STRIDE_SECONDS, stance)).setEffectiveWeight(0).play();
  mixer.update(0);
  model.updateMatrixWorld(true);
  const wheels = collectWheels(model, clip);
  const reins: Rein[] = [];
  let driverMixer: THREE.AnimationMixer | undefined;
  let driverWork: FirewoodDriver | undefined;
  if (driver) {
    if (wheels.length !== 4) throw new Error('Expected four rolling cart wheels');
    const seat = requireNode(model, 'DriverSeat');
    const ends = ['L', 'R'].map(side => ({
      hand: requireNode(driver.scene, `Hand${side}`),
      bit: requireNode(model, `Bit${side}`),
      side,
    }));
    [driverMixer] = playStride(driver, 'DriverWalk');
    driverMixer.update(0);
    driverWork = new FirewoodDriver(driver.scene);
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
  return { model, mixer, walk, stand, driverMixer, driverWork, wheels, reins };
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
  private readonly supportSamples = new Float64Array(CART_CONTACTS.length * 2);
  private readonly behind = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly wheelRotation = new THREE.Quaternion();
  private readonly modelInverse = new THREE.Matrix4();
  private readonly reinCurve = new THREE.QuadraticBezierCurve3();
  private readonly scenery = new THREE.Group();
  private readonly sceneryColliders: Collider[] = [];
  private clock: number | undefined;
  private disposed = false;

  constructor(
    private readonly ground: Ground, private readonly colliders: Collider[], private readonly actors: Actor[],
    private readonly supportHeight: (x: number, z: number) => number = (x, z) => ground.height(x, z),
  ) {
    this.group.name = 'HorseTraffic';
    this.horses = [
      this.makeHorse('rider', 'SosnovkaRider', riderRoute(ground), 1.46, 0.36, 1.12),
      this.makeHorse('cart', 'ZarechyeCart', cartRoute(ground), 1.25, 0.79, 2.42),
    ];
    this.group.add(this.scenery);
    for (const horse of this.horses) {
      const home = horse.root.position.clone();
      const homeYaw = horse.yaw;
      horse.progress = horse.errand.outbound.to;
      this.place(horse);
      if (horse.kind === 'cart') {
        horse.firewood = makeFirewood(ground, horse.root.position, horse.yaw, home, homeYaw);
        this.scenery.add(horse.firewood.source.group, horse.firewood.home.group);
        for (const { collider } of [horse.firewood.source, horse.firewood.home]) {
          if (collider) this.sceneryColliders.push(collider);
        }
        showFirewood(horse.firewood, horse.errand.handlingAt(0));
      } else {
        this.scenery.add(makeHayMeadow(ground, horse.root.position, horse.yaw, this.sceneryColliders));
      }
      horse.progress = 0;
      this.place(horse);
    }
    this.colliders.push(...this.sceneryColliders);
  }

  private makeHorse(kind: HorseKind, name: string, route: { points: THREE.Vector3[]; stopIndex: number }, pace: number, hw: number, hl: number): Horse {
    const { points, stopIndex } = route;
    const path = new THREE.CatmullRomCurve3(points, true);
    path.arcLengthDivisions = points.length * 24;
    const length = path.getLength();
    const errand = new Errand(kind === 'cart', pace, path.getLengths()[stopIndex * 24], length);
    const root = new THREE.Group();
    root.name = name;
    root.rotation.order = 'YXZ';
    root.visible = false;
    this.group.add(root);
    const collider: Collider = { x: OFF_MAP, z: OFF_MAP, r: Math.hypot(hw, hl), hw, hd: hl, rot: 0, box: true, soft: true, vx: 0, vz: 0 };
    const actor: Actor = { x: OFF_MAP, z: OFF_MAP, vx: 0, vz: 0, yaw: 0, hw, hl };
    this.colliders.push(collider);
    this.actors.push(actor);
    const horse: Horse = { kind, root, path, length, speed: 0, distance: 0, progress: 0, turn: 0, turns: [], yaw: 0,
      errand, time: 0, collider, actor, pending: false, retry: 0 };
    // Precompute signed steering to make wheel spin identical on a seek and after continuous travel.
    let yaw = this.pathYaw(horse);
    let turn = 0;
    for (let metres = 0; metres < length + TURN_SAMPLE; metres += TURN_SAMPLE) {
      horse.progress = Math.min(metres, length);
      const next = this.pathYaw(horse);
      turn += this.angleBetween(yaw, next);
      horse.turns.push(turn);
      yaw = next;
    }
    horse.progress = 0;
    this.place(horse);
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
      if (horse.firewood) horse.rig.model.add(horse.firewood.aboard.group, horse.firewood.inHand);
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

  private pathYaw(horse: Horse, progress = horse.progress): number {
    // A short chord smooths the heading through the sampled route and across its seam.
    const offset = progress - horse.progress;
    const back = this.pathPoint(horse, offset + (horse.kind === 'cart' ? -1.45 : -0.55), this.behind);
    const front = this.pathPoint(horse, offset + 0.55, this.ahead);
    return Math.atan2(front.x - back.x, front.z - back.z);
  }

  private angleBetween(from: number, to: number): number {
    return Math.atan2(Math.sin(to - from), Math.cos(to - from));
  }

  private place(horse: Horse): void {
    const p = this.pathPoint(horse, 0, this.point);
    const sample = Math.min(Math.floor(horse.progress / TURN_SAMPLE), horse.turns.length - 1);
    horse.yaw = this.pathYaw(horse);
    horse.turn = horse.turns[sample] + this.angleBetween(this.pathYaw(horse, sample * TURN_SAMPLE), horse.yaw);
    horse.root.position.set(p.x, 0, p.z);
    horse.root.rotation.y = horse.yaw;
  }

  private groundRig(horse: Horse): void {
    const { position, rotation } = horse.root;
    const tx = Math.sin(horse.yaw), tz = Math.cos(horse.yaw);
    const groundAt = (lat: number, along: number) => this.supportHeight(
      position.x + tz * lat + tx * along, position.z - tx * lat + tz * along,
    );
    const contacts = horse.kind === 'cart' ? CART_CONTACTS : HOOF_CONTACTS;
    let sumY = 0, sumZ = 0, sumZZ = 0, sumZY = 0, sumXX = 0, sumXY = 0;
    let sample = 0;
    for (const [along, halfTrack] of contacts) {
      const left = groundAt(-halfTrack, along), right = groundAt(halfTrack, along);
      this.supportSamples[sample++] = left;
      this.supportSamples[sample++] = right;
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
    const crossSlope = sumXY / sumXX;
    // Center the extreme wheel and hoof offsets where the verge bends across the road.
    let low = Infinity, high = -Infinity;
    sample = 0;
    for (const [along, halfTrack] of contacts) {
      const left = this.supportSamples[sample++] - along * slope + halfTrack * crossSlope;
      const right = this.supportSamples[sample++] - along * slope - halfTrack * crossSlope;
      low = Math.min(low, left, right);
      high = Math.max(high, left, right);
    }
    position.y = (low + high) * .5 + Math.max(0, .014 - (high - low) * .5);
    rotation.x = -Math.atan(slope);
    rotation.z = Math.atan(sumXY / sumXX);
  }

  private sampleRig(horse: Horse, rig: Rig): void {
    const phase = (horse.distance % STRIDE_METERS) / STRIDE_METERS * STRIDE_SECONDS;
    const leg = horse.time < horse.errand.inbound.start ? horse.errand.outbound : horse.errand.inbound;
    const walking = smoothstep(0, .9, Math.min(horse.distance - leg.from, leg.to - horse.distance));
    rig.walk.setEffectiveWeight(walking);
    rig.stand.setEffectiveWeight(1 - walking);
    rig.mixer.setTime(phase);
    rig.driverWork?.restoreGait();
    rig.driverMixer?.setTime(phase);
    const working = horse.firewood && rig.driverWork
      ? rig.driverWork.pose(this.ground, rig.model, horse.firewood, horse.errand.handlingAt(horse.time)) : 0;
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
      // On the ground the driver has looped the lines over the seat-board.
      this.point.set(0.36, .927, -2.2);
      curve.v0.lerp(this.point, working);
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

  update(dt: number, cam: { x: number; z: number }, van: { x: number; z: number }, vanYaw: number, time = (this.clock ?? 0) + Math.max(0, dt)): void {
    if (this.disposed) return;
    if (!Number.isFinite(time)) time = this.clock ?? 0;
    const delta = time - (this.clock ?? time);
    const seek = this.clock === undefined || delta < 0 || (delta > 0 && (dt <= 0 || delta > Math.max(dt + .001, .075)));
    this.clock = time;
    for (const horse of this.horses) {
      const { root, actor, collider } = horse;
      if (seek) {
        horse.time = time;
        horse.speed = 0;
      } else if (delta > 0) {
        const moved = horse.errand.distanceAt(horse.time + delta) - horse.distance;
        const tx = Math.sin(horse.yaw), tz = Math.cos(horse.yaw);
        const dx = van.x - root.position.x, dz = van.z - root.position.z;
        const ahead = dx * tx + dz * tz;
        const across = Math.abs(dx * tz - dz * tx);
        const parallel = Math.abs(Math.cos(vanYaw - horse.yaw));
        const crosswise = Math.abs(Math.sin(vanYaw - horse.yaw));
        const vanWidth = parallel + 2.25 * crosswise;
        const stopAt = 1.45 + 2.25 * parallel + crosswise;
        const clearance = moved > 0 && ahead > 0 && across < actor.hw + vanWidth + 0.2
          ? smoothstep(stopAt, stopAt + 2, ahead) : 1;
        horse.time += delta * clearance;
        horse.speed = (horse.errand.distanceAt(horse.time) - horse.distance) / dt;
      }
      if (seek || delta > 0) {
        const distance = horse.errand.distanceAt(horse.time);
        if (distance !== horse.progress) {
          horse.distance = horse.progress = distance;
          this.place(horse);
        }
        if (horse.firewood) showFirewood(horse.firewood, horse.errand.handlingAt(horse.time));
      } else {
        horse.speed = 0;
      }
      if (dt > 0 && Number.isFinite(dt)) {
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
    disposeModels(this.scenery);
    for (const collider of this.sceneryColliders) {
      const index = this.colliders.indexOf(collider);
      if (index !== -1) this.colliders.splice(index, 1);
    }
    for (const horse of this.horses) if (!horse.rig && horse.firewood) disposeModels(horse.firewood.aboard.group);
    this.scenery.clear();
    this.scenery.removeFromParent();
  }
}
