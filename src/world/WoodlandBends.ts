import type { Marks, Road } from './Ground';

// The displacement and its first two derivatives vanish at the ends.
const envelope = (t: number): number => 64 * (t * (1 - t)) ** 3;

function offsetCentreline(road: Road, from: number, to: number, offset: (t: number) => number): void {
  if (from < 0 || to > road.length) return;
  const { samples, spacing } = road;
  // Finish on intact sample rows so frame() also preserves the approaches between rows.
  const first = Math.ceil(from / spacing);
  const last = Math.floor(to / spacing);
  for (let i = first + 1; i < last; i++) {
    const sample = samples[i];
    const lateral = offset((i - first) / (last - first));
    sample.x -= sample.tz * lateral;
    sample.z += sample.tx * lateral;
  }
  for (let i = first + 1; i < last; i++) {
    const sample = samples[i];
    const dx = samples[i + 1].x - samples[i - 1].x;
    const dz = samples[i + 1].z - samples[i - 1].z;
    const distance = Math.hypot(dx, dz) || 1;
    sample.tx = dx / distance;
    sample.tz = dz / distance;
  }
}

/** Shape the main track before attaching side roads and assigning its grade. */
export function shapeSosnovkaBends(road: Road, { junction, sosEnd }: Pick<Marks, 'junction' | 'sosEnd'>): void {
  // Early apex between the hitchhiker spot and the first bypass mouth.
  offsetCentreline(road, junction + 76, junction + 136, (t) => envelope(t) * (7.1 - 2.2 * t));
  // Linked right and left bends between the old hollow and the hamlet frontage.
  offsetCentreline(road, junction + 283, junction + 328, (t) => envelope(t) * 8.5 * (0.48 - t));
  // A later apex past the cow crossing, short of the forestry ring's next control point.
  offsetCentreline(road, sosEnd + 417, sosEnd + 459, (t) => -envelope(t) * (0.55 + 2.7 * t));
}
