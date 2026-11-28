import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import type { Grade } from '../core/Renderer';
import { overcastSkyGLSL } from './OvercastSky';

export interface WeatherKey {
  name: string;
  at: number; // route distance (m)
  sunElev: number; sunAz: number;
  sunColor: string; sunInt: number;
  zenith: string; horizon: string; fog: string;
  fogNear: number; fogFar: number;
  hemiSky: string; hemiGround: string; hemiInt: number;
  cloud: number; rain: number; wind: number; dark: number; storm: number;
  /** Falling snow, 0…1 (winter keys); rain and snow never both. */
  snow: number;
  tint: string; sat: number; contrast: number; exposure: number;
}

/**
 * The first working day's weather (Career.boardFor): the route's own timeline, but the morning
 * starts sunny — no dawn fog at home, on the lesson and out along the first stretch — and only
 * clouds over further on, with the downpour by the river as the forecast says.
 */
export const SUNNY_START = 'Солнечное утро';
/** Where on the timeline that day starts (a little past «Тихое утро», toward «Ясно»). */
const SUNNY_FROM = 1250;

/** Morning-to-dusk progression of the run, pinned to route distance. */
export const TIMELINE: WeatherKey[] = [
  { name: 'Туман, рассвет', at: 0, sunElev: 4, sunAz: 115, sunColor: '#ffc89a', sunInt: 1.1, zenith: '#8fa0aa', horizon: '#e8d2b4', fog: '#cfc6b4', fogNear: 4, fogFar: 120, hemiSky: '#c8ccd0', hemiGround: '#5a5040', hemiInt: 1.4, cloud: 0.3, rain: 0, snow: 0, wind: 0.1, dark: 0.35, storm: 0, tint: '#fff1de', sat: 0.82, contrast: 1.02, exposure: 1.02 },
  { name: 'Тихое утро', at: 900, sunElev: 12, sunAz: 120, sunColor: '#ffd8a0', sunInt: 2.2, zenith: '#6d95b8', horizon: '#f0dcb8', fog: '#d8cdb4', fogNear: 30, fogFar: 380, hemiSky: '#b8cce0', hemiGround: '#6a5a3c', hemiInt: 1.3, cloud: 0.35, rain: 0, snow: 0, wind: 0.2, dark: 0, storm: 0, tint: '#fff2dc', sat: 1.0, contrast: 1.05, exposure: 1.04 },
  { name: 'Ясно', at: 1700, sunElev: 22, sunAz: 140, sunColor: '#fff0d8', sunInt: 2.5, zenith: '#5a86b4', horizon: '#c8d4dc', fog: '#bcc8cc', fogNear: 60, fogFar: 520, hemiSky: '#b0c8e0', hemiGround: '#5a5a3a', hemiInt: 1.3, cloud: 0.42, rain: 0, snow: 0, wind: 0.25, dark: 0, storm: 0, tint: '#ffffff', sat: 1.0, contrast: 1.05, exposure: 1.0 },
  { name: 'Пасмурно', at: 2500, sunElev: 26, sunAz: 160, sunColor: '#e0e0dc', sunInt: 0.9, zenith: '#7a8288', horizon: '#a8aca8', fog: '#9aa09a', fogNear: 30, fogFar: 330, hemiSky: '#a8b0b4', hemiGround: '#4a4a38', hemiInt: 1.6, cloud: 0.78, rain: 0, snow: 0, wind: 0.4, dark: 0.1, storm: 0, tint: '#eef2ee', sat: 0.82, contrast: 1.02, exposure: 0.98 },
  { name: 'Дождь', at: 3150, sunElev: 18, sunAz: 190, sunColor: '#c8ccd0', sunInt: 0.4, zenith: '#555c62', horizon: '#80868a', fog: '#767c7e', fogNear: 15, fogFar: 210, hemiSky: '#8a9296', hemiGround: '#3a3a30', hemiInt: 1.4, cloud: 0.95, rain: 0.7, snow: 0, wind: 0.6, dark: 0.35, storm: 0.3, tint: '#e2eaee', sat: 0.72, contrast: 1.0, exposure: 0.95 },
  { name: 'Сумерки, ливень', at: 3700, sunElev: 3, sunAz: 240, sunColor: '#b08c80', sunInt: 0.15, zenith: '#2c323c', horizon: '#5c5858', fog: '#43474c', fogNear: 8, fogFar: 150, hemiSky: '#5a6270', hemiGround: '#24241e', hemiInt: 1.0, cloud: 1, rain: 1, snow: 0, wind: 0.8, dark: 0.85, storm: 1, tint: '#d4dcea', sat: 0.7, contrast: 1.0, exposure: 1.0 },
];

