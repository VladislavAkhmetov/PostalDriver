import type { Road } from './Ground';
import type { Place } from './Props';

const DRIVE_MOUTH = 2.9;

/** Open potholes in the sealed main street, shared by the wheel surface and the broken edges. */
export const TOWN_PITS: [s: number, lat: number, halfLength: number, halfWidth: number][] = [
  [49, -1.75, 0.71, 0.43], [91.5, -1.9, 0.61, 0.52], [145.5, 1.83, 0.94, 0.53],
  [179, -1.73, 0.82, 0.64], [206, 1.46, 0.98, 0.51],
];

/** Main-road distances increase out of Klyuchevsk, so the morning drive approaches from higher s. */
export const TOWN = {
  approachS: 215,
  square: { s: 85, lat: 33.5, from: 80, to: 103 },
  post: { s: 63, lat: 21, doorZ: 6.45, parkingS: 75, parkingLat: 20, pocketEnd: 24.5, arrivalRadius: 13 },
  shop: { s: 110, lat: 20.5, muhaS: 108 },
  bus: { s: 128, lat: 11.8, aliaS: 119, aliaLat: 10.9 },
  hospital: { turnS: 109, signS: 120, signLat: -12.5, gate: 39, court: 59, building: 78, receptionX: 1.4, drop: 65 },
  blocks: [{ s: 70, lat: -35.5 }, { s: 155, lat: -37.5 }, { s: 175, lat: 43.5 }],
} as const;

export function townPlace(road: Road, s: number, lat: number, facing: 'street' | 'outbound' | 'side' = 'street'): Place {
  const f = road.frame(s), side = Math.sign(lat) || 1;
  const rot = facing === 'outbound' ? Math.atan2(f.tx, f.tz) : Math.atan2(-side * f.rx, -side * f.rz);
  return { x: f.x + f.rx * lat, y: f.y, z: f.z + f.rz * lat, rot: rot + (facing === 'side' ? Math.PI : 0) };
}

export function offsetTown(p: Place, x: number, z: number): Place {
  const c = Math.cos(p.rot), s = Math.sin(p.rot);
  return { x: p.x + x * c + z * s, y: p.y, z: p.z - x * s + z * c, rot: p.rot };
}

export interface TownPavement {
  at: Place;
  /** Metres along the driveway from the centre of the main street. */
  lateral: number;
  width: number;
  depth: number;
  grade: { x: number; z: number };
}

function driveway(road: Road, s: number, side: number, from: number, to: number, width: number, slope: number): TownPavement {
  const zone = road.zoneAt(s), edge = zone.width / 2, lat = (from + to) / 2;
  const at = townPlace(road, s, side * lat, 'side');
  at.y += road.detail(s, side * edge, zone) + (lat - edge) * slope;
  const grade = { x: side * (road.frame(s + 2).y - road.frame(s - 2).y) / 4, z: slope };
  return { at, lateral: lat, width, depth: to - from, grade };
}

export function townPavements(road: Road) {
  const { post, shop, bus, hospital } = TOWN;
  return {
    post: driveway(road, post.parkingS, 1, DRIVE_MOUTH, post.pocketEnd, 10.4, 0.015),
    shop: driveway(road, shop.s, 1, DRIVE_MOUTH, 14.8, 13.5, 0.01),
    bus: driveway(road, bus.s, 1, DRIVE_MOUTH, 10, 21, 0),
    hospitalLane: driveway(road, hospital.turnS, -1, DRIVE_MOUTH, hospital.court - 13, 8.4, 0.019),
    hospitalCourt: driveway(road, hospital.turnS, -1, hospital.court - 13, hospital.court + 13, 26, 0.019),
  };
}

export function townPavementContains({ at, width, depth }: TownPavement, x: number, z: number, margin = 0): boolean {
  const dx = x - at.x, dz = z - at.z, c = Math.cos(at.rot), s = Math.sin(at.rot);
  return Math.abs(dx * c - dz * s) <= width / 2 + margin && Math.abs(dx * s + dz * c) <= depth / 2 + margin;
}

export function townPavementHeight({ at, grade }: TownPavement, x: number, z: number): number {
  const dx = x - at.x, dz = z - at.z, c = Math.cos(at.rot), s = Math.sin(at.rot);
  return at.y + grade.x * (dx * c - dz * s) + grade.z * (dx * s + dz * c);
}
