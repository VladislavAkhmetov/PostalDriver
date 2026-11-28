import { BoxGeometry, Group, Mesh, MeshLambertMaterial, Vector3 } from 'three';
import { Human } from './People';

// ReceiveBox reaches the grip key at frame 19 in prepare-seryi.py (30 fps).
const GRIP_TIME = 19 / 30;
const ACROSS_PARCEL = new Vector3(1, 0, 0);

function makeParcel() {
  const group = new Group();
  group.name = 'story:muha-box';
  const geometry = new BoxGeometry(1, 1, 1);
  const cardboard = new MeshLambertMaterial({ color: 0xa67d4f });
  const tape = new MeshLambertMaterial({ color: 0xc2a16c });
  const scuff = new MeshLambertMaterial({ color: 0x9a784c });
  const piece = (material: MeshLambertMaterial, w: number, h: number, d: number, x: number, y: number, z: number) => {
    const mesh = new Mesh(geometry, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    group.add(mesh);
  };
  piece(cardboard, 0.23, 0.145, 0.19, 0, 0, 0);
  piece(tape, 0.043, 0.001, 0.191, -0.013, 0.0725, 0);
  piece(tape, 0.043, 0.061, 0.001, -0.013, 0.0425, 0.095);
  piece(tape, 0.043, 0.049, 0.001, -0.013, 0.0485, -0.095);
  // Small dull patches break up the edges of the folded tape.
  piece(scuff, 0.014, 0.009, 0.001, 0.003, 0.046, 0.0955);
  piece(scuff, 0.013, 0.001, 0.022, -0.031, 0.073, 0.049);
  return { group, geometry, materials: [cardboard, tape, scuff] };
}

/** The box recipient is animated and owned by the chapter that places him. */
export class Seryi {
  readonly human = new Human('seryi');
  get group() { return this.human.group; }
  private glanceIn = 0.8;
  private receiveTime = 0;
  private parcel: ReturnType<typeof makeParcel> | null = null;
  private readonly leftGrip = new Vector3();
  private readonly rightGrip = new Vector3();
  private readonly span = new Vector3();

  constructor() {
    this.group.name = 'story:seryi';
    this.human.play('Idle', { fade: 0 });
    this.human.tick(0);
  }

  receiveBox(): void {
    this.human.play('ReceiveBox', { once: true, fade: 0.25 });
  }

  update(dt: number, waitingNearby: boolean): void {
    const h = this.human;
    if (h.clipFinished && h.clip === 'LookAway') h.play('Idle', { fade: 0.35 });
    if (h.clip === 'Idle' && waitingNearby && (this.glanceIn -= dt) <= 0) {
      h.play('LookAway', { once: true, fade: 0.35 });
      this.glanceIn = 7;
    }
    h.tick(dt);
    if (h.clip === 'ReceiveBox' && !this.parcel && (this.receiveTime += dt) >= GRIP_TIME) {
      this.parcel = makeParcel();
      this.group.add(this.parcel.group);
    }
    if (this.parcel) this.updateParcel(this.parcel.group);
  }

  private updateParcel(box: Group): void {
    // Offsets from each wrist to the inside of its skinned palm, in bone space.
    const left = this.human.bone('PalmL').localToWorld(this.leftGrip.set(0, 0.088, 0.053));
    const right = this.human.bone('PalmR').localToWorld(this.rightGrip.set(-0.01, 0.088, 0.053));
    this.group.worldToLocal(left);
    this.group.worldToLocal(right);
    box.quaternion.setFromUnitVectors(ACROSS_PARCEL, this.span.subVectors(left, right).normalize());
    box.position.copy(left).lerp(right, 0.5).add(this.span.set(0, -0.005, -0.04).applyQuaternion(box.quaternion));
  }

  dispose(): void {
    if (this.parcel) {
      this.parcel.group.removeFromParent();
      this.parcel.geometry.dispose();
      for (const material of this.parcel.materials) material.dispose();
      this.parcel = null;
    }
    this.group.removeFromParent();
    this.human.disposeAnimation();
  }
}
