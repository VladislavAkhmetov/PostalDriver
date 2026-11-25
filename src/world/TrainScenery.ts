import * as THREE from 'three';
import { Atmosphere } from './Atmosphere';
import { TrainDoor } from './TrainDoor';
import { crossQuads } from '../core/geom';
import { createTrainMeadow } from './TrainMeadow';
import birdCherryUrl from '../assets/train/bird-cherry.webp?url';
import { paint, type Textures } from '../core/textures';
import type { RetroRenderer } from '../core/Renderer';
import { fbm, lerp, mulberry32, rand, smoothstep, type RNG } from '../core/math';

const SPEED = 16;
const EYE = 2.48;
const DOOR_DISTANCE = 0.8;
const REST_YAW = -Math.PI / 2 - 0.07;
const REST_PITCH = -0.045;
const MORNING_ROUTE_S = 560;
const CHERRY_X = 16.8;
const CHERRY_Z = 151.8;
const WATER_Y = -0.34;
const BEND_Z = 101;
const LAND_START = -230;
const LAND_END = 390;
const LAND_ROWS = 360;

const MEADOW = new THREE.Color('#b4bc83');
const SUNLIT = new THREE.Color('#e6df9e');
const SWALE = new THREE.Color('#7c986d');
const FOREST_FLOOR = new THREE.Color('#697c50');
const RIDGE = new THREE.Color('#a2ac84');
const BANK = new THREE.Color('#d4be94');
const WATER = new THREE.Color('#5e7b78');
const SKY_IN_WATER = new THREE.Color('#a6b9bc');
const SHALLOWS = new THREE.Color('#928f6d');
const WILLOW_REFLECTION = new THREE.Color('#4a6659');
const BALLAST_LIGHT = new THREE.Color('#f3f0e6');
const BALLAST_DARK = new THREE.Color('#d5d0c4');

// Positions along the far bank also anchor the darker reflections in the water.
const WILLOWS = [
  { z: 87.5, spread: 2.8, count: 5 },
  { z: 98.7, spread: 1.7, count: 3 },
  { z: 110.8, spread: 4.0, count: 7 },
  { z: 122.0, spread: 2.1, count: 4 },
];

type PlantKind = 'spruce' | 'pine' | 'birch' | 'bush' | 'willow' | 'reeds';
interface Plant {
  x: number;
  z: number;
  height: number;
  tint: string;
}

function riverBanks(z: number): [near: number, far: number] {
  const d = z - BEND_Z;
  const center = 18.4 + 59 * (1 - Math.exp(-(d * d) / 840))
    + 5.8 * Math.sin(d * 0.042) + 1.2 * Math.sin(d * 0.14);
  const half = 8.5 + 1.3 * Math.sin(d * 0.086 + 0.8) + 0.75 * Math.sin(d * 0.24);
  return [center - half, center + half];
}

function fromWater(x: number, z: number): number {
  const [near, far] = riverBanks(z);
  return Math.max(near - x, x - far);
}

function swell(x: number, z: number, cx: number, cz: number, rx: number, rz: number): number {
  return Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));
}

function landY(x: number, z: number): number {
  const rolls =
    1.1 * swell(x, z, 25 + 0.23 * (z - 42), 42, 17, 16) +
    1.7 * swell(x, z, 55 - 0.26 * (z - 66), 66, 22, 24) +
    3.0 * swell(x, z, 84 + 0.28 * (z - 116), 116, 29, 34) +
    1.3 * swell(x, z, 32, 157, 21, 26);
  const firstRidge = 12 + 6 * Math.sin(z * 0.025 + 0.8) + 3.5 * Math.sin(z * 0.047 - 0.2);
  const farRidge = 27 + 7 * Math.sin(z * 0.020 - 1.25) + 4 * Math.sin(z * 0.042 + 1.4);
  const hills =
    firstRidge * Math.exp(-(((x - 122 - 9 * Math.sin(z * 0.021)) / 33) ** 2)) +
    farRidge * Math.exp(-(((x - 248 + 16 * Math.sin(z * 0.015)) / 64) ** 2));
  const cess = 0.24 * smoothstep(7.6, 3.1, x) - 0.22 * Math.exp(-((x - 7.0) ** 2) / 3.8);
  const uneven = (fbm(x * 0.038, z * 0.034, 2, 5) - 0.5) * 0.36;
  const meadow = Math.max(-0.16, cess + uneven + smoothstep(7, 21, x) * rolls + hills);

  const bank = fromWater(x, z);
  const margin = WATER_Y + 0.24 * bank;
  const aboveBed = lerp(Math.min(margin, meadow), meadow, smoothstep(0.6, 16, bank));
  return lerp(WATER_Y - 1.12, aboveBed, smoothstep(-4.6, -1.2, bank));
}

