import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type { Ground, Road, Spot } from './Ground';

export function poolWaterline(road: Road, pool: Spot): number {
  const { s, lat } = pool;
  const undisturbed = road.detail(s, lat, road.zoneAt(s)) - road.puddleCut(s, lat);
  return road.frame(s).y + undisturbed - pool.depth * 0.5;
}

/** Share these uniform objects across all road materials that sample the capture. */
export function createRoadReflection(ground: Ground) {
  const road = ground.main;
  // Same limits as the laboratory drive in main.ts, measured along the road.
  const start = ground.marks.bridge - 145, finish = ground.marks.bridge + 105;
  const pools = road.puddles.filter(({ s }) => s >= start && s <= finish && road.zoneAt(s).surface !== 'wood');
  const mirror = new Reflector(new THREE.BufferGeometry(), {
    textureWidth: 320, textureHeight: 180, multisample: 0,
  });
  mirror.rotation.x = -Math.PI / 2;
  const target = mirror.getRenderTarget();
  const material = mirror.material as THREE.ShaderMaterial;
  material.uniforms.tDiffuse.value = null;
  // Reflector's capture hook only takes the renderer, scene and camera.
  const capture = mirror.onBeforeRender as (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => void;

  const uniforms = {
    uRoadMirror: { value: null as THREE.Texture | null },
    uRoadProjection: { value: new THREE.Matrix4() },
    uRoadMirrorOn: { value: 0 },
  };
  const eye = new THREE.Vector3(), view = new THREE.Vector3(), heading = new THREE.Vector3();
  const lastEye = new THREE.Vector3(), lastView = new THREE.Vector3();
  const inversePlane = new THREE.Matrix4(), lastProjection = new THREE.Matrix4();
  let x = NaN, z = NaN, s = 0, away = Infinity;
  let captureScene: THREE.Scene | undefined;
  let lastCapture = -Infinity, capturing = false;

  function update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    if (capturing) return;
    uniforms.uRoadMirrorOn.value = 0;
    // The driver's head sits in the visible cab. The loading shot and secondary cameras do not.
    const cab = camera.parent?.parent;
    if (!(camera instanceof THREE.PerspectiveCamera) || cab?.parent !== scene || !cab.visible || scene.overrideMaterial) return;
    eye.setFromMatrixPosition(camera.matrixWorld);
    if (eye.x !== x || eye.z !== z) {
      x = eye.x;
      z = eye.z;
      const nearest = road.nearestS(x, z);
      const p = road.frame(nearest);
      s = nearest + (x - p.x) * p.tx + (z - p.z) * p.tz;
      away = Math.abs((x - p.x) * p.rx + (z - p.z) * p.rz);
    }
    if (s < start - 1 || s > finish + 1 || away > 8) return;

    view.setFromMatrixColumn(camera.matrixWorld, 2).normalize();
    const now = performance.now();
    const moving = eye.distanceToSquared(lastEye) > 0.04 || view.dot(lastView) < 0.9998 ||
      !lastProjection.equals(camera.projectionMatrix);
    const previousTarget = renderer.getRenderTarget();
    if (previousTarget === target) return;
    if (scene === captureScene && now - lastCapture < (moving ? 125 : 500)) {
      uniforms.uRoadMirrorOn.value = 1;
      return;
    }

    const here = road.frame(s);
    heading.setFromMatrixColumn(cab.matrixWorld, 2).negate();
    const sign = heading.x * here.tx + heading.z * here.tz >= 0 ? 1 : -1;
    let pool: Spot | undefined, best = Infinity;
    for (const candidate of pools) {
      const ahead = (candidate.s - s) * sign;
      const score = Math.abs(ahead - 8);
      if (ahead < 0 || ahead > 24 || score >= best) continue;
      pool = candidate;
      best = score;
    }
    const anchor = pool?.s ?? THREE.MathUtils.clamp(s + sign * 8, start, finish);
    const lat = pool?.lat ?? 0.72;
    const p = road.frame(anchor), zone = road.zoneAt(anchor);
    const y = (pool ? poolWaterline(road, pool) : p.y + road.detail(anchor, lat, zone)) + 0.03;
    if (eye.y <= y + 0.05) return;
    mirror.position.set(p.x + p.rx * lat, y, p.z + p.rz * lat);
    mirror.updateMatrixWorld();

    const { shadowMap, xr } = renderer;
    const { autoUpdate, needsUpdate } = shadowMap;
    const xrEnabled = xr.enabled;
    const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    capturing = true;
    // Even a disabled shader branch can leave an active sampler attached to the framebuffer.
    uniforms.uRoadMirror.value = null;
    cab.visible = false;
    shadowMap.needsUpdate = false;
    captureScene = undefined;
    try {
      capture.call(mirror, renderer, scene, camera);
    } finally {
      if (renderer.getRenderTarget() !== previousTarget || face !== renderer.getActiveCubeFace() ||
          level !== renderer.getActiveMipmapLevel()) renderer.setRenderTarget(previousTarget, face, level);
      xr.enabled = xrEnabled;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
      cab.visible = true;
      capturing = false;
    }

    // Reflector's texture matrix takes local coordinates. Publish a world-space matrix with its image.
    inversePlane.copy(mirror.matrixWorld).invert();
    uniforms.uRoadProjection.value.copy(material.uniforms.textureMatrix.value).multiply(inversePlane);
    uniforms.uRoadMirror.value = target.texture;
    uniforms.uRoadMirrorOn.value = 1;
    captureScene = scene;
    lastCapture = performance.now();
    lastEye.copy(eye);
    lastView.copy(view);
    lastProjection.copy(camera.projectionMatrix);
  }

  return { uniforms, update };
}
