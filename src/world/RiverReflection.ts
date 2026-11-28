import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type { Ground } from './Ground';

const REFLECTION_DISTANCE = 180;

const waterVertex = /* glsl */ `
  uniform mat4 textureMatrix;
  varying vec4 vReflection;
  varying vec3 vWorld;
  varying vec2 vWaterUv;
  #include <fog_pars_vertex>

  void main() {
    vec4 local = vec4(position, 1.0);
    vec4 mvPosition = modelViewMatrix * local;
    vWorld = (modelMatrix * local).xyz;
    vReflection = textureMatrix * local;
    vWaterUv = uv;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const waterLighting = /* glsl */ `
  uniform float time, cloud, sunStrength;
  uniform vec3 zenith, horizon, sunDirection, sunColor;
  varying vec3 vWorld;
  varying vec2 vWaterUv;
  #include <fog_pars_fragment>

  float waterHash(vec2 p) {
    vec3 q = fract(p.xyx * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  float waterNoise(vec2 p) {
    vec2 cell = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(waterHash(cell), waterHash(cell + vec2(1, 0)), f.x),
               mix(waterHash(cell + vec2(0, 1)), waterHash(cell + vec2(1, 1)), f.x), f.y);
  }

  // Filter each wave as it approaches the screen's pixel size.
  float wave(float phase) {
    return sin(phase) * (1.0 - smoothstep(0.7, 2.7, fwidth(phase)));
  }

  vec2 rippleSlope(vec2 p) {
    float a = wave(dot(p, vec2(2.1, 5.8)) - time * 3.2);
    float b = wave(dot(p, vec2(-4.5, 2.3)) + time * 4.1);
    float c = wave(dot(p, vec2(8.0, -6.0)) - time * 5.6);
    return vec2(0.037, 0.098) * a + vec2(-0.071, 0.039) * b + vec2(0.039, -0.027) * c;
  }

  vec3 waterSky(vec3 direction) {
    float up = max(direction.y, 0.0);
    float facingSun = max(dot(direction, sunDirection), 0.0);
    vec3 sky = mix(horizon, zenith, pow(up, 0.36));
    vec2 p = direction.xz * (1.7 / (up + 0.24)) + vec2(0.006, 0.002) * time;
    float shape = waterNoise(p) * 0.73 + waterNoise(p * 2.13 + 5.0) * 0.27;
    float cover = smoothstep(0.69 - cloud * 0.43, 0.86 - cloud * 0.38, shape);
    vec3 litCloud = mix(zenith * 0.55 + vec3(0.12), sunColor, 0.36 * sunStrength);
    litCloud += sunColor * pow(facingSun, 5.0) * sunStrength * 0.29;
    return mix(sky, litCloud, cover * smoothstep(0.0, 0.13, up));
  }
`;

const riverFragment = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float captureWeight;
  uniform vec3 color, shallows;
  varying vec4 vReflection;
  ${waterLighting}

  void main() {
    vec3 toEye = cameraPosition - vWorld;
    vec3 eye = normalize(toEye);
    vec2 slope = rippleSlope(vWorld.xz);
    vec3 normal = normalize(vec3(slope.x, 1.0, slope.y));
    vec3 direction = reflect(-eye, normal);
    float fresnel = pow(1.0 - clamp(dot(eye, normal), 0.0, 1.0), 3.0);
    float bank = smoothstep(0.58, 0.99, abs(vWaterUv.x * 2.0 - 1.0));
    vec3 bed = mix(color, shallows, bank * 0.65);
    float distanceFade = 1.0 - smoothstep(115.0, ${REFLECTION_DISTANCE.toFixed(1)}, length(toEye));
    float reflectionWeight = captureWeight * distanceFade;
    vec3 reflected = vec3(0.0);
    if (reflectionWeight < 1.0) reflected = waterSky(direction) * 0.69;
    if (reflectionWeight > 0.0) {
      vec2 uv = vReflection.xy / vReflection.w;
      vec2 edge = min(uv, 1.0 - uv);
      float distortion = smoothstep(0.0, 0.045, min(edge.x, edge.y));
      vec3 reflectedScene = texture2D(tDiffuse, uv + slope * vec2(0.10, 0.18) * distortion).rgb;
      reflected = mix(reflected, reflectedScene, reflectionWeight);
    }
    vec3 water = mix(bed, reflected, 0.4 + 0.54 * fresnel);
    float sunGlint = pow(max(dot(direction, sunDirection), 0.0), 175.0);
    float fragments = smoothstep(0.44, 0.81, waterNoise(vWorld.xz * vec2(3.1, 5.8) + time * 0.36));
    float lit = smoothstep(0.13, 0.5, dot(reflected, vec3(0.2126, 0.7152, 0.0722)));
    float detail = 1.0 - smoothstep(0.12, 0.55, length(fwidth(vWorld.xz)));
    water += sunColor * (sunGlint * fragments * sunStrength * lit * detail * 0.85);
    gl_FragColor = vec4(water, 1.0);
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const puddleFragment = /* glsl */ `
  uniform vec3 mud, ochre;
  uniform float opacity;
  ${waterLighting}

  void main() {
    vec3 eye = normalize(cameraPosition - vWorld);
    vec2 slope = rippleSlope(vWorld.xz * 1.55) * 0.46;
    vec3 normal = normalize(vec3(slope.x, 1.0, slope.y));
    vec3 direction = reflect(-eye, normal);
    float fresnel = pow(1.0 - clamp(dot(eye, normal), 0.0, 1.0), 2.6);
    vec3 sky = waterSky(direction);

    vec2 canopy = direction.xz * 12.0 + vWorld.xz * 0.015;
    float treeline = 0.045 + waterNoise(canopy) * 0.18 + waterNoise(canopy * 2.3) * 0.065;
    float trees = 1.0 - smoothstep(treeline - 0.04, treeline + 0.055, direction.y);
    vec3 reflected = mix(sky * 0.62, sky * 0.19 + vec3(0.015, 0.023, 0.012), trees * 0.90);
    float radius = length(vWaterUv * 2.0 - 1.0);
    float edge = smoothstep(0.64, 0.94, radius);
    vec3 water = mix(mud, reflected, (0.36 + 0.57 * fresnel) * (1.0 - 0.8 * edge));
    water = mix(water, ochre * (0.62 + 0.38 * sunStrength), edge * 0.78);
    gl_FragColor = vec4(water, opacity * (1.0 - 0.46 * smoothstep(0.86, 1.02, radius)));
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function installRiverReflection(water: THREE.Mesh, puddles: THREE.Mesh, ground: Ground): void {
  const geometry = water.geometry.clone();
  geometry.computeBoundingBox();
  const origin = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const vertices = water.geometry.getAttribute('position');
  // Keep the exact Float32 waterline, then map world XZ into Reflector's local XY plane.
  origin.y = Math.fround(ground.waterY);
  geometry.translate(-origin.x, -origin.y, -origin.z);
  geometry.rotateX(Math.PI / 2);

  const sections: THREE.Box3[] = [];
  const point = new THREE.Vector3();
  // Eight quads per section keep the culling test local along the winding river.
  for (let i = 0; i < vertices.count; i += 48) {
    const section = new THREE.Box3();
    for (let j = i; j < Math.min(i + 48, vertices.count); j++) {
      section.expandByPoint(point.fromBufferAttribute(vertices, j));
    }
    sections.push(section);
  }

  const lighting = {
    time: { value: 0 },
    cloud: { value: 0.45 },
    sunStrength: { value: 0 },
    zenith: { value: new THREE.Color('#5990bc') },
    horizon: { value: new THREE.Color('#b0c6d3') },
    sunDirection: { value: new THREE.Vector3(0, 1, 0) },
    sunColor: { value: new THREE.Color('#ffffff') },
  };
  const river = new Reflector(geometry, {
    textureWidth: 480, textureHeight: 288, multisample: 0,
    shader: {
      name: 'RiverReflection',
      vertexShader: waterVertex,
      fragmentShader: riverFragment,
      uniforms: {
        ...THREE.UniformsLib.fog,
        ...lighting,
        color: { value: null },
        shallows: { value: new THREE.Color('#477c70') },
        tDiffuse: { value: null },
        textureMatrix: { value: null },
        captureWeight: { value: 0 },
      },
    },
    color: '#125465',
  });
  river.name = 'riverReflection';
  river.position.copy(origin);
  river.rotation.x = -Math.PI / 2;
  river.layers.mask = water.layers.mask;
  river.renderOrder = water.renderOrder;
  const riverMaterial = river.material as THREE.ShaderMaterial;
  riverMaterial.fog = true;
  Object.assign(riverMaterial.uniforms, lighting);
  water.material = new THREE.MeshBasicMaterial({ visible: false });
  water.add(river);

  const originalPuddles = puddles.material as THREE.MeshBasicMaterial;
  const puddleMaterial = new THREE.ShaderMaterial({
    name: 'RoadPuddleReflection',
    vertexShader: waterVertex,
    fragmentShader: puddleFragment,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      ...lighting,
      textureMatrix: { value: new THREE.Matrix4() },
      mud: { value: originalPuddles.color },
      ochre: { value: new THREE.Color('#886038') },
      opacity: { value: originalPuddles.opacity },
    },
    side: originalPuddles.side,
    transparent: true,
    depthWrite: false,
    fog: true,
  });
  puddles.material = puddleMaterial;

  const clock = new THREE.Clock();
  const sunTarget = new THREE.Vector3();
  let atmosphereScene: THREE.Scene | undefined;
  let sun: THREE.DirectionalLight | undefined;
  let sky: THREE.ShaderMaterial | undefined;
  function updateLighting(scene: THREE.Scene): void {
    if (scene !== atmosphereScene) {
      atmosphereScene = scene;
      sun = scene.children.find((object): object is THREE.DirectionalLight => object instanceof THREE.DirectionalLight);
      sky = undefined;
      for (const object of scene.children) {
        if (object instanceof THREE.Mesh && object.material instanceof THREE.ShaderMaterial &&
            object.material.uniforms.zenith && object.material.uniforms.horizon && object.material.uniforms.cloud) {
          sky = object.material;
          break;
        }
      }
    }
    lighting.time.value = clock.getElapsedTime();
    if (sky) {
      lighting.zenith.value.copy(sky.uniforms.zenith.value);
      lighting.horizon.value.copy(sky.uniforms.horizon.value);
      lighting.cloud.value = sky.uniforms.cloud.value;
    }
    if (sun) {
      lighting.sunDirection.value.setFromMatrixPosition(sun.matrixWorld)
        .sub(sunTarget.setFromMatrixPosition(sun.target.matrixWorld)).normalize();
      lighting.sunColor.value.copy(sun.color);
      lighting.sunStrength.value = sun.visible ? Math.min(sun.intensity * 0.55, 1.2) : 0;
    }
  }

  puddles.onBeforeRender = (_renderer, scene) => {
    updateLighting(scene);
    puddleMaterial.uniforms.opacity.value = originalPuddles.opacity;
    puddleMaterial.uniformsNeedUpdate = true;
  };

  const capture = river.onBeforeRender;
  const viewProjection = new THREE.Matrix4();
  const frustum = new THREE.Frustum();
  const eye = new THREE.Vector3();
  const localEye = new THREE.Vector3();
  const lastView = new THREE.Matrix4();
  const lastProjection = new THREE.Matrix4();
  let captureScene: THREE.Scene | undefined;
  let lastCapture = -Infinity;
  river.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
    updateLighting(scene);
    const weight = riverMaterial.uniforms.captureWeight;
    weight.value = 0;
    riverMaterial.uniformsNeedUpdate = true;
    // The driving camera belongs to the scene graph. Cab mirror cameras are detached.
    if (!(camera instanceof THREE.PerspectiveCamera) || !camera.parent) return;

    eye.setFromMatrixPosition(camera.matrixWorld);
    const away = ground.riverDist(eye.x, eye.z);
    if (away >= REFLECTION_DISTANCE || eye.y <= ground.waterY) return;
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(water.matrixWorld);
    frustum.setFromProjectionMatrix(viewProjection);
    water.worldToLocal(localEye.copy(eye));
    if (!sections.some((section) => section.distanceToPoint(localEye) < REFLECTION_DISTANCE && frustum.intersectsBox(section))) return;

    const now = lighting.time.value;
    // Reuse a stationary view briefly. A moving camera always gets its matching projection.
    if (scene !== captureScene || now - lastCapture > 1 / 20 || !lastView.equals(camera.matrixWorld) ||
        !lastProjection.equals(camera.projectionMatrix)) {
      const puddlesVisible = puddles.visible;
      puddles.visible = false;
      try {
        capture.call(river, renderer, scene, camera, geometry, material, group);
      } finally {
        puddles.visible = puddlesVisible;
      }
      captureScene = scene;
      lastCapture = now;
      lastView.copy(camera.matrixWorld);
      lastProjection.copy(camera.projectionMatrix);
    }
    weight.value = 1 - THREE.MathUtils.smoothstep(away, 140, REFLECTION_DISTANCE);
  };
}