function fieldTint(x: number, z: number, out: THREE.Color): void {
  const patches = fbm(x * 0.042 + z * 0.012, z * 0.047, 2, 21);
  const light = swell(x, z, 17 + z * 0.17, 54, 48, 34);
  out.copy(MEADOW).lerp(SUNLIT, light * (0.48 + 0.52 * smoothstep(0.23, 0.65, patches)));
  out.lerp(SWALE, smoothstep(0.50, 0.25, patches) * 0.66);
  const edge = swell(x, z, 17, -5, 24, 12) * 0.87 + swell(x, z, 35, 157, 21, 16) * 0.48;
  out.lerp(FOREST_FLOOR, edge * (0.55 + 0.45 * patches));
  out.lerp(RIDGE, smoothstep(93, 208, x) * 0.78);
  const bank = fromWater(x, z);
  const bar = 0.65 + 2.6 * swell(x, z, 13, 103, 10, 11) + 0.6 * patches;
  out.lerp(BANK, smoothstep(bar, 0.12, bank) * (0.68 + 0.32 * patches));
  // Morning light comes from beyond the river. Ground the nearby crowns along their shaded sides.
  const shadow = swell(x, z, 12, 3, 11, 4) + swell(x, z, 27, 20, 12, 5)
    + swell(x, z, 23, 142, 16, 7) + swell(x, z, CHERRY_X - 2, CHERRY_Z - 1.5, 5, 3);
  out.multiplyScalar(1 - 0.35 * Math.min(1, shadow));
}

function ballastY(x: number, z: number): number {
  const edge = smoothstep(3.5, 5.15, x);
  const crown = 0.38 + (fbm(x * 0.35, z * 0.12, 2, 2) - 0.5) * 0.045;
  return lerp(crown, landY(x, z) + 0.035, edge);
}

function displace(
  geo: THREE.BufferGeometry,
  height: (x: number, z: number) => number,
  tint: (x: number, z: number, out: THREE.Color) => void,
  uvScale: number,
): void {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, height(x, z));
    uv.setXY(i, x / uvScale, z / uvScale);
    tint(x, z, color);
    color.toArray(colors, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
}

/** Keep a row of terrain vertices on each shoreline so the curve stays clean at water level. */
function floodplainGeometry(): THREE.BufferGeometry {
  const segments = [48, 5, 12, 5, 50];
  const columns = segments.reduce((sum, count) => sum + count);
  const geo = new THREE.PlaneGeometry(1, LAND_END - LAND_START, columns, LAND_ROWS);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, (LAND_START + LAND_END) * 0.5);
  const pos = geo.attributes.position;
  for (let row = 0; row <= LAND_ROWS; row++) {
    let index = row * (columns + 1);
    const [near, far] = riverBanks(pos.getZ(index));
    const stations = [4, near - 3.2, near, far, far + 3.2, 390];
    pos.setX(index++, stations[0]);
    for (let section = 0; section < segments.length; section++) {
      const count = segments[section];
      const spacing = section === 0 ? 1.4 : section === 4 ? 1.3 : 1;
      for (let col = 1; col <= count; col++) {
        pos.setX(index++, lerp(stations[section], stations[section + 1], (col / count) ** spacing));
      }
    }
  }
  displace(geo, landY, fieldTint, 3.4);
  return geo;
}

