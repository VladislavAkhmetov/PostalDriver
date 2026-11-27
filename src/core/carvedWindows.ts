import type { CanvasTexture } from "three";
import { paint } from "./textures";

const SIZE = 256;

// UV bands: left shutter u=0..0.21 (0..53.76), center u=0.21..0.79 (53.76..202.24), right u=0.79..1 (202.24..256)
const CX = 128;
const L_SHUTTER_X = 3;
const R_SHUTTER_X = 205;
const SHUTTER_W = 48;
const SHUTTER_Y = 74;
const SHUTTER_H = 130;

// Shared window box & T-mullion coordinates (identical across all styles and night glow mask)
const WIN_X = 79;
const WIN_Y = 76;
const WIN_W = 98;
const WIN_H = 126;
const FRAME_T = 5;

const GLASS_X = WIN_X + FRAME_T; // 84
const GLASS_Y = WIN_Y + FRAME_T; // 81
const GLASS_W = WIN_W - FRAME_T * 2; // 88
const GLASS_H = WIN_H - FRAME_T * 2; // 116

const TRANSOM_H = 37;
const MULLION_T = 5;
const LOWER_Y = GLASS_Y + TRANSOM_H + MULLION_T; // 123
const LOWER_H = GLASS_H - TRANSOM_H - MULLION_T; // 74
const PANE_W = (GLASS_W - MULLION_T) / 2; // 41.5
const R_PANE_X = GLASS_X + PANE_W + MULLION_T; // 130.5

const SILL_Y = WIN_Y + WIN_H; // 202
const SILL_H = 11;
const APRON_Y = SILL_Y + SILL_H; // 213

interface PaneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GLASS_PANES: readonly PaneRect[] = [
  { x: GLASS_X, y: GLASS_Y, w: GLASS_W, h: TRANSOM_H },
  { x: GLASS_X, y: LOWER_Y, w: PANE_W, h: LOWER_H },
  { x: R_PANE_X, y: LOWER_Y, w: PANE_W, h: LOWER_H },
];

type Palette = {
  casingMain: string;
  casingLight: string;
  casingDark: string;
  accent: string;
  accentDark: string;
  trim: string;
  trimLight: string;
  shutterFrame: string;
  shutterPanel: string;
  shutterPanelDark: string;
  shadow: string;
};

const PALETTES: readonly Palette[] = [
  // 0: Blue house, milky-white stepped pediment, paneled shutters
  {
    casingMain: "#efeae0",
    casingLight: "#fbf9f4",
    casingDark: "#c7bfb2",
    accent: "#4d7193",
    accentDark: "#324d68",
    trim: "#e4ddd0",
    trimLight: "#ffffff",
    shutterFrame: "#ede8de",
    shutterPanel: "#e4dfd2",
    shutterPanelDark: "#9d9a8f",
    shadow: "rgba(18, 28, 40, 0.36)",
  },
  // 1: Honey log house, turquoise panels with folk floral painting
  {
    casingMain: "#cf8f46",
    casingLight: "#e7b16a",
    casingDark: "#965e23",
    accent: "#2e8b87",
    accentDark: "#1c5e5b",
    trim: "#f0e1c2",
    trimLight: "#df9e3d",
    shutterFrame: "#c6853e",
    shutterPanel: "#2d8985",
    shutterPanelDark: "#1d5d5a",
    shadow: "rgba(38, 22, 10, 0.38)",
  },
  // 2: Dark logs, green & ochre figured kokoshnik, pierced apron
  {
    casingMain: "#2f6b4f",
    casingLight: "#498c6b",
    casingDark: "#1b4431",
    accent: "#d69938",
    accentDark: "#9d6819",
    trim: "#eab85b",
    trimLight: "#f5d487",
    shutterFrame: "#2b6349",
    shutterPanel: "#c98c2e",
    shutterPanelDark: "#8c5c16",
    shadow: "rgba(12, 20, 14, 0.42)",
  },
  // 3: Dark house, aged white carving, strict white shutters
  {
    casingMain: "#d8d2c6",
    casingLight: "#ece7dc",
    casingDark: "#9c9487",
    accent: "#6d675d",
    accentDark: "#45413b",
    trim: "#e5e0d4",
    trimLight: "#f4f0e6",
    shutterFrame: "#dbd5c9",
    shutterPanel: "#cbc4b7",
    shutterPanelDark: "#8f877b",
    shadow: "rgba(16, 15, 13, 0.42)",
  },
];

function normalizeStyle(style: number): number {
  if (!Number.isFinite(style)) return 0;
  return ((Math.trunc(style) % 4) + 4) % 4;
}

function drawBevelRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  light: string,
  dark: string,
  inset = false,
): void {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);

  ctx.fillStyle = inset ? dark : light;
  ctx.fillRect(x, y, w, 1.5);
  ctx.fillRect(x, y, 1.5, h);

  ctx.fillStyle = inset ? light : dark;
  ctx.fillRect(x, y + h - 1.5, w, 1.5);
  ctx.fillRect(x + w - 1.5, y, 1.5, h);
}

