import * as THREE from 'three';
import { cellKey, mat } from '../core/geom';
import { clamp, lerp, mulberry32, noise2, pick, rand, smoothstep, type RNG } from '../core/math';
import { paint } from '../core/textures';
import type { Ground } from './Ground';

const START = -145;
const END = 105;
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const color = (hex: string) => new THREE.Color(hex);

// One indexed mesh per plant part. Colours in the prototype describe form (dark roots,
// pale new growth); instance colours describe the light and soil of each patch.
class Shape {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];

  vertex(p: THREE.Vector3, tint: THREE.Color, u = 0, w = 0): number {
    const index = this.positions.length / 3;
    this.positions.push(p.x, p.y, p.z);
    this.colors.push(tint.r, tint.g, tint.b);
    this.uvs.push(u, w);
    return index;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, b, d, c);
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    return geometry;
  }
}

type Ring = { p: THREE.Vector3; radius: number; tint: THREE.Color };

function tube(shape: Shape, rings: Ring[], sides: number, phase: number, ridges = 0.09): void {
  const start = rings[0].p, end = rings[rings.length - 1].p;
  const axis = end.clone().sub(start).normalize();
  const right = new THREE.Vector3().crossVectors(Math.abs(axis.y) > 0.92 ? v(0, 0, 1) : UP, axis).normalize();
  const across = new THREE.Vector3().crossVectors(axis, right);
  const length = start.distanceTo(end);
  const bands = rings.map(({ p, radius, tint }, row) => {
    const w = start.distanceTo(p);
    return Array.from({ length: sides }, (_, col) => {
      const a = col * TAU / sides;
      const groove = Math.sin(col * 6.718 + phase) * 0.75 + Math.sin(col * 2.4 + row * 0.8) * 0.25;
      const size = radius * (1 + groove * ridges);
      const pos = p.clone().addScaledVector(right, Math.cos(a) * size).addScaledVector(across, Math.sin(a) * size);
      return shape.vertex(pos, tint.clone().multiplyScalar(1 + groove * 0.21), col / sides, w / Math.max(length, 0.01));
    });
  });
  for (let row = 1; row < bands.length; row++) {
    for (let col = 0; col < sides; col++) {
      const next = (col + 1) % sides;
      shape.quad(bands[row - 1][col], bands[row - 1][next], bands[row][col], bands[row][next]);
    }
  }
}

// Folded ribbons have two differently lit faces even at a grazing angle.
function ribbon(
  shape: Shape, points: THREE.Vector3[], widths: number[], side: THREE.Vector3, tint: THREE.Color[],
  ridge: number,
): void {
  const rows = points.map((p, i) => {
    const t = i / (points.length - 1);
    const span = widths[i];
    const tangent = points[Math.min(i + 1, points.length - 1)].clone().sub(points[Math.max(0, i - 1)]);
    const fold = new THREE.Vector3().crossVectors(side, tangent).normalize();
    return [
      shape.vertex(p.clone().addScaledVector(side, -span), tint[i], 0, t),
      shape.vertex(p.clone().addScaledVector(fold, span * ridge), tint[i], 0.5, t),
      shape.vertex(p.clone().addScaledVector(side, span), tint[i], 1, t),
    ];
  });
  for (let i = 1; i < rows.length; i++) {
    const [a, b, c] = rows[i - 1], [d, e, f] = rows[i];
    shape.quad(a, b, d, e);
    shape.quad(b, c, e, f);
  }
}

function shoot(shape: Shape, a: THREE.Vector3, b: THREE.Vector3, width: number, base: THREE.Color, tip: THREE.Color): void {
  const axis = b.clone().sub(a);
  const side = v(-axis.z, 0, axis.x).normalize();
  const knee = a.clone().lerp(b, 0.48);
  knee.y += width * 1.9;
  ribbon(shape, [a, knee, b], [width * 0.17, width, 0.002], side, [base, base.clone().lerp(tip, 0.53), tip], 0.22);
}

function pineNeedles(): THREE.CanvasTexture {
  return paint(128, 128, (ctx, _width, _height, random) => {
    const stroke = (x: number, y: number, endX: number, endY: number, width: number, tint: string) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.lineWidth = width;
      ctx.strokeStyle = tint;
      ctx.stroke();
    };
    // Silhouette of a twig with asymmetric fans of needles. Leave holes between the fans.
    stroke(65, 120, 61, 10, 2.9, '#8e876a');
    for (let i = 0; i < 13; i++) {
      const y = 112 - i * 7.3;
      for (const sign of [-1, 1]) {
        const x = 64 + i * 0.1 + sign * rand(random, 0, 2);
        const reach = (8 + 35 * Math.sin((i + 1) * Math.PI / 15)) * rand(random, 0.65, 1.20);
        const endX = x + sign * reach;
        const endY = y - rand(random, 9, 23);
        stroke(x, y, endX, endY, 1.8, '#a4a589');
        for (let j = 1; j <= 9; j++) {
          const t = j / 10;
          const nx = lerp(x, endX, t);
          const ny = lerp(y, endY, t);
          const len = rand(random, 6, 17) * lerp(1, 0.42, t);
          stroke(nx, ny, nx + sign * len * rand(random, 0.55, 1.25), ny - len * 0.6,
            rand(random, 1.25, 2.4), pick(random, ['#aeb8a6', '#ccd3ad', '#e4e6c5', '#9aa59d']));
          stroke(nx, ny, nx + sign * len * 0.87, ny + len * 0.58, 1.5, '#9eab9a');
        }
      }
    }
  }, { seed: 9017, repeat: false });
}