/**
 * Winter's own weathers (docs/design.md, «Зима»): picked for the day by the season, never on the
 * route's autumn timeline. Low sun, cold light, snow falling in the grey ones.
 */
export const WINTER: WeatherKey[] = [
  { name: 'Морозно, ясно', at: 0, sunElev: 11, sunAz: 150, sunColor: '#fff0e0', sunInt: 2.2, zenith: '#6a8cb8', horizon: '#dae2ea', fog: '#d2dae2', fogNear: 40, fogFar: 460, hemiSky: '#c8d8ec', hemiGround: '#8a8e96', hemiInt: 1.5, cloud: 0.2, rain: 0, snow: 0, wind: 0.15, dark: 0, storm: 0, tint: '#eef4ff', sat: 0.85, contrast: 1.06, exposure: 1.03 },
  { name: 'Снегопад', at: 0, sunElev: 14, sunAz: 160, sunColor: '#e4e6ea', sunInt: 0.7, zenith: '#8a9098', horizon: '#c2c6ca', fog: '#babec2', fogNear: 10, fogFar: 190, hemiSky: '#c2cad2', hemiGround: '#7a7c82', hemiInt: 1.6, cloud: 0.9, rain: 0, snow: 0.7, wind: 0.35, dark: 0.15, storm: 0, tint: '#eef2f8', sat: 0.7, contrast: 1.0, exposure: 1.0 },
  { name: 'Метель', at: 0, sunElev: 12, sunAz: 170, sunColor: '#cfd3d8', sunInt: 0.3, zenith: '#6a7078', horizon: '#9ca2a8', fog: '#a6acb2', fogNear: 4, fogFar: 95, hemiSky: '#a8b0b8', hemiGround: '#5e6066', hemiInt: 1.5, cloud: 1, rain: 0, snow: 1, wind: 0.95, dark: 0.3, storm: 0, tint: '#e6ecf4', sat: 0.6, contrast: 0.98, exposure: 0.98 },
  { name: 'Оттепель', at: 0, sunElev: 16, sunAz: 165, sunColor: '#dcdcd8', sunInt: 0.8, zenith: '#7a8288', horizon: '#a8aca8', fog: '#9ea29e', fogNear: 25, fogFar: 300, hemiSky: '#a8b0b4', hemiGround: '#4a4a40', hemiInt: 1.6, cloud: 0.8, rain: 0.15, snow: 0, wind: 0.3, dark: 0.12, storm: 0, tint: '#eef0ee', sat: 0.78, contrast: 1.0, exposure: 0.98 },
];
/**
 * The rainy May and June's own weathers (docs/season-1998.md): a grey drizzle that soaks the dirt
 * roads, an afternoon thunderstorm (lightning, thunder, a downpour), and the «blind» rain falling
 * through sunshine. Picked for the day by the season like the winter ones.
 */
