import * as THREE from 'three';
import vestibuleUrl from '../assets/train/vestibule.webp?url';
import { lerp, mulberry32, smoothstep } from '../core/math';

const plateImage = new Image();
plateImage.src = vestibuleUrl;
void plateImage.decode().catch(() => {});

const WINDOW_LEFT = 0.145;
const WINDOW_RIGHT = 0.796;
// Mirror only the margins past the nominal view, including the opening below the rail.
const PLATE_U = [0.09, 0, WINDOW_LEFT, WINDOW_RIGHT, 1, 0.88];
const PLATE_V = [0.95, 1, 0, 0.11];
const PLATE_X = [-1, -0.5, 0, 0, 0.5, 1]; // layout() places the two opening edges.
const PLATE_Y = [1, 0.5, -0.5, -1];

// Points along the inner edge of the painted header, in image coordinates.
const HEADER_EDGE = [
  [0.17, 0.162, 0],
  [0.19, 0.146, 0.14],
  [0.38, 0.131, 0.17],
  [0.74, 0.105, 0.17],
  [0.76, 0.109, 0.12],
  [0.78, 0.133, 0],
];

const GLYPH_WIDTH = 616;
const GLYPH_HEIGHT = 72;
const INK_PADDING = 4;
const INK_WIDTH = GLYPH_WIDTH + 2 * INK_PADDING;
const INK_HEIGHT = GLYPH_HEIGHT + 2 * INK_PADDING;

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

function makeStencilTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = INK_WIDTH * 2;
  canvas.height = INK_HEIGHT * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);
  ctx.translate(INK_PADDING, INK_PADDING);

  const paint = ctx.createLinearGradient(0, 0, GLYPH_WIDTH, GLYPH_HEIGHT);
  paint.addColorStop(0, '#783228');
  paint.addColorStop(0.29, '#8a382b');
  paint.addColorStop(0.58, '#753025');
  paint.addColorStop(0.83, '#863a2d');
  paint.addColorStop(1, '#702b22');
  ctx.fillStyle = paint;
  for (const glyph of STENCIL_GLYPHS) {
    ctx.save();
    ctx.translate(glyph.x, 0);
    ctx.fill(new Path2D(glyph.path));
    ctx.restore();
  }

  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  const random = mulberry32(19);
  ctx.beginPath();
  for (let i = 0; i < 1250; i++) {
    const x = random() * GLYPH_WIDTH;
    const y = random() * GLYPH_HEIGHT;
    const radius = 0.25 + random() ** 3 * 1.55;
    ctx.moveTo(x - radius, y);
    ctx.lineTo(x - radius * 0.3, y - radius);
    ctx.lineTo(x + radius, y - radius * 0.4);
    ctx.lineTo(x + radius * 0.3, y + radius * 0.7);
    ctx.closePath();
  }
  ctx.fill();
  // A sleeve has rubbed one patch nearly bare; the adjacent letters still carry dense paint.
  const wiped = ctx.createRadialGradient(287, 58, 2, 287, 58, 42);
  wiped.addColorStop(0, 'rgba(0,0,0,.83)');
  wiped.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = wiped;
  ctx.fillRect(243, 14, 88, 72);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makePlateGeometry(): THREE.PlaneGeometry {
  const geometry = new THREE.PlaneGeometry(2, 2, PLATE_U.length - 1, PLATE_V.length - 1);
  const positions = geometry.getAttribute('position') as THREE.BufferAttribute;
  positions.setUsage(THREE.DynamicDrawUsage);
  const uv = geometry.getAttribute('uv');
  for (let row = 0; row < PLATE_V.length; row++) {
    for (let col = 0; col < PLATE_U.length; col++) {
      const i = row * PLATE_U.length + col;
      positions.setXY(i, PLATE_X[col], PLATE_Y[row]);
      uv.setXY(i, PLATE_U[col], PLATE_V[row]);
    }
  }
  return geometry;
}