function pine(random: RNG): { bark: THREE.BufferGeometry; crown: THREE.BufferGeometry } {
  const bark = new Shape(), crown = new Shape();
  const root = color('#393231'), lower = color('#634b3a'), upper = color('#b47649'), wood = color('#9c7f61');
  const needle = color('#284c3a'), tip = color('#78995a');
  const leanX = rand(random, -0.29, 0.32), leanZ = rand(random, -0.39, 0.27);
  const trunkAt = (y: number) => v(leanX * (y / 13) ** 1.3 + Math.sin(y * 0.37) * 0.085, y, leanZ * (y / 13));
  const trunkRings = [-0.29, 0.07, 0.42, 1.1, 2.1, 3.1, 4.4, 5.8, 7.5, 8.9, 10.4, 11.8, 13.1, 13.7];
  tube(bark, trunkRings.map(y => ({
    p: y < 0 ? v(0, y, 0) : trunkAt(y),
    radius: y < 0.42 ? lerp(0.34, 0.21, smoothstep(-0.29, 0.42, y)) : lerp(0.205, 0.006, y / 13.7),
    tint: root.clone().lerp(lower, smoothstep(0, 2.9, y)).lerp(upper, smoothstep(3.1, 10, y))
      .multiplyScalar(rand(random, 0.79, 1.11)),
  })), 11, random() * TAU, 0.17);

  for (let i = 0; i < 5; i++) {
    const a = (i / 5 + random() * 0.12) * TAU;
    const reach = rand(random, 0.36, 0.68);
    tube(bark, [
      { p: v(0, 0.19, 0), radius: 0.126, tint: lower },
      { p: v(Math.cos(a) * reach * 0.5, 0.046, Math.sin(a) * reach * 0.5), radius: 0.078, tint: root },
      { p: v(Math.cos(a) * reach, -0.1, Math.sin(a) * reach), radius: 0.006, tint: root },
    ], 5, a);
  }

  for (let i = 0; i < 7; i++) {
    const y = 1.55 + i * 0.68 + random() * 0.39;
    const a = i * 2.4 + random();
    const reach = rand(random, 0.32, 0.92);
    const start = trunkAt(y);
    const knee = start.clone().add(v(Math.cos(a) * reach * 0.55, rand(random, -0.09, 0.13), Math.sin(a) * reach * 0.55));
    const end = start.clone().add(v(Math.cos(a) * reach, rand(random, 0.06, 0.31), Math.sin(a) * reach));
    tube(bark, [
      { p: start, radius: rand(random, 0.047, 0.080), tint: lower },
      { p: knee, radius: 0.035, tint: root },
      { p: end, radius: 0.008, tint: wood },
    ], 5, a);
    if (i % 2 === 0) {
      tube(bark, [
        { p: knee, radius: 0.025, tint: lower },
        { p: knee.clone().add(v(Math.cos(a + 0.9) * 0.32, 0.29, Math.sin(a + 0.9) * 0.32)), radius: 0.002, tint: wood },
      ], 4, a);
    }
  }

  // The crown is carried by separate crooked boughs with sprays at their tips.
  for (let i = 0; i < 17; i++) {
    const y = 6.8 + i * 0.37 + rand(random, -0.36, 0.39);
    const angle = i * 2.399 + rand(random, -0.35, 0.35);
    const reach = rand(random, 2.0, 3.65) * lerp(1, 0.32, smoothstep(9, 13.4, y));
    const along = v(Math.cos(angle), 0, Math.sin(angle));
    const start = trunkAt(y);
    const knee = start.clone().addScaledVector(along, reach * 0.51);
    const end = start.clone().addScaledVector(along, reach);
    knee.y += rand(random, -0.34, 0.12);
    end.y += rand(random, 0.22, 1.04);
    tube(bark, [
      { p: start, radius: rand(random, 0.073, 0.112), tint: upper },
      { p: knee, radius: 0.043, tint: lower },
      { p: end, radius: 0.007, tint: wood },
    ], 5, angle);
    for (let j = 0; j < 6; j++) {
      const a = angle + rand(random, -0.18, 0.18) + (j % 2 ? -1 : 1) * rand(random, 0.27, 1.46);
      const low = j < 4 ? knee.clone().lerp(end, 0.14 + j * 0.17) : end.clone().lerp(knee, (j - 4) * 0.41);
      const lean = rand(random, 0.71, 1.57);
      const high = low.clone().add(v(Math.cos(a) * lean, rand(random, -0.32, 0.81), Math.sin(a) * lean));
      const side = v(-Math.sin(a), rand(random, -0.92, 0.86), Math.cos(a)).normalize();
      const mid = low.clone().lerp(high, 0.50);
      mid.y += rand(random, 0.14, 0.49);
      const green = tip.clone().lerp(needle, rand(random, 0.04, 0.79));
      const width = rand(random, 0.44, 0.83);
      ribbon(crown, [low, mid, high], [width * 0.62, width, width * 0.57], side, [needle, green, green], 0.22);
    }
  }
  return { bark: bark.build(), crown: crown.build() };
}

