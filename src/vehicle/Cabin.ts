import * as THREE from 'three';
import { Bucket, boxGeo, mat, planeGeo } from '../core/geom';
import { clamp, damp, mulberry32, noise2 } from '../core/math';
import { makeCanvas, Textures, toTex } from '../core/textures';
import { RetroRenderer } from '../core/Renderer';
import { IDLE, Vehicle } from './Vehicle';
import { Hands, ReachTask } from './Hands';
import { Smoker } from './Smoking';
import { Dashboard, DASH_CONTROLS } from './Dashboard';
import { addCabinDocuments, DOCUMENT_CONTACT, makeDocumentAtlas } from './CabinDocuments';
import { addCabinStructure, cabinOutline, cabinCushion, SIDE_MIRRORS, SIDE_WINDOW, makeCabinVinyl, sideWindowPane, WINDSCREEN, windscreenSlantHeight, windscreenZ } from './CabinStructure';
import { WindowWinder } from './WindowWinder';

/** Driver eye in vehicle space (y=0 is 0.75 m above ground, forward is -Z). */
export const EYE = new THREE.Vector3(-0.42, 1.00, -1.08);
/** Resting downward gaze so the wheel, gauges and bonnet line sit in frame. */
export const EYE_PITCH = -0.25;
/** Seconds a hand takes to let go of the rim and take it again further round. */
const REGRIP = 0.32;
const WHEEL_Y = 0.5;
const WHEEL_R = 0.245;
const FLOOR = 0.12;
const COVER_X = 0.055;
const COVER_TOP = 0.48;
const LEVER_DECK_Y = 0.24;
const LEVER_PIVOT_RISE = 0.022;
const GEAR_LEVER_LENGTH = 0.365;
const TRANSFER_LEVER_LENGTH = 0.28;
const HANDBRAKE_GRIP_Y = 0.415;
const GEAR_NEUTRAL = 0.15;
const GEAR_GRASP_TIME = 0.09;
// Drop the elbow beside the torso as the palm reaches over the gear knob.
const GEAR_ELBOW = new THREE.Vector3(0.18, -0.9, -0.15);
// Lever angles away from neutral, through the fore/aft and cross-gate slots.
const GEAR_GATE: Readonly<Record<number, readonly [number, number]>> = {
  [-1]: [-0.18, -0.14], 0: [0, 0], 1: [-0.18, 0.14], 2: [0.18, 0.14], 3: [-0.18, 0], 4: [0.18, 0],
};
const D2R = Math.PI / 180;
/** Windscreen overlay resolution (per pane) and wiper sweep radius in those pixels. */
const PW = 192, PH = 144, ARM = 156, ARM_IN = 34;
const GW = 0.835, GX = GW / 2;
/** One-piece windscreen: panes meet at the centre, the glass bows forward in the middle. */
const BOW = WINDSCREEN.bow;
const bend = (x: number) => BOW * (x / 0.85) ** 2;

/** Rounded rectangle as a dense point loop (straight runs subdivided so the bow can bend them). */
function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  const run = (ax: number, ay: number, bx: number, by: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.05));
    for (let i = 0; i < n; i++) pts.push(new THREE.Vector2(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n));
  };
  const arc = (cx: number, cy: number, a0: number) => {
    for (let i = 0; i < 6; i++) { const a = a0 + (i / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r)); }
  };
  run(x0 + r, y0, x1 - r, y0); arc(x1 - r, y0 + r, -Math.PI / 2);
  run(x1, y0 + r, x1, y1 - r); arc(x1 - r, y1 - r, 0);
  run(x1 - r, y1, x0 + r, y1); arc(x0 + r, y1 - r, Math.PI / 2);
  run(x0, y1 - r, x0, y0 + r); arc(x0 + r, y0 + r, Math.PI);
  return pts;
}

function bendGeo(g: THREE.BufferGeometry, offsetX = 0): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + bend(p.getX(i) + offsetX));
  g.computeVertexNormals();
  return g;
}

export type HotspotId = 'start' | 'horn' | 'handbrake' | '4wd' | 'low' | 'wipers' | 'lights' | 'vent' | 'tape' | 'map' | 'smoke' | 'stub' | 'window';
export interface Hotspot { mesh: THREE.Mesh; id: HotspotId; label: string }

/** A bead of water on the outside of the glass; r in texels, area is conserved when drops merge. */
interface Drop { x: number; y: number; r: number; vx: number; vy: number; life: number; dirty?: boolean }
interface Pane {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  base: ImageData;
  out: ImageData;
  tex: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  drops: Drop[];
  /** Crack segments (texel coordinates) from stone chips and crashes. */
  cracks: number[][];
  pivot: [number, number];
  /** Condensation on the inside, 0…1 per texel. */
  fog: Float32Array;
  /** Where fog tends to settle first: the edges and the lower corners. */
  bias: Float32Array;
  grain: Float32Array;
  /** Wet sheen left by a sliding drop or the wiper blade; fades in about a second. */
  film: Float32Array;
}

interface Mirror { glass: THREE.Mesh; cam: THREE.PerspectiveCamera; rt: THREE.WebGLRenderTarget; pos: THREE.Vector3; normal: THREE.Vector3 }

const M = (color: THREE.ColorRepresentation, map: THREE.Texture | null = null) => new THREE.MeshLambertMaterial({ color, map });

export class Cabin {
  readonly group = new THREE.Group();
  readonly hotspots: Hotspot[] = [];
  readonly dashboard: Dashboard;
  lightsOn = false;
  wipersOn = false;
  /** 0…1 while the driver is turning the key toward the starter, before it bites. */
  keyTurn = 0;
  /** Windscreen blower: dries the inside of the glass. */
  ventOn = false;
  /** 0…1 how misted the glass is now, for hints. */
  mist = 0;
  onMist?: () => void;
  private wheel = new THREE.Group();
  private needles: Record<'speed' | 'fuel' | 'temp' | 'oil' | 'amp', THREE.Object3D>;
  private lamps: Record<'brake' | 'oil' | 'charge' | 'beam', THREE.MeshBasicMaterial>;
  private gearLever = new THREE.Group();
  private gearKnob!: THREE.Mesh;
  private lever4 = new THREE.Group();
  private leverLow = new THREE.Group();
  private handbrake = new THREE.Group();
  private fanBlades = new THREE.Group();
  private toggles: { wipers: THREE.Object3D; lights: THREE.Object3D; vent: THREE.Object3D };
  private wipers: THREE.Group[] = [];
  private wiperA = 0;
  private wiperPhase = 0;
  private wiperDir = -1;
  private panes: Pane[] = [];
  private paneDirty = true;
  private fogLevel = 0;
  private fogTimer = 40;
  private fogLeft = 0;
  private fogHinted = false;
  /** Seconds the wet-sheen layer still has something to fade. */
  private filmTime = 0;
  private mirrors: Mirror[] = [];
  private fresh = new THREE.Group();
  private readonly award = new THREE.Group();
  private freshState = { ax: 0, vx: 0, az: 0, vz: 0 };
  private awardState = { ax: 0, vx: 0, az: 0, vz: 0 };
  private freshAnchor = {
    tie: new THREE.Vector3(),
    stalkDir: new THREE.Vector3(0, 1, 0),
  };
  private spots: THREE.SpotLight[] = [];
  private dashLight: THREE.PointLight;
  private temp = 40;
  private hands!: Hands;
  private windowWinder!: WindowWinder;
  get windowLean(): number { return this.windowWinder.lean; }
  get windowOpening(): number { return this.windowWinder.openness; }
  onWindowWind?: (down: boolean) => void;
  windWindow(): void { this.windowWinder.play(this.hands); }
  /** The pack, lighter and ashtray on the dash, and the routine that uses them. */
  smoker!: Smoker;
  /** Where each hand holds the rim, degrees in the wheel's own frame, and its re-grip timer (-1: holding). */
  private grip: Record<'L' | 'R', { at: number; from: number; t: number }> = {
    L: { at: 165, from: 165, t: -1 }, R: { at: 15, from: 15, t: -1 },
  };
  private lastWheel = 0;
  private wheelTilt = new THREE.Group();
  private key = new THREE.Group();
  private lastGear = 1;
  private gearTask: ReachTask | null = null;
  private gearGripTime = -1;
  private readonly gearContact = new THREE.Object3D();
  private hornHeld = false;
  private readonly documents: THREE.Group;
  private readonly mapHit: THREE.Mesh;
  private cassetteMesh!: THREE.Mesh;
  onWiperEnd?: (dir: number) => void;

  constructor(private T: Textures) {
    const b = new Bucket();
    this.buildShell(b);
    const cabinVinyl=makeCabinVinyl();
    const flat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.group.add(b.build({
      paint: new THREE.MeshLambertMaterial({ map: T.paintMetal, color: '#d8dee2', vertexColors: true }),
      vinyl: new THREE.MeshLambertMaterial({ map: T.vinyl, vertexColors: true }),
      rubber: new THREE.MeshLambertMaterial({ map: T.rubber, vertexColors: true }),
      seat: new THREE.MeshLambertMaterial({ map: cabinVinyl, vertexColors: true }),
      doorCard: new THREE.MeshLambertMaterial({ map: T.doorCard, vertexColors: true }),
      flat,
      sack: new THREE.MeshLambertMaterial({ map: T.sack, vertexColors: true }),
      sticker: new THREE.MeshLambertMaterial({ map: T.sticker, vertexColors: true }),
      icon: new THREE.MeshLambertMaterial({ map: T.icon, vertexColors: true }),
      cassette: new THREE.MeshLambertMaterial({ map: T.cassette, vertexColors: true }),
      mirrorInner: new THREE.MeshBasicMaterial({ map: T.mirrorInner, vertexColors: true }),
      van: new THREE.MeshLambertMaterial({ map: T.vanSide, vertexColors: true }),
    }, 'cabin'));
    const documents = new Bucket();
    addCabinDocuments(documents);
    this.documents = documents.build({
      flat,
      documents: new THREE.MeshLambertMaterial({ map: makeDocumentAtlas(), vertexColors: true }),
    }, 'cabin-documents');
    const sheets = this.documents.getObjectByName('cabin-documents:documents') as THREE.Mesh;
    sheets.name = 'cabin:documents';
    this.documents.position.set(-0.035, COVER_TOP, -0.815);
    this.group.add(this.documents);

    this.dashboard = new Dashboard(T);
    this.group.add(this.dashboard.group);
    this.needles = this.dashboard.needles;
    this.lamps = this.dashboard.lamps;

    this.buildWheel();
    this.buildExtras();
    this.buildLevers();
    this.toggles = { wipers: this.toggle(DASH_CONTROLS.wipers, 'wipers', 'Дворники · R'), lights: this.toggle(DASH_CONTROLS.lights, 'lights', 'Фары · F'), vent: this.toggle(DASH_CONTROLS.vent, 'vent', 'Обдув стекла · B') };
    this.buildGlass();
    this.buildMirrors();
    this.buildFreshener();
    this.buildTrinkets();
    this.addHit('tape', 'Магнитола · C', new THREE.BoxGeometry(0.20, 0.065, 0.035), DASH_CONTROLS.radio.x, DASH_CONTROLS.radio.y, DASH_CONTROLS.radio.z);
    this.mapHit = this.addHit('map', 'Путевой лист и схема · M', sheets.geometry, 0, 0, 0, this.documents);

    for (const s of [-1, 1]) {
      const sp = new THREE.SpotLight('#fff1d6', 0, 90, 0.45, 0.55, 1);
      sp.position.set(s * 0.62, -0.15, -2.05);
      sp.target.position.set(s * 0.6, -1.2, -24);
      this.group.add(sp, sp.target);
      this.spots.push(sp);
    }
    this.dashLight = new THREE.PointLight('#9fd8a8', 0, 1.2, 2);
    this.dashLight.position.set(EYE.x, 0.62, -1.5);
    this.group.add(this.dashLight);
    this.buildKey();
    this.buildDashDetails();
    this.buildHands();
    this.addHit('window', 'Опустить стекло · O', new THREE.BoxGeometry(.12, .24, .28), -.84, .397, -1.37);
  }