function makeHeaderGeometry(): THREE.PlaneGeometry {
  const columns = HEADER_EDGE.length;
  const geometry = new THREE.PlaneGeometry(1, 1, columns - 1, 1);
  const positions = geometry.getAttribute('position');
  const colors = new THREE.BufferAttribute(new Float32Array(columns * 2 * 4), 4);
  for (let i = 0; i < columns; i++) {
    const [u, v, opacity] = HEADER_EDGE[i];
    const x = (u - WINDOW_LEFT) / (WINDOW_RIGHT - WINDOW_LEFT) - 0.5;
    positions.setXY(i, x, 0.503 - v);
    positions.setXY(i + columns, x, 0.472 - v);
    colors.setXYZW(i, 1, 1, 1, opacity);
    colors.setXYZW(i + columns, 1, 1, 1, 0);
  }
  geometry.setAttribute('color', colors);
  return geometry;
}

/** The vestibule door in frustum-width and frustum-height units, facing local +Z. */
export class TrainDoor extends THREE.Group {
  private readonly plateTexture = new THREE.Texture(plateImage);
  private readonly plate = new THREE.Mesh(makePlateGeometry(), new THREE.MeshBasicMaterial({
    map: this.plateTexture, alphaTest: 0.5, fog: false, toneMapped: false,
  }));
  private readonly header = new THREE.Mesh(makeHeaderGeometry(), new THREE.MeshBasicMaterial({
    color: 0x191810, vertexColors: true, transparent: true, depthWrite: false, fog: false, toneMapped: false,
  }));
  private readonly stencilTexture = makeStencilTexture();
  private readonly stencil = new THREE.Mesh(new THREE.PlaneGeometry(1, INK_HEIGHT / INK_WIDTH),
    new THREE.MeshBasicMaterial({
      map: this.stencilTexture, transparent: true, depthWrite: false, fog: false, toneMapped: false,
    }));
  private readonly stencilSpace = new THREE.Group();
  private lastAspect = 0;
  private disposed = false;

  constructor() {
    super();
    this.plateTexture.colorSpace = THREE.SRGBColorSpace;
    this.plate.renderOrder = 10;
    this.header.position.z = -0.001;
    this.header.renderOrder = 10;
    this.stencilSpace.position.set(0, -0.035, 0.001);
    this.stencil.rotation.z = THREE.MathUtils.degToRad(2);
    this.stencil.renderOrder = 11;
    this.stencilSpace.add(this.stencil);
    this.add(this.plate, this.header, this.stencilSpace);
    this.plate.visible = this.header.visible = this.stencilSpace.visible = false;
    if (plateImage.complete && plateImage.naturalWidth > 0) this.showPlate();
    else plateImage.addEventListener('load', this.showPlate, { once: true });
    this.layout(16 / 9);
  }

  /** Light reaches the vestibule again as the train clears the trees. */
  light(amount: number): void {
    this.plate.material.color.setScalar(amount);
    this.stencil.material.color.setScalar(amount);
  }

  layout(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0 || aspect === this.lastAspect) return;
    this.lastAspect = aspect;

    const portrait = 1 - smoothstep(1, 1.25, aspect);
    const openingWidth = lerp(0.651, 0.835, portrait);
    const center = lerp(-0.0295, -0.015, portrait);
    const left = center - openingWidth / 2;
    const right = center + openingWidth / 2;
    const positions = this.plate.geometry.getAttribute('position');
    for (let row = 0; row < PLATE_V.length; row++) {
      const i = row * PLATE_U.length;
      positions.setX(i + 2, left);
      positions.setX(i + 3, right);
    }
    positions.needsUpdate = true;

    this.header.position.x = center;
    this.header.scale.x = openingWidth;
    // The caller scales X and Y to different frustum dimensions.
    this.stencilSpace.position.x = center;
    this.stencilSpace.scale.y = aspect;
    const inkWidth = openingWidth * lerp(0.49, 0.78, portrait);
    this.stencil.scale.setScalar(inkWidth * (INK_WIDTH / GLYPH_WIDTH));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    plateImage.removeEventListener('load', this.showPlate);
    this.plate.geometry.dispose();
    this.plate.material.dispose();
    this.plateTexture.dispose();
    this.header.geometry.dispose();
    this.header.material.dispose();
    this.stencil.geometry.dispose();
    this.stencil.material.dispose();
    this.stencilTexture.dispose();
    this.clear();
  }

  private readonly showPlate = (): void => {
    this.plateTexture.needsUpdate = true;
    this.plate.visible = this.header.visible = this.stencilSpace.visible = true;
  };
}