function grass(random: RNG, dry: boolean): THREE.BufferGeometry {
  const shape = new Shape();
  const base = color(dry ? '#625734' : '#414b2a');
  const tips = (dry ? ['#dacc80', '#bc9d55', '#c6bf6f'] : ['#aabb66', '#7a954e', '#bbc471']).map(color);
  for (let i = 0; i < 11; i++) {
    const a = i * 2.4 + random() * 0.8;
    const size = rand(random, 0.33, 1);
    const root = v(Math.cos(a) * rand(random, 0.01, 0.14), -0.035, Math.sin(a) * rand(random, 0.01, 0.14));
    const bend = v(Math.cos(a), 0, Math.sin(a)).multiplyScalar(rand(random, 0.12, 0.49));
    const width = rand(random, 0.018, 0.042);
    const tip = pick(random, tips);
    ribbon(shape, [
      root, root.clone().addScaledVector(bend, 0.13).add(v(0, size * 0.46, 0)),
      root.clone().addScaledVector(bend, 0.55).add(v(0, size * 0.86, 0)),
      root.clone().add(bend).add(v(0, size, 0)),
    ], [width * 0.61, width, width * 0.62, 0.001], v(-Math.sin(a), 0, Math.cos(a)),
    [base, base.clone().lerp(tip, 0.56), tip, tip], 0.31);
    if (dry && i % 3 === 0) {
      const seed = root.clone().add(bend).add(v(0, size, 0));
      for (let j = 0; j < 5; j++) {
        const a = j * 2.4;
        const p = seed.clone().add(v(0, j * 0.029 - 0.08, 0));
        shoot(shape, p, p.clone().add(v(Math.cos(a) * 0.027, 0.059, Math.sin(a) * 0.027)), 0.011, base, tip);
      }
    }
  }
  return shape.build();
}

function fireweed(random: RNG): THREE.BufferGeometry {
  const shape = new Shape();
  const stem = color('#6d5b3d'), leaf = color('#526735'), leafTip = color('#a2b763');
  const petal = color('#b03978'), rose = color('#ec80b6'), pollen = color('#ffbcce');
  for (let i = 0; i < 3; i++) {
    const a = i * 2.4;
    const h = rand(random, 0.69, 1.19);
    const lean = rand(random, 0.055, 0.16);
    const stemAt = (t: number) => v(Math.cos(a) * (0.06 + lean * t ** 2), t * h, Math.sin(a) * (0.06 + lean * t ** 2));
    const sections = [-0.03, 0.42, 0.72, 1];
    tube(shape, sections.map(t => ({ p: stemAt(t), radius: lerp(0.014, 0.004, t), tint: stem })), 5, a);
    for (let j = 0; j < 10; j++) {
      const t = 0.13 + j * 0.058;
      const angle = a + j * 2.4;
      const reach = rand(random, 0.085, 0.19) * (1.18 - t * 0.65);
      const root = stemAt(t);
      shoot(shape, root, root.clone().add(v(Math.cos(angle) * reach, 0.055, Math.sin(angle) * reach)), 0.021, leaf, leafTip);
    }
    for (let j = 0; j < 10; j++) {
      const t = 0.67 + j * 0.034;
      const angle = a + j * 2.399;
      const bloom = 1 - smoothstep(0.82, 1.02, t) * 0.68;
      const size = rand(random, 0.041, 0.065) * bloom;
      const outward = v(Math.cos(angle), 0, Math.sin(angle));
      const side = v(-outward.z, 0, outward.x);
      const root = stemAt(t);
      const centre = root.clone().addScaledVector(outward, size * 0.72);
      shoot(shape, root, centre, 0.012 * bloom, stem, petal);
      for (const x of [-1, 1]) for (const y of [-1, 1]) {
        const end = centre.clone().addScaledVector(side, x * size * 0.74)
          .addScaledVector(outward, size * 0.42).add(v(0, y * size * 0.88, 0));
        const mid = centre.clone().lerp(end, 0.6).addScaledVector(outward, size * 0.19);
        ribbon(shape, [centre, mid, end], [size * 0.09, size * 0.42, size * 0.10], side,
          [petal, rose.clone().lerp(petal, rand(random, 0, 0.57)), rose], 0.14);
      }
      if (j < 6) shoot(shape, centre, centre.clone().addScaledVector(outward, size * 0.6).add(v(0, size * 0.28, 0)),
        0.008, petal, pollen);
    }
  }
  return shape.build();
}

function reeds(random: RNG): THREE.BufferGeometry {
  const shape = new Shape();
  const root = color('#45452d'), green = color('#849a43'), gold = color('#bba65c'), head = color('#6a3b27');
  for (let i = 0; i < 7; i++) {
    const a = i * 2.399;
    const start = v(Math.cos(a) * 0.12, -0.23, Math.sin(a) * 0.12);
    const end = start.clone().add(v(Math.cos(a) * 0.22, rand(random, 1.31, 2.11), Math.sin(a) * 0.22));
    const knee = start.clone().lerp(end, 0.51);
    tube(shape, [{ p: start, radius: 0.019, tint: root }, { p: knee, radius: 0.012, tint: green },
      { p: end, radius: 0.005, tint: gold }], 5, a);
    if (i % 2 === 0) {
      const y = end.y;
      tube(shape, [
        { p: v(end.x, y - 0.22, end.z), radius: 0.015, tint: root },
        { p: v(end.x, y - 0.18, end.z), radius: 0.038, tint: head },
        { p: v(end.x, y - 0.04, end.z), radius: 0.035, tint: head.clone().lerp(gold, 0.22) },
        { p: v(end.x, y - 0.01, end.z), radius: 0.012, tint: head },
      ], 7, a);
    }
    for (let j = 0; j < 4; j++) {
      const angle = a + j * 2.0;
      const from = start.clone().lerp(end, 0.13 + j * 0.13);
      const to = from.clone().add(v(Math.cos(angle) * 0.44, rand(random, 0.32, 0.62), Math.sin(angle) * 0.44));
      const bend = from.clone().lerp(to, 0.54).add(v(0, 0.23, 0));
      ribbon(shape, [from, bend, to], [0.021, 0.041, 0.001], v(-Math.sin(angle), 0, Math.cos(angle)),
        [root, green, rand(random, 0, 1) < 0.3 ? gold : green], 0.38);
    }
  }
  return shape.build();
}

