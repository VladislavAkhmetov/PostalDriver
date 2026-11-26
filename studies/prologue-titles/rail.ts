import * as THREE from 'three';
import { fbm, smoothstep } from '../../src/core/math';
import { paint } from '../../src/core/textures';

// TrainScenery has an implied track at x=0. Use the near ground level as the rail datum.
const RAIL_HEAD = 0.25;
const POLE_X = 10.38;
const POLE_BASE = -1.68;
const POLE_TOP = 9.12;
const PLATE_Y = RAIL_HEAD + 4.79;
const CONTACT_Y = RAIL_HEAD + 5.85;
const MESSENGER_Y = CONTACT_Y + 1.53;
const FIELD_X = 13.45;
const FIELD_Y = 5.94;

// First and last poles continue the spans beyond the ten-second side view.
const POLE_Z = [-41.6, 13.6, 68.8, 126, 181.2];
const UP = new THREE.Vector3(0, 1, 0);
const point = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function poleRadius(y: number): number {
  return THREE.MathUtils.lerp(0.225, 0.145, (y - POLE_BASE) / (POLE_TOP - POLE_BASE));
}

function weatheredConcrete(seed: number): THREE.CylinderGeometry {
  const height = POLE_TOP - POLE_BASE;
  const geometry = new THREE.CylinderGeometry(poleRadius(POLE_TOP), poleRadius(POLE_BASE), height, 20, 48);
  geometry.translate(0, (POLE_TOP + POLE_BASE) / 2, 0);
  const vertices = geometry.attributes.position;
  const colors = new Float32Array(vertices.count * 3);
  const dry = new THREE.Color('#999488');
  const damp = new THREE.Color('#737767');
  const color = new THREE.Color();
  for (let i = 0; i < vertices.count; i++) {
    const x = vertices.getX(i);
    const y = vertices.getY(i);
    const z = vertices.getZ(i);
    const mottle = fbm(x * 18 + z * 11, y * 1.8 + z * 5, 3, seed);
    const streak = fbm(z * 24 + x * 13, y * 0.3, 2, seed + 13);
    const risingDamp = (1 - smoothstep(-0.25, 1.6, y + (mottle - 0.5) * 0.65)) * 0.74;
    color.copy(dry).lerp(damp, risingDamp).multiplyScalar(0.82 + 0.22 * mottle + 0.16 * streak);
    color.toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function numberPlate(number: number): THREE.Mesh {
  const map = paint(128, 96, (ctx, w, h, random) => {
    const enamel = ctx.createLinearGradient(0, 0, w, h);
    enamel.addColorStop(0, '#beb9a2');
    enamel.addColorStop(0.45, '#d6cfb5');
    enamel.addColorStop(1, '#b5ad96');
    ctx.fillStyle = '#857f6a';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = enamel;
    ctx.fillRect(3, 3, w - 6, h - 6);
    ctx.font = 'bold 72px "Arial Narrow", "Liberation Sans Narrow", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#474238';
    ctx.fillText(String(number), w / 2, 72, 100);
    ctx.fillStyle = '#8b7f66';
    ctx.fillRect(7, 45, 4, 5);
    ctx.fillRect(w - 11, 45, 4, 5);
    ctx.fillStyle = 'rgba(120,105,81,0.24)';
    for (let i = 0; i < 18; i++) {
      ctx.fillRect(random() * w, random() * h, 1 + random() * 4, 1 + random() * 2);
    }
  }, { seed: number, repeat: false });
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.27), new THREE.MeshLambertMaterial({ map }));
  plate.name = `number-plate-${number}`;
  plate.rotation.y = -Math.PI / 2;
  return plate;
}

function saggingSpan(x0: number, x1: number, y: number, z0: number, z1: number, sag: number): THREE.QuadraticBezierCurve3 {
  return new THREE.QuadraticBezierCurve3(
    point(x0, y, z0), point((x0 + x1) / 2, y - 2 * sag, (z0 + z1) / 2), point(x1, y, z1),
  );
}