function riverGeometry(): THREE.BufferGeometry {
  const across = 14;
  const geo = new THREE.PlaneGeometry(1, LAND_END - LAND_START, across, LAND_ROWS);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, WATER_Y, (LAND_START + LAND_END) * 0.5);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();
  for (let row = 0; row <= LAND_ROWS; row++) {
    const z = pos.getZ(row * (across + 1));
    const [near, far] = riverBanks(z);
    const reflection = WILLOWS.reduce((amount, group) =>
      Math.max(amount, Math.exp(-(((z - group.z) / (group.spread + 0.7)) ** 2))), 0);
    const sky = 0.46 + 0.18 * Math.sin(z * 0.24 + 0.5) + 0.12 * Math.sin(z * 0.43);
    for (let col = 0; col <= across; col++) {
      const i = row * (across + 1) + col;
      const u = col / across;
      pos.setX(i, lerp(near - 0.55, far + 0.55, u));
      color.copy(WATER).lerp(SKY_IN_WATER, sky * smoothstep(0, 0.32, u));
      color.lerp(WILLOW_REFLECTION, (0.23 + 0.75 * reflection) * smoothstep(0.52, 0.96, u));
      color.lerp(SHALLOWS, (1 - smoothstep(0.015, 0.14, u)) * 0.73);
      color.toArray(colors, i * 3);
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function riverMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    fog: true,
    vertexColors: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { time: { value: 0 } }]),
    vertexShader: /* glsl */ `
      varying vec2 vSurface;
      varying vec3 vWater;
      #include <fog_pars_vertex>
      void main() {
        vSurface = position.xz;
        vWater = color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float time;
      varying vec2 vSurface;
      varying vec3 vWater;
      #include <fog_pars_fragment>
      void main() {
        vec2 p = vSurface;
        float phase = p.x * 4.4 + p.y * 0.24 + sin(p.y * 0.77 + p.x * 0.46) * 0.65 - time * 0.8;
        float ripple = sin(phase);
        float patches = sin(p.x * 1.7 + p.y * 1.24) + sin(p.y * 2.37 - p.x * 0.78);
        float detail = 1.0 - smoothstep(0.35, 1.7, fwidth(phase));
        float glint = smoothstep(0.88, 1.0, ripple) * smoothstep(0.5, 1.7, patches) * detail;
        vec3 surface = vWater * (1.0 + 0.08 * ripple * detail) + glint * vec3(0.16, 0.18, 0.16);
        gl_FragColor = vec4(surface, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `,
  });
}

/** Vertical field of view that keeps the glass opening near 62° wide on a landscape frame. */
function frameFov(aspect: number): number {
  const windowFrac = 0.63;
  const tanHalfH = Math.tan((62 * Math.PI) / 360) / windowFrac;
  const vFov = 2 * Math.atan(tanHalfH / Math.max(0.42, aspect)) * (180 / Math.PI);
  return THREE.MathUtils.clamp(vFov * 0.83, 40, 65);
}

function willowTexture(): THREE.CanvasTexture {
  return paint(64, 64, (g, w, h, rng) => {
    const colors = ['#4b6841', '#5d7e4d', '#77965b', '#93ae73', '#a8bb86'];
    for (let branch = 0; branch < 9; branch++) {
      const x = rand(rng, 8, w - 8);
      const y = 8 + 0.46 * Math.abs(w / 2 - x) + rand(rng, 0, 12);
      g.strokeStyle = '#625847';
      g.lineWidth = rand(rng, 0.8, 1.8);
      g.beginPath();
      g.moveTo(w / 2 + rand(rng, -6, 6), h);
      g.quadraticCurveTo(w / 2, y + 9, x, y);
      g.stroke();
      for (let i = 0; i < 20; i++) {
        g.fillStyle = colors[Math.floor(rng() * colors.length)];
        g.beginPath();
        g.ellipse(x + rand(rng, -5, 5), y + rand(rng, -3, 15),
          rand(rng, 1.3, 3.5), rand(rng, 3.5, 8.4), (w / 2 - x) * 0.022, 0, Math.PI * 2);
        g.fill();
      }
    }
  }, { seed: 214, repeat: false });
}