function drawCutoutCircle(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCutoutDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number): void {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.moveTo(cx, cy - ry);
  ctx.lineTo(cx + rx, cy);
  ctx.lineTo(cx, cy + ry);
  ctx.lineTo(cx - rx, cy);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawWoodNoise(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: () => number,
  vertical: boolean,
  alpha: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const count = Math.max(6, Math.floor((w * h) / 220));
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = r() > 0.5 ? `rgba(255,255,255,${alpha * 0.65})` : `rgba(0,0,0,${alpha})`;
    if (vertical) {
      const gx = x + r() * w;
      const gy = y + r() * (h - 10);
      ctx.fillRect(gx, gy, 1, 6 + r() * 14);
    } else {
      const gx = x + r() * (w - 10);
      const gy = y + r() * h;
      ctx.fillRect(gx, gy, 6 + r() * 14, 1);
    }
  }
  ctx.restore();
}

function drawGlassAndMullions(ctx: CanvasRenderingContext2D): void {
  // Cold glass base
  const glassGrad = ctx.createLinearGradient(GLASS_X, GLASS_Y, GLASS_X, GLASS_Y + GLASS_H);
  glassGrad.addColorStop(0, "#1c2d3d");
  glassGrad.addColorStop(0.55, "#284157");
  glassGrad.addColorStop(1, "#162432");
  ctx.fillStyle = glassGrad;
  ctx.fillRect(GLASS_X, GLASS_Y, GLASS_W, GLASS_H);

  // Diagonal cool sky reflection sheen across panes
  ctx.save();
  ctx.beginPath();
  ctx.rect(GLASS_X, GLASS_Y, GLASS_W, GLASS_H);
  ctx.clip();
  ctx.fillStyle = "rgba(182, 218, 240, 0.14)";
  ctx.beginPath();
  ctx.moveTo(GLASS_X + 6, GLASS_Y);
  ctx.lineTo(GLASS_X + 38, GLASS_Y);
  ctx.lineTo(GLASS_X + 12, GLASS_Y + GLASS_H);
  ctx.lineTo(GLASS_X - 10, GLASS_Y + GLASS_H);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "rgba(195, 228, 248, 0.09)";
  ctx.beginPath();
  ctx.moveTo(GLASS_X + 48, GLASS_Y);
  ctx.lineTo(GLASS_X + 62, GLASS_Y);
  ctx.lineTo(GLASS_X + 34, GLASS_Y + GLASS_H);
  ctx.lineTo(GLASS_X + 22, GLASS_Y + GLASS_H);
  ctx.closePath();
  ctx.fill();

  // Village lace/cotton curtain inside glass: short gathered valance in transom + parted side drapes below
  // Transom valance
  const valanceH = 15;
  ctx.fillStyle = "rgba(232, 226, 212, 0.72)";
  ctx.beginPath();
  ctx.moveTo(GLASS_X, GLASS_Y);
  ctx.lineTo(GLASS_X + GLASS_W, GLASS_Y);
  ctx.lineTo(GLASS_X + GLASS_W, GLASS_Y + valanceH);
  for (let i = 5; i >= 0; i--) {
    const sx = GLASS_X + (GLASS_W / 6) * i;
    const sw = GLASS_W / 6;
    ctx.quadraticCurveTo(sx + sw * 0.5, GLASS_Y + valanceH + 6, sx, GLASS_Y + valanceH - 1);
  }
  ctx.closePath();
  ctx.fill();

  // Lower parted drapes (left & right outer edges)
  const drawDrape = (side: -1 | 1) => {
    const baseX = side === -1 ? GLASS_X : GLASS_X + GLASS_W;
    ctx.fillStyle = "rgba(230, 223, 208, 0.78)";
    ctx.beginPath();
    ctx.moveTo(baseX, LOWER_Y);
    ctx.lineTo(baseX - side * 26, LOWER_Y);
    ctx.quadraticCurveTo(
      baseX - side * 14,
      LOWER_Y + LOWER_H * 0.45,
      baseX - side * 24,
      LOWER_Y + LOWER_H,
    );
    ctx.lineTo(baseX, LOWER_Y + LOWER_H);
    ctx.closePath();
    ctx.fill();

    // Soft vertical drape folds
    ctx.strokeStyle = "rgba(155, 146, 132, 0.45)";
    ctx.lineWidth = 1.3;
    for (let f = 1; f <= 3; f++) {
      const fx = baseX - side * (f * 5.5);
      ctx.beginPath();
      ctx.moveTo(fx, LOWER_Y + 2);
      ctx.quadraticCurveTo(fx + side * 2, LOWER_Y + LOWER_H * 0.48, fx - side * 1.5, LOWER_Y + LOWER_H - 2);
      ctx.stroke();
    }
  };
  drawDrape(-1);
  drawDrape(1);

  // Subtle shadow cast by frame & mullions onto glass
  ctx.fillStyle = "rgba(9, 16, 24, 0.35)";
  ctx.fillRect(GLASS_X, GLASS_Y, GLASS_W, 3);
  ctx.fillRect(GLASS_X, GLASS_Y, 2.5, GLASS_H);
  ctx.fillRect(GLASS_X + GLASS_W - 2.5, GLASS_Y, 2.5, GLASS_H);
  ctx.fillRect(GLASS_X, LOWER_Y, GLASS_W, 3);
  ctx.restore();

  // Shared cream outer window frame + T-mullion
  const creamBase = "#ebe1cd";
  const creamLight = "#f8f3e6";
  const creamDark = "#aea088";

  // Outer sash box (4 sides around glass)
  drawBevelRect(ctx, WIN_X, WIN_Y, WIN_W, FRAME_T, creamBase, creamLight, creamDark);
  drawBevelRect(ctx, WIN_X, WIN_Y + WIN_H - FRAME_T, WIN_W, FRAME_T, creamBase, creamLight, creamDark);
  drawBevelRect(ctx, WIN_X, WIN_Y, FRAME_T, WIN_H, creamBase, creamLight, creamDark);
  drawBevelRect(ctx, WIN_X + WIN_W - FRAME_T, WIN_Y, FRAME_T, WIN_H, creamBase, creamLight, creamDark);

  // Horizontal transom bar
  drawBevelRect(
    ctx,
    GLASS_X - 1,
    GLASS_Y + TRANSOM_H,
    GLASS_W + 2,
    MULLION_T,
    creamBase,
    creamLight,
    creamDark,
  );
  // Vertical center mullion (lower sashes only -> T-mullion)
  drawBevelRect(
    ctx,
    GLASS_X + PANE_W,
    LOWER_Y - 1,
    MULLION_T,
    LOWER_H + 2,
    creamBase,
    creamLight,
    creamDark,
  );
  // Crisp center meeting seam on lower mullion
  ctx.fillStyle = "rgba(90, 78, 60, 0.45)";
  ctx.fillRect(CX - 0.5, LOWER_Y, 1, LOWER_H);
}

