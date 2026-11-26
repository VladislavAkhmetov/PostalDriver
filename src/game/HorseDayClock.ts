import { HORSE_DAY, HORSE_EVENING, HORSE_NIGHT } from '../world/HorseErrands';

const SANDBOX_DAY_END = HORSE_NIGHT + HORSE_DAY;

function fixedPhase(hour: number) {
  if (hour < 5 || hour >= 22) return 'night';
  if (hour < 10) return 'morning';
  return hour < 17 ? 'day' : 'evening';
}

const anchors = { morning: 0, day: HORSE_DAY, evening: HORSE_EVENING, night: HORSE_NIGHT };

/** Simulation seconds for the village schedule, shared by both horse errands. */
export class HorseDayClock {
  private elapsed = 0;
  private sandboxHour: number | null = null;

  get time(): number { return this.elapsed; }

  reset(missionTime = 0, savedHorseTime?: number): void {
    this.elapsed = savedHorseTime ?? missionTime;
    this.sandboxHour = null;
  }

  enterEvening(): void {
    this.elapsed = Math.max(this.elapsed, HORSE_EVENING);
  }

  phase(hour: number | null) {
    if (hour !== null) return fixedPhase(hour);
    if (this.elapsed < HORSE_DAY) return 'morning';
    if (this.elapsed < HORSE_EVENING) return 'day';
    return this.elapsed < HORSE_NIGHT ? 'evening' : 'night';
  }

  setSandboxHour(hour: number | null): void {
    if (hour === this.sandboxHour) return;
    // Seek once on a manual selection. Automatic time picks up from the selected phase.
    this.elapsed = hour === null ? Math.min(this.elapsed, SANDBOX_DAY_END) % SANDBOX_DAY_END : anchors[fixedPhase(hour)];
    this.sandboxHour = hour;
  }

  advance(dt: number, sandbox: boolean): number {
    this.elapsed += dt;
    const fixed = this.sandboxHour === null ? null : fixedPhase(this.sandboxHour);
    if (fixed === 'morning') this.elapsed = Math.min(this.elapsed, HORSE_DAY - 1);
    if (fixed === 'day') this.elapsed = Math.min(this.elapsed, HORSE_EVENING - 1);
    if (sandbox && fixed === null) this.elapsed %= SANDBOX_DAY_END;
    return this.elapsed;
  }
}
