import * as THREE from 'three';
import { clamp, smoothstep } from '../core/math';
import type { RainFrame } from './Rain';

const DROPS = 2400;

const vertexShader = /* glsl */ `
  uniform float elapsed;
  uniform float strength;
  uniform float floorY;
  uniform vec2 viewport;
  uniform vec2 drift;
  uniform vec2 wind;
  uniform vec2 vanVelocity;
  uniform vec2 vanPosition;
  uniform vec2 vanForward;
  uniform vec3 eye;
  attribute vec4 spawn;
  attribute vec3 variation;
  varying vec2 vProfile;
  varying float vOpacity;
  varying float vHalfWidth;
  #include <fog_pars_vertex>

  void main() {
    float nearDrop = spawn.w;
    float box = mix(46.0, 16.0, nearDrop);
    float height = mix(11.0, 7.5, nearDrop);
    float fall = mix(8.0, 17.0, variation.x);
    vec2 centre = eye.xz + vanVelocity * mix(0.32, 0.10, nearDrop);
    vec2 local = mod(spawn.xz * box + drift - centre + box * 0.5, box) - box * 0.5;
    float y = mod(spawn.y * height - elapsed * fall - floorY, height);
    vec3 head = vec3(centre.x + local.x, floorY + y, centre.y + local.y);

    float d = distance(head, eye);
    float closeFade = mix(smoothstep(4.0, 9.0, d), smoothstep(2.5, 4.6, d), nearDrop);
    float edge = max(abs(local.x), abs(local.y));
    float boxFade = 1.0 - smoothstep(box * 0.36, box * 0.5, edge);
    float verticalFade = smoothstep(0.0, 0.55, y) * smoothstep(0.0, 1.2, height - y);
    vOpacity = strength * mix(0.27, 0.62, variation.z) * closeFade * boxFade * verticalFade;
    vec2 fromVan = head.xz - vanPosition;
    float ahead = dot(fromVan, vanForward);
    float across = dot(fromVan, vec2(-vanForward.y, vanForward.x));
    if (abs(across) < 1.3 && ahead > -2.9 && ahead < 2.7 && head.y < eye.y + 0.8) vOpacity = 0.0;

    vec2 relativeWind = wind - vanVelocity;
    vec3 velocity = vec3(relativeWind.x, -fall, relativeWind.y);
    float blur = mix(0.011, 0.022, variation.y) * mix(0.85, 1.25, nearDrop);
    vec3 streak = velocity * min(blur, mix(0.31, 0.43, nearDrop) / length(velocity));
    vec4 headView = modelViewMatrix * vec4(head, 1.0);
    vec4 tailView = modelViewMatrix * vec4(head - streak, 1.0);
    if (vOpacity < 0.001 || max(headView.z, tailView.z) > -0.6) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    vec4 headClip = projectionMatrix * headView;
    vec4 tailClip = projectionMatrix * tailView;
    vec2 halfViewport = viewport * 0.5;
    vec2 axis = (tailClip.xy / tailClip.w - headClip.xy / headClip.w) * halfViewport;
    float pixels = max(0.001, length(axis));
    vec2 normal = vec2(axis.y, -axis.x) / pixels;
    // Limit the projected length as well, including when looking out the side window.
    float maxPixels = viewport.y * mix(0.017, 0.028, nearDrop);
    float fraction = uv.y * min(1.0, maxPixels / pixels);
    float tip = fraction * headClip.w / mix(tailClip.w, headClip.w, fraction);
    vec4 mvPosition = mix(headView, tailView, tip);
    gl_Position = projectionMatrix * mvPosition;
    float pixelScale = clamp(viewport.y / 640.0, 0.62, 1.35);
    vHalfWidth = (mix(0.16, 0.33, variation.y) + nearDrop * 0.06) * pixelScale;
    // Rasterise a margin so even a subpixel drop shares light between neighbouring pixels.
    float halfWidth = vHalfWidth + 0.5;
    gl_Position.xy += normal * (uv.x * 2.0 - 1.0) * halfWidth / halfViewport * gl_Position.w;
    vProfile = uv;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 tint;
  varying vec2 vProfile;
  varying float vOpacity;
  varying float vHalfWidth;
  #include <fog_pars_fragment>

  void main() {
    float distancePx = abs(vProfile.x * 2.0 - 1.0) * (vHalfWidth + 0.5);
    float width = clamp(vHalfWidth + 0.5 - distancePx, 0.0, min(1.0, 2.0 * vHalfWidth));
    float lengthFade = smoothstep(0.0, 0.19, vProfile.y) * (1.0 - smoothstep(0.36, 1.0, vProfile.y));
    gl_FragColor = vec4(tint, vOpacity * width * lengthFade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/** Two overlapping world-space volumes in one draw. Only their shared inputs change each frame. */
export class RainStreaks {
  private readonly uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    elapsed: { value: 0 },
    strength: { value: 0 },
    floorY: { value: 0 },
    viewport: { value: new THREE.Vector2(1, 1) },
    drift: { value: new THREE.Vector2() },
    wind: { value: new THREE.Vector2() },
    vanVelocity: { value: new THREE.Vector2() },
    vanPosition: { value: new THREE.Vector2() },
    vanForward: { value: new THREE.Vector2() },
    eye: { value: new THREE.Vector3() },
    tint: { value: new THREE.Color() },
  };
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;

  constructor() {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    const spawn = new Float32Array(DROPS * 4);
    const variation = new Float32Array(DROPS * 3);
    for (let i = 0; i < DROPS; i++) {
      // Interleave the layers so cutting the count retains close drops at low quality.
      spawn.set([Math.random(), Math.random(), Math.random(), i % 13 === 0 ? 1 : 0], i * 4);
      variation.set([Math.random(), Math.random(), Math.random()], i * 3);
    }
    geometry.setAttribute('spawn', new THREE.InstancedBufferAttribute(spawn, 4));
    geometry.setAttribute('variation', new THREE.InstancedBufferAttribute(variation, 3));
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader, fragmentShader, fog: true, transparent: true, depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'rain:outdoors';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    const viewport = new THREE.Vector4();
    this.mesh.onBeforeRender = (renderer) => {
      renderer.getCurrentViewport(viewport);
      this.uniforms.viewport.value.set(viewport.z, viewport.w);
    };
  }

  update(dt: number, f: RainFrame, density: number, gust: number, snowing: boolean): void {
    const u = this.uniforms;
    u.elapsed.value += dt;
    const wx = gust * 5.5, wz = gust * 3.2;
    u.drift.value.x += wx * dt;
    u.drift.value.y += wz * dt;
    const amount = snowing ? 0 : f.rain;
    const count = Math.floor(DROPS * density * clamp(amount * 1.55, 0, 1));
    u.strength.value = smoothstep(0.025, 0.64, amount);
    this.mesh.visible = count > 0 && u.strength.value > 0;
    this.mesh.geometry.instanceCount = this.mesh.visible ? count : 0;
    if (!this.mesh.visible) return;

    u.floorY.value = f.groundY;
    u.wind.value.set(wx, wz);
    u.vanVelocity.value.set(f.vx, f.vz);
    u.vanPosition.value.set(f.px, f.pz);
    u.vanForward.value.set(-Math.sin(f.yaw), -Math.cos(f.yaw));
    u.eye.value.copy(f.cam);
    u.tint.value.copy(f.tint).multiplyScalar(0.85);
  }
}
