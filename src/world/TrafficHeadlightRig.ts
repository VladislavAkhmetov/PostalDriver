import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { useTrafficLamps } from './Headlights';

const lensQuad = new THREE.PlaneGeometry(0.8, 0.52);
const dippedAxis = new THREE.Vector3(0, -0.21, 1).normalize();
const roadRange = 28;
const sourceRange = 46;

type Lamps = NonNullable<ReturnType<typeof useTrafficLamps>>;
interface VehicleLamps {
  lamps: Lamps;
  optics: THREE.Group;
  origin: THREE.Vector3;
  halfSpan: number;
  dipped: boolean;
}

/** Lamp anchors are in vehicle space. Seat each light just in front of its model's lens. */
function lensMounts(vehicle: THREE.Object3D, { root, heads }: Lamps): THREE.Vector3[] {
  vehicle.updateWorldMatrix(true, true);
  const meshes: THREE.Mesh[] = [];
  vehicle.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || !node.visible || node.parent === root) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    if (materials.some(m => m.depthWrite)) meshes.push(node);
  });
  const inverse = vehicle.matrixWorld.clone().invert();
  const ray = new THREE.Raycaster();
  const direction = new THREE.Vector3(0, 0, -1).transformDirection(vehicle.matrixWorld);
  const start = new THREE.Vector3();
  ray.far = 0.8;
  return heads.map((point) => {
    const mount = point.clone();
    start.copy(point);
    start.z += 0.4;
    ray.set(start.applyMatrix4(vehicle.matrixWorld), direction);
    const hit = ray.intersectObjects(meshes, false)[0];
    if (hit) mount.z = hit.point.applyMatrix4(inverse).z;
    mount.z += 0.012;
    return mount;
  });
}

