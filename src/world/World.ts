import { RuralResidents } from './RuralResidents';
import { TownResidents } from './TownResidents';
import * as THREE from 'three';
import { Bucket, boxGeo, cellKey, crossQuads, planeGeo } from '../core/geom';
import { carvedWindowGlow, carvedWindowTexture } from '../core/carvedWindows';
import { clamp, fbm, lerp, mulberry32, noise2, rand, RNG, smoothstep } from '../core/math';
import {
  BLUE, blueSign, directionSign, FOLK_SCHEMES, folkGableTex, folkGateTex, folkWindowGlow, folkWindowTex, gasServiceSign, kmPost, paint, prioritySign, settlementSign, Textures, warningSign, woodDirectionSign, yieldSign,
} from '../core/textures';
import { Ground, Poi, Road, Surface } from './Ground';
import { homeForestWetAt } from './HomeForest';
import { hunterMire, hunterMireBanks, hunterMireSpan } from './HuntersMire';
import { shadeForestPuddles, shadeHuntersMire, shadeUrmanlyTerrain } from './ForestRoadMaterial';
import { addRuralTerrain } from './RuralTerrain';
import { shadeWoodlandCarriage, shadeWoodlandVerge } from './WoodlandMaterial';
import { kaiynlyVergeWeight, ruralTrackGroundWeight, woodlandEndFade, woodlandLine, woodlandRoadWeight, woodlandShoulderWidth, woodlandVergeWeight, woodlandWetness } from './WoodlandRoad';
import { type ApproachKind, STREET_DIVISIONS } from './UrmanlyStreet';
import {
  boardFence, busStop, church, Collider, fence, garages, yardEntrance, yardGate, haystack, izba, khrushchyovka, Place,
  pole, postOffice, shed, shop, signPost, streetLamp, waterTower, well, woodpile, bench, T, boxCollider,
} from './Props';
import { buildFarmyard, farmCowPlaces, farmyardFootprint } from './Farmyard';
import { rinatPalisade } from './RinatPalisade';
import { Railway, RailSound } from './Railway';
import { BILLBOARDS, billboard, billboardTex, cafe, chimney, crossingBooth, gaiPost, gasStation, grainElevator, pylon, stela, vendorStall } from './Roadside';
import { Traffic, TrafficSound } from './Traffic';
import { HorseTraffic } from './HorseTraffic';
import { buildVehicle, setVehicleLamps } from './Vehicles';
import { buildCar, getParkedSuv } from './Cars';
import { buildSemerka } from './Semerka';
import type { GaiPatrol } from './Police';
import { Officer } from './Officer';
import { Muha } from './Muha';
import { SawmillBlock } from './Sawmill';
import { snowCover, snowy } from './Snow';
import { makeMan, makePerson, Person } from './People';
import { Villagers } from './Villagers';
import { Animal, type AnimalKind, type AnimalOptions } from './Animals';
import { CowPats } from './CowPats';
import { barn, birdhouse, brickMansion, mansionGate, neighbourMotorcycle, neighbourCot, folkGate, folkHouse, FolkMats, hives, metalGate, mosque, munca, shadoof, spring, zirat } from './Urmanly';
import {
  bins, carpetRack, clothesLines, districtHospital, dominoTable, dovecote, houseOfCulture, kiosk, kvassBarrel, lenin, localAt, milkStand, noticeBoard, obelisk,
  panelLife, payphone, perchedPigeons, playground, porchBench, roadsideSale,
} from './Town';
import { Pigeons } from './Pigeons';
import { TownLaundry } from './TownLaundry';
import { buildTownRoadWear } from './TownRoadWear';
import { buildSoviet } from './Soviet';
import { PostOfficeInterior } from './PostOfficeInterior';
import { CARVED_STYLES, carvedWindowKey } from './CarvedHouse';
import { offsetTown, TOWN, townPavementContains, townPavementHeight, townPavements, townPlace, type TownPavement } from './TownLayout';

export class ColliderIndex {
  private cells = new Map<number, Collider[]>();
  private readonly cell = 20;
  /** Moving colliders (traffic, train, barrier booms), checked every query. */
  readonly dynamic: Collider[] = [];
  private key(ix: number, iz: number): number { return (ix + 5000) * 10000 + (iz + 5000); }
  add(c: Collider): void {
    const r = c.r, k = this.cell;
    for (let ix = Math.floor((c.x - r) / k); ix <= Math.floor((c.x + r) / k); ix++) {
      for (let iz = Math.floor((c.z - r) / k); iz <= Math.floor((c.z + r) / k); iz++) {
        const key = this.key(ix, iz);
        let l = this.cells.get(key);
        if (!l) { l = []; this.cells.set(key, l); }
        l.push(c);
      }
    }
  }
  query(x: number, z: number, r: number): Collider[] {
    const out = new Set<Collider>();
    const k = this.cell;
    for (let ix = Math.floor((x - r) / k); ix <= Math.floor((x + r) / k); ix++) {
      for (let iz = Math.floor((z - r) / k); iz <= Math.floor((z + r) / k); iz++) {
        const l = this.cells.get(this.key(ix, iz));
        if (l) for (const c of l) out.add(c);
      }
    }
    for (const c of this.dynamic) if (Math.abs(c.x - x) < r + c.r && Math.abs(c.z - z) < r + c.r) out.add(c);
    return [...out];
  }
}

export interface Stop {
  id: string;
  name: string;
  s: number;
  pos: THREE.Vector3;
  person: Person;
  speaker: string;
  line: string;
  cargo: string;
  done: boolean;
  /** For an addressee off the main road: the name on the board at the turn-off, and where it is. */
  turn?: { name: string; s: number };
  /** Out along the branch road straight on from the fork (Kainly, the pioneer camp). */
  branch?: boolean;
}

type TreeKind = 'birch' | 'spruce' | 'pine' | 'bush' | 'reeds';

const L = (map?: THREE.Texture | null, extra: THREE.MeshLambertMaterialParameters = {}) =>
  new THREE.MeshLambertMaterial({ map: map ?? null, vertexColors: true, ...extra });

export class World {
  readonly group = new THREE.Group();
  readonly colliders = new ColliderIndex();
  readonly stops: Stop[] = [];
  readonly people: Person[] = [];
  /** Timur's friend Maloy, hanging about by the shop with his VAZ-2107. */
  muha: Muha | null = null;
  /** Maloy's VAZ-2107 by the shop (Lysyi can take it), and where he stands by it. */
  muhaCar!: { group: THREE.Group; col: Collider };
  private muhaAt!: Place & { col: Collider };
  /** Hospital arrival point and interior anchor. No permanent character at the door. */
  hospital!: { pos: THREE.Vector3; interior: Place };
  private readonly receptionLight = new THREE.PointLight('#ffd4a4', 0, 17, 2);
  /** Timur's family home on the edge of Klyuchevsk: where the prologue's drive ends, өләсәй at the gate. */
  home!: { pos: THREE.Vector3; person: Person; s: number; grandpa?: Person };
  /** The cars and men across the forest road by the sawmill, out on the day of Muha's second chapter. */
  readonly sawmill: SawmillBlock;
  /** Strolling roadside villagers (they react to the van). */
  villagers!: Villagers;
  readonly ruralResidents: RuralResidents;
  readonly townResidents: TownResidents;
  private garageCar!: Place;
  /** The player's horn is sounding (set by the game loop). */
  honk = false;
  private honkWas = false;
  private rainNow = 0;
  private darkNow = 0;
  /** Where a siren is, for villagers to turn and look (set by the game loop). */
  watch: { x: number; z: number } | null = null;
  /** Rain intensity for the villagers (set by the game loop). */
  setWeather(rain: number): void { this.rainNow = rain; }
  readonly cowSpots: THREE.Vector3[] = [];
  /** The summer fisherman on the jetty (off it while the lake is frozen: Countryside). */
  lakeFisher: Person | null = null;
  /** The benches by the gates in the villages (Countryside seats the old women on some). */
  readonly benches: Place[] = [];
  /** Centres of the walk-through openings in Sosnovka's street fences. */
  readonly sosGates: Place[] = [];
  laundry!: TownLaundry;
  /** The filling station's origin: a van parked in its pump bays is refuelled. */
  fuelBay: { x: number; z: number; rot: number } | null = null;
  readonly startPose: { x: number; z: number; yaw: number };
  /** The van's place in the family's yard, where the mornings start. */
  homePose!: { x: number; z: number; yaw: number };
  /** The van's place before the grandfather's garage, as Vehicle has a pose (the cab facing −Z): the evening repair is filmed there. */
  garageFront = { x: 0, z: 0, yaw: 0 };
  /** The post office door, where the morning's route sheet is had. The forecourt in front is where the van parks. */
  postDoor!: THREE.Vector3;
  /** Small cutscene room, spatially inside the actual post office; its window sees this world. */
  postInterior!: PostOfficeInterior;
  /**
   * Zinaida on the porch. Hidden from onboarding onward (`setAway`); a mission that wants her
   * at the door calls `setAway(postmaster, false)`. She stands clear of the parking bays.
   */
  postmaster!: Person;
  /** The grandfather on the post office porch, seen off to the Ufa bus the first morning (away the rest of the time). */
  postGrandpa!: Person;
  /**
   * Seats somebody always sits on while the benches are out (Countryside seats them): the old women
   * at the panel blocks' entrances, the domino players, the seed seller, the roadside sellers.
   */
  readonly townSeats: { at: Place; who: 'babka' | 'man' }[] = [];
  /** Roadside sellers placed so far, and their cardboard sign's material. */
  private sellers = 0;
  private saleSign: string | null = null;
  /** The dovecote's flock over the garages in Klyuchevsk. */
  private pigeons: Pigeons | null = null;
  /** The kvass barrel by the street in summer, and its collider (lifted out of the way the rest of the year). */
  private kvass: THREE.Group | null = null;
  private kvassCol: Collider | null = null;
  private kvassAt = { x: 0, z: 0 };
  /** Figures drawn only nearer than this (the town's sitters and loiterers: a few pixels past it anyway). */
  private readonly cullAt = new Map<Person, number>();
  /** Time owed to figures animated at a lower rate far off. */
  private readonly lazyT = new Map<Person, number>();
  /** Draw this figure only within `r` metres (ambient people: they cost a skinned mesh each). */
  nearOnly(p: Person, r = AMBIENT_FAR): void { this.cullAt.set(p, r); }
  private mats: Record<string, THREE.Material> = {};
  /** Urmanly's paint schemes as material keys: gates, carved windows (lit at night), sun gables. */
  private folk: FolkMats[] = [];
  private wetMats: THREE.MeshLambertMaterial[] = [];
  private litMats: { m: THREE.MeshLambertMaterial; k: number }[] = [];
  private puddleMat: THREE.MeshBasicMaterial;
  private puddles!: THREE.Mesh;
  private readonly puddleRise = { value: 0 };
  private waterMat: THREE.MeshLambertMaterial;
  private waterTex: THREE.Texture;
  /** Tree instances by kind and ground cell (one instanced mesh each, so far cells are culled). */
  private trees = new Map<string, { kind: TreeKind; m: THREE.Matrix4[]; c: THREE.Color[] }>();
  private birchMat: THREE.MeshLambertMaterial | null = null;
  private bushMat: THREE.MeshLambertMaterial | null = null;
  private exclusions: { x: number; z: number; r: number }[] = [];
  private townPaving!: ReturnType<typeof townPavements>;
  private townSupport?: Map<string, THREE.Triangle[]>;
  /** Stretches of road lined with private houses (villages, hamlets, town outskirts). */
  readonly hamlets: [number, number][] = [];
  /** Farm animals, dogs and geese. */
  readonly fauna: Animal[] = [];
  private readonly cowPats: CowPats;
  private readonly patSurfacePositions = new Map<string, Float32Array[]>();
  private readonly patSurfaceCells = new Map<string, number[]>();
  private readonly patTerrain = { height: 0 };
  private dogCount = 0;
  private cowsSpawned = 0;
  private gooseCallT = 0;
  private grazing = true;
  /** Set by the game: animal hit / dog barking / road events worth a line on screen. */
  onAnimalHit?: (kind: AnimalKind, speed: number) => void;
  onBark?: () => void;
  onGooseCall?: (distance: number) => void;
  onEvent?: (text: string) => void;
  private events: RoadEvent[] = [];
  private signCount = 0;
  readonly farRing: THREE.Mesh;
  readonly farRidge: THREE.Mesh;
  readonly rail: Railway;
  readonly traffic: Traffic;
  readonly horseTraffic: HorseTraffic;
  private smoke: { sprite: THREE.Sprite; age: number; life: number }[] = [];
  private smokeSrc = new THREE.Vector3();
  /** Family and the postmistress: they wave the van by, once each time it comes near. */
  private readonly greeters: Person[] = [];
  private readonly greeted = new Set<Person>();
  /** Figures a scene has taken out of the world for now (the grandfather in the cab in the prologue). */
  private readonly away = new Set<Person>();
  /** Take a figure out of the world for a while, or put it back. */
  setAway(p: Person, on: boolean): void {
    if (p.human.body === 'rashit') p.resetRoadsidePose();
    if (on) { this.away.add(p); p.group.visible = false; this.culled.delete(p); } else if (this.away.delete(p)) p.group.visible = true;
  }
  isAway(p: Person): boolean { return this.away.has(p); }
  /** Figures hidden for being too far away (see update). */
  private readonly culled = new Set<Person>();
  /** Patrol car and inspector at the GAI post, driven by Police. */
  gai!: GaiPatrol;

