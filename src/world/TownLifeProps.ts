import * as THREE from 'three';

/**
 * Handheld and world-life props for Klyuchevsk (1997):
 * - `makeMariannaBag()`: iconic 1990s striped "Marianna" polyethylene shopping bag with loop handles.
 * - `makeFootball()`: classic 32-panel black-and-white stitched football (radius 0.11 m), slightly worn.
 *
 * Shared geometries, procedural CanvasTextures, and materials are lazily built and cached at module scope.
 */

const TAU = Math.PI * 2;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Deterministic 3D hash noise in [0, 1] for subtle surface wear and creases. */
function hash3(x: number, y: number, z: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return s - Math.floor(s);
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function makeTexture(canvas: HTMLCanvasElement, repeat = false): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// 1. 1990s "Marianna" Polyethylene Shopping Bag
// ---------------------------------------------------------------------------

const BAG_W = 0.32;
const BAG_H = 0.37;
const BAG_TOP_Y = -0.068; // handle grip sits at y = 0, bag hangs down from y = -0.068 to ~-0.438

interface BagCache {
  bodyGeo: THREE.BufferGeometry;
  handleGeo: THREE.BufferGeometry;
  bodyMats: THREE.MeshLambertMaterial[];
  handleMat: THREE.MeshLambertMaterial;
}

let bagCache: BagCache | null = null;

function drawGoldBow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scaleX: number,
  scaleY: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scaleX, scaleY);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#5f4414';
  ctx.lineWidth = 1.6;
  ctx.fillStyle = '#c8a146';

  // Left and right ribbon tails
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(s * 2, 2);
    ctx.lineTo(s * 12, 16);
    ctx.lineTo(s * 6, 13);
    ctx.lineTo(s * 3.5, 17);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Left and right loops
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(s * 8, -11, s * 19, -9, s * 17, 1);
    ctx.bezierCurveTo(s * 16, 9, s * 7, 7, 0, 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner fold crease
    ctx.beginPath();
    ctx.moveTo(s * 3.5, 0.5);
    ctx.lineTo(s * 11, -1.2);
    ctx.stroke();
  }

  // Center knot
  ctx.fillStyle = '#dbb85d';
  ctx.beginPath();
  ctx.ellipse(0, 1, 3.8, 4.4, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawMariannaFrontTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const [canvas, ctx] = makeCanvas(W, H);

  // Milky cream polyethylene base
  ctx.fillStyle = '#efebe0';
  ctx.fillRect(0, 0, W, H);

  // Subtle vertical polyethylene texture & soft crinkle sheen
  const margin = W * 0.024;
  const innerW = W - margin * 2;
  const bandCount = 15; // 8 black stripes + 7 cream gaps, centered on a cream stripe
  const bandW = innerW / bandCount;
  const blackW = bandW * 1.06;

  ctx.fillStyle = '#151515';
  for (let i = 0; i < 8; i++) {
    const cx = margin + (i * 2 + 0.5) * bandW;
    ctx.fillRect(cx - blackW * 0.5, 0, blackW, H);
  }

  // Subtle top/bottom heat-seal edge band
  ctx.fillStyle = 'rgba(235, 230, 218, 0.35)';
  ctx.fillRect(0, 0, W, 5);
  ctx.fillStyle = 'rgba(40, 36, 30, 0.14)';
  ctx.fillRect(0, H - 5, W, 5);

  // Large gold oval medallion (aspect compensated for 0.32 x 0.37 m physical proportions)
  const cx = W * 0.5;
  const cy = H * 0.515;
  const rx = W * 0.282;
  const ry = H * 0.272;

  // Crisp milky halo outside the gold ring so it stands out cleanly against the stripes
  ctx.fillStyle = '#f2eee3';
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx + 5, ry + 5, 0, 0, TAU);
  ctx.fill();

  // Outer gold foil rim
  const foilGrad = ctx.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
  foilGrad.addColorStop(0, '#dfc06b');
  foilGrad.addColorStop(0.35, '#b88f35');
  foilGrad.addColorStop(0.65, '#e2c574');
  foilGrad.addColorStop(1, '#a9812b');

  ctx.fillStyle = foilGrad;
  ctx.strokeStyle = '#684c17';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();

  // Cream interior of medallion
  ctx.fillStyle = '#f3efe4';
  ctx.strokeStyle = '#75571c';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.925, ry * 0.925, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();

  // Inner fine gold ring
  ctx.strokeStyle = '#be963b';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.895, ry * 0.895, 0, 0, TAU);
  ctx.stroke();

  // Soft interior highlight inside oval
  const innerSheen = ctx.createRadialGradient(cx - rx * 0.18, cy - ry * 0.2, 8, cx, cy, rx * 0.9);
  innerSheen.addColorStop(0, 'rgba(255, 253, 248, 0.45)');
  innerSheen.addColorStop(1, 'rgba(216, 208, 190, 0.22)');
  ctx.fillStyle = innerSheen;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.88, ry * 0.88, 0, 0, TAU);
  ctx.fill();

  // Helper mapping normalized oval space ([-1..1]) to canvas coordinates
  const ox = (nx: number) => cx + nx * rx;
  const oy = (ny: number) => cy + ny * ry;

  // "Marianna" italic serif script in upper oval
  ctx.save();
  ctx.fillStyle = '#151515';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `italic 700 ${Math.round(ry * 0.25)}px "PT Serif", Georgia, "Times New Roman", serif`;
  // Slight physical aspect compensation so characters stay naturally proportioned
  ctx.translate(cx, oy(-0.56));
  ctx.scale(BAG_H / BAG_W * 0.92, 1);
  ctx.fillText('Marianna', 0, 0);
  ctx.restore();

  // Female profile silhouette in a wide-brimmed hat with feather, bun, earring, and gold sash
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.88, ry * 0.88, 0, 0, TAU);
  ctx.clip();

  ctx.fillStyle = '#141414';
  ctx.beginPath();
  // Hat brim sweeping down left-to-right
  ctx.moveTo(ox(-0.54), oy(-0.26));
  ctx.quadraticCurveTo(ox(-0.34), oy(-0.25), ox(-0.21), oy(-0.22));
  // Hat crown
  ctx.bezierCurveTo(ox(-0.15), oy(-0.35), ox(0.08), oy(-0.38), ox(0.24), oy(-0.24));
  // Feather on back of crown
  ctx.quadraticCurveTo(ox(0.35), oy(-0.31), ox(0.43), oy(-0.29));
  ctx.quadraticCurveTo(ox(0.36), oy(-0.22), ox(0.26), oy(-0.18));
  // Back brim tip
  ctx.quadraticCurveTo(ox(0.45), oy(-0.10), ox(0.58), oy(0.00));
  ctx.quadraticCurveTo(ox(0.44), oy(0.03), ox(0.23), oy(-0.04));
  // Hair chignon / bun at back of neck
  ctx.bezierCurveTo(ox(0.28), oy(0.01), ox(0.28), oy(0.09), ox(0.18), oy(0.11));
  // Nape and back shoulder
  ctx.quadraticCurveTo(ox(0.13), oy(0.16), ox(0.14), oy(0.23));
  ctx.bezierCurveTo(ox(0.26), oy(0.27), ox(0.36), oy(0.34), ox(0.42), oy(0.46));
  ctx.lineTo(ox(0.49), oy(0.73));
  // Flat bust base
  ctx.lineTo(ox(-0.38), oy(0.73));
  // Front chest & shoulder
  ctx.bezierCurveTo(ox(-0.35), oy(0.46), ox(-0.32), oy(0.34), ox(-0.16), oy(0.31));
  // Throat and jawline
  ctx.quadraticCurveTo(ox(-0.10), oy(0.23), ox(-0.08), oy(0.15));
  ctx.quadraticCurveTo(ox(-0.18), oy(0.15), ox(-0.23), oy(0.12));
  // Chin
  ctx.quadraticCurveTo(ox(-0.25), oy(0.10), ox(-0.22), oy(0.08));
  // Lower and upper lips
  ctx.quadraticCurveTo(ox(-0.25), oy(0.065), ox(-0.22), oy(0.05));
  ctx.quadraticCurveTo(ox(-0.26), oy(0.035), ox(-0.23), oy(0.015));
  // Nose
  ctx.lineTo(ox(-0.21), oy(0.00));
  ctx.quadraticCurveTo(ox(-0.29), oy(-0.015), ox(-0.28), oy(-0.03));
  ctx.lineTo(ox(-0.20), oy(-0.08));
  // Forehead tucking under brim
  ctx.quadraticCurveTo(ox(-0.20), oy(-0.13), ox(-0.18), oy(-0.16));
  ctx.quadraticCurveTo(ox(-0.38), oy(-0.20), ox(-0.54), oy(-0.26));
  ctx.closePath();
  ctx.fill();

  // Diagonal gold sash across bust
  const sashGrad = ctx.createLinearGradient(ox(-0.38), oy(0.73), ox(0.36), oy(0.28));
  sashGrad.addColorStop(0, '#a67f2a');
  sashGrad.addColorStop(0.5, '#d3ad4f');
  sashGrad.addColorStop(1, '#9d7725');
  ctx.fillStyle = sashGrad;
  ctx.beginPath();
  ctx.moveTo(ox(-0.38), oy(0.73));
  ctx.lineTo(ox(-0.25), oy(0.73));
  ctx.quadraticCurveTo(ox(0.05), oy(0.49), ox(0.35), oy(0.33));
  ctx.lineTo(ox(0.30), oy(0.28));
  ctx.quadraticCurveTo(ox(-0.02), oy(0.43), ox(-0.38), oy(0.67));
  ctx.closePath();
  ctx.fill();

  // Tiny dangling gold earring below ear/bun
  ctx.strokeStyle = '#d7b255';
  ctx.fillStyle = '#c89f40';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(ox(0.045), oy(0.055), 2.1, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(ox(0.045), oy(0.065));
  ctx.lineTo(ox(0.022), oy(0.115));
  ctx.lineTo(ox(0.068), oy(0.115));
  ctx.closePath();
  ctx.stroke();

  ctx.restore();

  // Two decorative gold bows straddling the oval rim
  drawGoldBow(ctx, ox(-0.98), oy(0.34), 1.15, 1.0);
  drawGoldBow(ctx, ox(0.98), oy(0.34), 1.15, 1.0);

  // Subtle deterministic polyethylene crinkle shading across the entire sheet
  for (let i = 0; i < 42; i++) {
    const x0 = hash3(i, 1.3, 4.7) * W;
    const y0 = hash3(i, 7.1, 2.9) * H;
    const ang = (hash3(i, 3.7, 9.1) - 0.5) * 1.4;
    const len = 45 + hash3(i, 5.2, 8.4) * 140;
    const light = i % 2 === 0;
    ctx.strokeStyle = light ? 'rgba(255, 252, 244, 0.065)' : 'rgba(20, 18, 15, 0.055)';
    ctx.lineWidth = 2 + hash3(i, 9.3, 1.1) * 5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(
      x0 + Math.cos(ang) * len * 0.5 + 12,
      y0 + Math.sin(ang) * len * 0.5 - 8,
      x0 + Math.cos(ang) * len,
      y0 + Math.sin(ang) * len,
    );
    ctx.stroke();
  }

  return makeTexture(canvas, false);
}

