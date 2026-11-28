import * as THREE from 'three';

/** Clean bead in windscreen texel space (y down, same as the grime canvas). */
export interface GlassBead {
  x: number;
  y: number;
  r: number;
  vy: number;
  life: number;
  dirty?: boolean;
}

const MAP_SCALE = 2;

const VERT = /* glsl */ `
precision highp float;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
attribute vec3 position;
attribute vec2 uv;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tOptics;
uniform vec2 uResolution;
uniform float uReady;
varying vec2 vUv;
void main() {
  if (uReady < 0.5) discard;
  vec4 o = texture2D(tOptics, vUv);
  float cover = o.b;
  float a = smoothstep(0.06, 0.3, cover);
  if (a < 0.02) discard;
  vec2 n = o.rg * 2.0 - 1.0;
  vec2 base = gl_FragCoord.xy / uResolution;
  vec2 shift = n * (max(2.0, uResolution.y * 0.018) * cover) / uResolution;
  vec2 bentUv = clamp(base + shift, vec2(0.001), vec2(0.999));
  vec3 clean = texture2D(tScene, base).rgb;
  vec3 bent = texture2D(tScene, bentUv).rgb;
  vec3 col = mix(clean, bent, 0.78);
  // A convex water bead catches a small piece of the upper view even over a dark rut.
  vec2 skyUv = vec2(clamp(base.x * 0.72 + 0.14 + 0.055 * n.x, 0.05, 0.95), 0.79 + 0.075 * n.y);
  vec3 reflection = texture2D(tScene, skyUv).rgb;
  float rim = smoothstep(0.12, 0.35, cover) * (1.0 - smoothstep(0.5, 0.92, cover));
  vec2 lowerUv = vec2(skyUv.x, 0.37 + 0.055 * n.y);
  vec3 lowerView = texture2D(tScene, lowerUv).rgb;
  // The steep sides of the lens invert the treeline and the sky in its rim.
  vec3 horizon = mix(lowerView, reflection, smoothstep(-0.55, 0.60, -n.y));
  col = mix(col, horizon, rim * dot(n, n) * 0.43);
  col = mix(col, reflection, o.a * 0.74);
  gl_FragColor = vec4(col, a);
}
`;

/**
 * Laboratory rain: one shared half-float snapshot of the main view, sampled
 * with a small shift through a per-pane optics map. No second scene draw.
 */
export class RainGlass {
  private mirrorPass = false;
  private busy = false;
  private capturedFrame = -1;
  private capturedTarget: THREE.WebGLRenderTarget | null = null;
  private sceneTex: THREE.FramebufferTexture;
  private readonly width: number;
  private readonly height: number;
  private readonly resolution = new THREE.Vector2(4, 4);
  private readonly ready = { value: 0 };
  private readonly materials: THREE.RawShaderMaterial[] = [];
  private readonly optics: THREE.DataTexture[] = [];
  private readonly data: Uint8Array[] = [];
  private readonly shown: boolean[] = [];
  private readonly meshes: THREE.Mesh[] = [];