  /** Column boot and collar; the fascia details belong to Dashboard. */
  private buildDashDetails(): void {
    // the steering column, wrapped in a black cloth boot that flares toward the floor
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.048, 0.62, 10, 1, true), M('#141414'));
    boot.rotation.x = Math.PI / 2;
    boot.position.z = -0.34;
    boot.material.side = THREE.DoubleSide;
    this.wheelTilt.add(boot);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.05, 10), M('#1c1c1b'));
    collar.rotation.x = Math.PI / 2;
    collar.position.z = -0.05;
    this.wheelTilt.add(collar);
  }

  // ------------------------------------------------------------ the driver's arms

  /** Ignition below the small instruments: chrome barrel and a black key head. */
  private buildKey(): void {
    this.key.position.copy(DASH_CONTROLS.ignition);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.012, 10), M('#8a8a86'));
    barrel.rotation.x = Math.PI / 2;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.026, 0.004), M('#c8c8c0'));
    blade.position.set(0, 0.0, 0.008);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.034, 0.008), M('#151515'));
    head.position.set(0, 0.016, 0.02);
    this.key.add(barrel, blade, head);
    this.group.add(this.key);
    this.addHit('start', 'Завести · I', new THREE.BoxGeometry(.045,.055,.04), 0,0,.015,this.key);
  }

  private wheelPoint(angleDeg: number, out: THREE.Vector3): THREE.Vector3 {
    const a = angleDeg * D2R;
    return out.set(Math.cos(a) * WHEEL_R, Math.sin(a) * WHEEL_R, 0).applyMatrix4(this.wheel.matrix).applyMatrix4(this.wheelTilt.matrix);
  }

  /** Tip of a lever/handle, `len` up its own axis, in cabin space. */
  private tipOf(g: THREE.Object3D, len: number, out: THREE.Vector3): THREE.Vector3 {
    g.updateMatrix();
    return out.set(0, len, 0).applyMatrix4(g.matrix);
  }

  private buildHands(): void {
    // the driver himself: a seated figure fitted between the seat and the camera
    this.hands = new Hands(this.group, new THREE.Vector3(-0.48, 0.4, -0.8), EYE);
    // at rest: ten and two on the rim, riding the wheel as it turns, palms toward the driver's side of the rim;
    // past a comfortable arc a hand lets go and takes the rim again further back (hand over hand)
    const rim = { L: new THREE.Vector3(), R: new THREE.Vector3() };
    const away = new THREE.Vector3(0, 0, -1).transformDirection(this.wheelTilt.matrix);
    const home = (side: 'L' | 'R', out: THREE.Vector3) => () => {
      const g = this.grip[side];
      const phase = g.t < 0 ? 1 : clamp(g.t / REGRIP, 0, 1);
      const turn = THREE.MathUtils.smoothstep(phase, 0.15, 0.85);
      this.wheelPoint(THREE.MathUtils.lerp(g.from, g.at, turn), rim[side]);
      out.copy(rim[side]);
      // lifted off the rim toward the driver on the way to the new hold
      if (g.t >= 0) out.addScaledVector(away, -0.075 * Math.sin(Math.PI * phase));
      return out;
    };
    const pose = (side: 'L' | 'R') => () => (this.grip[side].t >= 0 && this.grip[side].t < REGRIP * 0.8 ? 'open' : 'grip');
    // a real hold on the rim: the palm on its outer, driver's-side face pressing in toward the hub,
    // the back of the hand out and toward the driver, the fingers forward round it to close behind
    const hub = new THREE.Vector3(), out = { L: new THREE.Vector3(), R: new THREE.Vector3() };
    const radial = (side: 'L' | 'R') => {
      hub.set(0, 0, 0).applyMatrix4(this.wheel.matrix).applyMatrix4(this.wheelTilt.matrix);
      return out[side].copy(rim[side]).sub(hub).normalize();
    };
    const palmOf = { L: new THREE.Vector3(), R: new THREE.Vector3() }, fingOf = { L: new THREE.Vector3(), R: new THREE.Vector3() };
    const palm = (side: 'L' | 'R') => () => palmOf[side].copy(radial(side)).multiplyScalar(-0.75).addScaledVector(away, 0.66).normalize();
    const fingers = (side: 'L' | 'R') => () => fingOf[side].copy(radial(side)).multiplyScalar(0.62).addScaledVector(away, 0.78).normalize();
    this.hands.setHome('L', home('L', new THREE.Vector3()), palm('L'), pose('L'), fingers('L'));
    this.hands.setHome('R', home('R', new THREE.Vector3()), palm('R'), pose('R'), fingers('R'));
    this.gearContact.position.set(0, 0.075, -0.035);
    this.hands.rigR.group.add(this.gearContact);
    this.smoker = new Smoker(this.group, this.hands, EYE, 0.4955);
    this.addHit('stub', 'Потушить · Y', new THREE.BoxGeometry(0.1, 0.05, 0.1), -0.13, 0.52, -1.715);
    this.addHit('smoke', 'Закурить · J', new THREE.BoxGeometry(0.12, 0.06, 0.12), -0.01, 0.52, -1.7);
    // a cassette to carry to the radio (the real thing is a 2.5 mm-thick box)
    this.cassetteMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.064, 0.012), new THREE.MeshLambertMaterial({ map: this.T.cassette }));
  }

  /** The fingers go to a control and press, pull or turn it; called when the player acts. */
  reach(id: string, opts: { cassette?: boolean; until?: () => boolean } = {}): void {
    const t = (hand: 'L' | 'R', pose: ReachTask['pose'], hold: number, target: () => THREE.Vector3, palm: THREE.Vector3, extra: Partial<ReachTask> = {}) =>
      this.hands.reach({ hand, pose, hold, target, palm: palm.clone().normalize(), ...extra });
    const v = new THREE.Vector3();
    const toggle = (x: number) => () => v.set(x, DASH_CONTROLS.y, DASH_CONTROLS.z + .018);
    const SIDE = new THREE.Vector3(1, -0.15, -0.25), DOWNF = new THREE.Vector3(0, -1, -0.3);
    switch (id) {
      case 'handbrake': t('R', 'grip', 0.55, () => this.tipOf(this.handbrake, HANDBRAKE_GRIP_Y, v), SIDE); break;
      case '4wd': t('R', 'knob', 0.6, () => this.tipOf(this.lever4, TRANSFER_LEVER_LENGTH, v), SIDE); break;
      case 'low': t('R', 'knob', 0.6, () => this.tipOf(this.leverLow, TRANSFER_LEVER_LENGTH, v), SIDE); break;
      case 'wipers': t('R', 'point', 0.35, toggle(DASH_CONTROLS.wipers), DOWNF); break;
      case 'lights': t('R', 'point', 0.35, toggle(DASH_CONTROLS.lights), DOWNF); break;
      case 'vent': t('R', 'point', 0.35, toggle(DASH_CONTROLS.vent), DOWNF); break;
      case 'tapeNext': t('R', 'point', 0.4, () => v.copy(DASH_CONTROLS.radio).add(new THREE.Vector3(.07, 0, .015)), DOWNF); break;
      case 'tape':
        if (opts.cassette) {
          this.cassetteMesh.rotation.set(0, 0, 0);
          this.cassetteMesh.position.set(0, 0.075, -0.02);
          t('R', 'pinch', 0.9, () => v.copy(DASH_CONTROLS.radio).add(new THREE.Vector3(0, 0, .015)), new THREE.Vector3(0, -0.5, -0.8), { carry: this.cassetteMesh, push: new THREE.Vector3(0, 0, -0.05) });
        } else t('R', 'point', 0.4, () => v.copy(DASH_CONTROLS.radio).add(new THREE.Vector3(0, 0, .015)), DOWNF);
        break;
      case 'map': t('R', 'pinch', 0.8, () => v.copy(this.documents.position).add(DOCUMENT_CONTACT), new THREE.Vector3(0, -1, 0)); break;
      case 'start': t('L', 'pinch', opts.until ? 0.15 : 1.4, () => v.copy(DASH_CONTROLS.ignition).add(new THREE.Vector3(0, .012, .015)), new THREE.Vector3(0.5, -0.2, -0.8), { until: opts.until }); break;
    }
  }

  /** Light up (or take a drag) — the smoke key. */
  smoke(): void { this.smoker.press(); }

  /** Put the cigarette out in the tin. */
  stubOut(): void { this.smoker.extinguish(); }

  /** The horn button is the wheel hub: a hand rests on it while the key is held. */
  setHorn(on: boolean): void {
    if (on && !this.hornHeld) {
      const p = new THREE.Vector3();
      this.hands.reach({ hand: 'R', pose: 'open', hold: 0.15, palm: new THREE.Vector3(0, -0.82, -0.57), until: () => this.hornHeld, target: () => p.set(0, 0, 0.03).applyMatrix4(this.wheel.matrix).applyMatrix4(this.wheelTilt.matrix) });
    }
    this.hornHeld = on;
  }



  private buildShell(b: Bucket): void {
    const add = (key: string, g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, c: THREE.ColorRepresentation = '#ffffff') => b.add(key, g, mat(x, y, z, rx, ry, rz), c);
    // UAZ-452 cab: pressed steel in light grey enamel, black rubber, dark grey leatherette
    const DARK = '#26241f', CHROME = '#b8b8b2';
    // ---- floor, pedals, front wall
    add('rubber', boxGeo(1.8, 0.04, 1.75, 0.5), 0, FLOOR - 0.02, -1.125);
    add('paint', boxGeo(1.8, 0.4, 0.04), 0, FLOOR + 0.2, -1.95, 0, 0, 0, '#9a9a96');
    for (const [x, w, z] of [[-0.6, 0.07, -1.74], [-0.45, 0.07, -1.74], [-0.29, 0.05, -1.7]] as [number, number, number][]) {
      add('flat', boxGeo(0.018, 0.018, 0.3), x, FLOOR + 0.2, z - 0.06, -0.9, 0, 0, '#1c1c1c');
      add('flat', boxGeo(w, 0.1, 0.018), x, FLOOR + 0.1, z + 0.06, -0.45, 0, 0, '#2a2a2a');
      // ribbed rubber pad on each pedal
      for (let i = 0; i < 4; i++) add('flat', boxGeo(w - 0.01, 0.006, 0.006), x, FLOOR + 0.07 + i * 0.022, z + 0.07 - i * 0.011, -0.45, 0, 0, '#3e3e3e');
    }
    // The complete fascia is built by Dashboard; retain the owner's small icon.
    add('icon', planeGeo(0.05, 0.075), 0.14, 0.535, -1.86, -0.2);
    addCabinStructure(b);
    // Roof fixtures sit below the new continuous vaulted lining.
    // round dome light: chrome rim, frosted lens, a wire stapled along a roof rib
    add('flat', new THREE.CylinderGeometry(0.06, 0.064, 0.018, 14), 0, 1.212, -1.08, 0, 0, 0, '#9a9a94');
    add('flat', new THREE.SphereGeometry(0.052, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.203, -1.08, Math.PI, 0, 0, '#f0ecd8');
    add('flat', boxGeo(0.006, 0.006, 0.5), 0.02, 1.218, -1.35, 0, 0, 0, '#1c1c1c');
    // padded grey visors with sewn edges and a hinge rod
    for (const s of [-1, 1]) {
      add('flat', boxGeo(0.46, 0.022, 0.17), s * 0.45, 1.2, windscreenZ(s*.45,1.2)+.12, 0.1, 0, 0, '#8e8e8a');
      add('flat', boxGeo(0.44, 0.024, 0.006), s * 0.45, 1.2, windscreenZ(s*.45,1.2)+.203, 0.1, 0, 0, '#6e6e6a');
      add('flat', new THREE.CylinderGeometry(0.006, 0.006, 0.46, 5), s * 0.45, 1.214, windscreenZ(s*.45,1.214)+.035, 0, 0, Math.PI / 2, CHROME);
    }
    this.buildEngineCover(b);
    // Thermos beside the passenger footwell.
    add('flat', new THREE.CylinderGeometry(0.045, 0.045, 0.27, 8), 0.79, FLOOR + 0.135, -1.18, 0, 0, 0, '#5a7a5a');
    add('flat', new THREE.CylinderGeometry(0.047, 0.047, 0.05, 8), 0.79, FLOOR + 0.285, -1.18, 0, 0, 0, '#9a9a98');
    // ---- steering column rising steeply out of the floor
    add('flat', new THREE.CylinderGeometry(0.022, 0.022, 0.62, 6), -0.42, WHEEL_Y - 0.25, -1.62, 0.73, 0, 0, '#1c1c1c');
    add('flat', new THREE.CylinderGeometry(0.04, 0.046, 0.2, 8), -0.42, WHEEL_Y - 0.085, -1.5, 0.73, 0, 0, DARK);
    this.buildDetails(add);
    this.buildBulkheadAndCargo(add);
    // ---- exterior shell, seen in the side mirrors
    for (const s of [-1, 1]) {
      add('van', planeGeo(3.05, 1.6), s * 0.975, 0.44, 0.805, 0, s * Math.PI / 2);
      add('flat', boxGeo(0.06, 0.08, 4.25), s * 0.95, 1.28, 0.2, 0, 0, 0, '#e8e6df');
      for (const z of [-1.15, 1.15]) {
        add('flat', new THREE.CylinderGeometry(0.4, 0.4, 0.22, 10), s * 0.82, -0.35, z, 0, 0, Math.PI / 2, '#1a1a1a');
        add('flat', new THREE.CylinderGeometry(0.17, 0.17, 0.23, 8), s * 0.82, -0.35, z, 0, 0, Math.PI / 2, '#5a6a5a');
      }
    }
  }

  private buildEngineCover(b: Bucket): void {
    const deckHeight = LEVER_DECK_Y - FLOOR;
    b.add('paint', cabinCushion(.58, .64, deckHeight + .008, .047, .012),
      mat(COVER_X, LEVER_DECK_Y - (deckHeight + .008) / 2, -1.53, -Math.PI / 2), '#979a91');

    // The front of the lid overlaps the tunnel, with extra roll on the driver's side.
    const seam = [-1.045, .440, .274, .67];
    const rings = [
      [-.43, .425, .264], [-.50, .465, .285], [-.555, COVER_TOP, .29],
      [-.90, COVER_TOP, .29], [-.95, COVER_TOP, .29, .70], [-.985, COVER_TOP, .29, .67],
      seam, [-1.105, .405, .260, .67],
      [-1.168, .315, .246], [-1.230, .232, .232],
    ];
    const sections = rings.map(([z, top, halfWidth, driverCrown = .76]) => {
      const round = Math.min(.125, (top - FLOOR) * .65);
      const driverDrop = .18 + (.76 - driverCrown) * 3;
      return [
        [-1, FLOOR], [-1, top - round], [-.95, top - round * .60], [-(1 + driverCrown) / 2, top - round * driverDrop],
        [-driverCrown, top], [.76, top],
        [.85, top - round * .18], [.95, top - round * .53], [1, top - round], [1, FLOOR],
      ].map(([x, y]) => new THREE.Vector3(COVER_X + x * halfWidth, y, z));
    });
    const outlineSize = sections[0].length;
    const points = sections.flat();
    const indices: number[] = [];
    for (let k = 0; k < sections.length - 1; k++) {
      for (let j = 0; j < outlineSize; j++) {
        const a = k * outlineSize + j, c = k * outlineSize + (j + 1) % outlineSize;
        const d = a + outlineSize, e = c + outlineSize;
        indices.push(a, e, d, a, c, e);
      }
    }
    const front = points.length - outlineSize;
    for (let j = 1; j < outlineSize - 1; j++) indices.push(0, j + 1, j, front, front + j, front + j + 1);
    const cover = new THREE.BufferGeometry().setFromPoints(points);
    cover.setIndex(indices);
    cover.setAttribute('uv', new THREE.Float32BufferAttribute(points.flatMap(p => [p.x * 2, (p.z + p.y * .5) * 2]), 2));
    cover.computeVertexNormals();
    b.add('seat', cover, undefined, '#a7aca5');

    const seamPoints = sections[rings.indexOf(seam)];
    for (let i = 1; i < seamPoints.length - 2; i++) {
      const a = seamPoints[i], end = seamPoints[i + 1];
      const piping = new THREE.CylinderGeometry(.003, .003, a.distanceTo(end) + .002, 6);
      piping.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(a).normalize()));
      const center = a.clone().lerp(end, .5);
      b.add('flat', piping, mat(center.x, center.y, center.z), '#424741');
    }
    for (const side of [-1, 1]) {
      const x = COVER_X + side * .29;
      for (const z of [-.964, -.65]) {
        b.add('flat', boxGeo(.012, .037, .033), mat(x, .318, z), '#343a33');
        b.add('flat', boxGeo(.010, .012, .026), mat(x + side * .009, .33, z), '#b8b8b2');
      }
    }
  }

  /** Small period clutter that makes the cab read as a working 90s Bukhanka. */
  private buildDetails(add: (key: string, g: THREE.BufferGeometry, x: number, y: number, z: number, rx?: number, ry?: number, rz?: number, c?: THREE.ColorRepresentation) => void): void {
    const DARK = '#1a1a18', CHROME = '#9a9a92';
    // heater ("печка") hung under the dash, its fan drum and hoses into the front wall
    add('paint', boxGeo(0.34, 0.17, 0.22), 0.3, 0.20, -1.79, 0, 0, 0, '#5e5e52');
    add('paint', new THREE.CylinderGeometry(0.085, 0.085, 0.12, 10), 0.53, 0.20, -1.79, 0, 0, Math.PI / 2, '#4e4e44');
    for (const x of [0.2, 0.38]) add('flat', new THREE.CylinderGeometry(0.018, 0.018, 0.28, 6), x, 0.16, -1.86, 1.2, 0, 0, DARK);
    add('flat', boxGeo(0.02, 0.06, 0.012), 0.22, 0.255, -1.672, 0, 0, 0.3, '#2a2a28');
    // wiring loom sagging under the dash, a few coloured strays
    for (let i = 0; i < 8; i++) {
      const x0 = -0.82 + i * 0.12, sag = Math.sin((i / 7) * Math.PI) * 0.03;
      add('flat', new THREE.CylinderGeometry(0.012, 0.012, 0.125, 5), x0 + 0.06, 0.175 - sag, -1.72, 0, 0, Math.PI / 2 + (i < 4 ? 0.12 : -0.12), DARK);
    }
    for (const [x, c] of [[-0.62, '#8a2a20'], [-0.5, '#c8a830'], [-0.36, '#3a5a8a']] as [number, string][]) add('flat', new THREE.CylinderGeometry(0.004, 0.004, 0.12, 4), x, 0.13, -1.71, 0.3, 0, 0.2, c);
    // choke and hand-throttle pull knobs under the instruments
    for (const [x, c] of [[-0.62, '#151515'], [-0.55, '#151515']] as [number, string][]) {
      add('flat', new THREE.CylinderGeometry(0.004, 0.004, 0.03, 4), x, 0.255, -1.65, Math.PI / 2, 0, 0, CHROME);
      add('flat', new THREE.CylinderGeometry(0.013, 0.013, 0.018, 8), x, 0.255, -1.633, Math.PI / 2, 0, 0, c);
    }
    // cigarettes and matches on the dash top
    add('flat', boxGeo(0.055, 0.022, 0.085), 0.36, 0.507, -1.74, 0, 0.3, 0, '#d4c49a');
    add('flat', boxGeo(0.056, 0.023, 0.03), 0.36, 0.508, -1.74, 0, 0.3, 0, '#a8281e');
    add('flat', boxGeo(0.05, 0.016, 0.036), 0.27, 0.504, -1.7, 0, -0.2, 0, '#d8b84a');
    // Fire extinguisher clamped outside the driver seat, clear of the engine cover.
    add('flat', new THREE.CylinderGeometry(0.048, 0.048, 0.3, 8), -0.81, FLOOR + 0.17, -0.45, 0, 0, 0, '#a8281e');
    add('flat', boxGeo(0.06, 0.05, 0.05), -0.81, FLOOR + 0.35, -0.45, 0, 0, 0, '#2a2a28');
    // dried mud clods on the floor mat
    const r = mulberry32(919);
    for (let i = 0; i < 14; i++) {
      const x = -0.75 + r() * 0.75, z = -1.75 + r() * 1.0;
      add('flat', new THREE.SphereGeometry(0.03 + r() * 0.04, 5, 3), x, FLOOR + 0.005, z, 0, r() * 3, 0, ['#3a3024', '#4a3c2a', '#2e261c'][i % 3]);
    }

  }

  /** Transparent / animated / canvas-textured extras that cannot go through the bucket. */
  private buildExtras(): void {
    // Glass uses the exact door aperture; quarterlight and main pane share one
    // aperture. The driver's main pane moves independently of its fixed quarterlight.
    const glassMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: .08, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, fog: false });
    const glassBucket=new Bucket();
    for(const s of [-1,1]) for(const quarterlight of [false,true]) {
      if (s === -1 && !quarterlight) continue;
      const w=SIDE_WINDOW;
      const g=new THREE.ShapeGeometry(sideWindowPane(quarterlight));
      g.rotateY(Math.PI/2);g.translate(s*w.x,0,0);
      glassBucket.add('glass',g,undefined,quarterlight ? '#a9b8a5' : '#bdc9bb');
    }
    const sideGlass=glassBucket.build({glass:glassMat},'door-glass');
    sideGlass.children.forEach(g=>g.renderOrder=4);this.group.add(sideGlass);
    this.windowWinder = new WindowWinder(this.group);
    this.windowWinder.onWind = (down) => this.onWindowWind?.(down);
    // "Ветерок" dashboard fan
    const fan = new THREE.Group();
    fan.name='dashboard-fan';
    fan.position.set(.7,.63,windscreenZ(.7,.63)+.125);
    fan.rotation.y = -1.0;
    fan.scale.setScalar(1.35);
    const black = M('#1e1e1c');
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.03, 10), black);
    base.position.y = -0.1;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 5), black);
    stem.position.y = -0.055;
    const cage = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.004, 4, 16), M('#8a8a84'));
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.05, 8), black);
    motor.rotation.x = Math.PI / 2;
    motor.position.z = -0.03;
    this.fanBlades = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.065, 0.004), M('#3a5a6a'));
      b.position.y = 0.036;
      const arm = new THREE.Group();
      arm.rotation.z = (i / 4) * Math.PI * 2;
      b.rotation.y = 0.4;
      arm.add(b);
      this.fanBlades.add(arm);
    }
    fan.add(base, stem, cage, motor, this.fanBlades);
    this.group.add(fan);
    // 1998 pocket-calendar poster on the partition
    const c = document.createElement('canvas');
    c.width = 64; c.height = 96;
    const g = c.getContext('2d')!;
    g.fillStyle = '#e8e2d0'; g.fillRect(0, 0, 64, 96);
    const sky = g.createLinearGradient(0, 4, 0, 44);
    sky.addColorStop(0, '#5a7aa0'); sky.addColorStop(1, '#c8a878');
    g.fillStyle = sky; g.fillRect(4, 4, 56, 40);
    g.fillStyle = '#3a4a2a'; g.beginPath(); g.moveTo(4, 44); g.lineTo(18, 30); g.lineTo(30, 38); g.lineTo(46, 24); g.lineTo(60, 36); g.lineTo(60, 44); g.fill();
    g.fillStyle = '#a8281e'; g.font = 'bold 10px sans-serif'; g.textAlign = 'center'; g.fillText('1998', 32, 56);
    g.fillStyle = '#3a3a36';
    for (let row = 0; row < 5; row++) for (let col = 0; col < 7; col++) g.fillRect(8 + col * 7, 62 + row * 6, 4, 3);
    g.fillStyle = '#a8281e'; g.fillRect(8 + 6 * 7, 62, 4, 27);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    const cal = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.3), new THREE.MeshLambertMaterial({ map: tex }));
    cal.position.set(0.7, 0.95, -0.268);
    cal.rotation.set(0, Math.PI, 0.03);
    this.group.add(cal);
  }

  /**
   * Cab partition with its small window and the cargo bay behind it (shelves,
   * parcels, mail sacks, rear doors with glass) — what the interior mirror shows.
   */
  private buildBulkheadAndCargo(add: (key: string, g: THREE.BufferGeometry, x: number, y: number, z: number, rx?: number, ry?: number, rz?: number, c?: THREE.ColorRepresentation) => void): void {
    const WALL = '#c9c8c2', Z = -0.25, BACK = 2.42, Y0 = FLOOR, Y1 = 1.24;
    // partition built around a 0.9 x 0.36 window opening at y 0.78..1.14
    add('paint', boxGeo(1.82, 0.66, 0.03), 0, Y0 + 0.33, Z, 0, 0, 0, WALL);
    add('paint', boxGeo(1.82, 0.1, 0.03), 0, 1.19, Z, 0, 0, 0, WALL);
    for (const s of [-1, 1]) add('paint', boxGeo(0.46, 0.36, 0.03), s * 0.68, 0.96, Z, 0, 0, 0, WALL);
    for (const x of [-0.15, 0.15]) add('flat', boxGeo(0.012, 0.36, 0.012), x, 0.96, Z, 0, 0, 0, '#3a3a36');
    // cargo bay shell (inside faces)
    const L = BACK - Z, zc = (Z + BACK) / 2;
    add('rubber', boxGeo(1.8, 0.03, L, 0.5), 0, Y0 - 0.015, zc, 0, 0, 0, '#6a6a66');
    add('paint', boxGeo(1.82, 0.03, L), 0, Y1 + 0.01, zc, 0, 0, 0, '#d0d0cb');
    for (const s of [-1, 1]) {
      add('paint', boxGeo(0.03, Y1 - Y0, L), s * 0.93, (Y0 + Y1) / 2, zc, 0, 0, 0, WALL);
      for (let z = Z + 0.5; z < BACK; z += 0.6) add('paint', boxGeo(0.04, Y1 - Y0, 0.05), s * 0.905, (Y0 + Y1) / 2, z, 0, 0, 0, '#b4b3ad');
    }
    // rear doors: two leaves, each with a window opening left open to the road behind
    for (const s of [-1, 1]) {
      const cx = s * 0.46;
      add('paint', boxGeo(0.9, 0.55, 0.04), cx, Y0 + 0.275, BACK, 0, 0, 0, WALL);
      add('paint', boxGeo(0.9, 0.12, 0.04), cx, Y1 - 0.06, BACK, 0, 0, 0, WALL);
      add('paint', boxGeo(0.14, 0.45, 0.04), cx + s * 0.38, 0.9, BACK, 0, 0, 0, WALL);
      add('paint', boxGeo(0.14, 0.45, 0.04), cx - s * 0.38, 0.9, BACK, 0, 0, 0, WALL);
      add('flat', boxGeo(0.03, 0.08, 0.05), cx - s * 0.36, 0.55, BACK - 0.03, 0, 0, 0, '#8a8a84');
    }
    // timber shelving along the left wall with parcels and a shelf of letters
    for (const y of [0.42, 0.82]) add('planks', boxGeo(0.42, 0.03, 1.9), -0.7, y, 1.0, 0, 0, 0, '#9a8a6a');
    for (const z of [0.06, 1.0, 1.94]) add('flat', boxGeo(0.04, 0.9, 0.04), -0.5, 0.57, z, 0, 0, 0, '#6a5a44');
    const r = mulberry32(31);
    for (let i = 0; i < 9; i++) {
      const w = 0.18 + r() * 0.2, h = 0.12 + r() * 0.16, d = 0.2 + r() * 0.2;
      const shelf = i % 2 === 0 ? 0.42 : 0.82;
      add('flat', boxGeo(w, h, d), -0.7 + (r() - 0.5) * 0.1, shelf + 0.015 + h / 2, 0.2 + (i / 9) * 1.6, 0, (r() - 0.5) * 0.4, 0, ['#b08a5a', '#c49a62', '#a07848', '#d8c8a0'][i % 4]);
    }
    for (let i = 0; i < 5; i++) add('flat', boxGeo(0.02, 0.012, 0.12), -0.63 + i * 0.03, 0.85, 1.4, 0, 0, 0, '#e8e4d8');
    // mail sacks and parcels on the floor, a spare wheel against the doors
    add('sack', new THREE.SphereGeometry(0.3, 7, 5), 0.35, Y0 + 0.22, 0.4, 0, 0.4, 0);
    add('sack', new THREE.SphereGeometry(0.26, 7, 5), 0.5, Y0 + 0.2, 1.0, 0.2, 1.2, 0, '#d8d8e0');
    add('sack', new THREE.SphereGeometry(0.22, 7, 5), 0.15, Y0 + 0.18, 1.5, 0, 0.7, 0, '#c8c0b0');
    add('flat', boxGeo(0.45, 0.32, 0.38), 0.45, Y0 + 0.16, 1.85, 0, 0.2, 0, '#b08a5a');
    add('flat', boxGeo(0.3, 0.22, 0.3), 0.42, Y0 + 0.43, 1.83, 0, -0.1, 0, '#c49a62');
    add('flat', new THREE.CylinderGeometry(0.38, 0.38, 0.22, 10), 0.55, Y0 + 0.4, BACK - 0.16, Math.PI / 2, 0, 0, '#1a1a1a');
    add('flat', new THREE.CylinderGeometry(0.17, 0.17, 0.23, 8), 0.55, Y0 + 0.4, BACK - 0.16, Math.PI / 2, 0, 0, '#5a6a5a');
    // A mail sack behind the partition, clear of the engine cover and seats.
    add('sack', new THREE.SphereGeometry(0.28, 7, 5), 0.06, 0.3, 0.30, 0, 0.4, 0);
  }

  setDocumentsVisible(visible: boolean): void {
    this.documents.visible = this.mapHit.visible = visible;
  }

  private addHit(id: HotspotId, label: string, g: THREE.BufferGeometry, x: number, y: number, z: number, parent: THREE.Object3D = this.group): THREE.Mesh {
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ visible: false }));
    m.position.set(x, y, z);
    parent.add(m);
    this.hotspots.push({ mesh: m, id, label });
    return m;
  }

  /** Preserve the animation root while batching its rigid, direct mesh children. */
  private mergeRigid(root: THREE.Group, name: string): void {
    const bucket=new Bucket(), materials: Record<string,THREE.Material>={};
    for(const object of [...root.children]) {
      if(!(object instanceof THREE.Mesh)||Array.isArray(object.material))continue;
      const key=object.material.uuid;materials[key]=object.material;
      object.updateMatrix();bucket.add(key,object.geometry,object.matrix);root.remove(object);
    }
    root.add(bucket.build(materials,name));
  }

  private buildWheel(): void {
    const tilt = this.wheelTilt;
    tilt.position.set(-0.42, WHEEL_Y, -1.42);
    tilt.rotation.x = -0.96;
    tilt.updateMatrix();
    this.group.add(tilt);
    tilt.add(this.wheel);
    // big thin black bakelite three-spoke wheel with a smooth round rim
    const black = new THREE.MeshLambertMaterial({ color: '#141414', emissive: '#050505' });
    const R = WHEEL_R;
    this.wheel.add(new THREE.Mesh(new THREE.TorusGeometry(R, 0.0115, 6, 32), black));
    for (const a of [-90, 30, 150]) {
      // flat steel spokes sleeved in black plastic, widening into the hub
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.016, R - 0.05, 0.006), black);
      const m = (R + 0.05) / 2;
      sp.position.set(Math.cos(a * D2R) * m, Math.sin(a * D2R) * m, -0.018);
      sp.rotation.z = a * D2R - Math.PI / 2;
      sp.rotation.x = 0.12;
      this.wheel.add(sp);
      const root = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.04, 0.012), black);
      root.position.set(Math.cos(a * D2R) * 0.068, Math.sin(a * D2R) * 0.068, -0.026);
      root.rotation.z = a * D2R - Math.PI / 2;
      this.wheel.add(root);
    }
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), black);
    hub.rotation.x = Math.PI / 2;
    hub.position.z = -0.03;
    hub.scale.set(1, 0.6, 1);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.0025, 4, 16), M('#747e70'));
    ring.position.z = -0.03;
    const cap = new THREE.Mesh(new THREE.CircleGeometry(0.043, 16), M('#333a34'));
    cap.position.z = 0.004;
    this.wheel.add(hub, ring, cap);
    this.mergeRigid(this.wheel, 'steering-wheel');
    this.addHit('horn', 'Клаксон · H', new THREE.CylinderGeometry(0.08, 0.08, 0.08, 8), 0, 0, 0, tilt).rotation.x = Math.PI / 2;
  }

  private lever(b: Bucket, g: THREE.Group, x: number, z: number, len: number, knob: string, shaft: number, boot: number): THREE.Mesh {
    g.position.set(x, LEVER_DECK_Y + LEVER_PIVOT_RISE, z);
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(shaft, shaft + .001, len, 6), M('#797c73'));
    rod.position.y = len / 2;
    const k = new THREE.Mesh(new THREE.SphereGeometry(0.026, 7, 5), M(knob));
    k.position.y = len;
    g.add(rod, k);
    this.group.add(g);

    // Keep the plate and bellows seated while the shaft pivots within the cuff.
    b.add('flat', new THREE.CylinderGeometry(boot + .008, boot + .008, .008, 10),
      mat(x, LEVER_DECK_Y + .003, z), '#666b60');
    const rubber = [
      [1, .004], [1, .011], [.80, .016], [.87, .022], [.67, .028],
      [.73, .034], [.56, .04], [.61, .046], [.59, .054], [0, .054],
    ].map(([r, y]) => new THREE.Vector2(r * boot, y));
    b.add('flat', new THREE.LatheGeometry(rubber, 10), mat(x, LEVER_DECK_Y, z), '#282b28');
    for (const side of [-1, 1]) {
      b.add('flat', new THREE.CylinderGeometry(.0035, .0035, .003, 6),
        mat(x + side * (boot + .004), LEVER_DECK_Y + .008, z), '#a6a99b');
    }
    return k;
  }

  private buildLevers(): void {
    const mounts = new Bucket();
    this.gearKnob = this.lever(mounts, this.gearLever, .007, -1.48, GEAR_LEVER_LENGTH, '#151515', .0055, .043);
    this.gearLever.rotation.set(GEAR_NEUTRAL + GEAR_GATE[1][0], 0, GEAR_GATE[1][1]);
    this.lever(mounts, this.lever4, .177, -1.58, TRANSFER_LEVER_LENGTH, '#25251f', .007, .034);
    this.lever(mounts, this.leverLow, .280, -1.51, TRANSFER_LEVER_LENGTH, '#151515', .007, .034);
    this.addHit('4wd', 'Передний мост · Z', new THREE.BoxGeometry(.065, .075, .065), 0, TRANSFER_LEVER_LENGTH, 0, this.lever4);
    this.addHit('low', 'Понижающая передача · X', new THREE.BoxGeometry(.065, .075, .065), 0, TRANSFER_LEVER_LENGTH, 0, this.leverLow);

    const brakeX = -.275, brakeZ = -1.58, pivotY = FLOOR + .025;
    mounts.add('flat', boxGeo(.058, .008, .071), mat(brakeX, FLOOR + .003, brakeZ), '#60645b');
    for (const side of [-1, 1]) {
      mounts.add('flat', boxGeo(.009, .034, .047), mat(brakeX + side * .018, FLOOR + .022, brakeZ), '#41453e');
    }
    mounts.add('flat', new THREE.CylinderGeometry(.007, .007, .051, 8),
      mat(brakeX, pivotY, brakeZ, 0, 0, Math.PI / 2), '#73776c');
    this.handbrake.position.set(brakeX, pivotY, brakeZ);
    const rod = new THREE.Mesh(boxGeo(.019, HANDBRAKE_GRIP_Y, .024), M('#2a2a2a'));
    rod.position.y = HANDBRAKE_GRIP_Y / 2;
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(.020, .020, .085, 6), M('#151515'));
    grip.position.y = HANDBRAKE_GRIP_Y;
    this.handbrake.add(rod, grip);
    this.group.add(this.handbrake, mounts.build({ flat: new THREE.MeshLambertMaterial({ vertexColors: true }) }, 'lever-mounts'));
    this.addHit('handbrake', 'Ручник · Пробел', new THREE.BoxGeometry(.055, .09, .055), 0, HANDBRAKE_GRIP_Y, 0, this.handbrake);
  }

  private toggle(x: number, id: HotspotId, label: string): THREE.Object3D {
    const g = new THREE.Group();
    g.position.set(x, DASH_CONTROLS.y, DASH_CONTROLS.z);
    const bez = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.008, 8), M('#8a8a86'));
    bez.rotation.x = Math.PI / 2;
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.005, 0.03, 5), M('#d8d8d0'));
    stick.position.z = 0.012;
    stick.rotation.x = Math.PI / 2;
    const piv = new THREE.Group();
    piv.add(stick);
    g.add(bez, piv);
    this.group.add(g);
    this.addHit(id, label, new THREE.BoxGeometry(0.05, 0.05, 0.05), 0, 0, 0, g);
    return piv;
  }

  private buildGlass(): void {
    const frame = new THREE.Group();
    frame.name='windscreen-assembly';
    frame.position.set(0, WINDSCREEN.bottomY, WINDSCREEN.bottomZ);
    frame.rotation.x = WINDSCREEN.angle;
    const glassHeight=windscreenSlantHeight;
    this.group.add(frame);
    const r = mulberry32(77);
    for (const [cx, pivotX] of [[-GX, -0.8], [GX, -0.04]]) {
      const canvas = makeCanvas(PW, PH);
      const ctx = canvas.getContext('2d')!;
      const pivot: [number, number] = [((pivotX - cx + GW / 2) / GW) * PW, (1 - 0.03 / glassHeight) * PH];
      const base = ctx.createImageData(PW, PH);
      const fog = new Float32Array(PW * PH), film = new Float32Array(PW * PH), bias = new Float32Array(PW * PH), grain = new Float32Array(PW * PH);
      for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
        const dx = x - pivot[0], dy = pivot[1] - y;
        const d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
        const swept = d < ARM && d > ARM_IN - 6 && a > -0.05 && a < 1.9;
        const edgeD = Math.min(x, PW - 1 - x, y * 2, PH - 1 - y);
        const edge = Math.max(0, 1 - edgeD / 27);
        let alpha = (0.08 + noise2(x * 0.08, y * 0.08, 3) * 0.12 + edge * 0.26) * (swept ? 0.25 : 1);
        if (r() < 0.001) alpha = 0.5;
        const i = (y * PW + x) * 4;
        base.data[i] = 120; base.data[i + 1] = 108; base.data[i + 2] = 86; base.data[i + 3] = Math.round(clamp(alpha, 0, 1) * 255);
        const k = y * PW + x;
        // condensation starts in the corners and along the lower edge, then creeps in
        bias[k] = clamp(0.45 + edge * 0.55 + (y / PH) * 0.25 + (noise2(x * 0.05, y * 0.05, 11) - 0.5) * 0.5, 0, 1.3);
        grain[k] = noise2(x * 0.9, y * 0.9, 13);
      }
      const tex = toTex(canvas, { repeat: false, mip: false });
      const mesh = new THREE.Mesh(bendGeo(new THREE.PlaneGeometry(GW, glassHeight, 10, 1), cx), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
      mesh.position.set(cx, glassHeight/2, 0.004);
      mesh.renderOrder = 5;
      frame.add(mesh);
      this.panes.push({ canvas, ctx, base, out: ctx.createImageData(PW, PH), tex, mesh, drops: [], cracks: [], pivot, fog, film, bias, grain });

      const w = new THREE.Group();
      w.position.set(pivotX, 0.03, 0.014);
      const black = M('#141414');
      const armM = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.012, 0.008), black);
      armM.position.x = 0.34;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.016, 0.012), black);
      blade.position.set(0.42, 0, -0.006);
      w.add(armM, blade);
      frame.add(w);
      this.wipers.push(w);
    }
    // painted frame with a rounded opening, and the black rubber seal following it
    const R0 = 0.115, ih = glassHeight;
    const hole = roundedRect(-GW, 0, GW, ih, R0);
    const panel = new THREE.Shape(roundedRect(-0.95, -0.07, 0.95, ih + 0.09, 0.02));
    panel.holes.push(new THREE.Path([...hole].reverse()));
    const panelM = new THREE.Mesh(bendGeo(new THREE.ShapeGeometry(panel)), M('#c2c8cb'));
    panelM.position.z = 0.016;
    const ring = new THREE.Shape(roundedRect(-GW - 0.004, -0.004, GW + 0.004, ih + 0.004, R0 + 0.004));
    ring.holes.push(new THREE.Path(roundedRect(-GW + 0.02, 0.02, GW - 0.02, ih - 0.02, R0 - 0.02).reverse()));
    const seal = new THREE.Mesh(bendGeo(new THREE.ShapeGeometry(ring)), M('#0c0c0c'));
    seal.position.z = 0.01;
    frame.add(panelM, seal);
  }

  private buildMirrors(): void {
    const flip = (rt: THREE.WebGLRenderTarget) => { rt.texture.repeat.set(-1, 1); rt.texture.offset.set(1, 0); return rt.texture; };
    const halfWidth = .074, halfHeight = .092;
    const mirrorGeometry = new THREE.ShapeGeometry(cabinOutline(-halfWidth, -halfHeight, halfWidth, halfHeight, .012));
    // ShapeGeometry faces local +Z and writes UVs in metres. Fit the full render to the glass.
    const uv = mirrorGeometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, .5 + uv.getX(i) / (2 * halfWidth), .5 + uv.getY(i) / (2 * halfHeight));
    }
    for (const [x, y, z] of SIDE_MIRRORS) {
      const rt = new THREE.WebGLRenderTarget(52, 64, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const pos = new THREE.Vector3(x, y, z);
      // Aim just outside the flank and below the horizon, with the hull at the inner edge.
      const rearward = new THREE.Vector3(Math.sign(x) * .135, -.08, 1).normalize();
      const normal = EYE.clone().sub(pos).normalize().add(rearward).normalize();
      const head = new THREE.Group();
      head.position.copy(pos);
      head.lookAt(pos.clone().add(normal));
      const shell = new THREE.Mesh(cabinCushion(.17,.21,.035,.018,.004), M('#20241f'));
      shell.position.z = -.019;
      const glass = new THREE.Mesh(mirrorGeometry, new THREE.MeshBasicMaterial({ map: flip(rt), color: '#c8d0d4', fog: false }));
      head.add(shell, glass);
      this.group.add(head);
      // Keep the world horizon rings in the reflected view.
      const cam = new THREE.PerspectiveCamera(30, halfWidth / halfHeight, 0.3, 620);
      this.mirrors.push({ glass, cam, rt, pos, normal });
    }
    // interior mirror on a stalk from the header, angled so the driver sees straight back through the cargo bay
    const pos = new THREE.Vector3(0, 0.99, windscreenZ(0,.99)+.11);
    const normal = new THREE.Vector3().subVectors(EYE, pos).normalize().add(new THREE.Vector3(0, 0, 1)).normalize();
    const rt = new THREE.WebGLRenderTarget(84, 26, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.152, 0.047), new THREE.MeshBasicMaterial({ map: flip(rt), color: '#d6dada', fog: false }));
    glass.position.copy(pos);
    glass.lookAt(pos.clone().add(normal));
    this.group.add(glass);
    const housing = new THREE.Mesh(cabinCushion(.168,.062,.02,.007,.002), M('#151515'));
    housing.position.copy(pos).addScaledVector(normal, -0.012);
    housing.quaternion.copy(glass.quaternion);
    const mount=new THREE.Vector3(0,1.17,windscreenZ(0,1.17)+.04);
    const neck=pos.clone().add(new THREE.Vector3(0,.025,-.012));
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(.007,.007,mount.distanceTo(neck),6),M('#1c1c1c'));
    stalk.position.copy(mount).add(neck).multiplyScalar(.5);
    stalk.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),mount.clone().sub(neck).normalize());
    this.award.position.set(0, -.03, 0).applyQuaternion(housing.quaternion).add(housing.position);
    this.fresh.position.set(.083, .028, 0).applyQuaternion(housing.quaternion).add(housing.position);
    this.freshAnchor.tie.copy(neck).lerp(mount, 0.36);
    this.freshAnchor.stalkDir.copy(mount).sub(neck).normalize();
    const eyelet = new THREE.Mesh(new THREE.TorusGeometry(.004, .0015, 4, 8), M('#454a3d'));
    eyelet.position.copy(this.award.position);
    this.group.add(housing, stalk, eyelet, this.award);
    this.mirrors.push({ glass, cam: new THREE.PerspectiveCamera(22, 0.152 / 0.047, 0.05, 160), rt, pos, normal });
  }

  private buildFreshener(): void {
    const W = 0.062;
    const H = 0.104;
    const THICK = 0.0016;

    const cw = 128;
    const ch = 212;
    const c = makeCanvas(cw, ch);
    const g = c.getContext('2d')!;
    g.fillStyle = '#174b23';
    g.fillRect(0, 0, cw, ch);
    const rng = mulberry32(64);
    for (let i = 0; i < 420; i++) {
      const x = 8 + rng() * (cw - 8);
      const y = 8 + rng() * (ch - 8);
      g.fillStyle = rng() > 0.5 ? 'rgba(28,88,41,0.22)' : 'rgba(14,48,21,0.22)';
      g.fillRect(x, y, 2, 2);
    }
    // Slanted white "Little Trees" label across mid-body
    g.save();
    g.translate(cw * 0.5, ch * 0.62);
    g.rotate(-0.22);
    const bw = cw * 0.52;
    const bh = ch * 0.105;
    g.fillStyle = '#0f3418';
    g.fillRect(-bw * 0.5 - 1.5, -bh * 0.5 - 1.5, bw + 3, bh + 3);
    g.fillStyle = '#f3f1e8';
    g.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
    g.fillStyle = '#123e1c';
    g.font = 'bold 12px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('Little Trees', 0, 0.5, bw - 6);
    g.restore();
    // Horizontal white "Royal Pine" label on rectangular base
    const lx = cw * 0.315;
    const ly = ch * 0.928;
    const lw = cw * 0.37;
    const lh = ch * 0.062;
    g.fillStyle = '#0f3418';
    g.fillRect(lx - 1, ly - 1, lw + 2, lh + 2);
    g.fillStyle = '#f3f1e8';
    g.fillRect(lx, ly, lw, lh);
    g.fillStyle = '#123e1c';
    g.font = 'bold 9px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('Royal Pine', cw * 0.5, ly + lh * 0.52, lw - 4);
    const tex = toTex(c, { repeat: false, mip: false });

    // Classic Royal Pine silhouette: small domed top, 4 rounded drooping lobes, short neck, wide base
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.quadraticCurveTo(-0.08 * W, 0, -0.115 * W, -0.08 * H);
    shape.quadraticCurveTo(-0.115 * W, -0.13 * H, -0.09 * W, -0.16 * H);
    shape.bezierCurveTo(-0.16 * W, -0.21 * H, -0.225 * W, -0.26 * H, -0.215 * W, -0.305 * H);
    shape.quadraticCurveTo(-0.20 * W, -0.33 * H, -0.115 * W, -0.325 * H);
    shape.bezierCurveTo(-0.21 * W, -0.38 * H, -0.33 * W, -0.44 * H, -0.32 * W, -0.495 * H);
    shape.quadraticCurveTo(-0.30 * W, -0.525 * H, -0.18 * W, -0.505 * H);
    shape.bezierCurveTo(-0.29 * W, -0.57 * H, -0.43 * W, -0.63 * H, -0.42 * W, -0.685 * H);
    shape.quadraticCurveTo(-0.40 * W, -0.72 * H, -0.25 * W, -0.695 * H);
    shape.bezierCurveTo(-0.37 * W, -0.75 * H, -0.505 * W, -0.805 * H, -0.50 * W, -0.855 * H);
    shape.bezierCurveTo(-0.48 * W, -0.895 * H, -0.28 * W, -0.875 * H, -0.115 * W, -0.865 * H);
    shape.lineTo(-0.115 * W, -0.92 * H);
    shape.lineTo(-0.20 * W, -0.92 * H);
    shape.quadraticCurveTo(-0.215 * W, -0.92 * H, -0.215 * W, -0.935 * H);
    shape.lineTo(-0.215 * W, -0.985 * H);
    shape.quadraticCurveTo(-0.215 * W, -1.00 * H, -0.20 * W, -1.00 * H);
    shape.lineTo(0.20 * W, -1.00 * H);
    shape.quadraticCurveTo(0.215 * W, -1.00 * H, 0.215 * W, -0.985 * H);
    shape.lineTo(0.215 * W, -0.935 * H);
    shape.quadraticCurveTo(0.215 * W, -0.92 * H, 0.20 * W, -0.92 * H);
    shape.lineTo(0.115 * W, -0.92 * H);
    shape.lineTo(0.115 * W, -0.865 * H);
    shape.bezierCurveTo(0.28 * W, -0.875 * H, 0.48 * W, -0.895 * H, 0.50 * W, -0.855 * H);
    shape.bezierCurveTo(0.505 * W, -0.805 * H, 0.37 * W, -0.75 * H, 0.25 * W, -0.695 * H);
    shape.quadraticCurveTo(0.40 * W, -0.72 * H, 0.42 * W, -0.685 * H);
    shape.bezierCurveTo(0.43 * W, -0.63 * H, 0.29 * W, -0.57 * H, 0.18 * W, -0.505 * H);
    shape.quadraticCurveTo(0.30 * W, -0.525 * H, 0.32 * W, -0.495 * H);
    shape.bezierCurveTo(0.33 * W, -0.44 * H, 0.21 * W, -0.38 * H, 0.115 * W, -0.325 * H);
    shape.quadraticCurveTo(0.20 * W, -0.33 * H, 0.215 * W, -0.305 * H);
    shape.bezierCurveTo(0.225 * W, -0.26 * H, 0.16 * W, -0.21 * H, 0.09 * W, -0.16 * H);
    shape.quadraticCurveTo(0.115 * W, -0.13 * H, 0.115 * W, -0.08 * H);
    shape.quadraticCurveTo(0.08 * W, 0, 0, 0);

    const holeR = 0.044 * W;
    const holeY = -0.075 * H;
    const hole = new THREE.Path();
    hole.absarc(0, holeY, holeR, 0, Math.PI * 2, true);
    shape.holes.push(hole);

    const cardGeo = new THREE.ExtrudeGeometry(shape, { depth: THICK, bevelEnabled: false, curveSegments: 10 });
    cardGeo.translate(0, 0, -THICK * 0.5);
    const posAttr = cardGeo.attributes.position as THREE.BufferAttribute;
    const normAttr = cardGeo.attributes.normal as THREE.BufferAttribute;
    const uvAttr = cardGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const nz = normAttr.getZ(i);
      if (nz > 0.5) {
        uvAttr.setXY(i, (posAttr.getX(i) + W * 0.5) / W, (posAttr.getY(i) + H) / H);
      } else if (nz < -0.5) {
        uvAttr.setXY(i, 1 - (posAttr.getX(i) + W * 0.5) / W, (posAttr.getY(i) + H) / H);
      } else {
        uvAttr.setXY(i, 0.02, 0.02);
      }
    }
    uvAttr.needsUpdate = true;

    const threadMat = M('#dfd8c2');
    const strand = (bucket: Bucket, a: THREE.Vector3, b: THREE.Vector3, r = 0.0008) => {
      const dir = b.clone().sub(a);
      const len = dir.length();
      if (len < 1e-5) return;
      const geo = new THREE.CylinderGeometry(r, r, len, 5);
      geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
      const mid = a.clone().add(b).multiplyScalar(0.5);
      bucket.add('thread', geo, mat(mid.x, mid.y, mid.z));
    };

    const { tie, stalkDir } = this.freshAnchor;
    const towardDriver = EYE.clone().sub(this.fresh.position);
    const cardYaw = Math.atan2(towardDriver.x, towardDriver.z) * 0.72;
    const cardNormal = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), cardYaw);

    const toShoulder = this.fresh.position.clone().sub(tie);
    const stalkSide = new THREE.Vector3().crossVectors(stalkDir, toShoulder).normalize().multiplyScalar(0.0076);
    if (stalkSide.dot(cardNormal) < 0) stalkSide.negate();

    // Stationary upper loop wrapped around the mirror stalk and resting over the mirror shoulder
    const upperBucket = new Bucket();
    const collarGeo = new THREE.TorusGeometry(0.0078, 0.00085, 5, 12);
    collarGeo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), stalkDir));
    upperBucket.add('thread', collarGeo, mat(tie.x, tie.y, tie.z));
    for (const s of [-1, 1]) {
      strand(
        upperBucket,
        tie.clone().addScaledVector(stalkSide, s),
        this.fresh.position.clone().addScaledVector(stalkSide, s * 0.12),
      );
    }
    this.group.add(upperBucket.build({ thread: threadMat }, 'freshener-mount-thread'));

    // Swinging Royal Pine card hanging vertically below the mirror shoulder, clear of housing and pennant
    const cardTop = new THREE.Vector3(0, -0.068, 0);
    cardGeo.rotateY(cardYaw);
    cardGeo.translate(cardTop.x, cardTop.y, cardTop.z);
    const card = new THREE.Mesh(cardGeo, new THREE.MeshLambertMaterial({ map: tex }));

    const holeTop = cardTop.clone().add(new THREE.Vector3(0, holeY + holeR * 0.85, 0));
    const holeFront = holeTop.clone().addScaledVector(cardNormal, THICK * 0.7);
    const holeBack = holeTop.clone().addScaledVector(cardNormal, -THICK * 0.7);
    const lowerBucket = new Bucket();
    strand(lowerBucket, new THREE.Vector3().addScaledVector(stalkSide, 0.12), holeFront);
    strand(lowerBucket, new THREE.Vector3().addScaledVector(stalkSide, -0.12), holeBack);
    strand(lowerBucket, holeFront, holeBack);
    this.fresh.add(lowerBucket.build({ thread: threadMat }, 'freshener-drop-thread'), card);
    this.mergeRigid(this.fresh, 'hanging-trinkets');
    this.group.add(this.fresh);
  }

  toggleWipers(): void { this.wipersOn = !this.wipersOn; }
  toggleVent(): void { this.ventOn = !this.ventOn; }

  /** Period keepsakes: pennant, TO coupon, a postal card in the windscreen. */
  private buildTrinkets(): void {
    const canvasTex = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
      const c = makeCanvas(w, h);
      const g = c.getContext('2d')!;
      draw(g);
      return toTex(c, { repeat: false, mip: false });
    };
    // red velvet pennant with gold fringe and tassel, hung from the interior mirror
    const pen = canvasTex(40, 56, (g) => {
      g.fillStyle = '#a81e1a';
      g.beginPath(); g.moveTo(2, 0); g.lineTo(38, 0); g.lineTo(38, 38); g.lineTo(20, 52); g.lineTo(2, 38); g.closePath(); g.fill();
      g.fillStyle = '#d8b24a';
      g.fillRect(2, 0, 36, 3);
      for (let x = 3; x < 38; x += 3) g.fillRect(x, 38 + Math.abs(20 - x) * -0.7 + 14, 1, 4);
      g.beginPath(); g.moveTo(20, 7); g.lineTo(23, 14); g.lineTo(30, 14); g.lineTo(24, 18); g.lineTo(26, 25); g.lineTo(20, 21); g.lineTo(14, 25); g.lineTo(16, 18); g.lineTo(10, 14); g.lineTo(17, 14); g.closePath(); g.fill();
      g.font = 'bold 6px sans-serif'; g.textAlign = 'center';
      g.fillText('ЛУЧШЕМУ', 20, 31); g.fillText('ВОДИТЕЛЮ', 20, 38);
    });
    const pennant = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.126), new THREE.MeshLambertMaterial({ map: pen, alphaTest: 0.5, side: THREE.DoubleSide }));
    this.award.name = 'driver-award';
    const hanger = new THREE.Group();
    const towardDriver = EYE.clone().sub(this.award.position);
    hanger.rotation.y = Math.atan2(towardDriver.x, towardDriver.z);
    const cordDrop = .022;
    pennant.name = 'driver-award-cloth';
    pennant.position.set(0, -cordDrop - .063, .005);
    const cordBucket = new Bucket();
    for (const x of [-.041, .041]) {
      const end = new THREE.Vector3(x, -cordDrop, .005);
      const geo = new THREE.CylinderGeometry(.0015, .0015, end.length(), 4);
      geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().normalize()));
      cordBucket.add('cord', geo, mat(end.x / 2, end.y / 2, end.z / 2));
    }
    hanger.add(pennant, cordBucket.build({ cord: M('#c7a452') }, 'award-cord'));
    this.award.add(hanger);

    // TO coupon stuck inside the glass, lower corner of the right pane
    const to = canvasTex(32, 32, (g) => {
      g.fillStyle = '#f2ecd2'; g.beginPath(); g.arc(16, 16, 15, 0, 7); g.fill();
      g.strokeStyle = '#2a5aa8'; g.lineWidth = 2; g.beginPath(); g.arc(16, 16, 13, 0, 7); g.stroke();
      g.fillStyle = '#2a5aa8'; g.font = 'bold 9px sans-serif'; g.textAlign = 'center'; g.fillText('ТО', 16, 14);
      g.fillStyle = '#a81e1a'; g.font = 'bold 8px sans-serif'; g.fillText('1998', 16, 24);
    });
    const coupon = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.06), new THREE.MeshBasicMaterial({ map: to, alphaTest: 0.5, color: '#cfcfc8', side: THREE.DoubleSide }));
    coupon.position.set(0.12, 0.575, windscreenZ(.12,.575)+.010);
    coupon.rotation.x = WINDSCREEN.angle;
    this.group.add(coupon);

    // cardboard "ПОЧТА" card leaning on the right pane, seen from behind: the
    // marker lettering shows through mirrored, two strips of yellowed tape
    const card = canvasTex(96, 40, (g) => {
      g.fillStyle = '#b89a6a'; g.fillRect(0, 0, 96, 40);
      g.fillStyle = 'rgba(80,60,30,0.25)'; for (let y = 2; y < 40; y += 3) g.fillRect(0, y, 96, 1);
      g.save(); g.scale(-1, 1);
      g.fillStyle = 'rgba(30,50,120,0.16)'; g.font = 'bold 22px sans-serif'; g.textAlign = 'center'; g.fillText('ПОЧТА', -48, 28);
      g.restore();
      g.fillStyle = 'rgba(230,210,140,0.75)'; g.fillRect(4, 0, 12, 9); g.fillRect(80, 0, 12, 9);
    });
    const placard = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.125), new THREE.MeshLambertMaterial({ map: card }));
    placard.position.set(0.52, 0.565, windscreenZ(.52,.565)+.014);
    placard.rotation.set(WINDSCREEN.angle, -0.06, 0);
    this.group.add(placard);

    // a spare cassette in its cracked case on the dash top
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.016, 0.07), new THREE.MeshLambertMaterial({ color: '#6a6e72', transparent: true, opacity: 0.85 }));
    box.position.set(0.18, 0.504, -1.76);
    box.rotation.y = 0.35;
    const insert = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.06), new THREE.MeshLambertMaterial({ map: this.T.cassette }));
    insert.rotation.x = -Math.PI / 2;
    insert.position.y = 0.0085;
    box.add(insert);
    this.group.add(box);
  }

  toggleLights(): void { this.lightsOn = !this.lightsOn; }

  update(dt: number, v: Vehicle, rain: number, dark: number): void {
    if (v.engine === 'running') this.fanBlades.rotation.z += dt * 38;
    // steering wheel
    this.wheel.rotation.z = -(v.steer * 540 * D2R + v.kick * 9);
    // gauges
    const kmh = Math.abs(v.speedKmh);
    const jitter = v.engine === 'running' ? Math.sin(performance.now() * 0.03) * 0.6 : 0;
    this.needles.speed.rotation.z = (135 - 270 * clamp(kmh + jitter * (kmh > 2 ? 1 : 0), 0, 120) / 120) * D2R;
    const running = v.engine === 'running';
    // coolant temperature from the engine's own (Vehicle.heat: 0.55 is 86 °C, 1 is boiling)
    this.temp = damp(this.temp, 40 + v.heat * 84, 2, dt);
    const small = (n: THREE.Object3D, f: number) => { n.rotation.z = -(225 + 90 * clamp(f, 0, 1)) * D2R; };
    small(this.needles.fuel, v.fuel);
    small(this.needles.temp, (this.temp - 40) / 80);
    small(this.needles.oil, running ? 0.25 + (v.rpm / 4200) * 0.55 : 0);
    small(this.needles.amp, running ? 0.58 : v.engine === 'cranking' ? 0.15 : 0.5);
    const setLamp = (m: THREE.MeshBasicMaterial, on: boolean) => m.color.copy(on ? (m.userData.on as THREE.Color) : new THREE.Color('#1c1c1c'));
    setLamp(this.lamps.brake, v.handbrake);
    setLamp(this.lamps.oil, !running || v.rpm < IDLE * 0.6);
    setLamp(this.lamps.charge, !running);
    setLamp(this.lamps.beam, this.lightsOn);
    this.dashboard.setIllumination(this.lightsOn);
    this.dashLight.intensity = this.lightsOn ? 0.25 * dark : 0;
    for (const s of this.spots) s.intensity = this.lightsOn ? 70 : 0;

    // levers
    this.lever4.rotation.x = damp(this.lever4.rotation.x, v.fourWD ? -0.2 : 0.3, 12, dt);
    this.leverLow.rotation.x = damp(this.leverLow.rotation.x, v.low ? -0.2 : 0.3, 12, dt);
    // Limit the release travel so the handle clears the steering rim.
    this.handbrake.rotation.x = damp(this.handbrake.rotation.x, v.handbrake ? 0.2 : 0.68, 12, dt);
    this.toggles.wipers.rotation.x = this.wipersOn ? -0.5 : 0.5;
    this.toggles.lights.rotation.x = this.lightsOn ? -0.5 : 0.5;
    this.toggles.vent.rotation.x = this.ventOn ? -0.5 : 0.5;

    // mirror hangers sway with the van (pennant keeps original sway; Royal Pine runs frame-rate-independent damped lag)
    const as = this.awardState;
    as.vx += (-60 * as.ax - 1.2 * as.vx + v.accelLong * 2.2) * dt;
    as.vz += (-60 * as.az - 1.2 * as.vz - v.accelLat * 2.2) * dt;
    as.ax = clamp(as.ax + as.vx * dt, -0.8, 0.8);
    as.az = clamp(as.az + as.vz * dt, -0.8, 0.8);
    this.award.rotation.set(as.ax - v.pitch, 0, as.az + v.roll);

    const fs = this.freshState;
    const stepDt = Math.min(dt, 0.05);
    const substeps = Math.max(1, Math.ceil(stepDt * 120));
    const h = stepDt / substeps;
    const k = 74;
    const c = 5.6;
    const maxAx = 0.22;
    const maxAz = 0.16;
    for (let i = 0; i < substeps; i++) {
      fs.vx += (-k * fs.ax - c * fs.vx + v.accelLong * 1.75) * h;
      fs.vz += (-k * fs.az - c * fs.vz - v.accelLat * 1.75) * h;
      fs.ax += fs.vx * h;
      fs.az += fs.vz * h;
      if (fs.ax > maxAx) { fs.ax = maxAx; if (fs.vx > 0) fs.vx = 0; }
      else if (fs.ax < -maxAx) { fs.ax = -maxAx; if (fs.vx < 0) fs.vx = 0; }
      if (fs.az > maxAz) { fs.az = maxAz; if (fs.vz > 0) fs.vz = 0; }
      else if (fs.az < -maxAz) { fs.az = -maxAz; if (fs.vz < 0) fs.vz = 0; }
    }
    this.fresh.rotation.set(
      clamp(fs.ax - v.pitch, -0.24, 0.24),
      0,
      clamp(fs.az + v.roll, -0.17, 0.17),
    );

    this.updateWipers(dt);
    this.updateRain(dt, v, rain);
    this.updateHands(dt, v);
  }

  private updateHands(dt: number, v: Vehicle): void {
    // toward the starter while the key is held, full over while it cranks, back to On once the engine runs
    const goal = v.engine === 'cranking' ? -0.9 : v.engine === 'running' ? -0.35 : -0.9 * this.keyTurn;
    this.key.rotation.z = damp(this.key.rotation.z, goal, 12, dt);
    this.wheel.updateMatrix();
    this.updateGearLever(dt, v.gear);
    this.regrip(dt);
    this.windowWinder.update(dt, this.hands);
    const windowHit = this.hotspots.find(h => h.id === 'window');
    if (windowHit) windowHit.label = this.windowOpening > .5 ? 'Поднять стекло · O' : 'Опустить стекло · O';
    const keyHit = this.hotspots.find(h => h.id === 'start');
    if (keyHit) keyHit.label = v.engine === 'running' ? 'Заглушить · I' : v.engine === 'cranking' ? 'Заводится…' : this.keyTurn > 0 ? 'Держите…' : 'Завести · I';
    this.smoker.updateMouth();
    this.hands.update(dt);
    this.smoker.speed = v.speedKmh;
    this.smoker.windowOpening = this.windowOpening;
    this.smoker.ventilation = this.ventOn ? 1 : 0;
    this.smoker.update(dt);
  }

  private updateGearLever(dt: number, gear: number): void {
    if (this.gearTask !== this.hands.taskOf('R')) this.gearTask = null;
    const changed = gear !== this.lastGear;
    this.lastGear = gear;
    if (changed && !this.hands.busy('R')) {
      const point = new THREE.Vector3();
      this.gearGripTime = -1;
      this.gearTask = {
        hand: 'R', approachPose: 'open', pose: 'knob', hold: 0.2, follow: true,
        target: () => {
          this.gearLever.updateMatrix();
          return point.copy(this.gearKnob.position).applyMatrix4(this.gearLever.matrix);
        },
        palm: new THREE.Vector3(0.28, -1, -0.16).normalize(), elbowPole: GEAR_ELBOW, contact: this.gearContact,
        onArrive: () => { this.gearGripTime = 0; },
        until: () => {
          const [fore, cross] = GEAR_GATE[this.lastGear] ?? GEAR_GATE[0];
          return this.gearLever.rotation.x !== GEAR_NEUTRAL + fore || this.gearLever.rotation.z !== cross;
        },
      };
      this.hands.reach(this.gearTask);
    }
    if (this.gearTask) {
      if (this.gearGripTime < 0) return;
      this.gearGripTime += dt;
      if (this.gearGripTime < GEAR_GRASP_TIME) return;
    }

    // Track the latest selection, including neutral and shifts made with the engine off.
    // While changing lanes, pass through the neutral gate before entering the slot.
    const [fore, cross] = GEAR_GATE[gear] ?? GEAR_GATE[0];
    const lever = this.gearLever.rotation;
    const step = 2.8 * dt;
    const move = (current: number, target: number) => Math.abs(target - current) <= step ? target : current + Math.sign(target - current) * step;
    if (lever.z === cross) lever.x = move(lever.x, GEAR_NEUTRAL + fore);
    else if (lever.x === GEAR_NEUTRAL) lever.z = move(lever.z, cross);
    else lever.x = move(lever.x, GEAR_NEUTRAL);
  }

  /**
   * Hand over hand: each hand rides the rim through its own comfortable arc (seen from the seat);
   * past it, and only while the other hand holds on, it lets go and takes the rim again near its
   * usual place, set back against the turn so the next stroke is a long one.
   */
  private regrip(dt: number): void {
    const rot = this.wheel.rotation.z / D2R;
    const turning = rot - this.lastWheel;
    this.lastWheel = rot;
    for (const side of ['L', 'R'] as const) {
      const g = this.grip[side];
      if (g.t >= 0) { g.t += dt; if (g.t >= REGRIP) g.t = -1; continue; }
      const [ideal, arc] = side === 'L' ? [165, 72] : [15, 72];
      // the hand's place on the rim as the driver sees it, relative to where it likes to be
      const d = ((g.at + rot - ideal) % 360 + 540) % 360 - 180;
      if (Math.abs(d) < arc) continue;
      const other = this.grip[side === 'L' ? 'R' : 'L'];
      const otherFree = this.hands.busy(side === 'L' ? 'R' : 'L');
      // the other hand must be holding the wheel, unless it is off doing something else
      if (other.t >= 0 && !otherFree) continue;
      if (this.hands.busy(side)) continue;
      const dir = Math.abs(turning) > 1e-3 ? Math.sign(turning) : Math.sign(d);
      g.from = g.at;
      const change = ideal - dir * 38 - rot - g.from;
      g.at = g.from + THREE.MathUtils.euclideanModulo(change + 180, 360) - 180;
      g.t = 0;
    }
  }

  private updateWipers(dt: number): void {
    const prev = this.wiperA;
    if (this.wipersOn || this.wiperPhase % (Math.PI * 2) > 0.05) {
      const before = this.wiperPhase;
      this.wiperPhase += dt * 3.9;
      if (!this.wipersOn && Math.floor(before / (Math.PI * 2)) !== Math.floor(this.wiperPhase / (Math.PI * 2))) this.wiperPhase = 0;
      this.wiperA = 1.85 * (0.5 - 0.5 * Math.cos(this.wiperPhase));
    } else {
      this.wiperPhase = 0;
      this.wiperA = 0;
      this.wiperDir = -1;
    }
    const dir = Math.sign(this.wiperA - prev);
    if (dir !== 0 && dir !== this.wiperDir) { this.wiperDir = dir; this.onWiperEnd?.(this.wiperDir); }
    for (const w of this.wipers) w.rotation.z = this.wiperA;
    if (this.wiperA !== prev) this.sweep(prev, this.wiperA);
  }

  /** The blade squeegees everything between its old and new angle: drops go, a wet sheen stays. */
  private sweep(from: number, to: number): void {
    const lo = Math.min(from, to) - 0.015, hi = Math.max(from, to) + 0.015;
    for (const p of this.panes) {
      p.drops = p.drops.filter((d) => {
        const dx = d.x - p.pivot[0], dy = p.pivot[1] - d.y;
        const dist = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
        return !(dist < ARM + 3 && dist > ARM_IN - 3 && a >= lo && a <= hi);
      });
      // the pass leaves a thin film behind the blade, strongest right at it
      for (let rad = ARM_IN; rad < ARM; rad += 0.8) {
        for (let a = lo; a <= hi; a += 0.8 / rad) {
          const x = Math.round(p.pivot[0] + Math.cos(a) * rad), y = Math.round(p.pivot[1] - Math.sin(a) * rad);
          if (x < 0 || y < 0 || x >= PW || y >= PH) continue;
          p.film[y * PW + x] = Math.max(p.film[y * PW + x], 0.6);
        }
      }
    }
    this.filmTime = 1.2;
    this.paneDirty = true;
  }

  /** Wipes a hand-sized swipe at the point the ray hits the glass: clears mist and rain. */
  wipeAt(ray: THREE.Raycaster): boolean {
    const hit = ray.intersectObjects(this.panes.map((p) => p.mesh), false)[0];
    if (!hit || !hit.uv) return false;
    const p = this.panes.find((q) => q.mesh === hit.object)!;
    const cx = hit.uv.x * PW, cy = (1 - hit.uv.y) * PH;
    const RX = 26, RY = 15;
    for (let y = Math.max(0, Math.floor(cy - RY)); y <= Math.min(PH - 1, Math.ceil(cy + RY)); y++) {
      for (let x = Math.max(0, Math.floor(cx - RX)); x <= Math.min(PW - 1, Math.ceil(cx + RX)); x++) {
        const e = ((x - cx) / RX) ** 2 + ((y - cy) / RY) ** 2;
        if (e > 1) continue;
        const k = y * PW + x;
        p.fog[k] *= Math.min(1, e * 1.6);
      }
    }
    // a bare hand smears the beads inside it too
    p.drops = p.drops.filter((d) => ((d.x - cx) / RX) ** 2 + ((d.y - cy) / RY) ** 2 > 0.7);
    this.paneDirty = true;
    return true;
  }

  private spawnDrop(p: Pane, speed: number, rain: number): void {
    const k = Math.random();
    // fast driving atomises the rain into a fine spray; a downpour adds big beads
    const fine = clamp(speed / 22, 0, 0.6);
    const r = k < 0.62 + fine * 0.3 ? 0.7 + Math.random() * 0.6 : k < 0.94 ? 1.4 + Math.random() * 0.9 : 2.3 + Math.random() * (0.8 + rain * 0.6);
    p.drops.push({ x: Math.random() * PW, y: Math.random() * PH, r, vx: 0, vy: 0, life: 1 });
  }

  private updateRain(dt: number, v: Vehicle, rain: number): void {
    const speed = Math.abs(v.vx);
    for (const p of this.panes) {
      const spawn = rain * (34 + speed * 2.2) * dt;
      let n = Math.floor(spawn) + (Math.random() < spawn % 1 ? 1 : 0);
      while (n-- > 0 && p.drops.length < 380) this.spawnDrop(p, speed, rain);
      if (p.drops.length) this.paneDirty = true;
      const wind = speed > 10 ? (speed - 10) * 2.4 : 0;
      for (const d of p.drops) {
        // a bead holds by surface tension until it is heavy enough, then runs
        const mass = d.r * d.r;
        const slide = d.r > 2.1 ? (mass - 4.4) * 3.2 : 0;
        // airflow shoves beads up and across the glass; the small ones go first
        const push = wind / (0.6 + mass * 0.5);
        const target = slide - push;
        d.vy += (target - d.vy) * Math.min(1, dt * 3);
        d.vx += ((wind > 0 ? (p.mesh.position.x < 0 ? -1 : 1) * push * 0.35 : 0) + (d.r > 2.1 ? Math.sin(d.y * 0.4 + d.x) * 2 : 0) - d.vx) * Math.min(1, dt * 3);
        const moving = Math.abs(d.vy) > 1.5;
        if (moving) {
          d.x += d.vx * dt; d.y += d.vy * dt;
          // a running drop gathers whatever it touches and leaves a clear wet track
          const ix = Math.round(d.x), iy = Math.round(d.y);
          if (ix >= 0 && ix < PW && iy >= 0 && iy < PH) {
            const w = Math.max(0, Math.round(d.r * 0.5));
            for (let xx = ix - w; xx <= ix + w; xx++) {
              if (xx < 0 || xx >= PW) continue;
              const k = iy * PW + xx;
              p.film[k] = Math.max(p.film[k], 0.32);
              this.filmTime = 1.2;
              p.fog[k] *= 0.15;
            }
          }
          for (const o of p.drops) {
            if (o === d || o.life <= 0 || o.r > d.r) continue;
            const dx = o.x - d.x, dy = o.y - d.y, rr = d.r + o.r * 0.8;
            if (dx * dx + dy * dy < rr * rr) { d.r = Math.sqrt(d.r * d.r + o.r * o.r); o.life = 0; }
          }
        }
        if (rain < 0.05 && !d.dirty) d.life -= dt * (0.06 + Math.random() * 0.1);
      }
      p.drops = p.drops.filter((d) => d.y > -4 && d.y < PH + 4 && d.x > -4 && d.x < PW + 4 && d.life > 0);
    }
    this.updateMist(dt, rain, speed);
    if (!this.paneDirty) return;
    this.paneDirty = false;
    for (const p of this.panes) this.paint(p);
  }

  /** Damp air in the cab: now and then, in rain, the glass fogs from the edges inward. */
  private updateMist(dt: number, rain: number, speed: number): void {
    if (this.fogLeft > 0) this.fogLeft -= dt;
    else if (rain > 0.25) {
      this.fogTimer -= dt * (speed < 4 ? 1.6 : 1);
      if (this.fogTimer < 0) { this.fogLeft = 28 + Math.random() * 30; this.fogTimer = 70 + Math.random() * 80; }
    }
    // breath and wet clothes keep it up while an episode lasts; the blower beats it
    const want = this.fogLeft > 0 ? 0.55 + 0.45 * Math.min(1, rain + 0.2) : 0;
    const k = this.ventOn ? 0.5 : this.fogLeft > 0 ? 0.14 : 0.03;
    this.fogLevel += (want - this.fogLevel) * Math.min(1, dt * k);
    if (this.ventOn) this.fogLevel = Math.max(0, this.fogLevel - dt * 0.12);
    this.filmTime = Math.max(0, this.filmTime - dt);
    if (this.fogLevel < 0.002 && this.mist < 0.002 && this.filmTime <= 0) { this.mist = 0; this.fogHinted = false; return; }
    if (this.filmTime > 0) this.paneDirty = true;
    let total = 0, count = 0;
    const grow = dt * 0.4, fade = dt * (this.ventOn ? 0.16 : 0.01);
    const lvl = this.fogLevel;
    for (const p of this.panes) {
      const f = p.fog, bias = p.bias, film = p.film;
      for (let i = 0; i < f.length; i++) {
        const t = lvl * bias[i] > 1 ? 1 : lvl * bias[i];
        const cur = f[i];
        if (cur < t) f[i] = cur + Math.min(t - cur, grow);
        else if (cur > t) f[i] = cur - Math.min(cur - t, fade * (0.6 + p.grain[i] * 0.8));
        if (film[i] > 0) film[i] = Math.max(0, film[i] - dt * 0.9);
        total += f[i]; count++;
      }
      if (lvl > 0.01 || this.ventOn) this.paneDirty = true;
    }
    this.mist = total / count;
    if (this.mist > 0.04) this.paneDirty = true;
    // sheen needs repainting while it fades
    if (this.wiperA > 0 || this.wipersOn) this.paneDirty = true;
    if (this.mist > 0.18 && !this.fogHinted) { this.fogHinted = true; this.onMist?.(); }
    if (this.mist < 0.02) this.fogHinted = false;
  }

  /** Base grime, then condensation and sheen, then the beads themselves. */
  private paint(p: Pane): void {
    const src = p.base.data, dst = p.out.data, f = p.fog, w = p.film, gr = p.grain;
    for (let i = 0, n = f.length; i < n; i++) {
      const o = i * 4;
      const fa = f[i] > 0.004 ? Math.min(1, f[i] * 0.74 * (0.86 + gr[i] * 0.28)) : 0;
      const wa = w[i] > 0.004 ? w[i] * 0.18 : 0;
      const a0 = src[o + 3] / 255;
      if (fa === 0 && wa === 0) { dst[o] = src[o]; dst[o + 1] = src[o + 1]; dst[o + 2] = src[o + 2]; dst[o + 3] = src[o + 3]; continue; }
      // fog (cold grey-white) over the grime, sheen on top of both
      let al = 1 - (1 - a0) * (1 - fa);
      let r = (src[o] * a0 * (1 - fa) + 206 * fa) / al, g = (src[o + 1] * a0 * (1 - fa) + 214 * fa) / al, b = (src[o + 2] * a0 * (1 - fa) + 218 * fa) / al;
      const al2 = 1 - (1 - al) * (1 - wa);
      r = (r * al * (1 - wa) + 236 * wa) / al2; g = (g * al * (1 - wa) + 242 * wa) / al2; b = (b * al * (1 - wa) + 246 * wa) / al2;
      al = al2;
      dst[o] = r; dst[o + 1] = g; dst[o + 2] = b; dst[o + 3] = al * 255;
    }
    p.ctx.putImageData(p.out, 0, 0);
    const c = p.ctx;
    for (const d of p.drops) {
      const a = Math.min(1, d.life * 1.5);
      const x = Math.round(d.x), y = Math.round(d.y);
      const rx = Math.max(0.6, d.r), ry = d.r * (d.r > 2.1 ? 1.25 : 1.05);
      const hy = Math.ceil(ry);
      // body: slightly darkened lens, so the drop reads against bright sky and dark road alike
      c.fillStyle = d.dirty ? `rgba(66,50,34,${0.78 * a})` : `rgba(52,62,68,${0.34 * a})`;
      for (let dy = -hy; dy <= hy; dy++) {
        const half = Math.floor(rx * Math.sqrt(Math.max(0, 1 - (dy / (ry + 0.4)) ** 2)) + 0.5);
        c.fillRect(x - half, y + dy, half * 2 + 1, 1);
      }
      // refracted sky: bright crescent on the upper-left, and a bright lower rim
      c.fillStyle = d.dirty ? `rgba(120,98,70,${0.5 * a})` : `rgba(232,238,242,${0.62 * a})`;
      c.fillRect(x - Math.floor(rx * 0.45), y - Math.floor(ry * 0.55), Math.max(1, Math.round(rx * 0.7)), Math.max(1, Math.round(ry * 0.45)));
      if (d.r > 1.3) {
        c.fillStyle = `rgba(210,218,224,${0.36 * a})`;
        c.fillRect(x - Math.floor(rx * 0.5), y + hy - 1, Math.max(1, Math.round(rx)), 1);
      }
    }
    if (p.cracks.length) {
      c.lineWidth = 1;
      // [x0, y0, x1, y1, strength]: strength fades the thin ends of a crack, 1 is the crushed white at the impact
      for (const [x0, y0, x1, y1, w = 1] of p.cracks) {
        c.strokeStyle = `rgba(24,28,32,${0.32 * w})`;
        c.beginPath(); c.moveTo(x0 + 1, y0 + 1); c.lineTo(x1 + 1, y1 + 1); c.stroke();
        c.strokeStyle = `rgba(226,234,238,${0.16 + 0.62 * w})`;
        c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
      }
    }
    p.tex.needsUpdate = true;
  }

  /**
   * A stone strike on laminated glass: a pit of crushed white at the impact, thin jagged radial cracks
   * that taper and fork, and chords joining neighbouring rays in rings (a spider web). `sev` 0…1 sets
   * how far it spreads; a hard crash adds a long split running out toward the edge.
   */
  crack(sev: number): void {
    const p = this.panes[Math.random() < 0.6 ? 0 : 1];
    const cx = PW * (0.2 + Math.random() * 0.6), cy = PH * (0.2 + Math.random() * 0.5);
    const out = p.cracks;
    const reach = 9 + sev * 46;
    // crushed glass at the impact
    const pit = 1.5 + sev * 3.5;
    for (let i = 0; i < 12 + sev * 22; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * Math.random() * pit;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      out.push([x, y, x + 1, y, 1], [x, y, x, y + (Math.random() < 0.5 ? 1 : 0), 0.8]);
    }
    // radial cracks: each walks outward in short wobbly steps, thinning as it goes
    const rays = 5 + Math.floor(sev * 5) + Math.floor(Math.random() * 3);
    const spokes: { a: number; pts: [number, number][] }[] = [];
    const walk = (x: number, y: number, a: number, len: number, w0: number, forks: number): [number, number][] => {
      const pts: [number, number][] = [[x, y]];
      let d = 0;
      while (d < len) {
        const step = 2 + Math.random() * 3.5;
        a += (Math.random() - 0.5) * 0.5;
        const nx = x + Math.cos(a) * step, ny = y + Math.sin(a) * step;
        d += step;
        out.push([x, y, nx, ny, w0 * (1 - 0.8 * (d / len))]);
        x = nx; y = ny; pts.push([x, y]);
        if (forks > 0 && d > len * 0.3 && d < len * 0.8 && Math.random() < 0.16) {
          walk(x, y, a + (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.4), len * (0.2 + Math.random() * 0.3), w0 * 0.6, forks - 1);
          forks--;
        }
      }
      return pts;
    };
    for (let i = 0; i < rays; i++) {
      const a = ((i + (Math.random() - 0.5) * 0.7) / rays) * Math.PI * 2;
      const len = reach * (0.35 + Math.random() * 0.75) * (Math.random() < 0.2 ? 1.5 : 1);
      spokes.push({ a, pts: walk(cx + Math.cos(a) * pit * 0.6, cy + Math.sin(a) * pit * 0.6, a, len, 1, 2) });
    }
    // rings: join the points of neighbouring rays at about the same distance from the impact
    spokes.sort((m, n) => m.a - n.a);
    const at = (pts: [number, number][], r: number): [number, number] | null => {
      for (const q of pts) if (Math.hypot(q[0] - cx, q[1] - cy) >= r) return q;
      return null;
    };
    const rings = sev < 0.25 ? 1 : sev < 0.6 ? 2 : 3;
    for (let k = 0; k < rings; k++) {
      const r = reach * (0.16 + k * 0.2) * (0.9 + Math.random() * 0.2);
      for (let i = 0; i < spokes.length; i++) {
        if (Math.random() < 0.22) continue;
        const A = at(spokes[i].pts, r), B = at(spokes[(i + 1) % spokes.length].pts, r * (0.92 + Math.random() * 0.16));
        if (!A || !B) continue;
        const mx = (A[0] + B[0]) / 2 + (Math.random() - 0.5) * 3, my = (A[1] + B[1]) / 2 + (Math.random() - 0.5) * 3;
        const w = 0.5 - k * 0.1;
        out.push([A[0], A[1], mx, my, w], [mx, my, B[0], B[1], w]);
      }
    }
    // a bad crash: one long split from the impact toward the nearest edge
    if (sev > 0.55) {
      const a = Math.random() * Math.PI * 2;
      walk(cx, cy, a, reach * (1.6 + Math.random()), 0.7, 1);
    }
    if (out.length > 900) out.splice(0, out.length - 900);
    this.paneDirty = true;
  }

  /** Fresh glass: crashes mended at a restart. */
  repair(): void {
    for (const p of this.panes) { p.cracks.length = 0; p.drops.length = 0; }
    this.paneDirty = true;
  }

  /** Mud or water thrown up onto the windscreen; `dirty` for mud, which is brown and wipes into smears. */
  splatter(amount: number, dirty: boolean): void {
    for (const p of this.panes) {
      const n = Math.floor(amount * (3 + Math.random() * 4));
      for (let i = 0; i < n && p.drops.length < 380; i++) {
        p.drops.push({ x: Math.random() * PW, y: PH * (0.45 + Math.random() * 0.55), r: 1.2 + Math.random() * (dirty ? 3 : 1.6), vx: 0, vy: 0, life: 1, dirty });
      }
    }
    this.paneDirty = true;
  }

  private readonly _e = new THREE.Vector3();
  private readonly _d = new THREE.Vector3();
  private readonly _w = new THREE.Vector3();

  /** Renders one mirror per frame, alternating, at a tiny resolution. */
  /**
   * The van's own body, for the door mirrors only: it lives on layer 1, which
   * the driver's camera doesn't render (its panels would cover the windows),
   * while the two door-mirror cameras do — so the blue flank shows in them.
   */
  attachExterior(body: THREE.Object3D): void {
    body.traverse((o) => o.layers.set(1));
    this.group.add(body);
    this.mirrors.forEach((m, i) => { if (i < 2) m.cam.layers.enable(1); });
  }

  renderMirrors(r: RetroRenderer, scene: THREE.Scene, frame: number): void {
    const m = this.mirrors[frame % this.mirrors.length];
    const glassVis = this.mirrors.map((x) => x.glass.visible);
    this.mirrors.forEach((x) => (x.glass.visible = false));
    this._d.copy(m.pos).sub(EYE).normalize();
    this._d.sub(this._w.copy(m.normal).multiplyScalar(2 * this._d.dot(m.normal)));
    m.cam.position.copy(m.pos).applyMatrix4(this.group.matrixWorld);
    this._e.copy(m.pos).add(this._d).applyMatrix4(this.group.matrixWorld);
    m.cam.up.set(0, 1, 0).transformDirection(this.group.matrixWorld);
    m.cam.lookAt(this._e);
    m.cam.updateMatrixWorld();
    r.renderTo(m.rt, scene, m.cam);
    this.mirrors.forEach((x, i) => (x.glass.visible = glassVis[i]));
  }
}
