import * as THREE from 'three';

const RISE = 0.8;
const RELEASE = 1.05;
const LOWER = 1.48;
const END = 2.5;
const INTERRUPTED_LOWER = 0.3;

// Both rigs face +Z. Parent-space +X pitches the descending proximal segment aft
// and up. The negative pitches in the rest of the chain leave the tip hanging.
const PITCH = [1.30, -0.44, -0.41, -0.23];
const X_AXIS = new THREE.Vector3(1, 0, 0);
const walkInterval = () => 150 + Math.random() * 180;

interface Segment {
  bone: THREE.Object3D;
  animated: THREE.Quaternion;
  lifted: THREE.Quaternion;
}

export class CowTailEvent {
  private walkSecondsLeft = walkInterval();
  private elapsed?: number;
  private blend = 0;
  private interrupted?: { from: number; elapsed: number };

  private constructor(private readonly segments: Segment[]) {}

  static bind(rig: THREE.Object3D): CowTailEvent | undefined {
    const segments: Segment[] = [];
    for (const [i, pitch] of PITCH.entries()) {
      const bone = rig.getObjectByName(`Tail_${i + 1}`);
      if (!bone) return undefined;
      const lifted = new THREE.Quaternion().setFromAxisAngle(X_AXIS, pitch).multiply(bone.quaternion);
      segments.push({ bone, lifted, animated: new THREE.Quaternion() });
    }
    return new CowTailEvent(segments);
  }

  /** Unlayer before sampling the mixer, which can skip unchanged tracks. */
  restore(): void {
    if (this.blend === 0) return;
    for (const { bone, animated } of this.segments) bone.quaternion.copy(animated);
  }

  cancel(): void {
    this.restore();
    this.blend = 0;
    this.elapsed = undefined;
    this.interrupted = undefined;
  }

  /** Layer the pose after the mixer; report the single release at full lift. */
  update(dt: number, walking: boolean): boolean {
    if (walking) this.walkSecondsLeft -= dt;
    // Once released, keep the tail raised until the falling pat clears it.
    if (!walking && this.elapsed !== undefined && this.elapsed < RELEASE) {
      this.elapsed = undefined;
      this.interrupted = { from: this.blend, elapsed: 0 };
    }
    if (this.interrupted) {
      const interrupted = this.interrupted;
      interrupted.elapsed += dt;
      this.pose(interrupted.from * (1 - THREE.MathUtils.smoothstep(interrupted.elapsed, 0, INTERRUPTED_LOWER)));
      if (interrupted.elapsed >= INTERRUPTED_LOWER) this.interrupted = undefined;
      return false;
    }

    const previous = this.elapsed ?? 0;
    if (this.elapsed === undefined) {
      if (!walking || this.walkSecondsLeft > 0) return false;
      this.elapsed = -this.walkSecondsLeft;
      // Reserve the next interval even if this attempt is interrupted before release.
      this.walkSecondsLeft += walkInterval();
    } else {
      this.elapsed += dt;
    }
    const t = this.elapsed;
    const rise = THREE.MathUtils.smoothstep(t, 0, RISE);
    const settle = 1 - THREE.MathUtils.smoothstep(t, LOWER, END);
    this.pose(rise * settle);
    if (t >= END) this.elapsed = undefined;
    return t >= RELEASE && previous < RELEASE;
  }

  releasePoint(cow: THREE.Object3D): THREE.Vector3 {
    const point = this.segments[0].bone.getWorldPosition(new THREE.Vector3());
    // The underside of the tail base follows the rump throughout the stride.
    const aft = new THREE.Vector3(0, 0, -1).transformDirection(cow.matrixWorld);
    point.addScaledVector(aft, 0.071);
    point.y -= 0.135;
    return point;
  }

  private pose(blend: number): void {
    this.blend = blend;
    if (blend === 0) return;
    for (const { bone, lifted, animated } of this.segments) {
      animated.copy(bone.quaternion);
      bone.quaternion.slerp(lifted, blend);
    }
  }
}
