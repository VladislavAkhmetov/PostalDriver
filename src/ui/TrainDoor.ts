import './trainDoor.css';

/**
 * Foreground overlay for the 10-second POV Soviet ER2/ER9 commuter train
 * vestibule cutscene. Renders one blue-green painted metal sliding door leaf
 * with slight oblique perspective, adjacent leaf seam, thick rounded black
 * rubber gasket, lower horizontal guard rail, and worn brick-red stencilled
 * Cyrillic warning on a fully transparent window aperture.
 */

let doorInstanceCounter = 0;

interface StencilGlyph {
  readonly x: number;
  readonly path: string;
}

const GLYPH_N =
  'M 0 0 H 8.5 V 72 H 0 Z M 27.5 0 H 36 V 72 H 27.5 Z M 10.7 31.5 H 25.3 V 40 H 10.7 Z';
const GLYPH_E =
  'M 0 0 H 8.5 V 72 H 0 Z M 10.7 0 H 33 V 8.5 H 10.7 Z M 10.7 31.5 H 28 V 40 H 10.7 Z M 10.7 63.5 H 34 V 72 H 10.7 Z';
const GLYPH_P =
  'M 0 0 H 8.5 V 72 H 0 Z M 27.5 0 H 36 V 72 H 27.5 Z M 10.7 0 H 25.3 V 8.5 H 10.7 Z';
const GLYPH_R =
  'M 0 0 H 8.5 V 72 H 0 Z M 10.7 0 H 24.5 C 32.5 0 36 5.5 36 15 V 25 C 36 34.5 32.5 40 24.5 40 H 10.7 V 31.5 H 23.5 C 26.8 31.5 27.5 29 27.5 24.5 V 15.5 C 27.5 11 26.8 8.5 23.5 8.5 H 10.7 Z';
const GLYPH_I =
  'M 0 0 H 8.5 V 72 H 0 Z M 28.5 0 H 37 V 72 H 28.5 Z M 10.7 48 L 26.3 2 V 26 L 10.7 72 Z';
const GLYPH_S =
  'M 35 20 V 14 C 35 4.5 29 0 18 0 C 6.5 0 0 5 0 16 V 56 C 0 67 6.5 72 18 72 C 29 72 35 67.5 35 58 V 51 H 26.5 V 57 C 26.5 61.5 24 63.5 18 63.5 C 11.5 63.5 8.5 61 8.5 55.5 V 16.5 C 8.5 11 11.5 8.5 18 8.5 C 24 8.5 26.5 10.5 26.5 15 V 20 Z';
const GLYPH_L =
  'M 29.5 0 H 38 V 72 H 29.5 Z M 10.5 0 H 27.3 V 8.5 H 18.8 L 11.5 59 L 6.5 72 H 0 V 64 L 3.5 56 Z';
const GLYPH_O =
  'M 16.7 0 C 6 0 0 5.2 0 16 V 56 C 0 66.8 6 72 16.7 72 V 63.5 C 11 63.5 8.5 61 8.5 55.5 V 16.5 C 8.5 11 11 8.5 16.7 8.5 Z M 19.3 0 V 8.5 C 25 8.5 27.5 11 27.5 16.5 V 55.5 C 27.5 61 25 63.5 19.3 63.5 V 72 C 30 72 36 66.8 36 56 V 16 C 36 5.2 30 0 19.3 0 Z';
const GLYPH_YA =
  'M 27.5 0 H 36 V 72 H 27.5 Z M 25.3 0 H 11.5 C 3.5 0 0 5.5 0 15 V 25 C 0 34.5 3.5 40 11.5 40 H 25.3 V 31.5 H 12.5 C 9.2 31.5 8.5 29 8.5 24.5 V 15.5 C 8.5 11 9.2 8.5 12.5 8.5 H 25.3 Z M 11.5 42.2 H 20.5 L 9.5 72 H 0 Z';
const GLYPH_T =
  'M 0 0 H 36 V 8.5 H 0 Z M 13.75 10.8 H 22.25 V 72 H 13.75 Z';
const GLYPH_SOFT =
  'M 0 0 H 8.5 V 72 H 0 Z M 10.7 32 H 23.5 C 31.5 32 35 37.5 35 47 V 57 C 35 66.5 31.5 72 23.5 72 H 10.7 V 63.5 H 22.5 C 25.8 63.5 26.5 61 26.5 56.5 V 47.5 C 26.5 43 25.8 40.5 22.5 40.5 H 10.7 Z';

const STENCIL_GLYPHS: readonly StencilGlyph[] = [
  { x: 0, path: GLYPH_N },
  { x: 43.5, path: GLYPH_E },
  { x: 101.5, path: GLYPH_P },
  { x: 145, path: GLYPH_R },
  { x: 188.5, path: GLYPH_I },
  { x: 233, path: GLYPH_S },
  { x: 275.5, path: GLYPH_L },
  { x: 321, path: GLYPH_O },
  { x: 364.5, path: GLYPH_N },
  { x: 408, path: GLYPH_YA },
  { x: 451.5, path: GLYPH_T },
  { x: 495, path: GLYPH_SOFT },
  { x: 537.5, path: GLYPH_S },
  { x: 580, path: GLYPH_YA },
];

