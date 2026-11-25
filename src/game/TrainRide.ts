import type { RetroRenderer } from '../core/Renderer';
import type { Textures } from '../core/textures';
import type { AudioEngine } from '../audio/AudioEngine';
import { TrainScenery } from '../world/TrainScenery';
import { TRAIN_OPENING } from './Prologue';
import '../ui/trainCaption.css';

const RIDE_SECONDS = 10;
const YARD_MILLISECONDS = 1000;
const FADE_SECONDS = 0.3;
const CAPTION_IN = 1.1;
const CAPTION_OUT = 6.6;

/** Owns the train overlay and the input lock through the courtyard cut. */
export class TrainRide {
  private scenery: TrainScenery | null;
  private readonly overlay = document.createElement('div');
  private readonly fade = document.createElement('div');
  private readonly caption = document.createElement('div');
  private sawOpening = false;
  private readonly events = new AbortController();
  private skipped = false;
  private phaseStarted = false;
  private visibleSince: number | null = null;
  private elapsedMs = 0;

  constructor(
    parent: HTMLElement,
    textures: Textures,
    private readonly audio: AudioEngine,
    private readonly onYard: () => void,
    private readonly onPage: (sawOpening: boolean) => void,
  ) {
    this.scenery = new TrainScenery(textures);
    this.overlay.style.cssText = 'position:absolute;inset:0;z-index:11;overflow:hidden;isolation:isolate';
    this.overlay.setAttribute('role', 'group');
    this.overlay.setAttribute('aria-label', 'Тамбур электрички. На стекле «НЕ ПРИСЛОНЯТЬСЯ». За окном берёзы, пойменный луг и река.');
    this.fade.style.cssText = 'position:absolute;inset:0;z-index:1;background:#0c1110;pointer-events:none';
    this.caption.className = 'train-caption';
    const place = document.createElement('span');
    place.className = 'train-caption-place';
    place.textContent = TRAIN_OPENING.setting;
    const line = document.createElement('p');
    line.className = 'train-caption-line';
    line.textContent = TRAIN_OPENING.line;
    this.caption.append(place, line);

    const skip = document.createElement('button');
    skip.type = 'button';
    skip.textContent = 'Пропустить';
    skip.style.cssText = `position:absolute;z-index:2;right:calc(0.75rem + var(--safe-r));
      bottom:calc(0.75rem + var(--safe-b));min-height:44px;padding:0.35rem 0.8rem;
      color:var(--ui-fg);background:rgba(12,17,16,0.68);border:1px solid rgba(255,255,255,0.25);
      border-radius:2px;font:0.85rem var(--f-sans);cursor:pointer`;
    const { signal } = this.events;
    skip.addEventListener('click', (e) => {
      e.stopPropagation();
      this.skipped = true;
    }, { signal });
    this.overlay.append(this.fade, this.caption, skip);
    parent.append(this.overlay);
    window.addEventListener('keydown', this.onKey, { capture: true, signal });
    document.addEventListener('visibilitychange', this.onVisibility, { signal });
  }

  /** True while this sequence replaces the normal game frame. */
  render(renderer: RetroRenderer): boolean {
    if (document.hidden) return true;
    const now = performance.now();
    this.visibleSince ??= now;
    const elapsedMs = this.elapsedMs + (now - this.visibleSince);

    if (this.scenery) {
      const seconds = elapsedMs / 1000;
      if (this.skipped || seconds >= RIDE_SECONDS) {
        this.audio.stopTrainRide();
        this.scenery.dispose();
        this.scenery = null;
        this.overlay.replaceChildren();
        this.phaseStarted = false;
        this.visibleSince = null;
        this.elapsedMs = 0;
        this.onYard();
        return false;
      }
      this.fade.style.opacity = String(Math.max(0, 1 - seconds / FADE_SECONDS));
      this.caption.classList.toggle('is-visible', seconds >= CAPTION_IN && seconds < CAPTION_OUT);
      if (seconds >= CAPTION_IN + 4) this.sawOpening = true;
      this.scenery.render(renderer, seconds);
      const drawnAt = performance.now();
      // First-frame shader compilation should not eat into the visible ride.
      if (!this.phaseStarted) this.visibleSince = drawnAt;
      this.phaseStarted = true;
      this.audio.updateTrainRide((this.elapsedMs + (drawnAt - this.visibleSince)) / 1000, RIDE_SECONDS);
      return true;
    }

    this.phaseStarted = true;
    if (elapsedMs >= YARD_MILLISECONDS) {
      this.events.abort();
      this.overlay.remove();
      this.onPage(this.sawOpening);
    }
    return false;
  }

  private onKey = (e: KeyboardEvent): void => {
    const skipKey = e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space';
    if (!skipKey && e.code !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // The title's confirming press, its repeats, and presses during the yard are consumed here.
    if (skipKey && !e.repeat && this.phaseStarted && this.scenery) this.skipped = true;
  };

  private onVisibility = (): void => {
    const now = performance.now();
    if (document.hidden) {
      if (this.visibleSince !== null) this.elapsedMs += now - this.visibleSince;
      this.visibleSince = null;
      this.audio.stopTrainRide();
    } else if (this.phaseStarted) {
      this.visibleSince = now;
    }
  };
}
