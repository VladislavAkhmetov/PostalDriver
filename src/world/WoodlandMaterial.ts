import type * as THREE from 'three';
import type { Textures } from '../core/textures';

const noise = /* glsl */ `
  float woodHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float woodNoise(vec2 p) {
    vec2 cell = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(woodHash(cell), woodHash(cell + vec2(1.0, 0.0)), f.x),
               mix(woodHash(cell + vec2(0.0, 1.0)), woodHash(cell + vec2(1.0, 1.0)), f.x), f.y);
  }
`;

const vary = /* glsl */ `
  attribute vec4 woodland; // lat from the worn line, wetness, edge, station
  attribute vec2 woodMeta; // mix, salt
  attribute vec3 woodTint;
  varying vec4 vWood;
  varying vec2 vWoodMeta;
  varying vec3 vWoodTint;
  varying vec2 vWoodXZ;
`;

/** Assumes terrainLook, diffuse, vWood* are in scope. Sets trackBare. */
const blend = /* glsl */ `
  float trackBare = 0.0;
  if (vWoodMeta.x > 0.001) {
    vec2 world = vWoodXZ;
    float s = vWood.w;
    float lat = vWood.x;
    float wet = vWood.y;
    float edge = vWood.z;
    float salt = vWoodMeta.y * 17.0;
    float leftC = -0.78 + (woodNoise(vec2(s * 0.017 + salt, 1.7)) - 0.5) * 0.62;
    float rightC = 0.68 + (woodNoise(vec2(s * 0.021 + salt, 4.3)) - 0.5) * 0.48;
    float leftW = 0.15 + 0.13 * woodNoise(vec2(s * 0.02, salt + 3.0));
    float rightW = 0.19 + 0.11 * woodNoise(vec2(s * 0.024, salt + 5.0));
    float trackL = 1.0 - smoothstep(leftW, leftW + 0.34, abs(lat - leftC));
    float trackR = 1.0 - smoothstep(rightW, rightW + 0.38, abs(lat - rightC));
    float tracks = max(trackL, trackR);
    float tongue = woodNoise(vec2(s * 0.11 + salt, lat * 0.47));
    float sideN = woodNoise(vec2(s * 0.07, (lat > 0.0 ? 9.0 : -9.0) + salt));
    float reach = mix(0.12, 1.45, smoothstep(0.4, 0.82, tongue)) * mix(0.22, 1.0, sideN);
    float fringe = smoothstep(0.95, 1.55 + reach, abs(lat) + 0.45 * (tongue - 0.5));
    float middle = 1.0 - smoothstep(0.18, 0.67, abs(lat) + 0.17 * (tongue - 0.5));
    float crown = middle * mix(0.18, 0.88, smoothstep(0.27, 0.72, tongue));
    float grass = max(edge, max(crown, fringe) * (1.0 - tracks * 0.91) * (1.0 - 0.82 * wet));
    grass = clamp(grass, 0.0, 1.0);
    vec3 loam = texture2D(woodEarth, world / 3.35 + vec2(salt, salt * 0.37)).rgb;
    vec3 loamWide = texture2D(woodEarth, world / 8.1 + vec2(0.17, salt)).rgb;
    float speckle = woodNoise(world * 0.23 + salt);
    vec3 soil = mix(loam, loamWide, 0.42) * mix(vec3(0.70, 0.60, 0.46), vec3(1.06, 0.98, 0.84), speckle);
    soil = mix(soil, soil * vec3(0.40, 0.38, 0.34), wet * 0.84);
    soil = mix(soil, soil * vec3(0.52, 0.47, 0.40), tracks * mix(0.42, 0.78, wet));
    float litter = smoothstep(0.27, 0.74, woodNoise(world * 0.25 + salt)) * (1.0 - tracks * 0.85);
    vec3 duff = texture2D(woodLitter, world / 4.15 + vec2(salt, 0.2)).rgb;
    soil = mix(soil, duff * vec3(0.92, 0.86, 0.74), litter);
    vec3 wood = mix(soil * vec3(0.78, 0.92, 1.02) * diffuse, terrainLook, grass);
    diffuseColor.rgb = mix(diffuseColor.rgb, wood, vWoodMeta.x);
    trackBare = vWoodMeta.x * max(tracks, (1.0 - grass) * 0.7);
  }
`;