function drawHinges(ctx: CanvasRenderingContext2D, x: number, isLeft: boolean): void {
  const ys = [SHUTTER_Y + 18, SHUTTER_Y + SHUTTER_H - 22];
  for (const hy of ys) {
    const strapW = 19;
    const sx = isLeft ? x + SHUTTER_W - strapW + 1 : x - 1;
    ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
    ctx.fillRect(sx, hy + 1.5, strapW, 5);
    ctx.fillStyle = "#2b2e33";
    ctx.fillRect(sx, hy, strapW, 4.5);
    ctx.fillStyle = "#525861";
    ctx.fillRect(sx, hy, strapW, 1.2);

    // Pintle knuckle at hinge edge
    const kx = isLeft ? x + SHUTTER_W - 1 : x - 2;
    ctx.fillStyle = "#1f2226";
    ctx.fillRect(kx, hy - 2, 3, 8);

    // Rivets
    ctx.fillStyle = "#7a828e";
    ctx.fillRect(sx + 4, hy + 1.5, 1.5, 1.5);
    ctx.fillRect(sx + 11, hy + 1.5, 1.5, 1.5);
  }
}

function drawFolkFlower(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  petalColor: string,
  centerColor: string,
  leafColor: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Symmetrical curved leaves
  ctx.fillStyle = leafColor;
  for (const side of [-1, 1] as const) {
    ctx.beginPath();
    ctx.moveTo(0, 8);
    ctx.quadraticCurveTo(side * 12, 2, side * 14, 10);
    ctx.quadraticCurveTo(side * 6, 13, 0, 10);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(0, -1);
    ctx.quadraticCurveTo(side * 10, -9, side * 12, -2);
    ctx.quadraticCurveTo(side * 5, 2, 0, 1);
    ctx.fill();
  }

  // Stem
  ctx.strokeStyle = leafColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -4);
  ctx.lineTo(0, 14);
  ctx.stroke();

  // Five-petal stylized folk blossom
  ctx.fillStyle = petalColor;
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * 5.2, Math.sin(a) * 5.2 - 5, 3.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = centerColor;
  ctx.beginPath();
  ctx.arc(0, -5, 2.8, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawShutterBase(
  ctx: CanvasRenderingContext2D,
  x: number,
  style: number,
  p: Palette,
  r: () => number,
  isLeft: boolean,
): void {
  // Drop shadow cast slightly behind shutter frame
  ctx.fillStyle = p.shadow;
  ctx.fillRect(x + (isLeft ? -1 : 1.5), SHUTTER_Y + 2, SHUTTER_W, SHUTTER_H);

  drawBevelRect(ctx, x, SHUTTER_Y, SHUTTER_W, SHUTTER_H, p.shutterFrame, p.casingLight, p.casingDark);
  drawWoodNoise(ctx, x, SHUTTER_Y, SHUTTER_W, SHUTTER_H, r, true, 0.08);

  const px = x + 6;
  const pw = SHUTTER_W - 12;

  if (style === 0) {
    // Paneled shutter: upper square panel + lower tall panel in painted wood
    drawBevelRect(ctx, px, SHUTTER_Y + 7, pw, 36, p.shutterPanel, p.accent, p.shutterPanelDark, true);
    drawBevelRect(ctx, px + 4, SHUTTER_Y + 11, pw - 8, 28, p.shutterPanel, p.casingLight, p.shutterPanelDark);

    drawBevelRect(ctx, px, SHUTTER_Y + 49, pw, 73, p.shutterPanel, p.accent, p.shutterPanelDark, true);
    drawBevelRect(ctx, px + 4, SHUTTER_Y + 53, pw - 8, 65, p.shutterPanel, p.casingLight, p.shutterPanelDark);
  } else if (style === 1) {
    // Honey wood frame with tall turquoise painted panel + folk floral painting
    const py = SHUTTER_Y + 7;
    const ph = SHUTTER_H - 14;
    drawBevelRect(ctx, px, py, pw, ph, p.shutterPanel, "#4ab0aa", p.shutterPanelDark, true);

    // Cream decorative border line inside turquoise panel
    ctx.strokeStyle = "rgba(240, 225, 194, 0.72)";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(px + 3, py + 3, pw - 6, ph - 6);

    // Folk floral vine & blossoms
    const mcx = px + pw * 0.5;
    drawFolkFlower(ctx, mcx, py + 28, 0.95, "#e66a4c", "#f3c75c", "#f0e1c2");
    drawFolkFlower(ctx, mcx, py + 62, 1.05, "#f0e1c2", "#d95b43", "#7ecbc4");
    drawFolkFlower(ctx, mcx, py + 94, 0.9, "#eab24a", "#c94c38", "#f0e1c2");

    // Berry dots
    ctx.fillStyle = "#eab24a";
    for (const dy of [12, 45, 78, 108]) {
      ctx.beginPath();
      ctx.arc(mcx - 9, py + dy, 1.6, 0, Math.PI * 2);
      ctx.arc(mcx + 9, py + dy, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (style === 2) {
    // Green frame with ochre recessed panel + carved green diamond rosette
    const py = SHUTTER_Y + 8;
    const ph = SHUTTER_H - 16;
    drawBevelRect(ctx, px, py, pw, ph, p.shutterPanel, p.trimLight, p.shutterPanelDark, true);

    const mcx = px + pw * 0.5;
    const mcy = py + ph * 0.5;
    ctx.fillStyle = p.casingMain;
    ctx.beginPath();
    ctx.moveTo(mcx, mcy - 18);
    ctx.lineTo(mcx + 11, mcy);
    ctx.lineTo(mcx, mcy + 18);
    ctx.lineTo(mcx - 11, mcy);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = p.trimLight;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Small upper & lower green corner bars
    ctx.fillStyle = p.casingDark;
    ctx.fillRect(px + 3, py + 5, pw - 6, 3);
    ctx.fillRect(px + 3, py + ph - 8, pw - 6, 3);
  } else {
    // Style 3: Strict weathered-white planked shutter with crisp horizontal battens
    const py = SHUTTER_Y + 5;
    const ph = SHUTTER_H - 10;
    drawBevelRect(ctx, px - 1, py, pw + 2, ph, p.shutterPanel, p.casingLight, p.shutterPanelDark, true);

    // Vertical tongue-and-groove plank seams
    for (let i = 1; i <= 2; i++) {
      const lx = px + (pw * i) / 3;
      ctx.fillStyle = p.shutterPanelDark;
      ctx.fillRect(lx, py + 1, 1.4, ph - 2);
      ctx.fillStyle = p.casingLight;
      ctx.fillRect(lx + 1.4, py + 1, 1, ph - 2);
    }

    // Strict horizontal battens (top & bottom)
    drawBevelRect(ctx, x + 3, SHUTTER_Y + 17, SHUTTER_W - 6, 8, p.shutterFrame, p.casingLight, p.casingDark);
    drawBevelRect(
      ctx,
      x + 3,
      SHUTTER_Y + SHUTTER_H - 25,
      SHUTTER_W - 6,
      8,
      p.shutterFrame,
      p.casingLight,
      p.casingDark,
    );

    // Subtle aged weathering toward bottom edge
    const ageGrad = ctx.createLinearGradient(0, SHUTTER_Y + SHUTTER_H - 35, 0, SHUTTER_Y + SHUTTER_H);
    ageGrad.addColorStop(0, "rgba(70, 64, 54, 0)");
    ageGrad.addColorStop(1, "rgba(70, 64, 54, 0.24)");
    ctx.fillStyle = ageGrad;
    ctx.fillRect(x, SHUTTER_Y + SHUTTER_H - 35, SHUTTER_W, 35);
  }

  drawHinges(ctx, x, isLeft);
}

function drawCasingsAndSill(
  ctx: CanvasRenderingContext2D,
  style: number,
  p: Palette,
  r: () => number,
): void {
  const sideW = 20;
  const leftX = WIN_X - sideW; // 59
  const rightX = WIN_X + WIN_W; // 177

  // Side casing shadow on inner window recess
  ctx.fillStyle = p.shadow;
  ctx.fillRect(leftX - 2, WIN_Y, sideW + 4, WIN_H);
  ctx.fillRect(rightX - 2, WIN_Y, sideW + 4, WIN_H);

  // Side casings (парные боковины)
  for (const sx of [leftX, rightX]) {
    drawBevelRect(ctx, sx, WIN_Y, sideW, WIN_H, p.casingMain, p.casingLight, p.casingDark);
    drawWoodNoise(ctx, sx, WIN_Y, sideW, WIN_H, r, true, 0.08);

    if (style === 0) {
      // Fluted vertical pilaster + top/bottom carved square corner blocks
      drawBevelRect(ctx, sx + 5, WIN_Y + 20, 10, WIN_H - 40, p.trim, p.casingLight, p.casingDark, true);
      ctx.fillStyle = p.accent;
      ctx.fillRect(sx + 9, WIN_Y + 24, 2, WIN_H - 48);
      for (const by of [WIN_Y + 2, WIN_Y + WIN_H - 18]) {
        drawBevelRect(ctx, sx + 2, by, sideW - 4, 16, p.casingLight, "#ffffff", p.casingDark);
        ctx.fillStyle = p.accent;
        ctx.fillRect(sx + 7, by + 5, 6, 6);
      }
    } else if (style === 1) {
      // Turquoise recessed strip with folk dots + carved ear-scroll at top
      drawBevelRect(ctx, sx + 4, WIN_Y + 10, 12, WIN_H - 20, p.accent, "#4ab0aa", p.accentDark, true);
      ctx.fillStyle = p.trim;
      for (let dy = WIN_Y + 18; dy < WIN_Y + WIN_H - 14; dy += 13) {
        ctx.beginPath();
        ctx.arc(sx + 10, dy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = p.trimLight;
      for (let dy = WIN_Y + 24.5; dy < WIN_Y + WIN_H - 18; dy += 13) {
        ctx.beginPath();
        ctx.arc(sx + 10, dy, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (style === 2) {
      // Green pilaster with ochre vertical molding and diamond bosses
      drawBevelRect(ctx, sx + 5, WIN_Y + 18, 10, WIN_H - 36, p.accent, p.trimLight, p.accentDark);
      ctx.fillStyle = p.casingDark;
      ctx.fillRect(sx + 9, WIN_Y + 22, 2, WIN_H - 44);
      for (const by of [WIN_Y + 9, WIN_Y + WIN_H - 9]) {
        ctx.fillStyle = p.trim;
        ctx.beginPath();
        ctx.moveTo(sx + 10, by - 7);
        ctx.lineTo(sx + 16, by);
        ctx.lineTo(sx + 10, by + 7);
        ctx.lineTo(sx + 4, by);
        ctx.closePath();
        ctx.fill();
      }
    } else {
      // Strict aged-white pilasters with carved vertical fluting & clean block caps
      for (const gx of [sx + 5, sx + 10, sx + 14]) {
        ctx.fillStyle = p.accent;
        ctx.fillRect(gx, WIN_Y + 16, 1.5, WIN_H - 32);
        ctx.fillStyle = p.casingLight;
        ctx.fillRect(gx + 1.5, WIN_Y + 16, 1, WIN_H - 32);
      }
      for (const by of [WIN_Y + 1, WIN_Y + WIN_H - 15]) {
        drawBevelRect(ctx, sx + 1, by, sideW - 2, 14, p.casingLight, "#ffffff", p.casingDark);
      }
    }
  }

  // Sill (подоконник) within central UV strip (x: 56..200)
  const sillX = 56;
  const sillW = 144;
  ctx.fillStyle = p.shadow;
  ctx.fillRect(sillX, SILL_Y + 2, sillW, SILL_H + 1);
  drawBevelRect(ctx, sillX, SILL_Y, sillW, SILL_H, p.casingLight, "#ffffff", p.casingDark);
  drawWoodNoise(ctx, sillX, SILL_Y, sillW, SILL_H, r, false, 0.08);
  ctx.fillStyle = p.casingDark;
  ctx.fillRect(sillX + 2, SILL_Y + SILL_H - 3, sillW - 4, 2);

  // Corbel brackets under sill
  for (const bx of [leftX + 3, rightX + sideW - 15]) {
    drawBevelRect(ctx, bx, APRON_Y, 12, 12, p.casingMain, p.casingLight, p.casingDark);
  }
}

function drawTopAndApron(
  ctx: CanvasRenderingContext2D,
  style: number,
  p: Palette,
  r: () => number,
): void {
  const leftX = 59;
  const rightX = 197;
  const bandW = rightX - leftX; // 138

  if (style === 0) {
    // 0: Milky-white stepped pediment (ступенчатый верх) + stepped corner finials
    ctx.fillStyle = p.shadow;
    ctx.fillRect(56, 54, 144, 24);
    ctx.fillRect(72, 34, 112, 22);
    ctx.fillRect(96, 14, 64, 22);

    // Lower wide cornice with dentils
    drawBevelRect(ctx, 56, 54, 144, 22, p.casingMain, p.casingLight, p.casingDark);
    drawBevelRect(ctx, 64, 59, 128, 12, p.accent, p.accent, p.accentDark, true);
    ctx.fillStyle = p.casingLight;
    for (let dx = 62; dx < 194; dx += 9) {
      ctx.fillRect(dx, 73, 5, 4);
    }

    // Middle stepped tier
    drawBevelRect(ctx, 72, 34, 112, 20, p.casingMain, p.casingLight, p.casingDark);
    drawBevelRect(ctx, 82, 39, 92, 10, p.trim, p.casingLight, p.casingDark);

    // Top central stepped crown + corner turrets
    drawBevelRect(ctx, 96, 14, 64, 20, p.casingLight, "#ffffff", p.casingDark);
    drawBevelRect(ctx, 114, 7, 28, 9, p.casingLight, "#ffffff", p.casingDark);
    ctx.fillStyle = p.accent;
    ctx.beginPath();
    ctx.moveTo(CX, 17);
    ctx.lineTo(CX + 9, 24);
    ctx.lineTo(CX, 31);
    ctx.lineTo(CX - 9, 24);
    ctx.closePath();
    ctx.fill();

    // Small stepped side finials
    drawBevelRect(ctx, 59, 42, 11, 12, p.casingLight, "#ffffff", p.casingDark);
    drawBevelRect(ctx, 186, 42, 11, 12, p.casingLight, "#ffffff", p.casingDark);

    // Modest stepped scalloped apron
    drawBevelRect(ctx, leftX, APRON_Y, bandW, 20, p.casingMain, p.casingLight, p.casingDark);
    drawBevelRect(ctx, leftX + 14, APRON_Y + 4, bandW - 28, 11, p.accent, p.accent, p.accentDark, true);
    for (let dx = leftX + 4; dx <= rightX - 16; dx += 18) {
      drawBevelRect(ctx, dx, APRON_Y + 20, 12, 9, p.casingMain, p.casingLight, p.casingDark);
    }
    drawWoodNoise(ctx, 56, 14, 144, 62, r, false, 0.06);
  } else if (style === 1) {
    // 1: Rounded arched crown with scrolled volute ears + floral turquoise frieze
    // Smooth arch silhouette
    ctx.fillStyle = p.shadow;
    ctx.beginPath();
    ctx.arc(CX, 62, 54, Math.PI, 0);
    ctx.lineTo(198, 78);
    ctx.lineTo(58, 78);
    ctx.closePath();
    ctx.fill();

    // Outer honey-wood arch rim
    ctx.fillStyle = p.casingMain;
    ctx.beginPath();
    ctx.arc(CX, 60, 52, Math.PI, 0);
    ctx.lineTo(197, 76);
    ctx.lineTo(59, 76);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = p.casingLight;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Side scroll ears (волюты)
    for (const sx of [61, 195]) {
      ctx.fillStyle = p.casingMain;
      ctx.beginPath();
      ctx.arc(sx, 62, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = p.casingLight;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = p.accent;
      ctx.beginPath();
      ctx.arc(sx, 62, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Inner turquoise tympanum arch
    ctx.fillStyle = p.accent;
    ctx.beginPath();
    ctx.arc(CX, 62, 43, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = p.accentDark;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Frieze bar below arch
    drawBevelRect(ctx, 58, 60, 140, 16, p.casingMain, p.casingLight, p.casingDark);
    drawBevelRect(ctx, 64, 63, 128, 10, p.accent, "#4ab0aa", p.accentDark, true);

    // Floral painting inside arched tympanum
    drawFolkFlower(ctx, CX, 42, 1.35, "#f0e1c2", "#d95b43", "#7ecbc4");
    drawFolkFlower(ctx, CX - 24, 50, 0.8, "#eab24a", "#c94c38", "#f0e1c2");
    drawFolkFlower(ctx, CX + 24, 50, 0.8, "#eab24a", "#c94c38", "#f0e1c2");

    // Turquoise wavy apron with central painted rosette
    ctx.fillStyle = p.casingMain;
    ctx.beginPath();
    ctx.moveTo(leftX, APRON_Y);
    ctx.lineTo(rightX, APRON_Y);
    ctx.lineTo(rightX, APRON_Y + 20);
    for (let i = 5; i >= 0; i--) {
      const sx = leftX + (bandW / 6) * i;
      const sw = bandW / 6;
      ctx.quadraticCurveTo(sx + sw * 0.5, APRON_Y + 32, sx, APRON_Y + 20);
    }
    ctx.closePath();
    ctx.fill();

    drawBevelRect(ctx, leftX + 8, APRON_Y + 3, bandW - 16, 17, p.accent, "#4ab0aa", p.accentDark, true);
    drawFolkFlower(ctx, CX, APRON_Y + 12, 0.85, "#f0e1c2", "#d95b43", "#eab24a");
    drawWoodNoise(ctx, leftX, 12, bandW, 64, r, false, 0.06);
  } else if (style === 2) {
    // 2: Figured ogee kokoshnik (фигурный кокошник) in green & ochre + pierced carved apron (прорезной фартук)
    const drawKokoshnikPath = (dy: number) => {
      ctx.beginPath();
      ctx.moveTo(56, 76 + dy);
      ctx.lineTo(56, 56 + dy);
      ctx.bezierCurveTo(64, 42 + dy, 92, 48 + dy, 104, 30 + dy);
      ctx.quadraticCurveTo(116, 12 + dy, CX, 6 + dy);
      ctx.quadraticCurveTo(140, 12 + dy, 152, 30 + dy);
      ctx.bezierCurveTo(164, 48 + dy, 192, 42 + dy, 200, 56 + dy);
      ctx.lineTo(200, 76 + dy);
      ctx.closePath();
    };

    ctx.fillStyle = p.shadow;
    drawKokoshnikPath(2.5);
    ctx.fill();

    ctx.fillStyle = p.casingMain;
    drawKokoshnikPath(0);
    ctx.fill();
    ctx.strokeStyle = p.trimLight;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Ochre inner curved crest & sun-wheel medallion
    ctx.fillStyle = p.accent;
    ctx.beginPath();
    ctx.moveTo(74, 62);
    ctx.quadraticCurveTo(100, 48, CX, 22);
    ctx.quadraticCurveTo(156, 48, 182, 62);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = p.accentDark;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Ochre frieze band
    drawBevelRect(ctx, 57, 62, 142, 14, p.casingMain, p.casingLight, p.casingDark);
    drawBevelRect(ctx, 64, 65, 128, 8, p.accent, p.trimLight, p.accentDark);

    // Pierced holes in kokoshnik wings (cut right through to transparent!)
    for (const px of [84, 172]) {
      ctx.fillStyle = p.casingDark;
      ctx.beginPath();
      ctx.arc(px, 53, 5.5, 0, Math.PI * 2);
      ctx.fill();
      drawCutoutCircle(ctx, px, 53, 3.6);
    }
    ctx.fillStyle = p.casingDark;
    ctx.beginPath();
    ctx.arc(CX, 44, 8, 0, Math.PI * 2);
    ctx.fill();
    drawCutoutCircle(ctx, CX, 44, 5);

    // Pierced carved apron (прорезной фартук) with scalloped edge + through-cutout diamonds & drops
    ctx.fillStyle = p.casingMain;
    ctx.beginPath();
    ctx.moveTo(leftX - 2, APRON_Y);
    ctx.lineTo(rightX + 2, APRON_Y);
    ctx.lineTo(rightX + 2, APRON_Y + 26);
    for (let i = 6; i >= 0; i--) {
      const sx = leftX - 2 + ((bandW + 4) / 7) * i;
      const sw = (bandW + 4) / 7;
      ctx.lineTo(sx + sw * 0.5, APRON_Y + 35);
      ctx.lineTo(sx, APRON_Y + 25);
    }
    ctx.closePath();
    ctx.fill();

    // Ochre top apron rail
    drawBevelRect(ctx, leftX, APRON_Y + 2, bandW, 7, p.accent, p.trimLight, p.accentDark);

    // Pierced lace diamond cutouts along apron (with dark thickness rim)
    for (let i = 0; i < 5; i++) {
      const dx = leftX + 16 + i * 26.5;
      const dy = APRON_Y + 19;
      ctx.fillStyle = p.casingDark;
      ctx.beginPath();
      ctx.moveTo(dx, dy - 6.5);
      ctx.lineTo(dx + 6, dy);
      ctx.lineTo(dx, dy + 6.5);
      ctx.lineTo(dx - 6, dy);
      ctx.closePath();
      ctx.fill();
      drawCutoutDiamond(ctx, dx, dy, 4.2, 4.8);
    }
    drawWoodNoise(ctx, 56, 10, 144, 66, r, false, 0.06);
  } else {
    // 3: Steep triangular pitched pediment (треугольный фронтон со шпилем) + aged white fretwork
    // Turned spire finial at apex
    drawBevelRect(ctx, CX - 3, 6, 6, 16, p.casingLight, "#ffffff", p.casingDark);
    ctx.fillStyle = p.casingMain;
    ctx.beginPath();
    ctx.arc(CX, 10, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Drop shadow behind triangular gable
    ctx.fillStyle = p.shadow;
    ctx.beginPath();
    ctx.moveTo(CX, 19);
    ctx.lineTo(201, 61);
    ctx.lineTo(201, 78);
    ctx.lineTo(55, 78);
    ctx.lineTo(55, 61);
    ctx.closePath();
    ctx.fill();

    // Main triangular pediment
    ctx.fillStyle = p.casingMain;
    ctx.beginPath();
    ctx.moveTo(CX, 17);
    ctx.lineTo(200, 58);
    ctx.lineTo(200, 76);
    ctx.lineTo(56, 76);
    ctx.lineTo(56, 58);
    ctx.closePath();
    ctx.fill();

    // Pitched eaves molding
    ctx.strokeStyle = p.casingLight;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(56, 58);
    ctx.lineTo(CX, 17);
    ctx.lineTo(200, 58);
    ctx.stroke();

    // Recessed weathered tympanum triangle
    ctx.fillStyle = p.accentDark;
    ctx.beginPath();
    ctx.moveTo(CX, 27);
    ctx.lineTo(180, 58);
    ctx.lineTo(76, 58);
    ctx.closePath();
    ctx.fill();

    // Fretwork diamond tracery inside dark tympanum
    ctx.strokeStyle = p.casingMain;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(CX, 32);
    ctx.lineTo(CX + 13, 45);
    ctx.lineTo(CX, 56);
    ctx.lineTo(CX - 13, 45);
    ctx.closePath();
    ctx.stroke();

    // Paired sawn scrolls climb from the eaves toward the central diamond.
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(CX, 0);
      ctx.scale(side, 1);
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(47, 56);
      ctx.bezierCurveTo(36, 56, 26, 53, 18, 44);
      ctx.bezierCurveTo(10, 36, 9, 49, 18, 49);
      ctx.bezierCurveTo(24, 49, 18, 43, 16, 46);
      ctx.moveTo(30, 53);
      ctx.quadraticCurveTo(20, 60, 13, 53);
      ctx.stroke();
      ctx.restore();
    }

    // Horizontal entablature lintel
    drawBevelRect(ctx, 57, 58, 142, 18, p.casingMain, p.casingLight, p.casingDark);
    drawBevelRect(ctx, 64, 62, 128, 9, p.accent, p.casingLight, p.accentDark, true);

    // Strict notched geometric apron
    drawBevelRect(ctx, leftX, APRON_Y, bandW, 18, p.casingMain, p.casingLight, p.casingDark);
    for (let dx = leftX + 6; dx <= rightX - 14; dx += 16) {
      drawBevelRect(ctx, dx, APRON_Y + 18, 8, 8, p.casingMain, p.casingLight, p.casingDark);
    }

    // Aged weathering streaks across white woodwork
    drawWoodNoise(ctx, 56, 17, 144, 59, r, false, 0.12);
    const pat = ctx.createLinearGradient(0, 48, 0, 76);
    pat.addColorStop(0, "rgba(75, 68, 58, 0)");
    pat.addColorStop(1, "rgba(75, 68, 58, 0.16)");
    ctx.fillStyle = pat;
    ctx.fillRect(57, 48, 142, 28);
  }
}

export function carvedWindowTexture(style: number): CanvasTexture {
  const s = normalizeStyle(style);
  const p = PALETTES[s];

  return paint(
    SIZE,
    SIZE,
    (ctx, _w, _h, r) => {
      // 1. Open shutters inside u=0..0.21 and u=0.79..1 (transparent above & below window height)
      drawShutterBase(ctx, L_SHUTTER_X, s, p, r, true);
      drawShutterBase(ctx, R_SHUTTER_X, s, p, r, false);

      // 2. Central glass, curtain & shared cream T-mullion
      drawGlassAndMullions(ctx);

      // 3. Carved side casings, sill & distinctive style crown/apron
      drawCasingsAndSill(ctx, s, p, r);
      drawTopAndApron(ctx, s, p, r);
    },
    { seed: 101 + s * 37, repeat: false },
  );
}

export function carvedWindowGlow(): CanvasTexture {
  return paint(
    SIZE,
    SIZE,
    (ctx) => {
      // Night emission mask strictly clipped to the 3 glass panes behind the T-mullion; outer area stays rgba(0,0,0,0)
      for (let i = 0; i < GLASS_PANES.length; i++) {
        const pane = GLASS_PANES[i];
        ctx.save();
        ctx.beginPath();
        ctx.rect(pane.x + 0.5, pane.y + 0.5, pane.w - 1, pane.h - 1);
        ctx.clip();

        const cx = pane.x + pane.w * 0.5;
        const cy = pane.y + pane.h * 0.55;
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(pane.w, pane.h) * 0.72);
        grad.addColorStop(0, "#ffe4a8");
        grad.addColorStop(0.55, "#f7be66");
        grad.addColorStop(1, "#c97d32");
        ctx.fillStyle = grad;
        ctx.fillRect(pane.x, pane.y, pane.w, pane.h);

        // Soft curtain dimming so draped fabric modulates the night glow
        ctx.fillStyle = "rgba(92, 46, 16, 0.36)";
        if (i === 0) {
          ctx.fillRect(pane.x, pane.y, pane.w, 13);
        } else {
          const side = i === 1 ? -1 : 1;
          const baseX = side === -1 ? pane.x : pane.x + pane.w;
          ctx.beginPath();
          ctx.moveTo(baseX, pane.y);
          ctx.lineTo(baseX - side * 24, pane.y);
          ctx.quadraticCurveTo(baseX - side * 12, pane.y + pane.h * 0.45, baseX - side * 22, pane.y + pane.h);
          ctx.lineTo(baseX, pane.y + pane.h);
          ctx.closePath();
          ctx.fill();
        }

        ctx.restore();
      }
    },
    { seed: 901, repeat: false },
  );
}
