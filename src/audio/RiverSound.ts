import { clamp, lerp, mulberry32, rand, smoothstep, type RNG } from '../core/math';

const SAMPLE_RATE = 24000;
const LOOP_BLEND = 0.16;
const TWO_PI = 2 * Math.PI;

interface Emitter {
  along: number;
  across: number;
  gain: GainNode;
  pan: StereoPannerNode;
}

interface Bed extends Emitter {
  buffer: AudioBuffer;
  playing?: { source: AudioBufferSourceNode; fade: GainNode };
}

interface Bird extends Emitter {
  phrases: AudioBuffer[];
  air: BiquadFilterNode;
  entryDelay: number;
  nextCall?: number;
}

type Note = readonly [at: number, duration: number, fromHz: number, bendHz: number, toHz: number, strength: number];

const BRIGHT_CALLS: readonly Note[][] = [
  [[0, .102, 2380, 3750, 3110, .86], [.151, .135, 2670, 3640, 2260, 1], [.379, .081, 2580, 3240, 2840, .52]],
  [[0, .116, 2400, 3940, 3040, .90], [.180, .161, 2970, 3440, 2130, 1]],
];
const CHATTER_CALLS: readonly Note[][] = [
  [[0, .048, 1900, 3160, 1930, .48], [.073, .061, 2180, 3430, 2070, .75],
    [.157, .054, 2310, 3520, 2070, .90], [.232, .052, 2170, 3280, 1800, .70],
    [.309, .067, 1940, 2940, 1610, .46]],
  [[0, .053, 2080, 3230, 2000, .63], [.078, .067, 2270, 3440, 2140, .85],
    [.166, .073, 2090, 3280, 1760, .72], [.320, .087, 1870, 2790, 1460, .49]],
];

function birdPhrase(ctx: AudioContext, notes: readonly Note[], breath: number, random: RNG): AudioBuffer {
  const [lastStart, lastLength] = notes[notes.length - 1];
  const buffer = ctx.createBuffer(1, Math.ceil((lastStart + lastLength + .02) * SAMPLE_RATE), SAMPLE_RATE);
  const samples = buffer.getChannelData(0);
  for (const [at, duration, from, bend, to, strength] of notes) {
    const start = Math.round(at * SAMPLE_RATE);
    const frames = Math.round(duration * SAMPLE_RATE);
    let phase = 0;
    let air = 0;
    let flutter = 0;
    for (let i = 0; i < frames; i++) {
      const progress = i / frames;
      const noise = 2 * random() - 1;
      air += .24 * (noise - air);
      flutter += .026 * (noise - flutter);
      const frequency = lerp(lerp(from, bend, progress), lerp(bend, to, progress), progress);
      phase += TWO_PI / SAMPLE_RATE * (frequency + 125 * flutter);
      const envelope = smoothstep(0, .18, progress) * (1 - smoothstep(.48, 1, progress));
      const throat = Math.sin(phase) + .24 * Math.sin(phase * 2 + .3) + .05 * Math.sin(phase * 3);
      samples[start + i] = .64 * strength * envelope * (throat * (1 + .35 * flutter) + breath * (noise - air));
    }
  }
  return buffer;
}

/** Blend the continuation of the tail into the head to close the loop at full level. */
function finishLoop(ctx: AudioContext, samples: Float32Array, frames: number): AudioBuffer {
  const buffer = ctx.createBuffer(1, frames, SAMPLE_RATE);
  const data = buffer.getChannelData(0);
  const overlap = samples.length - frames;
  data.set(samples.subarray(0, frames));
  for (let i = 0; i < overlap; i++) {
    data[i] = lerp(samples[frames + i], samples[i], smoothstep(0, overlap - 1, i));
  }
  return buffer;
}

function needlesBuffer(ctx: AudioContext): AudioBuffer {
  const random = mulberry32(603);
  const frames = Math.round(17.5 * SAMPLE_RATE);
  const samples = new Float32Array(frames + LOOP_BLEND * SAMPLE_RATE);
  let body = 0;
  let needles = 0;
  let tips = 0;
  let gust = .25;
  let gustTarget = gust;
  let nextGust = 0;
  for (let i = 0; i < samples.length; i++) {
    if (i === nextGust) {
      gustTarget = rand(random, .12, 1);
      nextGust += Math.round(SAMPLE_RATE * rand(random, .24, 1.7));
    }
    gust += (gustTarget - gust) * .00018;
    const grain = 2 * random() - 1;
    body += .018 * (grain - body);
    needles += .13 * (grain - needles);
    tips += .42 * (grain - tips);
    samples[i] = (needles - body) * (.23 + .83 * gust) + (tips - needles) * .24 * gust * gust;
  }
  return finishLoop(ctx, samples, frames);
}