function vegetation(textures: Record<PlantKind, THREE.Texture>): THREE.Group {
  const group = new THREE.Group();
  const rng = mulberry32(502);
  const plants: Record<PlantKind, Plant[]> = { birch: [], pine: [], spruce: [], bush: [], willow: [], reeds: [] };
  const add = (kind: PlantKind, x: number, z: number, height: number, tint = '#ffffff') => {
    if (fromWater(x, z) > 0.45) plants[kind].push({ x, z, height, tint });
  };
  const grove = (kind: PlantKind, count: number, x: number, z: number, rx: number, rz: number, height: number, tint: string) => {
    for (let i = 0; i < count; i++) {
      const angle = i * 2.39996 + rand(rng, -0.25, 0.25);
      const radius = Math.sqrt((i + 0.4) / count) * rand(rng, 0.67, 1.08);
      add(kind, x + Math.cos(angle) * rx * radius, z + Math.sin(angle) * rz * radius,
        height * rand(rng, 0.73, 1.22), tint);
    }
  };

  // Two fast foreground trunks punctuate the much slower opening edge.
  add('birch', 7.1, 1.7, 11.2, '#fff2d7');
  add('birch', 8.0, 26.2, 9.4, '#f4f5d1');
  add('birch', 13.8, -6.2, 12.1, '#f4f3d6');
  add('birch', 17.4, 4.6, 10.7, '#f3f6d4');
  add('birch', 20.6, 13.6, 11.4, '#edf4cc');
  grove('birch', 11, 26, -11, 16, 15, 11.8, '#edf1c6');
  grove('pine', 6, 31, -6, 12, 13, 13.2, '#d5ddd2');
  grove('pine', 5, 52, 20, 12, 11, 11.7, '#dbe5d7');
  grove('birch', 6, 43, 24, 11, 12, 10.2, '#edf5d0');

  grove('bush', 4, 11, 39, 2.4, 3.5, 0.78, '#d9e9b6');
  grove('bush', 6, 22, 57, 3.4, 5.5, 0.84, '#dce4b4');
  grove('bush', 5, 38, 44, 7.0, 4.0, 1.3, '#e7edba');
  grove('bush', 6, 72, 64, 7.4, 5.4, 1.7, '#d8e2ad');
  grove('birch', 3, 79, 68, 5.8, 4.2, 6.9, '#dfebbf');
  grove('bush', 5, 70, 111, 8.0, 4.4, 1.8, '#cedfad');
  grove('birch', 4, 92, 123, 8.2, 6.2, 8.5, '#dfebc4');

  for (const patch of WILLOWS) {
    for (let i = 0; i < patch.count; i++) {
      const z = patch.z + rand(rng, -patch.spread, patch.spread);
      const [near, far] = riverBanks(z);
      add('willow', far + rand(rng, 1.35, 4.2), z, rand(rng, 1.5, 3.55), '#e8f2db');
      add('reeds', far + rand(rng, 0.67, 1.3), z, rand(rng, 0.36, 0.65), '#eee7bd');
      add('reeds', near - rand(rng, 0.85, 1.45), z + 0.2, rand(rng, 0.27, 0.46), '#efebbc');
    }
  }

  grove('birch', 6, 35, 146, 7.5, 8.1, 11.0, '#e3efc6');
  grove('birch', 9, 28, 174, 13.6, 10.6, 10.5, '#e9efc7');
  grove('pine', 6, 51, 153, 13.5, 12.9, 13.7, '#d3ddd0');
  grove('bush', 7, 25, 163, 6.4, 5.1, 1.75, '#e5edbd');

  // Leave gaps between the wooded folds so the open slope reaches the skyline.
  for (const [x, z, rx, rz] of [
    [123, -51, 18, 33], [134, 1, 14, 24], [135, 76, 16, 18],
    [120, 114, 13, 15], [137, 175, 17, 29], [132, 230, 16, 27],
    [230, -22, 26, 58], [221, 82, 24, 33], [234, 151, 25, 36], [235, 233, 25, 43],
  ]) {
    grove('spruce', 24, x, z, rx, rz, 11.8, '#b9c8be');
    grove('birch', 12, x - 7, z + 3, rx, rz, 9.3, '#dce7cd');
    grove('pine', 8, x + 3, z - 3, rx, rz, 13.6, '#c1d1c7');
  }

  const aspect: Record<PlantKind, number> = { spruce: 0.48, pine: 0.60, birch: 0.5, bush: 1.4, willow: 1.68, reeds: 1.9 };
  const up = new THREE.Vector3(0, 1, 0);
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();
  for (const kind of Object.keys(plants) as PlantKind[]) {
    const material = new THREE.MeshLambertMaterial({ map: textures[kind], alphaTest: 0.5, side: THREE.DoubleSide });
    const mesh = new THREE.InstancedMesh(crossQuads(kind === 'reeds' ? 2 : 3), material, plants[kind].length);
    for (let i = 0; i < plants[kind].length; i++) {
      const { x, z, height, tint } = plants[kind][i];
      const width = height * aspect[kind] * rand(rng, 0.86, 1.17);
      rotation.setFromAxisAngle(up, rand(rng, 0, 2 * Math.PI));
      mesh.setMatrixAt(i, matrix.compose(position.set(x, landY(x, z) - 0.08, z), rotation, scale.set(width, height, width)));
      mesh.setColorAt(i, color.set(tint));
    }
    mesh.name = kind;
    group.add(mesh);
  }
  return group;
}

