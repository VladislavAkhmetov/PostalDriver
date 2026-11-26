/** node scripts/models/prep-rashit.mjs "/path/to/rashit agay.fbx" */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { loadCharacter, writeCharacter } from './prep-mixamo-character.mjs';

const source = process.argv[2];
if (!source) throw new Error('Pass the original Rashit FBX with its salute take');
const assets = fileURLToPath(new URL('../../src/assets/people/', import.meta.url));
const character = await loadCharacter(source);
const { rig } = character;
const hips = rig.getObjectByName('mixamorigHips');
if (rig.animations.length !== 1) throw new Error('Expected one salute take');
const salute = rig.animations[0].clone();
salute.name = 'Salute';

// Both exports use Mixamo joint-local axes. Keep the authored arm, shoulder and
// spine rotations. Translate the hips in the inspector's units and keep the
// horizontal root fixed at his stopping point beside the driver's window.
const officer = readFileSync(join(assets, 'gai-mx.glb'));
const gltf = JSON.parse(officer.subarray(20, 20 + officer.readUInt32LE(12)));
const officerHips = gltf.nodes.find(n => n.name === hips.name);
const rest = officerHips.matrix
  ? new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(officerHips.matrix))
  : new THREE.Vector3().fromArray(officerHips.translation);
const hipTrack = salute.tracks.find(track => track.name === hips.name + '.position');
const ratio = rest.y / hips.position.y;
for (let i = 0; i < hipTrack.values.length; i += 3) {
  hipTrack.values[i] = rest.x;
  hipTrack.values[i + 1] *= ratio;
  hipTrack.values[i + 2] = rest.z;
}
salute.optimize();
const skeleton = new THREE.Group().add(hips.clone(true));
const motion = await new GLTFExporter().parseAsync(skeleton, { binary: true, animations: [salute] });
writeFileSync(join(assets, 'gai-salute.glb'), Buffer.from(motion));
console.log('Salute:', salute.duration.toFixed(3), 'seconds,', salute.tracks.length, 'tracks');

const scratch = mkdtempSync(join(tmpdir(), 'vp-rashit-'));
try {
  await writeCharacter(character, { name: 'rashit', height: 1.70, triangles: 8500, resolution: 1024,
    output: join(assets, 'rashit-mx.glb'), scratch });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