const sheen = /* glsl */ `
  if (vWoodMeta.x > 0.2 && vWood.y > 0.34 && vWood.z < 0.82) {
    float grazing = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 3.0);
    float broken = smoothstep(0.44, 0.79, woodNoise(vWoodXZ * vec2(0.72, 1.15)));
    float film = smoothstep(0.38, 0.97, vWood.y) * broken * (1.0 - vWood.z) * (1.0 - uSnow);
    totalEmissiveRadiance += vec3(0.021, 0.027, 0.030) * grazing * film * sqrt(max(diffuse, vec3(0.0)));
  }
`;

function attach(mat: THREE.MeshLambertMaterial, key: string, edit: (shader: Parameters<NonNullable<THREE.Material['onBeforeCompile']>>[0]) => void): void {
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vary}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vWood = woodland;
        vWoodMeta = woodMeta;
        vWoodTint = woodTint;
        vWoodXZ = position.xz;`);
    edit(shader);
  };
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}wood-${key}`;
}

/** Dirt and mud strips: world-space earth where woodMeta.x > 0, legacy map everywhere else. */
export function shadeWoodlandCarriage(
  mat: THREE.MeshLambertMaterial,
  textures: Textures,
  grass: { value: THREE.Texture },
): void {
  attach(mat, 'carriage', (shader) => {
    shader.uniforms.woodEarth = { value: textures.woodlandEarth };
    shader.uniforms.woodLitter = { value: textures.forestLitter };
    shader.uniforms.woodGrass = grass;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D woodEarth;
        uniform sampler2D woodLitter;
        uniform sampler2D woodGrass;
        varying vec4 vWood;
        varying vec2 vWoodMeta;
        varying vec3 vWoodTint;
        varying vec2 vWoodXZ;
        ${noise}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 terrainLook = texture2D(woodGrass, vWoodXZ / 6.0).rgb * vWoodTint * diffuse;
        ${blend}`)
      .replace('float k = clamp(uSnow * 0.8 * smoothstep', 'float k = clamp(uSnow * 0.8 * (1.0 - 0.62 * trackBare) * smoothstep')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${sheen}`);
  });
}

/** Grass shoulders. Legacy vertices (woodMeta.x = 0) keep the old tint; woodland verges match the terrain. */
export function shadeWoodlandVerge(mat: THREE.MeshLambertMaterial, textures: Textures): void {
  attach(mat, 'verge', (shader) => {
    shader.uniforms.woodEarth = { value: textures.woodlandEarth };
    shader.uniforms.woodLitter = { value: textures.forestLitter };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D woodEarth;
        uniform sampler2D woodLitter;
        varying vec4 vWood;
        varying vec2 vWoodMeta;
        varying vec3 vWoodTint;
        varying vec2 vWoodXZ;
        ${noise}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 terrainLook = diffuseColor.rgb;
        ${blend}
        if (vWoodMeta.x > 0.001) {
          float margin = max(vWood.z, 0.0);
          float scatter = woodNoise(vWoodXZ * 0.39) + 0.31 * woodNoise(vWoodXZ * 1.26);
          float width = 0.10 + 0.59 * woodNoise(vec2(vWood.w * 0.16, sign(vWood.x) * 4.0 + vWoodMeta.y));
          float exposed = (1.0 - smoothstep(width * 0.26, width + 0.07, margin)) * smoothstep(0.23, 0.85, scatter);
          vec3 shoulderSoil = mix(texture2D(woodLitter, vWoodXZ / 3.8).rgb, texture2D(woodEarth, vWoodXZ / 2.2).rgb, 0.55);
          diffuseColor.rgb = mix(diffuseColor.rgb, shoulderSoil * diffuse * vec3(0.94, 0.85, 0.72), exposed * vWoodMeta.x);
        }`)
      .replace('float k = clamp(uSnow * smoothstep', 'float k = clamp(uSnow * (1.0 - 0.45 * trackBare) * smoothstep')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${sheen}`);
  });
}
