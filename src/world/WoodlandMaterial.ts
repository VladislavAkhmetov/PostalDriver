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
  float ruralWheelStroke(float lat, float grain) {
    return 1.0 - smoothstep(0.10, 0.30 + 0.07 * grain, abs(abs(lat) - 0.725));
  }
`;

const vary = /* glsl */ `
  attribute vec4 woodland; // lat from the worn line, wetness, edge, station
  attribute vec3 woodMeta; // mix, salt, rural-only weight
  attribute vec3 woodTint;
  attribute vec3 ruralTrack; // margin, bypass offset or gravel shade, bypass wear or negative gravel weight
  varying vec4 vWood;
  varying vec3 vWoodMeta;
  varying vec3 vWoodTint;
  varying vec3 vRuralTrack;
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
    float salt = abs(vWoodMeta.y) * 17.0;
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
    float rural = clamp(vWoodMeta.z, 0.0, 1.0);
    if (rural > 0.001) {
      // Both meshes sample one band of loam and turf across the nominal strip edge.
      float margin = vRuralTrack.x;
      float soilNoise = woodNoise(world * 0.48 + salt);
      float grain = woodNoise(world * 1.62 + salt);
      float stretch = (sideN - 0.5) * 1.15 + (tongue - 0.5) * 0.85;
      float waviness = stretch + (speckle - 0.5) * 0.85 + (soilNoise - 0.5) * 0.70 + (grain - 0.5) * 0.35;
      float turf = smoothstep(-0.52, 0.48, margin + waviness - 0.52 * wet);
      float wheel = ruralWheelStroke(lat + (tongue - 0.5) * 0.14 + (soilNoise - 0.5) * 0.08, soilNoise * 0.6 + grain * 0.4);
      float shiftedLat = lat - vRuralTrack.y + (soilNoise - 0.5) * 0.06;
      float bypass = vRuralTrack.z;
      float bypassTrack = smoothstep(0.01, 0.42, bypass);
      float bypassBand = ruralWheelStroke(shiftedLat, grain) * bypassTrack;
      float bypassCore = (1.0 - smoothstep(0.05, 0.19 + 0.04 * grain, abs(abs(shiftedLat) - 0.725))) * bypassTrack;
      float firmEdge = (1.0 - smoothstep(0.62, 1.15, abs(shiftedLat))) * bypassTrack;
      vec3 kept = diffuseColor.rgb;
      kept *= mix(vec3(1.0), vec3(0.77, 0.73, 0.67), wheel * mix(0.28, 0.56, wet));
      float rimWet = clamp(wet + (soilNoise - 0.5) * 0.16, 0.0, 1.0);
      float rim = smoothstep(0.16, 0.48, rimWet) * (1.0 - smoothstep(0.52, 0.88, rimWet));
      kept = mix(kept, kept * vec3(0.68, 0.71, 0.67), rim * 0.42);
      vec3 bankEarth = mix(loam, loamWide, 0.42) * diffuse;
      vec3 edgeEarth = bankEarth * mix(vec3(0.76, 0.71, 0.60), vec3(0.98, 0.94, 0.82), soilNoise);
      edgeEarth *= mix(vec3(1.0), vec3(0.56, 0.54, 0.50), wet * 0.72);
      float soilReach = smoothstep(-1.45, -0.06, margin + waviness * 0.65 * (1.0 - smoothstep(-0.45, -0.05, margin)));
      vec3 ruralSoil = mix(kept, edgeEarth, soilReach);
      vec3 packedEarth = bankEarth * mix(vec3(0.88, 0.80, 0.64), vec3(1.06, 0.97, 0.80), grain);
      vec3 rutEarth = bankEarth * mix(vec3(0.56, 0.51, 0.43), vec3(0.70, 0.65, 0.55), soilNoise);
      vec3 trackEarth = mix(packedEarth, rutEarth, bypassCore * 0.72);
      ruralSoil = mix(ruralSoil, packedEarth, firmEdge * 0.22);
      ruralSoil = mix(ruralSoil, trackEarth, bypassBand * 0.82);
      turf *= 1.0 - clamp(bypassBand * 0.90 + firmEdge * 0.22, 0.0, 0.94);
      vec3 ruralGrass = texture2D(woodGrass, world / 6.0).rgb * vWoodTint * diffuse;
      ruralGrass = mix(ruralGrass, terrainLook, smoothstep(0.24, 1.45, margin));
      vec3 ruralCol = mix(ruralSoil, ruralGrass, turf);
      wood = mix(wood, ruralCol, rural);
      grass = mix(grass, turf, rural);
      tracks = mix(tracks, max(wheel, bypassBand), rural);
    }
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
        vRuralTrack = ruralTrack;
        vWoodXZ = position.xz;`);
    edit(shader);
  };
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}wood-${key}-flush`;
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
        varying vec3 vWoodMeta;
        varying vec3 vWoodTint;
        varying vec3 vRuralTrack;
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
export function shadeWoodlandVerge(
  mat: THREE.MeshLambertMaterial,
  textures: Textures,
  grass: { value: THREE.Texture },
): void {
  attach(mat, 'verge', (shader) => {
    shader.uniforms.woodEarth = { value: textures.woodlandEarth };
    shader.uniforms.woodLitter = { value: textures.forestLitter };
    shader.uniforms.woodGrass = grass;
    shader.uniforms.kaiGravel = { value: textures.gravel };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D woodEarth;
        uniform sampler2D woodLitter;
        uniform sampler2D woodGrass;
        uniform sampler2D kaiGravel;
        varying vec4 vWood;
        varying vec3 vWoodMeta;
        varying vec3 vWoodTint;
        varying vec3 vRuralTrack;
        varying vec2 vWoodXZ;
        ${noise}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 terrainLook = diffuseColor.rgb;
        ${blend}
        float legacyMix = vWoodMeta.x * (1.0 - vWoodMeta.z);
        if (legacyMix > 0.001 && vWoodMeta.y < 0.0) {
          float margin = max(vWood.z, 0.0);
          float salt = abs(vWoodMeta.y);
          float n1 = woodNoise(vec2(vWood.w * 0.09, vWood.x * 0.41 + sign(vWood.x) * 3.0 + salt * 8.0));
          float n2 = woodNoise(vWoodXZ * 0.22 + salt);
          float n3 = woodNoise(vWoodXZ * 0.71 + 4.0);
          float tongue = smoothstep(0.58, 0.88, n1);
          float fade = 1.0 - smoothstep(0.04 + 0.28 * n1, 0.62 + 0.85 * n3, margin);
          float soilPatch = smoothstep(0.36, 0.74, n2 * 0.62 + n3 * 0.38) * (1.0 - tongue * 0.92);
          vec3 shoulderSoil = mix(texture2D(woodLitter, vWoodXZ / 4.2).rgb, texture2D(woodEarth, vWoodXZ / 2.6).rgb, 0.42 + 0.46 * n3);
          shoulderSoil *= mix(vec3(0.70, 0.62, 0.50), vec3(1.08, 0.98, 0.84), n2);
          diffuseColor.rgb = mix(diffuseColor.rgb, shoulderSoil * diffuse * vec3(0.90, 0.82, 0.68), fade * soilPatch * legacyMix);
        } else if (legacyMix > 0.001) {
          float margin = max(vWood.z, 0.0);
          float scatter = woodNoise(vWoodXZ * 0.39) + 0.31 * woodNoise(vWoodXZ * 1.26);
          float width = 0.10 + 0.59 * woodNoise(vec2(vWood.w * 0.16, sign(vWood.x) * 4.0 + vWoodMeta.y));
          float exposed = (1.0 - smoothstep(width * 0.26, width + 0.07, margin)) * smoothstep(0.23, 0.85, scatter);
          vec3 shoulderSoil = mix(texture2D(woodLitter, vWoodXZ / 3.8).rgb, texture2D(woodEarth, vWoodXZ / 2.2).rgb, 0.55);
          diffuseColor.rgb = mix(diffuseColor.rgb, shoulderSoil * diffuse * vec3(0.94, 0.85, 0.72), exposed * legacyMix);
        }
        // Negative rural weight selects a gravel verge and shares the carriage-edge shade.
        // The kerb keeps the road texture; stones and earth fray into local grass in short tongues.
        if (vRuralTrack.z < 0.0) {
          float kai = -vRuralTrack.z;
          float margin = max(vRuralTrack.x, 0.0);
          float s = vWood.w;
          float side = vWood.x >= 0.0 ? 1.0 : -1.0;
          float halfWidth = max(abs(vWood.x) - margin, 0.75);
          vec2 gUv = vec2((vWood.x / halfWidth + 1.0) * 0.5, s / 4.0);
          vec3 stones = texture2D(kaiGravel, gUv).rgb * diffuse * vRuralTrack.y;
          float nA = woodNoise(vec2(s * 0.17, side * 2.6));
          float nB = woodNoise(vec2(s * 0.46 + side * 4.0, side * 9.0));
          float nC = woodNoise(vWoodXZ * 0.37 + vec2(side, 1.7));
          float nD = woodNoise(vec2(s * 0.083, side * 6.3));
          // Broad fans of spilled gravel alternate with narrow stretches of intact sod.
          float fan = smoothstep(0.32, 0.76, 0.74 * nD + 0.26 * nA);
          float reach = 0.08 + 1.55 * fan + 0.55 * smoothstep(0.45, 0.86, nB);
          float grit = woodNoise(vWoodXZ * 5.4);
          float distanceToTurf = margin - reach + (nC - 0.5) * 0.9 + (grit - 0.5) * 0.20;
          float cover = (1.0 - smoothstep(-0.52, 0.32, distanceToTurf)) * (1.0 - smoothstep(0.02, 0.35, margin) * 0.32 * nC);
          cover = max(cover, 1.0 - smoothstep(0.0, 0.13, margin));
          float earth = smoothstep(0.04, 0.72, margin) * (0.20 + 0.68 * nC);
          vec3 soil = texture2D(woodEarth, vWoodXZ / 2.5).rgb * diffuse;
          soil *= mix(vec3(0.72, 0.64, 0.52), vec3(1.0, 0.92, 0.8), woodNoise(vWoodXZ * 1.35));
          vec3 fringe = mix(stones, soil, earth * 0.75);
          float looseStones = smoothstep(0.64, 0.83, grit) * (1.0 - smoothstep(0.12, 0.88, distanceToTurf));
          diffuseColor.rgb = mix(diffuseColor.rgb, fringe, cover * kai);
          diffuseColor.rgb = mix(diffuseColor.rgb, stones, looseStones * (1.0 - cover) * kai * 0.82);
        }`)
      .replace('float k = clamp(uSnow * smoothstep', 'float k = clamp(uSnow * (1.0 - 0.45 * trackBare) * smoothstep')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${sheen}`);
  });
}
