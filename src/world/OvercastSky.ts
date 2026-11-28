/** Low cloud layers move at different speeds across the same unbroken ceiling. */
export const overcastSkyGLSL = /* glsl */ `
vec3 rainDeck(vec3 direction, vec3 zenithColor, vec3 horizonColor, float seconds) {
  vec3 d = normalize(direction);
  float up = max(d.y, 0.0);
  vec2 p = d.xz / (0.14 + up);
  vec2 drift = vec2(0.014, 0.004) * seconds;
  vec2 high = p * 0.73 + drift;
  float shelf = fbm(high + 0.43 * n(high * 1.67 + vec2(8.1, 1.3)));
  vec2 low = p * vec2(1.54, 1.20) + vec2(0.025, 0.009) * seconds + vec2(6.4, 2.1);
  float rag = fbm(low);
  float grain = n(low * 3.8 + vec2(9.2, 3.7));
  float light = smoothstep(0.29, 0.68, shelf);
  vec3 ceiling = mix(zenithColor * 0.61, horizonColor * 1.14, light);
  float scraps = smoothstep(0.42, 0.65, rag + 0.07 * (grain - 0.5));
  vec3 underside = mix(zenithColor * 0.52, horizonColor * 0.53, grain);
  ceiling = mix(ceiling, underside, scraps * 0.77);
  float distanceHaze = 1.0 - smoothstep(0.0, 0.18, up);
  return mix(ceiling, mix(horizonColor, zenithColor, 0.10), distanceHaze * 0.72);
}
`;