  constructor(
    private readonly cab: THREE.Object3D,
    parent: THREE.Object3D,
    panes: THREE.Mesh[],
    width: number,
    height: number,
  ) {
    this.width = width * MAP_SCALE;
    this.height = height * MAP_SCALE;
    this.sceneTex = RainGlass.makeScene(4, 4);
    for (const pane of panes) {
      const data = new Uint8Array(this.width * this.height * 4);
      const optics = new THREE.DataTexture(data, this.width, this.height);
      optics.colorSpace = THREE.NoColorSpace;
      optics.flipY = true;
      optics.magFilter = THREE.LinearFilter;
      optics.minFilter = THREE.LinearFilter;
      optics.generateMipmaps = false;
      optics.wrapS = optics.wrapT = THREE.ClampToEdgeWrapping;
      optics.needsUpdate = true;
      const material = new THREE.RawShaderMaterial({
        uniforms: {
          tScene: { value: this.sceneTex },
          tOptics: { value: optics },
          uResolution: { value: this.resolution },
          uReady: this.ready,
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(pane.geometry, material);
      mesh.name = 'windscreen-rain';
      mesh.position.copy(pane.position);
      mesh.position.z += 0.003;
      mesh.renderOrder = 6;
      mesh.visible = false;
      mesh.raycast = () => {};
      parent.add(mesh);
      // Both grime panes are already drawn. The first visible lens takes one copy for both.
      mesh.onBeforeRender = (renderer, scene, camera) => this.capture(renderer, scene, camera);
      this.data.push(data);
      this.optics.push(optics);
      this.materials.push(material);
      this.meshes.push(mesh);
      this.shown.push(false);
    }
  }

  /** Door and interior mirrors must not recapture or sample the driving view. */
  setMirrorPass(active: boolean): void {
    this.mirrorPass = active;
    for (let i = 0; i < this.meshes.length; i++) this.meshes[i].visible = !active && this.shown[i];
  }

  sync(panes: ReadonlyArray<ReadonlyArray<GlassBead>>): void {
    for (let i = 0; i < this.data.length; i++) {
      const buf = this.data[i];
      buf.fill(0);
      const drops = panes[i] ?? [];
      let any = false;
      for (let d = 0; d < drops.length; d++) if (this.stamp(buf, drops[d])) any = true;
      this.optics[i].needsUpdate = true;
      this.shown[i] = any;
      this.meshes[i].visible = any && !this.mirrorPass;
    }
  }

  private capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    if (this.mirrorPass || this.busy || scene.overrideMaterial) return;
    const rt = renderer.getRenderTarget();
    if (!this.isCabCamera(camera) || !rt || rt.texture.type !== THREE.HalfFloatType) {
      this.ready.value = 0;
      return;
    }
    const frame = renderer.info.render.frame;
    if (frame === this.capturedFrame && rt === this.capturedTarget) return;
    const w = rt.width, h = rt.height;
    if (w < 2 || h < 2) return;
    this.capturedFrame = frame;
    this.capturedTarget = rt;
    this.busy = true;
    try {
      this.ensureSize(w, h);
      this.resolution.set(w, h);
      renderer.copyFramebufferToTexture(this.sceneTex);
      this.ready.value = 1;
    } finally {
      this.busy = false;
    }
  }

  private isCabCamera(camera: THREE.Camera): boolean {
    let node: THREE.Object3D | null = camera;
    while (node) {
      if (node === this.cab) return true;
      node = node.parent;
    }
    return false;
  }

  private ensureSize(w: number, h: number): void {
    const image = this.sceneTex.image as { width: number; height: number };
    if (image.width === w && image.height === h) return;
    this.sceneTex.dispose();
    this.sceneTex = RainGlass.makeScene(w, h);
    for (const material of this.materials) material.uniforms.tScene.value = this.sceneTex;
  }

  private static makeScene(w: number, h: number): THREE.FramebufferTexture {
    const tex = new THREE.FramebufferTexture(w, h);
    tex.type = THREE.HalfFloatType;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  /** Round micro-bead, or a bead with a short tail. Returns whether anything was written. */
  private stamp(buf: Uint8Array, bead: GlassBead): boolean {
    if (bead.dirty || bead.life <= 0) return false;
    const r = MAP_SCALE * Math.max(0.55, Math.min(bead.r, 2.65));
    const cx = bead.x * MAP_SCALE, cy = bead.y * MAP_SCALE;
    const tail = bead.r > 1.6 && bead.vy > 1.2 ? r * Math.min(2.4, 0.9 + bead.vy * 0.16) : 0;
    const fade = Math.min(1, bead.life * 1.2);
    // Bound the sampled pixel centres. The tail can extend above the bead but stays within its width.
    const x0 = Math.max(0, Math.ceil(cx - r - 0.5));
    const x1 = Math.min(this.width - 1, Math.floor(cx + r - 0.5));
    const y0 = Math.max(0, Math.ceil(cy - Math.max(r, tail) - 0.5));
    const y1 = Math.min(this.height - 1, Math.floor(cy + r - 0.5));
    let wrote = false;
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5 - cy;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - cx;
        const dx = px / r, dy = py / r;
        const e2 = dx * dx + dy * dy;
        let cover = 0, nx = 0, ny = 0, glint = 0;
        if (e2 <= 1) {
          const edge = Math.sqrt(e2);
          cover = (1 - edge) ** 0.55;
          const bow = edge * (1 - edge) * 4;
          const inv = edge > 0.001 ? bow / edge : 0;
          nx = dx * inv;
          ny = dy * inv;
          // An off-axis sky reflection and a weaker lower rim follow the curved surface.
          const spot = Math.max(0, 1 - ((dx + 0.29) / 0.45) ** 2 - ((dy + 0.34) / 0.34) ** 2);
          glint = spot * spot * 0.9 + Math.max(0, dy) * bow * 0.30;
        } else if (tail > 0 && py < 0 && -py <= tail) {
          const along = -py / tail;
          const half = r * (0.2 + 0.18 * (1 - along));
          const ax = Math.abs(px);
          if (ax < half) {
            const across = ax / half;
            cover = (1 - across) * (1 - along) * 0.7;
            nx = (px / half) * (1 - along) * 0.8;
            ny = 0.22 + 0.3 * along;
          }
        }
        if (cover < 0.05) continue;
        cover *= fade;
        const i = (y * this.width + x) * 4;
        if (cover < buf[i + 2] / 255) continue;
        buf[i] = RainGlass.channel(nx);
        buf[i + 1] = RainGlass.channel(-ny);
        buf[i + 2] = Math.round(Math.min(1, cover) * 255);
        buf[i + 3] = Math.round(Math.min(1, glint) * 255);
        wrote = true;
      }
    }
    return wrote;
  }

  private static channel(n: number): number {
    const s = n < -1 ? -1 : n > 1 ? 1 : n;
    return 128 + Math.round(s * 127);
  }
}
