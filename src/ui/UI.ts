import './ui.css';
import { calendar, CAPACITY, destName, destWho, type DayInfo, type Reckoning } from '../game/Career';
import type { Ground } from '../world/Ground';
import type { Stop } from '../world/World';
import type { Input, Action } from '../core/Input';
import type { RitualStep, RunStats } from '../game/Mission';
import { needsRepair, type Profile, type RepairKind } from '../game/Profile';
import { storyArt, type StoryImage } from './storyArt';
import { faceFor } from './portraits';
import { LOGO_DRAW_S, logoSvg } from './logo';

/** The UI theme's colours and label font as ui.css defines them (`--ui-*`), for what is drawn on canvas. */
function uiTheme() {
  const cs = getComputedStyle(document.documentElement);
  // color-mix() values resolve only on an element: paint each into a probe and read it back
  const probe = document.createElement('i');
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const col = (v: string) => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; };
  const t = {
    fg: col('--ui-fg'), fg2: col('--ui-fg-2'), fg3: col('--ui-fg-3'), fg4: col('--ui-fg-4'), line3: col('--ui-line-3'),
    accent: col('--ui-accent'), water: col('--ui-water'), forest: col('--ui-forest'),
    label: cs.getPropertyValue('--f-narrow').trim() || 'sans-serif',
  };
  probe.remove();
  return t;
}

const ICON = {
  map: '<svg viewBox="0 0 24 24"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
  weather: '<svg viewBox="0 0 24 24"><path d="M7 17h10a4 4 0 0 0 0-8 6 6 0 0 0-11.3 1.7A3.2 3.2 0 0 0 7 17z"/><path d="M9 20l-1 2M13 20l-1 2M17 20l-1 2"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
  rotate: '<svg viewBox="0 0 48 48"><rect x="15" y="6" width="18" height="36" rx="3"/><path d="M22 37h4"/></svg>',
  help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7v.5"/><path d="M12 17.2v.1"/></svg>',
  full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  more: '<svg viewBox="0 0 24 24"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg>',
};

/** Dashboard tell-tales for the control column, drawn in the same stroke style. */
const CTL_ICON: Record<string, string> = {
  engine: '<svg viewBox="0 0 24 24"><circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M21 12v2.5"/></svg>',
  fourWD: '<svg viewBox="0 0 24 24"><rect x="3" y="3.5" width="4" height="6" rx="1"/><rect x="17" y="3.5" width="4" height="6" rx="1"/><rect x="3" y="14.5" width="4" height="6" rx="1"/><rect x="17" y="14.5" width="4" height="6" rx="1"/><path d="M7 6.5h10M7 17.5h10M12 6.5v11"/></svg>',
  low: '<svg viewBox="0 0 24 24"><path d="M2.5 19.5l6-9 4 5 3-3.5 6 7.5z"/><path d="M15.5 4v5h3"/></svg>',
  handbrake: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><path d="M10.3 15V9h2.3a1.8 1.8 0 0 1 0 3.6h-2.3"/><path d="M4.5 7.5a9 9 0 0 0 0 9M19.5 7.5a9 9 0 0 1 0 9"/></svg>',
  lights: '<svg viewBox="0 0 24 24"><path d="M11 6C7.5 6 5 8.7 5 12s2.5 6 6 6c1.4 0 2-1.5 2-6s-.6-6-2-6z"/><path d="M16 8h5M16 12h5M16 16h5"/></svg>',
  wipers: '<svg viewBox="0 0 24 24"><path d="M3 18a9 9 0 0 1 18 0"/><path d="M12 18l-5.5-7.5"/><circle cx="12" cy="18" r="1"/></svg>',
  tape: '<svg viewBox="0 0 24 24"><rect x="3" y="9" width="18" height="11" rx="1.5"/><path d="M6 9l11-5"/><circle cx="15.5" cy="14.5" r="2.5"/><path d="M6.5 13h4M6.5 16h4"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M5 6l8 6-8 6z"/><path d="M13 6l6 6-6 6"/></svg>',
  horn: '<svg viewBox="0 0 24 24"><path d="M3 10v4h3l7 4V6L6 10z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  map: '<svg viewBox="0 0 24 24"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
  volume: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 010 6M18 6.5a8 8 0 010 11"/></svg>',
  stub: '<svg viewBox="0 0 24 24"><path d="M3 14h18l-2 5H5z"/><path d="M6 11l9-5"/><path d="M15 6l2 1"/></svg>',
  smoke: '<svg viewBox="0 0 24 24"><path d="M3 16h12v3H3z"/><path d="M15 16v3M19 16v3"/><path d="M18 13c1.5-1.5-1.5-3 0-5s-1-3 .5-4.5"/></svg>',
};

export type Quality = 'low' | 'mid' | 'high';
export interface Settings { quality: Quality; look: number; tilt: boolean }
const SETTINGS_KEY = 'uaz17.settings';

const TOUCH_HELP: [string, string][] = [
  ['левая половина', 'руль — потяни влево / вправо'], ['Газ · Тормоз', 'чем выше нажал, тем сильнее; тормоз на месте — задний ход'],
  ['верх экрана', 'осмотреться; коснись прибора, чтобы нажать'], ['Ручник · Ключ · Сигнал', 'всегда под рукой'],
  ['•••', 'зажигание, мост, понижайка, фары, дворники, карта, радио'], ['наклон', 'руль наклоном телефона — включи в паузе'],
];

export interface RouteState {
  next: string | null; dist: number; progress: number;
  stops: { at: number; done: boolean }[];
  kmh: number; limit: number | null; alert: string | null;
  /** Seconds to the soonest deadline on board (negative: late), null when nothing is urgent. */
  left: number | null;
  /** What that deadline is for («Пенсия → Сосновка»). */
  urgent?: string | null;
  /** Breakables' condition, %, or null when there is no glass in the back. */
  cargo: number | null;
}

/** Keyboard reference, grouped the way the keys sit around WASD. */
const KEY_GROUPS: [string, [string, string][]][] = [
  ['Езда', [['W · ↑', 'газ'], ['S · ↓', 'тормоз; стоя на месте — задний ход'], ['A D · ← →', 'руль'], ['Пробел', 'ручник'], ['H', 'клаксон (держать)']]],
  ['Мотор и коробка', [['I', 'завести — удерживать, заглушить — коротко'], ['G', 'коробка: автомат / ручная'], ['Q · E', 'передача ниже / выше (в ручном режиме)']]],
  ['Бездорожье — раздатка', [['Z', 'передний мост 4×4'], ['X', 'понижающая передача']]],
  ['Кабина', [['F', 'фары'], ['R', 'дворники'], ['B', 'обдув стекла (против запотевания)'], ['O', 'опустить / поднять боковое стекло'], ['J', 'закурить / затянуться'], ['Y', 'потушить сигарету'], ['клик по стеклу', 'протереть рукой'], ['C · N', 'радио: вкл. / следующая песня'], ['− · +', 'громкость радио'], ['V', 'оглянуться назад (держать)'], ['мышь', 'осмотреться; клик — по приборам']]],
  ['Игра', [['M · Tab', 'путевой лист и карта'], ['K', 'погода'], ['T', 'время суток (песочница)'], ['U', 'звук'], ['Backspace', 'вытащить машину на дорогу'], ['Esc', 'пауза'], ['F1', 'эта памятка']]],
];
/** The few keys the title card shows. */

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

/** One line for the end card: what the GAI made of the run. */
function policeLine(st: RunStats): string {
  const p = st.police;
  const parts: string[] = [];
  if (p.arrests) parts.push(p.arrests > 1 ? `задержан ${p.arrests} раза` : 'задержан');
  if (p.escapes) parts.push(p.escapes > 1 ? `ушёл от погони ${p.escapes} раза` : 'ушёл от погони');
  if (p.fines) parts.push('оформлен протокол');
  else if (p.warnings) parts.push('отделался предупреждением');
  if (!parts.length) return p.checks ? 'документы в порядке' : 'не останавливали';
  return parts.join(' · ');
}

export interface ChipState { volume?: number; smoke?: string; gear: string; auto: boolean; fourWD: boolean; low: boolean; handbrake: boolean; lights: boolean; wipers: boolean; engine: string; tape: string | null }

/** The round postmark of the Klyuchevsk post office, with the date. */
function postmark(date: string): string {
  return `<svg viewBox="0 0 120 120"><defs><path id="pm-top" d="M20,60 a40,40 0 1,1 80,0"/><path id="pm-bot" d="M24,62 a36,36 0 0,0 72,0"/></defs>
    <circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="60" cy="60" r="47" fill="none" stroke="currentColor" stroke-width="1"/>
    <text font-size="11" letter-spacing="3"><textPath href="#pm-top" startOffset="50%" text-anchor="middle">КЛЮЧЕВСК</textPath></text>
    <text font-size="7.5" letter-spacing="2"><textPath href="#pm-bot" startOffset="50%" text-anchor="middle">ОТДЕЛЕНИЕ СВЯЗИ</textPath></text>
    <line x1="22" y1="49" x2="98" y2="49" stroke="currentColor" stroke-width="1"/><line x1="22" y1="71" x2="98" y2="71" stroke="currentColor" stroke-width="1"/>
    <text x="60" y="65" font-size="13" text-anchor="middle" letter-spacing="1.5">${date}</text></svg>`;
}


export class UI {
  readonly root = el('div', 'ui');
  private titleEl!: HTMLElement;
  private hud = el('div', 'hud hidden');
  private chips: Record<string, HTMLElement> = {};
  private volSlider!: HTMLInputElement;
  private volVal!: HTMLElement;
  private volDrag = false;
  private hintEl = el('div', 'hint surface out');
  private hintText = el('span');
  private hintKeys = el('span', 'keys');
  private ritualEl = el('div', 'ritual surface out');
  private dialogueEl = el('div', 'dialogue surface out');
  private toastEl = el('div', 'toast out');
  private fuelEl = el('div', 'fuelbox out');
  private tipEl = el('div', 'tip');
  private weatherTag = el('div', 'weather-tag');
  private mapEl = el('div', 'overlay out');
  private mapCanvas = el('canvas');
  private pauseEl = el('div', 'overlay out');
  private endEl = el('div', 'overlay out');
  private touchEl = el('div', 'touch');
  private muteBtn!: HTMLButtonElement;
  private typing: { full: string; i: number; t: number } | null = null;
  private dlgTyping: { full: string; i: number; t: number; p: HTMLElement } | null = null;
  private hintHide = 0;
  private dlgHide = 0;
  private toastHide = 0;
  private hintId = '';
  mapOpen = false;
  paused = false;
  private restartBtn!: HTMLButtonElement;
  private tpBox!: HTMLElement;
  sandbox = false;
  onStart?: () => void;
  onStartSandbox?: () => void;
  onRepair?: (kind: RepairKind) => void;
  onTeleport?: (id: string) => void;
  onRestart?: () => void;
  onAction?: (a: Action) => void;
  onType?: () => void;
  private mapBase: HTMLCanvasElement | null = null;
  private mapXf = { minX: 0, minZ: 0, k: 1, w: 640, h: 400 };
  private touchBtns: Record<string, HTMLButtonElement> = {};
  private speedEl = el('div', 'speedo');
  private routeEl = el('div', 'route-strip');
  private helpEl = el('div', 'overlay out');
  private blackEl = el('div', 'blackout out');
  private wheelEl: HTMLElement | null = null;
  private drawer: HTMLElement | null = null;
  helpOpen = false;
  settings: Settings = { quality: 'mid', look: 1, tilt: false };
  onVolume?: (v: number) => void;
  onSettings?: (s: Settings, changed: keyof Settings | null) => void;

