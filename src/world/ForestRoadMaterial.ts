import type * as THREE from 'three';
import type { Textures } from '../core/textures';

const noise = /* glsl */ `
  float floorHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float floorNoise(vec2 p) {
    vec2 cell = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(floorHash(cell), floorHash(cell + vec2(1, 0)), f.x),
               mix(floorHash(cell + vec2(0, 1)), floorHash(cell + vec2(1, 1)), f.x), f.y);
  }
`;

export function shadeUrmanlyTerrain(mat: THREE.MeshLambertMaterial, textures: Textures, village: number): void {
  const snow = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    snow.call(mat, shader, renderer);
    shader.uniforms.urmanlySoil = { value: textures.urmanlySoil };
    shader.uniforms.forestLitter = { value: textures.forestLitter };
    shader.uniforms.gravelMouth = { value: textures.gravel };
    shader.uniforms.urmanlyStation = { value: village };
    const varyings = /* glsl */ `
      varying vec2 vStreetWear;
      varying vec2 vForestXZ;
      varying vec4 vForestLane;
      varying vec2 vForestGround;
    `;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 streetWear;
        attribute vec4 forestLane;   // station, lateral, primary centre, bypass centre
        attribute vec2 forestGround; // lane reach, shared wetness
        ${varyings}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vStreetWear = streetWear;
        vForestXZ = position.xz;
        vForestLane = forestLane;
        vForestGround = forestGround;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D urmanlySoil;
        uniform sampler2D forestLitter;
        uniform sampler2D gravelMouth;
        uniform float urmanlyStation;
        ${varyings}
        ${noise}
        float forestWheel(float distanceToLane, float ragged) {
          return 1.0 - smoothstep(0.13, 0.52, abs(distanceToLane - 0.72) + ragged);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 terrain = diffuseColor.rgb;
        vec3 soil = texture2D(urmanlySoil, vForestXZ / 4.6).rgb;
        float wear = vStreetWear.x;
        float grain = clamp((soil.r - 0.46) * 3.4, -0.33, 0.33);
        float bare = smoothstep(0.12, 0.90, wear + grain * (4.0 * wear * (1.0 - wear)));
        vec3 villageEarth = diffuse * soil;
        diffuseColor.rgb = mix(terrain, villageEarth * vStreetWear.y, bare);

        float s = vForestLane.x, lat = vForestLane.y;
        float toVillage = s - urmanlyStation;
        float forest = vForestGround.x * (1.0 - smoothstep(3.0, 30.0, toVillage));
        if (forest > 0.001) {
          float wet = vForestGround.y;
          float macro = floorNoise(vForestXZ * 0.067);
          float groundNoise = 0.63 * floorNoise(vForestXZ * 0.43) + 0.37 * floorNoise(vForestXZ * 1.36);
          float fine = floorNoise(vForestXZ * 3.2);
          float edge = 1.14 * (groundNoise - 0.5) + 0.32 * (fine - 0.5);
          float wander = 0.20 * (floorNoise(vec2(s * 0.23, lat * 0.37)) - 0.5);
          float primaryDist = abs(lat - vForestLane.z + wander);
          float bypass = abs(lat - vForestLane.w - wander);
          float fork = smoothstep(0.38, 1.20, abs(vForestLane.z - vForestLane.w));
          float mainPath = 1.0 - smoothstep(1.26, 2.35, primaryDist + edge);
          float bypassPath = fork * (1.0 - smoothstep(1.18, 2.14, bypass + edge));
          float path = max(mainPath, bypassPath);
          float wheel = max(forestWheel(primaryDist, edge * 0.29), fork * forestWheel(bypass, edge * 0.32));
          float crown = max(1.0 - smoothstep(0.20, 0.62, primaryDist + edge * 0.2),
                            fork * (1.0 - smoothstep(0.16, 0.53, bypass + edge * 0.2)));

          // Moss and soil interrupt each other at both the wheel paths and their fringes.
          float opening = smoothstep(0.29, 0.74, groundNoise + 0.3 * (macro - 0.5));
          float tread = max(path * mix(0.19, 0.76, opening), wheel * mix(0.61, 0.98, opening));
          tread *= 1.0 - crown * smoothstep(0.35, 0.68, groundNoise) * mix(0.92, 0.12, wet);
          float litter = (1.0 - smoothstep(1.34, 4.42, min(primaryDist, mix(5.0, bypass, fork)) + 2.4 * (macro - 0.5) + edge));
          litter *= smoothstep(0.18, 0.68, groundNoise + 0.5 * (macro - 0.5)) * (1.0 - wheel * 0.8);
          vec3 duff = texture2D(forestLitter, vForestXZ / 3.8).rgb * diffuse;
          vec3 woodland = mix(terrain, duff, litter);
          vec3 compact = villageEarth * vec3(0.51, 0.41, 0.36) * mix(0.68, 1.16, macro);
          compact *= mix(0.89, 1.12, fine) * (1.0 - wheel * mix(0.24, 0.43, macro));
          compact = mix(compact, mix(compact * 0.35, vec3(0.070, 0.066, 0.062) * diffuse, groundNoise), wet * 0.80);
          tread = max(tread, wet * mainPath * 0.79);
          woodland = mix(woodland, compact, tread);

          float lane = 1.0 - smoothstep(1.63, 2.65, abs(lat) + edge * 0.68);
          vec3 villageLane = mix(terrain, villageEarth * (0.85 + 0.20 * groundNoise - wheel * 0.19), lane);
          float streetTakeover = smoothstep(-2.0, 18.0, toVillage);
          villageLane = mix(villageLane, diffuseColor.rgb, streetTakeover);
          float toStreet = smoothstep(-61.0, 23.0, toVillage);
          vec3 laneColor = mix(woodland, villageLane, toStreet);

          // Join the short gravel entrance at its original station and UVs.
          float mouth = (1.0 - smoothstep(48.0, 79.0, s)) * (1.0 - smoothstep(1.84, 2.37, abs(lat) + edge * 0.46));
          if (mouth > 0.0) {
            vec3 gravel = texture2D(gravelMouth, vec2(0.5 + lat / 4.8, s / 4.0)).rgb * diffuse;
            laneColor = mix(laneColor, gravel * 0.96, mouth);
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, laneColor, forest);
          bare = mix(bare, max(max(tread, mouth), lane * toStreet), forest);
        }`)
      .replace('float k = clamp(uSnow * smoothstep', 'float k = clamp(uSnow * (1.0 - 0.23 * bare) * smoothstep')
      .replace('vec3 sc = uSnowColor *', 'vec3 sc = mix(uSnowColor, uSnowColor * 0.86, bare) *');
  };
  mat.customProgramCacheKey = () => 'urmanly-forest-and-snow';
}

export function shadeHuntersMire(mat: THREE.MeshLambertMaterial): void {
  const snow = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    snow.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 hunterTrack;\nvarying vec3 vHunterTrack;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvHunterTrack = hunterTrack;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vHunterTrack;\n${noise}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float mire = vHunterTrack.z;
        vec2 track = vHunterTrack.xy;
        float churn = floorNoise(track * vec2(2.1, 6.1));
        float streak = floorNoise(track * vec2(0.46, 15.0));
        float rutDrift = 0.08 * sin((track.x - 200.0) * 0.31);
        float rut = min(abs(track.y + 1.04 - rutDrift), abs(track.y - 0.19 - rutDrift));
        float treadCoord = (track.x + 0.56 * rut) * 5.1 + churn * 0.52;
        float lug = smoothstep(0.18, 0.38, fract(treadCoord)) * (1.0 - smoothstep(0.56, 0.76, fract(treadCoord)));
        lug *= 1.0 - smoothstep(0.15, 0.55, fwidth(treadCoord));
        float lugs = lug * (1.0 - smoothstep(0.12, 0.34, rut)) * 0.24;
        vec3 clay = mix(vec3(0.044, 0.039, 0.033), vec3(0.113, 0.103, 0.088), churn * 0.7 + streak * 0.3);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * clay * (1.0 - lugs), mire * 0.91);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float grazing = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
        float film = (1.0 - smoothstep(0.07, 0.39, rut + (churn - 0.5) * 0.13))
          * smoothstep(0.21, 0.77, streak * 0.65 + churn * 0.35);
        float slick = smoothstep(0.23, 0.88, mire) * (0.14 + 0.86 * film) * (1.0 - uSnow);
        totalEmissiveRadiance += vec3(0.058, 0.073, 0.081) * grazing * slick * sqrt(diffuse);`);
  };
  mat.customProgramCacheKey = () => 'hunters-clay-and-snow';
}