function drawMariannaGussetTexture(): THREE.CanvasTexture {
  const W = 128;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);

  ctx.fillStyle = '#eae5d8';
  ctx.fillRect(0, 0, W, H);

  // Outer edge bands carry a hint of the outer black border near the front/back seams
  ctx.fillStyle = '#181818';
  ctx.fillRect(0, 0, 8, H);
  ctx.fillRect(W - 8, 0, 8, H);

  // Soft shading into the central inward gusset fold crease
  const foldGrad = ctx.createLinearGradient(0, 0, W, 0);
  foldGrad.addColorStop(0, 'rgba(0,0,0,0.03)');
  foldGrad.addColorStop(0.45, 'rgba(30,26,22,0.14)');
  foldGrad.addColorStop(0.5, 'rgba(18,16,14,0.24)');
  foldGrad.addColorStop(0.55, 'rgba(30,26,22,0.14)');
  foldGrad.addColorStop(1, 'rgba(0,0,0,0.03)');
  ctx.fillStyle = foldGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle horizontal plastic ripples
  for (let y = 10; y < H; y += 18) {
    ctx.fillStyle = y % 36 === 10 ? 'rgba(255,252,245,0.08)' : 'rgba(0,0,0,0.04)';
    ctx.fillRect(8, y, W - 16, 4);
  }

  return makeTexture(canvas, false);
}