export const SUMMER: WeatherKey[] = [
  { name: 'Морось', at: 0, sunElev: 24, sunAz: 170, sunColor: '#d6d8d6', sunInt: 0.6, zenith: '#6c747a', horizon: '#979c9c', fog: '#8c9290', fogNear: 18, fogFar: 240, hemiSky: '#9aa2a6', hemiGround: '#40402f', hemiInt: 1.5, cloud: 0.9, rain: 0.32, snow: 0, wind: 0.35, dark: 0.2, storm: 0, tint: '#e8eeec', sat: 0.76, contrast: 1.0, exposure: 0.97 },
  { name: 'Гроза', at: 0, sunElev: 22, sunAz: 200, sunColor: '#b8bcc4', sunInt: 0.3, zenith: '#3a414c', horizon: '#6a6e72', fog: '#5c6266', fogNear: 10, fogFar: 170, hemiSky: '#727c86', hemiGround: '#2e2e26', hemiInt: 1.25, cloud: 1, rain: 1, snow: 0, wind: 0.85, dark: 0.55, storm: 1, tint: '#dce4ee', sat: 0.7, contrast: 1.02, exposure: 0.96 },
  { name: 'Слепой дождь', at: 0, sunElev: 30, sunAz: 150, sunColor: '#fff2d8', sunInt: 2.0, zenith: '#6688aa', horizon: '#c4ccd0', fog: '#b0b8ba', fogNear: 40, fogFar: 420, hemiSky: '#b0c4d4', hemiGround: '#5a5a3a', hemiInt: 1.35, cloud: 0.62, rain: 0.45, snow: 0, wind: 0.3, dark: 0, storm: 0, tint: '#fffaee', sat: 1.0, contrast: 1.04, exposure: 1.02 },
];
/** Every weather a day can be set to: the route's, the rainy summer's and winter's. */
const PRESETS: WeatherKey[] = [...TIMELINE, ...SUMMER, ...WINTER];

/**
 * Serebryanka test, metres from the bridge (the drive starts at −145).
 * Sun azimuth follows main toward the bridge: Ground's tangent there is mostly −Z
 * with a little +X, so atan2(tx, −tz) stays near 10–20°. The sun sits just over that edge.
 * Colour lives in the sky, the sun and the fog — the grade tint stays neutral.
 */
const RIVER_LIGHT: WeatherKey[] = [
  { name: 'Солнце над опушкой', at: -145, sunElev: 17, sunAz: 18, sunColor: '#ffd2a2', sunInt: 2.35, zenith: '#3f74b4', horizon: '#f2c48a', fog: '#8eb4cc', fogNear: 42, fogFar: 520, hemiSky: '#c5d8ee', hemiGround: '#7a6830', hemiInt: 0.85, cloud: 0.38, rain: 0, snow: 0, wind: 0.18, dark: 0, storm: 0, tint: '#ffffff', sat: 1.04, contrast: 1.05, exposure: 1.03 },
  { name: 'Туча над лугом', at: -92, sunElev: 16, sunAz: 16, sunColor: '#f0d0b0', sunInt: 1.45, zenith: '#5d7ea8', horizon: '#e2c4a0', fog: '#93adbf', fogNear: 34, fogFar: 450, hemiSky: '#b7c8da', hemiGround: '#6a5c32', hemiInt: 0.95, cloud: 0.7, rain: 0.05, snow: 0, wind: 0.32, dark: 0.05, storm: 0, tint: '#ffffff', sat: 1.02, contrast: 1.03, exposure: 1.01 },
  { name: 'Летний дождь', at: -70, sunElev: 15, sunAz: 15, sunColor: '#d2d6dc', sunInt: 0.7, zenith: '#646a73', horizon: '#a2a6aa', fog: '#8b989e', fogNear: 20, fogFar: 340, hemiSky: '#a8b8c6', hemiGround: '#4e4a30', hemiInt: 1.15, cloud: 0.94, rain: 0.62, snow: 0, wind: 0.48, dark: 0.16, storm: 0, tint: '#ffffff', sat: 0.98, contrast: 1.02, exposure: 1.0 },
  { name: 'Летний дождь', at: -45, sunElev: 15, sunAz: 14, sunColor: '#c8ced4', sunInt: 0.55, zenith: '#565b63', horizon: '#969a9e', fog: '#838d94', fogNear: 18, fogFar: 300, hemiSky: '#a2b2c0', hemiGround: '#484628', hemiInt: 1.2, cloud: 0.97, rain: 0.7, snow: 0, wind: 0.52, dark: 0.18, storm: 0, tint: '#ffffff', sat: 0.96, contrast: 1.02, exposure: 0.99 },
  { name: 'Летний дождь', at: -20, sunElev: 16, sunAz: 14, sunColor: '#e4d8c4', sunInt: 0.95, zenith: '#6286aa', horizon: '#e0c4a0', fog: '#90b0c2', fogNear: 24, fogFar: 380, hemiSky: '#b4c8da', hemiGround: '#5a5434', hemiInt: 1.05, cloud: 0.84, rain: 0.48, snow: 0, wind: 0.36, dark: 0.1, storm: 0, tint: '#ffffff', sat: 1.0, contrast: 1.03, exposure: 1.01 },
  { name: 'Лучи над мостом', at: -6, sunElev: 19, sunAz: 12, sunColor: '#ffe0b4', sunInt: 2.15, zenith: '#3e78bc', horizon: '#f3d0a0', fog: '#8eb6ce', fogNear: 34, fogFar: 500, hemiSky: '#c8daf0', hemiGround: '#746430', hemiInt: 0.9, cloud: 0.5, rain: 0.45, snow: 0, wind: 0.22, dark: 0, storm: 0, tint: '#ffffff', sat: 1.06, contrast: 1.05, exposure: 1.04 },
  { name: 'Мокрый луг', at: 40, sunElev: 21, sunAz: 11, sunColor: '#ffe6c0', sunInt: 2.45, zenith: '#3a72b8', horizon: '#f6d4a6', fog: '#8cb4ce', fogNear: 40, fogFar: 530, hemiSky: '#c9def2', hemiGround: '#7a6a32', hemiInt: 0.88, cloud: 0.42, rain: 0, snow: 0, wind: 0.18, dark: 0, storm: 0, tint: '#ffffff', sat: 1.06, contrast: 1.05, exposure: 1.04 },
];