interface Instance { matrix: THREE.Matrix4; tint: THREE.Color }
type Tree = { point: THREE.Vector3; height: number; width: number };
type Wind = { time: { value: number }; rain: { value: number }; sun: { value: number } };

function pineBark(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96 });
  material.onBeforeCompile = shader => {
    const varying = 'varying vec3 vPineBark;\n';
    shader.vertexShader = varying + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
      #include <begin_vertex>
      vPineBark = position;
    `);
    shader.fragmentShader = varying + shader.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      vec3 p = vPineBark;
      float angle = atan(p.z, p.x + 0.00001);
      float furrow = sin(angle * 22.0 + sin(p.y * 2.1 + angle * 4.0) * 0.74);
      float plate = sin(p.y * 17.0 + sin(angle * 9.0) * 3.0);
      float crack = smoothstep(0.66, 0.98, furrow) * (0.44 + 0.56 * smoothstep(-0.76, 0.38, plate));
      float grain = (sin(p.y * 33.0 + angle * 35.0) * sin(p.y * 12.0 - angle * 41.0)) * 0.095;
      float detail = 1.0 - smoothstep(13.0, 32.0, length(vViewPosition));
      diffuseColor.rgb *= 1.0 + (grain + 0.09 - crack * 0.36) * detail;
    `);
  };
  return material;
}

function vegetation(wind: Wind, strength: number, root: number, transmission: number, map?: THREE.Texture): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.93, side: THREE.DoubleSide,
    ...(map ? { map, alphaTest: 0.30 } : {}),
  });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { riverTime: wind.time, riverRain: wind.rain, riverSun: wind.sun });
    shader.vertexShader = 'uniform float riverTime; uniform float riverRain;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
      #include <begin_vertex>
      vec3 origin = (modelMatrix * instanceMatrix[3]).xyz;
      vec2 direction = vec2(0.86, -0.51);
      float phase = dot(origin.xz, vec2(0.19, 0.13));
      float gust = sin(1.45 * riverTime + phase) + 0.35 * sin(3.1 * riverTime - phase * 1.7);
      float sway = max(position.y - ${root.toFixed(2)}, 0.0);
      vec2 bend = direction * sway * sway * gust * ${strength.toFixed(4)} * (1.0 + 1.25 * riverRain);
      transformed.x += dot(normalize(instanceMatrix[0].xz), bend);
      transformed.z += dot(normalize(instanceMatrix[2].xz), bend);
    `);
    shader.fragmentShader = 'uniform float riverSun;\n' + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
      float edge = 1.0 - abs(dot(normal, normalize(vViewPosition)));
      outgoingLight += diffuseColor.rgb * vec3(1.0, 0.88, 0.57) *
        (0.36 + 0.64 * edge * edge) * riverSun * ${transmission.toFixed(2)};
      #include <opaque_fragment>
    `);
  };
  material.customProgramCacheKey = () => `river-plants-${strength}-${root}-${transmission}`;
  return material;
}

function addInstances(group: THREE.Group, name: string, geometry: THREE.BufferGeometry,
  material: THREE.Material, instances: Instance[], sway = 0): void {
  const cells = new Map<string, Instance[]>();
  const p = new THREE.Vector3();
  for (const instance of instances) {
    p.setFromMatrixPosition(instance.matrix);
    const key = cellKey(p.x, p.z, 62);
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = []);
    cell.push(instance);
  }
  for (const [key, cell] of cells) {
    const mesh = new THREE.InstancedMesh(geometry, material, cell.length);
    cell.forEach(({ matrix, tint }, i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, tint);
    });
    mesh.computeBoundingSphere();
    if (mesh.boundingSphere) mesh.boundingSphere.radius += sway;
    mesh.name = `${name}:${key}`;
    group.add(mesh);
  }
}

function surfaceY(ground: Ground, x: number, z: number, hit: ReturnType<Ground['nearestRoad']>): number {
  const land = ground.terrainAt(x, z);
  if (!hit) return land;
  const road = hit.sample.road, zone = road.zoneAt(hit.s);
  const half = zone.width / 2, margin = Math.abs(hit.lat) - half;
  if (zone.surface === 'wood' || margin < 0 || margin >= 2.6) return land;
  const f = road.frame(hit.s), edge = Math.sign(hit.lat) * half, bank = edge + Math.sign(edge) * 2.6;
  const y = f.y + road.detail(hit.s, edge, zone) + (road === ground.main ? 0.03 : 0.015);
  const outer = ground.terrainAt(f.x + f.rx * bank, f.z + f.rz * bank) - 0.04;
  return Math.max(land, lerp(y, outer, margin / 2.6));
}

function roadClear(hit: ReturnType<Ground['nearestRoad']>, margin: number): boolean {
  if (!hit) return true;
  const zone = hit.sample.road.zoneAt(hit.s);
  return Math.abs(hit.lat) >= zone.width / 2 + margin + (zone.surface === 'wood' ? 0.65 : 0);
}

