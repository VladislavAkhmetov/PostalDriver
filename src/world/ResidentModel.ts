import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

type ResidentKind = 'woman' | 'granny' | 'boy' | 'footballer' | 'guy' | 'water-carrier' | 'barrow' | 'sidecar' | 'hay';
type PropKind = 'sidecar' | 'hay';

interface Template {
  scene: THREE.Group;
  clips: Map<string, THREE.AnimationClip>;
  variants: Map<number, THREE.Group>;
}

interface LoadState {
  template?: Template;
  attempts: number;
  retryAt: number;
}

const loader = new GLTFLoader();
const cache = new Map<ResidentKind, LoadState>();
const FADE_SECONDS = 0.22;

function transientFailure(error: unknown): boolean {
  const status = (error as { response?: Response } | null)?.response?.status;
  if (status !== undefined) return status === 408 || status === 429 || status >= 500;
  return error instanceof TypeError && /fetch failed|failed to fetch|network\s?error|network connection|load failed|terminated/i.test(error.message);
}

async function load(kind: ResidentKind, state: LoadState): Promise<void> {
  state.attempts++;
  state.retryAt = Infinity;
  try {
    const base = import.meta.env?.BASE_URL ?? '/';
    const { scene, animations } = await loader.loadAsync(`${base}models/residents/${kind}.glb`);
    if (kind === 'hay' || kind === 'sidecar') {
      const size = new THREE.Box3().setFromObject(scene).getSize(new THREE.Vector3());
      if (size.toArray().some(axis => !Number.isFinite(axis) || axis <= 0)) throw new Error('Missing prop geometry');
    }
    scene.traverse(object => {
      const mesh = object as THREE.SkinnedMesh;
      // The bind-pose sphere does not enclose posed hands, seated figures or animated morphs.
      if (mesh.isSkinnedMesh || mesh.morphTargetInfluences) mesh.frustumCulled = false;
    });
    state.template = { scene, clips: new Map(animations.map(clip => [clip.name, clip])), variants: new Map() };
  } catch (error) {
    // A later nearby update can retry a failed request once. Missing or malformed assets stay failed.
    if (state.attempts < 2 && transientFailure(error)) state.retryAt = Date.now() + 1000;
    else console.warn(`Could not load resident model: ${kind}`, error);
  }
}

function getTemplate(kind: ResidentKind): Template | undefined {
  let state = cache.get(kind);
  if (!state) {
    state = { attempts: 0, retryAt: 0 };
    cache.set(kind, state);
  }
  if (Date.now() >= state.retryAt) void load(kind, state);
  return state.template;
}

const CLOTHING = /(?:^|[ ._:-])(?:clothing|clothes|garment|dress|apron|shirt|jacket|coat|trousers|pants|skirt|sweater|uniform)(?=$|[ ._:-])/i;
const SKIN = /(?:^|[ ._:-])(?:skin|face|mouth|eyes|hair|hands)(?=$|[ ._:-])/i;
const COVERED_TORSO = /(?:hips|pelvis|spine(?:0?1)?|waist)$/i;
const TINTS = [
  new THREE.Color(1, 1, 1),
  new THREE.Color(.63, .91, 1.28),
  new THREE.Color(1.35, .75, .64),
  new THREE.Color(.77, 1.18, .69),
];

const garmentMasks = new WeakMap<THREE.BufferGeometry, Float32Array>();

function garmentMask(mesh: THREE.SkinnedMesh): Float32Array {
  const cached = garmentMasks.get(mesh.geometry);
  if (cached) return cached;
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const mask = new Float32Array(position.count);
  const covered = mesh.skeleton.bones.map(bone => COVERED_TORSO.test(bone.name));
  for (let i = 0; i < mask.length; i++) {
    let weight = 0;
    for (let j = 0; j < 4; j++) {
      if (covered[skinIndex.getComponent(i, j)]) weight += skinWeight.getComponent(i, j);
    }
    // Scanned people usually share one texture. Tint only the core of the clothed torso,
    // leaving the neckline, arms, hands, head and legs outside the mask.
    mask[i] = THREE.MathUtils.smoothstep(weight, .72, .98);
  }
  garmentMasks.set(mesh.geometry, mask);
  return mask;
}

function tintedScene(template: Template, tint: number): THREE.Group {
  if (tint === 0) return template.scene;
  const cached = template.variants.get(tint);
  if (cached) return cached;
  const color = TINTS[tint];
  const variant = cloneSkinned(template.scene) as THREE.Group;
  variant.traverse(object => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || Array.isArray(mesh.material) || SKIN.test(mesh.material.name)) return;
    const material = mesh.material as THREE.MeshStandardMaterial;
    if (CLOTHING.test(material.name) && material.color) {
      const dyed = material.clone();
      dyed.color.multiply(color);
      mesh.material = dyed;
      return;
    }
    const mask = garmentMask(mesh);
    if (!mask.some(value => value > 0)) return;
    const original = material.vertexColors ? mesh.geometry.getAttribute('color') : undefined;
    const stride = original?.itemSize === 4 ? 4 : 3;
    const colors = new Float32Array(mask.length * stride);
    for (let i = 0; i < mask.length; i++) {
      const vertex = i * stride;
      colors[vertex] = (original?.getX(i) ?? 1) * THREE.MathUtils.lerp(1, color.r, mask[i]);
      colors[vertex + 1] = (original?.getY(i) ?? 1) * THREE.MathUtils.lerp(1, color.g, mask[i]);
      colors[vertex + 2] = (original?.getZ(i) ?? 1) * THREE.MathUtils.lerp(1, color.b, mask[i]);
      if (stride === 4) colors[vertex + 3] = original!.getW(i);
    }
    mesh.geometry = mesh.geometry.clone();
    mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, stride));
    mesh.material = material.clone();
    mesh.material.vertexColors = true;
  });
  template.variants.set(tint, variant);
  return variant;
}