  constructor(private input: Input) {
    document.getElementById('app')!.appendChild(this.root);
    try { Object.assign(this.settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')); } catch { /* defaults */ }
    this.buildTitle();
    this.buildHud();
    this.buildOverlays();
    this.buildTouch();
    const rot = el('div', 'rotate', `<div>${ICON.rotate}<p>Поверните телефон горизонтально —<br>в кабине так удобнее.</p></div>`);
    this.root.appendChild(rot);
  }

  // ------------------------------------------------------------- title
  /** Title menu entries and which one the keyboard is on. */
  private ttItems: { el: HTMLButtonElement; go: () => void }[] = [];
  private ttSel = 0;
  private ttLast = performance.now();
  /** A title entry asking to be pressed again (wiping the career): put back if the choice moves on. */
  private ttConfirm: { el: HTMLButtonElement; label: string } | null = null;
  /** «Новая игра»: everything from the start — the prologue, then the first morning with the grandfather. */
  onNewGame?: () => void;
  /** «В главное меню» from the pause: the day is saved and the title comes back. */
  onToTitle?: () => void;
  private toTitleBtn!: HTMLButtonElement;
  /** «Начать день заново»: drop the day saved part-way and start it from the morning at home. */
  onFreshDay?: () => void;
  /** The day saved part-way, for the title's «Продолжить» (null: none, the day starts at home). */
  private resume: string | null = null;
  setResume(label: string | null): void { this.resume = label; }

  private buildTitle(): void {
    // a quiet opening: the live scene, film grain, the logo painted on with a brush,
    // a short menu and the post office's postmark with today's date. Nothing else.
    const t = el('div', 'title');
    t.innerHTML = `
      <div class="tt-fade"></div>
      <div class="tt-grain"></div>
      <section class="tt-main">
        <h1 class="wordmark">${logoSvg()}</h1>
        <nav class="tt-menu" aria-label="Меню"></nav>
        <div class="tt-keys" aria-hidden="true"><span class="tt-key">↑</span><span class="tt-key">↓</span><span class="tt-kl">выбор</span><span class="tt-key wide">Enter</span><span class="tt-kl">ок</span></div>
      </section>
      <div class="postmark" aria-hidden="true"></div>
      <div class="tt-sound" title="Звук — по первому нажатию">${ICON.sound}</div>`;
    this.titleEl = t;
    this.root.appendChild(t);
    // the opening plays from the first frame actually on screen, not from when the page was built
    // (the world and its shaders take a few seconds to make before that, and the timeline runs on)
    requestAnimationFrame(() => requestAnimationFrame(() => { t.classList.add('go'); this.paintLogo(1.2); }));
    // the menu fades away when nobody is touching anything, and comes back on any input
    const wake = () => { this.ttLast = performance.now(); t.classList.remove('idle'); };
    for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.addEventListener(ev, wake, { passive: true, capture: true });
    window.addEventListener('keydown', (e) => {
      if (t.classList.contains('out') || this.boardOpen || this.helpOpen || !this.ttItems.length) return;
      if (e.code === 'ArrowDown' || e.code === 'KeyS') { e.preventDefault(); e.stopPropagation(); this.ttSelect(this.ttSel + 1); }
      else if (e.code === 'ArrowUp' || e.code === 'KeyW') { e.preventDefault(); e.stopPropagation(); this.ttSelect(this.ttSel - 1); }
      else if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') { e.preventDefault(); e.stopPropagation(); this.ttItems[this.ttSel]?.go(); }
    }, true);
  }

  private ttSelect(i: number, tick = true): void {
    const n = this.ttItems.length;
    const was = this.ttSel;
    this.ttSel = ((i % n) + n) % n;
    // a click of the menu under the thumb, as a game's does
    if (tick && was !== this.ttSel) this.onType?.();
    if (this.ttConfirm && this.ttItems[this.ttSel]?.el !== this.ttConfirm.el) this.unconfirm();
    this.ttItems.forEach((it, k) => it.el.classList.toggle('sel', k === this.ttSel));
  }

  /** A pressed-once «Новая игра» back to its own words. */
  private unconfirm(): void {
    const c = this.ttConfirm;
    if (!c) return;
    this.ttConfirm = null;
    c.el.querySelector('.tt-label')!.textContent = c.label;
    c.el.querySelector('.tt-note')!.textContent = 'всё сначала — с первого утра';
    c.el.classList.remove('warn');
  }

  /** The title menu and postmark for the career as it stands. */
  setGarage(p: Profile): void {
    const menu = this.titleEl.querySelector('.tt-menu')!;
    const cal = calendar(p.day);
    const fresh = p.day <= 1 && p.runs === 0;
    // started at all: the opening page seen, or a day behind
    const begun = !!p.prologue || !fresh;
    menu.innerHTML = '';
    this.ttItems = [];
    const item = (label: string, sub: string, go: () => void) => {
      const b = el('button', 'tt-item', `<span class="tt-label">${label}</span>${sub ? `<span class="tt-note">${sub}</span>` : ''}`) as HTMLButtonElement;
      const i = this.ttItems.length;
      b.addEventListener('pointerenter', () => this.ttSelect(i));
      b.addEventListener('click', (e) => { e.preventDefault(); b.blur(); go(); });
      menu.appendChild(b);
      this.ttItems.push({ el: b, go });
      return b;
    };
    const resume = !fresh && this.resume;
    this.ttConfirm = null;
    if (!begun) {
      // nothing played yet: one way in — the opening page, then the first morning
      item('Новая игра', `день первый · ${cal.text.toLowerCase()}`, () => this.onStart?.());
    } else {
      item('Продолжить', resume ? `день ${p.day} · ${resume}` : `день ${p.day} · ${cal.text.toLowerCase()}`, () => this.onStart?.());
      if (resume) item('Начать день заново', 'утро, дома', () => this.onFreshDay?.());
      // everything from the start, onboarding included; asks once more, as it wipes the career
      const nb = item('Новая игра', 'всё сначала — с первого утра', () => {
        if (this.ttConfirm?.el !== nb) {
          this.ttConfirm = { el: nb, label: 'Новая игра' };
          nb.querySelector('.tt-label')!.textContent = 'Точно всё сначала?';
          nb.querySelector('.tt-note')!.textContent = 'прогресс сотрётся · нажмите ещё раз';
          nb.classList.add('warn');
          return;
        }
        this.ttConfirm = null;
        this.onNewGame?.();
      });
    }
    item('Песочница', '', () => this.onStartSandbox?.());
    item('Управление', '', () => this.toggleHelp(true));
    this.ttSelect(0, false);
    this.titleEl.querySelector('.postmark')!.innerHTML = postmark(cal.short);
  }

  /** The dip between shots, through the colour of the day's haze. */
  setTitleFade(fade: number, haze = '#0b0b0b'): void {
    const f = this.titleEl.querySelector('.tt-fade') as HTMLElement;
    f.style.opacity = fade.toFixed(3);
    f.style.background = haze;
    if (performance.now() - this.ttLast > 25000 && !this.boardOpen && !this.helpOpen) this.titleEl.classList.add('idle');
  }

  /** The little speaker on the title, until the browser lets the sound in. */
  setSoundWaiting(on: boolean): void { this.titleEl.querySelector('.tt-sound')!.classList.toggle('gone', !on); }

  hideTitle(): void {
    this.titleEl.classList.add('out');
    if (!this.storyOpen) this.hud.classList.remove('hidden');
  }
  showTitle(): void { this.titleEl.classList.remove('out'); this.hud.classList.add('hidden'); this.paintLogo(0.5); }

  private logoT = 0;
  /**
   * The logo brushed on afresh, `start` seconds from now; once painted its brush masks come off
   * (`drawn`), so the finished logo costs nothing to draw and keeps no ragged gaps at its edges.
   */
  private paintLogo(start: number): void {
    const logo = this.titleEl.querySelector('.logo') as SVGSVGElement | null;
    if (!logo) return;
    logo.classList.remove('draw', 'drawn');
    logo.style.setProperty('--lg-start', `${start}s`);
    void logo.getBoundingClientRect();
    logo.classList.add('draw');
    clearTimeout(this.logoT);
    this.logoT = window.setTimeout(() => logo.classList.add('drawn'), (start + LOGO_DRAW_S + 0.2) * 1000);
  }

  // ------------------------------------------------------------- HUD
  private buildHud(): void {
    // speed, then a column of labelled controls: icon, name, current state and its key;
    // each row is also a button
    const dash = el('div', 'dash');
    this.speedEl.innerHTML = '<b>0</b><span>км/ч</span><i class="limit" hidden>60</i>';
    const panel = el('div', 'panel');
    panel.setAttribute('aria-label', 'Органы управления');
    const mk = (id: string, name: string, a: Action, key: string, icon: string) => {
      const c = el('button', 'ctl', `<span class="ctl-ico">${icon}</span><span class="ctl-txt"><span class="ctl-name">${name}</span><span class="ctl-state"></span></span><span class="ctl-key"><span class="kbd">${key}</span></span>`);
      c.title = `${name} — ${key}`;
      c.addEventListener('click', (e) => { e.stopPropagation(); this.onAction?.(a); c.blur(); });
      panel.appendChild(c);
      this.chips[id] = c;
    };
    mk('engine', 'Двигатель', 'start', 'I', CTL_ICON.engine);
    mk('gear', 'Коробка', 'gearMode', 'G', '<b class="gear-n">1</b>');
    mk('fourWD', 'Передний мост', '4wd', 'Z', CTL_ICON.fourWD);
    mk('low', 'Понижающая', 'low', 'X', CTL_ICON.low);
    mk('handbrake', 'Ручник', 'handbrake', 'Пробел', CTL_ICON.handbrake);
    mk('lights', 'Фары', 'lights', 'F', CTL_ICON.lights);
    mk('wipers', 'Дворники', 'wipers', 'R', CTL_ICON.wipers);
    // the horn is held, like the key
    const horn = el('button', 'ctl', `<span class="ctl-ico">${CTL_ICON.horn}</span><span class="ctl-txt"><span class="ctl-name">Гудок</span><span class="ctl-state">держать</span></span><span class="ctl-key"><span class="kbd">H</span></span>`);
    horn.title = 'Гудок — H (держать)';
    const hornUp = () => { this.input.setTouchHorn(false); horn.classList.remove('on'); };
    horn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.input.setTouchHorn(true); horn.classList.add('on'); });
    horn.addEventListener('pointerup', hornUp);
    horn.addEventListener('pointerleave', hornUp);
    horn.addEventListener('pointercancel', hornUp);
    horn.addEventListener('click', (e) => { e.stopPropagation(); horn.blur(); });
    panel.appendChild(horn);
    mk('tape', 'Радио', 'tape', 'C', CTL_ICON.tape);
    mk('tapeNext', 'Песня', 'tapeNext', 'N', CTL_ICON.next);
    // radio volume: a slider, also on − and +
    const vol = el('div', 'ctl ctl-vol', `<span class="ctl-ico">${CTL_ICON.volume}</span><span class="ctl-txt"><span class="ctl-name">Громкость радио</span><span class="vol-row"><input type="range" min="0" max="100" step="1" aria-label="Громкость радио"><b class="vol-val">40</b></span></span><span class="ctl-key"><span class="kbd">− +</span></span>`);
    this.volSlider = vol.querySelector('input')!;
    this.volVal = vol.querySelector('.vol-val')!;
    this.volSlider.addEventListener('input', () => { this.volVal.textContent = this.volSlider.value; this.onVolume?.(+this.volSlider.value / 100); });
    this.volSlider.addEventListener('pointerdown', () => { this.volDrag = true; });
    const volDone = () => { this.volDrag = false; this.volSlider.blur(); };
    this.volSlider.addEventListener('pointerup', volDone);
    this.volSlider.addEventListener('pointercancel', volDone);
    vol.addEventListener('click', (e) => e.stopPropagation());
    vol.addEventListener('pointerdown', (e) => e.stopPropagation());
    panel.appendChild(vol);
    this.chips.volume = vol;
    mk('smoke', 'Закурить', 'smoke', 'J', CTL_ICON.smoke);
    mk('stub', 'Потушить', 'stub', 'Y', CTL_ICON.stub);
    mk('map', 'Путевой лист', 'map', 'M', CTL_ICON.map);
    const keysLink = el('button', 'panel-help', '<span class="kbd">F1</span> все клавиши');
    keysLink.addEventListener('click', (e) => { e.stopPropagation(); this.toggleHelp(true); keysLink.blur(); });
    panel.appendChild(keysLink);
    dash.append(this.speedEl, panel);
    this.hud.appendChild(dash);

    // route strip: next stop, distance and progress along the waybill
    this.routeEl.innerHTML = '<div class="rs-top"><span class="rs-next"></span><span class="rs-dist"></span></div><div class="rs-bar"><i class="rs-fill"></i><i class="rs-car"></i></div><div class="rs-meta"><span class="rs-clock"></span><span class="rs-cargo"></span></div><div class="rs-alert" hidden></div>';
    this.routeEl.addEventListener('click', (e) => { e.stopPropagation(); this.onAction?.('map'); });
    this.routeEl.title = 'Путевой лист (M)';
    this.hud.appendChild(this.routeEl);

    const tools = el('div', 'tools');
    const tool = (a: Action, label: string, icon: string) => {
      const b = el('button', 'tool', icon);
      b.setAttribute('aria-label', label);
      b.title = label;
      b.addEventListener('click', (e) => { e.stopPropagation(); this.onAction?.(a); b.blur(); });
      tools.appendChild(b);
      return b;
    };
    tool('map', 'Путевой лист (M)', ICON.map);
    tool('smoke', 'Закурить (J)', CTL_ICON.smoke);
    tool('weather', 'Погода (K)', ICON.weather);
    this.muteBtn = tool('mute', 'Звук (U)', ICON.sound);
    tool('help', 'Управление (F1)', ICON.help);
    if (document.fullscreenEnabled) {
      const fs = el('button', 'tool', ICON.full);
      fs.title = 'Во весь экран'; fs.setAttribute('aria-label', fs.title);
      fs.addEventListener('click', (e) => { e.stopPropagation(); this.toggleFullscreen(); fs.blur(); });
      tools.appendChild(fs);
    }
    tool('pause', 'Пауза (Esc)', ICON.pause);
    this.hud.appendChild(tools);
    this.hud.appendChild(this.weatherTag);

    this.hintEl.append(this.hintKeys, this.hintText);
    this.hud.append(this.hintEl, this.ritualEl, this.dialogueEl, this.toastEl, this.fuelEl);
    this.tipEl.hidden = true;
    this.root.append(this.hud, this.tipEl);
  }