/** Surface point on the crumpled rectangular bag panel; `side` is +1 (front +Z) or -1 (back -Z). */
function bagSurfacePoint(nx: number, ny: number, side: 1 | -1): THREE.Vector3 {
  const hw = BAG_W * 0.5;
  const edgeFade = 1 - Math.pow(Math.abs(nx), 4);
  const topFade = 1 - Math.pow(ny, 6);

  // Slight organic crumple along X silhouette and Y bottom sag
  const silhouetteRipple =
    (Math.sin(ny * 10.5 + side * 0.9) * 0.0022 + Math.cos(ny * 21.0 - nx * 1.4) * 0.0012) *
    (0.35 + 0.65 * Math.abs(nx)) *
    (0.25 + 0.75 * (1 - ny));
  const cornerRound = Math.pow(Math.abs(nx), 5) * (1 - ny) * 0.003;
  const bottomSag = (1 - ny) * (1 - ny) * (1 - nx * nx) * 0.0065;

  const x = nx * hw + Math.sign(nx || 1) * (silhouetteRipple - cornerRound);
  const y = BAG_TOP_Y - (1 - ny) * BAG_H - bottomSag;

  // Thickness profile: pinched at the top handles, softly filled belly in the lower-mid body
  const baseHalfD = lerp(0.041, 0.015, Math.pow(ny, 1.35));
  const belly = Math.sin(Math.pow(ny, 0.72) * Math.PI) * (1 - nx * nx * 0.74) * 0.021;
  // Center pinch near top rim where the loop handles pull front and back together
  const topPinch = Math.exp(-nx * nx * 5.2) * Math.pow(ny, 3) * 0.007;

  // Tension creases radiating downward from the two handle legs (nx ~ +-0.28)
  const handlePull =
    (Math.exp(-Math.pow((nx + 0.28) * 5.2, 2)) + Math.exp(-Math.pow((nx - 0.28) * 5.2, 2))) *
    smoothstep(0.32, 0.96, ny) *
    0.0035;

  // Soft crumpled polyethylene folds across the face
  const crinkle =
    (Math.sin(nx * 8.2 + ny * 9.4 + side * 1.3) * 0.0032 +
      Math.cos(nx * 14.5 - ny * 11.2 + side * 2.4) * 0.002 +
      Math.sin(ny * 18.0 + side * 0.7) * 0.0014) *
    (0.28 + 0.72 * edgeFade) *
    (0.25 + 0.75 * topFade);

  const z = side * Math.max(0.008, baseHalfD + belly - topPinch - handlePull + crinkle);
  return V3(x, y, z);
}