export function shadeForestPuddles(mat: THREE.MeshBasicMaterial, rise: { value: number }): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.puddleRise = rise;
    const varyings = 'varying vec2 vPoolEdge;\nvarying vec2 vPoolXZ;';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 poolEdge;
        uniform float puddleRise;
        ${varyings}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vPoolEdge = poolEdge;
        vPoolXZ = position.xz;
        transformed.y += poolEdge.x * (clamp(puddleRise, -0.018, 0.023) - puddleRise);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${varyings}\n${noise}`)
      .replace('#include <alphatest_fragment>', `
        if (vPoolEdge.x > 0.5) {
          float ragged = 0.24 * (floorNoise(vPoolXZ * 3.2) - 0.5);
          float silt = floorNoise(vPoolXZ * 1.12) * 0.7 + floorNoise(vPoolXZ * 5.1) * 0.3;
          diffuseColor.rgb *= mix(vec3(0.55, 0.45, 0.35), vec3(0.96), smoothstep(0.23, 0.74, silt));
          diffuseColor.a *= (0.49 + 0.45 * silt) * (1.0 - smoothstep(0.49, 0.94, vPoolEdge.y + ragged));
        }
        #include <alphatest_fragment>`);
  };
  mat.customProgramCacheKey = () => 'puddle-sheet-with-forest-edges';
}
