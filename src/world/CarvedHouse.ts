import * as THREE from 'three';
import { Bucket, boxGeo, gableRoof, mat, planeGeo } from '../core/geom';

const STYLES = [
  {
    wall: 'lapSiding', shades: ['#417bd9', '#3774cf', '#417ed6'], gable: '#3e7dda', roof: 'metalRoof',
    roofTint: '#795044', trim: '#f7ead2', corner: '#f0e5ce', shutter: '#e4d8bd', apron: '#806345', pitch: .47,
  },
  {
    wall: 'honeyLogs', shades: ['#ffdc9c', '#ffedba', '#ffd598'], gable: '#d7a56e', roof: 'metalRoof',
    roofTint: '#98705b', trim: '#f3e7d5', corner: '#b8976f', shutter: '#438d8e', apron: '#9e6f43', pitch: .35,
  },
  {
    wall: 'logs', shades: ['#a8876a', '#987e6b', '#ae8e73'], gable: '#3d8d77', roof: 'metalRoof',
    roofTint: '#adb0a8', trim: '#35806a', corner: '#9b7658', shutter: '#4a866d', apron: '#715e48', pitch: .41,
  },
  {
    wall: 'logs', shades: ['#928071', '#aa9280', '#9e8372'], gable: '#958575', roof: 'metalRoof',
    roofTint: '#c5c9c8', trim: '#dfdbcb', corner: '#9f8d7d', shutter: '#c9c3b4', apron: '#857460', pitch: .24,
  },
] as const;

export type CarvedStyle = 0 | 1 | 2 | 3;
export const CARVED_STYLES: readonly CarvedStyle[] = [0, 1, 2, 3];

export function carvedWindowKey(style: CarvedStyle, lit: boolean): string {
  return `carvedWin${style}${lit ? 'Lit' : ''}`;
}

type Builder = ReturnType<typeof houseBuilder>;

/** Geometry assembled in a house's local frame. All parts go into the world Bucket. */
export function houseBuilder(b: Bucket, frame: THREE.Matrix4) {
  return {
    add(key: string, geometry: THREE.BufferGeometry, local?: THREE.Matrix4, tint?: string): void {
      b.add(key, geometry, local ? frame.clone().multiply(local) : frame, tint);
    },
    box(key: string, w: number, h: number, d: number, x: number, y: number, z: number, tint?: string, rx = 0, ry = 0, rz = 0): void {
      b.add(key, boxGeo(w, h, d), frame.clone().multiply(mat(x, y, z, rx, ry, rz)), tint);
    },
  };
}

export function carvedWindow(b: Bucket, frame: THREE.Matrix4, w: number, h: number, style: CarvedStyle, lit: boolean): void {
  const win = houseBuilder(b, frame), finish = STYLES[style];
  const key = carvedWindowKey(style, lit);
  const cutLeft = .21, cutRight = .79, setback = .065;
  const shutterW = w * cutLeft, angle = .23;
  const jamb = w * (cutRight - .5);
  // Align the solid pieces to the shutter, casing and sill painted on the 256px atlas.
  const textureY = (y: number) => h * (.5 - y / 256);
  win.add(key, planeGeo(w * (cutRight - cutLeft), h, cutLeft, 0, cutRight, 1), mat(0, 0, setback));
  for (const side of [-1, 1]) {
    const hinge = mat(side * jamb, 0, setback, 0, -side * angle);
    const offset = side * shutterW / 2;
    const wing = houseBuilder(b, frame.clone().multiply(hinge));
    const u0 = side < 0 ? 0 : cutRight, u1 = side < 0 ? cutLeft : 1;
    wing.add(key, planeGeo(shutterW, h, u0, 0, u1, 1), mat(offset, 0, 0));
    wing.box('flat', shutterW * .82, h * 124 / 256, .044, offset, textureY(139), -.025, finish.shutter);
    win.box('flat', .035, h * 119 / 256, .061, side * w * 60 / 256, textureY(139), .031, finish.shutter);
  }
  const sill = style === 1 ? '#dba769' : finish.trim;
  win.box('flat', w * 143 / 256, .045, .21, 0, textureY(207.5), .084, sill);
}