// Four canopy slices cast soft shadows along the current sun direction. The receiver uses
// the same rows and triangles as the road, so the shadow follows its ruts and never lifts off.
function dapple(group: THREE.Group, ground: Ground, trees: Tree[], ray: { value: THREE.Vector2 }): THREE.MeshBasicMaterial {
  const road = ground.main, bridge = ground.marks.bridge;
  const finish = -42;
  const size = 256;
  const approach = road.frame(bridge + START);
  const opening = road.frame(bridge + finish);
  const minX = Math.min(approach.x, opening.x) - 43, minZ = opening.z - 72;
  const spanX = Math.abs(approach.x - opening.x) + 91, spanZ = approach.z - opening.z + 96;
  const data = new Uint8Array(size * size * 4);
  trees.forEach(({ point, height, width }, i) => {
    for (let band = 0; band < 4; band++) {
      const rise = ground.waterY + 9 + band * 3 - point.y;
      const t = rise / height;
      if (t < 0.42 || t > 1.02) continue;
      const radius = width * 3 * (1 - smoothstep(0.64, 1.12, t) * 0.68);
      for (let cluster = 0; cluster < 5; cluster++) {
        const angle = i * 2.4 + cluster * 2.17;
        const cx = point.x + Math.sin(angle) * radius * 0.76;
        const cz = point.z + Math.cos(angle) * radius * 0.76;
        const extent = radius * (cluster === 0 ? 0.97 : 0.69);
        const x0 = Math.max(0, Math.floor((cx - extent - minX) / spanX * size));
        const x1 = Math.min(size - 1, Math.ceil((cx + extent - minX) / spanX * size));
        const z0 = Math.max(0, Math.floor((cz - extent - minZ) / spanZ * size));
        const z1 = Math.min(size - 1, Math.ceil((cz + extent - minZ) / spanZ * size));
        for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
          const wx = minX + (x + 0.5) / size * spanX, wz = minZ + (z + 0.5) / size * spanZ;
          const dist = Math.hypot(wx - cx, wz - cz) / extent;
          const needles = noise2(wx * 1.87, wz * 1.66, 147);
          const cover = (1 - smoothstep(0.32, 1.0, dist)) * (0.49 + 0.51 * needles);
          const index = (z * size + x) * 4 + band;
          data[index] = Math.max(data[index], Math.round(255 * cover));
        }
      }
    }
  });
  const map = new THREE.DataTexture(data, size, size);
  map.minFilter = THREE.LinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const canopyBox = { value: new THREE.Vector4(minX, minZ, 1 / spanX, 1 / spanZ) };
  const level = { value: ground.waterY + 9 };
  const shape = new Shape(), white = color('#ffffff');
  let last: number[] | undefined;
  for (let s = 0; s < bridge + finish + 2;) {
    const zone = road.zoneAt(s);
    if (s >= bridge + START - 2) {
      const f = road.frame(s);
      const row = Array.from({ length: 21 }, (_, i) => {
        const lat = (i / 10 - 1) * zone.width / 2;
        return shape.vertex(v(f.x + f.rx * lat, f.y + road.detail(s, lat, zone) + 0.03, f.z + f.rz * lat),
          white, i / 20, (s - bridge - START) / (finish - START));
      });
      if (last) for (let i = 0; i < 20; i++) shape.quad(last[i], last[i + 1], row[i], row[i + 1]);
      last = row;
    }
    s += zone.surface === 'dirt' || zone.surface === 'mud' ? 1 : 2;
  }
  const material = new THREE.MeshBasicMaterial({
    color: '#26333b', transparent: true, depthWrite: false, polygonOffset: true,
    polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { riverCanopy: { value: map }, riverCanopyBox: canopyBox, riverLevel: level, riverRay: ray });
    const varying = 'varying vec3 vRiverSurface; varying float vRiverProgress;\n';
    shader.vertexShader = varying + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
      #include <begin_vertex>
      vRiverSurface = (modelMatrix * vec4(transformed, 1.0)).xyz;
      vRiverProgress = uv.y;
    `);
    shader.fragmentShader = varying + /* glsl */ `
      uniform sampler2D riverCanopy;
      uniform vec4 riverCanopyBox;
      uniform float riverLevel;
      uniform vec2 riverRay;
      vec4 riverCover(float rise) {
        vec2 p = vRiverSurface.xz + riverRay * (riverLevel + rise - vRiverSurface.y);
        vec2 st = (p - riverCanopyBox.xy) * riverCanopyBox.zw;
        return texture2D(riverCanopy, st);
      }
    ` + shader.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      float cover = max(max(riverCover(0.0).r, riverCover(3.0).g), max(riverCover(6.0).b, riverCover(9.0).a));
      float fade = smoothstep(0.0, 0.10, vRiverProgress) * (1.0 - smoothstep(0.84, 1.0, vRiverProgress));
      diffuseColor.a *= 0.63 * smoothstep(0.12, 0.76, cover) * fade;
    `);
  };
  const mesh = new THREE.Mesh(shape.build(), material);
  mesh.name = 'Serebryanka: pine shadows on the mud';
  group.add(mesh);
  return material;
}