function addBubble(samples: Float32Array, start: number, pitch: number, strength: number, random: RNG): void {
  const frames = Math.round(SAMPLE_RATE * rand(random, .019, .067));
  const end = Math.min(frames, samples.length - start);
  let coloured = 0;
  let bass = 0;
  let phase = 0;
  for (let i = 0; i < end; i++) {
    const progress = i / frames;
    const envelope = smoothstep(0, .12, progress) * (1 - progress) ** 3;
    coloured += .24 * (2 * random() - 1 - coloured);
    bass += .035 * (coloured - bass);
    phase += TWO_PI / SAMPLE_RATE * pitch * (.85 + .46 * progress);
    const ripple = .18 * Math.sin(phase) + .04 * Math.sin(phase * 1.96);
    samples[start + i] += strength * envelope * (.88 * (coloured - bass) + ripple);
  }
}

function waterBuffer(ctx: AudioContext, seconds: number, pitch: number, seed: number): AudioBuffer {
  const random = mulberry32(seed);
  const frames = Math.round(seconds * SAMPLE_RATE);
  const samples = new Float32Array(frames + LOOP_BLEND * SAMPLE_RATE);
  let current = 0;
  let foam = 0;
  let swell = .55;
  let swellTarget = swell;
  let nextSwell = 0;
  for (let i = 0; i < samples.length; i++) {
    if (i === nextSwell) {
      swellTarget = rand(random, .25, .95);
      nextSwell += Math.round(SAMPLE_RATE * rand(random, .12, .54));
    }
    swell += (swellTarget - swell) * .00065;
    const grain = 2 * random() - 1;
    current += .036 * (grain - current);
    foam += .24 * (grain - foam);
    samples[i] = swell * (1.35 * current + .54 * (foam - current));
  }

  const length = samples.length / SAMPLE_RATE;
  for (let time = .05; time < length; time += rand(random, .14, .47)) {
    const size = rand(random, .34, 1);
    const count = Math.round(rand(random, 4, 10));
    for (let i = 0; i < count; i++) {
      const start = Math.round((time + i * rand(random, .012, .035)) * SAMPLE_RATE);
      const frequency = pitch * rand(random, .4, 1.9);
      addBubble(samples, start, frequency, size * rand(random, .3, .85), random);
    }
  }
  return finishLoop(ctx, samples, frames);
}

/** Local ambience for the bridge road. Connect to a mix bus upstream of the output. */
export class RiverSound {
  private readonly cabin: BiquadFilterNode;
  private readonly transmission: GainNode;
  private readonly master: GainNode;
  private readonly needles: Bed;
  private readonly water: Bed[];
  private readonly beds: Bed[];
  private readonly birds: Bird[];
  private readonly voices = new Map<AudioBufferSourceNode, GainNode | undefined>();
  private level = 1;
  private disposed = false;

  constructor(private readonly ctx: AudioContext, output: AudioNode = ctx.destination) {
    this.cabin = ctx.createBiquadFilter();
    this.cabin.type = 'lowpass';
    this.cabin.frequency.value = 1500;
    this.cabin.Q.value = 0;
    this.transmission = ctx.createGain();
    this.transmission.gain.value = .5;
    this.master = ctx.createGain();
    this.cabin.connect(this.transmission).connect(this.master).connect(output);

    this.needles = { ...this.emitter(-117, -13), buffer: needlesBuffer(ctx) };
    this.water = [
      { ...this.emitter(-10, -11), buffer: waterBuffer(ctx, 13.7, 310, 73) },
      { ...this.emitter(12, 17), buffer: waterBuffer(ctx, 15.1, 490, 201) },
    ];
    this.beds = [this.needles, ...this.water];

    const random = mulberry32(731);
    this.birds = [
      this.bird(-127, -15, .38, BRIGHT_CALLS.map(notes => birdPhrase(ctx, notes, .28, random))),
      this.bird(-92, 22, 1.32, CHATTER_CALLS.map(notes => birdPhrase(ctx, notes, .48, random))),
    ];
  }

  setLevel(gain: number): void {
    if (this.disposed || this.ctx.state === 'closed') return;
    const level = Number.isFinite(gain) ? clamp(gain, 0, 1) : 0;
    if (this.level === level) return;
    this.level = level;
    const now = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(level, now, .045);
    if (level === 0) {
      for (const bed of this.beds) this.fadeOutBed(bed, now);
      for (const bird of this.birds) {
        bird.gain.gain.setTargetAtTime(0, now, .09);
        bird.nextCall = undefined;
      }
    }
  }