const RIVER_RAIN: WeatherKey = {
  name: 'Затяжной дождь', at: 0, sunElev: 20, sunAz: 18, sunColor: '#d8dee2', sunInt: 0,
  zenith: '#575c65', horizon: '#9aa0a7', fog: '#89939b', fogNear: 24, fogFar: 270,
  hemiSky: '#aeb8c0', hemiGround: '#4b4c41', hemiInt: 1.12,
  cloud: 1, rain: 0.72, snow: 0, wind: 0.4, dark: 0.22, storm: 0,
  tint: '#ffffff', sat: 0.86, contrast: 1.03, exposure: 1,
};

const RIVER_DAWN: Partial<WeatherKey> = {
  zenith: '#536b90', horizon: '#c8abb0', fog: '#9aa4b0', sunColor: '#ffbd95',
  hemiSky: '#a7b1c5', hemiGround: '#514b3f', hemiInt: 0.83, dark: 0.33,
};
const RIVER_DUSK: Partial<WeatherKey> = {
  zenith: '#3a4764', horizon: '#bc8b72', fog: '#6e7788', sunColor: '#ffad76',
  hemiSky: '#8c93aa', hemiGround: '#463c37', hemiInt: 0.67, dark: 0.56,
};
const RIVER_NIGHT: Partial<WeatherKey> = {
  zenith: '#080c17', horizon: '#182132', fog: '#141c28',
  hemiSky: '#344563', hemiGround: '#20232e', hemiInt: 0.34, dark: 0.98, exposure: 0.85,
};
const riverRainDeck = (cloud: number): number => smoothstep(0.84, 0.96, cloud);

const SKY_VS = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;