function polygonMesh(positions: number[], uvs: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

type Point = [x: number, y: number];

function frontPanel(polygons: Point[][], z = 0): THREE.BufferGeometry {
  const positions: number[] = [], uvs: number[] = [];
  for (const points of polygons) {
    for (let i = 1; i < points.length - 1; i++) {
      for (const [x, y] of [points[0], points[i], points[i + 1]]) {
        positions.push(x, y, z);
        uvs.push(x / 1.7, y / 1.7);
      }
    }
  }
  return polygonMesh(positions, uvs);
}

/** Clip painted diagonals to one half of the gable so they meet at the centre seam. */
function diagonalGable(w: number, rise: number): THREE.BufferGeometry {
  const clip = (points: Point[], limit: number, sign: number): Point[] => {
    const cut: Point[] = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      const aDist = sign * (a[0] + a[1] - limit), bDist = sign * (b[0] + b[1] - limit);
      if (aDist >= 0) cut.push(a);
      if ((aDist >= 0) !== (bDist >= 0)) {
        const t = aDist / (aDist - bDist);
        cut.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return cut;
  };
  const left: Point[] = [[-w / 2, 0], [0, 0], [0, rise]];
  const boards: Point[][] = [];
  for (let seam = 0; seam < rise + w / 2; seam += .32) {
    const offset = seam - w / 2;
    const board = clip(clip(left, offset, 1), offset + .125, -1);
    boards.push(board, board.map(([x, y]): Point => [-x, y]).reverse());
  }
  return frontPanel(boards, .014);
}

function whiteFan(): THREE.BufferGeometry {
  const polar = (r: number, a: number): Point => [Math.cos(a) * r, .24 + Math.sin(a) * r];
  const rays: Point[][] = [];
  for (let i = 0; i < 15; i++) {
    const a = (i + .5) * Math.PI / 15;
    const length = 1.02 + .25 * Math.sin(a) + (i % 2) * .11;
    rays.push([polar(.18, a - .062), polar(length - .13, a - .033), polar(length, a), polar(length - .13, a + .033), polar(.18, a + .062)]);
    rays.push([polar(.62, a - .083), polar(.78, a), polar(.62, a + .083), polar(.48, a)]);
  }
  const hub: Point[] = [[0, .24]];
  for (let i = 0; i <= 12; i++) hub.push(polar(.27, i * Math.PI / 12));
  return frontPanel([...rays, hub]);
}

function beam(house: Builder, a: THREE.Vector3, b: THREE.Vector3, h: number, d: number, tint: string): void {
  const axis = b.clone().sub(a);
  const geometry = boxGeo(axis.length(), h, d);
  const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), axis.normalize());
  const local = new THREE.Matrix4().makeRotationFromQuaternion(rotation).setPosition(a.clone().lerp(b, .5));
  house.add('flat', geometry, local, tint);
}

function hipRoof(hw: number, hd: number, ridge: number, drop: number, rise: number): THREE.BufferGeometry {
  const eaves = [[-hw, -drop, hd], [hw, -drop, hd], [hw, -drop, -hd], [-hw, -drop, -hd]];
  const crest = [[0, rise, ridge], [0, rise, ridge], [0, rise, -ridge], [0, rise, -ridge]];
  const positions: number[] = [], uvs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const span = (i % 2 ? hd : hw) * 2 / 2.3;
    const ridgeSpan = i % 2 ? ridge / 2.3 : 0;
    const slant = Math.hypot(i % 2 ? hw : hd - ridge, rise + drop) / .88;
    positions.push(...eaves[i], ...eaves[j], ...crest[j]);
    uvs.push(0, 0, span, 0, span / 2 + ridgeSpan, slant);
    if (ridgeSpan > 0) {
      positions.push(...eaves[i], ...crest[j], ...crest[i]);
      uvs.push(0, 0, span / 2 + ridgeSpan, slant, span / 2 - ridgeSpan, slant);
    }
  }
  return polygonMesh(positions, uvs);
}

