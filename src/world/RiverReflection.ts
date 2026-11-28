import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type { Ground } from './Ground';
import type { createRoadReflection } from './RoadReflection';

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

const waterUniforms = /* glsl */ `
  uniform float time, cloud, sunStrength;
  uniform vec3 zenith, horizon, sunDirection, sunColor;
`;

const waterFunctions = /* glsl */ `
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

  // Rain hits in world metres: one expanding ring per cell. xy tilts the mirror, z catches light.
  // Sub-pixel rings lose that crest and collapse into a filtered ripple, not a bright edge.
  vec3 rainImpact(vec2 world, float rain) {
    if (rain <= 0.005) return vec3(0.0);
    float cell = 0.72;
    vec2 g = world / cell;
    vec2 id = floor(g);
    vec2 f = fract(g);
    float pix = length(fwidth(world));
    if (pix >= 0.80) return vec3(0.0);
    float crestKeep = 1.0 - smoothstep(0.07, 0.22, pix);
    float slopeKeep = 1.0 - smoothstep(0.16, 0.55, pix);
    vec2 slope = vec2(0.0);
    float crest = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 cellId = id + vec2(float(x), float(y));
        float n0 = waterHash(cellId + vec2(0.17, 0.53));
        float n1 = waterHash(cellId.yx + vec2(4.2, 1.7));
        float period = mix(0.72, 1.28, n0);
        float life = fract(time / period + n1);
        float cycle = floor(time / period + n1);
        float n2 = waterHash(cellId + vec2(cycle * 1.13 + 0.2, 9.2));
        float spawn = smoothstep(0.0, 0.72, rain * 1.25 - n2 * 0.62);
        vec2 center = mix(vec2(0.18), vec2(0.82), vec2(fract(n0 + cycle * 0.618), fract(n2 * 7.1 + n0)));
        vec2 delta = f - vec2(float(x), float(y)) - center;
        float distGrid = length(delta);
        float dist = distGrid * cell;
        float radius = life * cell * mix(0.60, 0.89, n1);
        float width = mix(0.025, 0.065, life);
        float fade = pow(1.0 - life, 1.05);
        // Pixel size of the continuous world position — not fwidth(fract), which draws the grid.
        float w = max(width, pix * 1.45);
        float u = (dist - radius) / w;
        float gaus = exp(-u * u);
        float deriv = gaus * (-2.0 * u) / w;
        float atten = fade * spawn;
        vec2 dir = distGrid > 0.0008 ? delta / distGrid : vec2(0.0);
        slope += dir * deriv * atten;
        crest += gaus * (width / w) * atten;
      }
    }
    slope *= 0.012 * slopeKeep;
    float micro = smoothstep(0.10, 0.24, pix) * (1.0 - smoothstep(0.34, 0.80, pix));
    slope += rippleSlope(world * 1.7) * (rain * micro * 0.42);
    slope *= min(1.0, 0.40 / max(length(slope), 0.0001));
    return vec3(slope, (1.0 - exp(-crest * 1.15)) * crestKeep);
  }

  vec3 waterSky(vec3 direction) {
    float up = max(direction.y, 0.0);
    float facingSun = max(dot(direction, sunDirection), 0.0);
    vec3 sky = mix(horizon, zenith, pow(up, 0.36));
    vec2 p = direction.xz * (1.7 / (up + 0.24)) + vec2(0.006, 0.002) * time;
    float shape = waterNoise(p) * 0.73 + waterNoise(p * 2.13 + 5.0) * 0.27;
    float cover = smoothstep(0.69 - cloud * 0.43, 0.86 - cloud * 0.38, shape);
    vec3 litCloud = mix(zenith * 0.55 + min(horizon * 0.32, vec3(0.12)), sunColor, 0.36 * sunStrength);
    litCloud += sunColor * pow(facingSun, 5.0) * sunStrength * 0.29;
    return mix(sky, litCloud, cover * smoothstep(0.0, 0.13, up));
  }
`;