function skiff(shape: Shape, at: THREE.Vector3, heading: number, ground: Ground): void {
  const place = (x: number, y: number, z: number) => v(
    at.x + x * Math.cos(heading) + z * Math.sin(heading), at.y + y, at.z - x * Math.sin(heading) + z * Math.cos(heading));
  const stations = [-2.0, -1.66, -1.15, -0.5, 0.24, 1.0, 1.57, 1.90];
  const beam = [0.41, 0.59, 0.71, 0.76, 0.74, 0.57, 0.30, 0.045];
  const wood = ['#635d4d', '#817968', '#998b74', '#726d5c', '#a59a7f'].map(color);
  for (const side of [-1, 1]) {
    for (let j = 0; j < 5; j++) {
      const row = stations.map((z, i) => {
        const section = (t: number, seam: number) => {
          const ends = Math.abs(z) / 2;
          const width = lerp(beam[i], 0.042, t ** 1.44);
          const y = 0.08 + ends ** 3 * 0.12 + Math.sin(t * 1.43) * (0.45 - ends * 0.16);
          const p = place(side * (width + seam), y, z);
          return shape.vertex(p, wood[j].clone().multiplyScalar(0.82 + 0.31 * noise2(i, j + side, 62)));
        };
        return [section(j / 5, 0.012), section((j + 1) / 5, 0)];
      });
      for (let i = 1; i < row.length; i++) shape.quad(row[i - 1][0], row[i - 1][1], row[i][0], row[i][1]);
    }
  }
  const iron = color('#4e4d44');
  const transom = [place(-0.42, 0.17, -2), place(0.42, 0.17, -2), place(-0.04, 0.49, -2), place(0.04, 0.49, -2)]
    .map(p => shape.vertex(p, wood[1]));
  shape.quad(transom[0], transom[1], transom[2], transom[3]);
  tube(shape, stations.map((z, i) => ({
    p: place(0, 0.55 - Math.abs(z) * 0.043, z), radius: i === 0 || i === stations.length - 1 ? 0.012 : 0.047, tint: wood[4],
  })), 6, 1);
  const peg = place(0.98, 0, 2.08);
  peg.y = ground.terrainAt(peg.x, peg.z);
  const knot = peg.clone().add(v(0.08, 0.39, 0.06));
  tube(shape, [{ p: peg.clone().add(v(0, -0.10, 0)), radius: 0.075, tint: wood[0] },
    { p: knot.clone().add(v(0.01, 0.11, 0.01)), radius: 0.044, tint: wood[4] }], 6, 2);
  tube(shape, [{ p: place(0.11, 0.24, 1.72), radius: 0.014, tint: iron },
    { p: place(0.49, 0.16, 1.88), radius: 0.014, tint: iron }, { p: knot, radius: 0.015, tint: iron }], 5, 3);
}

function riverGauge(shape: Shape, base: THREE.Vector3, yaw: number): void {
  const oldWood = color('#584a36'), silver = color('#d6ccb2'), oxide = color('#79362b');
  const right = v(Math.cos(yaw), 0, -Math.sin(yaw));
  const face = v(Math.sin(yaw), 0, Math.cos(yaw));
  const at = (x: number, y: number, z: number) => base.clone().addScaledVector(right, x).addScaledVector(face, z).add(v(0, y, 0));
  tube(shape, [{ p: at(0, -0.22, 0), radius: 0.101, tint: oldWood },
    { p: at(0.038, 1.48, -0.04), radius: 0.071, tint: oldWood }], 7, 3);
  const board = (x0: number, x1: number, y0: number, y1: number, depth: number, tint: THREE.Color) => {
    const a = shape.vertex(at(x0, y0, depth), tint), b = shape.vertex(at(x1, y0, depth), tint);
    const c = shape.vertex(at(x0 + 0.024, y1, depth - 0.022), tint), d = shape.vertex(at(x1 + 0.024, y1, depth - 0.022), tint);
    shape.quad(a, b, c, d);
  };
  board(-0.094, 0.106, 0.20, 1.43, 0.104, silver);
  for (let i = 0; i < 11; i++) {
    const y = 0.27 + i * 0.098;
    const shift = (y - 0.2) * 0.02;
    board(-0.083 + shift, (i % 5 === 0 ? 0.093 : 0.018) + shift, y, y + 0.023, 0.108 - (y - 0.2) * 0.018, oxide);
  }
}

export class RiverScenery {
  private readonly group = new THREE.Group();
  private readonly wind: Wind = { time: { value: 0 }, rain: { value: 0 }, sun: { value: 0.85 } };
  private readonly midges: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly flight: { point: THREE.Vector3; phase: number; radius: number }[] = [];
  private readonly shade: THREE.MeshBasicMaterial;
  private readonly sunDirection = new THREE.Vector3();
  private readonly shadowRay = { value: new THREE.Vector2(1.1, -1.8) };
  private sun?: THREE.DirectionalLight;

  constructor(private readonly scene: THREE.Scene, private readonly ground: Ground) {
    this.group.name = 'Serebryanka: pines and river verge';
    const random = mulberry32(594081);
    this.shade = dapple(this.group, ground, this.buildPines(random), this.shadowRay);
    this.buildVerge(random);
    this.buildBank(random);
    this.midges = this.buildMidges(random);
    scene.add(this.group);
    this.update(0, 0);
  }

  private at(ds: number, lat: number): THREE.Vector3 {
    const f = this.ground.main.frame(this.ground.marks.bridge + ds);
    const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
    return v(x, this.ground.terrainAt(x, z), z);
  }