/** Side gusset point between front edge (`t = 0`) and back edge (`t = 1`), folded inward at `t = 0.5`. */
function bagGussetPoint(sideX: -1 | 1, ny: number, t: number): THREE.Vector3 {
  const front = bagSurfacePoint(sideX, ny, 1);
  const back = bagSurfacePoint(sideX, ny, -1);
  const p = new THREE.Vector3().lerpVectors(front, back, t);

  // V-shaped inward pleat peaking at t = 0.5, flattening slightly near bottom seam
  const vFold = 1 - Math.abs(t * 2 - 1);
  const gussetDepth = lerp(0.005, 0.015, Math.sin(ny * Math.PI * 0.78 + 0.25));
  p.x -= sideX * vFold * gussetDepth;
  return p;
}

function buildBagBodyGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const groups: { start: number; count: number; materialIndex: number }[] = [];

  const pushTri = (
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    ca = 1,
    cb = 1,
    cc = 1,
  ) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    col.push(ca, ca, ca, cb, cb, cb, cc, cc, cc);
  };

  const pushQuad = (
    p00: THREE.Vector3,
    p10: THREE.Vector3,
    p11: THREE.Vector3,
    p01: THREE.Vector3,
    u00: [number, number],
    u10: [number, number],
    u11: [number, number],
    u01: [number, number],
    c00 = 1,
    c10 = 1,
    c11 = 1,
    c01 = 1,
  ) => {
    pushTri(p00, p10, p11, u00, u10, u11, c00, c10, c11);
    pushTri(p00, p11, p01, u00, u11, u01, c00, c11, c01);
  };

  const NX = 16;
  const NY = 18;
  const NG = 4;

  // --- Group 0: Front & Back artwork panels ---
  const g0Start = pos.length / 3;
  for (const side of [1, -1] as const) {
    for (let j = 0; j < NY; j++) {
      const ny0 = j / NY;
      const ny1 = (j + 1) / NY;
      for (let i = 0; i < NX; i++) {
        const u0 = i / NX;
        const u1 = (i + 1) / NX;
        // Front (+Z): u=0..1 maps nx=-1..+1; Back (-Z): u=0..1 maps nx=+1..-1 so text is not mirrored
        const nx0 = side === 1 ? u0 * 2 - 1 : 1 - u0 * 2;
        const nx1 = side === 1 ? u1 * 2 - 1 : 1 - u1 * 2;
        pushQuad(
          bagSurfacePoint(nx0, ny0, side),
          bagSurfacePoint(nx1, ny0, side),
          bagSurfacePoint(nx1, ny1, side),
          bagSurfacePoint(nx0, ny1, side),
          [u0, ny0],
          [u1, ny0],
          [u1, ny1],
          [u0, ny1],
        );
      }
    }
  }
  groups.push({ start: g0Start, count: pos.length / 3 - g0Start, materialIndex: 0 });

  // --- Group 1: Left & Right side gussets + bottom ---
  const g1Start = pos.length / 3;
  for (const sideX of [1, -1] as const) {
    for (let j = 0; j < NY; j++) {
      const ny0 = j / NY;
      const ny1 = (j + 1) / NY;
      for (let c = 0; c < NG; c++) {
        const u0 = c / NG;
        const u1 = (c + 1) / NG;
        // Right (+X): front->back is CCW; Left (-X): back->front is CCW
        const t0 = sideX === 1 ? u0 : 1 - u0;
        const t1 = sideX === 1 ? u1 : 1 - u1;
        pushQuad(
          bagGussetPoint(sideX, ny0, t0),
          bagGussetPoint(sideX, ny0, t1),
          bagGussetPoint(sideX, ny1, t1),
          bagGussetPoint(sideX, ny1, t0),
          [t0, ny0],
          [t1, ny0],
          [t1, ny1],
          [t0, ny1],
        );
      }
    }
  }

  // Bottom panel connecting front bottom edge and back bottom edge via a soft bottom seam
  for (let i = 0; i < NX; i++) {
    const nx0 = (i / NX) * 2 - 1;
    const nx1 = ((i + 1) / NX) * 2 - 1;
    const f0 = bagSurfacePoint(nx0, 0, 1);
    const f1 = bagSurfacePoint(nx1, 0, 1);
    const b0 = bagSurfacePoint(nx0, 0, -1);
    const b1 = bagSurfacePoint(nx1, 0, -1);
    const m0 = V3((f0.x + b0.x) * 0.5, Math.min(f0.y, b0.y) - 0.002, 0);
    const m1 = V3((f1.x + b1.x) * 0.5, Math.min(f1.y, b1.y) - 0.002, 0);
    pushQuad(f0, m0, m1, f1, [0.1, 0], [0.5, 0], [0.5, 0.1], [0.1, 0.1], 0.94, 0.85, 0.85, 0.94);
    pushQuad(m0, b0, b1, m1, [0.5, 0], [0.9, 0], [0.9, 0.1], [0.5, 0.1], 0.85, 0.94, 0.94, 0.85);
  }
  // Bottom gusset corner triangles closing the side pleats at ny = 0
  for (const sideX of [1, -1] as const) {
    const mEnd = V3(
      (bagSurfacePoint(sideX, 0, 1).x + bagSurfacePoint(sideX, 0, -1).x) * 0.5,
      Math.min(bagSurfacePoint(sideX, 0, 1).y, bagSurfacePoint(sideX, 0, -1).y) - 0.002,
      0,
    );
    for (let c = 0; c < NG; c++) {
      const t0 = sideX === 1 ? c / NG : 1 - c / NG;
      const t1 = sideX === 1 ? (c + 1) / NG : 1 - (c + 1) / NG;
      const p0 = bagGussetPoint(sideX, 0, t0);
      const p1 = bagGussetPoint(sideX, 0, t1);
      // Outward normal downward (-Y)
      const nY = new THREE.Vector3().subVectors(p0, p1).cross(new THREE.Vector3().subVectors(mEnd, p1)).y;
      if (nY <= 0) {
        pushTri(p1, p0, mEnd, [t1, 0], [t0, 0], [0.5, 0.05], 0.92, 0.92, 0.84);
      } else {
        pushTri(p0, p1, mEnd, [t0, 0], [t1, 0], [0.5, 0.05], 0.92, 0.92, 0.84);
      }
    }
  }
  groups.push({ start: g1Start, count: pos.length / 3 - g1Start, materialIndex: 1 });

  // --- Group 2: Inner top pocket (recessed lining so top view shows an open bag mouth) ---
  const g2Start = pos.length / 3;
  const pocketDrop = 0.044;
  const pocketPoint = (p: THREE.Vector3, shrinkZ: number, dropY: number) =>
    V3(p.x * 0.975, p.y - dropY, p.z * shrinkZ);

  for (const side of [1, -1] as const) {
    for (let i = 0; i < NX; i++) {
      const nx0 = side === 1 ? (i / NX) * 2 - 1 : 1 - (i / NX) * 2;
      const nx1 = side === 1 ? ((i + 1) / NX) * 2 - 1 : 1 - ((i + 1) / NX) * 2;
      const t0 = bagSurfacePoint(nx0, 1, side);
      const t1 = bagSurfacePoint(nx1, 1, side);
      const b0 = pocketPoint(t0, 0.52, pocketDrop);
      const b1 = pocketPoint(t1, 0.52, pocketDrop);
      // Inward-facing winding (reverse of exterior)
      pushQuad(t0, t1, b1, b0, [0, 1], [1, 1], [1, 0], [0, 0], 0.94, 0.94, 0.52, 0.52);
    }
  }
  for (const sideX of [1, -1] as const) {
    for (let c = 0; c < NG; c++) {
      const t0 = sideX === 1 ? c / NG : 1 - c / NG;
      const t1 = sideX === 1 ? (c + 1) / NG : 1 - (c + 1) / NG;
      const top0 = bagGussetPoint(sideX, 1, t0);
      const top1 = bagGussetPoint(sideX, 1, t1);
      const bot0 = pocketPoint(top0, 0.52, pocketDrop);
      const bot1 = pocketPoint(top1, 0.52, pocketDrop);
      pushQuad(top0, top1, bot1, bot0, [0, 1], [1, 1], [1, 0], [0, 0], 0.9, 0.9, 0.5, 0.5);
    }
  }
  // Bottom of the inner pocket shadow floor
  for (let i = 0; i < NX; i++) {
    const nx0 = (i / NX) * 2 - 1;
    const nx1 = ((i + 1) / NX) * 2 - 1;
    const f0 = pocketPoint(bagSurfacePoint(nx0, 1, 1), 0.52, pocketDrop);
    const f1 = pocketPoint(bagSurfacePoint(nx1, 1, 1), 0.52, pocketDrop);
    const b0 = pocketPoint(bagSurfacePoint(nx0, 1, -1), 0.52, pocketDrop);
    const b1 = pocketPoint(bagSurfacePoint(nx1, 1, -1), 0.52, pocketDrop);
    pushQuad(f0, f1, b1, b0, [0, 0], [1, 0], [1, 1], [0, 1], 0.45, 0.45, 0.45, 0.45);
  }
  groups.push({ start: g2Start, count: pos.length / 3 - g2Start, materialIndex: 2 });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  for (const g of groups) geo.addGroup(g.start, g.count, g.materialIndex);
  geo.computeVertexNormals();
  return geo;
}

