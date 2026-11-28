import cuckoo from '../assets/village/woodland/cuckoo.mp3?url';
import woodpecker from '../assets/village/woodland/woodpecker.mp3?url';
import oriole from '../assets/village/woodland/oriole.mp3?url';

/** Two field takes per file. Ranges are in seconds after gapless decoding. */
export const woodlandRecordings = [
  { species: 'cuckoo', url: cuckoo, phrases: [[0, 3], [3, 8.3]] },
  { species: 'woodpecker', url: woodpecker, phrases: [[0, 1.05], [1.05, 2.2]] },
  { species: 'oriole', url: oriole, phrases: [[0, 1.7], [1.7, 3.35]] },
] as const;

export type WoodlandSpecies = typeof woodlandRecordings[number]['species'];
