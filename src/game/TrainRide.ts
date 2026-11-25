import type { RetroRenderer } from '../core/Renderer';
import type { Textures } from '../core/textures';
import type { AudioEngine } from '../audio/AudioEngine';
import { TrainScenery } from '../world/TrainScenery';
import { TRAIN_OPENING } from './Prologue';
import '../ui/trainCaption.css';

const IN_FADE = 0.75;
const CAPTION_IN = 1.15;
const CAPTION_OUT = 7.35;
const OUT_AT = 9.15;
const OUT_FADE = 1.0;
const RIDE_SECONDS = OUT_AT + OUT_FADE;
const SKIP_FADE = 0.45;
const YARD_FADE = 1.15;
const YARD_BREATH = 0.45;

const smooth01 = (x: number): number => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/** Owns the train overlay and directs the dissolve into the Urmanly yard. */
export class TrainRide {
  private scenery: TrainScenery | null;
  private readonly overlay = document.createElement('div');
  private readonly fade = document.createElement('div');
  private readonly caption = document.createElement('div');
  private readonly skipBtn = document.createElement('button');
  private sawOpening = false;
  private readonly events = new AbortController();
  private phase: 'train' | 'skip-out' | 'yard' = 'train';
  private fadeStarted = false;
  private skipElapsed0 = 0;
  private skipOpacity0 = 0;
  private curFade = 1;
  private cutBlack = 0.55;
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
    this.fade.style.cssText = 'position:absolute;inset:0;z-index:3;background:#070807;pointer-events:none';
    this.caption.className = 'train-caption';
    const place = document.createElement('span');
    place.className = 'train-caption-place';
    place.textContent = TRAIN_OPENING.setting;
    this.caption.append(place);
    for (const text of TRAIN_OPENING.lines) {
      const line = document.createElement('p');
      line.className = 'train-caption-line';
      line.textContent = text;
      this.caption.append(line);
    }

    const skip = this.skipBtn;
    skip.type = 'button';
    skip.textContent = 'Пропустить';
    skip.style.cssText = `position:absolute;z-index:2;right:calc(0.75rem + var(--safe-r));
      bottom:calc(0.75rem + var(--safe-b));min-height:44px;padding:0.35rem 0.8rem;
      color:var(--ui-fg);background:rgba(12,17,16,0.68);border:1px solid rgba(255,255,255,0.25);
      border-radius:2px;font:0.85rem var(--f-sans);cursor:pointer;transition:opacity 0.3s ease`;
    const { signal } = this.events;
    skip.addEventListener('click', (e) => {
      e.stopPropagation();
      this.beginSkip();
    }, { signal });
    this.overlay.append(this.caption, skip, this.fade);
    parent.append(this.overlay);
    window.addEventListener('keydown', this.onKey, { capture: true, signal });
    document.addEventListener('visibilitychange', this.onVisibility, { signal });
  }

  private beginSkip(): void {
    if (this.phase !== 'train' || !this.phaseStarted) return;
    this.phase = 'skip-out';
    this.cutBlack = 0.25;
    this.skipElapsed0 = this.currentElapsedSeconds();
    this.skipOpacity0 = this.curFade;
    this.caption.classList.remove('is-visible');
    this.skipBtn.style.opacity = '0';
    this.skipBtn.style.pointerEvents = 'none';
    this.audio.fadeOutTrainRide(SKIP_FADE);
  }

  private currentElapsedSeconds(): number {
    if (this.visibleSince === null) return this.elapsedMs / 1000;
    return (this.elapsedMs + (performance.now() - this.visibleSince)) / 1000;
  }

  private enterYard(): void {
    this.audio.stopTrainRide();
    this.scenery?.dispose();
    this.scenery = null;
    this.caption.remove();
    this.skipBtn.remove();
    this.curFade = 1;
    this.fade.style.opacity = '1';
    this.phase = 'yard';
    this.phaseStarted = false;
    this.visibleSince = null;
    this.elapsedMs = 0;
    this.onYard();
  }

  /** True while this sequence replaces the normal game frame. */
  render(renderer: RetroRenderer): boolean {
    if (document.hidden) return this.phase !== 'yard';
    const now = performance.now();
    this.visibleSince ??= now;
    const seconds = (this.elapsedMs + (now - this.visibleSince)) / 1000;

    if (this.phase !== 'yard' && this.scenery) {
      if (this.phase === 'train') {
        if (seconds >= RIDE_SECONDS) {
          this.enterYard();
          return false;
        }
        const fadeIn = 1 - smooth01(seconds / IN_FADE);
        const fadeOut = seconds >= OUT_AT ? smooth01((seconds - OUT_AT) / OUT_FADE) : 0;
        if (seconds >= OUT_AT && !this.fadeStarted) {
          this.fadeStarted = true;
          this.audio.fadeOutTrainRide(OUT_FADE);
        }
        this.curFade = Math.max(fadeIn, fadeOut);
        this.caption.classList.toggle('is-visible', seconds >= CAPTION_IN && seconds < CAPTION_OUT);
        if (seconds >= CAPTION_IN + 4) this.sawOpening = true;
      } else {
        const k = (seconds - this.skipElapsed0) / SKIP_FADE;
        if (k >= 1) {
          this.enterYard();
          return false;
        }
        this.curFade = this.skipOpacity0 + (1 - this.skipOpacity0) * smooth01(k);
      }

      this.fade.style.opacity = this.curFade.toFixed(3);
      this.scenery.render(renderer, seconds);
      const drawnAt = performance.now();
      // First-frame shader compilation should not eat into the visible ride.
      if (!this.phaseStarted) this.visibleSince = drawnAt;
      this.phaseStarted = true;
      this.audio.updateTrainRide((this.elapsedMs + (drawnAt - this.visibleSince)) / 1000, OUT_AT + OUT_FADE);
      return true;
    }

    // Hold darkness briefly for the village J-cut, reveal the yard, then pause cleanly before the title card.
    this.phaseStarted = true;
    const revealAt = this.cutBlack;
    const revealEnd = revealAt + YARD_FADE;
    this.curFade = seconds < revealAt ? 1 : 1 - smooth01((seconds - revealAt) / YARD_FADE);
    this.fade.style.opacity = this.curFade.toFixed(3);
    if (seconds >= revealEnd + YARD_BREATH) {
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
    if (skipKey && !e.repeat) this.beginSkip();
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