const waterLighting = /* glsl */ `
  ${waterUniforms}
  varying vec3 vWorld;
  varying vec2 vWaterUv;
  #include <fog_pars_fragment>
  ${waterFunctions}
`;

const riverFragment = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float captureWeight, uRain;
  uniform vec3 color, shallows;
  varying vec4 vReflection;
  ${waterLighting}

  void main() {
    vec3 toEye = cameraPosition - vWorld;
    vec3 eye = normalize(toEye);
    vec2 slope = rippleSlope(vWorld.xz);
    vec3 impact = rainImpact(vWorld.xz, clamp(uRain, 0.0, 1.0));
    slope += impact.xy;
    vec3 normal = normalize(vec3(slope.x, 1.0, slope.y));
    vec3 direction = reflect(-eye, normal);
    float fresnel = pow(1.0 - clamp(dot(eye, normal), 0.0, 1.0), 3.0);
    float bank = smoothstep(0.58, 0.99, abs(vWaterUv.x * 2.0 - 1.0));
    vec3 bed = mix(color, shallows, bank * 0.65);
    float skyLight = dot(mix(zenith, horizon, 0.35), vec3(0.2126, 0.7152, 0.0722));
    bed *= mix(0.025, 1.0, smoothstep(0.004, 0.32, skyLight));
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
    float lip = impact.z;
    float catchDir = pow(max(dot(direction, sunDirection), 0.0), 28.0);
    water += (reflected * 0.24 + sunColor * catchDir * sunStrength * 0.62) * lip;
    gl_FragColor = vec4(water, 1.0);
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const lighting = {
  time: { value: 0 },
  cloud: { value: 0.45 },
  sunStrength: { value: 0 },
  zenith: { value: new THREE.Color('#5990bc') },
  horizon: { value: new THREE.Color('#b0c6d3') },
  sunDirection: { value: new THREE.Vector3(0, 1, 0) },
  sunColor: { value: new THREE.Color('#ffffff') },
};
const roadRain = { value: 0 };
const clock = new THREE.Clock();
const sunTarget = new THREE.Vector3();
let atmosphereScene: THREE.Scene | undefined;
let sun: THREE.DirectionalLight | undefined;
let sky: THREE.ShaderMaterial | undefined;
let lightingFrame = -1;

/** Rain intensity for the river and road puddles. Already fed by World.setWeather. */
export function setRoadPuddleRain(rain: number): void {
  roadRain.value = rain;
}

/** One sky/sun sample per rendered frame, shared by the river and the road puddles. */
export function updateWaterLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
  const frame = renderer.info.render.frame;
  if (frame === lightingFrame) return;
  lightingFrame = frame;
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

/**
 * Standing water on a road material. `puddleMask` is (cover, damp, depth metres).
 * Cover is 1 only on vertices lifted to that bowl's waterline.
 */
export function bindRoadPuddleMaterial(mat: THREE.MeshLambertMaterial, mirror: ReturnType<typeof createRoadReflection>['uniforms']): void {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.time = lighting.time;
    shader.uniforms.cloud = lighting.cloud;
    shader.uniforms.sunStrength = lighting.sunStrength;
    shader.uniforms.zenith = lighting.zenith;
    shader.uniforms.horizon = lighting.horizon;
    shader.uniforms.sunDirection = lighting.sunDirection;
    shader.uniforms.sunColor = lighting.sunColor;
    Object.assign(shader.uniforms, mirror);
    shader.uniforms.uRain = roadRain;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 puddleMask;
        varying vec3 vPuddle;
        varying vec3 vPuddleWorld;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vPuddle = puddleMask;
        vPuddleWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vPuddle;
        varying vec3 vPuddleWorld;
        uniform float uRain, uRoadMirrorOn;
        uniform mat4 uRoadProjection;
        uniform sampler2D uRoadMirror;
        ${waterUniforms}
        ${waterFunctions}
        float poolCoverage() {
          if (vPuddle.x < 0.005) return 0.0;
          vec2 bank = vPuddleWorld.xz;
          float shore = vPuddle.x + (waterNoise(bank * 3.1) - 0.5) * 0.62
                        + (waterNoise(bank * 10.7) - 0.5) * 0.26;
          float aa = clamp(length(fwidth(bank)) * 1.3, 0.035, 0.24);
          return smoothstep(0.43 - aa, 0.43 + aa, shore);
        }`)
      .replace('#include <alphamap_fragment>', `{
          float cover = poolCoverage();
          float damp = clamp(vPuddle.y, 0.0, 1.0) * (1.0 - cover);
          float ice = clamp(uSnow, 0.0, 1.0);
          vec3 wetEarth = diffuseColor.rgb * vec3(0.52, 0.56, 0.58);
          diffuseColor.rgb = mix(diffuseColor.rgb, wetEarth, damp);
          vec3 mud = vec3(0.045, 0.052, 0.048);
          vec3 bed = mix(wetEarth, mud, smoothstep(0.0, 0.055, vPuddle.z));
          bed = mix(bed, uSnowColor, ice * 0.86);
          diffuseColor.rgb = mix(diffuseColor.rgb, bed, cover);
        }
        #include <alphamap_fragment>`)
      .replace('#include <opaque_fragment>', `{
          float cover = poolCoverage();
          float ice = clamp(uSnow, 0.0, 1.0);
          float rain = clamp(uRain, 0.0, 1.0) * (1.0 - ice);
          vec3 eye = normalize(cameraPosition - vPuddleWorld);
          vec3 impact = rainImpact(vPuddleWorld.xz, rain);
          vec2 slope = rippleSlope(vPuddleWorld.xz * 1.35) * rain + impact.xy;
          vec3 normal = normalize(vec3(slope.x, 1.0, slope.y));
          vec3 direction = reflect(-eye, normal);
          float fresnel = pow(1.0 - clamp(dot(eye, normal), 0.0, 1.0), 4.0);
          vec3 skyCol = waterSky(direction);
          vec2 canopy = direction.xz * 10.0 + vPuddleWorld.xz * 0.02;
          float treeline = 0.05 + waterNoise(canopy) * 0.16 + waterNoise(canopy * 2.2) * 0.06;
          float trees = (1.0 - smoothstep(treeline - 0.045, treeline + 0.07, direction.y));
          trees *= smoothstep(0.02, 0.22, length(direction.xz));
          vec3 reflected = mix(skyCol, vec3(0.012, 0.030, 0.016), trees * 0.88);
          if (uRoadMirrorOn > 0.5 && cover > 0.001) {
            vec4 q = uRoadProjection * vec4(vPuddleWorld, 1.0);
            vec2 uv = q.xy / max(0.001, q.w) + slope * 0.035;
            vec2 edge = min(uv, 1.0 - uv);
            float inside = smoothstep(0.0, 0.04, min(edge.x, edge.y)) * step(0.0, q.w);
            reflected = mix(reflected, texture2D(uRoadMirror, clamp(uv, 0.0, 1.0)).rgb, inside);
          }
          vec3 mirror = mix(reflected * 0.74, uSnowColor * 0.92, ice);
          float mirrorMix = fresnel * cover * mix(1.0, 0.35, ice);
          outgoingLight = mix(outgoingLight, mirror, mirrorMix);
          float glint = pow(max(dot(direction, sunDirection), 0.0), mix(120.0, 48.0, rain));
          outgoingLight += sunColor * glint * sunStrength * mirrorMix * (1.0 - ice) * 0.18;
          float lip = impact.z * cover;
          float catchDir = pow(max(dot(direction, sunDirection), 0.0), 28.0);
          outgoingLight += (mirror * 0.30 + sunColor * catchDir * sunStrength * 0.55) * lip;
        }
        #include <opaque_fragment>`);
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|puddle-basin|rain-rings`;
}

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
        uRain: roadRain,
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
  // Reflector clones uniform objects, so the weather value has to be the shared one.
  riverMaterial.uniforms.uRain = roadRain;
  water.material = new THREE.MeshBasicMaterial({ visible: false });
  water.add(river);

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
    updateWaterLighting(renderer, scene);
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