  setChips(s: ChipState): void {
    const c = this.chips;
    const row = (id: string, state: string, cls: 'on' | 'alert' | 'ok' | '' = '') => {
      const r = c[id];
      r.querySelector('.ctl-state')!.textContent = state;
      r.classList.toggle('on', cls === 'on');
      r.classList.toggle('alert', cls === 'alert');
      r.classList.toggle('ok', cls === 'ok');
    };
    const running = s.engine === 'running';
    const winding = s.engine === 'winding';
    row('engine', running ? 'заглушить' : winding ? 'держите…' : s.engine === 'off' ? 'завести' : 'заводится…', running ? 'ok' : s.engine === 'off' ? 'alert' : '');
    c.gear.querySelector('.gear-n')!.textContent = s.gear;
    row('gear', s.auto ? 'автомат' : 'ручная · Q / E');
    c.gear.querySelector('.ctl-key .kbd')!.textContent = 'G';
    c.gear.classList.toggle('dim', !running);
    row('fourWD', s.fourWD ? 'включён · 4×4' : 'выключен', s.fourWD ? 'on' : '');
    row('low', s.low ? 'включена' : 'выключена', s.low ? 'on' : '');
    row('handbrake', s.handbrake ? 'затянут' : 'отпущен', s.handbrake ? 'alert' : '');
    row('lights', s.lights ? 'включены' : 'выключены', s.lights ? 'on' : '');
    row('wipers', s.wipers ? 'работают' : 'выключены', s.wipers ? 'on' : '');
    row('tape', s.tape ? s.tape.replace(/^▶\s*/, '') : 'выключено', s.tape ? 'on' : '');
    row('tapeNext', s.tape ? 'следующая песня' : 'включить и листать');
    if (s.volume !== undefined && !this.volDrag) {
      const v = String(Math.round(s.volume * 100));
      if (this.volSlider.value !== v) { this.volSlider.value = v; this.volVal.textContent = v; }
    }
    row('smoke', s.smoke ?? 'достать сигарету', s.smoke && s.smoke.startsWith('курю') ? 'on' : '');
    row('stub', 'в пепельницу');
    c.stub.hidden = !(s.smoke ?? '').startsWith('курю');
    row('map', 'карта и маршрут');
    for (const [k, b] of Object.entries(this.touchBtns)) {
      if (k === 'more' || k === 'map' || k === 'horn') continue;
      const on = k === '4wd' ? s.fourWD : k === 'low' ? s.low : k === 'handbrake' ? s.handbrake : k === 'lights' ? s.lights : k === 'wipers' ? s.wipers : k === 'ignition' ? running : false;
      b.classList.toggle('on', on);
      if (k === 'gear') b.textContent = s.engine === 'running' ? `${s.auto ? 'А' : 'Р'}·${s.gear}` : 'Ключ';
      if (k === 'ignition') b.textContent = running ? 'Заглушить' : winding ? 'Держите…' : s.engine === 'off' ? 'Завести' : 'Заводится…';
      if (k === 'tape') b.classList.toggle('on', !!s.tape);
    }
  }

  private routeTicks = 0;
  setRoute(r: RouteState): void {
    const bar = this.routeEl.querySelector('.rs-bar')!;
    if (this.routeTicks !== r.stops.length) {
      bar.querySelectorAll('.rs-stop').forEach((n) => n.remove());
      for (const st of r.stops) { const i = el('i', 'rs-stop'); i.style.left = `${st.at * 100}%`; bar.appendChild(i); }
      this.routeTicks = r.stops.length;
    }
    bar.querySelectorAll<HTMLElement>('.rs-stop').forEach((n, i) => n.classList.toggle('done', r.stops[i]?.done));
    const pct = `${clamp01(r.progress) * 100}%`;
    (bar.querySelector('.rs-fill') as HTMLElement).style.width = pct;
    (bar.querySelector('.rs-car') as HTMLElement).style.left = pct;
    this.routeEl.querySelector('.rs-next')!.textContent = r.next ? `До: ${r.next}` : 'Обратно не нужно — рейс выполнен';
    const d = Math.max(0, r.dist);
    this.routeEl.querySelector('.rs-dist')!.textContent = r.next ? (d < 1000 ? `${Math.round(d / 10) * 10} м` : `${(d / 1000).toFixed(1).replace('.', ',')} км`) : '';
    // the schedule and the parcels: the two things the run is judged on
    const clock = this.routeEl.querySelector('.rs-clock') as HTMLElement;
    if (r.left === null) { clock.textContent = 'Срочного нет'; clock.className = 'rs-clock'; }
    else {
      const a = Math.abs(Math.round(r.left)), mm = Math.floor(a / 60), ss = String(a % 60).padStart(2, '0');
      clock.textContent = r.left >= 0 ? `${r.urgent ?? 'Срок'} · ${mm}:${ss}` : `${r.urgent ?? ''} · опоздание ${mm}:${ss}`;
      clock.className = `rs-clock${r.left < 0 ? ' bad' : r.left < 120 ? ' warn' : ''}`;
    }
    const cargo = this.routeEl.querySelector('.rs-cargo') as HTMLElement;
    cargo.textContent = r.cargo === null ? 'Стекла нет' : `Стекло ${Math.round(r.cargo)} %`;
    cargo.className = `rs-cargo${r.cargo === null ? '' : r.cargo < 55 ? ' bad' : r.cargo < 80 ? ' warn' : ''}`;
    const al = this.routeEl.querySelector('.rs-alert') as HTMLElement;
    al.hidden = !r.alert;
    if (r.alert) al.textContent = r.alert;
    const k = Math.round(Math.abs(r.kmh));
    this.speedEl.querySelector('b')!.textContent = String(k);
    const lim = this.speedEl.querySelector('.limit') as HTMLElement;
    lim.hidden = r.limit === null;
    this.speedEl.classList.toggle('over', r.limit !== null && k > r.limit);
  }

