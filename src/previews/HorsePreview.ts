/// <reference types="vite/client" />

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

type ModelName = 'rider' | 'cart';
type LoadStatus = 'loading' | 'ready' | 'error';

const WALK_SECONDS = 1.2;
const METERS_PER_SECOND = 1.35;
const GROUND_TILE_METERS = 12;
const MODEL_LABELS = { rider: 'Всадник', cart: 'Телега с возничим' };
const VIEW_DIRECTIONS = {
  side: new THREE.Vector3(1, .12, 0),
  three: new THREE.Vector3(1.5, .33, .79),
  front: new THREE.Vector3(0, .12, 1),
  forelegs: new THREE.Vector3(-1, .035, .105),
  driver: new THREE.Vector3(.12, .205, -1),
};
type View = keyof typeof VIEW_DIRECTIONS;

interface Rig {
  model: THREE.Group;
  mixer: THREE.AnimationMixer;
  action: THREE.AnimationAction;
  driverMixer: THREE.AnimationMixer | null;
  bounds: THREE.Box3;
  reins: Rein[];
  wheels: RollingWheel[];
}

interface RollingWheel {
  node: THREE.Object3D;
  radius: number;
  rest: THREE.Quaternion;
  axle: THREE.Vector3;
}

interface HorsePreviewAPI {
  readonly ready: boolean;
  readonly status: LoadStatus;
  readonly error: string | null;
  readonly modelName: ModelName;
  readonly model: THREE.Group | null;
  readonly mixer: THREE.AnimationMixer | null;
  readonly action: THREE.AnimationAction | null;
  readonly camera: THREE.PerspectiveCamera;
  readonly phase: number;
  readonly distance: number;
  readonly paused: boolean;
  readonly speed: number;
  readonly view: View;
  setModel(name: ModelName): Promise<boolean>;
  setPhase(phase: number): void;
  setView(view: View): void;
  setPaused(paused: boolean): void;
  setSpeed(speed: number): void;
}

declare global {
  interface Window { horsePreview: HorsePreviewAPI }
}

