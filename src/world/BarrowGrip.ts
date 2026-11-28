import * as THREE from 'three';
import type { ResidentModel } from './ResidentModel';

interface BarrowHandle {
  center: THREE.Vector3;
  axis: THREE.Vector3;
  radius: number;
}

// Measured on Body in barrow.glb. Both markers are inside the cylindrical
// grips, 82 mm from their rear caps. The surfaces run almost exactly along +Z.
export const barrowHandles: readonly [BarrowHandle, BarrowHandle] = [
  { center: new THREE.Vector3(.2702, .4147, -.7436), axis: new THREE.Vector3(-.0005, .0004, 1).normalize(), radius: .0250 },
  { center: new THREE.Vector3(-.2651, .4147, -.7436), axis: new THREE.Vector3(.003, -.001, 1).normalize(), radius: .0252 },
];

type PlaceLimb = (
  upper: THREE.Object3D, lower: THREE.Object3D, hand: THREE.Object3D, wrist: THREE.Vector3, elbowDirection: THREE.Vector3,
) => void;

const sideNames = ['Left', 'Right'] as const;
const gripAngle = Math.PI / 4;
const gripLead = .025;
const cos = Math.cos(gripAngle), sin = Math.sin(gripAngle);
const gripDepth = .044;
const shaftInHand = new THREE.Vector3(0, .074, gripDepth);
const smoothstep = THREE.MathUtils.smoothstep;

interface Arm {
  upper: THREE.Object3D;
  lower: THREE.Object3D;
  hand: THREE.Object3D;
  upperPose: THREE.Quaternion;
  lowerPose: THREE.Quaternion;
  handPose: THREE.Quaternion;
}

// woman.glb weights the fingers and thumb to Hand. Curl the scan in bind-hand
// coordinates so the rounded skin wraps the shaft, then let the rig skin it.
function curlPoint(point: THREE.Vector3, side: number, radius: number, weight: number): THREE.Vector3 {
  const x = point.x * side, y = point.y - shaftInHand.y;
  const across = x * cos + y * sin;
  const along = y * cos - x * sin;
  const curl = across / (radius + .007);
  // The scanned fingertips and the opposed thumb already turn in slightly.
  const existingBend = .018 * smoothstep(point.y, .116, .164) + .011 * smoothstep(-x, .040, .072);
  // Ease into the contact surface while retaining a continuous cross-section.
  const shell = radius - .001;
  const clearance = gripDepth - point.z + existingBend - shell;
  const depth = shell + (clearance + Math.hypot(clearance, .002)) * .5;
  const curledAcross = depth * Math.sin(curl);
  const curled = new THREE.Vector3(
    side * (curledAcross * cos - along * sin),
    shaftInHand.y + curledAcross * sin + along * cos,
    gripDepth - depth * Math.cos(curl),
  );
  return point.clone().lerp(curled, weight * smoothstep(point.y, .023, .067));
}

interface CurlTarget { position: THREE.BufferAttribute; normal: THREE.BufferAttribute }
const curlTargets = new WeakMap<THREE.BufferGeometry, CurlTarget>();

function curlMesh(mesh: THREE.SkinnedMesh, arms: readonly Arm[]): number {
  const source = mesh.geometry;
  let target = curlTargets.get(source);
  if (!target) {
    const { position, normal, skinIndex, skinWeight } = source.attributes;
    const deltas = new Float32Array(position.count * 3), normals = new Float32Array(position.count * 3);
    const joints = arms.map(arm => mesh.skeleton.bones.indexOf(arm.hand as THREE.Bone));
    for (const [i, joint] of joints.entries()) {
      const toHand = mesh.skeleton.boneInverses[joint].clone().multiply(mesh.bindMatrix);
      const fromHand = toHand.clone().invert();
      const radius = barrowHandles[i].radius;
      const side = i === 0 ? 1 : -1;
      for (let vertex = 0; vertex < position.count; vertex++) {
        let weight = 0;
        for (let k = 0; k < 4; k++) {
          if (skinIndex.getComponent(vertex, k) === joint) weight += skinWeight.getComponent(vertex, k);
        }
        if (weight < .5) continue;
        const rest = new THREE.Vector3().fromBufferAttribute(position, vertex);
        const local = rest.clone().applyMatrix4(toHand);
        if (local.y <= .023) continue;
        weight = smoothstep(weight, .5, .95);
        const curled = curlPoint(local, side, radius, weight);
        curled.clone().applyMatrix4(fromHand).sub(rest).toArray(deltas, vertex * 3);

        // Transport the authored normal through the curl so split UV vertices
        // preserve their shading. Sample the deformation in its tangent plane.
        const baseNormal = new THREE.Vector3().fromBufferAttribute(normal, vertex);
        const n = baseNormal.clone().transformDirection(toHand);
        const u = new THREE.Vector3(Math.abs(n.x) < .8 ? 1 : 0, Math.abs(n.x) < .8 ? 0 : 1, 0).cross(n).normalize();
        const v = new THREE.Vector3().crossVectors(n, u);
        const du = curlPoint(local.clone().addScaledVector(u, .0001), side, radius, weight).sub(curled);
        const dv = curlPoint(local.clone().addScaledVector(v, .0001), side, radius, weight).sub(curled);
        du.cross(dv).transformDirection(fromHand).sub(baseNormal).toArray(normals, vertex * 3);
      }
    }
    target = { position: new THREE.BufferAttribute(deltas, 3), normal: new THREE.BufferAttribute(normals, 3) };
    curlTargets.set(source, target);
  }
  mesh.geometry = source.clone();
  const { position, normal } = mesh.geometry.morphAttributes;
  mesh.geometry.morphAttributes.position = [...(position ?? []), target.position];
  mesh.geometry.morphAttributes.normal = [...(normal ?? []), target.normal];
  mesh.geometry.morphTargetsRelative = true;
  mesh.updateMorphTargets();
  return mesh.geometry.morphAttributes.position.length - 1;
}