  private buildPines(random: RNG): Tree[] {
    const trees: Tree[] = [];
    const variants: Instance[][] = [[], [], []];
    const greens = ['#d3dacb', '#dce2c5', '#a1b8ad', '#b6c6be', '#eed9b9'].map(color);
    const place = (s: number, lat: number, height: number) => {
      if (s < START || s > END) return;
      const point = this.at(s, lat);
      if (!roadClear(this.ground.nearestRoad(point.x, point.z, 12), 2.1) || point.y < this.ground.waterY + 0.68) return;
      if (trees.some(tree => tree.point.distanceToSquared(point) < 3.3 ** 2)) return;
      const yaw = random() * TAU;
      const width = rand(random, 0.69, 1.13);
      const scale = height / 13.7;
      trees.push({ point, height, width: width * scale });
      pick(random, variants).push({
        matrix: mat(point.x, point.y, point.z, 0, yaw, 0, width * scale, scale, width * scale),
        tint: pick(random, greens),
      });
    };

    // Close trunks on alternating sides, then a dark mass just behind the sunlit right verge.
    for (const [s, lat, h] of [
      [-141, -6.6, 16], [-132, 5.4, 14.8], [-123, -5.1, 16.6], [-118, 16.0, 17.2],
      [-109, -5.8, 13.6], [-106, 5.8, 15.8], [-98, 7.6, 17.5], [-95, -5.35, 14.9],
      [-83, 5.1, 14.6], [-78, -6.4, 15.5], [-70, 10, 17.2], [-62, -7.6, 16.3],
      [-53, -12, 13.8], [-31, -20, 12.1], [41, -7.6, 15], [55, 13.8, 15.9],
      [68, -5.7, 16.1], [85, 7.8, 14.2], [100, -6.3, 14.8],
    ]) place(s, lat, h);
    for (const [s, lat, spread, across, count] of [
      [-131, -16, 13, 13, 11], [-118, 16, 21, 12, 13], [-97, -19, 18, 13, 11],
      [-82, 19, 15, 9, 14], [-61, -21, 14, 12, 10], [-29, -36, 13, 13, 6],
      [37, -27, 12, 15, 7], [64, -14, 17, 13, 12], [78, 18, 18, 13, 13],
      [28, 66, 6, 13, 6], [43, 92, 8, 15, 7], [45, -76, 8, 16, 8],
    ]) {
      for (let j = 0; j < count; j++) {
        const a = rand(random, 0, TAU), radius = Math.sqrt(random());
        place(s + Math.cos(a) * spread * radius, lat + Math.sin(a) * across * radius, rand(random, 10.7, 17.3));
      }
    }
    const bark = pineBark();
    const needles = vegetation(this.wind, 0.005, 6.2, 0.18, pineNeedles());
    variants.forEach((instances, i) => {
      const geo = pine(random);
      addInstances(this.group, `Serebryanka pine trunks ${i + 1}`, geo.bark, bark, instances);
      addInstances(this.group, `Serebryanka pine sprays ${i + 1}`, geo.crown, needles, instances, 0.85);
    });
    return trees;
  }

  private buildVerge(random: RNG): void {
    const grassAt: Instance[] = [], dryAt: Instance[] = [], flowersAt: Instance[] = [];
    const patch = (ds: number, lat: number, length: number, width: number, count: number, warm: boolean, flowers = false) => {
      const target = flowers ? flowersAt : warm ? dryAt : grassAt;
      for (let i = 0; i < count; i++) {
        const a = random() * TAU, r = Math.sqrt(random());
        const s = ds + Math.cos(a) * length * r;
        if (s < START || s > END || Math.abs(s) < 19) continue;
        const point = this.at(s, lat + Math.sin(a) * width * r);
        const hit = this.ground.nearestRoad(point.x, point.z, 12);
        if (!roadClear(hit, 0.94)) continue;
        point.y = surfaceY(this.ground, point.x, point.z, hit);
        if (point.y - this.ground.waterY < 0.46) continue;
        const size = flowers ? rand(random, 0.75, 1.34) : rand(random, 0.32, 0.95);
        const tint = warm ? color('#fff5ce') : color('#d4e1c3');
        target.push({
          matrix: mat(point.x, point.y - 0.025, point.z, 0, a, 0, size, size, size),
          tint: tint.multiplyScalar(rand(random, 0.66, 1.12)),
        });
      }
    };
    for (const [s, lat, length, width, count] of [
      [-137, -4.6, 8, 1.4, 62], [-121, -4.9, 6, 1.9, 51], [-116, 4.1, 7, 1.7, 44],
      [-104, -4.7, 9, 1.7, 61], [-91, 5.0, 9, 2.1, 45], [-81, -5.0, 9, 2.6, 50],
      [-66, 8.7, 11, 3.8, 83], [-54, -4.8, 10, 2.3, 60], [-27, -5.6, 10, 1.7, 69],
      [29, -5.7, 9, 2, 62], [50, 5.1, 13, 3.0, 73], [74, -4.9, 9, 2.2, 66], [98, 5.8, 10, 3.2, 70],
    ]) patch(s, lat, length, width, count, false);
    for (const [s, lat, length, width, count] of [
      [-127, 4.5, 8, 1.4, 35], [-112, -3.85, 6, 1.0, 63], [-94, 4.9, 7, 1.4, 61],
      [-70, 4.65, 9, 1.8, 89], [-51, 5.7, 11, 2.6, 128], [-37, 4.8, 8, 1.9, 111],
      [-28, 8.2, 7, 2.6, 64], [25, 6.2, 7, 2.2, 66], [35, -3.85, 8, 1.4, 65],
      [58, -5.7, 8, 2.0, 50], [90, 4.1, 8, 1.65, 49],
    ]) patch(s, lat, length, width, count, true);
    for (const [s, lat, length, width, count] of [
      [-112, -4.35, 3.8, 0.9, 14], [-94, 5.3, 4.4, 1.32, 19], [-57, 5.7, 5.5, 1.4, 21],
      [-46, 4.3, 4.4, 1.0, 22], [-41, 7.9, 5.0, 1.7, 22],
      [-33, 5.4, 3.3, 1.07, 13], [27, 8.5, 4.0, 1.8, 14], [34, 6.0, 4.4, 1.24, 16],
    ]) patch(s, lat, length, width, count, true, true);
    const leaves = vegetation(this.wind, 0.13, 0, 0.49);
    addInstances(this.group, 'Serebryanka meadow grass', grass(random, false), leaves, grassAt, 0.30);
    addInstances(this.group, 'Serebryanka golden grass', grass(random, true), leaves, dryAt, 0.30);
    addInstances(this.group, 'Serebryanka fireweed', fireweed(random),
      vegetation(this.wind, 0.078, 0, 0.39), flowersAt, 0.35);
  }