const SKY_FS = /* glsl */ `
uniform vec3 zenith; uniform vec3 horizon; uniform vec3 fogC; uniform vec3 sunDir; uniform vec3 sunC;
uniform float cloud; uniform float time; uniform float flash; uniform float haze;
uniform float pass; uniform float rays; uniform float daylight;
uniform float uRainDeck;
varying vec3 vDir;
float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * n(p); p = p * 2.03 + 17.0; a *= 0.5; } return v; }
${overcastSkyGLSL}
void main() {
  vec3 d = normalize(vDir);
  vec3 lightning = vec3(0.75, 0.8, 0.95) * flash;
  if (pass > 0.5 && uRainDeck >= 1.0) {
    gl_FragColor = vec4(rainDeck(d, zenith, horizon, time) + lightning, 1.0);
    return;
  }
  float up = clamp(d.y, -0.2, 1.0);
  vec3 col = mix(horizon, zenith, pow(max(up, 0.0), 0.55));
  float sd = max(dot(d, sunDir), 0.0);
  col += sunC * (pow(sd, 6.0) * 0.35 + pow(sd, 900.0) * 3.0) * (1.0 - cloud * 0.8);
  if (d.y > 0.0) {
    vec2 uv = d.xz / (d.y + 0.12) * 1.4 + vec2(time * 0.006, time * 0.002);
    float c = fbm(uv);
    float cov = smoothstep(0.62 - cloud * 0.5, 0.95 - cloud * 0.25, c);
    vec3 cc = mix(vec3(1.0), zenith * 0.6 + horizon * 0.25, cloud * 0.85);
    cc += sunC * pow(sd, 4.0) * 0.4 * (1.0 - cloud);
    col = mix(col, cc * (0.85 + 0.25 * fbm(uv * 2.1 + 3.0)), cov * smoothstep(0.0, 0.18, d.y));
  }
  col = mix(col, fogC, smoothstep(0.22, 0.0, up) * haze);
  col += lightning;
  if (pass > 0.5) {
    // Cabin glass tops out near 20°: blue and gold have to live in that band, not only at the zenith.
    float band = pow(max(up, 0.0), 0.32);
    vec3 sky = mix(horizon, zenith, band);
    sky += sunC * (pow(sd, 3.0) * 0.42 + pow(sd, 48.0) * 1.35) * (1.0 - cloud * 0.45);
    vec3 air = mix(fogC, zenith, 0.42);
    float airAmt = smoothstep(0.36, 0.02, up) * (0.22 + 0.5 * haze);
    sky = mix(sky, air, airAmt);
    sky = mix(sky, horizon, pow(sd, 2.4) * smoothstep(0.32, 0.0, up) * 0.62);
    if (d.y > 0.0) {
      vec2 uv2 = d.xz / (d.y + 0.12) * 1.4 + vec2(time * 0.006, time * 0.002);
      float c2 = fbm(uv2);
      float lo = 0.59 - cloud * 0.38;
      float coverage = smoothstep(lo - 0.04, lo + 0.16, c2);
      float litSlope = c2 - fbm(uv2 + normalize(sunDir.xz) * 0.20);
      float sunlight = clamp(0.48 + litSlope * 5.0 - (c2 - lo) * 1.9, 0.0, 1.0);
      vec3 base = mix(vec3(0.27, 0.35, 0.46), vec3(0.14, 0.19, 0.25), cloud);
      base = mix(zenith * 0.75, base, daylight);
      vec3 crest = mix(horizon, mix(vec3(0.95, 1.02, 1.14), sunC * 1.75, pow(sd, 2.3)), daylight);
      sky = mix(sky, mix(base, crest, sunlight), coverage * smoothstep(0.0, 0.09, d.y));
      float visibleSun = 1.0 - smoothstep(lo - 0.09, lo + 0.05, c2);
      sky += sunC * visibleSun * (0.85 * pow(sd, 58.0) + 3.2 * smoothstep(0.99968, 0.99991, sd));
    }
    float shaft = pow(sd, 12.0) * (0.62 + 0.38 * sin(atan(d.x, d.z) * 8.0 + time * 0.12));
    sky += sunC * shaft * rays * (1.0 - cloud * 0.25) * smoothstep(0.0, 0.07, d.y);
    if (uRainDeck > 0.001) sky = mix(sky, rainDeck(d, zenith, horizon, time), uRainDeck);
    sky += lightning;
    col = sky;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export class Atmosphere {
  readonly sun = new THREE.DirectionalLight('#ffffff', 2);
  readonly hemi = new THREE.HemisphereLight('#ffffff', '#444444', 1);
  readonly fog = new THREE.Fog('#cccccc', 10, 300);
  readonly sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  readonly state = {
    // wet: how soaked the land is — it rained overnight, dries slowly, refills in the storm
    name: '', rain: 0, snow: 0, wind: 0, dark: 0, storm: 0, cloud: 0, flash: 0, wet: 0.62,
    skyColor: new THREE.Color(), fogColor: new THREE.Color(),
  };
  readonly grade: Grade = { tint: new THREE.Color(1, 1, 1), saturation: 1, contrast: 1, exposure: 1, flash: 0 };
  private time = 0;
  private nextBolt = 8;
  private presetOverride: number | null = null;
  /** The timeline is not read before this route distance (SUNNY_START). */
  private floor = 0;
  /** Sandbox time of day in hours, or null to follow the route's own light. */
  private clockHour: number | null = null;
  onLightning?: (dist: number) => void;
  /** Test drive: routeS in update() is metres from the bridge, starting at −145. Off, the route timeline is unchanged. */
  riverPass = false;
  private riverRain = false;
  private readonly riverColors: Partial<Record<keyof WeatherKey, THREE.Color>> = {};
  private cur: WeatherKey = { ...TIMELINE[0] };

  constructor(scene: THREE.Scene) {
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() }, fogC: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunC: { value: new THREE.Color() },
        cloud: { value: 0 }, time: { value: 0 }, flash: { value: 0 }, haze: { value: 1 },
        pass: { value: 0 }, rays: { value: 0 }, daylight: { value: 1 }, uRainDeck: { value: 0 },
      },
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(900, 24, 12), this.skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky, this.sun, this.sun.target, this.hemi);
    scene.fog = this.fog;
  }

  /** Cycle debug weather presets or toggle the laboratory's steady rain. */
  cyclePreset(): string {
    if (this.riverPass) {
      this.riverRain = !this.riverRain;
      return this.riverRain ? RIVER_RAIN.name : 'По маршруту';
    }
    this.presetOverride = this.presetOverride === null ? 0 : this.presetOverride + 1;
    if (this.presetOverride >= PRESETS.length) this.presetOverride = null;
    return this.presetOverride === null ? 'По маршруту' : PRESETS[this.presetOverride].name;
  }

  /** The day's weather from the morning forecast: a fixed preset by name, or null for the route's own (clouding over towards the river). */
  setDayWeather(name: string | null): void {
    if (this.riverPass && name === null) this.riverRain = false;
    this.floor = name === SUNNY_START ? SUNNY_FROM : 0;
    const i = name ? PRESETS.findIndex((k) => k.name === name) : -1;
    this.presetOverride = i >= 0 ? i : null;
  }

  /** Cycle fixed times of day (sandbox); null = follow the route. */
  setClock(hour: number | null): void { this.clockHour = hour; }

  /** The selected light in free drive, shared by the village routines. */
  get fixedHour(): number | null { return this.clockHour; }

  cycleClock(): string {
    const hours = [6, 12, 18.5, 23.5];
    const names = ['Рассвет', 'День', 'Закат', 'Ночь'];
    const i = this.clockHour === null ? 0 : hours.indexOf(this.clockHour) + 1;
    this.clockHour = i >= hours.length ? null : hours[i];
    return this.clockHour === null ? 'Время — по маршруту' : names[i];
  }

  /** Re-lights a weather key for the chosen hour: sun arc, night palette, darkness. */
  private atHour(k: WeatherKey, h: number): WeatherKey {
    const elev = Math.sin(((h - 6) / 12) * Math.PI) * 58;
    const day = smoothstep(-6, 14, elev);
    const o = { ...k };
    const C = new THREE.Color();
    const night = (key: 'zenith' | 'horizon' | 'fog' | 'hemiSky' | 'hemiGround' | 'tint', col: string, amt: number) => {
      o[key] = '#' + C.set(k[key]).lerp(new THREE.Color(col), amt).getHexString();
    };
    const dusk = 1 - day;
    o.sunElev = Math.max(elev, 1.5);
    o.sunAz = 90 + h * 15;
    o.sunInt = k.sunInt * smoothstep(-2, 10, elev);
    if (elev < 10 && elev > -8) o.sunColor = '#' + C.set(k.sunColor).lerp(new THREE.Color('#ff9a60'), 0.7).getHexString();
    night('zenith', '#070a14', dusk * 0.95);
    night('horizon', elev > -8 ? '#40303a' : '#10151f', dusk * 0.85);
    night('fog', '#12171f', dusk * 0.9);
    night('hemiSky', '#26304a', dusk * 0.85);
    night('hemiGround', '#0e1018', dusk * 0.8);
    night('tint', '#b6c4ee', dusk * 0.7);
    o.hemiInt = k.hemiInt * (1 - dusk * 0.65);
    o.dark = Math.max(k.dark, dusk * 0.95);
    o.fogFar = Math.min(k.fogFar, 140 + day * 380);
    o.exposure = k.exposure * (1 + dusk * 0.12);
    return o;
  }

  private sample(at: number): WeatherKey {
    const k = this.sampleRaw(at);
    return this.clockHour === null ? k : this.atHour(k, this.clockHour);
  }

  private blendKey(a: WeatherKey, b: WeatherKey, t: number): WeatherKey {
    const out = { ...a } as WeatherKey;
    const C = new THREE.Color();
    for (const k of Object.keys(a) as (keyof WeatherKey)[]) {
      const va = a[k], vb = b[k];
      if (typeof va === 'number' && typeof vb === 'number') (out[k] as number) = lerp(va, vb, t);
      else if (typeof va === 'string' && typeof vb === 'string' && va.startsWith('#')) (out[k] as string) = '#' + C.set(va).lerp(new THREE.Color(vb), t).getHexString();
    }
    out.name = t < 0.5 ? a.name : b.name;
    return out;
  }

  private sampleRaw(at: number): WeatherKey {
    if (this.presetOverride !== null) return PRESETS[this.presetOverride];
    at = Math.max(at, this.floor);
    let i = 0;
    while (i < TIMELINE.length - 2 && at > TIMELINE[i + 1].at) i++;
    const a = TIMELINE[i], b = TIMELINE[i + 1];
    return this.blendKey(a, b, smoothstep(a.at, b.at, at));
  }

  /** The short shower follows distance from the bridge. */
  private riverRoute(at: number): WeatherKey {
    let i = 0;
    while (i < RIVER_LIGHT.length - 2 && at > RIVER_LIGHT[i + 1].at) i++;
    const a = RIVER_LIGHT[i], b = RIVER_LIGHT[i + 1];
    return this.blendKey(a, b, smoothstep(a.at, b.at, at));
  }

  private riverSample(at: number): WeatherKey {
    const weather = this.riverRain ? RIVER_RAIN : this.riverRoute(at);
    if (this.clockHour === null) return weather;
    const h = ((this.clockHour % 24) + 24) % 24;
    const elev = 7 + 46 * Math.cos((h - 12) * Math.PI / 12);
    const cover = riverRainDeck(weather.cloud);
    const twilight = { ...weather, ...(h < 12 ? RIVER_DAWN : RIVER_DUSK) };
    if (cover > 0) {
      const color = new THREE.Color(), grey = new THREE.Color();
      for (const key of ['zenith', 'horizon', 'fog', 'hemiSky', 'hemiGround'] as const) {
        color.set(twilight[key]);
        const luma = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
        color.lerp(grey.setRGB(luma, luma, luma * 1.07), cover * 0.8).multiplyScalar(1 - cover * 0.28);
        twilight[key] = '#' + color.getHexString();
      }
    }
    const edge = this.blendKey({ ...weather, ...RIVER_NIGHT }, twilight, smoothstep(-9, 1, elev));
    const noon = this.blendKey(weather, {
      ...weather, zenith: '#4788c3', horizon: '#bfd4e5', fog: '#9db8cc', sunColor: '#fff3df',
    }, 1 - cover);
    const light = this.blendKey(edge, noon, smoothstep(8, 26, elev));
    light.sunElev = elev;
    light.sunAz = 18 + (h - 12) * 15;
    light.sunInt = weather.sunInt * smoothstep(-1, 14, elev);
    const mist = smoothstep(4, 6, h) * (1 - smoothstep(6, 9, h)) * (1 - cover * 0.35);
    const valley = this.riverRain ? 1 : 1 - smoothstep(15, 115, Math.abs(at));
    light.fogNear = lerp(weather.fogNear, 12, mist);
    light.fogFar = lerp(weather.fogFar, lerp(185, 120, valley), mist);
    return light;
  }

  /** How wet the track should stay: damp before the shower, soaked through it and after the bridge. */
  private riverWet(at: number): number {
    const shower = smoothstep(-100, -68, at);
    const soaked = smoothstep(-22, 4, at);
    return lerp(lerp(0.4, 0.8, shower), 0.92, soaked);
  }

  update(dt: number, routeS: number, cam: THREE.Vector3): void {
    this.time += dt;
    const target = this.riverPass ? this.riverSample(routeS) : this.sample(routeS);
    // ease towards target so manual preset changes and backtracking blend smoothly
    const k = 1 - Math.exp(-dt * 0.8);
    const C = new THREE.Color();
    for (const key of Object.keys(target) as (keyof WeatherKey)[]) {
      const tv = target[key];
      if (typeof tv === 'number') (this.cur[key] as number) = lerp(this.cur[key] as number, tv, k);
      else if (typeof tv === 'string' && tv.startsWith('#')) {
        const from = this.cur[key] as string;
        // Keep the lab's slow blends in linear color so 8-bit rounding cannot stall them.
        const color = this.riverPass ? (this.riverColors[key] ??= new THREE.Color(from)) : C.set(from);
        (this.cur[key] as string) = '#' + color.lerp(new THREE.Color(tv), k).getHexString();
      }
    }
    this.cur.name = target.name;
    const w = this.cur;
    const s = this.state;
    s.name = w.name; s.rain = w.rain; s.snow = w.snow; s.wind = w.wind; s.dark = w.dark; s.storm = w.storm; s.cloud = w.cloud;
    const wetT = Math.max(0.28, w.rain, this.riverPass ? (this.riverRain ? 0.92 : this.riverWet(routeS)) : 0);
    s.wet += (wetT - s.wet) * (1 - Math.exp(-dt * (wetT > s.wet ? 0.12 : 0.004)));

    // lightning
    this.nextBolt -= dt;
    if (w.storm > 0.25 && this.nextBolt < 0) {
      this.nextBolt = lerp(22, 7, w.storm) * (0.6 + Math.random() * 0.8);
      s.flash = 1;
      this.onLightning?.(0.5 + Math.random() * 3);
    }
    s.flash = Math.max(0, s.flash - dt * (s.flash > 0.5 ? 6 : 2.5));
    const flick = s.flash > 0 ? s.flash * (0.6 + 0.4 * Math.sin(this.time * 70)) : 0;

    const el = (w.sunElev * Math.PI) / 180, az = (w.sunAz * Math.PI) / 180;
    const dir = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
    const deck = this.riverPass ? riverRainDeck(w.cloud) : 0;
    const sunVisible = this.riverPass ? (1 - deck) * smoothstep(-1.5, 2, w.sunElev) : 1;
    this.sun.position.copy(cam).addScaledVector(dir, 200);
    this.sun.target.position.copy(cam);
    this.sun.color.set(w.sunColor);
    this.sun.intensity = w.sunInt * sunVisible * (1 - w.cloud * 0.5) + flick * 2;
    this.hemi.color.set(w.hemiSky);
    this.hemi.groundColor.set(w.hemiGround);
    this.hemi.intensity = w.hemiInt + flick * 1.5;
    this.fog.color.set(w.fog);
    this.fog.near = w.fogNear;
    this.fog.far = w.fogFar;
    s.fogColor.set(w.fog);
    s.skyColor.set(w.zenith).lerp(new THREE.Color(w.horizon), 0.5);

    const u = this.skyMat.uniforms;
    (u.zenith.value as THREE.Color).set(w.zenith);
    (u.horizon.value as THREE.Color).set(w.horizon).lerp(new THREE.Color(w.fog), clamp(1 - w.fogFar / 500, 0, 1) * 0.5);
    (u.fogC.value as THREE.Color).set(w.fog);
    (u.sunDir.value as THREE.Vector3).copy(dir);
    (u.sunC.value as THREE.Color).set(w.sunColor);
    u.daylight.value = this.riverPass ? smoothstep(-4, 16, w.sunElev) : 1;
    if (this.riverPass) (u.sunC.value as THREE.Color).multiplyScalar(sunVisible * smoothstep(0, 0.5, w.sunInt));
    u.cloud.value = w.cloud;
    u.time.value = this.time;
    u.flash.value = flick * 0.6;
    u.haze.value = clamp(1.4 - w.fogFar / 400, 0.35, 1);
    u.pass.value = this.riverPass ? 1 : 0;
    u.uRainDeck.value = deck;
    u.rays.value = this.riverPass ? smoothstep(-22, 6, routeS) * (1 - w.rain) * smoothstep(0.2, 0.62, 1 - w.cloud) : 0;
    this.sky.position.copy(cam);

    const g = this.grade;
    g.tint.set(w.tint);
    g.saturation = w.sat;
    g.contrast = w.contrast;
    g.exposure = w.exposure;
    g.flash = flick * 0.25;
  }
}
