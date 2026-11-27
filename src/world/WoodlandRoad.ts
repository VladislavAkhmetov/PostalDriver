import { lerp, noise2, smoothstep } from '../core/math';
import { hunterMireBanks } from './HuntersMire';
import type { Road, Spot, Zone } from './Ground';

interface WetSite {
  center: number;
  radius: number;
  side: -1 | 1;
  saturation: number;
  skew?: number;
  pools?: boolean;
}

interface Track {
  seed: number;
  sites: readonly WetSite[];
}

const tracks = new WeakMap<Road, Track>();
const loopRoads = new Set(['forest-bypass', 'mud-bypass', 'forestry-ring']);
const spurRoads = new Set(['apiary', 'camp-road', 'hunters-track']);

function track(road: Road): Track | undefined {
  const { id, length } = road;
  if (id !== 'main' && !loopRoads.has(id) && !spurRoads.has(id)) return undefined;
  const cached = tracks.get(road);
  if (cached) return cached;
  let seed = 340;
  let sites: WetSite[];
  switch (id) {
    case 'main': {
      const fork = road.zones[2].from;
      const north = road.zones[4].from;
      const east = road.zones[7].from;
      sites = [
        { center: fork + 204, radius: 25, side: -1, saturation: 0.93, skew: 5, pools: true },
        { center: fork + 460, radius: 19, side: 1, saturation: 0.79, skew: -9 },
        // A low-sided hollow at the old pursuit obstacle still rewards using the firm edge.
        { center: fork + 540, radius: 27, side: -1, saturation: 1, pools: true },
        { center: north + 224, radius: 26, side: 1, saturation: 0.96, pools: true },
        { center: north + 334, radius: 17, side: -1, saturation: 0.73, skew: 7 },
        { center: north + 524, radius: 34, side: -1, saturation: 0.91, skew: 3, pools: true },
        { center: east + 54, radius: 20, side: 1, saturation: 0.88, pools: true },
      ];
      break;
    }
    case 'forest-bypass':
      seed = 347;
      sites = [
        { center: length * 0.24, radius: 23, side: 1, saturation: 0.56, skew: 4 },
        { center: length * 0.74, radius: 29, side: -1, saturation: 0.68 },
      ];
      break;
    case 'forestry-ring':
      seed = 353;
      sites = [
        { center: length * 0.17, radius: 25, side: -1, saturation: 0.67 },
        { center: length * 0.4, radius: 38, side: 1, saturation: 0.92, skew: 4, pools: true },
        { center: length * 0.74, radius: 20, side: -1, saturation: 0.81, skew: -5, pools: true },
      ];
      break;
    case 'mud-bypass':
      seed = 359;
      sites = [{ center: length * 0.6, radius: 33, side: -1, saturation: 0.67, skew: 3 }];
      break;
    case 'hunters-track':
      seed = 367;
      sites = [
        { center: 87, radius: 24, side: 1, saturation: 0.7, skew: -4 },
        { center: 324, radius: 32, side: -1, saturation: 0.75, pools: true },
      ];
      break;
    case 'apiary':
      seed = 373;
      sites = [
        { center: length * 0.3, radius: 26, side: 1, saturation: 0.56 },
        { center: length * 0.64, radius: 31, side: -1, saturation: 0.85, skew: 7, pools: true },
      ];
      break;
    default: // camp-road
      seed = 379;
      sites = [{ center: length * 0.57, radius: 24, side: 1, saturation: 0.72, skew: -8 }];
  }
  const result = { seed, sites };
  tracks.set(road, result);
  return result;
}

/** Tracks and grade disappear into the hunters' clearing before the last road sample. */
export function woodlandEndFade(road: Road, s: number): number {
  return road.id === 'hunters-track' ? smoothstep(9, 72, road.length - s) : 1;
}

/** The approach into Kainly shares the surrounding grade on both sides of its gravel lane. */
export function kaiynlyVergeWeight(road: Road, s: number): number {
  if (road.id !== 'stub' || s > road.length) return 0;
  const zone = road.zones[road.zones.length - 1];
  if (zone?.surface !== 'gravel' || zone.tag !== 'fields' || s >= zone.to) return 0;
  return smoothstep(0, 28, s - zone.from);
}