/** Swept flat plastic ribbon geometry for both front and back loop handles centered at grip (0, 0, 0). */
function buildHandlesGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];

  const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  const pushQuad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
    pushTri(a, b, c);
    pushTri(a, c, d);
  };

  for (const side of [1, -1] as const) {
    // Smooth U-loop path: buried inside top rim -> vertical straps -> rounded shoulders -> grip at y = 0
    const ctrl = [
      V3(-0.044, BAG_TOP_Y - 0.016, side * 0.0085),
      V3(-0.044, BAG_TOP_Y + 0.004, side * 0.0105),
      V3(-0.041, -0.022, side * 0.0075),
      V3(-0.032, -0.002, side * 0.0042),
      V3(0.0, 0.0, side * 0.0040),
      V3(0.032, -0.002, side * 0.0042),
      V3(0.041, -0.022, side * 0.0075),
      V3(0.044, BAG_TOP_Y + 0.004, side * 0.0105),
      V3(0.044, BAG_TOP_Y - 0.016, side * 0.0085),
    ];
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal', 0.35);
    const steps = 28;
    const rings: THREE.Vector3[][] = [];
    const zAxis = V3(0, 0, 1);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const p = curve.getPoint(t);
      const tan = curve.getTangent(t).normalize();
      // Ribbon width vector lies in XY plane perpendicular to tangent; thickness lies along Z
      const wDir = new THREE.Vector3().crossVectors(tan, zAxis).normalize();
      const tDir = new THREE.Vector3().crossVectors(wDir, tan).normalize();
      const gripBlend = Math.exp(-Math.pow((t - 0.5) * 4.5, 2));
      const halfW = lerp(0.0075, 0.0055, gripBlend);
      const halfT = lerp(0.0017, 0.0022, gripBlend);

      rings.push([
        p.clone().addScaledVector(wDir, -halfW).addScaledVector(tDir, halfT),
        p.clone().addScaledVector(wDir, halfW).addScaledVector(tDir, halfT),
        p.clone().addScaledVector(wDir, halfW).addScaledVector(tDir, -halfT),
        p.clone().addScaledVector(wDir, -halfW).addScaledVector(tDir, -halfT),
      ]);
    }

    for (let i = 0; i < steps; i++) {
      const r0 = rings[i];
      const r1 = rings[i + 1];
      for (let k = 0; k < 4; k++) {
        const kn = (k + 1) % 4;
        pushQuad(r0[k], r0[kn], r1[kn], r1[k]);
      }
    }
    // End caps
    pushQuad(rings[0][3], rings[0][2], rings[0][1], rings[0][0]);
    const last = rings[steps];
    pushQuad(last[0], last[1], last[2], last[3]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function getBagCache(): BagCache {
  if (bagCache) return bagCache;
  const frontTex = drawMariannaFrontTexture();
  const gussetTex = drawMariannaGussetTexture();
  bagCache = {
    bodyGeo: buildBagBodyGeometry(),
    handleGeo: buildHandlesGeometry(),
    bodyMats: [
      new THREE.MeshLambertMaterial({ map: frontTex, vertexColors: true }),
      new THREE.MeshLambertMaterial({ map: gussetTex, vertexColors: true }),
      new THREE.MeshLambertMaterial({ color: '#ddd7c9', vertexColors: true }),
    ],
    handleMat: new THREE.MeshLambertMaterial({ color: '#ede8dc' }),
  };
  return bagCache;
}

/**
 * Create a 1990s striped "Marianna" polyethylene shopping bag (~32 × 37 cm).
 * Origin is at the center of the handle grip, +Y is up, and the body hangs below the handles.
 */
export function makeMariannaBag(): THREE.Group {
  const { bodyGeo, handleGeo, bodyMats, handleMat } = getBagCache();
  const group = new THREE.Group();
  group.name = 'prop:marianna-bag';

  const body = new THREE.Mesh(bodyGeo, bodyMats);
  body.castShadow = true;
  body.receiveShadow = true;

  const handles = new THREE.Mesh(handleGeo, handleMat);
  handles.castShadow = true;
  handles.receiveShadow = true;

  group.add(body, handles);
  return group;
}

// ---------------------------------------------------------------------------
// 2. Classic 32-Panel Stitched Football (radius 0.11 m, slightly worn)
// ---------------------------------------------------------------------------

const BALL_RADIUS = 0.11;

interface FootballCache {
  geo: THREE.BufferGeometry;
  mat: THREE.MeshLambertMaterial;
}

let footballCache: FootballCache | null = null;

function drawFootballAtlas(): THREE.CanvasTexture {
  const W = 256;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);

  // Left half (u: 0..0.5): off-white worn leather panel; right half (u: 0.5..1): worn charcoal black panel
  ctx.fillStyle = '#e3ded1';
  ctx.fillRect(0, 0, W / 2, H);
  ctx.fillStyle = '#242528';
  ctx.fillRect(W / 2, 0, W / 2, H);

  // Subtle leather pebble grain & light scuffs
  for (let i = 0; i < 600; i++) {
    const isBlack = i >= 300;
    const x = (isBlack ? W / 2 : 0) + hash3(i, 2.1, 3.3) * (W / 2);
    const y = hash3(i, 4.7, 6.1) * H;
    const r = 1 + hash3(i, 8.2, 1.9) * 3.5;
    if (isBlack) {
      ctx.fillStyle = i % 3 === 0 ? 'rgba(85, 86, 82, 0.18)' : 'rgba(12, 12, 14, 0.25)';
    } else {
      ctx.fillStyle = i % 4 === 0 ? 'rgba(135, 126, 108, 0.16)' : 'rgba(255, 252, 245, 0.22)';
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }

  // Scuff lines & faint grass/earth marks across both panels
  for (let i = 0; i < 28; i++) {
    const isBlack = i >= 14;
    const bx = isBlack ? W * 0.75 : W * 0.25;
    const x0 = bx + (hash3(i, 9.1, 2.3) - 0.5) * 84;
    const y0 = H * 0.5 + (hash3(i, 3.4, 8.8) - 0.5) * 160;
    const ang = hash3(i, 7.2, 5.5) * TAU;
    const len = 10 + hash3(i, 1.8, 4.4) * 26;
    ctx.strokeStyle = isBlack
      ? 'rgba(110, 108, 98, 0.22)'
      : i % 3 === 0
        ? 'rgba(118, 124, 92, 0.20)'
        : 'rgba(138, 126, 106, 0.22)';
    ctx.lineWidth = 1.4 + hash3(i, 6.6, 2.2) * 2.2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len);
    ctx.stroke();
  }

  // Soft dark vignette around each panel rim to accentuate stitched panel seams
  for (const cx of [W * 0.25, W * 0.75]) {
    const rim = ctx.createRadialGradient(cx, H * 0.5, 24, cx, H * 0.5, 58);
    rim.addColorStop(0, 'rgba(0, 0, 0, 0)');
    rim.addColorStop(0.76, 'rgba(0, 0, 0, 0.04)');
    rim.addColorStop(1, 'rgba(20, 18, 14, 0.42)');
    ctx.fillStyle = rim;
    ctx.fillRect(cx - W * 0.25, 0, W * 0.5, H);
  }

  return makeTexture(canvas, false);
}