const shaft = new THREE.Vector3(), inward = new THREE.Vector3(), across = new THREE.Vector3();
const x = new THREE.Vector3(), y = new THREE.Vector3();
const wrist = new THREE.Vector3(), back = new THREE.Vector3();
const forearm = new THREE.Vector3(), joint = new THREE.Vector3();
const frame = new THREE.Matrix4();
const handRotation = new THREE.Quaternion(), lowerRotation = new THREE.Quaternion(), parentRotation = new THREE.Quaternion();

function setWorldRotation(bone: THREE.Object3D, rotation: THREE.Quaternion): void {
  bone.parent!.getWorldQuaternion(parentRotation);
  bone.quaternion.copy(parentRotation.invert().multiply(rotation));
}

export class BarrowGrip {
  static from(model: ResidentModel): BarrowGrip | undefined {
    const arms: Arm[] = [];
    for (const side of sideNames) {
      const upper = model.bone(`${side}Arm`), lower = model.bone(`${side}ForeArm`), hand = model.bone(`${side}Hand`);
      if (!upper || !lower || !hand || lower.parent !== upper || hand.parent !== lower) return;
      arms.push({ upper, lower, hand, upperPose: new THREE.Quaternion(), lowerPose: new THREE.Quaternion(), handPose: new THREE.Quaternion() });
    }
    let skin: THREE.SkinnedMesh | undefined;
    model.group.traverse(object => {
      if (object instanceof THREE.SkinnedMesh && arms.every(arm => object.skeleton.bones.includes(arm.hand as THREE.Bone))) skin = object;
    });
    return skin ? new BarrowGrip(arms, skin, curlMesh(skin, arms)) : undefined;
  }

  private held = false;

  private constructor(private readonly arms: Arm[], private readonly skin: THREE.SkinnedMesh, private readonly morph: number) {}

  /** Restore the input pose before resampling the clip or leaving the cart. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    this.skin.morphTargetInfluences![this.morph] = 0;
    for (const { upper, lower, hand, upperPose, lowerPose, handPose } of this.arms) {
      upper.quaternion.copy(upperPose);
      lower.quaternion.copy(lowerPose);
      hand.quaternion.copy(handPose);
    }
  }

  hold(cart: THREE.Group, placeLimb: PlaceLimb): void {
    this.held = true;
    this.skin.morphTargetInfluences![this.morph] = 1;
    for (const [i, { upper, lower, hand, upperPose, lowerPose, handPose }] of this.arms.entries()) {
      upperPose.copy(upper.quaternion);
      lowerPose.copy(lower.quaternion);
      handPose.copy(hand.quaternion);
      const handle = barrowHandles[i], side = i === 0 ? 1 : -1;
      shaft.copy(handle.axis).transformDirection(cart.matrixWorld);
      inward.set(side * -.58, -1, 0).transformDirection(cart.matrixWorld);
      inward.addScaledVector(shaft, -inward.dot(shaft)).normalize();
      across.crossVectors(shaft, inward).multiplyScalar(side);
      x.copy(across).multiplyScalar(cos).addScaledVector(shaft, -sin).multiplyScalar(side);
      y.copy(across).multiplyScalar(sin).addScaledVector(shaft, cos);
      handRotation.setFromRotationMatrix(frame.makeBasis(x, y, inward));
      // Seat the palm far enough along the round section for the heel of
      // the hand to overlap the shaft behind it.
      const contact = cart.localToWorld(joint.copy(handle.center)).addScaledVector(shaft, gripLead);
      wrist.copy(shaftInHand).applyQuaternion(handRotation).negate().add(contact);
      placeLimb(upper, lower, hand, wrist, back.copy(y).negate());

      // Distribute pronation into the forearm. In the bind rig its +Y
      // points to Hand and the two bones share the same transverse axes.
      lower.getWorldPosition(joint);
      hand.getWorldPosition(forearm).sub(joint).normalize();
      lowerRotation.setFromUnitVectors(y, forearm).multiply(handRotation);
      setWorldRotation(lower, lowerRotation);
      setWorldRotation(hand, handRotation);
    }
  }
}