  setWeather(name: string): void { this.weatherTag.textContent = name; }
  setMuted(m: boolean): void { this.muteBtn.innerHTML = m ? ICON.mute : ICON.sound; this.muteBtn.setAttribute('aria-pressed', String(m)); }

  hint(id: string, text: string, keys?: string): void {
    this.hintId = id;
    this.hintKeys.textContent = keys ?? '';
    this.hintKeys.hidden = !keys;
    this.typing = { full: text, i: 0, t: 0 };
    this.hintText.innerHTML = '<span class="caret"></span>';
    this.hintEl.classList.remove('out');
    this.hintHide = 7 + text.length * 0.03;
  }
  clearHint(id?: string): void { if (!id || id === this.hintId) this.hintHide = Math.min(this.hintHide, 0.01); }

  ritual(stop: Stop | null, step: RitualStep, honks: number): void {
    if (!stop || step === 'done' || step === 'near') { this.ritualEl.classList.add('out'); return; }
    const order: RitualStep[] = ['stop', 'handbrake', 'horn'];
    const cur = order.indexOf(step);
    const li = (i: number, text: string, extra = '') => `<li class="${i < cur ? 'ok' : i === cur ? 'now' : ''}">${text}${extra}</li>`;
    this.ritualEl.innerHTML = `<span class="eyebrow">Вручение · ${stop.cargo}</span><h3>${stop.name}</h3><ul>
      ${li(0, 'Остановиться')}${li(1, 'Затянуть ручник', '<span class="kbd push">␣</span>')}
      ${li(2, 'Посигналить дважды', `<span class="dots">${'●'.repeat(honks)}${'○'.repeat(Math.max(0, 2 - honks))}</span>`)}</ul>`;
    this.ritualEl.classList.remove('out');
  }

  /**
   * Every line said goes through here to the voices (Voice.ts): who, what, and where — a word under
   * the picture, a question on a card, an album page or a fade's card (the narrator). It answers
   * with the recording's length (0 without one), and the words stay up as long as the voice.
   */
  onLine: ((speaker: string, text: string, kind: 'say' | 'ask' | 'page') => Promise<number> | number) | null = null;
  private voiced(speaker: string, text: string, kind: 'say' | 'ask' | 'page', hold?: (sec: number) => void): void {
    const r = this.onLine?.(speaker, text, kind);
    if (r && hold) void Promise.resolve(r).then((sec) => { if (sec > 0) hold(sec); });
  }

  dialogue(speaker: string, line: string, stamp: string | null = 'Вручено'): void {
    const tone = stamp === 'Штраф' ? ' fine' : stamp === 'Предупреждение' || stamp === 'Проверено' ? ' warn' : '';
    this.dialogueEl.innerHTML = `${faceHtml(speaker)}${stamp ? `<span class="stamp thump${tone}">${stamp}</span>` : ''}<span class="who">${speaker}</span><p></p>`;
    this.dialogueEl.classList.toggle('has-face', !!faceFor(speaker));
    this.dlgTyping = { full: `«${line}»`, i: 0, t: 0, p: this.dialogueEl.querySelector('p')! };
    this.dialogueEl.classList.remove('out');
    this.dlgHide = 6 + line.length * 0.045;
    // (the radio's presenter is voiced through the radio itself: Tape.presenterClip)
    if (!speaker.startsWith('Радио')) {
      const el = this.dlgTyping!;
      this.voiced(speaker, line, 'say', (sec) => { if (this.dlgTyping === el || this.dlgTyping?.full === el.full) this.dlgHide = Math.max(this.dlgHide, sec + 1.2); });
    }
  }

  // ------------------------------------------------------------- talk with a choice
  private choiceEl = el('div', 'dialogue choice surface out');
  private choiceKeys: ((e: KeyboardEvent) => void) | null = null;
  get choiceOpen(): boolean { return !this.choiceEl.classList.contains('out'); }

  /** Someone at the roadside asks something; answer with a click or 1, 2, 3. */
  choice(speaker: string, line: string, options: string[], onPick: (i: number) => void): void {
    if (!this.choiceEl.isConnected) this.hud.appendChild(this.choiceEl);
    this.dialogueEl.classList.add('out');
    this.choiceEl.innerHTML = `${faceHtml(speaker)}<span class="who">${speaker}</span><p>«${line}»</p><div class="answers"></div>`;
    this.choiceEl.classList.toggle('has-face', !!faceFor(speaker));
    const box = this.choiceEl.querySelector('.answers')!;
    const pick = (i: number) => { this.closeChoice(); onPick(i); };
    options.forEach((o, i) => {
      const b = el('button', 'answer', `<span class="kbd">${i + 1}</span>${o}`);
      b.addEventListener('click', (e) => { e.stopPropagation(); pick(i); });
      box.appendChild(b);
    });
    this.choiceEl.classList.remove('out');
    this.voiced(speaker, line, 'ask');
    if (this.choiceKeys) window.removeEventListener('keydown', this.choiceKeys, true);
    this.choiceKeys = (e: KeyboardEvent) => {
      const n = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
      if (n && +n <= options.length) { e.preventDefault(); e.stopPropagation(); pick(+n - 1); }
    };
    window.addEventListener('keydown', this.choiceKeys, true);
  }

  closeChoice(): void {
    this.choiceEl.classList.add('out');
    if (this.choiceKeys) { window.removeEventListener('keydown', this.choiceKeys, true); this.choiceKeys = null; }
  }

  /** A scene holds its subtitle until the next beat; a late voice result cannot advance it. */
  sceneLine(speaker: string, line: string): Promise<number> | number {
    this.clearSceneLine();
    this.dialogueEl.innerHTML = '<span class="who"></span><p></p>';
    this.dialogueEl.querySelector('.who')!.textContent = speaker;
    this.dialogueEl.querySelector('p')!.textContent = line;
    this.dialogueEl.classList.remove('out', 'has-face');
    return this.onLine?.(speaker, line, 'say') ?? 0;
  }