  private buildBank(random: RNG): void {
    const instances: Instance[] = [];
    const roots: THREE.Vector3[] = [];
    const boat = this.at(-18.8, 10.3);
    const gauge = this.at(12.3, -7.4);
    // Probe the real terrain shoreline on both banks; leave gaps in the beds so the water reads.
    for (const [side, lat, span, count] of [
      [-1, 8.6, 3.6, 11], [-1, 21, 5.1, 17], [-1, 39, 4.1, 13], [-1, -12, 4.7, 14], [-1, -31, 5.2, 15],
      [1, 12, 4.1, 14], [1, 33, 6.0, 18], [1, 54, 6.4, 15], [1, -9.8, 3.4, 13], [1, -29, 6.0, 17],
    ]) {
      for (let i = 0; i < count; i++) {
        const offset = lat + rand(random, -span, span);
        const targetY = rand(random, -0.17, 0.48);
        let p: THREE.Vector3 | undefined;
        for (let s = 4; s < 19; s += 0.4) {
          const point = this.at(side * s, offset);
          if (point.y - this.ground.waterY < targetY) continue;
          if (roadClear(this.ground.nearestRoad(point.x, point.z, 12), 2.0)) p = point;
          break;
        }
        if (!p) continue;
        const root = p;
        if (gauge.distanceToSquared(root) < 1.05 ** 2
          || roots.some(neighbour => neighbour.distanceToSquared(root) < 0.41 ** 2)) continue;
        roots.push(root);
        const size = rand(random, 0.55, 1.08);
        instances.push({
          matrix: mat(p.x, p.y - 0.035, p.z, 0, random() * TAU, 0, size, size, size),
          tint: color('#e4dec4').multiplyScalar(rand(random, 0.58, 1.05)),
        });
      }
    }
    addInstances(this.group, 'Serebryanka cattails', reeds(random), vegetation(this.wind, 0.075, 0, 0.30), instances, 0.52);

    const shape = new Shape();
    if (roadClear(this.ground.nearestRoad(boat.x, boat.z, 12), 4.6)) skiff(shape, boat, 1.26, this.ground);
    if (roadClear(this.ground.nearestRoad(gauge.x, gauge.z, 12), 1.85)) riverGauge(shape, gauge, -0.32);
    const props = new THREE.Mesh(shape.build(), new THREE.MeshStandardMaterial({
      vertexColors: true, side: THREE.DoubleSide, roughness: 0.93,
    }));
    props.name = 'Serebryanka: upturned skiff and old staff gauge';
    this.group.add(props);
  }

  private buildMidges(random: RNG): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
    const colors: number[] = [];
    for (const [s, lat, count] of [[-96, 5.2, 12], [-63, 5.9, 8], [-44, 7.6, 12], [-29, 5.75, 9], [25, 7.8, 11]]) {
      for (let i = 0; i < count; i++) {
        const point = this.at(s + rand(random, -2.9, 2.9), lat + rand(random, -0.72, 0.68));
        point.y += rand(random, 0.97, 2.78);
        this.flight.push({ point, phase: random() * TAU, radius: rand(random, 0.11, 0.64) });
        colors.push(...color(pick(random, ['#fff3ae', '#f8bf61', '#ffd689'])).toArray());
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.flight.length * 3), 3)
      .setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const size = 16;
    const pixels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 255;
      pixels[i + 3] = Math.round((1 - smoothstep(0.15, 0.98, d)) * 255);
    }
    const map = new THREE.DataTexture(pixels, size, size);
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    const points = new THREE.Points(geometry, new THREE.PointsMaterial({
      size: 0.079, map, vertexColors: true, depthWrite: false, transparent: true,
    }));
    points.name = 'Serebryanka: midges in the opening';
    const box = new THREE.Box3().setFromPoints(this.flight.map(midge => midge.point)).expandByScalar(1.4);
    geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    this.group.add(points);
    return points;
  }

  update(seconds: number, rain: number): void {
    const wet = clamp(rain, 0, 1);
    if (!this.sun) {
      this.scene.traverse(object => {
        if (object instanceof THREE.DirectionalLight && (!this.sun || object.intensity > this.sun.intensity)) this.sun = object;
      });
    }
    const sunAmount = this.sun ? smoothstep(0.14, 1.65, this.sun.intensity) : 0.85;
    this.wind.time.value = seconds;
    this.wind.rain.value = wet;
    this.wind.sun.value = sunAmount * (1 - 0.60 * wet);
    let elevation = 1;
    if (this.sun) {
      this.sunDirection.subVectors(this.sun.position, this.sun.target.position).normalize();
      const { x, y, z } = this.sunDirection;
      this.shadowRay.value.set(x, z).divideScalar(Math.max(0.19, y));
      elevation = smoothstep(0.085, 0.23, y);
    }
    this.shade.opacity = this.wind.sun.value * elevation * (1 - 0.43 * wet);
    this.shade.visible = this.shade.opacity > 0.01;
    this.midges.material.opacity = this.wind.sun.value * (1 - smoothstep(0.10, 0.65, wet));
    this.midges.visible = this.midges.material.opacity > 0.027;
    if (!this.midges.visible) return;
    const position = this.midges.geometry.getAttribute('position');
    this.flight.forEach(({ point, phase, radius }, i) => {
      const path = seconds * (1.6 + i * 0.018) + phase;
      position.setXYZ(i, point.x + Math.sin(path) * radius,
        point.y + Math.sin(path * 1.83 + phase) * 0.25,
        point.z + Math.cos(path * 1.26) * radius * 0.85);
    });
    position.needsUpdate = true;
  }
}
