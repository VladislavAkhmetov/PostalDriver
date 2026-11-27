import { lerp, noise2, smoothstep } from '../core/math';

interface HomeForestProfile {
  left: number;
  right: number;
  bypass: number;
  main: number;
  wet: number;
  weight: number;
}

/** The home-road formation and its two tracks, in the highway-to-village road frame. */
export function homeForestProfile(s: number, village: number, hollow: number): HomeForestProfile {
  const weight = smoothstep(45, 88, s) * (1 - smoothstep(village - 48, village - 8, s));
  const d = s - hollow;
  const fork = smoothstep(-34, -12, d) * (1 - smoothstep(35, 70, d)) * weight;
  const main = 0.14 * Math.sin(d / 21) * fork;
  const bypass = main - 4.85 * fork;
  const wet = smoothstep(-29, -14, d) * (1 - smoothstep(25, 45, d)) * weight;
  return { left: 2 - bypass + 0.14 * wet, right: 2 + 0.14 * wet, bypass, main, wet, weight };
}

/** Soft clay reaches the outer wheel of the main track and fades across the divider. */
export function homeForestWetAt(profile: HomeForestProfile, lat: number): number {
  return profile.wet * (1 - smoothstep(1.2, 2.45, Math.abs(lat - profile.main)));
}

/** The raised, compacted outside line emerges as the two tracks separate. */
export function homeForestBypassAt(profile: HomeForestProfile, lat: number): number {
  const separation = profile.main - profile.bypass;
  return smoothstep(0.55, 3.15, separation) * (1 - smoothstep(1.35, 2.3, Math.abs(lat - profile.bypass)));
}

export function homeForestShoulder(s: number, side: number, weight: number): number {
  return lerp(2.6, 4.8 + (noise2(s * 0.045, side + 8, 713) - 0.5) * 2.4, weight);
}

/** A wandering crossfall shared by the track and the surrounding forest floor. */
export function homeForestCrossfall(s: number, lat: number): number {
  const slope = (noise2(s * 0.022, 5.5, 718) - 0.5) * 0.12;
  const side = (noise2(s * 0.05, Math.sign(lat) + 4, 719) - 0.5) * 0.035;
  return lat * (slope + side * smoothstep(0.8, 4, Math.abs(lat)));
}

/** Shallow, independently wandering wheel impressions on the dry forest floor. */
export function homeForestDryRelief(s: number, lat: number): number {
  const side = lat < 0 ? -1 : 1;
  const drift = (noise2(s * 0.08, side, 720) - 0.5) * 0.22;
  const depth = lerp(0.033, 0.073, noise2(s * 0.12, side, 721));
  const wheel = (Math.abs(lat) - 0.72 - drift) / 0.29;
  return -depth * Math.exp(-(wheel ** 2));
}