  sceneChoices(options: string[], pick: (index: number) => void): void {
    if (!this.choiceEl.isConnected) this.hud.appendChild(this.choiceEl);
    this.choiceEl.innerHTML = '<div class="answers"></div>';
    this.choiceEl.classList.add('scene-answers');
    const answer = (index: number) => { if (this.paused) return; this.closeChoice(); pick(index); };
    options.forEach((text, index) => {
      const b = el('button', 'answer');
      b.textContent = `${index + 1} · ${text}`;
      b.addEventListener('click', event => { event.stopPropagation(); answer(index); });
      this.choiceEl.firstElementChild!.appendChild(b);
    });
    this.choiceEl.classList.remove('out');
    this.choiceKeys = event => {
      const n = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1];
      if (n && +n <= options.length) { event.preventDefault(); event.stopPropagation(); answer(+n - 1); }
    };
    window.addEventListener('keydown', this.choiceKeys, true);
  }

  clearSceneLine(): void {
    this.closeChoice();
    this.choiceEl.classList.remove('scene-answers');
    this.dlgTyping = null; this.dlgHide = 0;
    this.dialogueEl.classList.add('out');
  }

  storyCinema(on: boolean): void {
    this.cinema(on);
    this.root.classList.toggle('story-cinema', on);
    this.clearHint();
  }

  /** The filling-station card: shown while the van stands in a pump bay, null hides it. */
  setFuel(v: { liters: number; talon: number; paid: number; talonsLeft: number; level: number; price: number; note: string; pumping: boolean } | null): void {
    if (!v) { this.fuelEl.classList.add('out'); return; }
    this.fuelEl.classList.remove('out');
    this.fuelEl.classList.toggle('pumping', v.pumping);
    this.fuelEl.innerHTML = `<div class="fuel-head"><b>АЗС</b><span>А-76 · ведомость почты</span></div>
      <div class="fuel-note">${v.note}</div>
      <div class="fuel-bar"><i style="width:${Math.round(v.level * 100)}%"></i></div>
      <div class="fuel-row"><span>Залито <b>${v.liters.toFixed(1)} л</b></span><span>по ведомости</span></div>`;
  }

  toast(text: string, seconds = 1.6): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.remove('out');
    this.toastHide = seconds;
  }

  tip(text: string | null, x = 0, y = 0): void {
    this.tipEl.hidden = !text;
    if (text) { this.tipEl.textContent = text; this.tipEl.style.left = `${x}px`; this.tipEl.style.top = `${y}px`; }
  }

  update(dt: number): void {
    if (this.typing) {
      const ty = this.typing;
      ty.t += dt;
      const n = Math.min(ty.full.length, Math.floor(ty.t * 46));
      if (n !== ty.i) { if (ty.full[n - 1] !== ' ') this.onType?.(); ty.i = n; this.hintText.innerHTML = `${ty.full.slice(0, n)}<span class="caret"></span>`; }
      if (n >= ty.full.length) this.typing = null;
    }
    if (this.dlgTyping) {
      const ty = this.dlgTyping;
      ty.t += dt;
      const n = Math.min(ty.full.length, Math.floor(ty.t * 38));
      if (n !== ty.i) { ty.i = n; ty.p.textContent = ty.full.slice(0, n); }
      if (n >= ty.full.length) this.dlgTyping = null;
    }
    if (this.hintHide > 0 && (this.hintHide -= dt) <= 0) this.hintEl.classList.add('out');
    if (this.dlgHide > 0 && (this.dlgHide -= dt) <= 0) this.dialogueEl.classList.add('out');
    if (this.toastHide > 0 && (this.toastHide -= dt) <= 0) this.toastEl.classList.add('out');
    // the on-screen wheel follows tilt steering too
    if (this.wheelEl && this.input.tilt) this.wheelEl.style.transform = `rotate(${this.input.steer * 120}deg)`;
  }

  toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => undefined);
  }

  toggleHelp(open = !this.helpOpen): void {
    this.helpOpen = open;
    this.helpEl.classList.toggle('out', !open);
  }

  private saveSettings(changed: keyof Settings | null): void {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); } catch { /* private mode */ }
    this.onSettings?.(this.settings, changed);
  }

  // ------------------------------------------------------------- overlays
  private buildOverlays(): void {
    const sheet = el('div', 'map-sheet');
    sheet.innerHTML = `
      <header class="map-header">
        <div>
          <div class="map-meta">Путевой лист · Схема маршрута</div>
          <h2 class="map-title">Ключевск — Заречье</h2>
        </div>
        <div class="map-close-hint">Закрыть <span class="map-kbd">M</span></div>
      </header>`;
    this.mapCanvas.width = 640; this.mapCanvas.height = 400;
    sheet.appendChild(this.mapCanvas);
    sheet.appendChild(el('div', 'map-foot', '<span>— асфальт &nbsp; ┄ грунт &nbsp; ≈ р. Серебрянка</span><span data-progress></span>'));
    this.mapEl.appendChild(sheet);
    this.mapEl.addEventListener('click', () => this.onAction?.('map'));

    const menu = el('div', 'menu');
    menu.innerHTML = '<div class="menu-header"><div class="menu-meta">Остановка</div><h2 class="menu-title">Пауза</h2></div><div class="menu-actions"></div>';
    const menuActions = menu.querySelector('.menu-actions')!;
    const btn = (label: string, fn: () => void) => { const b = el('button', 'btn-line', label); b.addEventListener('click', fn); menuActions.appendChild(b); return b; };
    btn('Продолжить рейс', () => this.onAction?.('pause'));
    btn('Вытащить на дорогу', () => { this.onAction?.('reset'); this.onAction?.('pause'); });
    this.restartBtn = btn('Начать рейс заново', () => this.onRestart?.());
    // out to the title: asks once more (the day is saved, but the game stops)
    const toTitle = this.toTitleBtn = btn('В главное меню', () => {
      if (!toTitle.classList.contains('warn')) { toTitle.classList.add('warn'); toTitle.textContent = this.sandbox ? 'Точно в меню?' : 'Точно в меню? День сохранится'; return; }
      this.onToTitle?.();
    });
    this.tpBox = el('div', 'tp');
    this.tpBox.hidden = true;
    menuActions.appendChild(this.tpBox);
    btn('Управление', () => this.toggleHelp(true));
    btn('Диспетчерская (статистика)', () => window.open('/stats.html', '_blank'));

    // settings
    const set = el('div', 'settings');
    set.innerHTML = '<span class="eyebrow">Настройки</span>';
    const row = (label: string) => { const r = el('div', 'set-row', `<span>${label}</span>`); set.appendChild(r); return r; };
    const q = row('Графика');
    const seg = el('div', 'seg');
    const qBtns: HTMLButtonElement[] = [];
    for (const [id, label] of [['low', 'Быстро'], ['mid', 'Баланс'], ['high', 'Чётко']] as [Quality, string][]) {
      const b = el('button', '', label);
      b.setAttribute('aria-pressed', String(this.settings.quality === id));
      b.addEventListener('click', () => { this.settings.quality = id; qBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); this.saveSettings('quality'); });
      qBtns.push(b); seg.appendChild(b);
    }
    q.appendChild(seg);
    const lk = row('Обзор');
    const range = el('input') as HTMLInputElement;
    range.type = 'range'; range.min = '0.4'; range.max = '2'; range.step = '0.1'; range.value = String(this.settings.look);
    range.setAttribute('aria-label', 'Чувствительность обзора');
    range.addEventListener('input', () => { this.settings.look = Number(range.value); this.saveSettings('look'); });
    lk.appendChild(range);
    const tl = row('Руль наклоном');
    const tiltBtn = el('button', 'switch');
    tiltBtn.setAttribute('aria-pressed', String(this.settings.tilt));
    tiltBtn.setAttribute('aria-label', 'Руль наклоном телефона');
    tiltBtn.addEventListener('click', () => { this.settings.tilt = !this.settings.tilt; tiltBtn.setAttribute('aria-pressed', String(this.settings.tilt)); this.saveSettings('tilt'); });
    tl.appendChild(tiltBtn);
    tl.classList.add('touch-only');
    this.tiltSwitch = tiltBtn;
    menu.appendChild(set);
    this.pauseEl.appendChild(menu);

    const help = el('div', 'help-sheet surface');
    help.innerHTML = '<header><div><span class="eyebrow">Памятка водителю</span><h2>Управление</h2></div><span class="kbd">F1</span></header>';
    const cols = el('div', 'help-cols');
    const col = (title: string, rows: [string, string][], kbd: boolean) => {
      const c = el('section', '', `<h3>${title}</h3>`);
      const l = el('div', 'keys-list');
      for (const [k, v] of rows) l.append(el('span', kbd ? 'kbd' : 'tag', k), el('span', '', v));
      c.appendChild(l);
      cols.appendChild(c);
    };
    {
      const c = el('section', 'help-keys', '<h3>Клавиатура и мышь</h3>');
      for (const [title, rows] of KEY_GROUPS) {
        c.appendChild(el('h4', '', title));
        const l = el('div', 'keys-list');
        for (const [k, v] of rows) l.append(el('span', 'kbd', k), el('span', '', v));
        c.appendChild(l);
      }
      cols.appendChild(c);
    }
    col('Сенсорный экран', TOUCH_HELP, false);
    help.appendChild(cols);
    help.appendChild(el('p', 'help-note', 'ГАИ на выезде из Ключевска: знак «60», радар. Махнул жезлом — остановись, иначе погоня до развилки.'));
    const close = el('button', 'btn-primary', 'Понятно');
    close.addEventListener('click', (e) => { e.stopPropagation(); this.toggleHelp(false); });
    help.appendChild(close);
    this.helpEl.appendChild(help);
    this.helpEl.addEventListener('click', (e) => { if (e.target === this.helpEl) this.toggleHelp(false); });

    this.root.append(this.mapEl, this.pauseEl, this.endEl, this.helpEl);
  }

  private tiltSwitch: HTMLButtonElement | null = null;
  /** Tilt could not be enabled (no sensor or permission denied): flip the switch back. */
  tiltFailed(): void {
    this.settings.tilt = false;
    this.tiltSwitch?.setAttribute('aria-pressed', 'false');
    this.saveSettings(null);
    this.toast('Датчик наклона недоступен', 2.4);
  }

  /** Free-roam mode: no schedule, parcels or police; the pause menu gets a teleport list. */
  setSandbox(on: boolean, places: [string, string][] = []): void {
    this.sandbox = on;
    this.hud.classList.toggle('sandbox', on);
    this.restartBtn.hidden = on;
    this.tpBox.hidden = !on;
    this.tpBox.replaceChildren();
    if (!on) return;
    this.tpBox.appendChild(el('span', 'eyebrow', 'Телепорт'));
    for (const [id, label] of places) {
      const b = el('button', 'btn-line', label);
      b.addEventListener('click', () => { this.onTeleport?.(id); this.onAction?.('pause'); });
      this.tpBox.appendChild(b);
    }
    const out = el('button', 'btn-line', 'Выйти в меню');
    out.addEventListener('click', () => location.reload());
    this.tpBox.appendChild(out);
  }

  setPaused(p: boolean): void {
    this.paused = p;
    this.root.classList.toggle('cinema-paused', p);
    this.pauseEl.classList.toggle('out', !p);
    if (!p && this.toTitleBtn) { this.toTitleBtn.classList.remove('warn'); this.toTitleBtn.textContent = 'В главное меню'; }
  }

  /** A short fade to dark, then `done` (on the way back to the title). */
  leave(done: () => void): void {
    const veil = el('div', 'leave-veil');
    document.body.appendChild(veil);
    requestAnimationFrame(() => veil.classList.add('on'));
    setTimeout(done, 450);
  }

  /** Pre-renders the static part of the paper map. */
  buildMap(ground: Ground, stops: Stop[]): void {
    const W = 640, H = 400, pad = 36;
    const pts = ground.main.samples;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of ground.roads.flatMap((r) => r.samples)) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    // map is drawn with north (−Z) to the right so the long route fits landscape
    const k = Math.min((W - pad * 2) / (maxZ - minZ), (H - pad * 2) / (maxX - minX));
    this.mapXf = { minX, minZ, k, w: W, h: H };
    const P = (x: number, z: number): [number, number] => [W - pad - (z - minZ) * k, H / 2 + (x - (minX + maxX) / 2) * k];
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d')!;
    const th = uiTheme();

    // Map background: deep, warm dark canvas matching unified theme
    g.fillStyle = '#131417';
    g.fillRect(0, 0, W, H);

    // Subtle topographical chart border & compass direction
    g.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    g.lineWidth = 1;
    g.strokeRect(10.5, 10.5, W - 21, H - 21);

    g.fillStyle = th.fg4;
    g.font = `600 11px ${th.label}`;
    g.textAlign = 'right';
    g.fillText('СЕВЕР →', W - 18, 26);

    // Forest area: authentic woodland wash along the road with neat boundary & pine glyphs
    const m = ground.marks;
    const forestPts = pts.filter(p => p.s >= m.forest && p.s <= m.mud);
    if (forestPts.length > 2) {
      g.save();
      const leftSide: [number, number][] = [];
      const rightSide: [number, number][] = [];
      const w = 24;
      for (let i = 0; i < forestPts.length; i++) {
        const [x, y] = P(forestPts[i].x, forestPts[i].z);
        const pPrev = forestPts[Math.max(0, i - 1)];
        const pNext = forestPts[Math.min(forestPts.length - 1, i + 1)];
        const [xPrev, yPrev] = P(pPrev.x, pPrev.z);
        const [xNext, yNext] = P(pNext.x, pNext.z);
        let dx = xNext - xPrev;
        let dy = yNext - yPrev;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const nx = -dy;
        const ny = dx;
        leftSide.push([x + nx * w, y + ny * w]);
        rightSide.push([x - nx * w, y - ny * w]);
      }
      g.fillStyle = 'rgba(140, 178, 120, 0.14)';
      g.strokeStyle = 'rgba(140, 178, 120, 0.35)';
      g.lineWidth = 1;
      g.setLineDash([3, 4]);
      g.beginPath();
      leftSide.forEach(([x, y], idx) => { if (idx === 0) g.moveTo(x, y); else g.lineTo(x, y); });
      for (let i = rightSide.length - 1; i >= 0; i--) {
        g.lineTo(rightSide[i][0], rightSide[i][1]);
      }
      g.closePath();
      g.fill();
      g.stroke();
      g.setLineDash([]);

      // Subtle pine glyphs inside forest area
      g.fillStyle = 'rgba(140, 178, 120, 0.55)';
      for (let i = 4; i < forestPts.length - 4; i += 8) {
        const [x, y] = P(forestPts[i].x, forestPts[i].z);
        const pPrev = forestPts[Math.max(0, i - 1)];
        const pNext = forestPts[Math.min(forestPts.length - 1, i + 1)];
        const [xPrev, yPrev] = P(pPrev.x, pPrev.z);
        const [xNext, yNext] = P(pNext.x, pNext.z);
        let dx = xNext - xPrev;
        let dy = yNext - yPrev;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        for (const dist of [-14, 14]) {
          const tx = x + nx * dist;
          const ty = y + ny * dist;
          g.beginPath();
          g.moveTo(tx, ty - 3.5);
          g.lineTo(tx - 2, ty + 2);
          g.lineTo(tx + 2, ty + 2);
          g.closePath();
          g.fill();
        }
      }
      g.restore();
    }

    // River
    g.strokeStyle = th.water;
    g.lineWidth = 3;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    ground.riverPts.forEach((r, i) => { const [x, y] = P(r.x, r.z); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();

    // Roads by surface
    const style = (s: number) => {
      const z = ground.main.zoneAt(s).surface;
      return z === 'asphalt' ? { c: th.fg, w: 2.8, d: [] as number[] }
           : z === 'wood' ? { c: th.fg2, w: 3.8, d: [] }
           : z === 'mud' ? { c: th.fg3, w: 2.2, d: [3, 4] }
           : { c: th.fg2, w: 2.0, d: [6, 4] };
    };
    for (let i = 1; i < pts.length; i++) {
      const st = style(pts[i].s);
      g.strokeStyle = st.c; g.lineWidth = st.w; g.setLineDash(st.d);
      const [x0, y0] = P(pts[i - 1].x, pts[i - 1].z), [x1, y1] = P(pts[i].x, pts[i].z);
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    }
    g.setLineDash([]);

    // Lake by the branch road
    const L = ground.lake;
    const [lx, ly] = P(L.x, L.z);
    g.fillStyle = th.water;
    g.strokeStyle = th.water;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(lx, ly, L.r * k, 0, Math.PI * 2);
    g.globalAlpha = 0.28;
    g.fill();
    g.globalAlpha = 0.85;
    g.stroke();
    g.globalAlpha = 1;

    // Shikhan: authentic elevation contour and peak glyph
    const [hx, hy] = P(ground.shikhan.x, ground.shikhan.z);
    const sr = ground.shikhan.r * k;
    g.strokeStyle = 'rgba(243, 236, 216, 0.2)';
    g.lineWidth = 1;
    g.setLineDash([4, 4]);
    g.beginPath(); g.ellipse(hx, hy, sr, sr * 0.82, 0.25, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.ellipse(hx, hy, sr * 0.52, sr * 0.42, 0.25, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.fillStyle = th.fg3;
    g.beginPath(); g.moveTo(hx, hy - 4); g.lineTo(hx - 3, hy + 3); g.lineTo(hx + 3, hy + 3); g.closePath(); g.fill();

    // Branch road towards the lake
    for (let i = 1; i < ground.stub.samples.length; i++) {
      const a = ground.stub.samples[i - 1], b = ground.stub.samples[i];
      const surf = ground.stub.zoneAt(b.s).surface;
      g.strokeStyle = surf === 'asphalt' ? th.fg : th.fg2;
      g.lineWidth = surf === 'asphalt' ? 2.8 : 2.0;
      g.setLineDash(surf === 'asphalt' ? [] : [6, 4]);
      const [x0, y0] = P(a.x, a.z), [x1, y1] = P(b.x, b.z);
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    }

    // Back roads & spurs: quiet dashed trails
    g.strokeStyle = th.fg3; g.lineWidth = 1.2; g.setLineDash([3, 4]);
    for (const road of [...ground.sideRoads, ...ground.branchSpurs, ground.homeRoad]) {
      g.beginPath();
      road.samples.forEach((p, i) => { const [x, y] = P(p.x, p.z); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
    }
    g.setLineDash([]);

    // Map labels
    g.font = `700 15px ${th.label}`;
    g.fillStyle = th.fg;
    const label = (s: number, text: string, dy: number) => {
      const f = ground.main.frame(s);
      const [x, y] = P(f.x, f.z);
      g.textAlign = 'center';
      g.fillText(text, x, y + dy);
    };
    label(40, 'Ключевск', -16);
    label(m.junction, 'развилка', 22);
    label(m.bridge, 'мост', -14);

    g.font = `600 12px ${th.label}`; g.fillStyle = th.water;
    const r0 = ground.riverPts[Math.floor(ground.riverPts.length * 0.2)];
    if (r0) { const [x, y] = P(r0.x, r0.z); g.fillText('р. Серебрянка', x, y - 8); }

    g.fillText('оз. Кайынкуль', lx, ly + L.r * k + 14);
    g.fillStyle = th.fg3;
    g.fillText('шихан', hx, hy - sr - 4);
    const q = ground.branchSpurs.find((r) => r.id === 'quarry');
    if (q) { const e = q.samples[q.samples.length - 1]; const [qx, qy] = P(e.x, e.z); g.fillText('карьер', qx, qy + 14); }
    // Home village
    const hr = ground.homeRoad.samples, he = hr[hr.length - 1];
    const [ux, uy] = P(he.x, he.z);
    g.fillStyle = th.fg2; g.font = `700 13px ${th.label}`;
    g.fillText('Урманлы · дом', ux, uy + 16);

    this.mapBase = c;
    this.drawStops = (gg) => {
      gg.font = `700 15px ${th.label}`;
      for (const s of stops) {
        const [x, y] = P(s.pos.x, s.pos.z);
        if (s.done) {
          gg.fillStyle = th.fg4;
          gg.beginPath(); gg.arc(x, y, 4, 0, Math.PI * 2); gg.fill();
          gg.textAlign = 'center';
          gg.fillText(s.name, x, y - 11);
          gg.strokeStyle = th.fg4; gg.lineWidth = 1.2;
          const w = gg.measureText(s.name).width / 2 + 3;
          gg.beginPath(); gg.moveTo(x - w, y - 15); gg.lineTo(x + w, y - 15); gg.stroke();
        } else {
          gg.fillStyle = th.fg;
          gg.beginPath(); gg.arc(x, y, 5, 0, Math.PI * 2); gg.fill();
          gg.strokeStyle = 'rgba(243, 236, 216, 0.35)'; gg.lineWidth = 1.5;
          gg.beginPath(); gg.arc(x, y, 8, 0, Math.PI * 2); gg.stroke();
          gg.textAlign = 'center';
          gg.fillText(s.name, x, y - 13);
        }
      }
    };
    this.P = P;
  }
  private drawStops: ((g: CanvasRenderingContext2D) => void) | null = null;
  private P: ((x: number, z: number) => [number, number]) | null = null;

  setMap(open: boolean, car?: { x: number; z: number; yaw: number }, progress?: string, routeTitle?: string): void {
    this.mapOpen = open;
    this.mapEl.classList.toggle('out', !open);
    if (!open || !this.mapBase || !this.P) return;
    if (routeTitle) {
      const titleEl = this.mapEl.querySelector('.map-title');
      if (titleEl) titleEl.textContent = routeTitle.replace(/^[^:]+:\s*/, '');
    }
    const g = this.mapCanvas.getContext('2d')!;
    g.clearRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    g.drawImage(this.mapBase, 0, 0);
    this.drawStops?.(g);
    if (car) {
      const [x, y] = this.P(car.x, car.z);
      g.save();
      g.translate(x, y);
      // forward is −Z (map right); yaw rotates forward towards +X (map down)
      g.rotate(-car.yaw);
      g.fillStyle = uiTheme().accent;
      g.beginPath(); g.moveTo(10, 0); g.lineTo(-6, 6); g.lineTo(-3, 0); g.lineTo(-6, -6); g.closePath(); g.fill();
      g.restore();
    }
    const p = this.mapEl.querySelector('[data-progress]');
    if (p && progress) p.textContent = progress;
  }

  hideEnd(): void {
    this.endEl.classList.add('out');
    this.hud.classList.remove('hidden');
  }

  private cineEl = el('div', 'cine out');
  /**
   * A cutscene outside the cab (Cutscene.ts): letterbox bars and a caption in the corner; the
   * dashboard, the route strip, the touch controls and any open sheet (the evening journal, the
   * board) step aside, the subtitles stay.
   */
  cinema(on: boolean, title = '', text = ''): void {
    const c = this.cineEl;
    if (!c.isConnected) this.root.appendChild(c);
    if (on) c.innerHTML = `<i class="bar top"></i><i class="bar bottom"></i><div class="cine-cap">${title ? `<span class="eyebrow">${title}</span>` : ''}${text ? `<p>${text}</p>` : ''}</div>`;
    c.classList.toggle('out', !on);
    this.root.classList.toggle('cinema', on);
  }

  // ------------------------------------------------------------- the working day
  private boardEl = el('div', 'overlay out');
  private boardKeys: ((e: KeyboardEvent) => void) | null = null;
  get boardOpen(): boolean { return !this.boardEl.classList.contains('out'); }

  /** Morning at the post office: pick up to CAPACITY of the day's orders, then go. */
  showBoard(info: DayInfo, p: Profile, extra: { newPlace: string | null; note?: string | null; onRepair: (kind: RepairKind) => void; onGo: (ids: string[]) => void }): void {
    if (!this.boardEl.isConnected) this.root.appendChild(this.boardEl);
    this.hud.classList.add('hidden');
    const picked = new Set<string>();
    const card = el('div', 'end board');
    const due = (s: number) => `срочно (${Math.round(s / 60)} мин)`;
    // the waybill: grouped by stop, in the order of the route
    const stops: string[] = [];
    for (const o of info.orders) if (!stops.includes(o.dest)) stops.push(o.dest);
    const waybill = stops.map((d, idx) => {
      const destOrders = info.orders.filter((o) => o.dest === d);
      const itemsHtml = destOrders.map((o) => {
        const badges: string[] = [];
        if (o.fragile) badges.push('<span class="tag-frag">стекло</span>');
        if (o.due !== null) badges.push(`<span class="tag-urg">${due(o.due)}</span>`);
        const cleanTitle = o.title.replace(/\s*—\s*стекло/i, '');
        return `<span class="wb-cargo-item">${cleanTitle}${badges.length ? ' ' + badges.join(' ') : ''}</span>`;
      }).join(' · ');
      const who = destWho(d);
      return `<li class="wb-row">
        <span class="wb-num">${idx + 1}</span>
        <div class="wb-info">
          <div class="wb-dest-line">
            <span class="wb-dest-name">${destName(d)}</span>
            ${who ? `<span class="wb-dest-who">— ${who}</span>` : ''}
          </div>
          <div class="wb-cargo-line">${itemsHtml}</div>
        </div>
      </li>`;
    }).join('');

    card.innerHTML = `
      <div class="board-header">
        <div class="board-meta">Отделение связи Ключевск · День ${info.day}</div>
        <h1 class="board-title">${info.date}</h1>
        <p class="board-forecast">${info.forecast}${extra.newPlace ? `<br><span class="board-news">На маршруте: «${extra.newPlace}» — поворот по указателю.</span>` : ''}${extra.note ? `<br><span class="board-news">${extra.note}</span>` : ''}</p>
      </div>

      <div class="board-section">
        <div class="board-sec-head">
          <span class="board-sec-title">Путевой лист</span>
          <span class="board-sec-sub">${info.route}</span>
        </div>
        <ol class="wb-stops">${waybill}</ol>
      </div>

      <div class="board-section">
        <div class="board-sec-head">
          <span class="board-sec-title">Попутные просьбы</span>
          <span class="board-sec-sub">до ${CAPACITY} ${info.requests.length ? 'заказов' : ''}</span>
        </div>
        <div class="orders"></div>
      </div>

      <div class="board-footer">
        <div class="board-car-warn" style="display:none"></div>
        <div class="board-bottom-bar">
          <div class="board-fuel-info"></div>
          <div class="board-actions"></div>
        </div>
      </div>`;

    const list = card.querySelector('.orders')!;
    const carWarn = card.querySelector('.board-car-warn') as HTMLElement;
    const fuelInfo = card.querySelector('.board-fuel-info') as HTMLElement;
    const actions = card.querySelector('.board-actions')!;
    const go = el('button', 'board-btn-go', 'В рейс <span class="board-kbd">Enter</span>') as HTMLButtonElement;
    const buttons: HTMLButtonElement[] = [];

    const refresh = () => {
      buttons.forEach((b, i) => {
        const on = picked.has(info.requests[i].id);
        b.classList.toggle('picked', on);
        b.disabled = !on && picked.size >= CAPACITY;
      });

      if (needsRepair(p)) {
        carWarn.style.display = 'block';
        carWarn.innerHTML = `⚠️ Машина требует ремонта: ${carLine(p)}`;
      } else {
        carWarn.style.display = 'none';
        carWarn.innerHTML = '';
      }

      fuelInfo.innerHTML = `<span>Бак: <b>${Math.round(p.fuel * 100)} %</b></span><span class="sep">·</span><span>Талоны: <b>${p.talons.toFixed(0)} л</b></span>${p.fuel < 0.45 ? '<span class="fuel-alert">мало бензина, заправься по пути</span>' : ''}`;

      actions.innerHTML = '';
      for (const b of repairButtons(p, 'btn-line', (kind) => { extra.onRepair(kind); refresh(); })) actions.appendChild(b);
      actions.appendChild(go);
    };

    if (!info.requests.length) {
      list.innerHTML = '<p class="req-none">Сегодня никто ни о чём не просит.</p>';
    }

    info.requests.forEach((o, i) => {
      const b = el(
        'button',
        'order',
        `<span class="order-n">${i + 1}</span>` +
        `<div class="order-content">` +
          `<div class="order-header">` +
            `<span class="order-route">${o.from} <span class="order-arrow">→</span> ${destName(o.dest)}</span>` +
            `<span class="order-pay">${o.letter ? 'старое письмо' : 'по пути'}</span>` +
          `</div>` +
          `<div class="order-desc">${o.note}${o.fragile ? ' <span class="tag-frag">стекло</span>' : ''}</div>` +
        `</div>`
      ) as HTMLButtonElement;
      b.addEventListener('click', () => {
        if (picked.has(o.id)) picked.delete(o.id);
        else if (picked.size < CAPACITY) picked.add(o.id);
        refresh();
        b.blur();
      });
      buttons.push(b);
      list.appendChild(b);
    });

    const start = () => { this.hideBoard(); extra.onGo([...picked]); };
    go.addEventListener('click', start);
    refresh();
    this.boardEl.innerHTML = '';
    this.boardEl.appendChild(card);
    this.boardEl.classList.remove('out');
    const opened = performance.now();
    if (this.boardKeys) window.removeEventListener('keydown', this.boardKeys, true);
    this.boardKeys = (e: KeyboardEvent) => {
      // a held key from the page before must not send the van out
      if (!this.boardOpen || e.repeat || performance.now() - opened < 250) return;
      const n = /^Digit([1-9])$/.exec(e.code)?.[1] ?? /^Numpad([1-9])$/.exec(e.code)?.[1];
      if (n && buttons[+n - 1]) { e.preventDefault(); e.stopPropagation(); if (!buttons[+n - 1].disabled) buttons[+n - 1].click(); }
      else if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); e.stopPropagation(); start(); }
    };
    window.addEventListener('keydown', this.boardKeys, true);
  }

  hideBoard(): void {
    this.boardEl.classList.add('out');
    this.hud.classList.remove('hidden');
    if (this.boardKeys) { window.removeEventListener('keydown', this.boardKeys, true); this.boardKeys = null; }
  }

  /** Evening: deliveries, small stories, salary notes and the van's condition. */
  showEvening(info: DayInfo, st: RunStats, rec: Reckoning, p: Profile, extra: { onRepair: (kind: RepairKind) => void; onNext: () => void; onHome?: () => void; pay: { lines: [string, number, string?][]; notes: [string, string][] }; premium: number }): void {
    this.hud.classList.add('hidden');
    const mm = Math.floor(st.time / 60), ss = Math.floor(st.time % 60).toString().padStart(2, '0');
    this.endEl.innerHTML = '';
    const card = el('div', 'end surface');
    const journal = [...rec.journal, ...extra.pay.notes].map(([l, n]) => `<dt>${l}</dt><dd>${n}</dd>`).join('');
    card.innerHTML = `<span class="eyebrow">Вечер · день ${info.day} · ${info.date}</span><h2>Журнал</h2>
      <p>Зинаида Павловна: ${rec.word}${st.remarks.length ? `<br><span class="remarks">Замечания: ${st.remarks.join(', ')}.</span>` : ''}</p>
      <dl class="fields">${journal}</dl>
      <dl class="fields"><dt>В пути</dt><dd>${mm} мин ${ss} с · ${(st.distance / 1000).toFixed(1).replace('.', ',')} км</dd>
      <dt>ГАИ</dt><dd>${policeLine(st)}</dd>
      <dt>Машина</dt><dd class="car-line">${carLine(p)} · бак ${Math.round(p.fuel * 100)} %</dd></dl>`;
    const actions = el('div', 'title-actions');
    const fixes = repairButtons(p, 'btn-ghost', (kind) => {
      extra.onRepair(kind);
      for (const b of fixes) { b.disabled = true; }
      fixes[kind === 'grandpa' ? 0 : 1].textContent = 'Починили';
      const line = card.querySelector('.car-line');
      if (line) line.innerHTML = `${carLine(p)} · бак ${Math.round(p.fuel * 100)} %`;
    });
    for (const b of fixes) actions.appendChild(b);
    if (extra.onHome) {
      const home = el('button', 'btn-ghost', 'Доехать домой');
      home.addEventListener('click', () => { this.hideEnd(); extra.onHome?.(); });
      actions.appendChild(home);
    }
    const next = el('button', 'btn-primary', 'Следующий день');
    next.addEventListener('click', () => { this.hideEnd(); extra.onNext(); });
    actions.appendChild(next);
    card.appendChild(actions);
    this.endEl.appendChild(card);
    this.endEl.classList.remove('out');
  }

  private storyEl = el('div', 'blackout story out');
  private storyKeys: ((e: KeyboardEvent) => void) | null = null;
  get storyOpen(): boolean { return !this.storyEl.classList.contains('out'); }

  /**
   * A page of the story told between the drives (the prologue), laid out like a page of the family
   * album: a photo print — the picture, or a placeholder with its brief until there is one — with
   * the film camera's orange date in the corner, and beside it the chapter, a heading, the words and
   * the answers. Enter takes the first answer, 1…3 any; `skip` adds a quiet way past it all.
   */
  storyPage(eyebrow: string, text: string, opts: { title?: string; speaker?: string; options?: string[]; pick?: (i: number) => void; skip?: () => void; image?: StoryImage; step?: [number, number] } = {}): void {
    this.hud.classList.add('hidden');
    const s = this.storyEl;
    if (!s.isConnected) { s.classList.add('out'); this.root.appendChild(s); void s.offsetWidth; }
    const options = opts.options ?? ['Дальше'];
    const img = opts.image;
    const url = img ? storyArt(img.id) : null;
    const shape = img?.portrait ? '3:4' : '4:3';
    const photo = !img ? '' : `<figure class="st-print${img.portrait ? ' portrait' : ''}"><div class="st-photo">${url
      ? `<img src="${url}" alt="">`
      : `<div class="st-ph"><span class="st-ph-tag">Кадр · ${opts.title ?? eyebrow}</span><span class="st-ph-brief">${img.brief}</span><span class="st-ph-file">src/assets/story/${img.id}.jpg · ${shape}</span></div>`}${img.date ? `<span class="st-date">${img.date}</span>` : ''}</div>${opts.title ? `<figcaption>${opts.title}</figcaption>` : ''}</figure>`;
    const dots = opts.step ? `<span class="st-dots" aria-label="Страница ${opts.step[0]} из ${opts.step[1]}">${Array.from({ length: opts.step[1] }, (_, i) => `<i class="${i < opts.step![0] ? 'on' : ''}"></i>`).join('')}</span>` : '<span></span>';
    s.innerHTML = `${url ? `<div class="st-backdrop" style="background-image:url('${url}')"></div>` : ''}<div class="tt-grain"></div>
      <div class="st-stage${img ? '' : ' bare'}${img?.portrait ? ' portrait' : ''}">${photo}
        <div class="st-text"><span class="st-chapter">${eyebrow}</span>${opts.title ? `<span class="st-title">${opts.title}</span>` : ''}<span class="st-rule"></span>
          ${opts.speaker ? `<span class="st-who">${opts.speaker}</span><p class="st-body quote">«${text}»</p>` : `<p class="st-body">${text}</p>`}
          <div class="st-answers"></div><div class="st-foot">${dots}</div></div></div>`;
    if (opts.speaker) this.voiced(opts.speaker, text, 'page');
    const box = s.querySelector('.st-answers')!;
    const foot = s.querySelector('.st-foot')!;
    let done = false;
    const pick = (i: number) => {
      if (done) return;
      done = true;
      if (this.storyKeys) { window.removeEventListener('keydown', this.storyKeys, true); this.storyKeys = null; }
      opts.pick?.(i);
    };
    options.forEach((o, i) => {
      // one way on: the blue button; a choice: answers alike, numbered
      const b = el('button', options.length > 1 ? 'btn-line' : 'btn-primary', options.length > 1 ? `<span class="kbd">${i + 1}</span><span>${o}</span>` : `${o} <span class="kbd">Enter</span>`);
      b.addEventListener('click', (e) => { e.stopPropagation(); pick(i); });
      box.appendChild(b);
    });
    if (opts.skip) {
      const sk = el('button', 'st-skip', 'Пропустить пролог');
      sk.addEventListener('click', (e) => { e.stopPropagation(); if (!done) { done = true; opts.skip!(); } });
      foot.appendChild(sk);
    }
    s.classList.remove('out');
    const shown = performance.now();
    if (this.storyKeys) window.removeEventListener('keydown', this.storyKeys, true);
    this.storyKeys = (e: KeyboardEvent) => {
      if (e.repeat || performance.now() - shown < 350) return;
      const n = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
      if (n && +n <= options.length) { e.preventDefault(); e.stopPropagation(); pick(+n - 1); }
      else if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') { e.preventDefault(); e.stopPropagation(); pick(0); }
    };
    window.addEventListener('keydown', this.storyKeys, true);
  }

  hideStory(): void {
    this.storyEl.classList.add('out');
    if (this.storyKeys) { window.removeEventListener('keydown', this.storyKeys, true); this.storyKeys = null; }
    if (this.titleEl.classList.contains('out')) {
      this.hud.classList.remove('hidden');
    }
  }

  /** A fade to black with a card; `skip`: a tap, Enter or Space ends it early (the week between days). */
  blackout(title: string, text: string, seconds: number, mid: () => void, done: () => void, stamp = 'Протокол', skip = false): void {
    const b = this.blackEl;
    if (!b.isConnected) this.root.appendChild(b);
    b.innerHTML = `<div class="bo-card"><span class="eyebrow">${title}</span><p>${text}</p>${stamp ? `<span class="stamp thump${stamp === 'Протокол' ? ' fine' : ''}">${stamp}</span>` : ''}${skip ? '<span class="bo-skip">Дальше <span class="kbd">Enter</span></span>' : ''}</div>`;
    b.classList.remove('out');
    let midDone = false, over = false;
    const runMid = () => { if (!midDone) { midDone = true; mid(); } };
    const finish = () => {
      if (over) return;
      over = true;
      runMid();
      b.classList.add('out');
      b.removeEventListener('pointerdown', onTap);
      window.removeEventListener('keydown', onKey, true);
      done();
    };
    const onTap = () => finish();
    const onKey = (e: KeyboardEvent) => { if (e.code === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter') { e.preventDefault(); e.stopPropagation(); finish(); } };
    if (skip) {
      // (not straight away: the key that started the day must not skip its first words)
      setTimeout(() => { if (!over) { b.addEventListener('pointerdown', onTap); window.addEventListener('keydown', onKey, true); } }, 600);
    }
    setTimeout(runMid, 1300);
    setTimeout(finish, 1300 + seconds * 1000);
  }

  // ------------------------------------------------------------- touch
  private buildTouch(): void {
    const t = this.touchEl;
    const look = el('div', 't-look');
    const steer = el('div', 't-steer');
    const wheel = el('div', 'wheel');
    steer.appendChild(wheel);
    this.wheelEl = wheel;
    const pedals = el('div', 't-pedals');
    const brake = el('button', 'pedal', 'Тормоз');
    const gas = el('button', 'pedal gas', 'Газ');
    brake.setAttribute('aria-label', 'Тормоз / задний ход');
    pedals.append(brake, gas);
    // primary controls stay under the thumb; the rest live in a drawer
    const btns = el('div', 't-buttons');
    const drawer = el('div', 't-drawer');
    this.drawer = drawer;
    const tb = (id: string, label: string, a?: Action, parent: HTMLElement = btns) => {
      const b = el('button', 't-btn', label);
      if (a) b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onAction?.(a); b.classList.add('down'); });
      b.addEventListener('pointerup', () => b.classList.remove('down'));
      b.addEventListener('pointercancel', () => b.classList.remove('down'));
      parent.appendChild(b);
      this.touchBtns[id] = b;
      return b;
    };
    tb('handbrake', 'Ручник', 'handbrake');
    tb('gear', 'Ключ', 'gearMode');
    const more = tb('more', ICON.more);
    more.classList.add('more');
    more.setAttribute('aria-label', 'Ещё органы управления');
    more.addEventListener('pointerdown', (e) => { e.preventDefault(); drawer.classList.toggle('open'); more.classList.toggle('on', drawer.classList.contains('open')); });
    tb('ignition', 'Завести', 'start', drawer);
    tb('4wd', 'Мост 4×4', '4wd', drawer);
    tb('low', 'Понижайка', 'low', drawer);
    tb('lights', 'Фары', 'lights', drawer);
    tb('wipers', 'Дворники', 'wipers', drawer);
    tb('window', 'Стекло', 'window', drawer);
    tb('map', 'Карта', 'map', drawer);
    tb('tape', 'Радио', 'tape', drawer);
    tb('volDown', 'Тише', 'volDown', drawer);
    tb('volUp', 'Громче', 'volUp', drawer);
    tb('tapeNext', 'Песня', 'tapeNext', drawer);
    tb('smoke', 'Закурить', 'smoke', drawer);
    tb('stub', 'Потушить', 'stub', drawer);
    btns.appendChild(drawer);
    const horn = tb('horn', 'Сигнал');
    horn.classList.add('horn');
    horn.addEventListener('pointerdown', (e) => { e.preventDefault(); this.input.setTouchHorn(true); horn.classList.add('down'); });
    const hornUp = () => { this.input.setTouchHorn(false); horn.classList.remove('down'); };
    horn.addEventListener('pointerup', hornUp);
    horn.addEventListener('pointercancel', hornUp);
    horn.addEventListener('pointerleave', hornUp);
    t.append(look, steer, pedals, btns);
    this.root.appendChild(t);

    // steering: horizontal drag relative to touch-down point
    let sid = -1, sx = 0;
    steer.addEventListener('pointerdown', (e) => {
      sid = e.pointerId; sx = e.clientX;
      steer.setPointerCapture(e.pointerId);
      this.input.setTouchSteer(0);
    });
    steer.addEventListener('pointermove', (e) => {
      if (e.pointerId !== sid) return;
      const v = Math.max(-1, Math.min(1, (e.clientX - sx) / (window.innerWidth * 0.14)));
      this.input.setTouchSteer(v);
      wheel.style.transform = `rotate(${v * 120}deg)`;
    });
    const steerEnd = (e: PointerEvent) => { if (e.pointerId !== sid) return; sid = -1; this.input.setTouchSteer(null); wheel.style.transform = ''; };
    steer.addEventListener('pointerup', steerEnd);
    steer.addEventListener('pointercancel', steerEnd);

    // pedals: analog by vertical press position
    const pedal = (b: HTMLElement, which: 'gas' | 'brake') => {
      const set = (e: PointerEvent) => {
        const r = b.getBoundingClientRect();
        this.input.setTouchPedal(which, Math.max(0.35, Math.min(1, 1.15 - (e.clientY - r.top) / r.height * 0.8)));
      };
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add('down'); set(e); });
      b.addEventListener('pointermove', (e) => { if (b.hasPointerCapture(e.pointerId)) set(e); });
      const up = () => { this.input.setTouchPedal(which, 0); b.classList.remove('down'); };
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
    };
    pedal(gas, 'gas');
    pedal(brake, 'brake');

    // look zone: drag to look, tap to use cabin hotspots
    let lid = -1, lx = 0, ly = 0, moved = 0;
    look.addEventListener('pointerdown', (e) => { lid = e.pointerId; lx = e.clientX; ly = e.clientY; moved = 0; look.setPointerCapture(e.pointerId); this.input.touchLooking = true; });
    look.addEventListener('pointermove', (e) => {
      if (e.pointerId !== lid) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      moved += Math.abs(dx) + Math.abs(dy);
      lx = e.clientX; ly = e.clientY;
      this.input.look(dx, dy, 0.0065);
    });
    const lookEnd = (e: PointerEvent) => {
      if (e.pointerId !== lid) return;
      lid = -1; this.input.touchLooking = false;
      if (moved < 8) this.input.onClick?.(e.clientX, e.clientY);
    };
    look.addEventListener('pointerup', lookEnd);
    look.addEventListener('pointercancel', lookEnd);
  }

  /** Shows touch controls once a touch is seen (and hides them on keyboard use). */
  setTouchMode(on: boolean): void {
    this.touchEl.classList.toggle('on', on);
    this.root.classList.toggle('touch-mode', on);
  }
}