const stage = document.querySelector<HTMLElement>('#stage')!;
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const statusLabel = document.querySelector<HTMLElement>('#status')!;
const retryButton = document.querySelector<HTMLButtonElement>('#retry')!;
const pauseButton = document.querySelector<HTMLButtonElement>('#pause')!;
const speedInput = document.querySelector<HTMLSelectElement>('#speed')!;
const phaseInput = document.querySelector<HTMLInputElement>('#phase')!;
const phaseLabel = document.querySelector<HTMLOutputElement>('#phase-label')!;
const modelButtons = document.querySelectorAll<HTMLButtonElement>('[data-model]');
const viewButtons = document.querySelectorAll<HTMLButtonElement>('[data-view]');
const driverViewButton = document.querySelector<HTMLButtonElement>('[data-view="driver"]')!;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#c0d2db');
scene.fog = new THREE.FogExp2('#b9ccd4', .032);
scene.add(new THREE.HemisphereLight('#d7eafa', '#b39a6e', 1.65));
const sun = new THREE.DirectionalLight('#fff2d8', 2.5);
sun.position.set(5, 9, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: .5, far: 24 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.normalBias = .012;
sun.shadow.bias = -.00012;
scene.add(sun);
const fill = new THREE.DirectionalLight('#e3efff', 1.8);
fill.position.set(-4, 3, 2);
scene.add(fill);

const camera = new THREE.PerspectiveCamera(36, 1, .05, 180);
const orbit = new OrbitControls(camera, canvas);
orbit.enablePan = false;
orbit.maxPolarAngle = Math.PI / 2 - .02;

function makeGround(): THREE.CanvasTexture {
  const tile = document.createElement('canvas');
  const width = tile.width = 1024;
  const height = tile.height = 768;
  const ctx = tile.getContext('2d')!;
  const colors = ctx.createLinearGradient(0, 0, width, 0);
  const bands: [number, string][] = [
    [0, '#849662'], [.15, '#849662'], [.24, '#9a9a64'], [.29, '#b19d78'],
    [.40, '#b4a182'], [.46, '#bfad89'], [.54, '#bfad89'], [.60, '#b4a182'],
    [.71, '#b19d78'], [.76, '#9a9a64'], [.85, '#849662'], [1, '#849662'],
  ];
  for (const [offset, color] of bands) colors.addColorStop(offset, color);
  ctx.fillStyle = colors;
  ctx.fillRect(0, 0, width, height);

  let seed = 19;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const specks = ['#68553a', '#ede0b7', '#897b54', '#576c43'];
  for (let i = 0; i < 43000; i++) {
    const x = random() * width;
    const y = random() * height;
    const grass = x < width * .26 || x > width * .74;
    const w = .8 + random() * (grass ? 3 : 5);
    const h = .8 + random() * (grass ? 5 : 2.5);
    ctx.fillStyle = specks[Math.floor(random() * (grass ? 4 : 3))];
    ctx.globalAlpha = .07 + random() * (grass ? .34 : .27);
    ctx.fillRect(x, y, w, h);
    if (y + h > height) ctx.fillRect(x, y - height, w, h);
  }

  // Groups of stones along both shoulders give a 2 m reference on the track.
  for (let meter = 1; meter < GROUND_TILE_METERS; meter += 2) {
    const row = meter / GROUND_TILE_METERS * height;
    for (const shoulder of [.29, .71]) {
      for (let i = 0; i < 4; i++) {
        const x = shoulder * width + (random() - .5) * 20;
        const y = row + (random() - .5) * 14;
        const radius = 2 + random() * 3;
        ctx.globalAlpha = .8;
        ctx.fillStyle = '#81765a';
        ctx.beginPath();
        ctx.ellipse(x, y + 1.3, radius + 1, radius * .6, .2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#d8c8a4';
        ctx.beginPath();
        ctx.ellipse(x - .8, y, radius, radius * .6, .2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const texture = new THREE.CanvasTexture(tile);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.y = 12;
  return texture;
}

const groundMap = makeGround();
const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 12 * GROUND_TILE_METERS),
  new THREE.MeshStandardMaterial({ map: groundMap, roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const field = new THREE.Mesh(new THREE.PlaneGeometry(240, 240),
  new THREE.MeshStandardMaterial({ color: '#849662', roughness: 1 }));
field.rotation.x = -Math.PI / 2;
field.position.y = -.012;
field.receiveShadow = true;
scene.add(field);

const reinMaterial = new THREE.MeshStandardMaterial({ color: '#4c3325', roughness: .9 });

class Rein {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry>;
  private readonly segments = 20;
  private readonly sides = 6;
  private readonly positions = new THREE.BufferAttribute(new Float32Array((this.segments + 1) * this.sides * 3), 3);
  private readonly normals = this.positions.clone();
  private readonly curve = new THREE.QuadraticBezierCurve3();
  private readonly center = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly binormal = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(private readonly hand: THREE.Object3D, private readonly bit: THREE.Object3D) {
    const indices: number[] = [];
    for (let ring = 0; ring < this.segments; ring++) {
      for (let side = 0; side < this.sides; side++) {
        const a = ring * this.sides + side;
        const b = ring * this.sides + (side + 1) % this.sides;
        indices.push(a, b, a + this.sides, b, b + this.sides, a + this.sides);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.positions.setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('normal', this.normals.setUsage(THREE.DynamicDrawUsage));
    geometry.setIndex(indices);
    this.mesh = new THREE.Mesh(geometry, reinMaterial);
    this.mesh.frustumCulled = false;
  }

  update(): void {
    const { v0, v1, v2 } = this.curve;
    v0.setFromMatrixPosition(this.hand.matrixWorld);
    v2.setFromMatrixPosition(this.bit.matrixWorld);
    v1.addVectors(v0, v2).multiplyScalar(.5);
    v1.y -= Math.min(.23, v0.distanceTo(v2) * .13);

    for (let ring = 0; ring <= this.segments; ring++) {
      const t = ring / this.segments;
      this.curve.getPoint(t, this.center);
      this.tangent.subVectors(v1, v0).multiplyScalar(1 - t).addScaledVector(this.binormal.subVectors(v2, v1), t).normalize();
      // Pick a stable cross-section even for steeply angled reins.
      if (Math.abs(this.tangent.y) < .95) this.normal.crossVectors(this.up, this.tangent).normalize();
      else this.normal.set(0, 0, 1).cross(this.tangent).normalize();
      this.binormal.crossVectors(this.tangent, this.normal);
      for (let side = 0; side < this.sides; side++) {
        const angle = side / this.sides * Math.PI * 2;
        const a = Math.cos(angle);
        const b = Math.sin(angle);
        const nx = this.normal.x * a + this.binormal.x * b;
        const ny = this.normal.y * a + this.binormal.y * b;
        const nz = this.normal.z * a + this.binormal.z * b;
        const index = ring * this.sides + side;
        this.positions.setXYZ(index, this.center.x + nx * .006, this.center.y + ny * .006, this.center.z + nz * .006);
        this.normals.setXYZ(index, nx, ny, nz);
      }
    }
    this.positions.needsUpdate = true;
    this.normals.needsUpdate = true;
  }
}

const loader = new GLTFLoader();

async function loadAsset(name: ModelName | 'driver') {
  try {
    return await loader.loadAsync(`${import.meta.env.BASE_URL}horses/${name}.glb`);
  } catch (cause) {
    console.error(`horses/${name}.glb`, cause);
    throw new Error(`Не удалось загрузить ${name}.glb`);
  }
}

function attachment(model: THREE.Object3D, name: string): THREE.Object3D {
  const node = model.getObjectByName(name);
  if (!node) throw new Error(`В модели отсутствует точка крепления ${name}`);
  return node;
}

function collectWheels(model: THREE.Group, clip: THREE.AnimationClip): RollingWheel[] {
  const animated = new Set(clip.tracks.map(track => {
    const { nodeName } = THREE.PropertyBinding.parseTrackName(track.name);
    return THREE.PropertyBinding.findNode(model, nodeName);
  }));
  const wheels: RollingWheel[] = [];
  model.traverse(node => {
    const radius: unknown = node.userData.radius;
    if (!node.name.startsWith('Wheel_') || typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0 || animated.has(node)) return;
    // +X is the axle in scene space. Convert it to the wheel parent's rest frame.
    const parentRotation = node.parent?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion();
    const axle = new THREE.Vector3(1, 0, 0).applyQuaternion(parentRotation.invert());
    wheels.push({ node, radius, rest: node.quaternion.clone(), axle });
  });
  return wheels;
}

async function loadRig(name: ModelName): Promise<Rig> {
  const [horse, driver] = await Promise.all([loadAsset(name), name === 'cart' ? loadAsset('driver') : null]);
  const model = horse.scene;
  const clip = horse.animations.find(candidate => candidate.name === 'Walk');
  if (!clip) throw new Error(`В ${name}.glb отсутствует анимация Walk`);
  const firstKey = Math.min(...clip.tracks.map(track => track.times[0]));
  const span = clip.duration - firstKey;
  if (!Number.isFinite(span) || span <= 0) throw new Error(`В ${name}.glb пустая анимация Walk`);
  // Blender can export the first frame at 1 / fps. Use the keyed span as one stride.
  for (const track of clip.tracks) track.shift(-firstKey).scale(WALK_SECONDS / span);
  clip.duration = WALK_SECONDS;

  // Bind horse tracks before mounting the driver, whose skeleton also has a pelvis and head.
  const mixer = new THREE.AnimationMixer(model);
  const action = mixer.clipAction(clip).play();
  mixer.update(0);
  const reins: Rein[] = [];
  let driverMixer: THREE.AnimationMixer | null = null;
  if (driver) {
    const driverClip = driver.animations.find(candidate => candidate.name === 'DriverWalk');
    if (driverClip) {
      driverMixer = new THREE.AnimationMixer(driver.scene);
      driverMixer.clipAction(driverClip).play();
      driverMixer.update(0);
    }
    attachment(model, 'DriverSeat').add(driver.scene);
    for (const side of ['L', 'R']) {
      const rein = new Rein(attachment(driver.scene, `Hand${side}`), attachment(model, `Bit${side}`));
      rein.mesh.name = `Rein${side}`;
      reins.push(rein);
    }
  }

  model.traverse(node => {
    if (node instanceof THREE.Mesh) {
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (material instanceof THREE.MeshStandardMaterial) material.metalness = 0;
      }
      node.castShadow = true;
      node.receiveShadow = true;
      // Skinned meshes can leave their bind-pose bounds during the walk.
      if (node instanceof THREE.SkinnedMesh) node.frustumCulled = false;
    }
  });
  model.updateMatrixWorld(true);
  const wheels = collectWheels(model, clip);
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model, true);
  if (bounds.isEmpty() || ![...bounds.min, ...bounds.max].every(Number.isFinite)) {
    throw new Error(`В ${name}.glb отсутствует видимая геометрия`);
  }
  return { model, mixer, action, driverMixer, bounds, reins, wheels };
}

const query = new URLSearchParams(location.search);
const requestedView = query.get('camera') ?? query.get('view');
const queryView = requestedView === '3/4' ? 'three' : requestedView;
const queryPhase = query.get('phase');
const fixedPhase = queryPhase !== null && queryPhase.trim() !== '' && Number.isFinite(Number(queryPhase));
const defaultBounds = new THREE.Box3(new THREE.Vector3(-.6, 0, -1.5), new THREE.Vector3(.6, 2.4, 1.5));
// Both Walk clips keep the forelegs within this region from the carpi to the soles.
const forelegBounds = new THREE.Box3(new THREE.Vector3(-.28, -.035, -.25), new THREE.Vector3(.28, .9, 1.1));
// Frame the seated driver and the near sideboard, with the rear wheels below.
const driverBounds = new THREE.Box3(new THREE.Vector3(-.55, .12, -3.01), new THREE.Vector3(1.02, 1.76, -2.02));
const rigCache = new Map<ModelName, Promise<Rig>>();
const wheelRotation = new THREE.Quaternion();
let renderer: THREE.WebGLRenderer | undefined;
let rig: Rig | null = null;
let modelName: ModelName = query.get('model') === 'cart' ? 'cart' : 'rider';
let view: View = 'three';
let status: LoadStatus = 'loading';
let error: string | null = null;
let request = 0;
let speed = 1;
let paused = fixedPhase;
let phase = fixedPhase ? THREE.MathUtils.clamp(Number(queryPhase), 0, 1) : 0;
let elapsed = phase * WALK_SECONDS;
let lastFrame: number | undefined;

function isView(value: string | null): value is View {
  return value !== null && Object.hasOwn(VIEW_DIRECTIONS, value);
}

function fitCamera(direction: THREE.Vector3): void {
  const bounds = view === 'driver' ? driverBounds
    : view === 'forelegs' ? forelegBounds : (rig?.bounds ?? defaultBounds);
  bounds.getCenter(orbit.target);
  direction.normalize();
  const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right);
  const verticalTan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const horizontalTan = verticalTan * camera.aspect;
  const corner = new THREE.Vector3();
  let distance = .5;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).sub(orbit.target);
        distance = Math.max(distance, corner.dot(direction) + 1.14 * Math.max(
          Math.abs(corner.dot(right)) / horizontalTan,
          Math.abs(corner.dot(up)) / verticalTan,
        ));
      }
    }
  }
  orbit.minDistance = Math.min(distance * .45, 2.2);
  orbit.maxDistance = Math.max(distance * 2, 18);
  camera.position.copy(orbit.target).addScaledVector(direction, distance);
  orbit.update();
}

function setView(next: View): void {
  if (!isView(next)) return;
  view = next === 'driver' && modelName !== 'cart' ? 'three' : next;
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  fitCamera(VIEW_DIRECTIONS[view].clone());
}

function resize(): void {
  const width = Math.max(stage.clientWidth, 1);
  const height = Math.max(stage.clientHeight, 1);
  const direction = camera.position.clone().sub(orbit.target);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer?.setSize(width, height, false);
  fitCamera(direction.lengthSq() > 0 ? direction : VIEW_DIRECTIONS[view].clone());
}

function syncPlayback(): void {
  const value = phase.toFixed(3);
  const percent = `${Math.round(phase * 100)}%`;
  if (phaseInput.value !== value) phaseInput.value = value;
  if (phaseLabel.value !== percent) phaseLabel.value = percent;
}

function samplePose(): void {
  const distance = elapsed * METERS_PER_SECOND;
  // Plane UV V increases toward -Z, so this samples the terrain ahead of the horse.
  groundMap.offset.y = -(distance % GROUND_TILE_METERS) / GROUND_TILE_METERS;
  if (!rig) return;
  const sampleTime = phase === 1 ? 0 : phase * WALK_SECONDS;
  rig.mixer.setTime(sampleTime);
  rig.driverMixer?.setTime(sampleTime);
  for (const { node, radius, axle, rest } of rig.wheels) {
    wheelRotation.setFromAxisAngle(axle, (distance / radius) % (2 * Math.PI));
    node.quaternion.multiplyQuaternions(wheelRotation, rest);
  }
  rig.model.updateMatrixWorld(true);
  for (const rein of rig.reins) rein.update();
}

function setPaused(value: boolean): void {
  if (paused !== value) lastFrame = undefined;
  paused = value;
  pauseButton.textContent = paused ? 'Продолжить' : 'Пауза';
}

function setPhase(value: number): void {
  if (!Number.isFinite(value)) return;
  setPaused(true);
  phase = THREE.MathUtils.clamp(value, 0, 1);
  elapsed = phase * WALK_SECONDS;
  samplePose();
  syncPlayback();
}

function setSpeed(value: number): void {
  if (!Array.from(speedInput.options).some(option => Number(option.value) === value)) return;
  speed = value;
  speedInput.value = String(value);
}

function setStatus(next: LoadStatus, message = ''): void {
  status = next;
  error = next === 'error' ? message : null;
  notice.hidden = next === 'ready';
  retryButton.hidden = next !== 'error' || !renderer;
  statusLabel.textContent = message;
  stage.setAttribute('aria-busy', String(next === 'loading'));
}

async function setModel(name: ModelName): Promise<boolean> {
  if (!renderer || (name !== 'rider' && name !== 'cart')) return false;
  if (status === 'ready' && name === modelName) return true;
  const currentRequest = ++request;
  modelName = name;
  if (rig) scene.remove(rig.model, ...rig.reins.map(rein => rein.mesh));
  rig = null;
  for (const button of modelButtons) button.setAttribute('aria-pressed', String(button.dataset.model === name));
  driverViewButton.hidden = name !== 'cart';
  if (view === 'driver' && name === 'rider') setView(view);
  setStatus('loading', `${MODEL_LABELS[name]} · загрузка…`);

  let pending = rigCache.get(name);
  if (!pending) {
    pending = loadRig(name).catch(cause => {
      rigCache.delete(name);
      throw cause;
    });
    rigCache.set(name, pending);
  }
  try {
    const loaded = await pending;
    if (currentRequest !== request) return false;
    rig = loaded;
    scene.add(rig.model, ...rig.reins.map(rein => rein.mesh));
    setView(view);
    samplePose();
    lastFrame = undefined;
    setStatus('ready');
    return true;
  } catch (cause) {
    if (currentRequest === request) setStatus('error', cause instanceof Error ? cause.message : 'Ошибка загрузки модели');
    return false;
  }
}

window.horsePreview = {
  get ready() { return status === 'ready'; },
  get status() { return status; },
  get error() { return error; },
  get modelName() { return modelName; },
  get model() { return rig?.model ?? null; },
  get mixer() { return rig?.mixer ?? null; },
  get action() { return rig?.action ?? null; },
  get camera() { return camera; },
  get phase() { return phase; },
  get distance() { return elapsed * METERS_PER_SECOND; },
  get paused() { return paused; },
  get speed() { return speed; },
  get view() { return view; },
  setModel, setPhase, setView, setPaused, setSpeed,
};

for (const button of modelButtons) button.onclick = () => { void setModel(button.dataset.model as ModelName); };
for (const button of viewButtons) button.onclick = () => setView(button.dataset.view as View);
retryButton.onclick = () => { void setModel(modelName); };
pauseButton.onclick = () => setPaused(!paused);
speedInput.onchange = () => setSpeed(Number(speedInput.value));
phaseInput.oninput = () => setPhase(phaseInput.valueAsNumber);
setPaused(paused);
syncPlayback();

try {
  const webgl = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer = webgl;
  webgl.setPixelRatio(Math.min(devicePixelRatio, 2));
  webgl.outputColorSpace = THREE.SRGBColorSpace;
  webgl.toneMapping = THREE.ACESFilmicToneMapping;
  webgl.shadowMap.enabled = true;
  webgl.shadowMap.type = THREE.PCFSoftShadowMap;
  groundMap.anisotropy = Math.min(8, webgl.capabilities.getMaxAnisotropy());
  new ResizeObserver(resize).observe(stage);
  resize();
  if (isView(queryView)) setView(queryView);
  void setModel(modelName);

  webgl.setAnimationLoop(now => {
    if (lastFrame !== undefined && status === 'ready' && !paused) {
      elapsed += (now - lastFrame) / 1000 * speed;
      phase = (elapsed % WALK_SECONDS) / WALK_SECONDS;
      samplePose();
      syncPlayback();
    }
    lastFrame = now;
    webgl.render(scene, camera);
  });
} catch (cause) {
  console.error(cause);
  renderer = undefined;
  setStatus('error', 'Не удалось запустить WebGL для предпросмотра');
}