export class TrainScenery {
  private readonly scene = new THREE.Scene();
  private readonly door = new TrainDoor();
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.18, 2000);
  private readonly atmo: Atmosphere;
  private readonly willows = willowTexture();
  private readonly birdCherry = new THREE.TextureLoader().load(birdCherryUrl);
  private readonly meadow = createTrainMeadow(landY, riverBanks);
  private readonly waterMaterial = riverMaterial();
  private prevT = -1;
  private dead = false;

  constructor(T: Textures) {
    this.camera.rotation.order = 'YXZ';
    this.door.rotation.set(REST_PITCH, REST_YAW, 0, 'YXZ');
    this.scene.add(this.door);
    this.atmo = new Atmosphere(this.scene);
    this.atmo.update(40, MORNING_ROUTE_S, this.camera.position);
    this.atmo.sun.castShadow = false;

    const ground = new THREE.Mesh(floodplainGeometry(), new THREE.MeshLambertMaterial({ map: T.grass, vertexColors: true }));
    ground.name = 'floodplain';
    this.scene.add(ground);

    const ballastGeo = new THREE.PlaneGeometry(3.3, 340, 8, 80);
    ballastGeo.rotateX(-Math.PI / 2);
    ballastGeo.translate(3.55, 0, 90);
    displace(ballastGeo, ballastY, (x, z, out) => {
      out.copy(BALLAST_LIGHT).lerp(BALLAST_DARK, fbm(x * 0.5, z * 0.2, 2, 3));
    }, 1.8);
    const ballastMat = new THREE.MeshLambertMaterial({
      map: T.gravel, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1.5, polygonOffsetUnits: -1.5,
    });
    const ballast = new THREE.Mesh(ballastGeo, ballastMat);
    ballast.name = 'cess';
    ballast.renderOrder = 1;
    this.scene.add(ballast);

    const river = new THREE.Mesh(riverGeometry(), this.waterMaterial);
    river.name = 'river-bend';
    this.birdCherry.colorSpace = THREE.SRGBColorSpace;
    this.birdCherry.magFilter = THREE.NearestFilter;
    this.birdCherry.minFilter = THREE.NearestMipmapLinearFilter;
    const cherry = new THREE.Mesh(crossQuads(1), new THREE.MeshLambertMaterial({ map: this.birdCherry, alphaTest: 0.38 }));
    cherry.name = 'bird-cherry';
    cherry.rotation.y = -Math.PI / 2;
    cherry.position.set(CHERRY_X, landY(CHERRY_X, CHERRY_Z) - 0.09, CHERRY_Z);
    cherry.scale.set(7.2, 7.0, 1);
    this.scene.add(river, cherry, this.meadow.group, vegetation({
      birch: T.birchSummer, spruce: T.spruce, pine: T.pine, bush: T.bushSummer,
      willow: this.willows, reeds: T.reeds,
    }));
  }

  render(renderer: RetroRenderer, elapsedSeconds: number): void {
    if (this.dead || !Number.isFinite(elapsedSeconds)) return;
    const { x: width, y: height } = renderer.internal;

    const t = Math.max(0, elapsedSeconds);
    const dt = this.prevT < 0 ? 0.016 : Math.min(0.05, Math.max(0, t - this.prevT));
    this.prevT = t;
    // A small lift and turn follow the bird cherry into the closing grove.
    const motion = this.reducedMotion.matches ? 0 : 1;
    const following = smoothstep(7.7, 9.9, t) * motion;
    const bearing = Math.atan2(CHERRY_Z - SPEED * t, CHERRY_X);
    this.waterMaterial.uniforms.time.value = t * motion;
    const settle = motion * Math.sin(t * 2.04 + 0.48 * Math.sin(t * 0.83));
    const lift = motion * (Math.sin(t * 2.85 + 0.55) + 0.32 * Math.sin(t * 4.1));
    this.camera.position.set(
      0.42 + settle * 0.016,
      EYE + lift * 0.009,
      SPEED * t + settle * 0.015,
    );
    this.camera.rotation.set(
      REST_PITCH + lift * 0.0017 + following * 0.017,
      REST_YAW - THREE.MathUtils.clamp(bearing, -0.32, 0.32) * following * 0.18 + settle * 0.002,
      settle * 0.002,
    );
    this.camera.aspect = width / height;
    this.camera.fov = frameFov(this.camera.aspect);
    this.camera.updateProjectionMatrix();
    const glassHeight = 2 * DOOR_DISTANCE * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const clearing = smoothstep(0.35, 1.75, t);
    const shade = (1 - clearing) * (0.13 + 0.15 * Math.sin(3.7 * t + 0.8) ** 2);
    this.door.light(0.98 - shade);
    this.door.layout(this.camera.aspect);
    this.door.scale.set(glassHeight * this.camera.aspect, glassHeight, 1);
    this.door.position.set(0.42, EYE, SPEED * t);
    this.door.translateZ(-DOOR_DISTANCE);
    this.atmo.update(dt, MORNING_ROUTE_S, this.camera.position);

    renderer.setGrade(this.atmo.grade);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    this.door.removeFromParent();
    this.door.dispose();
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      if (mesh.geometry) geos.add(mesh.geometry);
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((m) => mats.add(m));
      else if (material) mats.add(material);
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    this.willows.dispose();
    this.birdCherry.dispose();
    this.meadow.texture.dispose();
    this.scene.clear();
  }
}
