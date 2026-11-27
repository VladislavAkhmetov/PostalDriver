import { lerp, smoothstep } from '../core/math';
import type { Spot } from './Ground';

export const HUNTER_MIRE_CENTER = 200;

/** The forest floor rises gradually to the banks on approach to the hollow. */
export function hunterMireBanks(s: number): number {
  return smoothstep(129, 165, s) * (1 - smoothstep(235, 270, s));
}

export function hunterMireSpan(s: number): number {
  const d = s - HUNTER_MIRE_CENTER;
  return smoothstep(-30, -14, d) * (1 - smoothstep(13, 32, d));
}

/** Clay and water collect on the lower left of the track toward the clearing. */
export function hunterMire(s: number, lat: number): number {
  const span = hunterMireSpan(s);
  if (span === 0) return 0;
  const drift = 0.09 * Math.sin((s - HUNTER_MIRE_CENTER) * 0.24);
  return span * lerp(1, 0.08, smoothstep(-0.38, 0.87, lat - drift));
}

/** Depth of the two clay ruts and the off-camber grade, before adding the pools. */
export function hunterMireRelief(s: number, lat: number): number {
  const d = s - HUNTER_MIRE_CENTER;
  const drift = 0.08 * Math.sin(d * 0.31);
  const left = (lat + 1.04 - drift) / 0.35;
  const inner = (lat - 0.19 - drift) / 0.32;
  const slope = 0.069 + 0.024 * Math.sin(d * 0.18 + 0.6);
  return slope * lat - 0.16 * Math.exp(-(left ** 2)) - 0.115 * Math.exp(-(inner ** 2))
    + 0.027 * Math.sin(d * 0.67 + lat * 1.2);
}

// Each pool stays within the road's seven-metre search radius for spot relief.
export const HUNTER_MIRE_PUDDLES: readonly Spot[] = [
  { s: HUNTER_MIRE_CENTER - 17, lat: -0.94, r: 0.56, depth: 0.103, len: 7 },
  { s: HUNTER_MIRE_CENTER - 8, lat: -0.83, r: 0.68, depth: 0.124, len: 8.5 },
  { s: HUNTER_MIRE_CENTER, lat: -0.42, r: 0.92, depth: 0.145, len: 7 },
  { s: HUNTER_MIRE_CENTER + 8, lat: -1.03, r: 0.52, depth: 0.118, len: 9 },
  { s: HUNTER_MIRE_CENTER + 17, lat: -0.36, r: 0.64, depth: 0.104, len: 7 },
];