function buildFootballGeometry(): THREE.BufferGeometry {
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawVerts = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ].map(([x, y, z]) => V3(x, y, z).normalize());

  // Neighbor edge length on unit icosahedron is ~1.05146
  const isNeighbor = (a: THREE.Vector3, b: THREE.Vector3) => a.distanceTo(b) < 1.15;

  // Build 20 CCW triangular faces of the icosahedron
  const faces: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [];
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      if (!isNeighbor(rawVerts[i], rawVerts[j])) continue;
      for (let k = j + 1; k < 12; k++) {
        if (!isNeighbor(rawVerts[i], rawVerts[k]) || !isNeighbor(rawVerts[j], rawVerts[k])) continue;
        const a = rawVerts[i];
        let b = rawVerts[j];
        let c = rawVerts[k];
        const nrm = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        if (nrm.dot(a) < 0) [b, c] = [c, b];
        faces.push([a, b, c]);
      }
    }
  }

  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];

  const SUB = 3; // 3x3 sub-triangles per wedge -> 1,620 tris total

  const emitPanel = (center: THREE.Vector3, corners: THREE.Vector3[], isBlack: boolean, panelIdx: number) => {
    const panelShade = 0.94 + hash3(panelIdx, 3.1, 7.7) * 0.08;
    const uCenter = isBlack ? 0.75 : 0.25;
    const vCenter = 0.5;
    const uRad = 0.21;
    const vRad = 0.43;
    const nWedges = corners.length;

    const projectVertex = (wCenter: number, c0: THREE.Vector3, c1: THREE.Vector3, tEdge: number, wedgeIdx: number) => {
      const edgePt = new THREE.Vector3().lerpVectors(c0, c1, tEdge);
      const p = center.clone().multiplyScalar(wCenter).addScaledVector(edgePt, 1 - wCenter).normalize();

      // Subtle pillowed seam profile around radius 0.11 m
      const edgeProx = 1 - wCenter;
      const seamDip = Math.pow(edgeProx, 4) * 0.017;
      const r = BALL_RADIUS * (1.002 - seamDip);
      const pos3 = p.clone().multiplyScalar(r);

      // Map radially into the panel's half-atlas
      const ang = ((wedgeIdx + tEdge) / nWedges) * TAU;
      const vxU = uCenter + Math.cos(ang) * edgeProx * uRad;
      const vxV = vCenter + Math.sin(ang) * edgeProx * vRad;

      // Deterministic playground wear & dirt/grass smudges across the sphere
      const dirt1 = hash3(Math.round(p.x * 7), Math.round(p.y * 7), Math.round(p.z * 7));
      const dirt2 = Math.sin(p.x * 9.5 + p.y * 6.3) * Math.cos(p.z * 8.1 - p.y * 5.2);
      const smudge = smoothstep(0.35, 0.95, p.y * -0.4 + dirt1 * 0.65 + dirt2 * 0.2);
      const wear = isBlack ? lerp(0.88, 1.08, smudge) : lerp(1.0, 0.84, smudge);
      const seamShade = 1 - Math.pow(edgeProx, 5) * (isBlack ? 0.25 : 0.36);

      const cr = clamp01(panelShade * wear * seamShade * (isBlack ? 1 : 1.0));
      const cg = clamp01(panelShade * wear * seamShade * (isBlack ? 1 : 0.99 - smudge * 0.02));
      const cb = clamp01(panelShade * wear * seamShade * (isBlack ? 1.02 : 0.96 - smudge * 0.06));
      return { pos3, uv2: [vxU, vxV] as [number, number], rgb: [cr, cg, cb] as [number, number, number] };
    };

    const pushV = (v: ReturnType<typeof projectVertex>) => {
      pos.push(v.pos3.x, v.pos3.y, v.pos3.z);
      uv.push(v.uv2[0], v.uv2[1]);
      col.push(v.rgb[0], v.rgb[1], v.rgb[2]);
    };

    for (let w = 0; w < nWedges; w++) {
      const c0 = corners[w];
      const c1 = corners[(w + 1) % nWedges];
      const rows: ReturnType<typeof projectVertex>[][] = [];
      for (let r = 0; r <= SUB; r++) {
        const wCenter = 1 - r / SUB;
        const row: ReturnType<typeof projectVertex>[] = [];
        const count = Math.max(1, r);
        for (let c = 0; c <= r; c++) {
          const tEdge = r === 0 ? 0 : c / count;
          row.push(projectVertex(wCenter, c0, c1, tEdge, w));
        }
        rows.push(row);
      }

      for (let r = 0; r < SUB; r++) {
        for (let c = 0; c <= r; c++) {
          pushV(rows[r][c]);
          pushV(rows[r + 1][c]);
          pushV(rows[r + 1][c + 1]);
          if (c < r) {
            pushV(rows[r][c]);
            pushV(rows[r + 1][c + 1]);
            pushV(rows[r][c + 1]);
          }
        }
      }
    }
  };

  // 20 white hexagonal panels
  faces.forEach(([a, b, c], idx) => {
    const center = a.clone().add(b).add(c).divideScalar(3).normalize();
    const corners = [
      new THREE.Vector3().lerpVectors(a, b, 1 / 3),
      new THREE.Vector3().lerpVectors(a, b, 2 / 3),
      new THREE.Vector3().lerpVectors(b, c, 1 / 3),
      new THREE.Vector3().lerpVectors(b, c, 2 / 3),
      new THREE.Vector3().lerpVectors(c, a, 1 / 3),
      new THREE.Vector3().lerpVectors(c, a, 2 / 3),
    ];
    emitPanel(center, corners, false, idx);
  });

  // 12 black pentagonal panels
  rawVerts.forEach((v, idx) => {
    const neighbors = rawVerts.filter((n) => n !== v && isNeighbor(v, n));
    const ref = Math.abs(v.y) < 0.9 ? V3(0, 1, 0) : V3(1, 0, 0);
    const t1 = new THREE.Vector3().crossVectors(ref, v).normalize();
    const t2 = new THREE.Vector3().crossVectors(v, t1).normalize();
    neighbors.sort((p, q) => Math.atan2(p.dot(t2), p.dot(t1)) - Math.atan2(q.dot(t2), q.dot(t1)));
    const corners = neighbors.map((n) => new THREE.Vector3().lerpVectors(v, n, 1 / 3));
    emitPanel(v, corners, true, 100 + idx);
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

function getFootballCache(): FootballCache {
  if (footballCache) return footballCache;
  footballCache = {
    geo: buildFootballGeometry(),
    mat: new THREE.MeshLambertMaterial({
      map: drawFootballAtlas(),
      vertexColors: true,
    }),
  };
  return footballCache;
}

/**
 * Create a slightly worn classic 32-panel black-and-white stitched football (radius 0.11 m).
 * Origin is at the sphere center.
 */
export function makeFootball(): THREE.Group {
  const { geo, mat } = getFootballCache();
  const group = new THREE.Group();
  group.name = 'prop:football';

  const ball = new THREE.Mesh(geo, mat);
  ball.castShadow = true;
  ball.receiveShadow = true;

  group.add(ball);
  return group;
}