export function studyCatenary(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'catenary-study';
  const concrete = new THREE.MeshLambertMaterial({ vertexColors: true });
  const steel = new THREE.MeshLambertMaterial({ color: '#77796e' });
  const bands = new THREE.MeshLambertMaterial({ color: '#645f55' });
  const porcelain = new THREE.MeshLambertMaterial({ color: '#6f5848' });
  const copper = new THREE.MeshLambertMaterial({ color: '#6f6857' });
  const fieldMetal = new THREE.MeshLambertMaterial({ color: '#74796e' });
  const rodGeometry = new THREE.CylinderGeometry(1, 1, 1, 8);
  const insulatorGeometry = new THREE.LatheGeometry([
    [.04, 0], [.04, .036], [.083, .052], [.079, .07], [.04, .085],
    [.085, .102], [.081, .12], [.04, .135], [.078, .152], [.075, .169],
    [.035, .187], [.035, .24],
  ].map(([r, y]) => new THREE.Vector2(r, y)), 12);

  function rod(parent: THREE.Group, name: string, start: THREE.Vector3, end: THREE.Vector3, radius: number, material = steel): void {
    const delta = end.clone().sub(start);
    const mesh = new THREE.Mesh(rodGeometry, material);
    mesh.name = name;
    mesh.position.copy(start).lerp(end, 0.5);
    mesh.scale.set(radius, delta.length(), radius);
    mesh.quaternion.setFromUnitVectors(UP, delta.normalize());
    parent.add(mesh);
  }

  function insulator(parent: THREE.Group, x: number, y: number): void {
    const mesh = new THREE.Mesh(insulatorGeometry, porcelain);
    mesh.name = 'porcelain-insulator';
    mesh.position.set(x, y, 0);
    parent.add(mesh);
  }

  const trackX = (index: number) => index % 2 === 0 ? -0.28 : 0.28;
  for (const [i, z] of POLE_Z.entries()) {
    const number = 41 + i;
    const support = new THREE.Group();
    support.name = `support-${number}`;
    support.position.z = z;
    const pole = new THREE.Mesh(weatheredConcrete(number), concrete);
    pole.name = 'tapered-concrete-mast';
    pole.position.x = POLE_X;
    support.add(pole);

    const plate = numberPlate(number);
    plate.position.set(POLE_X - poleRadius(PLATE_Y) - 0.027, PLATE_Y, 0);
    support.add(plate);

    const x = trackX(i);
    const mountY = 6.68;
    const tieY = 8.78;
    const fieldSeatY = FIELD_Y - 0.24;
    const braceY = fieldSeatY - 0.44;
    for (const y of [PLATE_Y, mountY, tieY, fieldSeatY, braceY]) {
      rod(support, 'mast-band', point(POLE_X, y - 0.025, 0), point(POLE_X, y + 0.025, 0), poleRadius(y) + 0.019, bands);
    }

    const consoleTip = point(x, MESSENGER_Y + 0.25, 0);
    rod(support, 'track-cantilever', point(POLE_X - 0.12, mountY, 0), consoleTip, 0.065);
    rod(support, 'cantilever-tie', point(POLE_X - 0.12, tieY, 0), consoleTip, 0.029);
    insulator(support, x, MESSENGER_Y + 0.01);
    const armPivot = point(x + 1.15, CONTACT_Y + 0.29, 0);
    rod(support, 'registration-bracket', consoleTip.clone().lerp(point(POLE_X, mountY, 0), 0.11), armPivot, 0.024);
    rod(support, 'registration-arm', armPivot, point(x, CONTACT_Y, 0), 0.022);

    const fieldSeat = point(FIELD_X, fieldSeatY, 0);
    rod(support, 'field-bracket', point(POLE_X + 0.14, fieldSeatY, 0), fieldSeat, 0.039);
    rod(support, 'field-brace', point(POLE_X + 0.14, braceY, 0), fieldSeat, 0.025);
    insulator(support, FIELD_X, fieldSeatY);
    rod(support, 'field-saddle', point(FIELD_X, FIELD_Y, -0.075), point(FIELD_X, FIELD_Y, 0.075), 0.036, bands);
    group.add(support);
  }

  for (let i = 0; i < POLE_Z.length - 1; i++) {
    const z0 = POLE_Z[i];
    const z1 = POLE_Z[i + 1];
    const span = new THREE.Group();
    span.name = `span-${41 + i}-${42 + i}`;
    const contact = saggingSpan(trackX(i), trackX(i + 1), CONTACT_Y, z0, z1, 0.025);
    const messenger = saggingSpan(trackX(i), trackX(i + 1), MESSENGER_Y, z0, z1, 0.76);
    const field = saggingSpan(FIELD_X, FIELD_X, FIELD_Y, z0, z1, 0.67 * ((z1 - z0) / 55) ** 2);
    const wires = [
      { name: 'contact-wire', curve: contact, radius: 0.009, material: copper },
      { name: 'messenger-wire', curve: messenger, radius: 0.012, material: steel },
      // A slightly wider profile holds its silhouette on the 360-line render target.
      { name: 'field-wire', curve: field, radius: 0.023, material: fieldMetal },
    ];
    for (const { name, curve, radius, material } of wires) {
      const wire = new THREE.Mesh(new THREE.TubeGeometry(curve, 32, radius, 8), material);
      wire.name = name;
      span.add(wire);
    }
    for (let j = 1; j < 8; j++) {
      const u = j / 8;
      rod(span, 'dropper', contact.getPoint(u), messenger.getPoint(u), 0.006, steel);
    }
    group.add(span);
  }

  return group;
}
