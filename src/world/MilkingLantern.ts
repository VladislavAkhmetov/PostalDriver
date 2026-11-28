import * as THREE from 'three';

/**
 * Low wooden churbak stand with a 1990s kerosene storm lantern (~0.90 m total height).
 * Origin sits at the bottom centre of the stand, +Y up, without shadows, textures, or timers.
 */
export function makeMilkingLantern(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'milking-lantern';

  const bark = new THREE.MeshLambertMaterial({ color: 0x4d3b29 });
  const cutWood = new THREE.MeshLambertMaterial({ color: 0x8a6f4b });
  const enamel = new THREE.MeshLambertMaterial({ color: 0x324236 });
  const brass = new THREE.MeshLambertMaterial({ color: 0x8f7443 });
  const wire = new THREE.MeshLambertMaterial({ color: 0x5c605c });
  const glass = new THREE.MeshLambertMaterial({
    color: 0xffdca0,
    emissive: 0xff9234,
    emissiveIntensity: 0.45,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffe296 });

  const part = (name: string, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z = 0) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };

  // Wooden churbak stand (0 .. 0.622 m)
  part('stand', new THREE.CylinderGeometry(0.125, 0.145, 0.61, 9), bark, 0, 0.305);
  part('stand-top', new THREE.CylinderGeometry(0.123, 0.126, 0.012, 9), cutWood, 0, 0.616);

  // Kerosene storm lantern (~27 cm, 0.622 .. 0.89 m)
  part('tank', new THREE.CylinderGeometry(0.068, 0.078, 0.056, 10), enamel, 0, 0.65);
  part('burner', new THREE.CylinderGeometry(0.032, 0.044, 0.018, 10), brass, 0, 0.687);

  const globeProfile = [
    new THREE.Vector2(0.034, 0),
    new THREE.Vector2(0.055, 0.032),
    new THREE.Vector2(0.057, 0.06),
    new THREE.Vector2(0.045, 0.09),
    new THREE.Vector2(0.036, 0.112),
  ];
  part('globe', new THREE.LatheGeometry(globeProfile, 12), glass, 0, 0.695);

  part('wick-holder', new THREE.CylinderGeometry(0.01, 0.012, 0.014, 6), brass, 0, 0.703);
  const wick = part('wick', new THREE.SphereGeometry(0.011, 7, 6), flameMat, 0, 0.728);
  wick.scale.set(0.85, 1.85, 0.85);

  const tubeGeo = new THREE.CylinderGeometry(0.0045, 0.0045, 0.15, 5);
  for (const side of [-1, 1]) part('air-tube', tubeGeo, enamel, side * 0.068, 0.747);

  part('chimney-collar', new THREE.CylinderGeometry(0.048, 0.036, 0.022, 10), enamel, 0, 0.815);
  part('chimney-neck', new THREE.CylinderGeometry(0.028, 0.032, 0.032, 10), enamel, 0, 0.842);
  part('hood', new THREE.ConeGeometry(0.06, 0.03, 10), enamel, 0, 0.87);

  const handle = part('handle', new THREE.TorusGeometry(0.068, 0.0035, 5, 14, Math.PI), wire, 0, 0.822);
  handle.rotation.x = 0.18;

  const light = new THREE.PointLight(0xffbc7c, 2.7, 5.5, 1.55);
  light.name = 'lantern-light';
  light.position.set(0, 0.735, 0);
  group.add(light);

  return group;
}