  constructor(readonly ground: Ground, private T: Textures) {
    this.cowPats = new CowPats((x, z) => this.surfaceHeightAt(x, z));
    this.group.add(this.cowPats.group);
    this.makeMaterials();
    // translucent: the dark mud floor shows through a dull sky reflection
    this.puddleMat = new THREE.MeshBasicMaterial({ color: 0x8a949a, side: THREE.DoubleSide, transparent: true, opacity: 0.62, depthWrite: false });
    shadeForestPuddles(this.puddleMat, this.puddleRise);
    this.waterTex = T.water.clone();
    this.waterTex.needsUpdate = true;
    this.waterTex.repeat.set(2, 1);
    this.waterMat = new THREE.MeshLambertMaterial({ map: this.waterTex, color: 0x8fa0a8, emissive: 0x1a2428 });
    snowy(this.waterMat, 'ice');

    const parking = townPlace(ground.main, TOWN.post.parkingS, TOWN.post.parkingLat);
    this.startPose = { x: parking.x, z: parking.z, yaw: parking.rot + Math.PI };

    const b = new Bucket(PROP_CELL);
    const m = ground.marks;
    // known up front: terrain colouring and tree layout keep these yards clear
    const villages: [number, number, number | null, number[], 'cafe'?][] = [
      [m.sosStart, m.sosEnd, m.sosStop, [-1, 1]],
      [m.zarStart, m.zarEnd, m.zarStop, [-1, 1]],
      // private houses behind the town limit, a hamlet before the fork,
      // a farmstead on the gravel and a few yards in the river meadows
      [m.town + 28, m.town + 300, null, [-1, 1]],
      [m.junction - 300, m.junction - 95, null, [-1], 'cafe'],
      [m.junction + 330, m.junction + 420, null, [1]],
      [m.bridge + 205, m.bridge + 330, null, [1]],
    ];
    for (const v of villages) this.hamlets.push([v[0], v[1]]);
    // single-track railway crossing the asphalt a little past the GAI post
    this.rail = new Railway(ground);
    ground.railSupportAt = (x, z, terrainY, groundY, onLane) => this.rail.supportAt(x, z, terrainY, groundY, onLane);
    this.planStation();
    this.planHome();
    this.planTown();
    this.buildRiver(b);
    this.buildTown(b, mulberry32(1997));
    buildTownRoadWear(b, ground);
    // Original world generator state after building Klyuchevsk. Village addresses in saved games
    // must stay in place when the number of trees or props inside the town changes.
    let r = mulberry32(3301300635);
    for (const [from, to, stop, sides, style] of villages) this.buildVillage(b, r, from, to, stop, sides, ground.main, style);
    this.buildStops(b);
    this.buildHome(b, r);
    ground.urmanlyStreet.bake();
    this.buildRoads();
    this.buildTerrain();
    const railCols: Collider[] = [];
    this.buildRailStatic(b, railCols);
    railCols.forEach((c) => this.colliders.add(c));
    this.group.add(this.rail.group);
    this.buildRoadside(b, r);
    this.buildLandmarks(b, r);
    this.buildPOIs(b, r);
    // Keep the established sawmill and branch villages independent of farm decoration.
    r = mulberry32(1824250162);
    this.buildSawmill(b, r);
    this.buildBranch(b, r);
    this.buildFieldRoadScenery(b);
    this.buildEvents(r);
    this.buildVillagers(r);
    this.buildPoles(b, r);
    this.buildSigns(b);
    this.buildVegetation(r);
    // Saplings on the inside of the forest bend screen its exit from the driver's seat.
    const saplings = mulberry32(458);
    for (const [station, lateral, height] of [[270, 7, 6], [277, 6.1, 5], [282, 6.5, 8], [288, 6, 4], [297, 7.5, 6], [305, 7, 7], [314, 8, 5], [321, 8.5, 4]]) {
      const f = ground.homeRoad.frame(station);
      this.addTree(height < 6 ? 'bush' : 'birch', f.x + lateral * f.rx, f.z + lateral * f.rz, height, saplings);
    }
    this.buildFauna(r);
    this.group.add(b.build(this.mats, 'static'));

    // the horizon: the Ural foothills round the map, a nearer wooded ridge and a paler one behind it
    // (the real hills in the terrain stand in front of both)
    const ring = (r: number, h: number, tex: THREE.Texture, rep: number, order: number) => {
      tex.wrapS = THREE.RepeatWrapping;
      tex.repeat.set(rep, 1);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 64, 1, true), new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, side: THREE.BackSide, fog: false, color: 0x55604a }));
      mesh.renderOrder = order;
      this.group.add(mesh);
      return mesh;
    };
    this.farRidge = ring(605, RIDGE_H, T.farRidge, 4, -6);
    this.farRing = ring(560, RING_H, T.farHills, 6, -5);

    for (const c of this.rail.dynamicColliders()) this.colliders.dynamic.push(c);
    const spray = paint(16, 16, (c) => {
      const gr = c.createRadialGradient(8, 8, 0, 8, 8, 8);
      gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = gr; c.fillRect(0, 0, 16, 16);
    }, { repeat: false });
    this.traffic = new Traffic(ground, this.rail, this.colliders.dynamic, spray);
    this.group.add(this.traffic.group);
    // At road junctions the topmost strip can differ from the wheel model's nearest road.
    this.horseTraffic = new HorseTraffic(ground, this.colliders.dynamic, this.traffic.actors,
      (x, z) => this.surfaceHeightAt(x, z));
    this.group.add(this.horseTraffic.group);
    this.sawmill = new SawmillBlock(ground, m.sawmill, this.people, this.colliders.dynamic, this.traffic);
    this.group.add(this.sawmill.group);
    this.ruralResidents = new RuralResidents(this);
    this.townResidents = new TownResidents(this, this.garageCar);
  }

  private makeMaterials(): void {
    const T = this.T;
    const lit = (map: THREE.Texture, glow: THREE.Texture | null, k: number, extra: THREE.MeshLambertMaterialParameters = {}) => {
      const m = L(map, { emissive: 0xffc27a, emissiveMap: glow, emissiveIntensity: 0, ...extra });
      this.litMats.push({ m, k });
      return m;
    };
    const wet = (m: THREE.MeshLambertMaterial) => { this.wetMats.push(m); return m; };
    const DS = THREE.DoubleSide;
    this.mats = {
      lapSiding: L(T.lapSiding), honeyLogs: L(T.honeyLogs),
      flat: L(), logs: L(T.logs), boards: L(T.boards), paintedBoards: L(T.paintedBoards), brickRed: L(T.brickRed), brickWhite: L(T.brickWhite),
      slate: L(T.slate, { side: DS }), metalRoof: L(T.metalRoof, { side: DS }), plaster: L(T.plaster), concrete: L(T.concrete),
      rust: L(T.rust, { side: DS }), hay: L(T.hay), planks: L(T.planks), woodEnds: L(T.woodEnds),
      picket: L(T.picket, { alphaTest: 0.5, side: DS }),
      winBlue: L(T.winBlue, { alphaTest: 0.5 }), winWhite: L(T.winWhite, { alphaTest: 0.5 }), winGreen: L(T.winGreen, { alphaTest: 0.5 }),
      winBlueLit: lit(T.winBlue, T.winGlow, 1.2, { alphaTest: 0.5 }), winWhiteLit: lit(T.winWhite, T.winGlow, 1.2, { alphaTest: 0.5 }),
      winGreenLit: lit(T.winGreen, T.winGlow, 1.2, { alphaTest: 0.5 }),
      facadeLit: lit(T.facade, T.facadeGlow, 1.1), pochta: lit(T.pochtaSign, T.pochtaSign, 0.5), shop: L(T.shopSign), door: L(T.door),
      mosaic: L(T.mosaic), garage: L(T.garageDoor), bigWin: L(T.bigWindow), bigWinLit: lit(T.bigWindow, T.bigWindow, 0.6),
      lamp: lit(T.plaster, null, 2.2),
      asphalt: wet(L(T.asphalt)), gravel: wet(L(T.gravel)), dirt: wet(L(T.dirt)), fieldDirt: wet(L(T.fieldDirt)), mud: wet(L(T.mud)), wood: wet(L(T.planks)),
      shoulder: wet(L(T.grass)), terrain: wet(L(T.grass)),
      urmanlyTerrain: wet(L(T.grass)), huntersDirt: wet(L(T.dirt)), huntersMud: wet(L(T.mud)),
    };
    const glow = folkWindowGlow();
    this.folk = FOLK_SCHEMES.map((sc, i) => {
      const k = `folk${i}`, win = folkWindowTex(sc, 310 + i);
      this.mats[`${k}Gate`] = L(folkGateTex(sc, 300 + i));
      this.mats[`${k}Win`] = L(win, { alphaTest: 0.5 });
      this.mats[`${k}WinLit`] = lit(win, glow, 1.2, { alphaTest: 0.5 });
      this.mats[`${k}Gable`] = L(folkGableTex(sc, 320 + i), { alphaTest: 0.5, side: DS });
      return { gate: `${k}Gate`, win: `${k}Win`, winLit: `${k}WinLit`, gable: `${k}Gable`, base: sc.base, trim: sc.trim };
    });
    const carvedGlow = carvedWindowGlow();
    const carvedCutout = { alphaTest: 0.5, side: DS };
    for (const style of CARVED_STYLES) {
      const map = carvedWindowTexture(style);
      this.mats[carvedWindowKey(style, false)] = L(map, carvedCutout);
      this.mats[carvedWindowKey(style, true)] = lit(map, carvedGlow, 1.2, carvedCutout);
    }
    // winter: whatever faces the sky can take the snow; the roads take it packed and grey
    const roads = new Set(['asphalt', 'gravel', 'dirt', 'fieldDirt', 'huntersDirt', 'huntersMud', 'mud', 'wood']);
    for (const [k, m] of Object.entries(this.mats)) snowy(m, roads.has(k) ? 'road' : 'ground');
    const fb = this.ground.fieldBelt;
    if (fb) {
      const gapUniform = Array.from({ length: 4 }, (_, i) => {
        const pair = fb.gaps[i];
        return pair ? new THREE.Vector2(pair[0], pair[1]) : new THREE.Vector2(2, 2);
      });
      const patchField = (mat: THREE.MeshLambertMaterial) => {
        const prev = mat.onBeforeCompile;
        mat.onBeforeCompile = (shader, renderer) => {
          prev?.call(mat, shader, renderer);
          shader.uniforms.uFieldPlough = { value: T.fieldPlough };
          shader.uniforms.uFieldWheat = { value: T.fieldWheat };
          shader.uniforms.uFieldStubble = { value: T.fieldStubble };
          shader.uniforms.uFieldMeadow = { value: T.fieldMeadow };
          shader.uniforms.uFieldCrop = this.fieldCrop;
          shader.uniforms.uFieldStubbleMix = this.fieldStubble;
          shader.uniforms.uFieldOrigin = { value: new THREE.Vector2(fb.ax, fb.az) };
          shader.uniforms.uFieldDir = { value: new THREE.Vector2(fb.dx, fb.dz) };
          shader.uniforms.uFieldNorm = { value: new THREE.Vector2(fb.nx, fb.nz) };
          shader.uniforms.uFieldLen = { value: fb.len };
          shader.uniforms.uFieldBelt = { value: new THREE.Vector2(fb.beltPerp, fb.beltHalfW) };
          shader.uniforms.uFieldGaps = { value: gapUniform };
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
              attribute vec2 fieldZone;
              varying vec2 vFieldZone;
              varying vec2 vFieldXZ;`)
            .replace('#include <uv_vertex>', `#include <uv_vertex>
              vFieldZone = fieldZone;
              vFieldXZ = position.xz;`);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
              uniform sampler2D uFieldPlough;
              uniform sampler2D uFieldWheat;
              uniform sampler2D uFieldStubble;
              uniform sampler2D uFieldMeadow;
              uniform float uFieldCrop;
              uniform float uFieldStubbleMix;
              uniform vec2 uFieldOrigin;
              uniform vec2 uFieldDir;
              uniform vec2 uFieldNorm;
              uniform float uFieldLen;
              uniform vec2 uFieldBelt;
              uniform vec2 uFieldGaps[4];
              varying vec2 vFieldZone;
              varying vec2 vFieldXZ;
              float fHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
              float fNoise(vec2 p) {
                vec2 i = floor(p), f = fract(p);
                f = f * f * (3.0 - 2.0 * f);
                return mix(mix(fHash(i), fHash(i + vec2(1.0, 0.0)), f.x), mix(fHash(i + vec2(0.0, 1.0)), fHash(i + vec2(1.0, 1.0)), f.x), f.y);
              }`)
            .replace('#include <color_fragment>', `#include <color_fragment>
              if (vFieldZone.x > 0.001) {
                vec2 fRel = vFieldXZ - uFieldOrigin;
                float fProj = dot(fRel, uFieldDir);
                float fPerp = dot(fRel, uFieldNorm);
                float fN1 = fNoise(vec2(fProj, fPerp) * 0.14);
                float fN2 = fNoise(vec2(fProj, fPerp) * 0.48);
                float fMacro = fNoise(vec2(fProj, fPerp) * 0.022);

                vec2 fUv = vec2(fProj / 14.0, fPerp / 14.0);
                vec3 ploughTex = texture2D(uFieldPlough, fUv).rgb;
                vec3 wheatData = texture2D(uFieldWheat, fUv).rgb;
                vec3 stubbleTex = texture2D(uFieldStubble, fUv).rgb;
                vec3 meadowTex = texture2D(uFieldMeadow, vec2(fProj / 12.0, fPerp / 12.0)).rgb;

                vec3 ploughCol = ploughTex * mix(vec3(0.90, 0.88, 0.85), vec3(1.10, 1.08, 1.04), fMacro);
                float wEdge = mix(0.76, 0.30, clamp(uFieldCrop, 0.0, 1.0));
                float wCover = smoothstep(wEdge - 0.16, wEdge + 0.14, wheatData.r) * smoothstep(0.0, 0.14, uFieldCrop);
                float wMature = smoothstep(0.32, 0.86, uFieldCrop);
                vec3 wDark = mix(vec3(0.065, 0.165, 0.022), vec3(0.032, 0.110, 0.015), wMature);
                vec3 wBright = mix(vec3(0.145, 0.285, 0.040), vec3(0.088, 0.220, 0.028), wMature);
                vec3 wheatCol = mix(wDark, wBright, wheatData.g);
                wheatCol *= mix(vec3(0.90, 0.94, 0.88), vec3(1.08, 1.06, 0.96), wheatData.b * 0.55 + fMacro * 0.45);
                float interRowShadow = mix(1.0, 0.66, uFieldCrop * (1.0 - wCover));
                vec3 springFieldCol = mix(ploughCol * interRowShadow, wheatCol, wCover);
                vec3 stubbleCol = stubbleTex * mix(vec3(0.92, 0.89, 0.83), vec3(1.06, 1.04, 0.96), fMacro);
                vec3 cropCol = mix(springFieldCol, stubbleCol, clamp(uFieldStubbleMix, 0.0, 1.0));
                vec3 meadowCol = meadowTex * mix(vec3(0.90, 0.94, 0.88), vec3(1.06, 1.08, 0.98), fMacro);

                float meadowMix = smoothstep(uFieldBelt.x - 1.5, uFieldBelt.x + 2.6, fPerp + (fN1 - 0.5) * 3.6 + (fN2 - 0.5) * 1.3);
                float uBelt = clamp(fProj / uFieldLen, 0.0, 1.0);
                float gapOpen = 0.0;
                float gapJit = (fN1 - 0.5) * 0.008;
                for (int gi = 0; gi < 4; gi++) {
                  vec2 gp = uFieldGaps[gi];
                  gapOpen = max(gapOpen, smoothstep(gp.x - 0.01 + gapJit, gp.x + 0.006 + gapJit, uBelt) * (1.0 - smoothstep(gp.y - 0.006 + gapJit, gp.y + 0.01 + gapJit, uBelt)));
                }
                float beltSpan = smoothstep(-6.0, 10.0, fProj) * (1.0 - smoothstep(uFieldLen - 10.0, uFieldLen + 6.0, fProj)) * (1.0 - gapOpen);

                float underBelt = beltSpan * smoothstep(uFieldBelt.x - uFieldBelt.y - 1.8, uFieldBelt.x - uFieldBelt.y + 1.4, fPerp + (fN1 - 0.5) * 2.0)
                  * (1.0 - smoothstep(uFieldBelt.x + uFieldBelt.y - 0.8, uFieldBelt.x + uFieldBelt.y + 2.4, fPerp + (fN1 - 0.5) * 2.4));
                float shBand = smoothstep(uFieldBelt.x - uFieldBelt.y - 2.2, uFieldBelt.x - uFieldBelt.y + 2.0, fPerp + (fN1 - 0.5) * 2.4)
                  * (1.0 - smoothstep(uFieldBelt.x + uFieldBelt.y + 0.4, uFieldBelt.x + uFieldBelt.y + 5.8, fPerp + (fN1 - 0.5) * 2.8));
                float beltShadow = beltSpan * shBand * (0.50 - 0.18 * fN2);

                vec3 fieldBase = mix(cropCol, meadowCol, meadowMix);
                fieldBase = mix(fieldBase, meadowCol * 0.78, underBelt * 0.85);
                fieldBase *= (1.0 - beltShadow);

                vec3 grassMap = diffuse;
                #ifdef USE_MAP
                  grassMap *= texture2D(map, vFieldXZ / 6.0).rgb;
                #endif
                vec3 vergeCol = grassMap * vec3(0.74 + (fN2 - 0.5) * 0.14, 0.72 + (fN2 - 0.5) * 0.12, 0.50);
                float vergeLimit = 4.2 + (fN1 - 0.5) * 2.6 + (fN2 - 0.5) * 1.4;
                float vergeMask = 1.0 - smoothstep(vergeLimit - 1.4, vergeLimit + 0.9, vFieldZone.y);

                vec3 fieldFinal = mix(diffuse * fieldBase, vergeCol, vergeMask);
                diffuseColor.rgb = mix(diffuseColor.rgb, fieldFinal, vFieldZone.x);
              }`);
        };
        mat.customProgramCacheKey = () => 'field-road-and-snow';
      };
      patchField(this.mats.terrain as THREE.MeshLambertMaterial);
      patchField(this.mats.shoulder as THREE.MeshLambertMaterial);
    }
    shadeUrmanlyTerrain(this.mats.urmanlyTerrain as THREE.MeshLambertMaterial, T, this.ground.homeMarks.village);
    shadeHuntersMire(this.mats.huntersDirt as THREE.MeshLambertMaterial);
    shadeHuntersMire(this.mats.huntersMud as THREE.MeshLambertMaterial);
    this.woodlandGrass.value = T.grass;
    shadeWoodlandCarriage(this.mats.dirt as THREE.MeshLambertMaterial, T, this.woodlandGrass);
    shadeWoodlandCarriage(this.mats.mud as THREE.MeshLambertMaterial, T, this.woodlandGrass);
    shadeWoodlandCarriage(this.mats.fieldDirt as THREE.MeshLambertMaterial, T, this.woodlandGrass);
    const shoulder = this.mats.shoulder as THREE.MeshLambertMaterial;
    shoulder.polygonOffset = true;
    shoulder.polygonOffsetFactor = -1;
    shoulder.polygonOffsetUnits = -1;
    shadeWoodlandVerge(shoulder, T, this.woodlandGrass);
  }

  private signMat(tex: THREE.Texture): string {
    const key = `sign${this.signCount++}`;
    this.mats[key] = L(tex, { alphaTest: 0.5 });
    return key;
  }

  // ------------------------------------------------------------ roads

  private fieldMaskAt(x: number, z: number): number {
    const fb = this.ground.fieldBelt;
    if (!fb) return 0;
    const proj = (x - fb.ax) * fb.dx + (z - fb.az) * fb.dz;
    const perp = (x - fb.ax) * fb.nx + (z - fb.az) * fb.nz;
    if (proj <= -30 || proj >= fb.len + 30 || perp <= -195 || perp >= 215) return 0;
    return smoothstep(-30, 14, proj) * (1 - smoothstep(fb.len - 14, fb.len + 30, proj))
      * smoothstep(-195, -155, perp) * (1 - smoothstep(170, 215, perp));
  }

  private buildRoads(): void {
    const tile: Record<Surface | 'fieldDirt' | 'huntersDirt' | 'huntersMud', number> = {
      asphalt: 8, gravel: 4, dirt: 4, fieldDirt: 24, huntersDirt: 4, huntersMud: 4, mud: 4, wood: 2, grass: 4, water: 4,
    };
    // A fixed column layout across surface boundaries keeps the strip watertight.
    const latCols = Array.from({ length: 21 }, (_, i) => -1 + i * 0.1);
    const buf: Record<string, { p: number[]; u: number[]; c: number[]; fz?: number[]; hunter?: number[]; wood?: number[]; meta?: number[]; tint?: number[]; rural?: number[] }> = {};
    const get = (k: string) => (buf[k] ??= { p: [], u: [], c: [] });
    const g = this.ground;
    // Three long puddles in the seeded floodplain, starting with the one ahead of the test spawn.
    const bypassPuddles = [26, 142, 254].flatMap(offset =>
      g.main.puddles.filter(p => Math.abs(p.s - g.marks.mud - offset) < 2));
    const tint = new THREE.Color();
    const junctions = g.sideRoads.flatMap(road => [road.samples[0], road.samples[road.samples.length - 1]])
      .map(point => ({ point, s: g.main.nearestS(point.x, point.z) }))
      .filter(({ point, s }) => {
        const f = g.main.frame(s);
        return Math.hypot(f.x - point.x, f.z - point.z) < 10;
      }).map(({ s }) => s);
    for (const road of g.roads) {
      const isFieldLink = road === g.fieldRoad;
      const home = road === g.homeRoad;
      const hunters = road.id === 'hunters-track';
      const salt = this.roadSalt(road.id);
      const mergesWithRuts = (s: number) =>
        (road.id === 'apiary' && s < 23) || (road.id === 'mud-bypass' && road.length - s < 23);
      // Only the paved and gravel entrance remains a strip. The forest lane is part of the terrain.
      const end = home ? 45 : road.length;
      // rows every 2 m, every metre where the relief is rough enough to need it
      const ss: number[] = [];
      for (let s = 0; s < end; ) {
        ss.push(s);
        const surf = road.zoneAt(s).surface;
        const f = road.frame(s);
        const spacing = mergesWithRuts(s) ? 0.25 : this.rail.dist(f.x, f.z) < 10 ? 0.5 : surf === 'dirt' || surf === 'mud' ? 1 : 2;
        if (hunters && s >= 169 && s < 233) ss.push(s + spacing / 3, s + 2 * spacing / 3);
        s += spacing;
      }
      ss.push(end);
      const rows = ss.map((s) => {
        const p = road.frame(s);
        const zone = road.zoneAt(home ? Math.min(s, 44.999) : s);
        const half = zone.width / 2;
        const rx = p.rx, rz = p.rz;
        const tuck = isFieldLink ? 1 - smoothstep(1.6, 3.8, s) * smoothstep(1.6, 3.8, end - s) : 0;
        const off = road !== g.main ? -0.015 - 0.008 * tuck : 0;
        const offroad = zone.surface === 'dirt' || zone.surface === 'mud';
        const isFieldDirt = isFieldLink && offroad && zone.tag === 'fields';
        const lift = 0.03 * (1 - (hunters ? hunterMireSpan(s) : 0))
          - (home ? 0.026 * smoothstep(42, end, s) : 0);
        const woodW = woodlandRoadWeight(road, s);
        const rural = ruralTrackGroundWeight(road, s);
        const weight = Math.max(woodW, rural);
        const ruralOnly = clamp(rural * (1 - woodW), 0, 1);
        const gravelVerge = kaiynlyVergeWeight(road, s);
        const bypass = road === g.main && zone.tag === 'mud'
          ? bypassPuddles.find(p => Math.abs(s - p.s) < p.r * (p.len ?? 1) + 7.5)
          : undefined;
        const poolDistance = bypass ? Math.abs(s - bypass.s) - bypass.r * (bypass.len ?? 1) : 0;
        const bypassWear = bypass ? 1 - smoothstep(0.15, 7.5, poolDistance) : 0;
        const bypassOffset = bypass ? -Math.sign(bypass.lat) * 1.45 * (1 - smoothstep(-0.6, 7.5, poolDistance)) : 0;
        const fade = woodlandEndFade(road, s);
        const line = woodlandLine(road, s);
        const verge = this.vergeOn(road, s, zone);
        const mireKeep = hunters && weight < 0.35 && s > 168 && s < 234;
        const profile = !mireKeep && zone.surface !== 'wood'
          && (weight > 0.02 || woodlandVergeWeight(road, s) > 0.02 || (hunters && fade < 0.999));
        const junction = offroad && road !== g.homeRoad && (road === g.main
          ? junctions.some(station => Math.abs(station - s) < 21)
          : s < 21 || end - s < 21);
        const lats = latCols.map((u) => u * half);
        const pts = lats.map((lat) => {
          let x = p.x + rx * lat, z = p.z + rz * lat;
          if (hunters && fade < 0.85) {
            const along = (noise2(s * 0.16, lat * 0.37, 88) - 0.5) * 5.2 + (noise2(s * 0.05, Math.sign(lat) || 1, 91) - 0.5) * 2.4;
            const jag = (1 - fade) * along * smoothstep(0.2, 1.2, Math.abs(lat));
            x += p.tx * jag;
            z += p.tz * jag;
          }
          const yBase = profile
            ? g.woodlandRoadHeight(road, s, lat, zone) + 0.012 * fade
            : p.y + road.detail(s, lat, zone) + lift + off;
          const trackY = hunters && fade < 0.85 ? Math.max(yBase, g.terrainAt(x, z) + 0.007) : yBase;
          const top = junction ? g.height(x, z) + (road === g.main ? 0.018 : 0.008) : trackY;
          return [x, this.rail.crossingRoadHeight(x, z, top), z];
        });
        // Darker wheel ruts on the original strips, with separate coloration for cultivated ground.
        const shade = 0.9 + noise2(s * 0.04, 1, 12) * 0.16;
        const cols: [number, number, number][] = latCols.map((u, j) => {
          const lat = lats[j];
          const a = Math.abs(lat);
          if (isFieldDirt) {
            const wx = pts[j][0], wz = pts[j][2];
            const patch = fbm(wx * 0.032, wz * 0.032, 3, 501);
            const dark = smoothstep(0.56, 0.78, patch) * 0.28;
            const micro = (noise2(s * 0.09, u * 4.5, 502) - 0.5) * 0.1;
            const trackBright = Math.exp(-(((a - 0.72) / 0.3) ** 2)) * 0.05;
            const base = clamp((0.97 + micro + trackBright) * (1 - dark), 0.64, 1.08);
            const warm = (noise2(wx * 0.022, wz * 0.022, 503) - 0.5) * 0.06;
            return [clamp(base * (1 + warm), 0.6, 1.1), base, clamp(base * (1 - warm * 0.8), 0.6, 1.1)];
          }
          const baseRut = offroad ? Math.exp(-(((a - 0.72) / 0.26) ** 2)) * 0.28 : zone.surface === 'gravel' ? Math.exp(-(((a - 0.72) / 0.3) ** 2)) * 0.1 : 0;
          const pv = shade * (1 - baseRut);
          return [pv, pv, pv];
        });
        const mire = hunters && s > 170 && s < 232 ? lats.map((lat) => hunterMire(s, lat)) : undefined;
        return { pts, cols, lats, mire, half, s, weight, ruralOnly, gravelVerge, bypassWear, bypassOffset, fade, line, verge, profile, isFieldDirt, frame: p, zone, junction };
      });
      for (let i = 0; i < rows.length - 1; i++) {
        const A = rows[i], B = rows[i + 1];
        if (A.fade === 0 && B.fade === 0) continue;
        const midS = (A.s + B.s) / 2;
        const zone = road.zoneAt(midS);
        const surf = road.surfaceAt(midS, zone);
        const mire = hunters && A.s < 232 && B.s > 170 && woodlandRoadWeight(road, midS) < 0.35;
        const matKey = mire
          ? (surf === 'mud' ? 'huntersMud' : 'huntersDirt')
          : isFieldLink && surf === 'dirt' && zone.tag === 'fields' ? 'fieldDirt' : surf;
        const tl = tile[matKey];
        const merge = mergesWithRuts(midS);
        // The through lane owns its ruts where a side track fans into it.
        const coveredByMain = (a: number[], b: number[]) => {
          const hit = g.nearestRoad((a[0] + b[0]) * 0.5, (a[2] + b[2]) * 0.5, 8, g.main);
          return hit && Math.abs(hit.lat) < g.main.zoneAt(hit.s).width / 2 - 0.25;
        };
        const woodMat = matKey === 'dirt' || matKey === 'mud' || matKey === 'fieldDirt';
        // Split by area so the stretches behind the van and past the fog are culled.
        const mid = A.pts[latCols.length >> 1];
        const cell = cellKey(mid[0], mid[2], CELL);
        const dst = get(`${matKey}@${cell}`);
        if (mire) dst.hunter ??= [];
        if (woodMat) { dst.wood ??= []; dst.meta ??= []; dst.tint ??= []; dst.rural ??= []; }
        const tinted = woodMat && (A.weight > 0.02 || B.weight > 0.02 || (hunters && (A.fade < 0.999 || B.fade < 0.999)));
        for (let j = 0; j < latCols.length - 1; j++) {
          if (merge && coveredByMain(A.pts[j], B.pts[j + 1])) continue;
          for (const [row, col] of [[A, j], [A, j + 1], [B, j], [A, j + 1], [B, j + 1], [B, j]] as const) {
            dst.p.push(...row.pts[col]);
            dst.u.push((latCols[col] + 1) * 0.5, row.s / tl);
            dst.c.push(...row.cols[col]);
            if (dst.hunter) dst.hunter.push(row.s, row.lats[col], row.mire?.[col] ?? 0);
            if (!woodMat) continue;
            const lat = row.lats[col];
            const earthMix = row.weight > 0.02 || (hunters && row.fade < 0.999)
              ? clamp(Math.max(row.weight, hunters ? 1 - row.fade : 0), 0, 1) : 0;
            const beyond = Math.max(0, Math.abs(lat) - row.half);
            const physical = woodlandShoulderWidth(road, row.s, lat < 0 ? -1 : 1);
            let edge = beyond > 0
              ? clamp(beyond / Math.max(physical * 0.72, 0.8), 0, 1)
              : clamp((Math.abs(lat - row.line) - 0.95) / Math.max(row.half - 0.95, 0.4), 0, 0.55);
            if (hunters && row.fade < 1) {
              const wheelWear = 1 - smoothstep(0.13, 0.40, Math.abs(Math.abs(lat - row.line) - 0.74));
              const fadeLimit = lerp(0.67, lat < row.line ? 0.12 : 0.28, wheelWear);
              edge = lerp(1, edge, smoothstep(0.005, fadeLimit, row.fade));
            }
            const furrow = Math.exp(-(((Math.abs(lat) - 0.72) / 0.32) ** 2));
            const mudWet = row.zone.surface === 'mud' ? 0.64 : 0.24;
            const wet = Math.max(woodlandWetness(road, row.s, lat), furrow * mudWet * row.ruralOnly);
            dst.wood!.push(lat - row.line, wet, edge, row.s);
            dst.meta!.push(earthMix, salt, row.ruralOnly);
            dst.rural!.push(Math.abs(lat) - row.half, row.bypassOffset, row.bypassWear);
            if (tinted) {
              const pt = row.pts[col];
              this.terrainColorAt(pt[0], pt[2], g.terrainAt(pt[0], pt[2]), tint);
              dst.tint!.push(tint.r, tint.g, tint.b);
            } else dst.tint!.push(1, 1, 1);
          }
        }
        if (zone.surface === 'wood') continue;
        if (isFieldLink && (A.s < 3.5 || B.s > end - 3.5)) continue;
        const sh = get(`shoulder@${cell}`);
        sh.fz ??= []; sh.wood ??= []; sh.meta ??= []; sh.tint ??= []; sh.rural ??= [];
        const kaiSpan = Math.max(A.gravelVerge, B.gravelVerge);
        const shoulderSteps = merge ? 16 : kaiSpan > 0 ? 8 : 4;
        const shoulder = (row: typeof A, side: -1 | 1) => {
          const edgePt = side < 0 ? row.pts[0] : row.pts[row.pts.length - 1];
          const legacyWidth = row.isFieldDirt ? 2.6 + (noise2(row.s * 0.065, side + 4, 507) - 0.5) * 1.3 : 2.6;
          const physical = woodlandShoulderWidth(road, row.s, side);
          const kai = row.gravelVerge;
          const vergeMix = Math.max(woodlandVergeWeight(road, row.s), row.weight);
          const ragged = (0.15 + Math.max(0, noise2(row.s * 0.087, side * 3.1, 510)) * 2.3
            + (noise2(row.s * 0.19, side * 8.2, 524) - 0.45) * 1.4) * (row.verge ? vergeMix : 0);
          // Cover at least the physical grade. Extra width differs by side and wanders along the street.
          const swell = smoothstep(0.34, 0.88, noise2(row.s * 0.046, side * 4.2, 640)) * (side < 0 ? 1.85 : 1.05)
            + Math.max(0, noise2(row.s * 0.128, side * 9.1, 658) - 0.42) * (side < 0 ? 1.15 : 1.7);
          const kaiWidth = physical + swell;
          const width = row.verge ? Math.max(0.3, (physical + ragged) * row.fade)
            : kai > 0 ? lerp(legacyWidth, kaiWidth, kai) : legacyWidth;
          const samples: { pt: number[]; lat: number }[] = [{ pt: edgePt, lat: side * row.half }];
          const ox = row.frame.x + row.frame.rx * side * (row.half + width);
          const oz = row.frame.z + row.frame.rz * side * (row.half + width);
          const outerY = g.terrainAt(ox, oz) - 0.04;
          for (let k = 1; k <= shoulderSteps; k++) {
            const t = k / shoulderSteps;
            const lat = side * (row.half + width * t);
            let x = row.frame.x + row.frame.rx * lat, z = row.frame.z + row.frame.rz * lat, y: number;
            if (!row.verge) {
              x = lerp(edgePt[0], ox, t);
              z = lerp(edgePt[2], oz, t);
              // Kainly: the kerb vertex stays the carriage edge; the bank follows the physical grade.
              y = kai > 0
                ? (k === shoulderSteps ? g.terrainAt(x, z) : g.height(x, z))
                : lerp(edgePt[1], outerY, t);
            } else {
              if (hunters && row.fade < 0.85) {
                const jag = (1 - row.fade) * ((noise2(row.s * 0.2, side * 5, 80) - 0.5) * 6 + (noise2(lat * 0.4, row.s * 0.05, 90) - 0.5) * 2);
                x += row.frame.tx * jag;
                z += row.frame.tz * jag;
              }
              y = this.rail.crossingRoadHeight(x, z, g.woodlandRoadHeight(road, row.s, lat, row.zone) + 0.012 * (1 - t) * row.fade + 0.005);
            }
            if (row.junction) y = g.height(x, z) + (road === g.main ? 0.008 : 0.003);
            samples.push({ pt: [x, y, z], lat });
          }
          return samples;
        };
        const pushSh = (sample: { pt: number[]; lat: number }, row: typeof A, u: number) => {
          const { pt, lat } = sample;
          const kai = row.gravelVerge;
          sh.p.push(pt[0], pt[1], pt[2]);
          if (row.verge || kai > 0) sh.u.push(pt[0] / 6, pt[2] / 6);
          else sh.u.push(u, row.s / 4);
          if (row.verge) {
            this.terrainColorAt(pt[0], pt[2], g.terrainAt(pt[0], pt[2]), tint);
            sh.c.push(tint.r, tint.g, tint.b);
            sh.tint!.push(tint.r, tint.g, tint.b);
          } else if (kai > 0) {
            this.terrainColorAt(pt[0], pt[2], g.terrainAt(pt[0], pt[2]), tint);
            sh.c.push(lerp(0.78, tint.r, kai), lerp(0.72, tint.g, kai), lerp(0.5, tint.b, kai));
            sh.tint!.push(1, 1, 1);
          } else if (isFieldLink && zone.tag === 'fields') {
            const k = 0.94 + (noise2(midS * 0.035, Math.sign(lat) + 2, 505) - 0.5) * 0.12;
            sh.c.push(0.74 * k, 0.72 * k, 0.52 * k);
            sh.tint!.push(1, 1, 1);
          } else if (hunters) {
            const bank = hunterMireBanks(midS);
            const soil = 0.84 + 0.26 * noise2(pt[0] * 0.25, pt[2] * 0.25, 714);
            sh.c.push(lerp(0.78, 0.17 * soil, bank), lerp(0.72, 0.14 * soil, bank), lerp(0.5, 0.07 * soil, bank));
            sh.tint!.push(1, 1, 1);
          } else {
            sh.c.push(0.78, 0.72, 0.5);
            sh.tint!.push(1, 1, 1);
          }
          sh.fz!.push(isFieldLink ? this.fieldMaskAt(pt[0], pt[2]) : 0, Math.abs(lat));
          const beyond = Math.max(0, Math.abs(lat) - row.half);
          const physical = Math.max(0.8, woodlandShoulderWidth(road, row.s, lat < 0 ? -1 : 1));
          let edge = row.verge ? clamp(beyond / (physical * 0.85), 0, 1) : 0;
          if (hunters && row.verge) edge = Math.min(1, edge + (1 - row.fade) * smoothstep(0.3, 1.5, Math.abs(lat)));
          const shade = kai > 0 ? row.cols[lat < 0 ? 0 : row.cols.length - 1][0] : 0;
          sh.wood!.push(lat - row.line, row.verge ? woodlandWetness(road, row.s, lat) : 0, edge, row.s);
          // Negative salt selects the continuous earth-to-turf edge on unsealed lanes.
          const unsealed = row.zone.surface === 'dirt' || row.zone.surface === 'mud';
          sh.meta!.push(row.verge ? row.fade : 0, unsealed ? -salt : salt, row.ruralOnly);
          sh.rural!.push(Math.abs(lat) - row.half, kai > 0 ? shade : row.bypassOffset, kai > 0 ? -kai : row.bypassWear);
        };
        for (const side of [-1, 1] as const) {
          const SA = shoulder(A, side), SB = shoulder(B, side);
          for (let k = 0; k < shoulderSteps; k++) {
            if (merge && coveredByMain(SA[k].pt, SB[k + 1].pt)) continue;
            const first = side < 0 ? k + 1 : k;
            const second = side < 0 ? k : k + 1;
            const firstU = 0.6 * (1 - first / shoulderSteps);
            const secondU = 0.6 * (1 - second / shoulderSteps);
            pushSh(SA[first], A, firstU);
            pushSh(SA[second], A, secondU);
            pushSh(SB[first], B, firstU);
            pushSh(SA[second], A, secondU);
            pushSh(SB[second], B, secondU);
            pushSh(SB[first], B, firstU);
          }
        }
      }
    }
    for (const [k, v] of Object.entries(buf)) {
      const [surface, cell] = k.split('@');
      const geo = new THREE.BufferGeometry();
      const pos = new THREE.Float32BufferAttribute(v.p, 3);
      geo.setAttribute('position', pos);
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(v.u, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(v.c, 3));
      if (v.fz) geo.setAttribute('fieldZone', new THREE.Float32BufferAttribute(v.fz, 2));
      if (v.hunter) geo.setAttribute('hunterTrack', new THREE.Float32BufferAttribute(v.hunter, 3));
      if (v.wood) geo.setAttribute('woodland', new THREE.Float32BufferAttribute(v.wood, 4));
      if (v.meta) geo.setAttribute('woodMeta', new THREE.Float32BufferAttribute(v.meta, 3));
      if (v.tint) geo.setAttribute('woodTint', new THREE.Float32BufferAttribute(v.tint, 3));
      if (v.rural) geo.setAttribute('ruralTrack', new THREE.Float32BufferAttribute(v.rural, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, this.mats[surface]);
      mesh.name = `road:${k}`;
      this.group.add(mesh);
      this.addCowPatSurface(cell, pos);
      if (v.p.length > 0) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let n = 0; n < v.p.length; n += 3) {
          minX = Math.min(minX, v.p[n]); maxX = Math.max(maxX, v.p[n]);
          minZ = Math.min(minZ, v.p[n + 2]); maxZ = Math.max(maxZ, v.p[n + 2]);
        }
        for (let iz = Math.floor(minZ / CELL); iz <= Math.floor(maxZ / CELL); iz++) {
          for (let ix = Math.floor(minX / CELL); ix <= Math.floor(maxX / CELL); ix++) {
            const key = `${ix},${iz}`;
            if (key !== cell) this.addCowPatSurface(key, pos);
          }
        }
      }
    }
    this.buildDecals();
  }

  private buildRailStatic(b: Bucket, cols: Collider[]): void {
    const rail = this.rail;
    const bounds = new THREE.Box3(), center = new THREE.Vector3();
    const indexSurface = (pos: THREE.BufferAttribute) => this.addCowPatSurface(cellKey(center.x, center.z, CELL), pos);
    const railBucket = new class extends Bucket {
      override addPrepared(key: string, geo: THREE.BufferGeometry): void {
        b.addPrepared(key, geo);
        if (key !== 'gravel' && key !== 'planks' && key !== 'flat') return;
        const pos = geo.attributes.position as THREE.BufferAttribute;
        bounds.setFromBufferAttribute(pos).getCenter(center);
        // The bank, ballast, decks, sleepers and rails are centred on the track.
        if (rail.dist(center.x, center.z) <= 1) indexSurface(pos);
      }
    }();
    rail.buildStatic(railBucket, cols, (t) => this.signMat(t));
  }

  private addCowPatSurface(cell: string, pos: THREE.BufferAttribute): void {
    const positions = this.patSurfacePositions.get(cell) ?? [];
    positions.push(pos.array as Float32Array);
    this.patSurfacePositions.set(cell, positions);
  }

  /** Top of the visible ground, including raised road shoulders and railway geometry. */
  surfaceHeightAt(x: number, z: number): number {
    const key = cellKey(x, z, PAT_SURFACE_CELL);
    let triangles = this.patSurfaceCells.get(key);
    if (!triangles) {
      const bx = Math.floor(x / PAT_SURFACE_CELL) * PAT_SURFACE_CELL;
      const bz = Math.floor(z / PAT_SURFACE_CELL) * PAT_SURFACE_CELL;
      triangles = this.cowPatSurfaceTriangles(bx, bz);
      if (this.patSurfaceCells.size >= 16) {
        const oldest = this.patSurfaceCells.keys().next().value;
        if (oldest !== undefined) this.patSurfaceCells.delete(oldest);
      }
      this.patSurfaceCells.set(key, triangles);
    }
    // Sample visible triangles so the footprint follows the terrain, raised roads and wheel ruts.
    const g = this.ground;
    let y = g.terrainAt(x, z) + g.homeForestReliefAt(x, z);
    const street = g.urmanlyStreet.cellAt(x, z);
    if (street) {
      g.urmanlyStreet.sample(street, x, z, this.patTerrain, y);
      y = this.patTerrain.height;
    }
    for (let i = 0; i < triangles.length; i += 9) {
      const ax = triangles[i], ay = triangles[i + 1], az = triangles[i + 2];
      const ux = triangles[i + 3] - ax, uz = triangles[i + 5] - az;
      const vx = triangles[i + 6] - ax, vz = triangles[i + 8] - az;
      const area = ux * vz - uz * vx;
      if (area >= 0) continue;
      const u = ((x - ax) * vz - (z - az) * vx) / area;
      const v = (ux * (z - az) - uz * (x - ax)) / area;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      y = Math.max(y, ay + u * (triangles[i + 4] - ay) + v * (triangles[i + 7] - ay));
    }
    return y;
  }

  private cowPatSurfaceTriangles(x: number, z: number): number[] {
    const triangles: number[] = [];
    const x1 = x + PAT_SURFACE_CELL, z1 = z + PAT_SURFACE_CELL;
    // Include triangles from roads and railway segments that cross a chunk boundary.
    for (let iz = Math.floor((z - PAT_SURFACE_MARGIN) / CELL); iz <= Math.floor((z1 + PAT_SURFACE_MARGIN) / CELL); iz++) {
      for (let ix = Math.floor((x - PAT_SURFACE_MARGIN) / CELL); ix <= Math.floor((x1 + PAT_SURFACE_MARGIN) / CELL); ix++) {
        const strips = this.patSurfacePositions.get(`${ix},${iz}`);
        if (!strips) continue;
        for (const p of strips) for (let i = 0; i < p.length; i += 9) {
          const ax = p[i], bx = p[i + 3], cx = p[i + 6];
          const az = p[i + 2], bz = p[i + 5], cz = p[i + 8];
          if (Math.max(ax, bx, cx) < x || Math.min(ax, bx, cx) > x1 ||
              Math.max(az, bz, cz) < z || Math.min(az, bz, cz) > z1) continue;
          for (let j = i; j < i + 9; j++) triangles.push(p[j]);
        }
      }
    }
    return triangles;
  }

  private buildDecals(): void {
    const main = this.ground.main;
    const holes: number[] = [], hu: number[] = [];
    for (const h of main.holes) {
      const zone = main.zoneAt(h.s);
      // broken-tarmac decals only make sense on sealed and gravel roads
      if (zone.tag === 'town') continue; // TownRoadWear draws the chipped lip here.
      if (zone.surface !== 'asphalt' && zone.surface !== 'gravel') continue;
      const R = h.r * 1.25, N = 3;
      const grid: number[][][] = [];
      for (let iy = 0; iy <= N; iy++) {
        const row: number[][] = [];
        for (let ix = 0; ix <= N; ix++) {
          const ds = (iy / N - 0.5) * 2 * R, dl = (ix / N - 0.5) * 2 * R;
          const f = main.frame(h.s + ds);
          const lat = h.lat + dl;
          row.push([f.x + f.rx * lat, f.y + main.detail(h.s + ds, lat, zone) + 0.05, f.z + f.rz * lat]);
        }
        grid.push(row);
      }
      for (let iy = 0; iy < N; iy++) for (let ix = 0; ix < N; ix++) {
        const a = grid[iy][ix], b = grid[iy][ix + 1], c = grid[iy + 1][ix + 1], d = grid[iy + 1][ix];
        holes.push(...a, ...b, ...d, ...b, ...c, ...d);
        const u0 = ix / N, u1 = (ix + 1) / N, v0 = iy / N, v1 = (iy + 1) / N;
        hu.push(u0, v0, u1, v0, u0, v1, u1, v0, u1, v1, u0, v1);
      }
    }
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.Float32BufferAttribute(holes, 3));
    hg.setAttribute('uv', new THREE.Float32BufferAttribute(hu, 2));
    hg.computeVertexNormals();
    const hm = new THREE.Mesh(hg, new THREE.MeshLambertMaterial({ map: this.T.pothole, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.wetMats.push(hm.material as THREE.MeshLambertMaterial);
    this.group.add(hm);

    // Sink each sheet below the uncut lane so the actual depression clips the water.
    const pp: number[] = [], pu: number[] = [], edge: number[] = [];
    const g = this.ground, home = g.homeRoad;
    for (const road of g.roads) {
      for (const p of road.puddles) {
        if (road.zoneAt(p.s).surface === 'wood') continue;
        const mirePool = road.id === 'hunters-track' && p.s >= 170 && p.s <= 232 && woodlandRoadWeight(road, p.s) < 0.25;
        const woodPool = road !== home && !mirePool && (ruralTrackGroundWeight(road, p.s) > 0.02 || woodlandRoadWeight(road, p.s) > 0.2 || woodlandEndFade(road, p.s) < 0.999);
        if (road !== home && road !== g.main && !woodPool && !mirePool) continue;
        const ragged = road === home || mirePool || woodPool;
        const levelSheet = ragged && road !== home && !mirePool;
        const N = levelSheet ? 36 : ragged ? 24 : 12;
        const rings = levelSheet ? [0, 0.16, 0.32, 0.48, 0.63, 0.77, 0.90, 1.02] : ragged ? [0, 0.24, 0.46, 0.67, 0.84, 1.02] : [0, 0.35, 0.65, 0.88, 1.02];
        const angle = (k: number) => (k / N) * Math.PI * 2;
        const grid = rings.map((t) => Array.from({ length: N }, (_, k) => {
          const ds = Math.cos(angle(k)) * p.r * (p.len ?? 1) * t;
          const dl = Math.sin(angle(k)) * p.r * t;
          const s = p.s + ds, lat = p.lat + dl, f = road.frame(s);
          const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
          const lift = road === g.main ? 0.03 : 0.03 * (1 - hunterMireSpan(s)) - 0.015;
          const y = road === home
            ? g.terrainAt(x, z) + g.homeForestReliefAt(x, z)
            : woodPool
              ? this.rail.crossingRoadHeight(x, z, g.woodlandRoadHeight(road, s, lat) + 0.02)
              : f.y + road.detail(s, lat, road.zoneAt(s)) + lift;
          const cut = road.puddleCut(s, lat);
          const sink = ragged ? 0.32 + 0.14 * noise2(s * 0.87, lat * 3, 718) : 0.30;
          return { x, y: y - cut - p.depth * sink, z, lip: y - cut, carved: y, t, hold: t };
        }));
        if (levelSheet) {
          const rim = grid[grid.length - 1].map((v) => v.lip).sort((a, b) => a - b);
          const spill = rim[Math.min(rim.length - 1, Math.floor(rim.length * 0.22))];
          let deepest = Infinity;
          for (const ring of grid) for (const v of ring) deepest = Math.min(deepest, v.carved);
          const level = Math.min(spill - 0.012, Math.max(spill - p.depth * 0.38, deepest + 0.018));
          const fadeDepth = Math.min(0.032, Math.max(0.014, (level - deepest) * 0.65));
          for (const ring of grid) for (const v of ring) {
            const depth = level - v.carved;
            v.y = level;
            const shore = depth <= 0
              ? 1 + Math.min(0.6, -depth / fadeDepth)
              : 1 - smoothstep(0, fadeDepth, depth);
            v.hold = Math.max(v.t, shore);
          }
        }
        const emit = (ri: number, k: number) => {
          const v = grid[ri][k];
          pp.push(v.x, v.y, v.z);
          const a = angle(k);
          pu.push(0.5 + Math.cos(a) * 0.5 * v.t, 0.5 + Math.sin(a) * 0.5 * v.t);
          edge.push(ragged ? 1 : 0, levelSheet ? v.hold : v.t);
        };
        for (let ri = 0; ri < rings.length - 1; ri++) for (let k = 0; k < N; k++) {
          const k1 = (k + 1) % N;
          emit(ri, k); emit(ri + 1, k1); emit(ri + 1, k);
          if (ri > 0) { emit(ri, k); emit(ri, k1); emit(ri + 1, k1); }
        }
      }
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
    pg.setAttribute('uv', new THREE.Float32BufferAttribute(pu, 2));
    pg.setAttribute('poolEdge', new THREE.Float32BufferAttribute(edge, 2));
    pg.computeVertexNormals();
    this.puddles = new THREE.Mesh(pg, this.puddleMat);
    this.puddles.name = 'puddles';
    this.group.add(this.puddles);
  }

  // ------------------------------------------------------------ terrain & vegetation layout

  private inVillage(s: number): boolean {
    return this.hamlets.some(([a, b]) => s > a - 40 && s < b + 40);
  }

  private layout(x: number, z: number): { dens: number; belt: boolean; tag: string; d: number; s: number; main: boolean; hill: number; urmanly: boolean; fieldRoad: boolean } {
    const g = this.ground;
    const f = g.field(x, z);
    const main = f.road === g.main;
    const fieldRoad = f.road === g.fieldRoad;
    const tag = f.road.zoneAt(f.s).tag;
    const d = f.d;
    let dens = smoothstep(0.5, 0.64, fbm(x * 0.0032, z * 0.0032, 3, 5));
    if (tag === 'forest' || tag === 'bor') dens = Math.max(dens, 1 - smoothstep(170, 300, d));
    if (main && tag === 'mud') dens = Math.max(dens * 0.7, d > 30 && d < 220 ? 0.45 : 0);
    let belt = false;
    if (tag === 'rural' || tag === 'gravel' || tag === 'fields' || tag === 'bridge' || tag === 'steppe' || tag === 'meadow') {
      dens *= smoothstep(45, 130, d);
      // shelter belts along the fields; the open steppe under the shikhan has none
      if (!fieldRoad && tag !== 'steppe' && d > 52 && d < 64 && noise2(f.s * 0.012, x > 0 ? 1 : 2, 33) > 0.38) { dens = 0.95; belt = true; }
    }
    if (fieldRoad && f.s > 48 && f.s < g.fieldRoad.length - 48) { dens = 0; belt = false; }
    if (main && this.inVillage(f.s) && d < 95) dens = 0;
    if (main && tag === 'town' && d < 170) dens = 0;
    if (main && Math.abs(f.s - g.marks.junction) < 40 && d < 40) dens = 0;
    // the branch road: Kainly's yards, the open steppe under the shikhan (bare above, birches at its foot), the lake shore
    if (f.road === g.stub && f.s > g.branch.kaiStart - 40 && d < 95) dens = 0;
    // the steppe stays open: a lone birch here and there
    if (tag === 'steppe') dens *= 0.12;
    const sh = g.shikhan, dsh = Math.hypot(x - sh.x, z - sh.z);
    if (dsh < sh.r * 1.15) dens *= smoothstep(sh.r * 0.65, sh.r * 1.15, dsh);
    const lk = g.lake, dl = Math.hypot(x - lk.x, z - lk.z) - lk.r;
    if (dl < 40) dens *= smoothstep(10, 40, dl);
    // the foothills round the map: wooded ridges, linden and birch with spruce among them, and
    // here and there a hay glade (елань) open on a slope
    const hill = g.foothill(x, z);
    if (hill > 0) {
      const glade = smoothstep(0.34, 0.5, fbm(x * 0.005 + 11, z * 0.005 - 5, 2, 64));
      dens = lerp(dens, 0.3 + 0.68 * glade, smoothstep(0, 0.6, hill));
    }
    return { dens, belt, tag, d, s: f.s, main: main || tag === 'forest', hill, urmanly: f.road === g.homeRoad && tag === 'fields', fieldRoad };
  }

  /** Same tint the terrain mesh stores, so a woodland edge can meet the ground without a seam. */
  private terrainColorAt(x: number, z: number, h: number, c: THREE.Color, lay = this.layout(x, z), fMask = this.fieldMaskAt(x, z)): void {
    const g = this.ground;
    c.copy(TERRAIN_A).lerp(TERRAIN_B, fbm(x * 0.004, z * 0.004, 3, 21)).lerp(TERRAIN_DARK, noise2(x * 0.03, z * 0.03, 22) * 0.45);
    const fieldN = fbm(x * 0.0022, z * 0.0022, 2, 23);
    if (fMask < 0.05 && lay.dens < 0.3 && lay.d > 38 && lay.hill < 0.2 && fieldN > 0.56) c.lerp(fieldN > 0.63 ? TERRAIN_FIELD : TERRAIN_STUBBLE, 0.85);
    c.lerp(TERRAIN_FOREST, smoothstep(0.3, 0.9, lay.dens) * 0.8);
    if (lay.hill > 0) c.lerp(lay.dens > 0.5 ? TERRAIN_HILL : TERRAIN_B, lay.hill * (lay.dens > 0.5 ? 0.5 : 0.35));
    const dr = g.riverDist(x, z);
    if (dr < 30) c.lerp(TERRAIN_BANK, 1 - smoothstep(10, 30, dr));
    const dl = Math.hypot(x - g.lake.x, z - g.lake.z) - g.lake.r;
    if (dl < 25) c.lerp(TERRAIN_BANK, 1 - smoothstep(0, 25, dl));
    const dsh = Math.hypot(x - g.shikhan.x, z - g.shikhan.z);
    if (dsh < g.shikhan.r * 1.3) {
      c.lerp(TERRAIN_STUBBLE, (1 - smoothstep(g.shikhan.r * 0.6, g.shikhan.r * 1.3, dsh)) * 0.55);
      if (dsh < 80) c.lerp(TERRAIN_LIME, (1 - smoothstep(25, 80, dsh)) * (0.45 + noise2(x * 0.08, z * 0.08, 41) * 0.5));
    }
    const dq = Math.hypot(x - g.quarryPit.x, z - g.quarryPit.z);
    if (dq < g.quarryPit.r + 14) c.lerp(TERRAIN_SAND, 1 - smoothstep(g.quarryPit.r - 6, g.quarryPit.r + 14, dq));
    if (h < g.waterAt(x, z)) c.copy(TERRAIN_BED);
    if (lay.d < 10 && !lay.urmanly) c.lerp(TERRAIN_DUST, 0.5);
  }

  private roadSalt(id: string): number {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    return (h >>> 0) / 4294967295;
  }

  /** Broken grass verge. Geometry follows woodlandVergeWeight; gravel keeps its carriage. */
  private vergeOn(road: Road, s: number, zone: { surface: string; tag: string }): boolean {
    if (zone.surface === 'wood' || road.id === 'home-road') return false;
    if (woodlandEndFade(road, s) < 0.98) return true;
    return Math.max(woodlandVergeWeight(road, s), ruralTrackGroundWeight(road, s)) > 0.04;
  }

  private buildTerrain(): void {
    const g = this.ground;
    const nx = g.nx, nz = g.nz;
    const pos = new Float32Array(nx * nz * 3);
    const uv = new Float32Array(nx * nz * 2);
    const col = new Float32Array(nx * nz * 3);
    const fz = new Float32Array(nx * nz * 2);
    const c = new THREE.Color();
    const fb = g.fieldBelt;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const i = iz * nx + ix;
        const x = g.minX + ix * g.step, z = g.minZ + iz * g.step;
        const h = g.heights[i];
        pos[i * 3] = x; pos[i * 3 + 1] = h; pos[i * 3 + 2] = z;
        uv[i * 2] = x / 6; uv[i * 2 + 1] = z / 6;
        const lay = this.layout(x, z);
        const fMask = this.fieldMaskAt(x, z);
        let fRoadDist = 50;
        if (fb) {
          const proj = (x - fb.ax) * fb.dx + (z - fb.az) * fb.dz;
          const perp = (x - fb.ax) * fb.nx + (z - fb.az) * fb.nz;
          if (proj > -42 && proj < fb.len + 42 && perp > -205 && perp < 225) {
            const fs = g.fieldRoad.nearestS(x, z);
            const ff = g.fieldRoad.frame(fs);
            fRoadDist = Math.hypot(x - ff.x, z - ff.z);
          }
        }
        fz[i * 2] = fMask;
        fz[i * 2 + 1] = fRoadDist;
        this.terrainColorAt(x, z, h, c, lay, fMask);
        col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      }
    }
    const idx: number[] = [];
    for (let iz = 0; iz < nz - 1; iz++) for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix, b = a + 1, cc = a + nx, d = cc + 1;
      idx.push(a, cc, b, b, cc, d);
    }
    // normals over the whole grid so chunk borders stay seamless
    const full = new THREE.BufferGeometry();
    full.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    full.setIndex(idx);
    full.computeVertexNormals();
    const nrm = full.attributes.normal.array as Float32Array;
    full.dispose();

    // split into ~240 m chunks so the frustum can cull what's behind the van
    const C = 24;
    for (let cz = 0; cz < nz - 1; cz += C) for (let cx = 0; cx < nx - 1; cx += C) {
      const w = Math.min(C, nx - 1 - cx) + 1, hgt = Math.min(C, nz - 1 - cz) + 1;
      const P = new Float32Array(w * hgt * 3), N = new Float32Array(w * hgt * 3), U = new Float32Array(w * hgt * 2), K = new Float32Array(w * hgt * 3), FZ = new Float32Array(w * hgt * 2);
      for (let j = 0; j < hgt; j++) for (let i = 0; i < w; i++) {
        const src = (cz + j) * nx + cx + i, dst = j * w + i;
        P.set(pos.subarray(src * 3, src * 3 + 3), dst * 3);
        N.set(nrm.subarray(src * 3, src * 3 + 3), dst * 3);
        K.set(col.subarray(src * 3, src * 3 + 3), dst * 3);
        U.set(uv.subarray(src * 2, src * 2 + 2), dst * 2);
        FZ.set(fz.subarray(src * 2, src * 2 + 2), dst * 2);
      }
      const ci: number[] = [];
      for (let j = 0; j < hgt - 1; j++) for (let i = 0; i < w - 1; i++) {
        const key = (cz + j) * nx + cx + i;
        if (g.urmanlyStreet.cells.has(key) || g.homeForestCells.has(key) || g.ruralTrackTerrainCells.has(key)) continue;
        const a = j * w + i, b = a + 1, cc = a + w, d = cc + 1;
        ci.push(a, cc, b, b, cc, d);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(U, 2));
      geo.setAttribute('color', new THREE.BufferAttribute(K, 3));
      geo.setAttribute('fieldZone', new THREE.BufferAttribute(FZ, 2));
      geo.setIndex(ci);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.mats.terrain);
      mesh.name = 'terrain';
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
    addRuralTerrain(this.group, this.mats.terrain, g, col, nrm, fz);
    this.buildUrmanlyTerrain(col, nrm);
  }

  private buildUrmanlyTerrain(colors: Float32Array, normals: Float32Array): void {
    const g = this.ground, street = g.urmanlyStreet;
    const div = STREET_DIVISIONS, stride = div + 1, spacing = g.step / div;
    const village = g.homeMarks.village, villageFrame = g.homeRoad.frame(village);
    const chunks = new Map<string, {
      p: number[]; n: number[]; c: number[]; uv: number[]; wear: number[]; lane: number[]; floor: number[]; idx: number[];
    }>();
    const reliefAt = (i: number, j: number) => {
      const ix = Math.floor(i / div), iz = Math.floor(j / div);
      const home = g.homeForestCells.get(iz * g.nx + ix);
      const p = (j - iz * div) * stride + i - ix * div;
      return street.reliefAtVertex(i, j) + (home?.relief[p] ?? 0);
    };
    const keys = new Set([...g.homeForestCells.keys(), ...street.cells.keys()]);
    for (const id of keys) {
      const iz = Math.floor(id / g.nx), ix = id - iz * g.nx;
      const home = g.homeForestCells.get(id), cell = street.cells.get(id);
      const forestReach = home || Math.hypot(g.minX + (ix + 0.5) * g.step - villageFrame.x,
        g.minZ + (iz + 0.5) * g.step - villageFrame.z) < 45;
      const key = cellKey(ix, iz, 8);
      let chunk = chunks.get(key);
      if (!chunk) chunks.set(key, chunk = { p: [], n: [], c: [], uv: [], wear: [], lane: [], floor: [], idx: [] });
      const start = chunk.p.length / 3, base = iz * g.nx + ix;
      for (let j = 0; j <= div; j++) for (let i = 0; i <= div; i++) {
        const x = g.minX + (ix * div + i) * spacing, z = g.minZ + (iz * div + j) * spacing;
        const u = i / div, v = j / div, p = j * stride + i;
        const upper = i + j <= div;
        const a = upper ? base : base + g.nx + 1;
        const b = upper ? base + 1 : base + g.nx, c = upper ? base + g.nx : base + 1;
        const ub = upper ? u : 1 - u, vc = upper ? v : 1 - v, wa = 1 - ub - vc;
        const sample = (field: Float32Array, k: number) => field[a * 3 + k] * wa + field[b * 3 + k] * ub + field[c * 3 + k] * vc;
        const dx = (reliefAt(ix * div + i + 1, iz * div + j) - reliefAt(ix * div + i - 1, iz * div + j)) / (2 * spacing);
        const dz = (reliefAt(ix * div + i, iz * div + j + 1) - reliefAt(ix * div + i, iz * div + j - 1)) / (2 * spacing);
        let y = g.terrainAt(x, z) + (home?.relief[p] ?? 0) + (cell?.relief[p] ?? 0);
        const hit = forestReach ? g.nearestRoad(x, z, 14) : null;
        if (hit?.sample.road === g.homeRoad) {
          const { s, lat } = hit;
          const prof = g.homeRoad.forestProfileAt(s);
          const main = prof?.main ?? 0, bypass = prof?.bypass ?? 0;
          const dist = Math.min(Math.abs(lat - main), Math.abs(lat - bypass));
          const influence = smoothstep(41, 46, s) * (1 - smoothstep(3.45, 4.65, dist));
          chunk.lane.push(s, lat, main, bypass);
          chunk.floor.push(influence, prof ? homeForestWetAt(prof, lat) : 0);
          if (home && s >= 45 && this.rail.dist(x, z) < 6) {
            const edge = lat < 0 ? prof?.left ?? 2 : prof?.right ?? 2;
            const apron = 1 - smoothstep(edge - 0.25, edge + 0.7, Math.abs(lat));
            y = lerp(y, this.rail.crossingRoadHeight(x, z, y), apron);
          }
        } else {
          chunk.lane.push(0, 0, 0, 0);
          chunk.floor.push(0, 0);
        }
        chunk.p.push(x, y, z);
        chunk.n.push(sample(normals, 0) - dx, sample(normals, 1), sample(normals, 2) - dz);
        chunk.c.push(sample(colors, 0), sample(colors, 1), sample(colors, 2));
        chunk.uv.push(x / 6, z / 6);
        chunk.wear.push(cell?.wear[p] ?? 0, cell?.shade[p] ?? 1);
        if (i < div && j < div) {
          const a = start + p, b = a + 1, c = a + stride, d = c + 1;
          chunk.idx.push(a, c, b, b, c, d);
        }
      }
    }
    for (const chunk of chunks.values()) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(chunk.p, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(chunk.n, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(chunk.c, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(chunk.uv, 2));
      geo.setAttribute('streetWear', new THREE.Float32BufferAttribute(chunk.wear, 2));
      geo.setAttribute('forestLane', new THREE.Float32BufferAttribute(chunk.lane, 4));
      geo.setAttribute('forestGround', new THREE.Float32BufferAttribute(chunk.floor, 2));
      geo.setIndex(chunk.idx);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.mats.urmanlyTerrain);
      mesh.name = 'terrain:urmanly';
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
  }

  private buildRiver(b: Bucket): void {
    const g = this.ground;
    const pts = g.riverPts;
    const pos: number[] = [], uv: number[] = [];
    let v = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], c = pts[i + 1];
      const dx = c.x - a.x, dz = c.z - a.z, l = Math.hypot(dx, dz);
      const nx = -dz / l * 15, nz = dx / l * 15;
      const y = g.waterY;
      pos.push(a.x - nx, y, a.z - nz, a.x + nx, y, a.z + nz, c.x - nx, y, c.z - nz, a.x + nx, y, a.z + nz, c.x + nx, y, c.z + nz, c.x - nx, y, c.z - nz);
      const v1 = v + l / 12;
      uv.push(0, v, 1, v, 0, v1, 1, v, 1, v1, 0, v1);
      v = v1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    this.group.add(new THREE.Mesh(geo, this.waterMat));

    // bridge
    const f = g.main.frame(g.marks.bridge);
    const deck = g.waterY + 2.4;
    const p: Place = { x: f.x, y: deck, z: f.z, rot: Math.atan2(f.tx, f.tz) };
    b.add('planks', boxGeo(5.4, 0.35, 34, 2), T(p, 0, -0.22, 0), '#8a7a62');
    for (const s of [-1, 1]) {
      b.add('planks', boxGeo(0.28, 0.25, 34, 1), T(p, s * 2.45, 0.14, 0), '#7a6a52');
      b.add('planks', boxGeo(0.12, 0.12, 34, 1), T(p, s * 2.7, 1.05, 0), '#8a7a62');
      for (let z = -17; z <= 17; z += 2.1) b.add('flat', boxGeo(0.12, 1.1, 0.12), T(p, s * 2.7, 0.5, z), '#5a4a38');
      this.colliders.add({ x: f.x + f.rx * s * 2.75, z: f.z + f.rz * s * 2.75, r: 17.5, hw: 0.25, hd: 17, rot: p.rot, box: true });
    }
    for (let z = -14; z <= 14; z += 7) for (const s of [-1, 1]) {
      b.add('flat', new THREE.CylinderGeometry(0.18, 0.2, 4.4, 6), T(p, s * 1.8, -2.4, z), '#4a3c2c');
    }
  }

  // ------------------------------------------------------------ settlements

  /** Where the filling station stands, with its ground levelled before the terrain mesh is built. */
  station!: { ap: Place; edge: number };

  private planStation(): void {
    const g = this.ground, m = g.marks;
    // the quiet stretch of rural asphalt between the town's yards and the railway crossing
    const sA = m.town + 395;
    const half = g.main.zoneAt(sA).width / 2;
    const ap = this.place(sA, -(half + 13));
    // the road's edge, on the station's local z
    const edge = 13;
    // the mouths meet the road at the height of its edge
    const c = Math.cos(ap.rot), s = Math.sin(ap.rot);
    const ex = ap.x + (edge + 0.4) * s, ez = ap.z + (edge + 0.4) * c;
    const roadY = g.height(ex, ez);
    ap.y = roadY - 0.13;
    const top = ap.y + 0.15;
    const at = (lx: number, lz: number) => [ap.x + lx * c + lz * s, ap.z - lx * s + lz * c] as const;
    // forecourt, the two mouths, and the ground under the operator's booth
    const [fx, fz] = at(0, 0);
    g.addPad(fx, fz, ap.rot, 15, 6.5, top, 14, edge - 1);
    for (const sx of [-1, 1]) {
      const [dx, dz] = at(sx * 12, (6.5 + edge + 0.4) / 2);
      g.addPad(dx, dz, ap.rot, 3, (edge + 0.4 - 6.5) / 2, top, 14, edge - 1);
    }
    const [bx, bz] = at(-6, -8.7);
    g.addPad(bx, bz, ap.rot, 3.4, 2.2, top, 10, edge - 1);
    // side driveway connecting the forecourt to the country road
    const [sxDrive, szDrive] = at(15 + 6, 0);
    g.addPad(sxDrive, szDrive, ap.rot, 5, 3.5, top, 3);
    this.station = { ap, edge };
  }

  /** True when (x, z) is in one of the two lanes beside the pump island. */
  inFuelBay(x: number, z: number): boolean {
    const f = this.fuelBay;
    if (!f) return false;
    const dx = x - f.x, dz = z - f.z, c = Math.cos(f.rot), s = Math.sin(f.rot);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    // a lane on either side of the island, the van nose to tail along it by the pump
    return Math.abs(lx) < 3.4 && Math.abs(lz) > 1.3 && Math.abs(lz) < 4.6;
  }

  private place(s: number, lat: number, faceRoad = true, extraRot = 0): Place {
    const f = this.ground.main.frame(s);
    const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
    const side = Math.sign(lat) || 1;
    const rot = faceRoad ? Math.atan2(-side * f.rx, -side * f.rz) : Math.atan2(f.tx, f.tz);
    return { x, y: this.ground.terrainAt(x, z), z, rot: rot + extraRot };
  }

  private groundMin(p: Place, w: number, d: number): number {
    const c = Math.cos(p.rot), s = Math.sin(p.rot);
    let m = Infinity;
    for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2], [0, 0]]) {
      m = Math.min(m, this.ground.terrainAt(p.x + lx * c + lz * s, p.z - lx * s + lz * c));
    }
    return m;
  }

  /**
   * A run of fence beside a road. One straight span used to miss the next run on a bend and sit at one
   * height on a grade, so the frontage opened between yards. Pieces stay short enough to follow both.
   * A run of 0.8 m or more still draws exactly one story random (the tint); a shorter run used to be
   * dropped and must not draw one, or every later yard shifts.
   */
  private fenceAlong(b: Bucket, s0: number, s1: number, lat: number, r: RNG, style: boolean | 'rinat' = false, road: Road = this.ground.main, originalLength = s1 - s0): void {
    const tint = originalLength >= 0.8 ? r() : 0.37;
    this.fenceRun(b, s0, s1, lat, style, road, () => tint);
  }

  /** The same run with the tint already chosen. Does not touch the story RNG. */
  private fenceRun(b: Bucket, s0: number, s1: number, lat: number, style: boolean | 'rinat', road: Road, roll: RNG = () => 0.37): void {
    if (s1 - s0 < 0.2) return;
    const pieces = Math.ceil((s1 - s0) / 4);
    let start = this.placeOn(road, s0, lat);
    for (let i = 1; i <= pieces; i++) {
      const end = this.placeOn(road, lerp(s0, s1, i / pieces), lat);
      const dx = end.x - start.x, dz = end.z - start.z;
      const len = Math.hypot(dx, dz);
      const fp = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2, rot: Math.atan2(-dz, dx) };
      // On Rinat's left frontage +X follows increasing station and +Z faces the road.
      if (style === 'rinat') rinatPalisade(b, fp, len, end.y - start.y);
      else if (style) boardFence(b, fp, len, roll);
      else fence(b, fp, len, roll);
      this.colliders.add(boxCollider(fp, 0, 0, len, 0.3));
      start = end;
    }
  }

  /**
   * The branch road straight on from the fork (Ground.buildBranch): the shikhan with a geodetic
   * tripod on its crown, the sand quarry with a rusted excavator, the lake with a jetty, a boat and a
   * fisherman, the closed pioneer camp «Звёздочка» with its caretaker, and the Tatar village of Kainly
   * with its wooden mosque. Two addressees: Farida-apa at Kainly's medical post, Mikhalych at the camp.
   */
  private buildBranch(b: Bucket, r: RNG): void {
    const g = this.ground, st = g.stub, B = g.branch;
    const cols: Collider[] = [];
    const clear = (x: number, z: number, rad: number) => this.exclusions.push({ x, z, r: rad });
    const on = (road: Road, s: number, lat: number, face = true, rot = 0) => this.placeOn(road, s, lat, face, rot);
    /** A point in a place's own frame (local +Z as the Place faces). */
    const local = (p: Place, lx: number, lz: number, rot = 0): Place => {
      const c = Math.cos(p.rot), sn = Math.sin(p.rot);
      const x = p.x + lx * c + lz * sn, z = p.z - lx * sn + lz * c;
      return { x, y: g.terrainAt(x, z), z, rot: p.rot + rot };
    };
    const post = (x: number, z: number, rad = 0.2) => cols.push({ x, z, r: rad, hw: 0, hd: 0, rot: 0, box: false });
    const board = (text: string, bg = '#1f4e8a', fg = '#f2f2ea', w = 192, h = 40) => this.signMat(paint(w, h, (c, cw, ch) => {
      c.fillStyle = bg; c.fillRect(0, 0, cw, ch);
      c.fillStyle = fg; c.fillRect(3, 3, cw - 6, ch - 6);
      c.fillStyle = bg; c.fillRect(5, 5, cw - 10, ch - 10);
      c.fillStyle = fg; c.font = `bold ${Math.round(ch * 0.42)}px "PT Sans Narrow", "Arial Narrow", sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(text, cw / 2, ch / 2 + 1, cw - 16);
    }, { repeat: false }));
    /** Which side of the branch road a spur leaves on (1 = the road's right). */
    const sideOf = (spur: Road, s0: number) => {
      const f = st.frame(s0), q = spur.samples[Math.min(spur.samples.length - 1, 15)];
      return (q.x - f.x) * f.rx + (q.z - f.z) * f.rz > 0 ? 1 : -1;
    };
    /** A sign by the branch road, on its right (side 1) or left, facing the traffic that reads it. */
    const sign = (road: Road, s: number, key: string, w: number, h: number, height = 2.2, posts = 1, side = 1) => {
      const half = road.zoneAt(s).width / 2;
      const f = road.frame(s);
      const lat = side * (half + 1.9);
      const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
      const rot = side > 0 ? Math.atan2(-f.tx, -f.tz) : Math.atan2(f.tx, f.tz);
      signPost(b, { x, y: g.terrainAt(x, z), z, rot }, key, w, h, height, posts);
      post(x, z);
    };

    // ---- the shikhan: grass and bare limestone, boulders on the crown, a geodetic tripod on top
    {
      const sh = g.shikhan;
      for (let i = 0; i < 34; i++) {
        const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 85;
        const x = sh.x + Math.cos(a) * d, z = sh.z + Math.sin(a) * d;
        const s = rand(r, 0.8, 3.2);
        b.add('flat', new THREE.DodecahedronGeometry(1, 0), T({ x, y: g.terrainAt(x, z) - s * 0.35, z, rot: r() * 6 }, 0, 0, 0, r(), r(), r(), s * rand(r, 1, 1.6), s, s * rand(r, 0.8, 1.3)), '#a6a497');
      }
      let top = { x: sh.x, z: sh.z, y: -1e9 };
      for (let i = 0; i < 60; i++) {
        const x = sh.x + (r() - 0.5) * 60, z = sh.z + (r() - 0.5) * 60, y = g.terrainAt(x, z);
        if (y > top.y) top = { x, z, y };
      }
      const tp: Place = { ...top, rot: 0.4 };
      for (const [lx, lz] of [[-1.6, -1.6], [1.6, -1.6], [1.6, 1.6], [-1.6, 1.6]]) {
        b.add('boards', boxGeo(0.14, 6.6, 0.14), T(tp, lx * 0.55, 3.1, lz * 0.55, lz * 0.09, 0, -lx * 0.09), '#7a6a58');
      }
      b.add('boards', boxGeo(1.1, 0.6, 1.1), T(tp, 0, 6.2, 0), '#8a7a66');
      b.add('flat', boxGeo(0.1, 1.6, 0.1), T(tp, 0, 7.2, 0), '#5a4a3a');
      clear(sh.x, sh.z, 20);
    }
    sign(st, B.gravel - 30, this.signMat(blueSign(['Кайынлы 2', 'п/л «Звёздочка» 1'], 128, 48)), 1.9, 0.72, 2.1, 2);

    // ---- the sand quarry at the end of its track: a pit, heaps of sand, an excavator left to rust
    {
      const q = g.branchSpurs.find((x) => x.id === 'quarry')!;
      sign(st, B.quarry - 12, board('КАРЬЕР', '#6a5030', '#f0e4c8', 128, 32), 1.2, 0.3, 1.9, 1, sideOf(q, B.quarry));
      const pit = g.quarryPit;
      clear(pit.x, pit.z, pit.r + 20);
      // the sand itself: a skin laid over the pit's floor and walls (the terrain's grass texture would turn any tint olive)
      {
        const R = pit.r + 6;
        const geo = new THREE.RingGeometry(0.5, R, 36, 12);
        geo.rotateX(-Math.PI / 2);
        const pos = geo.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          const x = pit.x + pos.getX(i), z = pit.z + pos.getZ(i);
          pos.setXYZ(i, x, g.terrainAt(x, z) + 0.06, z);
        }
        geo.computeVertexNormals();
        b.add('flat', geo, undefined, '#d9be84');
      }
      for (let i = 0; i < 4; i++) {
        const a = 0.6 + i * 1.3, d = pit.r * 0.55;
        const x = pit.x + Math.cos(a) * d, z = pit.z + Math.sin(a) * d;
        const rad = rand(r, 3, 5.5);
        b.add('flat', new THREE.ConeGeometry(rad, rad * 0.55, 10), T({ x, y: g.terrainAt(x, z) - 0.2, z, rot: 0 }, 0, rad * 0.27, 0), '#cfb47c');
        cols.push({ x, z, r: rad * 0.8, hw: 0, hd: 0, rot: 0, box: false, soft: true });
      }
      const ex = on(q, q.length - 6, 9, false, 1.1);
      ex.y -= 0.1;
      b.add('rust', boxGeo(2.6, 0.9, 4.2), T(ex, 0, 0.45, 0), '#7a5a40');
      b.add('rust', boxGeo(2.4, 1.0, 3.2), T(ex, 0, 1.4, -0.3), '#8a6040');
      b.add('rust', boxGeo(1.4, 1.5, 1.5), T(ex, -0.4, 2.6, 0.5), '#8e6a48');
      b.add('rust', boxGeo(0.45, 0.45, 6.5), T(ex, 0.6, 2.9, 3.6, -0.55, 0, 0), '#6e4e36');
      b.add('rust', boxGeo(0.4, 0.4, 3.4), T(ex, 0.6, 2.4, 7.4, 0.9, 0, 0), '#6e4e36');
      b.add('rust', boxGeo(1.2, 0.9, 1.0), T(ex, 0.6, 0.8, 8.4, 0.3, 0, 0), '#5e4430');
      cols.push(boxCollider(ex, 0, 0, 2.8, 4.4));
    }

    // ---- the lake: water, a jetty from the shore by the track, a boat turned over, a fisherman
    {
      const L = g.lake;
      const water = new THREE.Mesh(new THREE.CircleGeometry(L.r + 4, 48), this.waterMat);
      water.rotation.x = -Math.PI / 2;
      water.position.set(L.x, L.y, L.z);
      this.group.add(water);
      const lf = st.frame(B.lake);
      const dx = lf.x - L.x, dz = lf.z - L.z, dl = Math.hypot(dx, dz);
      const ux = dx / dl, uz = dz / dl;
      // the jetty: planks on posts from the shore out over the water, toward the lake's middle
      const jp: Place = { x: L.x + ux * (L.r - 3), y: L.y + 0.45, z: L.z + uz * (L.r - 3), rot: Math.atan2(ux, uz) };
      b.add('planks', boxGeo(1.4, 0.08, 11), T(jp, 0, 0, 0), '#8a7a62');
      for (const lz of [-5, -1.5, 2, 5]) for (const lx of [-0.6, 0.6]) b.add('boards', boxGeo(0.1, 1.6, 0.1), T(jp, lx, -0.7, lz), '#4a3e30');
      const fisher = makeMan('#5a6a50', '#2e2a30', '#6a5a4a');
      const fp = local(jp, 0.2, -4.4);
      fisher.group.position.set(fp.x, L.y + 0.49, fp.z);
      fisher.group.rotation.y = jp.rot + Math.PI;
      this.group.add(fisher.group);
      this.people.push(fisher);
      this.lakeFisher = fisher;
      // his rod, out over the water
      const rod = local(jp, 0.5, -5.2);
      b.add('flat', new THREE.CylinderGeometry(0.012, 0.02, 3.4, 4), T({ ...rod, y: L.y + 1.3 }, 0, 0, -1.2, -0.95, 0, 0), '#3a2e22');
      // a boat bottom-up on the grass, a bench, an old fire ring
      const shore = (lat: number, out: number): Place => {
        const px = -uz, pz = ux;
        const x = L.x + ux * (L.r + out) + px * lat, z = L.z + uz * (L.r + out) + pz * lat;
        return { x, y: g.terrainAt(x, z), z, rot: Math.atan2(ux, uz) };
      };
      const boat = shore(9, 3);
      // the upper half of a cylinder laid along the shore: a hull, keel up
      b.add('boards', new THREE.CylinderGeometry(0.62, 0.62, 3.8, 8, 1, false, -Math.PI / 2, Math.PI), T(boat, 0, 0.05, 0, -Math.PI / 2, 0, 0), '#4a6a7a');
      cols.push(boxCollider(boat, 0, 0, 1.3, 3.9));
      bench(b, shore(-7, 6));
      const fire = shore(-4, 9);
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        b.add('flat', new THREE.DodecahedronGeometry(0.18, 0), T(fire, Math.cos(a) * 0.55, 0.08, Math.sin(a) * 0.55), '#7a7a72');
      }
      b.add('flat', boxGeo(0.7, 0.06, 0.7), T(fire, 0, 0.03, 0), '#2a2620');
      sign(st, B.lake - 60, this.signMat(blueSign(['оз. Кайынкуль'])), 2.0, 0.5, 2.0);
    }

    // ---- the pioneer camp «Звёздочка», closed since '92: gate and fence, the dormitories, the flagpole, a caretaker
    {
      const cr = g.branchSpurs.find((x) => x.id === 'camp-road')!;
      const end = cr.length;
      sign(st, B.camp - 14, board('П/Л «ЗВЁЗДОЧКА»', '#9a2a22', '#f2e8d8', 192, 40), 1.6, 0.36, 2.0, 2, sideOf(cr, B.camp));
      // the gate across the end of the track, facing up it
      const gp = on(cr, end - 1, 0, false, Math.PI);
      signPost(b, gp, board('ЗВЁЗДОЧКА', '#b0302a', '#f4ecd8', 256, 48), 6.2, 1.0, 3.6, 2);
      // the camp's own frame: local +Z away from the gate, into the camp
      const cp: Place = { ...gp, rot: gp.rot + Math.PI };
      const inner = (lx: number, lz: number, rot = 0) => local(cp, lx, lz, rot);
      clear(inner(0, 22).x, inner(0, 22).z, 42);
      for (const side of [-1, 1]) {
        const fp = inner(side * 13, 0.2);
        fence(b, fp, 18, r);
        this.colliders.add({ x: fp.x, z: fp.z, r: 9.3, hw: 9, hd: 0.15, rot: fp.rot, box: true });
        post(inner(side * 2.2, 0).x, inner(side * 2.2, 0).z);
      }
      // the dormitories: long timber blocks with faded paint, roofs of grey slate
      const tints = ['#8fa8c0', '#a8c094', '#c8b888', '#a8b4c0'];
      [[-11, 16], [11, 16], [-11, 32], [11, 32]].forEach(([lx, lz], i) => {
        const hp = { ...inner(lx, lz, Math.PI / 2), y: inner(lx, lz).y };
        b.add('boards', boxGeo(11, 2.8, 5), T(hp, 0, 1.3, 0), tints[i]);
        b.add('slate', boxGeo(11.6, 0.07, 3.2), T(hp, 0, 3.15, 1.3, 0.5, 0, 0), '#9a9a92');
        b.add('slate', boxGeo(11.6, 0.07, 3.2), T(hp, 0, 3.15, -1.3, -0.5, 0, 0), '#9a9a92');
        for (const wx of [-3.6, -1.2, 1.2, 3.6]) b.add('flat', boxGeo(0.9, 0.8, 0.04), T(hp, wx, 1.6, 2.52), '#2e3a44');
        cols.push(boxCollider(hp, 0, 0, 11, 5));
      });
      // the parade ground: the flagpole and its stand for the morning line-up, a sun shelter, the slogan
      const flag = inner(0, 24);
      b.add('flat', new THREE.CylinderGeometry(0.05, 0.07, 9, 6), T(flag, 0, 4.5, 0), '#c8c8c0');
      b.add('flat', boxGeo(2.4, 0.4, 1.4), T(flag, 0, 0.2, 0), '#b8b4a8');
      post(flag.x, flag.z, 0.6);
      const mush = inner(6, 9);
      b.add('flat', new THREE.CylinderGeometry(0.1, 0.1, 2.2, 6), T(mush, 0, 1.1, 0), '#c8c0b0');
      b.add('flat', new THREE.ConeGeometry(1.5, 0.9, 10), T(mush, 0, 2.5, 0), '#b8443a');
      post(mush.x, mush.z);
      signPost(b, inner(-6, 9, Math.PI), board('БУДЬ ГОТОВ!', '#b0302a', '#f4ecd8', 160, 40), 2.4, 0.6, 1.6, 2);
      // the caretaker's hut by the gate, and the caretaker
      shed(b, inner(-6, 3.5), r, cols);
      const mp = inner(1.6, 1.8);
      const keeper = makeMan('#4a5240', '#2e2a30', '#9a9488');
      keeper.group.position.set(mp.x, mp.y, mp.z);
      keeper.group.rotation.y = cp.rot + Math.PI;
      this.group.add(keeper.group);
      this.people.push(keeper);
      this.stops.push({ id: 'camp', name: 'Пионерлагерь «Звёздочка»', s: g.marks.junction - 1 + B.camp * 1e-4, pos: new THREE.Vector3(mp.x, mp.y, mp.z), person: keeper,
        speaker: 'Михалыч, сторож лагеря', line: 'О, почта! Сюда уж лет пять никто не заезжал, кроме меня и ворон. Давай газеты — почитаю горнисту. Он у нас один остался, гипсовый.',
        cargo: '', done: false, branch: true });
    }

    // ---- Kainly: houses along the end of the road, the mosque, the medical post's Farida-apa by the bus stop
    {
      this.buildVillage(b, r, B.kaiStart, B.end - 15, B.kaiStop, [-1, 1], st, 'folk');
      const half = st.zoneAt(B.kaiStop).width / 2;
      sign(st, B.kaiStart - 10, this.signMat(settlementSign('Кайынлы', false)), 2.2, 0.82, 2.1, 2);
      busStop(b, on(st, B.kaiStop - 14, half + 3.8), cols);
      // the wooden mosque behind the stop: a white prayer house, green iron roof, an octagonal minaret with a crescent
      const mq = on(st, B.kaiStop + 4, half + 22);
      mq.y = this.groundMin(mq, 10, 12);
      clear(mq.x, mq.z, 16);
      b.add('boards', boxGeo(9, 3.6, 11), T(mq, 0, 1.7, 0), '#e6e0d0');
      // two roof slopes meeting in a ridge along the hall
      for (const sx of [-1, 1]) b.add('metalRoof', boxGeo(5.6, 0.08, 11.8), T(mq, sx * 2.35, 4.85, 0, 0, 0, -sx * 0.55), '#4a7a5a');
      for (const wz of [-3.5, 0, 3.5]) for (const sx of [-1, 1]) b.add('flat', boxGeo(0.04, 1.3, 0.9), T(mq, sx * 4.52, 2.0, wz), '#3a5a6a');
      const mn = local(mq, 0, 4.2);
      mn.y = mq.y;
      b.add('boards', new THREE.CylinderGeometry(1.05, 1.2, 3.2, 8), T(mn, 0, 5.4, 0), '#e6e0d0');
      b.add('flat', new THREE.CylinderGeometry(1.5, 1.5, 0.18, 8), T(mn, 0, 7.1, 0), '#4a7a5a');
      b.add('boards', new THREE.CylinderGeometry(0.75, 0.85, 2.4, 8), T(mn, 0, 8.4, 0), '#e6e0d0');
      b.add('metalRoof', new THREE.ConeGeometry(0.95, 3.2, 8), T(mn, 0, 11.2, 0), '#4a7a5a');
      b.add('flat', new THREE.CylinderGeometry(0.03, 0.03, 1.0, 4), T(mn, 0, 13.2, 0), '#d8b850');
      b.add('flat', new THREE.TorusGeometry(0.28, 0.045, 4, 10, Math.PI * 1.5), T(mn, 0, 13.85, 0, 0, 0, Math.PI * 0.5), '#d8b850');
      cols.push(boxCollider(mq, 0, 0, 9, 11));
      const fp = on(st, B.kaiStop, half + 2.3);
      const farida = makePerson('#3a5a6a', '#e0c050', true, 'dress');
      farida.group.position.set(fp.x, fp.y, fp.z);
      farida.group.rotation.y = fp.rot;
      this.group.add(farida.group);
      this.people.push(farida);
      this.stops.push({ id: 'kainly', name: 'Кайынлы', s: g.marks.junction - 1 + B.kaiStop * 1e-4, pos: new THREE.Vector3(fp.x, fp.y, fp.z), person: farida,
        speaker: 'Фарида-апа, медпункт', line: 'Әйдә, улым, почта килде! Рәхмәт. Чай эчеп китәсеңме? Чак-чак свежий, сама пекла — бери, бери, не стесняйся.',
        cargo: '', done: false, branch: true });
    }
    cols.forEach((c) => this.colliders.add(c));
  }

  /**
   * Wooden two-direction signposts at both ends of the field link and the birch shelterbelt
   * planted in readable rows with gaps along the agricultural fields.
   */
  private buildFieldRoadScenery(b: Bucket): void {
    const g = this.ground;
    const quarry = g.branchSpurs.find((r) => r.id === 'quarry')!;
    const forestry = g.sideRoads.find((r) => r.id === 'forestry-ring')!;
    const { quarryS, quarrySide, forestryS, forestrySide } = g.fieldLink;
    const fr = mulberry32(250902);

    const woodSign = (p: Place, front: [string, 'left' | 'right' | 'up'][], back: [string, 'left' | 'right' | 'up'][], w = 1.9, h = 0.72, height = 2.05) => {
      b.add('boards', boxGeo(0.14, height + h / 2 + 0.12, 0.14), T(p, 0, (height + h / 2 + 0.12) / 2, 0), '#694e35');
      b.add('boards', boxGeo(0.24, 0.06, 0.24), T(p, 0, height + h / 2 + 0.14, 0), '#563e29');
      b.add('boards', boxGeo(w + 0.06, h + 0.06, 0.06), T(p, 0, height, 0), '#543c27');
      b.add(this.signMat(woodDirectionSign(front)), planeGeo(w, h), T(p, 0, height, 0.036));
      b.add(this.signMat(woodDirectionSign(back)), planeGeo(w, h), T(p, 0, height, -0.036, 0, Math.PI, 0));
      this.colliders.add({ x: p.x, z: p.z, r: 0.22, hw: 0, hd: 0, rot: 0, box: false });
      this.exclusions.push({ x: p.x, z: p.z, r: 5 });
    };

    // One board on the far shoulder of each T-junction can be read from either approach.
    const junctionSign = (host: Road, s: number, turn: number, destination: string, ahead: string, back: string) => {
      const f = host.frame(s);
      const lat = -turn * (host.zoneAt(s).width / 2 + 1.4);
      const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
      const rot = Math.atan2(-f.tx, -f.tz);
      woodSign({ x, y: g.terrainAt(x, z), z, rot },
        [[destination, turn > 0 ? 'right' : 'left'], [ahead, 'up']],
        [[destination, turn > 0 ? 'left' : 'right'], [back, 'up']]);
      this.exclusions.push({ x: f.x, z: f.z, r: 11 });
    };
    junctionSign(quarry, quarryS, quarrySide, 'ЛЕСНИЧЕСТВО', 'КАРЬЕР', 'КАЙЫНЛЫ');
    junctionSign(forestry, forestryS, forestrySide, 'КАРЬЕР', 'ЗАРЕЧЬЕ', 'ЛЕСНИЧЕСТВО');

    // Shelterbelt: 3 readable rows of birches & undergrowth bushes with gaps showing the far field
    const fb = g.fieldBelt;
    const rows = [fb.beltPerp - 4.5, fb.beltPerp, fb.beltPerp + 4.5];
    for (let ri = 0; ri < rows.length; ri++) {
      const perpBase = rows[ri];
      const stagger = (ri % 2) * 3.6;
      for (let d = stagger; d <= fb.len; d += 7.5) {
        const u = d / fb.len;
        if (fb.gaps.some(([a, bGap]) => u >= a && u <= bGap)) continue;
        if (fr() < 0.08) continue;
        const along = d + (fr() - 0.5) * 2.0;
        const perp = perpBase + (fr() - 0.5) * 1.1;
        const x = fb.ax + fb.dx * along + fb.nx * perp;
        const z = fb.az + fb.dz * along + fb.nz * perp;
        const nr = g.nearestRoad(x, z, 8);
        if (nr && Math.abs(nr.lat) < nr.sample.road.zoneAt(nr.s).width / 2 + 3.4) continue;
        const h = ri === 1 ? rand(fr, 10.5, 15.5) : rand(fr, 8.5, 13.5);
        this.addTree('birch', x, z, h, fr, true);
        if ((ri === 0 || ri === 2) && fr() < 0.36) {
          const bx = x + fb.nx * (ri === 0 ? -1.4 : 1.4) + fb.dx * (fr() - 0.5) * 2.5;
          const bz = z + fb.nz * (ri === 0 ? -1.4 : 1.4) + fb.dz * (fr() - 0.5) * 2.5;
          const bnr = g.nearestRoad(bx, bz, 8);
          if (!bnr || Math.abs(bnr.lat) >= bnr.sample.road.zoneAt(bnr.s).width / 2 + 3.0) {
            this.addTree('bush', bx, bz, rand(fr, 2.2, 3.4), fr, true);
          }
        }
      }
    }
  }

  /**
   * The sawmill in the forest past Sosnovka: a board-fenced yard beside the track with an
   * open saw shed, a stack of sawlogs, boards drying, a heap of sawdust and the workers' hut. The
   * gate stands open onto the road — where, one day, the cars stand across it (SawmillBlock).
   */
  private buildSawmill(b: Bucket, r: RNG): void {
    const g = this.ground, s = g.marks.sawmill;
    const half = g.main.zoneAt(s).width / 2;
    const cols: Collider[] = [];
    const yard = this.place(s + 18, half + 17);
    yard.y = this.groundMin(yard, 22, 16);
    this.exclusions.push({ x: yard.x, z: yard.z, r: 22 });
    // yard frame: local +Z toward the road, X along it
    const c = Math.cos(yard.rot), sn = Math.sin(yard.rot);
    const at = (lx: number, lz: number, rot = 0): Place => {
      const x = yard.x + lx * c + lz * sn, z = yard.z - lx * sn + lz * c;
      return { x, y: g.terrainAt(x, z), z, rot: yard.rot + rot };
    };
    // the saw shed: four posts, a slate roof, the bench with its round blade
    const shedP = { ...at(0, -1), y: yard.y };
    for (const [px, pz] of [[-4.5, -2.8], [4.5, -2.8], [-4.5, 2.8], [4.5, 2.8]]) {
      b.add('boards', boxGeo(0.2, 3.3, 0.2), T(shedP, px, 1.6, pz), '#6a5440');
      const q = at(px, pz - 1);
      cols.push({ x: q.x, z: q.z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
    }
    b.add('slate', boxGeo(10.4, 0.07, 6.8), T(shedP, 0, 3.3, 0, 0.12, 0, 0), '#8e8e86');
    b.add('boards', boxGeo(7, 0.85, 1.1), T(shedP, 0, 0.42, 0), '#5a4a3a');
    b.add('flat', new THREE.CylinderGeometry(0.55, 0.55, 0.03, 18), T(shedP, 0.6, 1.0, 0, Math.PI / 2, 0, 0), '#a8aeb2');
    cols.push(boxCollider(shedP, 0, 0, 7, 1.1));
    // sawlogs waiting, stacked in rows
    const logs = { ...at(-9.5, -1), y: yard.y };
    for (let i = 0; i < 12; i++) {
      const row = i < 5 ? 0 : i < 9 ? 1 : 2;
      const k = i < 5 ? i : i < 9 ? i - 5 : i - 9;
      b.add('boards', new THREE.CylinderGeometry(0.3, 0.3, 7, 7), T(logs, -1.2 + k * 0.6 + row * 0.3, 0.3 + row * 0.52, 0, Math.PI / 2, 0, 0), '#8a6a4a');
    }
    cols.push(boxCollider(logs, 0, 0, 3.2, 7));
    // fresh boards on spacers, and the sawdust heap
    const boardsP = { ...at(7.5, 3.5), y: yard.y };
    b.add('planks', boxGeo(1.4, 0.9, 5.5), T(boardsP, 0, 0.45, 0), '#c0a078');
    cols.push(boxCollider(boardsP, 0, 0, 1.4, 5.5));
    const heap = at(7.5, -3);
    b.add('flat', new THREE.ConeGeometry(2.4, 1.5, 10), T(heap, 0, 0.7, 0), '#c8a46a');
    cols.push({ x: heap.x, z: heap.z, r: 2, hw: 0, hd: 0, rot: 0, box: false, soft: true });
    shed(b, at(-3, -10), r, cols);
    // board fence along the road with the gate open, and the board over it
    this.fenceAlong(b, s - 14, s + 2, half + 3, r, true);
    this.fenceAlong(b, s + 9, s + 40, half + 3, r, true);
    const tex = paint(160, 40, (cx, w, h) => {
      cx.fillStyle = '#5a4630'; cx.fillRect(0, 0, w, h);
      cx.fillStyle = '#e8dcc0'; cx.font = 'bold 22px "PT Sans Narrow", "Arial Narrow", sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
      cx.fillText('ПИЛОРАМА', w / 2, h / 2 + 1, w - 12);
    }, { repeat: false });
    signPost(b, this.place(s - 2, half + 2.2, false, Math.PI / 2), this.signMat(tex), 1.4, 0.35, 1.9, 2);
    cols.forEach((col) => this.colliders.add(col));
  }

  /**
   * The yard's frame (local +Z back down the lane to the road, the gate at z = +11, the lane's end at
   * +14), and the yard levelled to the lane's end before the terrain is built: the house stands on a
   * slope, and an unmade road's dead end would otherwise leave a step the van can't climb out of.
   */
  private yard!: { cx: number; cz: number; rot: number };
  /** Local (lx, lz) offset in the family's yard frame to world coordinates. */
  yardPoint(lx: number, lz: number): { x: number; y: number; z: number } {
    const { cx, cz, rot } = this.yard;
    const c = Math.cos(rot), sn = Math.sin(rot);
    const x = cx + lx * c + lz * sn, z = cz - lx * sn + lz * c;
    return { x, y: this.ground.terrainAt(x, z), z };
  }
  private planHome(): void {
    const g = this.ground;
    const lane = g.homeRoad.samples, end = lane[lane.length - 1];
    const rot = Math.atan2(-end.tx, -end.tz);
    const cx = end.x + end.tx * 14, cz = end.z + end.tz * 14;
    this.yard = { cx, cz, rot };
    // Grade the yard into the lane. The terrain itself supports the van across the gate.
    const y = end.y - 0.05;
    const c = Math.cos(rot), s = Math.sin(rot);
    g.addPad(cx + 0.5 * s, cz + 0.5 * c, rot, 13.6, 13.6, y, 12, Infinity, null);
  }

  /** Grade the foundations and approaches before building the terrain or placing props. */
  private planTown(): void {
    const g = this.ground, { post, hospital } = TOWN;
    const paving = this.townPaving = townPavements(g.main);
    const po = townPlace(g.main, post.s, post.lat, 'outbound');
    const hp = townPlace(g.main, hospital.turnS, -hospital.building);
    const bus = townPlace(g.main, TOWN.bus.s, 12);
    g.addPad(po.x, po.z, po.rot, 9, 6, townPavementHeight(paving.post, po.x, po.z), 7, Infinity, null);
    g.addPad(hp.x, hp.z, hp.rot, 11, 7, townPavementHeight(paving.hospitalCourt, hp.x, hp.z), 12, Infinity, null);
    g.addPad(bus.x, bus.z, bus.rot, 4, 11, townPavementHeight(paving.bus, bus.x, bus.z) + 0.08, 9, Infinity, null);
    for (const { at, width, depth, grade } of Object.values(paving)) {
      g.addPad(at.x, at.z, at.rot, width / 2, depth / 2, at.y, 12, Infinity, 'asphalt', grade);
    }
  }

  private townDriveAt(x: number, z: number, margin = 0): boolean {
    return !!this.townPaving && Object.values(this.townPaving).some(p => townPavementContains(p, x, z, margin));
  }

  private postBuilding(): Place {
    const { s, lat } = TOWN.post;
    const p = townPlace(this.ground.main, s, lat, 'outbound');
    p.y = this.groundMin(p, 16, 10);
    return p;
  }

  /**
   * The family's yard at the far end of the forest road, in Urmanly (Ground.buildHomeRoad): a picket
   * fence round it with the gate standing open, the blue mailbox and the house plate by the gate,
   * the house with a TV aerial, the grandfather's garage where the van is mended in the evenings, a
   * woodpile and a bench, and өләсәй and the grandfather by the porch; the village's yards along the
   * street before it, a neighbour at her gate. In the mornings the van stands in the yard (homePose);
   * the day's route sheet is at the post office in Klyuchevsk, a kilometre away through the wood.
   */
  private buildHome(b: Bucket, r: RNG): void {
    const g = this.ground, road = g.homeRoad;
    const cols: Collider[] = [];
    const lane = road.samples, end = lane[lane.length - 1];
    const { cx, cz, rot } = this.yard;
    const c = Math.cos(rot), sn = Math.sin(rot);
    const at = (lx: number, lz: number, turn = 0): Place => {
      const x = cx + lx * c + lz * sn, z = cz - lx * sn + lz * c;
      return { x, y: g.terrainAt(x, z), z, rot: rot + turn };
    };
    const yard = at(0, 0);
    this.exclusions.push({ x: yard.x, z: yard.z, r: 21 });
    for (let i = 0; i < lane.length; i += 4) this.exclusions.push({ x: lane[i].x, z: lane[i].z, r: 6 });
    const fenceAt = (lx: number, lz: number, len: number, turn: number) => {
      const p = at(lx, lz, turn);
      fence(b, p, len, r);
      cols.push({ x: p.x, z: p.z, r: len / 2 + 0.3, hw: len / 2, hd: 0.15, rot: p.rot, box: true });
    };
    // the fence: the front either side of the gate, the sides and the back
    fenceAt(-7.7, 11, 10.6, 0);
    fenceAt(7.7, 11, 10.6, 0);
    fenceAt(-13, -1, 24, Math.PI / 2);
    fenceAt(13, -1, 24, Math.PI / 2);
    fenceAt(0, -13, 26, 0);
    // the gate: posts, a beam high enough for the van under a little iron roof, both leaves swung open
    // into the yard, their painted faces (the rising sun, the rhombs) turned to each other across the way
    const fm = this.folk[1];
    for (const x of [-2.5, 2.5]) {
      const gp = at(x, 11);
      b.add('flat', boxGeo(0.24, 2.9, 0.24), T(gp, 0, 1.45, 0), fm.base);
      b.add('flat', boxGeo(0.3, 0.12, 0.3), T(gp, 0, 2.95, 0), fm.trim);
      cols.push({ x: gp.x, z: gp.z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
      const leaf = at(x * 0.96, 9.8, Math.PI / 2);
      b.add('boards', boxGeo(2.3, 1.7, 0.06, 1), T(leaf, 0, 1.0, 0), fm.base);
      const u0 = x < 0 ? 56 / 256 : 156 / 256;
      b.add(fm.gate, planeGeo(2.3, 1.7, u0, 0, u0 + 100 / 256, 1), x > 0 ? T(leaf, 0, 1.0, -0.04, 0, Math.PI, 0) : T(leaf, 0, 1.0, 0.04));
      cols.push(boxCollider(leaf, 0, 0, 2.3, 0.2));
    }
    b.add('flat', boxGeo(5.6, 0.16, 0.3), T(at(0, 11), 0, 2.85, 0), fm.trim);
    for (const s2 of [-1, 1]) b.add('metalRoof', boxGeo(5.9, 0.05, 0.62), T(at(0, 11), 0, 3.3, s2 * 0.26, s2 * 0.6, 0, 0), '#4f7a4a');
    // the house: a log house with carved blue window surrounds and a sun on the gable, the aerial on
    // its roof, the glazed veranda toward the yard; a bench by the porch
    const hp = at(-5, -6.5);
    hp.y = yard.y;
    folkHouse(b, hp, r, fm, cols, { yard: 1, lit: true, w: 6.4, d: 8, aerial: true });
    bench(b, at(-8.5, -1.3));

    g.urmanlyStreet.setHouseYard(at(-4.5, -6.5));
    g.urmanlyStreet.addApproach(at(0, 11), at(0, 21), at(0.55, -1.5), 'home');

    // wooden boardwalks (деревянные мостки) across the muddy yard
    b.add('planks', boxGeo(0.85, 0.06, 5.0), T(at(-0.8, -1.8), 0, 0.04, 0), '#6c5844');
    b.add('planks', boxGeo(5.2, 0.06, 0.85), T(at(2.5, -1.8), 0, 0.04, 0), '#6c5844');

    // rustic chopping block with axe and birch firewood
    const cb = at(-3.6, 1.8);
    b.add('logs', new THREE.CylinderGeometry(0.32, 0.35, 0.68, 8), T(cb, 0, 0.34, 0), '#7a664e');
    b.add('boards', boxGeo(0.04, 0.75, 0.03), T(cb, 0, 0.85, 0, 0.25, 0, 0.15), '#8a7256');
    b.add('flat', boxGeo(0.04, 0.14, 0.18), T(cb, 0, 0.69, 0.04, 0.25, 0, 0.15), '#3c4046');
    b.add('boards', new THREE.CylinderGeometry(0.08, 0.08, 0.52, 6), T(at(-3.1, 1.9), 0, 0.08, 0, 0, 0.4, Math.PI / 2), '#a89882');
    b.add('boards', new THREE.CylinderGeometry(0.09, 0.09, 0.48, 6), T(at(-3.3, 2.3), 0, 0.09, 0, 0, -0.6, Math.PI / 2), '#a89882');
    b.add('boards', new THREE.CylinderGeometry(0.07, 0.07, 0.50, 6), T(at(-3.8, 2.4), 0, 0.07, 0, 0, 1.1, Math.PI / 2), '#a89882');
    b.add('boards', new THREE.CylinderGeometry(0.08, 0.08, 0.55, 6), T(at(-4.0, 1.6), 0, 0.08, 0, 0, -0.2, Math.PI / 2), '#a89882');
    cols.push({ x: cb.x, z: cb.z, r: 0.45, hw: 0, hd: 0, rot: 0, box: false });

    // wooden doghouse by the front fence
    const dh = at(-6.8, 8.2);
    b.add('boards', boxGeo(0.95, 0.8, 1.1), T(dh, 0, 0.4, 0), '#7c6648');
    b.add('slate', boxGeo(1.15, 0.05, 1.25), T(dh, -0.26, 0.95, 0, 0, 0, 0.5), '#8a8880');
    b.add('slate', boxGeo(1.15, 0.05, 1.25), T(dh, 0.26, 0.95, 0, 0, 0, -0.5), '#8a8880');
    b.add('flat', planeGeo(0.38, 0.46), T(dh, 0, 0.32, 0.56), '#1e1c18');
    b.add('flat', new THREE.CylinderGeometry(0.14, 0.11, 0.09, 8), T(dh, 0.2, 0.05, 0.8), '#6a727a');
    cols.push(boxCollider(dh, 0, 0, 1.0, 1.2));

    // shadoof well (журавль) in the yard
    shadoof(b, at(-9.5, 2.5, Math.PI / 5), cols);

    // water barrel catching rainwater under the veranda corner, and bucket
    const wb = at(0.9, -5.2);
    b.add('rust', new THREE.CylinderGeometry(0.35, 0.32, 0.95, 10), T(wb, 0, 0.48, 0), '#3d5248');
    b.add('mud', new THREE.CylinderGeometry(0.33, 0.33, 0.02, 10), T(wb, 0, 0.92, 0), '#283832');
    b.add('flat', new THREE.CylinderGeometry(0.14, 0.11, 0.32, 8), T(at(-0.8, -3.4), 0, 0.16, 0), '#3b6a8a');
    cols.push({ x: wb.x, z: wb.z, r: 0.4, hw: 0, hd: 0, rot: 0, box: false });

    // Keep the geese on the grass between the van's lane and the path to the house.
    const pecking = at(-3.2, 4.2), watching = at(-4.0, 4.8);
    this.spawnAnimal('goose', pecking.x, pecking.z, pecking.rot, 1.4, { peck: true });
    this.spawnAnimal('goose', watching.x, watching.z, watching.rot, 1.4);

    // the garage: a corrugated-iron box with a pitched roof, its doors to the yard
    const gp = at(7.5, -5.5);
    gp.y = yard.y;
    b.add('concrete', boxGeo(4.2, 2.0, 6.4), T(gp, 0, -0.9, 0), '#6c6e72');
    b.add('metalRoof', boxGeo(4, 2.5, 6.2), T(gp, 0, 1.2, 0), '#7a8a96');
    b.add('slate', boxGeo(4.6, 0.07, 7), T(gp, 0, 2.6, 0, 0.12, 0, 0), '#9a9a92');
    b.add('flat', boxGeo(3.2, 2.1, 0.06), T(gp, 0, 1.05, 3.12), '#5a6a74');
    cols.push(boxCollider(gp, 0, 0, 4, 6.2));

    // spare tyres and wooden ladder leaning against the garage wall
    b.add('flat', new THREE.TorusGeometry(0.42, 0.14, 8, 16), T(at(5.4, -2.3), 0, 0.42, 0, 0, 0.2, 0.15), '#26282a');
    b.add('flat', new THREE.TorusGeometry(0.42, 0.14, 8, 16), T(at(5.7, -2.2), 0, 0.42, 0, 0, 0.2, 0.12), '#202224');
    b.add('boards', boxGeo(0.05, 2.6, 0.05), T(at(6.2, -2.35), -0.2, 1.25, 0, -0.25, 0, 0), '#6c5c46');
    b.add('boards', boxGeo(0.05, 2.6, 0.05), T(at(6.2, -2.35), 0.2, 1.25, 0, -0.25, 0, 0), '#6c5c46');
    for (let li = 0; li < 5; li++) b.add('boards', boxGeo(0.4, 0.04, 0.04), T(at(6.2, -2.35), 0, 0.4 + li * 0.45, 0.2 - li * 0.1), '#6c5c46');

    // shrubs and lilac bushes along the fence
    for (const lx of [-10, -8, 6, 9.5]) b.add('flat', new THREE.SphereGeometry(0.75, 6, 5), T(at(lx, 10.2), 0, 0.65, 0), '#3e5c32');
    for (const lz of [4, 6.5, -2]) b.add('flat', new THREE.SphereGeometry(0.85, 6, 5), T(at(-12.2, lz), 0, 0.75, 0), '#38542c');
    this.addTree('birch', at(-10.5, 6.5).x, at(-10.5, 6.5).z, 12, r, true);
    // the woodpile along the back fence
    const wp = at(-9, -11.6);
    for (let i = 0; i < 3; i++) b.add('boards', new THREE.CylinderGeometry(0.16, 0.16, 5, 6), T(wp, 0, 0.2 + i * 0.3, -i * 0.05, 0, 0, Math.PI / 2), '#8a6a4a');
    b.add('slate', boxGeo(5.4, 0.05, 1.2), T(wp, 0, 1.1, 0, 0.15, 0, 0), '#8a8a82');
    cols.push(boxCollider(wp, 0, 0, 5.2, 0.9));
    // where the van stands to be mended in the evenings: before the garage doors, nose to them
    { const gf = at(7.5, 1.2); this.garageFront = { x: gf.x, z: gf.z, yaw: rot }; }
    // the bathhouse in the back corner, the grandfather's hives along the side fence, a starling house
    munca(b, at(10.8, -10.8), r, cols);
    hives(b, at(11.4, 2.5, -Math.PI / 2), 3, r, cols);
    birdhouse(b, at(-11.6, 8.5));
    // the kitchen garden behind the back fence (the potatoes in their rows), and last year's hay beside it
    this.gardenBed(b, at(-1, -19.5), 16, 9);
    for (const [lx, lz] of [[9.5, -28], [-8.5, -29]]) haystack(b, at(lx, lz), r, cols);
    // birches either side of the gate, outside
    this.addTree('birch', at(-5.5, 14).x, at(-5.5, 14).z, rand(r, 11, 14), r, true);
    this.addTree('birch', at(6.5, 15).x, at(6.5, 15).z, rand(r, 10, 13), r, true);
    // the van's place in the mornings: inside the gate, nose to it and square on it (the opening between
    // the open leaves is ~4.6 m), clear of the two at the porch
    const vp = at(0.3, 4);
    this.homePose = { x: vp.x, z: vp.z, yaw: Math.atan2(end.tx, end.tz) };
    // by the gate: the blue mailbox on its post and the house plate on the fence
    {
      const mp = at(3.4, 11.6);
      b.add('flat', boxGeo(0.08, 1.1, 0.08), T(mp, 0, 0.55, 0), '#5c5040');
      b.add('flat', boxGeo(0.42, 0.5, 0.24), T(mp, 0, 1.3, 0), '#2a5aa8');
      b.add('flat', boxGeo(0.3, 0.03, 0.02), T(mp, 0, 1.42, 0.125), '#1a2a48');
      cols.push({ x: mp.x, z: mp.z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
      const tex = paint(160, 48, (cx2, w, h) => {
        cx2.fillStyle = '#2a4a8a'; cx2.fillRect(0, 0, w, h);
        cx2.strokeStyle = '#e8ecf0'; cx2.lineWidth = 3; cx2.strokeRect(4, 4, w - 8, h - 8);
        cx2.fillStyle = '#e8ecf0'; cx2.font = 'bold 20px "PT Sans Narrow", "Arial Narrow", sans-serif'; cx2.textAlign = 'center'; cx2.textBaseline = 'middle';
        cx2.fillText('ЛЕСНАЯ · 14', w / 2, h / 2 + 1, w - 14);
      }, { repeat: false });
      signPost(b, at(-4.2, 11.3), this.signMat(tex), 0.9, 0.27, 1.5, 1);
    }
    // Urmanly: a Bashkir aul of a dozen yards along the last stretch of the road (buildUrmanly), the
    // signs at either end of the street
    {
      const hm = g.homeMarks, L = road.length;
      this.buildUrmanly(b, r, cols);
      const half = road.zoneAt(hm.village).width / 2;
      const sign = (s: number, side: number, exit: boolean) => {
        const f = road.frame(s), lat = side * (half + 1.8);
        const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
        const rot = side > 0 ? Math.atan2(-f.tx, -f.tz) : Math.atan2(f.tx, f.tz);
        signPost(b, { x, y: g.terrainAt(x, z), z, rot }, this.signMat(settlementSign('Урманлы', exit)), 2.2, 0.82, 2.1, 2);
        cols.push({ x, z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
      };
      sign(hm.village - 6, 1, false);
      sign(hm.village - 2, -1, true);
      // the neighbour at her gate, who sees the post van off every morning (the first morning's horn lesson)
      const np = this.placeOn(road, this.villageHomes.find(h => h.id === 'mityai')?.s ?? L - 120, half + 3.4);
      const apai = makePerson('#4a5a3a', '#d8c8a0', false, 'dress');
      apai.group.position.set(np.x, np.y, np.z);
      apai.group.rotation.y = np.rot;
      this.group.add(apai.group);
      this.people.push(apai);
      this.greeters.push(apai);
      cols.push({ x: np.x, z: np.z, r: 0.35, hw: 0, hd: 0, rot: 0, box: false });
    }
    // өләсәй by the porch, and the grandfather by her, leaning on his stick
    const pp = at(-3.4, -0.6);
    const ebi = new Person('olosay', {});
    ebi.group.position.set(pp.x, pp.y, pp.z);
    ebi.group.rotation.y = pp.rot;
    this.group.add(ebi.group);
    this.people.push(ebi);
    cols.push({ x: pp.x, z: pp.z, r: 0.35, hw: 0, hd: 0, rot: 0, box: false });
    this.home = { pos: new THREE.Vector3(pp.x, pp.y, pp.z), person: ebi, s: road.length };
    const kp = at(-1.8, -0.2);
    const kartatay = new Person('kartatay', {});
    kartatay.group.position.set(kp.x, kp.y, kp.z);
    kartatay.group.rotation.y = kp.rot;
    this.group.add(kartatay.group);
    this.people.push(kartatay);
    b.add('flat', new THREE.CylinderGeometry(0.018, 0.022, 0.95, 5), T(kp, -0.32, 0.47, 0.18, 0.12, 0, 0.1), '#5a4632');
    cols.push({ x: kp.x, z: kp.z, r: 0.35, hw: 0, hd: 0, rot: 0, box: false });
    this.greeters.push(ebi, kartatay);
    this.home.grandpa = kartatay;
    cols.forEach((col) => this.colliders.add(col));
  }

  /**
   * Urmanly's street, a Bashkir aul in the forest (Urmanly.ts). Each yard: a log house gable-end to
   * the street behind a little picket palisade with a rowan in it, the painted gates beside it and
   * a board fence on to the next yard; behind, the barn and the woodpile, then the kitchen garden
   * with a haystack, hives, the bathhouse at the bottom and birches. One house stands empty. At the
   * bottom of the street the spring under its roof with geese about it; halfway up on the left the
   * wooden mosque, on the right the shadoof well; hay meadows behind the gardens, and before the
   * village, in a clearing in the wood, the cemetery under its birches.
   */
  readonly villageHomes: { id: 'mityai' | 'rinat' | 'rafail' | 'alia'; s: number; side: number }[] = [];

  private buildUrmanly(b: Bucket, r: RNG, cols: Collider[]): void {
    const g = this.ground, road = g.homeRoad, L = road.length, v = g.homeMarks.village;
    const from = v + 6, to = L - 36;
    const half = road.zoneAt(v + 20).width / 2;
    /** The street fence line, metres from the road's centre. */
    const FL = half + 4.6;
    const on = (s: number, lat: number, face = true, turn = 0) => this.placeOn(road, s, lat, face, turn);
    const tree = (kind: TreeKind, p: { x: number; z: number }, h: number) => this.addTree(kind, p.x, p.z, h, r, true);
    const clear = (p: { x: number; z: number }, rad: number) => this.exclusions.push({ x: p.x, z: p.z, r: rad });
    /** A fence running back from the street between two yards: boards along the yard, picket along the garden. */
    const sideFence = (s: number, side: number) => {
      for (const [l0, len, solid] of [[FL, 15, true], [FL + 15, 26, false]] as [number, number, boolean][]) {
        const fp = on(s, side * (l0 + len / 2), false);
        if (solid) boardFence(b, fp, len, r); else fence(b, fp, len, r);
        cols.push({ x: fp.x, z: fp.z, r: len / 2 + 0.3, hw: len / 2, hd: 0.15, rot: fp.rot, box: true });
      }
    };
    // the neighbour who sees the van off (the first morning's horn lesson) and the shadoof: keep the verge clear by them
    const neighbourS = L - 120, shadoofS = v + 104;
    const springS = v + 14;
    const verge = (s: number, side: number) => side > 0 && (Math.abs(s - neighbourS) < 5 || Math.abs(s - shadoofS) < 7);
    let abandonedDone = false;

    for (const side of [-1, 1]) {
      // on the left the street starts past the spring
      let s = side < 0 ? v + 27 : from + 2;
      let i = side > 0 ? 1 : 0;
      let mosqueDone = side > 0;
      sideFence(s, side);
      while (s < to - 14) {
        // the mosque's lot, halfway up the left side
        if (!mosqueDone && s > v + 78) {
          mosqueDone = true;
          this.mosqueLot(b, r, cols, s, s + 30, side, FL);
          s += 30;
          sideFence(s, side);
          continue;
        }
        let plotW = rand(r, 21, 26);
        const mansion = side > 0 && s <= L - 270 && s + plotW > L - 270;
        if (mansion) {
          plotW = 36;
          const hs = s + 9, gs = s + 25;
          const hp = on(hs, FL + 9);
          hp.y = this.groundMin(hp, 11.5, 10.5);
          brickMansion(b, hp, cols);
          const gate = on(gs, FL);
          mansionGate(b, gate, cols);
          this.streetApproach(gs, side, gate, 'wide', 0.15);
          // Posts stand at ±3.7 and are 0.65 thick; the run tucks into them and into the side fences.
          this.fenceAlong(b, s + .05, gs - 4, FL, r, true, road);
          this.fenceAlong(b, gs + 4, s + plotW - .05, FL, r, true, road);
          const cp = on(gs, FL - 2.4, false);
          cols.push(this.parkedMansionSuv(b, cp));
          b.add('brickRed', boxGeo(2.1, .8, 1.1), T(on(s + 33, FL + 8), 0, .4, 0));
          clear(on(s + 18, FL + 19), 25);
          this.villageHomes.push({ id: 'rafail', s: gs, side });
          s += plotW;
          sideFence(s, side);
          continue;
        }
        if (to - (s + plotW) < 14) plotW = to - s;
        const scheme = this.folk[Math.floor(r() * this.folk.length)];
        const aliaHome = side > 0 && s <= L - 215 && s + plotW > L - 215;
        const m = aliaHome ? {...scheme,base:'#83a9b6',trim:'#eee5cb'} : scheme;
        const abandoned = !abandonedDone && side < 0 && mosqueDone && !(s <= L - 185 && s + plotW > L - 185);
        if (abandoned) abandonedDone = true;
        // the house at the near end of the plot and the gates after it, or the other way about
        const flip = i++ % 2 === 1;
        const w = rand(r, 6.4, 7.2), d = rand(r, 7.6, 9), gw = 5.1;
        const hs = flip ? s + plotW - 1.6 - w / 2 : s + 1.6 + w / 2;
        const gs = flip ? hs - w / 2 - 0.3 - gw / 2 : hs + w / 2 + 0.3 + gw / 2;
        const hp = on(hs, side * (FL + 1.6 + d / 2));
        hp.y = this.groundMin(hp, w + 3, d);
        // the veranda faces the gates: along the road +s is the house's local −x on the right, +x on the left
        const yard = ((gs > hs ? 1 : -1) * -side) as 1 | -1;
        const mityaiHome = side > 0 && s <= L - 115 && s + plotW > L - 115;
        const rinatHome = side < 0 && s <= L - 185 && s + plotW > L - 185;
        const gate = on(gs, side * FL);
        const terrainAt = (x: number, z: number) => g.terrainAt(x, z);
        // The painted wicket occupies the leftmost 56 pixels of the 256-pixel gate.
        const wicket = localAt(gate, 4.6 * (28 / 256 - 0.5), 0, terrainAt);
        const forms = ['slate-veranda', undefined, 'hip-porch', 'metal-seni'] as const;
        const variant = abandoned || aliaHome || mityaiHome || rinatHome ? undefined : forms[i % forms.length];
        folkHouse(b, hp, r, m, cols, { yard, lit: r() < 0.6, abandoned, w, d, variant, approach: { wicket, terrainAt } });
        if (mityaiHome) {
          this.villageHomes.push({ id: 'mityai', s: gs, side });
          neighbourMotorcycle(b, on(gs, side * (FL + 2.8)), cols);
        }
        if (rinatHome) {
          this.villageHomes.push({ id: 'rinat', s: gs, side });
          neighbourCot(b, on(gs, side * (FL + 2.8)), cols);
        }
        if (aliaHome) {
          this.villageHomes.push({id:'alia',s:gs,side});
          b.add('flat', boxGeo(4.5,2.05,.12), T(on(gs,side*FL),0,1.16,.13), '#83a9b6');
          for (const dx of [-3.3,3.3]) {
            const pot=on(gs+dx,side*(FL-.5));
            b.add('boards',new THREE.CylinderGeometry(.27,.23,.45,8),T(pot,0,.23,0),'#806b53');
            b.add('flat',new THREE.SphereGeometry(.32,6,4),T(pot,0,.53,0),'#60734b');
          }
          b.add('boards',boxGeo(1.6,.12,.45),T(on(gs+3.5,side*(FL-1.2)),0,.45,0),'#9a896b');
        }
        clear(hp, 15);
        // along the street: boards, the palisade before the windows, the gates, boards again.
        // Posts are centred at ±2.42; meet them, and meet the side fence, without crossing the 0.8 m
        // tint threshold (that draw is the story's random stream).
        const p0 = hs - w / 2 - 0.2, p1 = hs + w / 2 + 0.2, g0 = gs - gw / 2, g1 = gs + gw / 2;
        const firstRunLength = Math.min(p0, g0) - 0.1 - (s + 0.3);
        this.fenceAlong(b, s + 0.05, Math.min(p0, gs - 2.48) + 0.02, side * FL, r, rinatHome ? 'rinat' : true, road, firstRunLength);
        this.fenceAlong(b, p0, p1, side * FL, r, rinatHome ? 'rinat' : false, road);
        if (abandoned) this.fenceAlong(b, g0, g1, side * FL, r, true, road);
        else {
          const open = mityaiHome || rinatHome;
          folkGate(b, gate, m, cols, rinatHome ? 'rinat' : open);
          if (open) this.streetApproach(gs, side, gate, 'drive', rinatHome ? 4.9 : 5.9);
          else if (aliaHome) this.streetApproach(gs, side, gate, 'closedDrive', 0.12);
          else {
            this.streetApproach(gs, side, wicket, 'wicket', 0.12);
          }
        }
        const lastRunLength = s + plotW - 0.3 - (Math.max(p1, g1) + 0.1);
        this.fenceAlong(b, Math.max(p1, gs + 2.48) - 0.02, s + plotW - 0.05, side * FL, r, rinatHome ? 'rinat' : true, road, lastRunLength);
        // rowan or lilac in the palisade (on the empty yard, nettles and a self-sown birch)
        tree('bush', on(hs + rand(r, -w / 3, w / 3), side * (FL + 0.8)), rand(r, 2.6, 3.6));
        if (abandoned) {
          for (let k = 0; k < 4; k++) tree('bush', on(gs + rand(r, -3, 3), side * (FL + rand(r, 2, 10))), rand(r, 1.8, 3));
          tree('birch', on(gs, side * (FL + 4)), rand(r, 6, 8));
        }
        // the yard behind: the barn, the woodpile along the fence, a starling house
        const ys = (hs + gs) / 2, back = FL + 1.6 + d;
        barn(b, on(ys + rand(r, -2, 2), side * (back + rand(r, 4.5, 6))), r, cols);
        if (!abandoned && r() < 0.65) woodpile(b, on(flip ? s + 1.4 : s + plotW - 1.4, side * (FL + rand(r, 5, 8)), false));
        if (!abandoned && r() < 0.35) birdhouse(b, on(gs + rand(r, -1.5, 1.5), side * (FL + 2.2)));
        // the garden: the potato patch, in rows, on one half; hay and hives on the other; the
        // bathhouse at the bottom, birches along the back (the empty yard's garden has gone to grass)
        const gardenS = () => s + rand(r, 4, plotW - 4);
        const bedFirst = r() < 0.5, halfS = (lo: boolean) => s + (lo ? rand(r, 3, plotW / 2 - 2) : rand(r, plotW / 2 + 2, plotW - 3));
        if (!abandoned) this.gardenBed(b, on(s + (bedFirst ? plotW / 4 + 0.75 : (3 * plotW) / 4 - 0.75), side * (FL + 26)), plotW / 2 - 1.5, 11);
        if (r() < 0.5) haystack(b, on(halfS(!bedFirst), side * (FL + rand(r, 23, 29))), r, cols);
        if (!abandoned && r() < 0.4) hives(b, on(halfS(!bedFirst), side * (FL + rand(r, 18.5, 20))), 2 + Math.floor(r() * 3), r, cols);
        if (r() < 0.8) munca(b, on(gardenS(), side * (FL + rand(r, 34.5, 38))), r, cols);
        for (let k = 0; k < 2; k++) tree(r() < 0.7 ? 'birch' : 'bush', on(gardenS(), side * (FL + rand(r, 39, 46))), rand(r, 9, 15));
        clear(on(s + plotW / 2, side * (FL + 22)), 24);
        // at the gates: a bench for the old women (Countryside seats them), sometimes a birch
        const bs = gs + (gs > hs ? 1 : -1) * 3.6;
        if (!abandoned && r() < 0.7 && !verge(bs, side)) {
          const bp = on(bs, side * (FL - 0.8));
          bench(b, bp);
          this.benches.push(bp);
        }
        if (r() < 0.35 && !verge(gs, side)) tree('birch', on(gs + (gs > hs ? 1 : -1) * 6.5, side * (FL - 1.4)), rand(r, 10, 14));
        s += plotW;
        sideFence(s, side);
      }
    }

    // the spring at the bottom of the street, on the left; the geese about it
    {
      const sp = on(springS, -(half + 8.5));
      spring(b, sp, this.folk[0], cols);
      clear(sp, 8);
      for (const [ds, lat] of [[-6, 5.5], [9, 6.5]] as [number, number][]) tree('birch', on(springS + ds, -(half + lat + 4)), rand(r, 12, 15));
      tree('bush', on(springS + 4, -(half + 12)), 3.4);
      for (let k = 0; k < 8; k++) {
        const p = on(springS + rand(r, -9, 11), -(half + rand(r, 3.6, 7)), false, r() * 6);
        const leash = r() < 0.25 ? 1.4 : 1.9; // Use the former plumage draw for patrol range.
        this.spawnAnimal('goose', p.x, p.z, p.rot, leash, { peck: r() < 0.4 });
      }
    }
    // the shadoof on the right-hand verge, its beam along the street
    {
      const wp = on(shadoofS, half + 3.0, false);
      shadoof(b, wp, cols);
      clear(wp, 6);
    }
    // hay meadows behind the gardens: stacks for the winter
    for (let k = 0; k < 7; k++) {
      const side = k % 2 ? 1 : -1;
      const hp = on(rand(r, v + 20, to - 10), side * (FL + rand(r, 56, 70)));
      haystack(b, hp, r, cols);
      clear(hp, 7);
    }
    // the cemetery in a clearing in the wood before the village, under its birches
    {
      const zp = on(v - 70, half + 26);
      const free = zirat(b, zp, r, cols, (x, z) => g.terrainAt(x, z));
      clear(zp, 17);
      for (const f of free) tree('birch', f, rand(r, 12, 17));
      for (let k = 0; k < 5; k++) {
        const a = r() * Math.PI * 2;
        tree('birch', { x: zp.x + Math.cos(a) * rand(r, 4, 9), z: zp.z + Math.sin(a) * rand(r, 3, 7) }, rand(r, 13, 18));
      }
    }
  }

  /** A dug kitchen-garden patch draped over the ground: centred on p, w along its local x, d along z. */
  private gardenBed(b: Bucket, p: Place, w: number, d: number): void {
    this.drape(b, p, w, d, 'dirt', '#b49a84');
  }

  private streetApproach(s: number, side: number, gate: Place, kind: ApproachKind, depth: number): void {
    const g = this.ground;
    const bend = (noise2(s * 0.14, side * 1.7, 413) - 0.5) * 5.2;
    const entry = this.placeOn(g.homeRoad, s + bend, side * 1.25);
    const exit = localAt(gate, bend * 0.24, -depth, (x, z) => g.terrainAt(x, z));
    g.urmanlyStreet.addApproach(gate, entry, exit, kind);
  }

  /**
   * A rectangle of surface (a garden bed, a yard's asphalt, a square's paving) draped over the
   * ground: centred on p, w along its local x, d along z, its texture tiled as on the roads.
   */
  private drape(b: Bucket, p: Place, w: number, d: number, key: string, tint: string, lift = 0.06): void {
    const geo = new THREE.PlaneGeometry(w, d, Math.ceil(w / 3), Math.ceil(d / 3));
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    const c = Math.cos(p.rot), s = Math.sin(p.rot);
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i), lz = pos.getZ(i);
      const x = p.x + lx * c + lz * s, z = p.z - lx * s + lz * c;
      pos.setXYZ(i, x, this.ground.terrainAt(x, z) + lift, z);
      uv.setXY(i, lx / 4, lz / 4);
    }
    geo.computeVertexNormals();
    b.add(key, geo, undefined, tint);
    // Asphalt and concrete drapes are the town's yards and paths.
    if (key === 'asphalt' || key === 'concrete') this.addTownSupport(geo);
  }

  /** A strip of surface along a road (a pavement), from s0 to s1 between lat0 and lat1, draped over the ground. */
  private strip(b: Bucket, road: Road, s0: number, s1: number, lat0: number, lat1: number, key: string, tint: string): void {
    const pos: number[] = [], uv: number[] = [];
    const pt = (s: number, lat: number) => {
      const f = road.frame(s), x = f.x + f.rx * lat, z = f.z + f.rz * lat;
      return [x, this.ground.terrainAt(x, z) + PAVEMENT_LIFT, z];
    };
    for (let s = s0; s < s1 - 0.01; s += 2) {
      const t = Math.min(s1, s + 2);
      const a = pt(s, lat0), bb = pt(s, lat1), c = pt(t, lat1), d = pt(t, lat0);
      // wound to face up whichever side of the road the strip is on
      if (lat1 > lat0) pos.push(...a, ...bb, ...c, ...a, ...c, ...d); else pos.push(...a, ...c, ...bb, ...a, ...d, ...c);
      const u0 = lat0 / 4, u1 = lat1 / 4, v0 = s / 4, v1 = t / 4;
      if (lat1 > lat0) uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1); else uv.push(u0, v0, u1, v1, u1, v0, u0, v0, u0, v1, u1, v1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    b.add(key, geo, undefined, tint);
    this.addTownSupport(geo);
  }

  /** Index the same triangles drawn for the town's walkable overlays. */
  private addTownSupport(geo: THREE.BufferGeometry): void {
    const cells = this.townSupport ??= new Map();
    const pos = geo.attributes.position, index = geo.getIndex();
    const size = TOWN_SUPPORT_CELL;
    for (let i = 0; i < (index?.count ?? pos.count); i += 3) {
      const triangle = new THREE.Triangle();
      const { a, b, c } = triangle;
      a.fromBufferAttribute(pos, index?.getX(i) ?? i);
      b.fromBufferAttribute(pos, index?.getX(i + 1) ?? i + 1);
      c.fromBufferAttribute(pos, index?.getX(i + 2) ?? i + 2);
      const minX = Math.floor(Math.min(a.x, b.x, c.x) / size) * size;
      const minZ = Math.floor(Math.min(a.z, b.z, c.z) / size) * size;
      const maxX = Math.max(a.x, b.x, c.x), maxZ = Math.max(a.z, b.z, c.z);
      for (let x = minX; x <= maxX; x += size) {
        for (let z = minZ; z <= maxZ; z += size) {
          const key = cellKey(x, z, size);
          let list = cells.get(key);
          if (!list) { list = []; cells.set(key, list); }
          list.push(triangle);
        }
      }
    }
  }

  private supportTownDog(a: Animal): void {
    const triangles = this.townSupport?.get(cellKey(a.x, a.z, TOWN_SUPPORT_CELL));
    let support: THREE.Triangle | undefined;
    if (triangles) {
      let y = this.ground.height(a.x, a.z);
      pawRay.origin.set(a.x, y, a.z);
      for (const triangle of triangles) {
        if (pawRay.intersectTriangle(triangle.a, triangle.b, triangle.c, false, pawHit) && pawHit.y > y) {
          y = pawHit.y;
          support = triangle;
        }
      }
      a.group.position.y = y;
    }
    if (support) {
      support.getNormal(pawNormal);
      if (pawNormal.y < 0) pawNormal.negate();
      a.group.quaternion.setFromUnitVectors(pawRay.direction, pawNormal)
        .multiply(pawYaw.setFromAxisAngle(pawRay.direction, a.yaw));
    } else if (a.group.rotation.x || a.group.rotation.z) {
      a.group.rotation.set(0, a.yaw, 0);
    }
  }

  /** Urmanly's mosque on its lot (s0…s1, one side of the street): a green picket fence open to the street, birches, a bench. */
  private mosqueLot(b: Bucket, r: RNG, cols: Collider[], s0: number, s1: number, side: number, FL: number): void {
    const road = this.ground.homeRoad, c = (s0 + s1) / 2;
    const mp = this.placeOn(road, c, side * (FL + 11));
    mp.y = this.groundMin(mp, 9, 14);
    mosque(b, mp, this.folk[0], cols);
    this.exclusions.push({ x: mp.x, z: mp.z, r: 17 });
    this.fenceAlong(b, s0 + 0.05, c - 2.4, side * FL, r, false, road);
    this.fenceAlong(b, c + 2.4, s1 - 0.05, side * FL, r, false, road);
    this.streetApproach(c, side, this.placeOn(road, c, side * FL), 'walk', 4.7);
    for (const ds of [-11, 11]) {
      const t = this.placeOn(road, c + ds, side * (FL + 3));
      this.addTree('birch', t.x, t.z, rand(r, 13, 17), r, true);
    }
    const bp = this.placeOn(road, c + 5, side * (FL + 1.4));
    bench(b, bp);
  }

  private buildTown(b: Bucket, r: RNG): void {
    const cols: Collider[] = [];
    const g = this.ground, m = g.marks;
    const half = 3.5;
    const po = this.postBuilding();
    postOffice(b, po, cols);
    // the steps stick out past the shell; stop the van at the porch, not inside it
    cols.push(boxCollider(po, 0, 5.8, 3.4, 1.6));
    this.postInterior = new PostOfficeInterior(po);
    this.group.add(this.postInterior.root);
    {
      const gy = (x: number, z: number) => this.ground.terrainAt(x, z);
      // the door itself: parking in the forecourt is a few metres from here
      const door = localAt(po, 0, TOWN.post.doorZ, gy);
      this.postDoor = new THREE.Vector3(door.x, door.y, door.z);
      // Zinaida stands on the porch, off the bays, but stays away until a mission calls her out
      const zp = localAt(po, 2.55, 5.35, gy);
      const zinaida = new Person('zinaida', {});
      this.postmaster = zinaida;
      zinaida.group.position.set(zp.x, zp.y, zp.z);
      zinaida.group.rotation.y = zp.rot;
      this.group.add(zinaida.group);
      this.people.push(zinaida);
      this.greeters.push(zinaida);
      this.setAway(zinaida, true);
      // the grandfather beside the door the first morning, waiting on the porch for the Ufa bus
      const kp = localAt(po, -2.55, 5.35, gy);
      const kartatay = new Person('kartatay', {});
      kartatay.group.position.set(kp.x, kp.y, kp.z);
      kartatay.group.rotation.y = kp.rot;
      this.group.add(kartatay.group);
      this.people.push(kartatay);
      this.postGrandpa = kartatay;
      cols.push({ x: kp.x, z: kp.z, r: 0.35, hw: 0, hd: 0, rot: 0, box: false });
      this.setAway(kartatay, true);
    }
    this.exclusions.push({ x: po.x, z: po.z, r: 20 });
    // The older residential end of the street continues past the post office.
    const yards = mulberry32(63);
    for (const [s, lat] of [[12, 17], [32, -18], [37, 19]]) {
      const house = this.place(s, lat);
      house.y = this.groundMin(house, 7, 8.6);
      izba(b, house, yards, true, cols);
      this.exclusions.push({ x: house.x, z: house.z, r: 7 });
      const fence = this.place(s, Math.sign(lat) * 10.5);
      boardFence(b, fence, 9, yards);
      cols.push(boxCollider(fence, 0, 0, 9, 0.12));
    }
    const blocks: Place[] = [];
    for (const { s, lat } of TOWN.blocks) {
      const p = this.place(s, lat);
      p.y = this.groundMin(p, 60, 12) + 0.1;
      khrushchyovka(b, p, cols);
      blocks.push(p);
    }
    const gp = this.place(238, half + 22);
    gp.y = this.groundMin(gp, 24, 6);
    const garageH = garages(b, gp, 7, r, cols);
    const sp = this.place(TOWN.shop.s, TOWN.shop.lat);
    sp.y = this.groundMin(sp, 10, 8);
    shop(b, sp, cols);
    {
      // Leave the shop's approach open alongside the parked VAZ-2107.
      const cp = this.place(TOWN.shop.s + 2, 12.4, false);
      const pavement = this.townPaving.shop;
      cp.y = townPavementHeight(pavement, cp.x, cp.z) + 0.045;
      const car = buildSemerka();
      car.group.position.set(cp.x, cp.y, cp.z);
      car.group.up.set(-pavement.grade.x, 1, -pavement.grade.z)
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), pavement.at.rot).normalize();
      const aheadX = cp.x + Math.sin(cp.rot), aheadZ = cp.z + Math.cos(cp.rot);
      car.group.lookAt(aheadX, townPavementHeight(pavement, aheadX, aheadZ) + 0.045, aheadZ);
      this.group.add(car.group);
      // Lysyi can take the car back: its collider is one that can be lifted out
      const carCol = boxCollider(cp, 0, 0, car.width, car.length);
      this.colliders.dynamic.push(carCol);
      this.muhaCar = { group: car.group, col: carCol };
      const muha = new Muha();
      const mp = this.place(TOWN.shop.muhaS, 15.8);
      muha.group.position.set(mp.x, mp.y, mp.z);
      muha.group.rotation.y = mp.rot;
      this.group.add(muha.group);
      this.people.push(muha);
      this.muha = muha;
      const muhaCol: Collider = { x: mp.x, z: mp.z, r: 0.35, hw: 0, hd: 0, rot: 0, box: false };
      this.colliders.dynamic.push(muhaCol);
      this.muhaAt = { x: mp.x, y: mp.y, z: mp.z, rot: mp.rot, col: muhaCol };
    }
    this.buildHospital(b, cols);
    const bs = this.place(TOWN.bus.s, TOWN.bus.lat);
    busStop(b, bs, cols);
    const bsSign = this.signMat(busSignTex());
    const busSign = this.place(TOWN.bus.s + 4, TOWN.bus.lat - 0.8, false, Math.PI);
    signPost(b, busSign, bsSign, 0.6, 0.6, 2.4, 1);
    cols.push(boxCollider(busSign, 0, 0, 0.14, 0.14));
    const bp = this.place(TOWN.bus.s, 7.9, false);
    bp.y = g.height(bp.x, bp.z) + 0.045;
    const paz = this.parked(b, buildVehicle('paz', 'white-blue', 12), bp);
    cols.push(boxCollider(bp, 0, 0, paz.width, paz.length));
    this.buildTownLife(b, r, cols, blocks, gp, garageH);
    for (let s = 6; s < m.town; s += 38) {
      for (const side of [-1, 1]) {
        const ds = s + (side > 0 ? 19 : 0);
        if (ds >= m.town) continue;
        const p = this.place(ds, side * (half + 2.2), false, side > 0 ? -Math.PI / 2 : Math.PI / 2);
        if (this.townDriveAt(p.x, p.z, 1.4) || (side < 0 && Math.abs(ds - TOWN.hospital.signS) < 3)) continue;
        streetLamp(b, p);
        cols.push({ x: p.x, z: p.z, r: 0.25, hw: 0, hd: 0, rot: 0, box: false });
      }
    }
    for (let s = 10; s < m.town - 10; s += 13 + r() * 6) {
      for (const side of [-1, 1]) {
        if (r() < 0.3) continue;
        if (side > 0 && s > TOWN.post.s - 8 && s < TOWN.bus.s + 13) continue;
        const p = this.place(s, side * (half + 5 + r() * 1.5));
        if (this.exclusions.some((e) => Math.hypot(e.x - p.x, e.z - p.z) < e.r)) continue;
        this.addTree('birch', p.x, p.z, rand(r, 10, 14), r);
      }
    }
    cols.forEach((c) => this.colliders.add(c));
  }

  private buildHospital(b: Bucket, cols: Collider[]): void {
    const g = this.ground, h = TOWN.hospital;
    const hp = this.place(h.turnS, -h.building);
    hp.y = townPavementHeight(this.townPaving.hospitalCourt, hp.x, hp.z);
    const sign = this.signMat(blueSign(['ПРИЁМНОЕ ОТДЕЛЕНИЕ'], 256, 32));
    districtHospital(b, hp, h.receptionX, sign, cols);
    const name = this.signMat(blueSign(['Районная больница'], 256, 32));
    b.add(name, planeGeo(8.8, 1.1), T(hp, 0, 6.3, 5.56));
    const walk = localAt(hp, h.receptionX, 6.75, (x, z) => g.terrainAt(x, z));
    this.drape(b, walk, 3.4, 2.5, 'concrete', '#ccc6b9', 0.09);
    const fixture = offsetTown(hp, h.receptionX, 6.75);
    this.receptionLight.position.set(fixture.x, fixture.y + 2.5, fixture.z);
    this.receptionLight.visible = false;
    this.group.add(this.receptionLight);
    this.exclusions.push({ x: hp.x, z: hp.z, r: 15 });

    const drop = offsetTown(townPlace(g.main, h.turnS, -h.drop, 'side'), -h.receptionX, 0);
    this.hospital = { pos: new THREE.Vector3(drop.x, g.height(drop.x, drop.z), drop.z), interior: hp };
    const gate = this.place(h.turnS, -h.gate, true, Math.PI);
    const gy = (x: number, z: number) => g.terrainAt(x, z);
    const railing = (p: Place, width: number) => {
      for (const y of [0.35, 1.25]) b.add('flat', boxGeo(width, 0.06, 0.07), T(p, 0, y, 0), '#596960');
      for (let x = -width / 2; x <= width / 2; x += 0.25) b.add('flat', boxGeo(0.04, 1.2, 0.04), T(p, x, 0.8, 0), '#596960');
      cols.push(boxCollider(p, 0, 0, width, 0.12));
    };
    for (const side of [-1, 1]) {
      const pillar = localAt(gate, side * 5.55, 0, gy);
      b.add('brickWhite', boxGeo(0.65, 2.05, 0.65), T(pillar, 0, 1, 0));
      b.add('concrete', boxGeo(0.77, 0.12, 0.77), T(pillar, 0, 2.08, 0), '#aaa69c');
      cols.push(boxCollider(pillar, 0, 0, 0.65, 0.65));
      // Both leaves stand open along the verges. The vehicle clearance between them is 10 m.
      railing(localAt(gate, side * 5.55, 2.8, gy, Math.PI / 2), 5);
      railing(localAt(gate, side * 7.05, 0, gy), 2.4);
    }
    // Behind the pavement, facing the incoming lane where the driver first reads it.
    const turnSign = this.place(h.signS, h.signLat);
    const approach = this.place(h.signS + 30, -1.65);
    turnSign.rot = Math.atan2(approach.x - turnSign.x, approach.z - turnSign.z);
    const verge = this.place(h.signS + 10, h.signLat + 3.5);
    this.exclusions.push({ x: turnSign.x, z: turnSign.z, r: 5 }, { x: verge.x, z: verge.z, r: 5 });
    const service = paint(64, 80, (c, w, h) => {
      c.fillStyle = BLUE; c.fillRect(0, 0, w, h);
      c.fillStyle = '#f4f2ea'; c.fillRect(7, 8, 50, 57);
      c.fillStyle = '#c62a22'; c.fillRect(27, 14, 10, 30); c.fillRect(17, 24, 30, 10);
      c.fillStyle = '#141414';
      c.fillRect(12, 45, 6, 16); // headboard and legs
      c.fillRect(46, 49, 6, 12);
      c.fillRect(18, 51, 28, 6); // mattress and pillow
      c.fillRect(18, 46, 10, 5);
    }, { repeat: false });
    const arrow = paint(64, 24, (c, w, h) => {
      c.fillStyle = '#f4f2ea'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#141414';
      c.beginPath(); c.moveTo(9, 8); c.lineTo(38, 8); c.lineTo(38, 3); c.lineTo(55, 12);
      c.lineTo(38, 21); c.lineTo(38, 16); c.lineTo(9, 16); c.closePath(); c.fill();
    }, { repeat: false });
    const width = 2.08, arrowHeight = 0.78;
    signPost(b, turnSign, this.signMat(service), width, 2.6, 2.95, 1);
    b.add(this.signMat(arrow), planeGeo(width, arrowHeight), T(turnSign, 0, 1.15, 0));
    b.add('flat', planeGeo(width, arrowHeight), T(turnSign, 0, 1.15, -0.02, 0, Math.PI), '#8f8f8a');
    cols.push(boxCollider(turnSign, 0, -0.04, 0.14, 0.14));
  }

  private parkedMansionSuv(b: Bucket, at: Place): Collider {
    const suv = getParkedSuv();
    if (!suv) {
      const car = this.parked(b, buildCar('suv', '#252b28', 86), at);
      return boxCollider(at, 0, 0, car.width, car.length);
    }

    const placement = T(at);
    suv.scene.traverseVisible((o) => {
      const mesh = o as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
      if (!mesh.isMesh) return;
      const key = `baked${mesh.uuid}`;
      this.mats[key] = mesh.material;
      // Keep the GLB's authored UV and vertex attributes in the static culling bucket.
      b.addPrepared(key, mesh.geometry.clone().applyMatrix4(placement.clone().multiply(mesh.matrixWorld)));
    });
    const center = suv.bounds.getCenter(new THREE.Vector3());
    const size = suv.bounds.getSize(new THREE.Vector3());
    const shade = paint(64, 64, (g) => {
      const fade = g.createRadialGradient(32, 32, 12, 32, 32, 32);
      fade.addColorStop(0, 'rgba(18, 15, 12, 0.64)');
      fade.addColorStop(1, 'rgba(18, 15, 12, 0)');
      g.fillStyle = fade;
      g.fillRect(0, 0, 64, 64);
    }, { repeat: false });
    this.mats.parkedSuvShade = new THREE.MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false });
    const contact = new THREE.PlaneGeometry(size.x * 1.22, size.z * 1.12, 4, 8)
      .applyMatrix4(T(at, center.x, 0, center.z, -Math.PI / 2));
    const points = contact.attributes.position;
    for (let i = 0; i < points.count; i++) points.setY(i, this.ground.terrainAt(points.getX(i), points.getZ(i)) + 0.018);
    b.addPrepared('parkedSuvShade', contact);
    return boxCollider(at, center.x, center.z, size.x, size.z);
  }

  /**
   * A car that never moves, baked into the merged world geometry: a model is a dozen-odd meshes
   * (body, each wheel's parts, plates, lenses), each a draw call of its own if left as it is. Its
   * meshes go into the bucket by material (the brake lenses as plain dark red), so parked cars in
   * one area share a handful of draw calls between them. Its night glow is dropped.
   */
  private parked(b: Bucket, car: import('./Vehicles').VehicleModel, at: Place): import('./Vehicles').VehicleModel {
    if (car.lights) car.lights.removeFromParent();
    car.group.position.set(at.x, at.y + 0.02, at.z);
    car.group.rotation.y = at.rot;
    car.group.updateMatrixWorld(true);
    const keyOf = (m: THREE.Material) => {
      if (m === car.tail) return 'flat';
      const k = `baked${m.uuid}`;
      this.mats[k] ??= m;
      return k;
    };
    car.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const tint = mesh.material === car.tail ? '#701410' : undefined;
      if (!Array.isArray(mesh.material)) { b.add(keyOf(mesh.material), mesh.geometry, mesh.matrixWorld, tint); return; }
      // several materials on one geometry: one piece per group
      const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
      for (const gr of geo.groups) {
        const part = new THREE.BufferGeometry();
        for (const [name, attr] of Object.entries(geo.attributes)) {
          const a = attr as THREE.BufferAttribute;
          part.setAttribute(name, new THREE.BufferAttribute(a.array.slice(gr.start * a.itemSize, (gr.start + gr.count) * a.itemSize), a.itemSize));
        }
        b.add(keyOf(mesh.material[gr.materialIndex ?? 0]), part, mesh.matrixWorld);
      }
    });
    return car;
  }

  private buildTownPaving(b: Bucket, cols: Collider[], pave: string, drive: string): void {
    const g = this.ground, road = g.main, { post, bus, square } = TOWN;
    const { post: pocket, hospitalCourt } = this.townPaving;
    for (const pad of Object.values(this.townPaving)) {
      const geo = new THREE.PlaneGeometry(pad.width, pad.depth);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position, uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i), q = offsetTown(pad.at, x, z);
        pos.setXYZ(i, q.x, pad.at.y + pad.grade.x * x + pad.grade.z * z + 0.045, q.z);
        uv.setXY(i, x / 4, z / 4);
      }
      geo.computeVertexNormals();
      b.add('asphalt', geo, undefined, drive);
      this.addTownSupport(geo);
    }
    const line = (pad: TownPavement, x: number, z: number, w: number, d: number) => {
      const p = offsetTown(pad.at, x, z);
      b.add('flat', boxGeo(w, 0.014, d), T(p, 0, pad.grade.x * x + pad.grade.z * z + 0.065, 0,
        -Math.atan(pad.grade.z), 0, Math.atan(pad.grade.x)), '#dedbd0');
    };
    const stall = post.parkingLat - pocket.lateral;
    for (const x of [-1.55, 1.55]) line(pocket, x, stall, 0.09, 5.7);
    line(pocket, 0, stall + 2.85, 3.1, 0.09);
    // The drop-off box is close to the reception doors. The rest of the court is free to turn in.
    const dropX = -TOWN.hospital.receptionX, dropZ = TOWN.hospital.drop - hospitalCourt.lateral;
    for (const x of [dropX - 1.55, dropX + 1.55]) line(hospitalCourt, x, dropZ, 0.09, 5.7);
    line(hospitalCourt, dropX, dropZ + 2.85, 3.1, 0.09);

    // The forecourt of the House of Culture remains pedestrian, with a path round the parking pocket.
    this.strip(b, road, square.from, square.to, 8.2, 26.5, 'concrete', '#c8c4b8');
    this.strip(b, road, 68.9, 69.8, 19.3, post.pocketEnd + 0.2, 'concrete', pave);
    this.strip(b, road, 68.9, square.from, post.pocketEnd + 0.2, 26.5, 'concrete', pave);
    this.strip(b, road, square.to, bus.s - 8, 14.9, 16.6, 'concrete', pave);
    this.strip(b, road, bus.s - 11, bus.s + 13, 10.2, 14.9, 'concrete', pave);
    const po = this.postBuilding();
    const walk = localAt(po, 0, 7.6, (x, z) => g.terrainAt(x, z));
    this.drape(b, walk, 3.4, 2.5, 'concrete', pave, 0.1);
    for (const lat of [11.5, 16.7, 21.9, 24.2]) {
      const p = this.place(square.from + 1, lat);
      b.add('concrete', boxGeo(0.3, 0.55, 0.3), T(p, 0, 0.26, 0), '#aaa79d');
      cols.push(boxCollider(p, 0, 0, 0.3, 0.3));
    }
  }

  /**
   * Klyuchevsk lived in (Town.ts): pavements along the main street, a forecourt with marked bays
   * in front of the post office, and paths to the hospital and the shop; at each
   * panel block an asphalt drive with Zhigulis parked on it, benches at the entrances with the old
   * women on them, the balconies glazed or hung with washing, aerials on the roof, bins; in the
   * yards a playground, the carpet rack, washing lines, the domino table. On the right, the House
   * of Culture on its square with Lenin before it; on the left, the war memorial. By the bus stop
   * two kiosks, a notice board and an old woman selling sunflower seeds off a crate; the payphone
   * by the post office; the kvass barrel in summer. On the garages, the dovecote and its flock, and
   * a man with his Zhiguli half out of an open garage.
   */
  private buildTownLife(b: Bucket, r: RNG, cols: Collider[], blocks: Place[], gp: Place, garageH: number[]): void {
    const g = this.ground, half = 3.5, m = g.marks;
    const gy = (x: number, z: number) => g.terrainAt(x, z);
    const loc = (p: Place, lx: number, lz: number, turn = 0) => localAt(p, lx, lz, gy, turn);
    const tex = (w: number, h: number, fn: (c: CanvasRenderingContext2D, w: number, h: number) => void) => this.signMat(paint(w, h, fn, { repeat: false }));
    const NARROW = '"PT Sans Narrow", "Arial Narrow", sans-serif';
    const tree = (kind: TreeKind, p: { x: number; z: number }, h: number) => this.addTree(kind, p.x, p.z, h, r, true);
    const seat = (at: Place, who: 'babka' | 'man') => this.townSeats.push({ at, who });

    // The pavement stops at each driveway, leaving a flush crossing for pedestrians and wheels.
    const PAVE = '#bcb8b0', DRIVE = '#d4d0c8';
    this.buildTownPaving(b, cols, PAVE, DRIVE);
    for (const side of [-1, 1]) {
      const mouths = side < 0 ? [this.townPaving.hospitalLane]
        : [this.townPaving.post, this.townPaving.shop, this.townPaving.bus];
      const ranges = mouths.map(pad => {
        const ends = [-1, 1].map(dir => {
          const q = offsetTown(pad.at, dir * pad.width / 2, -pad.depth / 2);
          return g.main.nearestS(q.x, q.z);
        });
        return [Math.min(...ends) - 0.6, Math.max(...ends) + 0.6];
      });
      let from = 0;
      for (const [start, end] of [...ranges, [m.town, m.town]]) {
        this.strip(b, g.main, from, start, side * (half + 2.7), side * (half + 4.7), 'concrete', PAVE);
        from = end;
      }
    }

    // ---- the panel blocks and their yards
    const carpet = tex(64, 48, (c, w, h) => {
      c.fillStyle = '#7a1e24'; c.fillRect(0, 0, w, h);
      c.strokeStyle = '#d8b040'; c.lineWidth = 3; c.strokeRect(3, 3, w - 6, h - 6);
      c.fillStyle = '#1e2a4a';
      for (let y = 12; y < h - 8; y += 12) for (let x = 12; x < w - 8; x += 13) { c.beginPath(); c.moveTo(x, y - 5); c.lineTo(x + 5, y); c.lineTo(x, y + 5); c.lineTo(x - 5, y); c.fill(); }
      c.fillStyle = '#d8b040'; c.fillRect(w / 2 - 4, h / 2 - 4, 8, 8);
    });
    const cars: [import('./Soviet').SovietKind, string][] = [['vaz2106', 'red'], ['vaz2101', 'grey'], ['vaz2105', 'green'], ['vaz2106', 'blue'], ['vaz2101', 'yellow']];
    let carN = 0;
    const park = (p: Place, lx: number, lz: number) => {
      const [kind, variant] = cars[carN++ % cars.length];
      const cp = loc(p, lx, lz, Math.PI / 2 + (r() - 0.5) * 0.12);
      const car = this.parked(b, buildSoviet(kind, variant), cp);
      cols.push(boxCollider(cp, 0, 0, car.width, car.length));
    };
    blocks.forEach((p, i) => {
      panelLife(b, p, r);
      // the drive along the front and the way out to the street at its end
      const f = g.main.frame(g.main.nearestS(p.x, p.z));
      // the yard runs from the block's face (local z = 6) to the pavement's back edge
      const yardEnd = Math.hypot(p.x - f.x, p.z - f.z) - (half + 4.4);
      this.drape(b, loc(p, 0, 9.3), 62, 5.4, 'asphalt', DRIVE);
      const cl = yardEnd - 12;
      this.drape(b, loc(p, 27.5, 12 + cl / 2), 4.6, cl, 'asphalt', DRIVE);
      this.exclusions.push(...[0.15, 0.5, 0.85].map((t) => { const q = loc(p, 27.5, 12 + cl * t); return { x: q.x, z: q.z, r: 4 }; }));
      // benches by two of the entrances, the old women on one (or two) of them
      const doors = i === 0 ? [-7, 23] : i === 1 ? [-22, 8] : [-7, 8];
      doors.forEach((dx, k) => {
        const bp = loc(p, dx + 2.1, 7.3);
        porchBench(b, bp, cols);
        const n = i === 0 ? (k === 0 ? 2 : 1) : i === 1 && k === 1 ? 2 : 0;
        for (let j = 0; j < n; j++) seat(loc(bp, n === 1 ? 0 : j ? 0.42 : -0.42, 0.04), 'babka');
      });
      bins(b, loc(p, 21.5, 13.6), r, cols);
      // the cars on the drive
      park(p, -16 + i * 7, 9.4);
      if (i !== 2) park(p, 4 + i * 5, 9.4);
      // the yard between the drive and the street
      if (i === 0) {
        playground(b, loc(p, -8, 19), gy, cols);
        carpetRack(b, loc(p, 14, 18.5), carpet, cols);
      } else if (i === 1) {
        this.laundry = new TownLaundry(b, loc(p, -12, 19.5), r, cols, gy);
        this.group.add(this.laundry.group);
        playground(b, loc(p, 8, 20), gy, cols);
      } else {
        const tp = loc(p, -12, 19);
        dominoTable(b, tp, cols);
        seat(loc(tp, -0.45, -0.85), 'man');
        seat(loc(tp, 0.45, -0.85), 'man');
        seat(loc(tp, 0.1, 0.85, Math.PI), 'man');
        clothesLines(b, loc(p, 10, 22), r, cols);
      }
      // poplars and birches over the yard
      for (const [lx, lz] of [[-26, 16], [-18, 24], [22, 22], [6, 25], [-2, 15]] as [number, number][]) tree('birch', loc(p, lx + rand(r, -1, 1), Math.min(lz, yardEnd - 2)), rand(r, 13, 18));
    });

    // ---- the House of Culture on its square, Lenin before it
    {
      const dk = this.place(TOWN.square.s, TOWN.square.lat);
      dk.y = this.groundMin(dk, 26, 16);
      const name = tex(256, 32, (c, w, h) => {
        c.fillStyle = '#f2eee2'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#8a5a2a'; c.font = `bold 22px ${NARROW}`; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('ДОМ КУЛЬТУРЫ', w / 2, h / 2 + 1, w - 10);
      });
      const poster = tex(64, 96, (c, w, h) => {
        c.fillStyle = '#f0e8d0'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#c82a20'; c.fillRect(0, 0, w, 30);
        c.fillStyle = '#fff'; c.font = `bold 13px ${NARROW}`; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('ДИСКОТЕКА', w / 2, 11, w - 4); c.font = `bold 10px ${NARROW}`; c.fillText('СБ · 20:00', w / 2, 23, w - 4);
        c.fillStyle = '#1e2a4a'; c.font = `bold 11px ${NARROW}`;
        c.fillText('ВИДЕОСАЛОН', w / 2, 44, w - 4);
        c.font = `9px ${NARROW}`; c.fillText('«Коммандо»', w / 2, 58, w - 4); c.fillText('«Терминатор-2»', w / 2, 70, w - 4);
        c.fillStyle = '#3a6a3a'; c.fillText('вход 2000 р.', w / 2, 86, w - 4);
      });
      houseOfCulture(b, dk, name, poster, cols);
      this.drape(b, loc(dk, 0, 9), 25, 4, 'concrete', '#c8c4b8');
      this.exclusions.push({ x: dk.x, z: dk.z, r: 22 }, { ...loc(dk, 0, 16), r: 14 });
      lenin(b, loc(dk, 0, 15), cols);
      for (const x of [-7.5, 7.5]) porchBench(b, loc(dk, x, 17.5), cols);
      for (const x of [-11, 11]) tree('spruce', loc(dk, x, 11), rand(r, 9, 12));
      for (const [x, z] of [[-2.4, 18.2], [2.4, 18.2], [-2.4, 13.5], [2.4, 13.5]]) tree('bush', loc(dk, x, z), 1.3);
    }

    // ---- the war memorial on the left, between the blocks
    {
      const op = this.place(205, -(half + 13));
      this.drape(b, op, 9, 9, 'concrete', '#c8c4b8');
      obelisk(b, op, cols);
      this.strip(b, g.main, 203.6, 206.4, -(half + 4.6), -(half + 8.6), 'concrete', '#c8c4b8');
      for (const x of [-4, 4]) tree('spruce', loc(op, x, -2.5), rand(r, 8, 11));
      this.exclusions.push({ x: op.x, z: op.z, r: 9 });
    }

    // ---- by the bus stop: two kiosks, the notice board, the seed seller; the payphone by the post office
    {
      const k24 = tex(128, 24, (c, w, h) => {
        c.fillStyle = '#e8c830'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#b8201a'; c.font = `bold 18px ${NARROW}`; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('24 ЧАСА', w / 2, h / 2 + 1, w - 6);
      });
      const kBeer = tex(128, 24, (c, w, h) => {
        c.fillStyle = '#1d4ea6'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#fff'; c.font = `bold 16px ${NARROW}`; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('ПИВО · СИГАРЕТЫ', w / 2, h / 2 + 1, w - 6);
      });
      const goods = tex(96, 44, (c, w, h) => {
        c.fillStyle = '#2a2a2e'; c.fillRect(0, 0, w, h);
        const cols2 = ['#c82a20', '#e8c830', '#2a6ac8', '#3a8a3a', '#e8e4d8', '#8a3a8a', '#e08a2a', '#3a2a22'];
        let k = 0;
        for (const y of [3, 17, 31]) {
          c.fillStyle = '#6a6a66'; c.fillRect(0, y + 11, w, 2);
          for (let x = 2; x < w - 4; x += 5 + (k % 3)) {
            c.fillStyle = cols2[(k * 5 + y) % cols2.length];
            const tall = y === 3 ? 10 : y === 17 ? 6 : 8;
            c.fillRect(x, y + 11 - tall, y === 3 ? 3 : 4, tall);
            k++;
          }
        }
        c.fillStyle = 'rgba(255,255,255,0.85)'; c.fillRect(w - 26, 2, 24, 9);
        c.fillStyle = '#c82a20'; c.font = `bold 8px ${NARROW}`; c.fillText('Сникерс', w - 25, 9);
      });
      kiosk(b, this.place(TOWN.bus.s - 6, 16), k24, goods, '#8a9aa8', cols);
      kiosk(b, this.place(TOWN.bus.s + 9, 15.9), kBeer, goods, '#a88a6a', cols);
      const notes = tex(64, 40, (c, w, h) => {
        c.fillStyle = '#6a5a48'; c.fillRect(0, 0, w, h);
        const papers: [number, number, number, number][] = [[2, 2, 18, 14], [22, 3, 16, 12], [40, 2, 22, 16], [3, 20, 14, 17], [19, 18, 20, 18], [42, 21, 19, 16]];
        papers.forEach(([x, y, pw, ph], i) => {
          c.fillStyle = i === 2 ? '#f0e090' : '#ece8de'; c.fillRect(x, y, pw, ph);
          c.fillStyle = 'rgba(40,40,60,0.7)';
          for (let ly = y + 3; ly < y + ph - 2; ly += 3) c.fillRect(x + 2, ly, pw - 4 - (ly % 5), 1);
          if (i === 4) for (let tx = x + 1; tx < x + pw - 1; tx += 3) c.fillRect(tx, y + ph - 4, 1, 4);
        });
        c.fillStyle = '#c82a20'; c.fillRect(41, 3, 20, 3);
      });
      noticeBoard(b, this.place(TOWN.bus.s - 9, 13.3), notes, cols);
      // the seed seller on her crate behind the stop's sign: a sack open beside her, the glass measure on top
      const ss = this.place(TOWN.bus.s + 4.2, 13.2);
      b.add('boards', boxGeo(0.5, 0.42, 0.4), T(ss, 0, 0.21, 0), '#9a7a52');
      b.add('flat', new THREE.CylinderGeometry(0.2, 0.24, 0.45, 7), T(ss, 0.55, 0.22, 0.15), '#c8b890');
      b.add('flat', new THREE.CylinderGeometry(0.19, 0.19, 0.04, 7), T(ss, 0.55, 0.45, 0.15), '#2a2622');
      b.add('flat', new THREE.CylinderGeometry(0.04, 0.035, 0.1, 6), T(ss, 0.55, 0.52, 0.15), '#b8c8c8');
      cols.push({ x: ss.x, z: ss.z, r: 0.5, hw: 0, hd: 0, rot: 0, box: false });
      seat(ss, 'babka');
      payphone(b, this.place(71.5, 26.4), cols);
      perchedPigeons(b, this.place(TOWN.bus.s, TOWN.bus.lat), -1.8, 1.8, 2.75, -0.2, r);
    }

    // ---- the kvass barrel, out from May to August
    {
      const kv = paint(64, 20, (c, w, h) => {
        c.fillStyle = '#e0b830'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#8a2a1a'; c.font = `bold 16px ${NARROW}`; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('КВАС', w / 2, h / 2 + 1, w - 4);
      }, { repeat: false });
      const kp = this.place(94, 11.3);
      this.kvass = kvassBarrel(kv);
      this.kvass.position.set(kp.x, kp.y, kp.z);
      this.kvass.rotation.y = kp.rot;
      this.group.add(this.kvass);
      this.kvassCol = boxCollider(kp, 0, 0, 3.2, 1.4);
      this.kvassAt = { x: this.kvassCol.x, z: this.kvassCol.z };
      this.colliders.dynamic.push(this.kvassCol);
    }

    // ---- the garages: the dovecote on the end one and its flock, an open garage with a Zhiguli and its owner
    {
      const last = garageH.length - 1, xl = (last - (garageH.length - 1) / 2) * 3.4;
      const dp = { ...loc(gp, xl, -0.6), y: gp.y };
      const home = dovecote(b, dp, garageH[last], cols);
      perchedPigeons(b, dp, -1.1, 1.1, garageH[last] + 2.6, 0, r);
      perchedPigeons(b, gp, -2, 6, garageH[3] + 0.05, 2.9, r);
      this.pigeons = new Pigeons(home);
      this.group.add(this.pigeons.group);
      const xo = (1 - (garageH.length - 1) / 2) * 3.4;
      const go = { ...loc(gp, xo, 0), y: gp.y };
      b.add('flat', planeGeo(2.6, 2.1), T(go, 0, 1.0, 3.06), '#141414');
      for (const sx of [-1, 1]) b.add('rust', boxGeo(0.05, 2.1, 1.25), T(go, sx * 1.3, 1.05, 3.65), '#8a9aa8');
      const cp = loc(gp, xo, 5.2);
      const car = this.parked(b, buildSoviet('vaz2101', 'yellow', undefined, { openHood: true }), cp);
      cols.push(boxCollider(cp, 0, 0, car.width, car.length));
      for (let k = 0; k < 3; k++) b.add('flat', new THREE.TorusGeometry(0.28, 0.11, 5, 10), T(loc(gp, xo - 2.3, 4.3), 0, 0.12 + k * 0.22, 0, Math.PI / 2, 0, 0), '#1e1e1e');
      b.add('rust', boxGeo(0.2, 0.45, 0.32), T(loc(gp, xo + 1.9, 3.6), 0, 0.22, 0), '#b82a20');
      this.garageCar = cp;
      this.drape(b, loc(gp, 0, 7), 25, 8, 'asphalt', DRIVE);
    }
  }

  /**
   * A village street: yards either side, each a house set back behind its fence with a shed and a
   * woodpile behind, the potato patch and maybe a haystack in the garden, hens about the gate, a
   * bench by it; a well, the milk-can stand by the road for the dairy's tanker, and here and there
   * an old woman selling potatoes and pickles off a box. A Tatar village (`folk`, Kainly) has its
   * houses with carved, painted window surrounds and broad painted gates in board fences.
   */
  private buildVillage(b: Bucket, r: RNG, from: number, to: number, stopS: number | null, sides = [-1, 1], road: Road = this.ground.main, style: 'plain' | 'folk' | 'cafe' = 'plain'): void {
    const main = road;
    const folk = style === 'folk';
    const at = (s: number, lat: number) => this.placeOn(road, s, lat);
    const cols: Collider[] = [];
    let milkDone = false, sellerHere = false, yardHens = false;
    for (const side of sides) {
      let s = from + rand(r, 4, 14);
      let wellDone = false;
      let previousPlotEnd: number | undefined;
      let prevGate = -1;
      while (s < to - 10) {
        const plotW = rand(r, 22, 30);
        const c = s + plotW / 2;
        if (stopS !== null && side > 0 && Math.abs(c - stopS) < 28) { s += plotW; continue; }
        const nearStop = stopS !== null && Math.abs(c - stopS) < 36;
        const half = main.zoneAt(c).width / 2;
        if (r() < 0.84) {
          // A single unused parcel between two homes is their kitchen garden.
          if (previousPlotEnd !== undefined && s - previousPlotEnd >= 22 && s - previousPlotEnd <= 30) {
            const middle = (previousPlotEnd + s) / 2;
            const fl = side * (road.zoneAt(middle).width / 2 + 6.6);
            const crossesLane = [previousPlotEnd + 2, middle, s - 2].some(station => {
              const p = at(station, fl);
              const hit = this.ground.nearestRoad(p.x, p.z, 7);
              return hit && hit.sample.road !== road;
            });
            if (!crossesLane && (stopS === null || Math.abs(middle - stopS) > 36)) {
              this.fenceRun(b, previousPlotEnd, middle - 0.8, fl, false, road);
              this.fenceRun(b, middle + 0.8, s, fl, false, road);
              for (const depth of [4, 6, 8]) this.gardenBed(b, at(middle, fl + side * depth), s - previousPlotEnd - 5, 1.2);
            }
          }
          previousPlotEnd = s + plotW;
          const hp = at(c, side * (half + rand(r, 13, 16.5)));
          hp.y = this.groundMin(hp, folk ? 9.5 : 7, folk ? 9 : 8.6);
          // the gates are at +s of the house: on the right of the road that is the house's local −x
          if (folk) folkHouse(b, hp, r, this.folk[Math.floor(r() * this.folk.length)], cols, { yard: (-side) as 1 | -1, lit: r() < 0.62 });
          else izba(b, hp, r, r() < 0.62, cols);
          this.exclusions.push({ x: hp.x, z: hp.z, r: 20 });
          const back = (d: number, lat: number): Place => {
            const cs = Math.cos(hp.rot), sn = Math.sin(hp.rot);
            const x = hp.x + lat * cs - d * sn, z = hp.z - lat * sn - d * cs;
            return { x, y: this.ground.terrainAt(x, z), z, rot: hp.rot + (r() - 0.5) * 0.2 };
          };
          shed(b, back(rand(r, 9, 12), rand(r, -5, 5)), r, cols);
          if (r() < 0.55) woodpile(b, back(rand(r, 5, 6.5), side * 4.6));
          for (let k = 0; k < 2; k++) {
            const t = back(rand(r, 12, 22), rand(r, -9, 9));
            this.addTree(r() < 0.6 ? 'bush' : 'birch', t.x, t.z, r() < 0.6 ? rand(r, 3.5, 5) : rand(r, 9, 13), r, true);
          }
          // the garden: the potatoes in their rows, last year's hay
          if (r() < 0.65) this.gardenBed(b, back(rand(r, 17, 20), rand(r, -2, 2)), rand(r, 10, 14), 8);
          if (r() < 0.3) haystack(b, back(rand(r, 25, 29), rand(r, -6, 6)), r, cols);
          const fl = side * (half + 6.6);
          // Sosnovka's herd leaves through this slot. Everywhere else the house front is fenced
          // and the yard gate (or the picket gap below) is the way in.
          const herdGate = road === this.ground.main && stopS === this.ground.marks.sosStop && !nearStop;
          if (herdGate) this.sosGates.push(at(c, fl));
          if (folk) {
            const post = 2.48, gs = c + 5.2, m = this.folk[Math.floor(r() * this.folk.length)];
            this.fenceAlong(b, s, herdGate ? c - 1.6 : c, fl, r, true, road);
            this.fenceAlong(b, herdGate ? c + 1.6 : c, gs - post, fl, r, true, road);
            const gr = mulberry32((Math.round(c * 10) << 1) | (side > 0 ? 1 : 0));
            const kind = road === this.ground.stub ? (prevGate < 0 ? Math.floor(gr() * 4) : (prevGate + 1 + Math.floor(gr() * 3)) % 4) : 0;
            if (road === this.ground.stub) prevGate = kind;
            if (kind === 0) folkGate(b, at(gs, fl), m, cols);
            else if (kind === 3) metalGate(b, at(gs, fl), cols, gr());
            else {
              const v = gr(), left = gs - 2.45, right = gs + 2.45;
              yardEntrance(b, at(side > 0 ? right : left, fl), at(side > 0 ? left : right, fl), kind === 2, () => v, cols);
            }
            this.fenceAlong(b, gs + post, s + plotW, fl, r, true, road);
          } else if (style === 'cafe') {
            const solid = r() < 0.45;
            const tint = r();
            if (solid) r(); // Legacy gate tint.
            r(); // Legacy second fence tint. Use the first tint across the frontage.
            const roll = () => tint;
            // Keep the bench at c + 2.6 clear of either entrance.
            const left = c + (solid ? 3.8 : -3.5), right = left + 4.9;
            this.fenceRun(b, s, left, fl, solid, road, roll);
            const wicket = yardEntrance(b, at(left, fl), at(right, fl), solid, roll, cols);
            // Fade the footpath on the verge before it reaches the road shoulder.
            const terrain = (x: number, z: number) => this.ground.terrainAt(x, z);
            const entry = localAt(wicket, 0.25, 3.0, terrain);
            const exit = localAt(wicket, -0.16, -1.25, terrain);
            this.ground.urmanlyStreet.addApproach(wicket, entry, exit, 'wicket');
            this.fenceRun(b, right, s + plotW, fl, solid, road, roll);
          } else if (r() < 0.45) {
            // The gate includes a wicket on local +x. Its centre shifts in opposite
            // directions along the street on the two sides of the road.
            const gs = c + 5.2;
            const gateCentre = gs - side * 0.55;
            const left = gateCentre - 2.45, right = gateCentre + 2.45;
            this.fenceAlong(b, s, herdGate ? c - 1.6 : left, fl, r, true, road);
            if (herdGate) this.fenceRun(b, c + 1.6, left, fl, true, road);
            yardGate(b, at(gs, fl), r, cols);
            this.fenceAlong(b, right, s + plotW, fl, r, true, road);
          } else {
            // Picket with the house gap left as the entrance. Neighbouring yards meet at the boundary.
            this.fenceAlong(b, s, c - 1.6, fl, r, false, road);
            this.fenceAlong(b, c + 1.6, s + plotW, fl, r, false, road);
          }
          if (r() < 0.5) { const bp = at(c + 2.6, side * (half + 5.9)); bench(b, bp); this.benches.push(bp); }
          if (!wellDone && r() < 0.3) { well(b, at(c + plotW / 2, side * (half + 4)), cols); wellDone = true; }
          // One small live flock per road section. Sample every plot to keep the seeded village layout stable.
          if (!nearStop && r() < 0.35) {
            const n = 3 + Math.floor(r() * 3);
            for (let k = 0; k < n; k++) {
              const p = this.placeOn(road, c + rand(r, -5, 5), side * (half + rand(r, 3.4, 5.6)), false, r() * 6);
              const turn = rand(r, -0.45, 0.45), range = rand(r, 0.65, 0.95);
              if (!yardHens && k < 3) this.spawnAnimal('hen', p.x, p.z, p.rot + turn, range);
            }
            yardHens = true;
          }
          // the milk-can stand, once along the street
          if (!milkDone && !nearStop && (r() < 0.4 || s + plotW * 2 > to)) {
            milkStand(b, at(s + 5, side * (half + 3.6)), r, cols);
            milkDone = true;
          }
          // radishes, spring onions and last year's pickles for sale off a box, with their seller (one a village, two along the main road at most)
          if (!folk && !sellerHere && road === this.ground.main && this.sellers < 2 && !nearStop && r() < 0.3) {
            this.sellers++;
            sellerHere = true;
            const sp = at(c - 5, side * (half + 3.3));
            this.saleSign ??= this.signMat(paint(64, 32, (cx, w, h) => {
              cx.fillStyle = '#b8966a'; cx.fillRect(0, 0, w, h);
              cx.fillStyle = '#2a2a3a'; cx.font = 'italic bold 13px "PT Sans Narrow", "Arial Narrow", sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
              cx.fillText('РЕДИСКА', w / 2, 11, w - 4); cx.font = 'italic 10px "PT Sans Narrow", "Arial Narrow", sans-serif'; cx.fillText('лук, щавель, банки', w / 2, 24, w - 4);
            }, { repeat: false }));
            roadsideSale(b, sp, this.saleSign, r, cols);
            this.townSeats.push({ at: sp, who: 'babka' });
          }
        }
        s += plotW;
      }
    }
    cols.forEach((c) => this.colliders.add(c));
  }

  private buildStops(b: Bucket): void {
    const m = this.ground.marks;
    const main = this.ground.main;
    const cols: Collider[] = [];
    const halfS = main.zoneAt(m.sosStop).width / 2;
    busStop(b, this.place(m.sosStop - 2, halfS + 3.8), cols);
    signPost(b, this.place(m.sosStop + 4, halfS + 1.5, false, Math.PI), this.signMat(busSignTex()), 0.6, 0.6, 2.4, 1);
    const halfZ = main.zoneAt(m.zarStop).width / 2;
    const sp = this.place(m.zarStop - 2, halfZ + 12);
    sp.y = this.groundMin(sp, 10, 8);
    shop(b, sp, cols);
    bench(b, this.place(m.zarStop + 5, halfZ + 6.5));
    cols.forEach((c) => this.colliders.add(c));

    const mk = (id: string, name: string, s: number, lat: number, coat: string, scarf: string, apron: boolean, body: 'dress' | 'woman', speaker: string, line: string, cargo: string) => {
      const p = this.place(s, lat);
      const person = makePerson(coat, scarf, apron, body);
      person.group.position.set(p.x, p.y, p.z);
      person.group.rotation.y = p.rot;
      this.group.add(person.group);
      this.people.push(person);
      this.stops.push({ id, name, s, pos: new THREE.Vector3(p.x, p.y, p.z), person, speaker, line, cargo, done: false });
    };
    mk('sosnovka', 'Сосновка', m.sosStop + 1, halfS + 2.0, '#5a4a6a', '#c8452e', false, 'dress', 'Нина Петровна',
      'Ой, сынок, приехал! А я уж думала — по такой дороге и не доберёшься. Пенсия да районка — вот и вся радость. Возьми яблок, своих, антоновка.',
      'пенсия, газеты');
    mk('zarechye', 'Заречье', m.zarStop + 1, halfZ + 2.3, '#3a4a5a', '#e8e0d0', true, 'woman', 'Валентина, продавщица сельпо',
      'Через Серебрянку перебрался? Молодец. Посылки сюда, накладные — мне. Чай будешь? Ливень-то какой, переждёшь хоть.',
      'посылки, накладные');
  }

  /** A Place beside any road (not only the main one), `lat` metres to its right. */
  private placeOn(road: Road, s: number, lat: number, faceRoad = true, extraRot = 0): Place {
    const f = road.frame(clamp(s, 0, road.length));
    const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
    const side = Math.sign(lat) || 1;
    const rot = faceRoad ? Math.atan2(-side * f.rx, -side * f.rz) : Math.atan2(f.tx, f.tz);
    return { x, y: this.ground.terrainAt(x, z), z, rot: rot + extraRot };
  }

  /**
   * The places off the route, at the ends and bends of the new back roads: a farmstead,
   * the forestry, an apiary, the old kolkhoz farm and the cemetery, each with a name board
   * where its road leaves the main one.
   */
  private buildPOIs(b: Bucket, r: RNG): void {
    const g = this.ground;
    const cols: Collider[] = [];
    const nameTex = (text: string) => paint(192, 40, (c, w, h) => {
      c.fillStyle = '#1f4e8a'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#e8e8e0'; c.fillRect(3, 3, w - 6, h - 6);
      c.fillStyle = '#1f4e8a'; c.fillRect(5, 5, w - 10, h - 10);
      c.fillStyle = '#f2f2ea'; c.font = 'bold 17px "PT Sans Narrow", "Arial Narrow", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(text.toUpperCase(), w / 2, h / 2 + 1, w - 16);
    }, { repeat: false });
    const clear = (p: Place, rad: number) => this.exclusions.push({ x: p.x, z: p.z, r: rad });
    for (const poi of g.pois) {
      const road = poi.road;
      const half = road.zoneAt(poi.s).width / 2;
      // the board on the main road at the turn-off, facing traffic from both ways
      const mh = g.main.zoneAt(poi.mainS).width / 2;
      const f0 = road.frame(8);
      const mf = g.main.frame(poi.mainS);
      const sideSign = Math.sign((f0.x - mf.x) * mf.rx + (f0.z - mf.z) * mf.rz) || 1;
      const sp = this.place(poi.mainS - 14, sideSign * (mh + 2.2), false, Math.PI / 2);
      signPost(b, sp, this.signMat(nameTex(poi.name)), 1.6, 0.4, 2.2, 2);
      const at = (s: number, lat: number, face = true, rot = 0) => this.placeOn(road, s, lat, face, rot);
      const S = poi.s;
      // the one who comes out to the post van
      const addressee = (p: Place, person: Person, speaker: string, line: string) => {
        p.y = poi.kind === 'apiary' ? this.surfaceHeightAt(p.x, p.z) : this.ground.terrainAt(p.x, p.z);
        person.group.position.set(p.x, p.y, p.z);
        person.group.rotation.y = p.rot;
        this.group.add(person.group);
        this.people.push(person);
        this.stops.push({ id: poi.kind, name: poi.name[0].toUpperCase() + poi.name.slice(1), s: poi.mainS, pos: new THREE.Vector3(p.x, p.y, p.z), person, speaker, line, cargo: '', done: false, turn: { name: poi.name, s: poi.mainS } });
      };
      const ADDRESSEE: Partial<Record<Poi['kind'], () => void>> = {
        khutor: () => addressee(at(S - 30, half + 2), makeMan('#5a6a4a', '#2e2a30', '#b8b4ac'), 'Василий Степанович, Берёзовка',
          'О, почта! Я уж думал, про Берёзовку забыли. Давай сюда, давай. Молоко будешь? Своё, утреннее.'),
        kolkhoz: () => addressee(at(S - 14, -(half + 2)), makePerson('#7a5a3a', '#d8c8a0', false, 'woman'), 'Галина Ивановна, зоотехник',
          'Наконец-то! Без бумаг у нас ни одна корова не доится, — шучу. Давай, распишусь. Ты на ферме-то не застрял?'),
        forestry: () => addressee(at(S - 6, half + 2), makeMan('#4a5a3a', '#3a3a30', '#5a4232'), 'Фёдор, лесник',
          'Здорово. Ты через лес — и ни одного дерева не задел? Уважаю. Давай газеты, а то я тут совсем одичал.'),
        apiary: () => addressee(at(S - 20, half + 3.25), new Person('rashit', {}), 'Рашит-агай, пасечник',
          'Тихо, тихо, не гуди — пчёлы гудок не любят. Давай, улым, что привёз. Мёду баночку возьмёшь? Или кумыса?'),
      };
      switch (poi.kind) {
        case 'khutor': {
          for (const [ds, lat] of [[-75, 14], [-42, -15], [-12, 14]] as [number, number][]) {
            const p = at(S + ds, lat * (1 + (half > 2 ? 0.1 : 0)));
            p.y = this.groundMin(p, 8, 8);
            izba(b, p, r, r() < 0.4, cols);
            clear(p, 10);
          }
          well(b, at(S - 58, 7), cols);
          woodpile(b, at(S - 26, -9));
          for (let i = 0; i < 3; i++) { const hp = at(S - 110 + i * 22, -26 - i * 4); haystack(b, hp, r, cols); clear(hp, 4); }
          break;
        }
        case 'forestry': {
          const house = at(S, 12);
          house.y = this.groundMin(house, 8, 8);
          izba(b, house, r, true, cols);
          clear(house, 12);
          for (const ds of [-22, 24]) { const sh = at(S + ds, -11); shed(b, sh, r, cols); clear(sh, 6); }
          for (let i = 0; i < 4; i++) woodpile(b, at(S - 14 + i * 3.2, -15, true, 0.05 * i));
          for (let i = 0; i < 7; i++) b.add('boards', new THREE.CylinderGeometry(0.26, 0.26, 5.5, 7), T(at(S + 30, -10 - i * 0.2), -0.8 + (i % 4) * 0.52, 0.26 + Math.floor(i / 4) * 0.45, 0, Math.PI / 2, 0, 0), '#8a6a4a');
          break;
        }
        case 'apiary': {
          const hut = at(S - 34, 9);
          shed(b, hut, r, cols);
          clear(hut, 8);
          const tints = ['#e0c860', '#6a8aa8', '#d4ccba', '#b0704c', '#7a9a5a'];
          for (let row = 0; row < 2; row++) for (let i = 0; i < 6; i++) {
            const hp = at(S - 40 + i * 2.2, -8 - row * 3.4, true, (r() - 0.5) * 0.3);
            b.add('flat', boxGeo(0.5, 0.42, 0.62), T(hp, 0, 0.5, 0), tints[(i + row * 2) % tints.length]);
            b.add('flat', boxGeo(0.56, 0.05, 0.7), T(hp, 0, 0.74, 0), '#9a9a90');
            for (const x of [-0.2, 0.2]) b.add('flat', boxGeo(0.06, 0.28, 0.06), T(hp, x, 0.14, 0), '#5c5040');
          }
          well(b, at(S - 70, 7), cols);
          break;
        }
        case 'kolkhoz': {
          const origin = at(S, 0, false);
          g.farmyardContains = farmyardFootprint(origin);
          buildFarmyard(b, origin, (x, z) => this.surfaceHeightAt(x, z), mulberry32(199804), cols);
          clear(origin, 55);
          break;
        }
        case 'cemetery': {
          const c0 = at(S, 16 + 9);
          clear(c0, 20);
          const fy = c0.rot;
          const P = (lx: number, lz: number): Place => ({ x: c0.x + lx * Math.cos(fy) + lz * Math.sin(fy), y: c0.y, z: c0.z - lx * Math.sin(fy) + lz * Math.cos(fy), rot: fy });
          for (const [lx, lz, len, rot] of [[0, -9, 20, 0], [0, 9, 20, 0], [-10, 0, 18, Math.PI / 2], [10, 0, 18, Math.PI / 2]] as [number, number, number, number][]) {
            const q = P(lx, lz); q.rot = fy + rot; q.y = this.groundMin(q, len, 1);
            fence(b, q, len, r);
          }
          for (let ix = -3; ix <= 3; ix++) for (let iz = -2; iz <= 2; iz++) {
            if (r() < 0.25) continue;
            const q = P(ix * 2.6 + (r() - 0.5) * 0.5, iz * 3 + 1);
            q.y = this.ground.terrainAt(q.x, q.z);
            const tint = r() < 0.5 ? '#6a5a44' : '#d8d4c6';
            b.add('flat', boxGeo(0.07, 1.25, 0.07), T(q, 0, 0.62, 0), tint);
            b.add('flat', boxGeo(0.5, 0.07, 0.07), T(q, 0, 0.98, 0), tint);
            b.add('flat', boxGeo(0.9, 0.12, 1.6), T(q, 0, 0.06, 0.7), '#9a9488');
          }
          break;
        }
      }
      ADDRESSEE[poi.kind]?.();
    }
    cols.forEach((c) => this.colliders.add(c));
  }

  /** Strollers along the verges of every village and hamlet. */
  private buildVillagers(r: RNG): void {
    const g = this.ground;
    this.villagers = new Villagers(g, this.colliders.dynamic);
    this.group.add(this.villagers.group);
    const COATS = ['#5a4a6a', '#6a4a3a', '#3a4a5a', '#7a5a3a', '#4a5a3a', '#8a3a3a', '#5a5a62'];
    const SCARVES = ['#c8452e', '#d8c8a0', '#e8e0d0', '#2e5a8a', '#8a6a2e', '#c8a0a0'];
    const SHIRTS = ['#6a6a5a', '#4a5a7a', '#7a4a3a', '#8a8a78', '#3a4a3a', '#a89a78'];
    const pickOf = <T>(l: T[]) => l[Math.floor(r() * l.length)];
    for (const [a, b] of this.hamlets) {
      const n = clamp(Math.round((b - a) / 80), 1, 4);
      for (let i = 0; i < n; i++) {
        const s = a + 8 + r() * Math.max(1, b - a - 16);
        const half = g.main.zoneAt(s).width / 2;
        const side = r() < 0.5 ? -1 : 1;
        const lat = side * (half + 3.6 + r() * 3.4);
        const p = this.place(s, lat);
        if (this.exclusions.some((e) => Math.hypot(e.x - p.x, e.z - p.z) < e.r)) continue;
        const k = r();
        const person = k < 0.4 ? makePerson(pickOf(COATS), pickOf(SCARVES), r() < 0.4, r() < 0.6 ? 'dress' : 'woman')
          : makeMan(pickOf(SHIRTS), r() < 0.5 ? '#2e2a30' : '#3a3a32', r() < 0.4 ? '#8e8880' : '#3a2e26');
        this.villagers.add(person, s, lat, [a, b]);
      }
    }
  }

  private buildLandmarks(b: Bucket, r: RNG): void {
    const g = this.ground;
    const m = g.marks;
    const cols: Collider[] = [];
    waterTower(b, this.place(m.tower, -62), cols);
    const cp: Place = { x: g.churchPos.x, y: g.terrainAt(g.churchPos.x, g.churchPos.y) - 0.3, z: g.churchPos.y, rot: 0.6 };
    church(b, cp, cols);
    this.exclusions.push({ x: cp.x, z: cp.z, r: 30 });
    // timber stack by the forest road
    const lp = this.place(m.forest + 280, main(g).zoneAt(m.forest + 280).width / 2 + 4.5, false);
    for (let i = 0; i < 9; i++) {
      const row = i < 4 ? 0 : i < 7 ? 1 : 2;
      const k = i < 4 ? i : i < 7 ? i - 4 : i - 7;
      b.add('boards', new THREE.CylinderGeometry(0.26, 0.26, 6, 7), T(lp, -0.8 + k * 0.52 + row * 0.26, 0.26 + row * 0.45, 0, Math.PI / 2, 0, 0), '#8a6a4a');
    }
    cols.push({ x: lp.x, z: lp.z, r: 3, hw: 1.2, hd: 3, rot: lp.rot, box: true });
    // haystacks
    let n = 0, guard = 0;
    while (n < 46 && guard++ < 2000) {
      const s = rand(r, m.town + 100, g.main.length - 50);
      const tag = g.main.zoneAt(s).tag;
      if (tag === 'forest' || tag === 'mud' || this.inVillage(s)) continue;
      const lat = (r() < 0.5 ? -1 : 1) * rand(r, 30, 170);
      const p = this.place(s, lat, false, r() * 6);
      if (g.nearestRoad(p.x, p.z, 16) || this.layout(p.x, p.z).dens > 0.15 || this.rail.dist(p.x, p.z) < 15 || this.exclusions.some((e) => Math.hypot(e.x - p.x, e.z - p.z) < e.r + 3)) continue;
      haystack(b, p, r, cols);
      this.exclusions.push({ x: p.x, z: p.z, r: 4 });
      n++;
    }
    cols.forEach((c) => this.colliders.add(c));
  }

  private buildPoles(b: Bucket, r: RNG): void {
    const g = this.ground;
    const m = g.marks;
    const wires: number[] = [];
    const run = (road: Road, from: number, to: number, sideFn: (s: number) => number, step: number) => {
      let prev: THREE.Vector3[] | null = null;
      let prevSide = 0;
      for (let s = from; s < to; s += step) {
        const zone = road.zoneAt(s);
        if (road === g.main && Math.abs(s - m.bridge) < 30) { prev = null; continue; }
        const side = sideFn(s);
        if (side !== prevSide) prev = null;
        prevSide = side;
        const f = road.frame(s);
        const edge = zone.width / 2 + 5.5;
        let x = f.x + f.rx * side * edge, z = f.z + f.rz * side * edge;
        const inLane = (px: number, pz: number) => {
          const hit = g.nearestRoad(px, pz, 16);
          return !!hit && Math.abs(hit.lat) < hit.sample.road.zoneAt(hit.s).width / 2 + 0.8;
        };
        if (inLane(x, z)) {
          let clear = false;
          for (let extra = 2; extra <= 10; extra += 2) {
            const lat2 = side * (zone.width / 2 + 5.5 + extra);
            const x2 = f.x + f.rx * lat2, z2 = f.z + f.rz * lat2;
            if (!inLane(x2, z2)) { x = x2; z = z2; clear = true; break; }
          }
          if (!clear) { prev = null; continue; }
        }
        if (this.rail.dist(x, z) < 6) { prev = null; continue; }
        const p: Place = { x, y: g.terrainAt(x, z) - 0.2, z, rot: Math.atan2(f.tx, f.tz) + Math.PI / 2 };
        const { top } = pole(b, p, r, false);
        this.colliders.add({ x, z, r: 0.3, hw: 0, hd: 0, rot: 0, box: false });
        this.exclusions.push({ x, z, r: 3 });
        if (prev) {
          for (let k = 0; k < top.length; k++) {
            const a = prev[k], c = top[k];
            const N = 8;
            for (let i = 0; i < N; i++) {
              const t0 = i / N, t1 = (i + 1) / N;
              const sag = (t: number) => 0.7 * (1 - (2 * t - 1) ** 2);
              wires.push(lerp(a.x, c.x, t0), lerp(a.y, c.y, t0) - sag(t0), lerp(a.z, c.z, t0), lerp(a.x, c.x, t1), lerp(a.y, c.y, t1) - sag(t1), lerp(a.z, c.z, t1));
            }
          }
        }
        prev = top;
      }
    };
    run(g.main, m.town + 20, g.main.length - 8, (s) => (s < m.junction ? -1 : 1), 46);
    run(g.stub, 20, g.stub.length - 5, () => -1, 46);
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
    this.group.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x262626 })));
  }

  private buildSigns(b: Bucket): void {
    const m = this.ground.marks;
    const main = this.ground.main;
    const put = (s: number, tex: THREE.Texture, w: number, h: number, height = 2.2, posts = 1, side = 1) => {
      const half = main.zoneAt(s).width / 2;
      const f = main.frame(s);
      const lat = side * (half + 1.9);
      const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
      const rot = side > 0 ? Math.atan2(-f.tx, -f.tz) : Math.atan2(f.tx, f.tz);
      signPost(b, { x, y: this.ground.terrainAt(x, z), z, rot }, this.signMat(tex), w, h, height, posts);
      this.colliders.add({ x, z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
    };
    put(m.town, settlementSign('Ключевск', true), 2.2, 0.82, 2.1, 2);
    // the turn into the wood for Urmanly, for those coming up the highway from the fork
    put(m.home + 25, directionSign([['Урманлы', '1']], 'right'), 2.0, 1.0, 2.2, 2, -1);
    // …and for those coming out of town past the GAI post
    put(m.home - 30, directionSign([['Урманлы', '1']], 'left'), 2.0, 1.0, 2.2, 2);
    // priority road & gas station signs along the main highway
    put(m.home - 45, prioritySign(), 0.8, 0.8, 2.2, 1, 1);
    put(m.home - 55, gasServiceSign(), 0.9, 1.1, 2.2, 1, 1);
    put(m.home + 45, prioritySign(), 0.8, 0.8, 2.2, 1, -1);
    put(m.home + 55, gasServiceSign(), 0.9, 1.1, 2.2, 1, -1);

    // signs along the country road (homeRoad) approaching the intersection (driver's right side)
    const putRoad = (road: Road, s: number, tex: THREE.Texture, w: number, h: number, height = 2.2, posts = 1, side = -1) => {
      const halfR = road.zoneAt(s).width / 2;
      const fR = road.frame(s);
      const lat = side * (halfR + 1.8);
      const x = fR.x + fR.rx * lat, z = fR.z + fR.rz * lat;
      const rot = Math.atan2(fR.tx, fR.tz);
      signPost(b, { x, y: this.ground.terrainAt(x, z), z, rot }, this.signMat(tex), w, h, height, posts);
      this.colliders.add({ x, z, r: 0.2, hw: 0, hd: 0, rot: 0, box: false });
    };
    putRoad(this.ground.homeRoad, 32, gasServiceSign(), 0.9, 1.1, 2.2, 1, -1);
    putRoad(this.ground.homeRoad, 20, yieldSign(), 0.9, 0.9, 2.2, 1, -1);
    putRoad(this.ground.homeRoad, 8, directionSign([['Ключевск', '1']], 'right'), 2.2, 1.1, 2.3, 2, -1);
    put(m.potholesFrom - 40, warningSign('uneven'), 1.0, 1.0, 2.2);
    // 60 zone around the GAI post, both directions (plus after the Urmanly merge)
    put(m.town + 170, limitSign(60), 0.9, 0.9, 2.2);
    put(m.town + 490, limitSign(60), 0.9, 0.9, 2.2, 1, -1);
    put(m.home - 15, limitSign(60), 0.9, 0.9, 2.2, 1, -1);
    put(m.town + 470, limitSign(60, true), 0.9, 0.9, 2.2);
    put(m.junction - 150, directionSign([['Сосновка', '1'], ['Заречье', '3']], 'right'), 2.4, 1.2, 2.3, 2);
    put(m.junction + 60, directionSign([['Сосновка', '1'], ['Заречье', '3']], 'up'), 2.0, 1.0, 2.2, 2);
    // straight on at the fork, along the branch road
    put(m.junction - 125, directionSign([['Кайынлы', '2'], ['оз. Кайынкуль', '1']], 'up'), 2.2, 1.1, 2.3, 2);
    put(m.sosStart, settlementSign('Сосновка', false), 2.2, 0.82, 2.1, 2);
    put(m.sosEnd, settlementSign('Сосновка', true), 2.2, 0.82, 2.1, 2);
    put(m.mud - 50, warningSign('slippery'), 1.0, 1.0, 2.2);
    put(m.bridge - 34, blueSign(['р. Серебрянка']), 2.2, 0.55, 2.0);
    put(m.zarStart, settlementSign('Заречье', false), 2.2, 0.82, 2.1, 2);
    put(m.zarStart + 40, warningSign('kids'), 1.0, 1.0, 2.2);
    for (let k = 1; k * 1000 < main.length - 100; k++) put(k * 1000, kmPost(k + 41), 0.4, 0.4, 0.9, 1, -1);
  }

  // ------------------------------------------------------------ vegetation

  private addTree(kind: TreeKind, x: number, z: number, h: number, r: RNG, force = false): void {
    if (this.rail && this.rail.dist(x, z) < (kind === 'reeds' || kind === 'bush' ? 5 : 9)) return;
    if (this.townDriveAt(x, z, 2)) return;
    if (!force && this.exclusions.some((e) => Math.abs(e.x - x) < e.r && Math.abs(e.z - z) < e.r && Math.hypot(e.x - x, e.z - z) < e.r)) return;
    const aspect = kind === 'spruce' ? 0.46 : kind === 'bush' ? 1.1 : kind === 'reeds' ? 0.9 : 0.52;
    const y = this.ground.terrainAt(x, z) - 0.25;
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * Math.PI),
      new THREE.Vector3(h * aspect, h, h * aspect),
    );
    const key = `${kind}@${cellKey(x, z, PROP_CELL)}`;
    let t = this.trees.get(key);
    if (!t) { t = { kind, m: [], c: [] }; this.trees.set(key, t); }
    t.m.push(m);
    const v = 0.82 + r() * 0.22;
    t.c.push(kind === 'birch' ? new THREE.Color(v, v * (0.92 + r() * 0.1), v * (0.8 + r() * 0.2)) : new THREE.Color(v, v, v));
    const f = this.ground.field(x, z);
    if (f.d < 45 && kind !== 'reeds') this.colliders.add({ x, z, r: kind === 'bush' ? 0.6 : 0.35, hw: 0, hd: 0, rot: 0, box: false, soft: kind === 'bush' });
  }

  private buildVegetation(r: RNG): void {
    const g = this.ground;
    const step = 6.5;
    const x1 = g.minX + g.nx * g.step, z1 = g.minZ + g.nz * g.step;
    for (let x = g.minX; x < x1; x += step) {
      for (let z = g.minZ; z < z1; z += step) {
        const px = x + r() * step, pz = z + r() * step;
        const lay = this.layout(px, pz);
        // past the road field (480 m) the fog has it all: the hills there keep only their dark wood colour
        if (lay.d > 620) continue;
        const nr = g.nearestRoad(px, pz, 12);
        if (nr && Math.abs(nr.lat) < nr.sample.road.zoneAt(nr.s).width / 2 + 3.2) continue;
        const dr = g.riverDist(px, pz);
        if (dr < 17) {
          if (dr > 9 && r() < 0.35 && lay.d > 6) this.addTree('reeds', px, pz, rand(r, 1.5, 2.2), r);
          continue;
        }
        // reeds round the lake, thickest at the water's edge; nothing else on the shore
        const dl = Math.hypot(px - g.lake.x, pz - g.lake.z) - g.lake.r;
        if (dl < 12) {
          if (dl > -9 && r() < 0.55 - Math.abs(dl + 2) * 0.03 && lay.d > 6) this.addTree('reeds', px, pz, rand(r, 1.6, 2.4), r);
          continue;
        }
        if (Math.hypot(px - g.quarryPit.x, pz - g.quarryPit.z) < g.quarryPit.r + 14) continue;
        // far from the road the trees thin out (fewer, taller, the fog does the rest); the hills keep enough to read as woods
        const far = lay.hill > 0.15 ? 0.5 : lay.d > 330 ? 0.4 : 1;
        if (lay.d < 16 && lay.tag !== 'town' && !this.inVillage(lay.s) && !(lay.fieldRoad && lay.s > 45 && lay.s < g.fieldRoad.length - 45) && r() < 0.05) { this.addTree('bush', px, pz, rand(r, 2.2, 3.6), r); continue; }
        if (r() > lay.dens * 0.5 * far) continue;
        let kind: TreeKind;
        const k = r();
        if (lay.belt) kind = k < 0.85 ? 'birch' : 'bush';
        else if (lay.hill > 0.3) kind = k < 0.4 ? 'birch' : k < 0.72 ? 'spruce' : k < 0.9 ? 'pine' : 'bush';
        else if (lay.tag === 'bor') kind = k < 0.78 ? 'pine' : k < 0.95 ? 'birch' : 'spruce';
        else if (lay.tag === 'forest' && lay.main) kind = k < 0.45 ? 'spruce' : k < 0.8 ? 'birch' : 'pine';
        else if (lay.tag === 'mud') kind = k < 0.5 ? 'bush' : k < 0.85 ? 'birch' : 'spruce';
        else kind = k < 0.6 ? 'birch' : k < 0.72 ? 'pine' : k < 0.86 ? 'spruce' : 'bush';
        const h = kind === 'birch' ? rand(r, 10, 17) : kind === 'spruce' ? rand(r, 12, 21) : kind === 'pine' ? rand(r, 14, 21) : rand(r, 2.6, 4.2);
        this.addTree(kind, px, pz, h * (lay.hill > 0.15 ? 1.25 : lay.d > 330 ? 1.15 : 1), r);
      }
    }
    const geo = crossQuads(3);
    const texFor: Record<TreeKind, THREE.Texture> = { birch: this.T.birch, spruce: this.T.spruce, pine: this.T.pine, bush: this.T.bush, reeds: this.T.reeds };
    const mats = new Map<TreeKind, THREE.MeshLambertMaterial>();
    for (const [key, t] of this.trees) {
      if (!t.m.length) continue;
      let mtl = mats.get(t.kind);
      if (!mtl) {
        mtl = new THREE.MeshLambertMaterial({ map: texFor[t.kind], alphaTest: 0.5, side: THREE.DoubleSide });
        snowy(mtl, 'dust');
        mats.set(t.kind, mtl);
        if (t.kind === 'birch') this.birchMat = mtl;
        if (t.kind === 'bush') this.bushMat = mtl;
        if (t.kind === 'birch' || t.kind === 'bush') this.leafy.push(mtl);
      }
      const mesh = new THREE.InstancedMesh(geo, mtl, t.m.length);
      t.m.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, t.c[i]); });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      // the bounds of this cell's trees, for culling
      mesh.computeBoundingSphere();
      mesh.name = `trees:${key}`;
      this.group.add(mesh);
    }
    this.trees.clear();
  }

  /** Farm animals out (grazing season) or in the byres (late autumn to spring). */
  setGrazing(on: boolean): void {
    this.grazing = on;
    for (const a of this.fauna) if (a.kind !== 'dog' && a.kind !== 'goose') a.stabled = !on;
  }

  spawnAnimal(kind: AnimalKind, x: number, z: number, yaw: number, leash = 10, options: AnimalOptions = {}): Animal {
    if (kind === 'dog') {
      // Cycle through all four combinations without consuming the map's RNG.
      const i = this.dogCount++ % 4;
      options = { dogModel: i % 2 === 0 ? 'dog1' : 'dog2', temperament: i < 2 ? 'excitable' : 'calm', ...options };
    }
    if (kind === 'cow') {
      const cowModel = this.cowsSpawned++ % 2 === 0 ? 'cow1' : 'cow2';
      options = { cowModel, ...options };
    }
    const a = new Animal(kind, x, z, yaw, this.ground, leash, options);
    a.stabled = kind !== 'dog' && kind !== 'goose' && !this.grazing;
    if (kind === 'goose') {
      // The flocks are ambient like the original birds. Space out calls from nearby flockmates.
      a.onGooseCall = distance => {
        if (this.gooseCallT > 0 || !this.onGooseCall) return;
        this.gooseCallT = 0.9;
        this.onGooseCall(distance);
      };
    } else {
      a.onHit = (an, sp) => { this.onAnimalHit?.(an.kind, sp); };
      this.colliders.dynamic.push(a.col);
    }
    if (kind === 'dog') a.onBark = () => this.onBark?.();
    if (kind === 'cow') a.onCowPat = (origin, vx, vz) => this.cowPats.release(origin, vx, vz);
    this.group.add(a.group);
    this.fauna.push(a);
    return a;
  }

  /** What the land is at a point: a ploughed field, stubble, or neither (as the terrain is painted). */
  fieldKind(x: number, z: number): 'plough' | 'stubble' | null {
    const lay = this.layout(x, z);
    if (!(lay.dens < 0.22 && lay.d > 45 && lay.hill < 0.2)) return null;
    // not in a village: houses, yards and the rest keep their ground
    if (this.exclusions.some((e) => Math.hypot(e.x - x, e.z - z) < e.r + 25)) return null;
    const n = fbm(x * 0.0022, z * 0.0022, 2, 23);
    return n > 0.63 ? 'plough' : n > 0.56 ? 'stubble' : null;
  }

  private buildFauna(r: RNG): void {
    const g = this.ground, m = g.marks;
    const add = (kind: AnimalKind, p: Place, leash = 14, block = false, dir?: { x: number; z: number }) => {
      const a = this.spawnAnimal(kind, p.x, p.z, p.rot + r() * 6, leash);
      if (block) { a.roadDir = dir; a.block(); }
    };
    const herd = (kind: AnimalKind, s: number, lat: number, n: number, spread = 40, leash = 18, road?: Road) => {
      for (let i = 0; i < n; i++) {
        const p = road ? this.placeOn(road, s + rand(r, -spread, spread), lat * rand(r, 0.8, 1.3), false) : this.place(s + rand(r, -spread, spread), lat * rand(r, 0.8, 1.3), false);
        add(kind, p, leash);
      }
    };
    // pastures along the route
    herd('cow', m.sosStart - 170, -60, 5);
    herd('cow', m.bridge + 140, -60, 3);
    herd('sheep', m.sosStart - 60, 55, 6, 25, 10);
    herd('horse', m.zarStart - 80, 70, 2, 20, 20);
    herd('horse', m.town + 1000, -75, 2, 20, 20);
    herd('sheep', m.zarStart + 140, -50, 4, 20, 8);
    // out along the branch: cows on the lake meadow, sheep and a dog at Kainly
    const br = g.branch;
    const lf = g.stub.frame(br.lake);
    const lakeSide = (g.lake.x - lf.x) * lf.rx + (g.lake.z - lf.z) * lf.rz > 0 ? 1 : -1;
    herd('cow', (br.borEnd + br.lake) / 2, -lakeSide * 55, 4, 40, 18, g.stub);
    herd('sheep', br.kaiStart + 40, -60, 5, 25, 10, g.stub);
    add('dog', this.placeOn(g.stub, br.kaiStop + 30, -16, false), 8);
    // Klyuchevsk's strays: one about the kiosks, one by the garages
    add('dog', this.place(128, 11, false), 12);
    add('dog', this.place(228, 14, false), 10);
    // Urmanly: horses at the hay behind the gardens, sheep on the meadow across the street, a dog on the verge (no pigs in an aul)
    {
      const hr = g.homeRoad, v = g.homeMarks.village;
      herd('horse', v + 120, 66, 2, 20, 10, hr);
      herd('sheep', v + 55, -68, 5, 20, 9, hr);
      add('dog', this.placeOn(hr, v + 62, -4.6, false), 7);
    }
    // yards: pigs and a watch-dog in every hamlet
    for (const [a, b] of this.hamlets) {
      const s = (a + b) / 2;
      const side = r() < 0.5 ? -1 : 1;
      const half = g.main.zoneAt(s).width / 2;
      add('dog', this.place(s + rand(r, -20, 20), side * (half + 7), false), 9);
      if (r() < 0.7) add('pig', this.place(s + rand(r, -30, 30), side * (half + 18), false), 5);
    }
    // the back roads have their own herds
    for (const poi of g.pois) {
      if (poi.kind === 'kolkhoz') {
        const origin = this.placeOn(poi.road, poi.s, 0, false);
        for (const cow of farmCowPlaces(origin, (x, z) => g.terrainAt(x, z))) {
          this.spawnAnimal('cow', cow.x, cow.z, cow.rot, 2, { penned: true });
        }
        herd('horse', poi.s - 65, -58, 2, 14, 10, poi.road);
      }
      if (poi.kind === 'khutor') { herd('pig', poi.s, 20, 3, 15, 5, poi.road); add('dog', this.placeOn(poi.road, poi.s, 11, false), 8); herd('sheep', poi.s, -30, 4, 20, 8, poi.road); }
      if (poi.kind === 'apiary') add('dog', this.placeOn(poi.road, poi.s, 12, false), 8);
    }
    // a cow that has wandered onto a track and will not budge until hooted off
    for (const s of [m.forest + 380, m.forest + 900, m.bridge + 100]) {
      const f = g.main.frame(s);
      add('cow', { x: f.x + f.rx * 0.5, y: 0, z: f.z + f.rz * 0.5, rot: Math.atan2(f.rx, f.rz) }, 6, true, { x: f.tx, z: f.tz });
    }
    for (const poi of g.pois) if (poi.kind === 'forestry') {
      const f = poi.road.frame(poi.s * 0.5);
      add('cow', { x: f.x, y: 0, z: f.z, rot: Math.atan2(f.rx, f.rz) }, 5, true, { x: f.tx, z: f.tz });
    }
    // The dirt to the right of the home driveway, between the van and the fence.
    for (const [lx, lz, turn] of [[4.1, 5.2, 0.6], [5.3, 6.2, 2.8], [4.3, 7.6, 5]]) {
      const p = this.yardPoint(lx, lz);
      this.spawnAnimal('hen', p.x, p.z, this.yard.rot + turn, 1.1);
    }
  }

  /**
   * Things that happen on the road: a tractor parked across the track at the river meadow,
   * a broken-down lorry on the forest bypass with its driver waving a spanner.
   */
  private buildEvents(r: RNG): void {
    const g = this.ground, m = g.marks;
    // ---- tractor across the track after the bridge
    {
      const s = m.bridge + 125;
      const f = g.main.frame(s);
      const x = f.x + f.rx * 1.0, z = f.z + f.rz * 1.0;
      const yaw = Math.atan2(f.tx, f.tz) + Math.PI / 2;
      const model = buildVehicle('tractor', '#3a6aa8', 2);
      model.lights && (model.lights.visible = false);
      model.group.position.set(x, g.height(x, z), z);
      model.group.rotation.y = yaw;
      this.group.add(model.group);
      const col: Collider = { x, z, r: model.length / 2, hw: model.width / 2, hd: model.length / 2, rot: yaw, box: true, mass: 4500 };
      this.colliders.dynamic.push(col);
      const farmer = makeMan('#5a5a48', '#2e2a30', '#8e8880');
      const fp = { x: x + Math.sin(yaw + 1.6) * 2.4 + f.tx * 1.5, z: z + Math.cos(yaw + 1.6) * 2.4 + f.tz * 1.5 };
      this.group.add(farmer.group);
      farmer.group.position.set(fp.x, g.height(fp.x, fp.z), fp.z);
      farmer.group.rotation.y = yaw + 0.8;
      this.people.push(farmer);
      this.events.push({ id: 'tractor', s, state: 'wait', t: 0, honks: 0, model, col, yaw, dir: { x: Math.sin(yaw), z: Math.cos(yaw) }, farmer, told: false, x, z, x0: x, z0: z, away: 0 });
    }
    // ---- broken lorry on the forest bypass, half in the lane, its driver beside it
    {
      const road = g.sideRoads.find((q) => q.id === 'forest-bypass');
      if (road) {
        const s = road.length * 0.45;
        const f = road.frame(s);
        const x = f.x + f.rx * 0.9, z = f.z + f.rz * 0.9;
        const yaw = Math.atan2(f.tx, f.tz) + 0.06;
        const model = buildVehicle('zil', '#6a8a5a', 1);
        if (model.lights) model.lights.visible = false;
        model.group.position.set(x, g.height(x, z), z);
        model.group.rotation.y = yaw;
        this.group.add(model.group);
        const col: Collider = { x, z, r: 4, hw: model.width / 2, hd: model.length / 2, rot: yaw, box: true, mass: 5000 };
        this.colliders.dynamic.push(col);
        const driver = makeMan('#6a4a3a', '#2e2a30');
        const dp = { x: x - f.rx * 2.5 - f.tx * 1.0, z: z - f.rz * 2.5 - f.tz * 1.0 };
        driver.group.position.set(dp.x, g.height(dp.x, dp.z), dp.z);
        driver.group.rotation.y = Math.atan2(f.rx, f.rz) + Math.PI;
        this.group.add(driver.group);
        this.people.push(driver);
        // a warning triangle on the road behind it
        const tri = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.5, 3), new THREE.MeshLambertMaterial({ color: '#c8281e', emissive: '#601008' }));
        tri.position.set(x - f.tx * 22 + f.rx * 0.3, g.height(x - f.tx * 22, z - f.tz * 22) + 0.3, z - f.tz * 22 + f.rz * 0.3);
        this.group.add(tri);
        this.events.push({ id: 'lorry', s, state: 'wait', t: 0, honks: 0, model, col, yaw, dir: { x: 0, z: 0 }, farmer: driver, told: false, x, z, x0: x, z0: z, away: 0 });
      }
    }
  }

  /** A new run: the tractor is back across the track, the lorry still broken. */
  resetEvents(): void {
    for (const e of this.events) {
      e.state = 'wait'; e.t = 0; e.honks = 0; e.away = 0; e.told = false;
      e.x = e.x0; e.z = e.z0;
      e.model.group.position.set(e.x, this.ground.height(e.x, e.z), e.z);
      e.col.x = e.x; e.col.z = e.z;
      e.farmer.group.visible = true;
    }
  }

  /** Per frame: animals, and the events waiting for the van. */
  private updateEvents(dt: number, van: { x: number; z: number; vx: number; vz: number; honk: boolean }, honkEdge: boolean): void {
    for (const e of this.events) {
      const d = Math.hypot(van.x - e.x, van.z - e.z);
      const vsp = Math.hypot(van.vx, van.vz);
      if (!e.told && d < 70) {
        e.told = true;
        this.onEvent?.(e.id === 'tractor' ? 'Трактор перегородил дорогу. Посигналь или подожди — трактористу ехать надо.' : 'Впереди сломался грузовик: водитель машет — объезжай по краю, осторожно.');
      }
      if (e.id === 'lorry') {
        // the driver waves a spanner as the van comes by or hoots
        if (honkEdge && d < 45) e.farmer.wave = 2.5;
        continue;
      }
      if (e.state === 'wait') {
        if (honkEdge && d < 50) e.honks++;
        if (d < 14 && vsp < 1.5) e.t += dt; else e.t = Math.max(0, e.t - dt * 0.5);
        if (e.honks >= 2 || e.t > 18) { e.state = 'go'; e.farmer.wave = 2; }
      } else if (e.state === 'go') {
        // he climbs aboard and clears the track, straight off the road
        e.away += dt;
        if (e.away > 2.2 && e.away < 11) {
          const sp = 1.6;
          e.x += e.dir.x * sp * dt; e.z += e.dir.z * sp * dt;
          e.model.group.position.set(e.x, this.ground.height(e.x, e.z), e.z);
          e.col.x = e.x; e.col.z = e.z;
          rollWheelsBy(e.model, sp * dt);
          e.farmer.group.visible = false;
        } else if (e.away >= 11) { e.state = 'done'; e.col.x += 0; }
      }
    }
  }

  // ------------------------------------------------------------ per-frame

  /**
   * Roadside life along the asphalt: the Klyuchevsk stela, GAI post, filling
   * station, babushka selling potatoes, a truck-stop café, billboards, and
   * the industrial skyline and power line on the horizon.
   */
  private buildRoadside(b: Bucket, r: RNG): void {
    const g = this.ground;
    const m = g.marks;
    const main = g.main;
    const cols: Collider[] = [];
    const sign = (t: THREE.Texture) => this.signMat(t);
    const half = (s: number) => main.zoneAt(s).width / 2;
    const park = (kind: Parameters<typeof buildVehicle>[0], color: string, p: Place, lx: number, lz: number, rot: number) => {
      const v = buildVehicle(kind, color, Math.floor(r() * 8));
      // parked: lamps off
      if (v.lights) v.lights.visible = false;
      const c = Math.cos(p.rot), sn = Math.sin(p.rot);
      const x = p.x + lx * c + lz * sn, z = p.z - lx * sn + lz * c;
      v.group.position.set(x, g.terrainAt(x, z) + 0.02, z);
      v.group.rotation.y = p.rot + rot;
      this.group.add(v.group);
      this.colliders.add(boxCollider({ x, y: 0, z, rot: p.rot + rot }, 0, 0, v.width, v.length));
    };

    // stela at the town limit; the departing driver reads the farewell side
    const sp = this.place(m.town - 22, -(half(m.town - 22) + 9), false, -0.45);
    sp.y = this.groundMin(sp, 9, 2) - 0.1;
    stela(b, sp, sign, cols);
    this.exclusions.push({ x: sp.x, z: sp.z, r: 10 });

    // GAI post with a lay-by, a patrol car and an inspector
    const sG = m.town + 330;
    const gp = this.place(sG, half(sG) + 9);
    gp.y = this.groundMin(gp, 4, 4);
    gaiPost(b, gp, sign, cols);
    this.exclusions.push({ x: gp.x, z: gp.z, r: 16 });
    {
      // today's patrol car at the post: the saloon or the 4×4 (Police picks one per run);
      // a single moving collider, sized for whichever is on duty
      const models = [buildCar('militia', '#ecece6', 3, { label: 'ГАИ' }), buildCar('militiaSuv', '#e8e8e2', 5, { label: 'ГАИ' })];
      const c = Math.cos(gp.rot), sn = Math.sin(gp.rot);
      const x = gp.x - 4.5 * c + 3.5 * sn, z = gp.z + 4.5 * sn + 3.5 * c;
      const park = { x, y: g.terrainAt(x, z) + 0.02, z, yaw: gp.rot + Math.PI / 2 + 0.1 };
      // Valid staging before Police takes control (also used by location/cutscene previews).
      models.forEach((model, index) => {
        model.group.position.set(park.x, park.y, park.z);
        model.group.rotation.y = park.yaw;
        model.group.visible = index === 0;
        if (model.lights) model.lights.visible = false;
        this.group.add(model.group);
      });
      const v = models[0];
      const col: Collider = { x, z, r: Math.hypot(v.width, v.length) / 2, hw: v.width / 2, hd: v.length / 2, rot: park.yaw, box: true };
      this.colliders.dynamic.push(col);
      // the inspector walks up to stopped vans, so his collider moves with him
      const insp = new Officer();
      const ip = this.place(sG + 6, half(sG) + 1.6);
      insp.group.position.set(ip.x, ip.y, ip.z);
      insp.group.rotation.y = ip.rot;
      this.group.add(insp.group);
      const insCol: Collider = { x: ip.x, z: ip.z, r: 0.4, hw: 0, hd: 0, rot: 0, box: false };
      this.colliders.dynamic.push(insCol);
      // the roadblock car: parked out of sight until a chase calls for it
      const bm = buildCar('militia', '#ecece6', 9, { label: 'ГАИ' });
      bm.group.visible = false;
      this.group.add(bm.group);
      const bcol: Collider = { x: 1e9, z: 1e9, r: 3, hw: bm.width / 2, hd: bm.length / 2, rot: 0, box: true };
      this.colliders.dynamic.push(bcol);
      this.gai = { block: { model: bm, col: bcol }, models, col, park, inspector: insp, insCol, post: { x: ip.x, z: ip.z, yaw: ip.rot }, sPost: sG + 6 };
    }
    {
      // a clear verge in the village before the fork: some days the post's radar goes out there (Police.setPost)
      const sa = m.junction - 180;
      for (const ds of [-10, 0]) { const ap = this.place(sa + ds, half(sa) + 3); this.exclusions.push({ x: ap.x, z: ap.z, r: 7 }); }
    }

    // crossing keeper's booth
    const bp = this.place(this.rail.sCross + 16, -(half(this.rail.sCross) + 8));
    crossingBooth(b, bp, sign, cols);
    this.exclusions.push({ x: bp.x, z: bp.z, r: 6 });

    // filling station on the left, a sedan at the pump
    const ap = this.station.ap;
    gasStation(b, ap, sign, cols, this.station.edge);
    // a car already filling on the far side of the pump, along the island
    park('vaz2105', 'baklaj', ap, -0.4, -2.9, Math.PI / 2);
    this.fuelBay = { x: ap.x, z: ap.z, rot: ap.rot };
    this.exclusions.push({ x: ap.x, z: ap.z, r: 26 });
    // side driveway and intersection mouth exclusions
    const cSt = Math.cos(ap.rot), sSt = Math.sin(ap.rot);
    const dxX = ap.x + 21 * cSt, dxZ = ap.z - 21 * sSt;
    this.exclusions.push({ x: dxX, z: dxZ, r: 9 });
    const fHome = g.main.frame(m.home);
    const ixX = fHome.x - 7 * fHome.rx, ixZ = fHome.z - 7 * fHome.rz;
    this.exclusions.push({ x: ixX, z: ixZ, r: 12 });
    // paved apron at the intersection mouth connecting homeRoad to the main road
    const ixRot = Math.atan2(-fHome.tx, -fHome.tz);
    b.add('asphalt', boxGeo(14, 0.4, 10, 4), T({ x: ixX, y: fHome.y - 0.15, z: ixZ, rot: ixRot }), '#b8b8b2');

    // babushka with buckets of potatoes opposite the hamlet before the fork
    const sB = m.junction - 190;
    const vp = this.place(sB, half(sB) + 2.3);
    vendorStall(b, vp, sign);
    const baba = makePerson('#6a4a3a', '#d8c8a0', true);
    const bpos = this.place(sB - 0.8, half(sB) + 2.9);
    baba.group.position.set(bpos.x, bpos.y, bpos.z);
    baba.group.rotation.y = bpos.rot;
    this.group.add(baba.group);
    this.people.push(baba);
    this.colliders.add({ x: vp.x, z: vp.z, r: 1.2, hw: 0, hd: 0, rot: 0, box: false });

    // truck-stop café with a KamAZ and a ZIL in the lot, smoke over the mangal
    const sC = m.junction - 115;
    const cp = this.place(sC, half(sC) + 24);
    cp.y = this.groundMin(cp, 12, 8);
    this.smokeSrc.copy(cafe(b, cp, sign, cols));
    park('kamaz', '#d8822a', cp, -2, 12, Math.PI / 2 + 0.05);
    park('zil', '#5a7aa0', cp, 10, 11, Math.PI / 2 - 0.1);
    park('bobik', 'khaki', cp, -13, 9, Math.PI / 2 + 0.3);
    b.add('gravel', boxGeo(30, 0.1, 14, 4), T(cp, 2, 0.02, 11), '#a89e8a');
    this.exclusions.push({ x: cp.x, z: cp.z, r: 26 });
    const smokeTex = paint(16, 16, (c) => {
      const gr = c.createRadialGradient(8, 8, 0, 8, 8, 8);
      gr.addColorStop(0, 'rgba(220,220,214,0.8)'); gr.addColorStop(1, 'rgba(220,220,214,0)');
      c.fillStyle = gr; c.fillRect(0, 0, 16, 16);
    }, { repeat: false });
    for (let i = 0; i < 16; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false, opacity: 0 }));
      this.group.add(s);
      this.smoke.push({ sprite: s, age: i * 0.4, life: 6.4 });
    }

    // hand-painted billboards (billboard 0 moved to side=1, south of the intersection to keep the road and gas station clear)
    const boards: [number, number, number][] = [[m.town + 480, 1, 0], [m.town + 640, 1, 1], [m.junction - 330, 1, 2], [m.junction + 140, -1, 3], [m.forest + 60, 1, 4]];
    for (const [s, side, k] of boards) {
      const p = this.place(s, side * (half(s) + 6), true, side * 0.5);
      cols.push(...billboard(b, p, sign(billboardTex(BILLBOARDS[k]))));
      this.exclusions.push({ x: p.x, z: p.z, r: 5 });
    }

    // skyline: boiler-house chimney behind the town, grain elevator past the fork
    const chp = this.place(150, 95, false);
    chimney(b, chp);
    const sf = g.stub.frame(Math.min(g.stub.length - 20, 380));
    const ep = { x: sf.x - sf.rx * 75, y: 0, z: sf.z - sf.rz * 75, rot: Math.atan2(sf.tx, sf.tz) };
    ep.y = g.terrainAt(ep.x, ep.z) - 0.5;
    grainElevator(b, ep, cols);
    this.exclusions.push({ x: ep.x, z: ep.z, r: 30 }, { x: chp.x, z: chp.z, r: 14 });

    // a high-voltage line striding across the Sosnovka fields
    const hf = main.frame(m.sosStart - 260);
    const ang = 0.5;
    const ldx = hf.rx * Math.cos(ang) + hf.tx * Math.sin(ang), ldz = hf.rz * Math.cos(ang) + hf.tz * Math.sin(ang);
    const wires: number[] = [];
    let prev: THREE.Vector3[] | null = null;
    for (let u = -900; u <= 900; u += 240) {
      const x = hf.x + ldx * u, z = hf.z + ldz * u;
      const nr = g.nearestRoad(x, z, 30);
      if (nr || g.riverDist(x, z) < 25 || this.rail.dist(x, z) < 20) { continue; }
      const pp: Place = { x, y: g.terrainAt(x, z) - 0.2, z, rot: Math.atan2(ldx, ldz) };
      const pts = pylon(b, pp);
      this.exclusions.push({ x, z, r: 9 });
      cols.push({ x, z, r: 3.5, hw: 3.2, hd: 3.2, rot: pp.rot, box: true });
      if (prev) {
        for (let k = 0; k < 3; k++) {
          const a = prev[k], c = pts[k];
          const span = a.distanceTo(c);
          const N = 14;
          for (let i = 0; i < N; i++) {
            const t0 = i / N, t1 = (i + 1) / N;
            const sag = (t: number) => span * 0.012 * 4 * t * (1 - t) * 2;
            wires.push(lerp(a.x, c.x, t0), lerp(a.y, c.y, t0) - sag(t0), lerp(a.z, c.z, t0), lerp(a.x, c.x, t1), lerp(a.y, c.y, t1) - sag(t1), lerp(a.z, c.z, t1));
          }
        }
      }
      prev = pts;
    }
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
    this.group.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x3a3a3a })));
    cols.forEach((c) => this.colliders.add(c));
  }

  private wetNow = 0;

  /** Traffic, train, crossing and mangal smoke; returns what the audio needs. */
  updateLife(dt: number, t: number, px: number, pz: number, pvx: number, pvz: number, dark: number, pyaw = 0, cam?: THREE.Vector3, horseTime = t): { rail: RailSound; traffic: TrafficSound } {
    const rail = this.rail.update(dt, t, px, pz, pvx, pvz, dark);
    this.pigeons?.update(dt, { x: px, z: pz }, dark, this.rainNow);
    const van = { x: px, z: pz, vx: pvx, vz: pvz, honk: this.honk };
    this.villagers.update(dt, t, van, { rain: this.rainNow, dark: this.darkNow, watch: this.watch });
    this.gooseCallT = Math.max(0, this.gooseCallT - dt);
    for (const a of this.fauna) {
      a.update(dt, van);
      if (a.kind === 'dog' && a.group.visible) this.supportTownDog(a);
    }
    this.cowPats.update(dt);
    this.updateEvents(dt, van, this.honk && !this.honkWas);
    this.honkWas = this.honk;
    this.horseTraffic.update(dt, cam ?? van, van, pyaw, horseTime);
    const traffic = this.traffic.update(dt, t, px, pz, pvx, pvz, this.wetNow, pyaw);
    setVehicleLamps(smoothstep(0.3, 0.7, dark));
    for (const s of this.smoke) {
      s.age += dt;
      if (s.age > s.life) s.age -= s.life;
      const k = s.age / s.life;
      s.sprite.position.set(this.smokeSrc.x + Math.sin(s.age * 1.3 + k * 3) * 0.3 + k * 2.2, this.smokeSrc.y + k * 5, this.smokeSrc.z + k * 1.2);
      s.sprite.scale.setScalar(0.5 + k * 2.6);
      (s.sprite.material as THREE.SpriteMaterial).opacity = Math.sin(k * Math.PI) * 0.45;
    }
    return { rail, traffic };
  }

  setAtmosphere(darkness: number, wet: number, sky: THREE.Color, fog: THREE.Color): void {
    const glow = smoothstep(0.3, 0.8, darkness);
    this.wetNow = wet;
    this.darkNow = darkness;
    for (const { m, k } of this.litMats) m.emissiveIntensity = glow * k;
    this.receptionLight.visible = glow > 0;
    this.receptionLight.intensity = 34 * glow;
    const w = lerp(1, 0.62, clamp(wet, 0, 1));
    for (const m of this.wetMats) m.color.setScalar(w);
    // muddy water mirroring a grey sky; sheets rise in the rain and sink as roads dry
    // unlit, so scale the mirrored sky down to the brightness of the lit road around it
    this.puddleMat.color.copy(sky).lerp(fog, 0.25).lerp(MUD_WATER, 0.5).multiplyScalar(0.24 + wet * 0.06);
    this.puddleMat.opacity = 0.62 + clamp(wet, 0, 1) * 0.2;
    this.puddleRise.value = (clamp(wet, 0, 1) - 0.62) * 0.12;
    this.puddles.position.y = this.puddleRise.value;
    this.waterMat.color.copy(sky).lerp(new THREE.Color(0x56686a), 0.55);
    (this.farRing.material as THREE.MeshBasicMaterial).color.copy(new THREE.Color(0x3c4a34)).lerp(fog, 0.52);
    (this.farRidge.material as THREE.MeshBasicMaterial).color.copy(new THREE.Color(0x4a5a52)).lerp(fog, 0.7);
  }

  /** How much snow lies, 0 (none) … 1 (deep winter): ground, roofs and roads white, water frozen, puddles iced over. */
  setSnow(k: number): void {
    snowCover.value = k;
    this.snowNow = k;
    // the leaves fall: only the densest of the foliage texture (trunk, branches) stays standing
    for (const m of this.leafy) m.alphaTest = 0.5 + 0.43 * clamp(k, 0, 1);
    if (k > 0.05) {
      this.puddleMat.color.lerp(ICE, clamp(k, 0, 1));
      this.puddleMat.opacity = lerp(this.puddleMat.opacity, 0.85, k);
    }
  }
  private snowNow = 0;
  private readonly fieldCrop = { value: 0 };
  private readonly fieldStubble = { value: 0 };
  /** Summer/winter grass shared by woodland carriage edges so they match the terrain map. */
  private readonly woodlandGrass = { value: null as unknown as THREE.Texture };
  /** Birch and bush foliage: thinned to bare twigs as the winter comes. */
  private readonly leafy: THREE.MeshLambertMaterial[] = [];

  /** A new day: adapt world materials to the season (summer green foliage, fresh grass, spring wheat phenology). */
  setDay(m: number, d: number): void {
    const { crop, stubble } = fieldPhenology(m, d);
    this.fieldCrop.value = crop;
    this.fieldStubble.value = stubble;
    const isSummer = m >= 4 && m <= 7;
    // the kvass barrel stands by the street from May to August
    if (this.kvass && this.kvassCol) {
      this.kvass.visible = isSummer;
      this.kvassCol.x = isSummer ? this.kvassAt.x : 1e9;
      this.kvassCol.z = isSummer ? this.kvassAt.z : 1e9;
    }
    if (this.birchMat) {
      const want = isSummer ? this.T.birchSummer : this.T.birch;
      if (this.birchMat.map !== want) {
        this.birchMat.map = want;
        this.birchMat.needsUpdate = true;
      }
    }
    if (this.bushMat) {
      const want = isSummer ? this.T.bushSummer : this.T.bush;
      if (this.bushMat.map !== want) {
        this.bushMat.map = want;
        this.bushMat.needsUpdate = true;
      }
    }
    const grassWant = isSummer ? this.T.grassSummer : this.T.grass;
    this.woodlandGrass.value = grassWant;
    for (const key of ['terrain', 'urmanlyTerrain', 'shoulder']) {
      const material = this.mats[key] as THREE.MeshLambertMaterial;
      if (material.map !== grassWant) {
        material.map = grassWant;
        material.needsUpdate = true;
      }
    }
    const fieldWant = isSummer ? this.T.fieldDirtSummer : this.T.fieldDirt;
    const fieldMat = this.mats.fieldDirt as THREE.MeshLambertMaterial;
    if (fieldMat && fieldMat.map !== fieldWant) {
      fieldMat.map = fieldWant;
      fieldMat.needsUpdate = true;
    }
  }

  /** Maloy's VAZ-2107 at the shop, or gone. */
  setMuhaCar(on: boolean): void {
    this.muhaCar.group.visible = on;
    const d = this.colliders.dynamic, i = d.indexOf(this.muhaCar.col);
    if (on && i < 0) d.push(this.muhaCar.col);
    if (!on && i >= 0) d.splice(i, 1);
  }

  /** Muha by the shop (`null`), somewhere else for the day, or nowhere to be seen (`'away'`). */
  placeMuha(at: Place | 'away' | null): void {
    const m = this.muha;
    if (!m) return;
    const p = at && at !== 'away' ? at : this.muhaAt;
    m.group.position.set(p.x, p.y, p.z);
    m.group.rotation.y = p.rot;
    m.group.visible = at !== 'away';
    // the distance culling must not bring him back where he no longer is
    this.culled.delete(m);
    const c = this.muhaAt.col;
    c.x = at === 'away' ? 1e9 : p.x; c.z = at === 'away' ? 1e9 : p.z;
  }

  /** A place on the main road, `lat` metres to its right (for set pieces placed by the story). */
  roadside(s: number, lat: number, faceRoad = true): Place { return this.place(s, lat, faceRoad); }

  update(dt: number, t: number, cam: THREE.Vector3, van?: { x: number; z: number; vx: number; vz: number }): void {
    this.waterTex.offset.y -= dt * 0.04;
    // the rings' horizon line (where the camera's eye level crosses them) is fixed in their textures
    this.farRing.position.set(cam.x, cam.y + RING_H * (0.5 - RING_EYE), cam.z);
    this.farRidge.position.set(cam.x, cam.y + RIDGE_H * (0.5 - RIDGE_EYE), cam.z);
    this.muha?.van.copy(cam);
    this.sawmill.update(dt, cam);
    for (const p of this.greeters) {
      const d = Math.hypot(p.group.position.x - cam.x, p.group.position.z - cam.z);
      if (d < 22 && !this.greeted.has(p)) { this.greeted.add(p); p.wave = 2.6; }
      if (d > 60) this.greeted.delete(p);
    }
    for (const p of this.people) {
      // past the fog a figure is not drawn and not animated (skinned meshes are never frustum-culled);
      // only figures hidden here are shown again, so a scene that hides someone keeps them hidden
      const g = p.group;
      if (this.away.has(p)) continue;
      const d = Math.hypot(g.position.x - cam.x, g.position.z - cam.z);
      const rashit = p.human.body === 'rashit';
      if (d > (this.cullAt.get(p) ?? PEOPLE_FAR)) {
        if (g.visible) {
          if (rashit) p.resetRoadsidePose();
          g.visible = false;
          this.culled.add(p);
        }
        continue;
      }
      if (this.culled.delete(p)) g.visible = true;
      let waitForVan = false;
      if (rashit) {
        if (!g.visible) continue;
        if (van) {
          const dx = g.position.x - van.x, dz = g.position.z - van.z;
          const range = Math.hypot(dx, dz);
          waitForVan = range < 75 && (dx * van.vx + dz * van.vz > 0 || (range < 28 && Math.hypot(van.vx, van.vz) < 1.5));
        }
      }
      // far off, the skinned figure steps its animation a few times a second
      if (d > PEOPLE_LAZY && p.wave <= 0) {
        const owed = (this.lazyT.get(p) ?? 0) + dt;
        if (owed < 0.25) { this.lazyT.set(p, owed); continue; }
        this.lazyT.set(p, 0);
        p.update(owed, t, waitForVan);
      } else p.update(dt, t, waitForVan);
    }
  }
}

function main(g: Ground): Road { return g.main; }

/** Where the family's yard is, metres past the town limit along the main road. */
/** Size of the ground cells the roads are split into for culling, metres (as the terrain chunks). */
const CELL = 240;
const PAT_SURFACE_CELL = 4;
const PAT_SURFACE_MARGIN = 8;
/**
 * Cells for buildings, props and trees: coarser, since they come in many materials and every
 * material in a cell is a draw call of its own.
 */
const PROP_CELL = 480;
const PAVEMENT_LIFT = 0.07;
const TOWN_SUPPORT_CELL = 12;
const pawRay = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
const pawHit = new THREE.Vector3(), pawNormal = new THREE.Vector3();
const pawYaw = new THREE.Quaternion();
/** Beyond this, metres, people are not drawn or animated: past the thickest fog's far end, a few pixels at most. */
const PEOPLE_FAR = 420;
/** Ambient townsfolk (sitters, loiterers) are not drawn past this. */
const AMBIENT_FAR = 140;
/** Past this, metres, a figure's animation steps at a few frames a second (nobody can tell at that size). */
const PEOPLE_LAZY = 90;
/** Horizon rings: heights, metres, and where along each (from its bottom, 0…1) the eye level falls. */
const RING_H = 110, RING_EYE = 0.77;
const RIDGE_H = 150, RIDGE_EYE = 0.6;

const MUD_WATER = new THREE.Color(0x4a4232);
/** A puddle frozen over. */
const ICE = new THREE.Color(0x9aa8b0);
const TERRAIN_A = new THREE.Color('#7f8c3e'), TERRAIN_B = new THREE.Color('#a8a058'), TERRAIN_DARK = new THREE.Color('#56632c');
const TERRAIN_FIELD = new THREE.Color('#6e5642'), TERRAIN_STUBBLE = new THREE.Color('#b8a868'), TERRAIN_FOREST = new THREE.Color('#4a562a');
const TERRAIN_BANK = new THREE.Color('#5f6440'), TERRAIN_BED = new THREE.Color('#4a4636'), TERRAIN_DUST = new THREE.Color('#9a9068');
const TERRAIN_LIME = new THREE.Color('#a8a596'), TERRAIN_SAND = new THREE.Color('#e6cf94'), TERRAIN_HILL = new THREE.Color('#3c4826');

/** Month is zero-based. Green rows emerge in May and fill in through June. */
function fieldPhenology(month: number, day: number): { crop: number; stubble: number } {
  // Offset from 1 May, used only for the May–June growing period.
  const springDay = (month === 5 ? 31 : 0) + day;
  const crop = month === 4 || month === 5
    ? 0.25 * smoothstep(16, 20, springDay) + 0.75 * smoothstep(18, 60, springDay)
    : month === 6 || month === 7 ? 1 : 0;
  // The farm's combine season starts on 1 August and ends on 12 October.
  let stubble = 0;
  if (month === 7) stubble = smoothstep(1, 15, day);
  if (month === 8) stubble = 1;
  if (month === 9) stubble = 1 - smoothstep(12, 25, day);
  return { crop, stubble };
}

function busSignTex(): THREE.Texture {
  return paint(32, 32, (g, w, h) => {
    g.fillStyle = BLUE; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#fff'; g.lineWidth = 2; g.strokeRect(1, 1, w - 2, h - 2);
    g.fillStyle = '#fff'; g.fillRect(6, 9, 20, 12);
    g.fillStyle = BLUE; g.fillRect(8, 11, 4, 4); g.fillRect(14, 11, 4, 4); g.fillRect(20, 11, 4, 4);
    g.fillStyle = '#fff'; g.fillRect(8, 21, 4, 3); g.fillRect(20, 21, 4, 3);
  }, { repeat: false });
}

/** Round speed-limit sign, or the grey "end of limit" one with a diagonal. */
function limitSign(n: number, end = false): THREE.Texture {
  return paint(64, 64, (c) => {
    c.clearRect(0, 0, 64, 64);
    c.fillStyle = end ? '#e8e8e2' : '#c8241c';
    c.beginPath(); c.arc(32, 32, 31, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#f2f0e8';
    c.beginPath(); c.arc(32, 32, end ? 29 : 24, 0, Math.PI * 2); c.fill();
    c.fillStyle = end ? '#7a7a76' : '#141414';
    c.font = 'bold 30px "PT Sans Narrow", "Arial Narrow", sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(String(n), 32, 34);
    if (end) {
      c.strokeStyle = '#2a2a28'; c.lineWidth = 3;
      for (const o of [-6, 0, 6]) { c.beginPath(); c.moveTo(14 + o, 50 + o); c.lineTo(50 + o, 14 + o); c.stroke(); }
    }
  }, { repeat: false });
}

interface RoadEvent {
  id: 'tractor' | 'lorry';
  s: number;
  state: 'wait' | 'go' | 'done';
  t: number; honks: number; away: number;
  model: import('./Vehicles').VehicleModel;
  col: Collider;
  yaw: number;
  dir: { x: number; z: number };
  farmer: Person;
  told: boolean;
  x: number; z: number;
  x0: number; z0: number;
}

function rollWheelsBy(m: import('./Vehicles').VehicleModel, ds: number): void {
  for (const a of m.axles) a.pivot.rotation.x += ds / a.r;
}