/** The van's state in a line: how whole it is, which way it pulls, whether the radiator leaks, and whether it needs repair. */
function carLine(p: Profile): string {
  const bits = [`${Math.round((1 - p.damage) * 100)} %`];
  if ((p.wear?.steer ?? 0) > 0.12) bits.push(`тянет ${p.wear!.pull < 0 ? 'влево' : 'вправо'}`);
  if ((p.wear?.rad ?? 0) > 0.1) bits.push('течёт радиатор');
  if (needsRepair(p)) bits.push('нужен ремонт');
  return bits.join(' · ');
}

/** The two ways to get the van mended: alone in the grandfather's garage, parts only, or at Kolka's workshop, parts and labour. */
function repairButtons(p: Profile, cls: string, pick: (kind: RepairKind) => void): HTMLButtonElement[] {
  if (!needsRepair(p)) return [];
  const mk = (kind: RepairKind, label: string) => {
    const b = el('button', cls, label) as HTMLButtonElement;
    b.addEventListener('click', () => pick(kind));
    return b;
  };
  return [mk('grandpa', 'В гараж деда — самому'), mk('kolka', 'К Кольке в мастерскую')];
}

/** The speaker's passport photo pinned to the card's corner (or a monogram until there is one). */
function faceHtml(speaker: string): string {
  const f = faceFor(speaker);
  if (!f) return '';
  return `<span class="face">${f.url ? `<img src="${f.url}" alt="">` : `<span class="face-mono">${f.initials}</span>`}</span>`;
}