export class TrafficHeadlightRig {
  private readonly vehicles = new Map<THREE.Object3D, VehicleLamps>();
  private night = 0;
  private readonly rain = { value: 0 };
  private readonly dipped = { value: 0 };
  private readonly flash = { value: 0 };
  private readonly origin = { value: new THREE.Vector3() };
  private readonly axis = { value: new THREE.Vector3() };
  private readonly lateral = { value: new THREE.Vector4() };
  private readonly power = { value: 0 };
  private readonly lensMaterial = new THREE.ShaderMaterial({
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uDipped: this.dipped, uFlash: this.flash, uLensRain: this.rain },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: true,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 vLensUv;
      varying vec2 vLensView;
      #include <fog_pars_vertex>
      void main() {
        vLensUv = uv * 2.0 - 1.0;
        vec3 toEye = cameraPosition - modelMatrix[3].xyz;
        float range = length(toEye);
        // cameraPosition belongs to this render pass, including mirrors and reflections.
        float facing = dot(normalize(modelMatrix[2].xyz), toEye / max(range, 0.001));
        vLensView = vec2(range, facing);
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uDipped, uFlash, uLensRain;
      varying vec2 vLensUv;
      varying vec2 vLensView;
      #include <fog_pars_fragment>
      void main() {
        float range = vLensView.x;
        float facing = vLensView.y;
        float lamp = max(uDipped, uFlash);
        if (facing <= 0.0 || lamp <= 0.0) discard;
        float visible = 1.0;
        #ifdef USE_FOG
          #ifdef FOG_EXP2
            visible *= exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          #else
            visible *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
          #endif
        #endif
        float core = length(vLensUv * vec2(5.4, 4.8));
        float aa = min(fwidth(core) * 0.65, 0.45);
        float glass = (1.0 - smoothstep(0.72 - aa, 1.0 + aa, core)) * (1.0 - 0.32 * smoothstep(0.15, 0.90, core));
        float reach = mix(0.66, 0.96, uFlash * smoothstep(12.0, 35.0, range));
        float radius = length(vLensUv * vec2(1.0, 1.16)) / reach;
        float halo = 1.0 - smoothstep(0.08, 1.0, radius);
        halo *= halo * smoothstep(0.60, 0.94, facing) * smoothstep(3.5, 10.0, range);
        float bloom = halo * (0.18 * uDipped + 0.75 * uFlash) * (1.0 + 0.3 * uLensRain);
        float alpha = visible * max(glass * lamp, bloom);
        gl_FragColor = vec4(mix(vec3(1.24, 1.10, 0.88), vec3(1.55, 1.28, 0.95), uFlash), alpha);
        #include <colorspace_fragment>
      }
    `,
  });

  /** The lane traffic keeps its dipped lights on at night. Roadside cars only opt in through a flash. */
  watch(parent: THREE.Group, dipped: boolean): void {
    const add = (vehicle: THREE.Object3D) => {
      const lamps = useTrafficLamps(vehicle);
      if (!lamps) return;
      const mounts = lensMounts(vehicle, lamps);
      const optics = new THREE.Group();
      optics.name = 'traffic headlamp glass';
      for (const point of mounts) {
        const lens = new THREE.Mesh(lensQuad, this.lensMaterial);
        lens.position.copy(point);
        lens.renderOrder = 2;
        lens.onBeforeRender = () => {
          this.dipped.value = dipped ? this.night : 0;
          this.flash.value = lamps.flash;
          this.lensMaterial.uniformsNeedUpdate = true;
        };
        optics.add(lens);
      }
      lamps.root.add(optics);
      const foremost = Math.max(...mounts.map(p => p.z));
      const lowBeams = mounts.filter(p => foremost - p.z < 0.5);
      const origin = new THREE.Vector3();
      for (const point of lowBeams) origin.add(point);
      origin.divideScalar(lowBeams.length);
      const halfSpan = Math.max(...lowBeams.map(point => Math.abs(point.x - origin.x)));
      this.vehicles.set(vehicle, { lamps, optics, origin, halfSpan, dipped });
    };
    parent.children.forEach(add);
    parent.addEventListener('childadded', ({ child }) => add(child));
    parent.addEventListener('childremoved', ({ child }) => {
      this.vehicles.get(child)?.optics.removeFromParent();
      this.vehicles.delete(child);
    });
  }

  setRain(rain: number): void { this.rain.value = rain; }

  update(night: number, x: number, z: number): void {
    this.night = smoothstep(0.05, 0.85, night);
    this.power.value = 0;
    if (this.night === 0) return;
    let nearest = sourceRange * sourceRange;
    let source: THREE.Object3D | undefined;
    let entry: VehicleLamps | undefined;
    for (const [vehicle, candidate] of this.vehicles) {
      if (!vehicle.visible || !vehicle.parent?.visible || !candidate.lamps.root.visible ||
          (!candidate.dipped && !candidate.lamps.flash)) continue;
      // Both watched groups share the world's origin. Update matrices only for the winner.
      const d2 = (vehicle.position.x - x) ** 2 + (vehicle.position.z - z) ** 2;
      if (d2 >= nearest) continue;
      nearest = d2;
      source = vehicle;
      entry = candidate;
    }
    if (!source || !entry) return;
    source.updateWorldMatrix(true, false);
    this.origin.value.copy(entry.origin).applyMatrix4(source.matrixWorld);
    this.axis.value.copy(dippedAxis).transformDirection(source.matrixWorld);
    const [rx, ry, rz] = source.matrixWorld.elements;
    const scale = Math.hypot(rx, ry, rz);
    this.lateral.value.set(rx / scale, ry / scale, rz / scale, entry.halfSpan * scale);
    const fade = 1 - smoothstep(34, sourceRange, Math.sqrt(nearest));
    this.power.value = this.night * fade * (105 + 35 * entry.lamps.flash);
  }

  /** One direct light with an overlapping pair of lens profiles and Three's attenuation and BRDF. */
  bindRoad(material: THREE.Material): void {
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey.bind(material);
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.uniforms.uTrafficLampOrigin = this.origin;
      shader.uniforms.uTrafficLampAxis = this.axis;
      shader.uniforms.uTrafficLampLateral = this.lateral;
      shader.uniforms.uTrafficLampPower = this.power;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          uniform vec3 uTrafficLampOrigin;
          varying vec3 vTrafficToLamp;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vTrafficToLamp = uTrafficLampOrigin - (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform vec3 uTrafficLampAxis;
          uniform vec4 uTrafficLampLateral;
          uniform float uTrafficLampPower;
          varying vec3 vTrafficToLamp;`)
        .replace('#include <lights_fragment_end>', /* glsl */ `
          #include <lights_fragment_end>
          if (uTrafficLampPower > 0.0) {
            float d2 = dot(vTrafficToLamp, vTrafficToLamp);
            if (d2 > 0.0001 && d2 < ${roadRange * roadRange}.0) {
              float forward = -dot(vTrafficToLamp, uTrafficLampAxis);
              float side = -dot(vTrafficToLamp, uTrafficLampLateral.xyz);
              float height2 = max(0.0, d2 - forward * forward - side * side);
              vec2 fromLenses = side + vec2(-1.0, 1.0) * uTrafficLampLateral.w;
              vec2 offAxis2 = (height2 + 0.56 * fromLenses * fromLenses) / max(0.01, forward * forward);
              vec2 lobes = 1.0 - smoothstep(vec2(0.012), vec2(0.115), offAxis2);
              float sum = lobes.x + lobes.y;
              if (forward > 0.0 && sum > 0.0) {
                float attenuation = getDistanceAttenuation(max(3.2, sqrt(d2)), ${roadRange}.0, 2.0);
                float offset = uTrafficLampLateral.w * (lobes.x - lobes.y) / sum;
                directLight.direction = mat3(viewMatrix) * normalize(vTrafficToLamp + uTrafficLampLateral.xyz * offset);
                directLight.color = vec3(1.0, 0.83, 0.61) * (uTrafficLampPower * 0.5 * sum * attenuation);
                directLight.visible = true;
                RE_Direct(directLight, geometryPosition, geometryNormal, geometryViewDir,
                          geometryClearcoatNormal, material, reflectedLight);
              }
            }
          }`);
    };
    material.customProgramCacheKey = () => `${key()}|traffic-headlights`;
  }
}
