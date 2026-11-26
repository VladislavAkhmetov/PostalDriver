/**
 * node scripts/models/prep-twins.mjs /path/to/mars.fbx /path/to/snickers.fbx
 * Uses macOS sips for resampling the embedded textures. Keeps the original
 * Mixamo bind transforms so People.ts can use the game's shared clips.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCharacter, writeCharacter } from './prep-mixamo-character.mjs';

const [mars, snickers] = process.argv.slice(2);
if (!mars || !snickers) throw new Error('Pass mars.fbx followed by snickers.fbx');

const scratch = mkdtempSync(join(tmpdir(), 'vp-twins-'));
try {
  for (const [name, source, height] of [['mars', mars, 1.78], ['snickers', snickers, 1.77]]) {
    const output = fileURLToPath(new URL(`../../src/assets/people/${name}-mx.glb`, import.meta.url));
    await writeCharacter(await loadCharacter(source), { name, height, output, scratch });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
