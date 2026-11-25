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
const PA_SECONDS = 10;
const AUDIO_WAIT = 1.5;
const YARD_BLACK = 0.55;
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
  private sawOpening = false;
  private readonly events = new AbortController();
  private done = false;
  private waitingForAudio = true;
  private audioFading = false;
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

    const { signal } = this.events;
    this.overlay.append(this.caption, this.fade);
    parent.append(this.overlay);
    window.addEventListener('keydown', this.onKey, { capture: true, signal });
    document.addEventListener('visibilitychange', this.onVisibility, { signal });
  }

  private enterYard(): void {
    this.audio.stopTrainRide();
    this.scenery?.dispose();
    this.scenery = null;
    this.caption.remove();
    this.fade.style.opacity = '1';
    this.visibleSince = null;
    this.elapsedMs = 0;
    this.onYard();
  }

  /** True while this sequence replaces the normal game frame. */
  render(renderer: RetroRenderer): boolean {
    if (this.done) return false;
    if (document.hidden) return this.scenery !== null;
    const now = performance.now();
    let seconds = (this.elapsedMs + (now - (this.visibleSince ?? now))) / 1000;

    if (this.scenery) {
      if (this.waitingForAudio) {
        // A fresh launch can reach the train before the audio context is ready.
        if (!this.audio.trainRideReady && seconds < AUDIO_WAIT) {
          this.visibleSince ??= now;
          return true;
        }
        this.waitingForAudio = false;
        this.visibleSince = null;
        this.elapsedMs = 0;
        seconds = 0;
      }
      if (seconds >= RIDE_SECONDS) {
        this.enterYard();
        return false;
      }

      const fadeIn = 1 - smooth01(seconds / IN_FADE);
      const fadeOut = smooth01((seconds - OUT_AT) / OUT_FADE);
      this.fade.style.opacity = Math.max(fadeIn, fadeOut).toFixed(3);
      const showCaption = seconds >= CAPTION_IN && seconds < CAPTION_OUT;
      this.caption.classList.toggle('is-visible', showCaption);
      if (showCaption && seconds >= CAPTION_IN + 4) this.sawOpening = true;
      this.scenery.render(renderer, seconds);
      // First-frame shader compilation should not eat into the visible ride.
      this.visibleSince ??= performance.now();
      this.audio.updateTrainRide(seconds, RIDE_SECONDS);
      // The PA continues through the start of the picture fade.
      if (seconds >= PA_SECONDS && !this.audioFading) {
        this.audioFading = true;
        this.audio.fadeOutTrainRide(RIDE_SECONDS - seconds);
      }
      return true;
    }

    // Hold darkness briefly for the village J-cut, reveal the yard, then pause cleanly before the title card.
    this.visibleSince ??= now;
    this.fade.style.opacity = (1 - smooth01((seconds - YARD_BLACK) / YARD_FADE)).toFixed(3);
    if (seconds >= YARD_BLACK + YARD_FADE + YARD_BREATH) {
      this.done = true;
      this.events.abort();
      this.overlay.remove();
      this.onPage(this.sawOpening);
    }
    return false;
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'Enter' && e.code !== 'NumpadEnter' && e.code !== 'Space' && e.code !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  private onVisibility = (): void => {
    if (!document.hidden) return;
    if (this.visibleSince !== null) this.elapsedMs += performance.now() - this.visibleSince;
    this.visibleSince = null;
    if (this.scenery) {
      this.audio.stopTrainRide();
      this.audioFading = false;
    }
  };
}