function addRoof(b: Bucket, frame: THREE.Matrix4, id: CarvedStyle, w: number, d: number, eave: number, rise: number): void {
  const house = houseBuilder(b, frame), style = STYLES[id];
  const over = id === 3 ? .39 : .43, halfW = w / 2 + over, halfD = d / 2 + over;
  const drop = over * rise / (w / 2);
  const roofBase = eave - drop;
  if (id === 3) {
    const ridge = (d - w) / 2 + .25;
    house.add(style.roof, hipRoof(halfW, halfD, ridge, drop, rise), mat(0, eave, 0), style.roofTint);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      beam(house, new THREE.Vector3(sx * halfW, roofBase + .018, sz * halfD),
        new THREE.Vector3(0, eave + rise + .027, sz * ridge), .046, .10, '#aeb5b5');
    }
    house.box('flat', .14, .075, ridge * 2 + .12, 0, eave + rise + .028, 0, '#aeb5b5');
    for (const z of [-halfD, halfD]) {
      house.box('flat', halfW * 2, .14, .085, 0, roofBase - .055, z, style.trim);
      house.box('boards', halfW * 2, .065, over, 0, roofBase - .11, z - Math.sign(z) * over / 2, style.apron);
    }
  } else {
    const { roof, gables } = gableRoof(w, d, rise, over);
    const pos = roof.attributes.position;
    for (let i = 0; i < pos.count; i++) if (pos.getY(i) === 0) pos.setY(i, -drop);
    roof.computeVertexNormals();
    house.add(style.roof, roof, mat(0, eave, 0), style.roofTint);
    if (id === 0) {
      const uv = gables.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), uv.getX(i));
    }
    house.add(id === 0 ? 'lapSiding' : 'boards', gables, mat(0, eave, 0), style.gable);
    if (id === 2) {
      const diagonal = diagonalGable(w, rise);
      for (const face of [-1, 1]) house.add('flat', diagonal, mat(0, eave, face * d / 2, 0, face < 0 ? Math.PI : 0), '#b58a44');
    }
    house.box('flat', .115, .07, 2 * halfD + .035, 0, eave + rise + .018, 0, style.roofTint);
    for (const face of [-1, 1]) {
      const z = face * (halfD - .028);
      for (const side of [-1, 1]) {
        beam(house, new THREE.Vector3(side * halfW, roofBase - .055, z),
          new THREE.Vector3(0, eave + rise - .055, z), .145, .13, style.trim);
      }
      house.box('flat', w + .19, .18, .11, 0, eave - .07, face * (d / 2 + .065), style.trim);
    }
    const front = d / 2 + .035;
    if (id === 0) {
      const capY = rise * .43;
      house.add('flat', diagonalGable(w * .57, rise - capY), mat(0, eave + capY, front), '#396cba');
      house.box('flat', w * .51, .062, .05, 0, eave + rise * .43, front + .02, style.trim);
      house.box('flat', .065, rise * .51, .05, 0, eave + rise * .69, front + .02, style.trim);
      const drops: Point[][] = [];
      for (let x = -w / 2 + .19; x < w / 2; x += .19) {
        drops.push([[x - .044, -.126], [x, -.195], [x + .044, -.126], [x, -.057]]);
      }
      house.add('flat', frontPanel(drops), mat(0, eave, front + .103), style.trim);
    } else if (id === 1) {
      house.add('flat', whiteFan(), mat(0, eave, front), style.trim);
    } else {
      house.box('flat', .08, rise * .90, .05, 0, eave + rise * .46, front, style.trim);
      carvedWindow(b, frame.clone().multiply(mat(0, eave + rise * .47, front + .046)), 1.10, 1.21, id, false);
      // A shallow rain skirt below the attic cladding.
      house.box(style.roof, w + .40, .065, .54, 0, eave + .025, front + .18, '#8d6049', .25);
    }
    const ventZ = -d / 2 - .03;
    house.add('flat', planeGeo(.56, .38), mat(0, eave + rise * .35, ventZ, 0, Math.PI), '#38342d');
    for (const y of [-.1, 0, .1]) house.box('flat', .60, .034, .055, 0, eave + rise * .35 + y, ventZ, style.trim);
  }
  for (const x of [-halfW, halfW]) {
    house.box('flat', .085, .15, halfD * 2, x, roofBase - .055, 0, style.trim);
    house.box('boards', over + .035, .065, halfD * 2 - .08, x - Math.sign(x) * over / 2, roofBase - .11, 0, style.apron);
  }
}

interface ShellOptions {
  w: number; d: number; height: number; base: number;
  style: CarvedStyle; variation: number;
  yard: 1 | -1;
  lit: boolean; aerial: boolean;
  ordinary?: boolean;
}