/** Ordinary unsealed tracks share the grade of the surrounding ground. */
export function ruralTrackGroundWeight(road: Road, s: number): number {
  const zone = road.zoneAt(s);
  if (zone.surface !== 'dirt' && zone.surface !== 'mud') return 0;
  switch (road.id) {
    case 'home-road':
      return 0;
    case 'main': {
      const deck = road.zones[6];
      const fromDeck = Math.max(deck.from - s, s - deck.to);
      return smoothstep(0, 30, s - road.zones[2].from) * smoothstep(9, 47, fromDeck);
    }
    case 'stub':
      return smoothstep(0, 30, s - zone.from) * smoothstep(0, 30, zone.to - s);
    case 'hunters-track':
      return smoothstep(7, 33, s) * (1 - smoothstep(90, 129, s) * (1 - smoothstep(270, 301, s)))
        * smoothstep(72, 107, road.length - s);
    case 'field-road':
      return smoothstep(5, 33, s) * smoothstep(5, 33, road.length - s);
    case 'apiary':
    case 'camp-road':
      return smoothstep(7, 33, s);
    default: {
      const join = road.woodlandJoinAt;
      const link = join === undefined ? 1 : smoothstep(8, 35, Math.abs(s - join));
      return link * smoothstep(7, 33, s) * smoothstep(7, 33, road.length - s);
    }
  }
}

/** Woodland earth and planted verge treatment. Asphalt retains its original driving profile. */
export function woodlandRoadWeight(road: Road, s: number): number {
  const z = road.zoneAt(s);
  if (road.id === 'main') {
    if (z.tag === 'rural') {
      const fromTown = s - z.from;
      const beforeRail = smoothstep(330, 406, fromTown) * (1 - smoothstep(476, 502, fromTown));
      return Math.max(beforeRail, smoothstep(559, 604, fromTown));
    }
    if (z.tag === 'forest') {
      if (z === road.zones[4]) return 1 - smoothstep(z.to - 45, z.to - 10, s);
      if (z === road.zones[7]) return smoothstep(z.from + 22, z.from + 47, s);
      return 1;
    }
    if (z === road.zones[3]) return Math.max(1 - smoothstep(0, 27, s - z.from), 1 - smoothstep(0, 23, z.to - s));
    if (z === road.zones[8]) return 1 - smoothstep(0, 26, s - z.from);
    return 0;
  }
  if (road.id === 'stub' && z.surface === 'asphalt') return 1 - smoothstep(25, 120, s);
  if (road.id === 'village-lane') return 1 - smoothstep(27, 58, Math.min(s, road.length - s));
  if (!loopRoads.has(road.id) && !spurRoads.has(road.id)) return 0;
  if (road.id === 'mud-bypass') return smoothstep(0, 27, road.length - s);
  if (road.id !== 'hunters-track') return 1;
  return (1 - hunterMireBanks(s)) * (1 - smoothstep(129, 158, s) * (1 - smoothstep(244, 270, s)));
}

/** Grade the mouths of adjoining roads into the same apron, retaining their lane materials. */
export function woodlandVergeWeight(road: Road, s: number): number {
  const weight = woodlandRoadWeight(road, s);
  if (road.id === 'cemetery') return smoothstep(0, 22, road.length - s);
  const zone = road.zoneAt(s);
  if (road.id === 'stub' && zone.tag === 'bor') {
    return smoothstep(0, 24, s - zone.from) * smoothstep(0, 24, zone.to - s);
  }
  if (road.id === 'quarry' && road.woodlandJoinAt !== undefined) {
    // The field link joins halfway down this lane. The quarry's rim has its own graded slope.
    return smoothstep(4, 27, s) * smoothstep(17, 44, road.length - s)
      * smoothstep(9, 27, Math.abs(s - road.woodlandJoinAt));
  }
  if (road.id === 'kolkhoz' || road.id === 'khutor-road') {
    return 1 - smoothstep(12, 43, s);
  }
  if (road.id === 'main' && road.zoneAt(s) === road.zones[3]) {
    return Math.max(weight, 1 - smoothstep(59, 85, s - road.zones[3].from));
  }
  return weight;
}