  /** Distance is signed along the route, with negative metres on the forest approach. */
  update(dt: number, metresFromBridge: number, rain: number, speedKmh: number, windowOpening: number): void {
    if (this.disposed || this.level === 0 || this.ctx.state !== 'running') return;
    // One long frame should never exhaust a call timer or fast-forward the scene.
    const step = Number.isFinite(dt) ? clamp(dt, 0, .12) : 0;
    const position = Number.isFinite(metresFromBridge) ? metresFromBridge : Infinity;
    const wet = Number.isFinite(rain) ? clamp(rain, 0, 1) : 0;
    const speed = Number.isFinite(speedKmh) ? clamp(Math.abs(speedKmh) / 90, 0, 1) : 0;
    const opening = Number.isFinite(windowOpening) ? clamp(windowOpening, 0, 1) : 0;
    const now = this.ctx.currentTime;
    this.cabin.frequency.setTargetAtTime(lerp(1500, 7900, opening), now, .14);
    this.transmission.gain.setTargetAtTime(lerp(.5, 1.08, Math.sqrt(opening)), now, .14);

    const needlesDistance = this.position(this.needles, position, opening, now);
    const forest = 1 - smoothstep(15, 64, needlesDistance);
    this.mixBed(this.needles, forest * (.31 + wet * .045 + speed * .045), now);
    for (const water of this.water) {
      const distance = this.position(water, position, opening, now);
      const proximity = 1 - smoothstep(8, 68, distance);
      this.mixBed(water, proximity * (.38 + wet * .065) * (1 - .23 * speed), now);
    }

    const shelter = 1 - smoothstep(.12, .62, wet);
    for (const bird of this.birds) {
      const distance = this.position(bird, position, opening, now);
      const proximity = 1 - smoothstep(12, 74, distance);
      const audible = proximity * shelter;
      bird.air.frequency.setTargetAtTime(lerp(2750, 7600, proximity), now, .16);
      bird.gain.gain.setTargetAtTime(.18 * audible * (1 - .3 * speed), now, .12);

      if (audible < .10) {
        bird.nextCall = undefined;
      } else if (bird.nextCall === undefined) {
        bird.nextCall = bird.entryDelay + Math.random() * .45;
      } else {
        bird.nextCall -= step;
        if (bird.nextCall <= 0) {
          const phrase = bird.phrases[Math.floor(Math.random() * bird.phrases.length)];
          const source = this.voice(phrase, bird.air);
          source.playbackRate.value = .94 + Math.random() * .12;
          source.start(now);
          bird.nextCall = 4.7 + Math.random() * 4 + wet * 3;
        }
      }
    }
  }

  /** Release the graph when leaving the scene permanently. The caller owns the context. */
  dispose(): void {
    if (this.disposed) return;
    this.setLevel(0);
    this.disposed = true;
    if (this.ctx.state !== 'running') {
      for (const bed of this.beds) bed.playing = undefined;
      for (const source of this.voices.keys()) {
        if (this.ctx.state !== 'closed') source.stop();
        this.releaseVoice(source);
      }
    }
    if (this.voices.size === 0) this.master.disconnect();
  }

  private emitter(along: number, across: number): Emitter {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    const pan = this.ctx.createStereoPanner();
    gain.connect(pan).connect(this.cabin);
    return { along, across, gain, pan };
  }

  private bird(along: number, across: number, entryDelay: number, phrases: AudioBuffer[]): Bird {
    const emitter = this.emitter(along, across);
    const air = this.ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = 5000;
    air.Q.value = 0;
    air.connect(emitter.gain);
    return { ...emitter, air, phrases, entryDelay };
  }

  private position(emitter: Emitter, position: number, opening: number, now: number): number {
    const distance = Math.hypot(emitter.along - position, emitter.across);
    const pan = (emitter.across / distance) * lerp(.48, .87, opening) - .07 * opening;
    emitter.pan.pan.setTargetAtTime(pan, now, .11);
    return distance;
  }

  private mixBed(bed: Bed, gain: number, now: number): void {
    bed.gain.gain.setTargetAtTime(gain, now, .16);
    if (gain === 0) {
      this.fadeOutBed(bed, now);
    } else if (!bed.playing) {
      const fade = this.ctx.createGain();
      fade.gain.value = 0;
      const source = this.voice(bed.buffer, bed.gain, fade);
      source.loop = true;
      bed.playing = { source, fade };
      source.start(now, Math.random() * bed.buffer.duration);
      fade.gain.setTargetAtTime(1, now, .09);
    }
  }

  private fadeOutBed(bed: Bed, now: number): void {
    const playing = bed.playing;
    if (!playing) return;
    bed.playing = undefined;
    playing.fade.gain.setTargetAtTime(0, now, .074);
    playing.source.stop(now + .68);
  }

  private voice(buffer: AudioBuffer, dest: AudioNode, fade?: GainNode): AudioBufferSourceNode {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    if (fade) source.connect(fade).connect(dest);
    else source.connect(dest);
    this.voices.set(source, fade);
    source.onended = () => {
      this.releaseVoice(source);
      if (this.disposed && this.voices.size === 0) this.master.disconnect();
    };
    return source;
  }

  private releaseVoice(source: AudioBufferSourceNode): void {
    source.onended = null;
    source.disconnect();
    this.voices.get(source)?.disconnect();
    this.voices.delete(source);
  }
}