export function carvedShell(b: Bucket, frame: THREE.Matrix4, o: ShellOptions): void {
  const house = houseBuilder(b, frame), style = STYLES[o.style];
  const { w, d, height, base, yard } = o;
  const eave = base + height, rise = w * (style.pitch + (o.variation - .5) * .043);
  const shade = THREE.MathUtils.clamp(Math.floor(o.variation * style.shades.length), 0, style.shades.length - 1);
  const wallTint = style.shades[shade];
  const foundation = o.ordinary ? .9 : 2.4;
  const curb = o.ordinary ? .25 : .36;
  house.box('concrete', w + curb, foundation, d + curb, 0, base - foundation / 2, 0, '#a49783');
  house.box('boards', w + curb + .08, .30, d + curb + .08, 0, base - .15, 0, style.apron);
  house.add(style.wall, boxGeo(w, height, d, 2), mat(0, base + height / 2, 0), wallTint);
  if (o.style === 0) {
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      house.box('flat', .15, height, .15, x * (w / 2 + .024), base + height / 2, z * (d / 2 + .024), style.corner);
    }
  } else {
    const count = Math.round(height / .25), course = height / count;
    const wood = new THREE.Color(wallTint).multiply(new THREE.Color(o.style === 1 ? '#c9b89e' : '#786a59'));
    const barrel = new THREE.CylinderGeometry(course * .46, course * .48, .42, 6);
    // CylinderGeometry stores the barrel, +Y cap and -Y cap as three indexed groups.
    // Split out only +Y, then orient it toward the street or the side yard at each corner.
    const cap = barrel.clone(), outer = barrel.groups[1];
    const indices = Array.from(barrel.index!.array);
    cap.setIndex(indices.splice(outer.start, outer.count));
    barrel.setIndex(indices);
    const woodTint = '#' + wood.getHexString();
    const cutTint = o.style === 1 && o.variation < .25 ? '#408783' : style.corner;
    // The top course sits behind the fascia where the roof drops over the corner.
    for (const x of [-1, 1]) for (const z of [-1, 1]) for (let i = 0; i < count - 1; i++) {
      const across = i % 2 === 0;
      const y = base + (i + .5) * course;
      const local = mat(x * (w / 2 - (across ? .032 : .072)), y, z * (d / 2 - (across ? .072 : .032)),
        across ? 0 : z * Math.PI / 2, 0, across ? -x * Math.PI / 2 : 0);
      house.add('flat', barrel, local, woodTint);
      house.add('flat', cap, local, cutTint);
    }
  }

  addRoof(b, frame, o.style, w, d, eave, rise);
  const stackY = eave + rise * .67;
  house.box('brickRed', .52, 1.58, .52, -yard * w * .14, stackY, -d * .19);
  house.box('concrete', .64, .09, .64, -yard * w * .14, stackY + .76, -d * .19, '#aca39a');
  if (o.aerial) {
    const top = eave + rise;
    house.box('flat', .043, 1.78, .043, 0, top + .80, d * .12, '#51514c');
    for (let i = 0; i < 3; i++) house.box('flat', .92 - i * .17, .031, .031, 0, top + 1.04 + i * .24, d * .12, '#51514c');
  }

  const wy = base + height * .52;
  const pitch = (w - .22) / 3, triple = o.style !== 2;
  for (const x of triple ? [-pitch, 0, pitch] : [-w * .23, w * .23]) {
    carvedWindow(b, frame.clone().multiply(mat(x, wy, d / 2 + .012)), Math.min(1.95, triple ? pitch - .025 : 1.95), 1.90, o.style, o.lit);
  }
  for (const side of [-1, 1]) {
    const windows = side === yard ? [d * .325] : [-d * .24, d * .23];
    for (const z of windows) {
      carvedWindow(b, frame.clone().multiply(mat(side * (w / 2 + .012), wy, z, 0, side * Math.PI / 2)), 1.82, 1.90, o.style, o.lit);
    }
  }
  carvedWindow(b, frame.clone().multiply(mat(-w * .20, wy, -d / 2 - .012, 0, Math.PI)), 1.77, 1.82, o.style, o.lit);
}

/** Bay windows for the entrance veranda, distinct from the carved windows on the log shell. */
export function verandaWindow(b: Bucket, frame: THREE.Matrix4, w: number, h: number, trim: string, lit: boolean): void {
  const window = houseBuilder(b, frame);
  window.add(lit ? 'bigWinLit' : 'bigWin', planeGeo(w, h), undefined, '#e3ded1');
  window.box('flat', w + .09, .061, .15, 0, -h / 2, .025, trim);
}

export function verandaWalls(house: Builder, yard: 1 | -1, x: number, z: number, w: number, d: number,
  base: number, outerTop: number, drop: number, tint: string): void {
  const walls = boxGeo(w, outerTop - base, d);
  const pos = walls.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 0) pos.setY(i, pos.getY(i) + drop * (.5 - yard * pos.getX(i) / w));
  }
  walls.computeVertexNormals();
  house.add('boards', walls, mat(x, (outerTop + base) / 2, z), tint);
}

export function entranceCanopy(house: Builder, id: CarvedStyle, yard: 1 | -1, x: number, z: number, w: number, d: number, outerTop: number, drop: number): void {
  const style = STYLES[id], angle = Math.atan2(drop, w);
  house.box(style.roof, Math.hypot(w, drop) + .34, .09, d + .40, x, outerTop + drop / 2 + .045, z, style.roofTint, 0, 0, -yard * angle);
  house.box('flat', .105, .13, d + .40, x + yard * (w / 2 + .139), outerTop + .005, z, style.trim);
  house.box('flat', .10, .14, d + .29, x - yard * (w / 2 - .015), outerTop + drop + .032, z, style.roofTint);
}