function renderStencilSvg(uid: string): string {
  const wearFilterId = `${uid}-wear`;
  const maskId = `${uid}-mask`;
  const paintGradId = `${uid}-paint`;
  const glyphsMarkup = STENCIL_GLYPHS.map(
    (g) => `<path d="${g.path}" transform="translate(${g.x} 0)" />`
  ).join('');

  return `
    <svg class="er2-stencil" viewBox="-10 -10 636 92" aria-hidden="true">
      <defs>
        <linearGradient id="${paintGradId}" x1="0%" y1="0%" x2="100%" y2="12%">
          <stop offset="0%" stop-color="#8b3428" />
          <stop offset="28%" stop-color="#9e4031" />
          <stop offset="56%" stop-color="#863024" />
          <stop offset="82%" stop-color="#a24536" />
          <stop offset="100%" stop-color="#7c2b20" />
        </linearGradient>

        <filter id="${wearFilterId}" x="-6%" y="-14%" width="112%" height="128%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.09 0.16"
            numOctaves="3"
            seed="19"
            result="edgeNoise"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="edgeNoise"
            scale="1.5"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>

        <filter id="${uid}-chips" color-interpolation-filters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency=".46 .31" numOctaves="2" seed="9"/>
          <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 5 0 0 -2.53"/>
        </filter>
        <mask id="${maskId}">
          <rect x="-10" y="-10" width="636" height="92" fill="#dedede" />
          <g filter="url(#${wearFilterId})">
            <ellipse cx="32" cy="14" rx="22" ry="9" fill="#9a9a9a" />
            <ellipse cx="145" cy="54" rx="34" ry="12" fill="#8d8d8d" />
            <ellipse cx="268" cy="22" rx="44" ry="15" fill="#7c7c7c" />
            <ellipse cx="352" cy="58" rx="30" ry="11" fill="#858585" />
            <ellipse cx="476" cy="18" rx="38" ry="13" fill="#929292" />
            <ellipse cx="592" cy="46" rx="26" ry="14" fill="#828282" />
            <path d="M 18 46 L 44 26 L 47 28 L 21 48 Z" fill="#3a3a3a" />
            <path d="M 118 8 L 136 29 L 134 31 L 116 10 Z" fill="#464646" />
            <path d="M 206 58 L 244 43 L 245 45.5 L 207 60.5 Z" fill="#323232" />
            <path d="M 332 14 L 352 40 L 349.5 42 L 329.5 16 Z" fill="#484848" />
            <path d="M 425 50 L 456 38 L 457 40 L 426 52 Z" fill="#3b3b3b" />
            <path d="M 548 16 L 570 36 L 568 38 L 546 18 Z" fill="#444444" />
            <circle cx="76" cy="64" r="3.4" fill="#2e2e2e" />
            <circle cx="174" cy="12" r="2.8" fill="#363636" />
            <circle cx="294" cy="61" r="3.2" fill="#2f2f2f" />
            <circle cx="395" cy="9" r="3.1" fill="#383838" />
            <circle cx="512" cy="60" r="3.6" fill="#2d2d2d" />
            <circle cx="604" cy="19" r="2.9" fill="#3c3c3c" />
          </g>
          <rect width="620" height="74" filter="url(#${uid}-chips)"/>
        </mask>
      </defs>

      <g
        transform="translate(0.7 0.9)"
        fill="rgba(42, 13, 10, 0.34)"
        mask="url(#${maskId})"
        filter="url(#${wearFilterId})"
      >
        ${glyphsMarkup}
      </g>

      <g
        fill="url(#${paintGradId})"
        mask="url(#${maskId})"
        filter="url(#${wearFilterId})"
      >
        ${glyphsMarkup}
      </g>
    </svg>
  `;
}

function renderGlassScuffsSvg(): string {
  return `
    <svg class="er2-glass-scuffs" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
      <g fill="none" stroke="rgba(215, 224, 220, 0.16)" stroke-linecap="round">
        <path d="M 28 210 L 66 254" stroke-width="1.1" />
        <path d="M 36 226 L 54 247" stroke-width="0.7" />
        <path d="M 920 185 L 968 228" stroke-width="1.0" />
        <path d="M 48 842 L 106 894" stroke-width="1.2" />
        <path d="M 884 855 L 948 898" stroke-width="1.0" />
      </g>
    </svg>
  `;
}

function renderMetalGrainOverlay(uid: string): string {
  const grainId = `${uid}-grain`;
  return `
    <svg class="er2-metal-grain" viewBox="0 0 400 400" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <filter id="${grainId}">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.75"
            numOctaves="2"
            seed="7"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
      <rect x="0" y="0" width="400" height="400" filter="url(#${grainId})" />
    </svg>
  `;
}

/**
 * Builds and returns the full-viewport ER2/ER9 train door foreground element.
 * Contains no timers, event listeners, or external dependencies.
 */
export function createTrainDoor(): HTMLElement {
  const uid = `er2-${++doorInstanceCounter}`;
  const root = document.createElement('div');
  root.className = 'er2-door';
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', 'Тамбур электрички. На стекле «НЕ ПРИСЛОНЯТЬСЯ». За окном проносятся лес и поля.');

  root.innerHTML = `
    <div class="er2-window-cutout">
      <div class="er2-glass-details">
        <div class="er2-glass-edge-grime"></div>
        ${renderGlassScuffsSvg()}
        ${renderStencilSvg(uid)}
        <div class="er2-guard-rail">
          <div class="er2-rail-bar"></div>
          <div class="er2-rail-bracket er2-rail-bracket--left"></div>
          <div class="er2-rail-bracket er2-rail-bracket--right"></div>
        </div>
      </div>
      <div class="er2-gasket-inner-shadow"></div>
    </div>

    <div class="er2-metal-panels">${renderMetalGrainOverlay(uid)}</div>

    <div class="er2-seam-and-adjacent">
      <div class="er2-rubber-seam"></div>
      <div class="er2-adjacent-leaf">
        <div class="er2-adjacent-gasket-hint"></div>
        <div class="er2-adjacent-molding"></div>
      </div>
    </div>

    <div class="er2-perimeter-vignette"></div>
  `;

  return root;
}