/** Replacement for generic holes and washouts, fading across the boundaries to the old road. */
export function woodlandDrivingWeight(road: Road, s: number, z = road.zoneAt(s)): number {
  if (z.surface !== 'dirt') return 0;
  if (road.id === 'hunters-track') return 1 - smoothstep(130, 158, s) * (1 - smoothstep(244, 271, s));
  if (road.id === 'main') {
    if (z === road.zones[2]) return 1;
    if (z === road.zones[4]) return 1 - smoothstep(z.to - 27, z.to - 3, s);
    if (z === road.zones[7]) return smoothstep(z.from + 14, z.from + 27, s);
    return woodlandRoadWeight(road, s);
  }
  if (road.woodlandJoinAt !== undefined) return smoothstep(1, 13, Math.abs(s - road.woodlandJoinAt));
  return loopRoads.has(road.id) || spurRoads.has(road.id) ? 1 : 0;
}

function span(site: WetSite, s: number): number {
  return 1 - smoothstep(0.23 * site.radius, site.radius, Math.abs(s - site.center));
}

/** Signed lateral centre of the firm wheel lines, metres to the right of the centreline. */
export function woodlandLine(road: Road, s: number): number {
  const weight = woodlandDrivingWeight(road, s);
  const profile = weight > 0 ? track(road) : undefined;
  if (!profile) return 0;
  let center = (noise2(s * 0.032, 1.1, profile.seed) - 0.5) * 0.42;
  for (const site of profile.sites) {
    // The worn line moves early enough to be followed without a sudden turn.
    center = lerp(center, -site.side * lerp(0.38, 0.71, site.saturation), span(site, s));
  }
  return center * weight * woodlandEndFade(road, s);
}

/** Moisture on the low side of the formed track, before weather or surface modifiers. */
export function woodlandWetness(road: Road, s: number, lat: number): number {
  const profile = track(road);
  if (!profile) return 0;
  let wet = 0;
  for (const site of profile.sites) {
    const cutS = s - (site.skew ?? 0) * (lat * site.side - 1);
    const across = smoothstep(-0.08, 1.2, lat * site.side);
    wet = Math.max(wet, site.saturation * span(site, cutS) * across);
  }
  return wet;
}

/** Variable width beyond the nominal lane edge into the bordering grade. */
export function woodlandShoulderWidth(road: Road, s: number, side: -1 | 1): number {
  const wet = woodlandWetness(road, s, side * 1.55);
  const width = 7.5 + 2.3 * (noise2(s * 0.043, side * 3.7, 384) - 0.5) + wet * 1.1;
  return lerp(lerp(2.6, width, woodlandVergeWeight(road, s)), 4.2, ruralTrackGroundWeight(road, s));
}

export function woodlandCrossfall(road: Road, s: number): number {
  const seed = track(road)?.seed ?? 387;
  return (noise2(s * 0.023, 2.1, seed + 10) - 0.5) * 0.09;
}

/** Shallow dry wheel wear and relief under the wet wheel, including diagonal washes. */
export function woodlandRelief(road: Road, s: number, lat: number, half: number): number {
  const seed = track(road)!.seed;
  const wet = woodlandWetness(road, s, lat);
  const a = Math.abs(lat - woodlandLine(road, s));
  const dryRut = (0.027 + 0.019 * noise2(s * 0.08, Math.sign(lat), seed + 1))
    * Math.exp(-(((a - 0.72) / 0.22) ** 2));
  const wetRut = Math.exp(-(((Math.abs(lat) - 1.19) / 0.43) ** 2));
  const crown = 0.02 * Math.exp(-((a / 0.42) ** 2)) - 0.012 * (lat / half) ** 2;
  const grit = (noise2(s * 0.34, lat * 0.84, seed + 2) - 0.5) * 0.028;
  const swells = (noise2(s * 0.075, 3.2, seed + 3) - 0.5) * 0.048;
  return (woodlandCrossfall(road, s) * lat + crown + grit + swells - dryRut - wet * (0.058 + 0.097 * wetRut))
    * woodlandEndFade(road, s);
}

export function woodlandPuddles(road: Road): Spot[] {
  const pools: Spot[] = [];
  for (const site of track(road)?.sites ?? []) {
    if (!site.pools) continue;
    pools.push(
      { s: site.center - 8, lat: 1.18 * site.side, r: 0.38, depth: 0.071, len: 8 },
      { s: site.center + 3, lat: 1.15 * site.side, r: 0.49, depth: 0.096, len: 10 },
    );
  }
  return pools;
}