export class ResidentModel {
  readonly group = new THREE.Group();
  private readonly tint: number;
  private template?: Template;
  private mixer?: THREE.AnimationMixer;
  private action?: THREE.AnimationAction;
  private fade?: { elapsed: number; weights: Map<THREE.AnimationAction, number> };
  private requestedClip = 'Idle';
  private readonly bones = new Map<string, THREE.Bone>();

  constructor(private readonly kind: ResidentKind, tint = 0) {
    this.tint = Number.isInteger(tint) && tint >= 0 && tint < TINTS.length ? tint : 0;
    this.group.name = `resident:${kind}`;
  }

  play(clip: string): void {
    this.requestedClip = clip;
    this.select(this.template?.clips.get(clip));
  }

  update(dt: number): void {
    if (!this.template) {
      const template = getTemplate(this.kind);
      if (!template) return;
      this.template = template;
      const model = cloneSkinned(tintedScene(template, this.tint));
      this.group.add(model);
      model.traverse(object => {
        const bone = object as THREE.Bone;
        if (bone.isBone) this.bones.set(bone.name, bone);
      });
      if (template.clips.size) {
        this.mixer = new THREE.AnimationMixer(model);
        this.select(template.clips.get(this.requestedClip) ?? template.clips.get('Idle') ?? template.clips.values().next().value);
      }
    }
    if (!this.mixer) return;
    if (this.fade && this.action) {
      this.fade.elapsed += dt;
      const progress = THREE.MathUtils.clamp(this.fade.elapsed / FADE_SECONDS, 0, 1);
      for (const [action, weight] of this.fade.weights) {
        if (progress === 1 && action !== this.action) action.stop();
        else action.setEffectiveWeight(THREE.MathUtils.lerp(weight, action === this.action ? 1 : 0, progress));
      }
      if (progress === 1) this.fade = undefined;
    }
    this.mixer.update(dt);
  }

  bone(suffix: string): THREE.Object3D | undefined {
    const exact = this.bones.get(suffix);
    if (exact || !suffix) return exact;
    for (const [name, bone] of this.bones) if (name.endsWith(suffix)) return bone;
    return undefined;
  }

  get clipTime(): number { return this.action?.time ?? 0; }
  get clipDuration(): number { return this.action?.getClip().duration ?? 0; }

  private select(clip?: THREE.AnimationClip): void {
    if (!this.mixer || !clip || this.action?.getClip() === clip) return;
    const next = this.mixer.clipAction(clip);
    if (this.action) {
      // If a fade is interrupted, blend from the weights already visible on screen.
      const weights = this.fade?.weights ?? new Map([[this.action, 1]]);
      if (!weights.has(next)) {
        next.reset().setEffectiveWeight(0).play();
        weights.set(next, 0);
      }
      for (const action of weights.keys()) weights.set(action, action.getEffectiveWeight());
      this.fade = { elapsed: 0, weights };
    } else next.reset().setEffectiveWeight(1).play();
    this.action = next;
  }
}

interface PropFit {
  width: number;
  length: number;
  height?: number;
  yaw?: number;
  y?: number;
  z?: number;
}

const cameraPosition = new THREE.Vector3();
const propPosition = new THREE.Vector3();
const up = new THREE.Vector3(0, 1, 0);

/** Keep the inexpensive original visible at distance and until the shared GLB is ready. */
export class ResidentProp extends THREE.LOD {
  private readonly model: ResidentModel;

  constructor(kind: PropKind, fallback: THREE.Group, private readonly distance: number, private readonly fit: PropFit) {
    super();
    this.model = new ResidentModel(kind);
    this.name = kind === 'hay' ? 'ResidentHaystack' : 'NeighbourMotorcycle';
    this.addLevel(fallback, distance, .12);
  }

  override update(camera: THREE.Camera): void {
    const model = this.model.group;
    if (!model.parent) {
      cameraPosition.setFromMatrixPosition(camera.matrixWorld);
      propPosition.setFromMatrixPosition(this.matrixWorld);
      if (cameraPosition.distanceTo(propPosition) >= this.distance * ((camera as THREE.PerspectiveCamera).zoom ?? 1)) return;
      this.model.update(0);
      if (!model.children.length) return;
      this.fitModel(model);
      this.addLevel(model);
      model.updateMatrixWorld(true);
    }
    super.update(camera);
  }

  private fitModel(model: THREE.Group): void {
    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const { width, length, height, yaw = 0, y = 0, z = 0 } = this.fit;
    const horizontal = Math.min(width / size.x, length / size.z);
    const s = height === undefined ? Math.min(1, horizontal) : horizontal;
    model.scale.set(s, height === undefined ? s : height / size.y, s);
    model.rotation.y = yaw;
    center.set(center.x * s, 0, center.z * s).applyAxisAngle(up, yaw);
    model.position.set(-center.x, y - bounds.min.y * model.scale.y, z - center.z);
  }
}
