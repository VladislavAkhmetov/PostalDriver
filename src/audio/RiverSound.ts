import { clamp, lerp, mulberry32, pick, rand, smoothstep, type RNG } from '../core/math';
import birdsUrl from '../assets/village/birds.ogg?url';
import beeUrl from '../assets/village/bee.ogg?url';
import { woodlandRecordings, type WoodlandSpecies } from './WoodlandCalls';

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

const CALL_MIX = {
  near: { range: 108, gain: .34, cutoff: [3200, 8200], entry: [1.05, 1.8], pause: [4.4, 7.2] },
  far: { range: 108, gain: .17, cutoff: [2050, 3900], entry: [2.8, 4.3], pause: [7.6, 13] },
  bee: { range: 46, gain: .21, cutoff: [1600, 4200], entry: [12, 17], pause: [29, 48] },
  cuckoo: { range: 120, gain: .34, cutoff: [950, 1620] },
  woodpecker: { range: 86, gain: .38, cutoff: [1400, 3650] },
  oriole: { range: 101, gain: .33, cutoff: [2200, 4400] },
} as const;

type CallKind = keyof typeof CALL_MIX;
type BackgroundKind = Exclude<CallKind, WoodlandSpecies>;

interface CallEmitter<Kind extends CallKind = CallKind> extends Emitter {
  kind: Kind;
  phrases: AudioBuffer[];
  air: BiquadFilterNode;
  nextCallAt?: number;
  lastPhrase?: AudioBuffer;
  playingUntil: number;
}

type ClipRange = readonly [start: number, end: number];

// The recording alternates short, bright whistles with longer, lower trills.
const NEAR_CLIPS: readonly ClipRange[] = [[10.25, 11.17], [14.44, 14.91], [25.05, 26.16], [56.92, 58.13]];
const FAR_CLIPS: readonly ClipRange[] = [[1.91, 3.65], [15.76, 17.71], [41.84, 43.84], [51.67, 52.65]];
const BEE_CLIPS: readonly ClipRange[] = [[.41, 3.88], [15.25, 18.84], [28.7, 32.36]];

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

function recordedPhrases(
  ctx: AudioContext, recording: AudioBuffer, ranges: readonly ClipRange[], fade: number, peakLevel: number,
): AudioBuffer[] {
  const rate = recording.sampleRate;
  const phrases: AudioBuffer[] = [];
  for (const [start, end] of ranges) {
    const offset = Math.round(start * rate);
    const frames = Math.round(end * rate) - offset;
    if (offset + frames > recording.length) continue;

    const phrase = ctx.createBuffer(recording.numberOfChannels, frames, rate);
    const fadeFrames = Math.round(fade * rate);
    let peak = 0;
    for (let channel = 0; channel < phrase.numberOfChannels; channel++) {
      const input = recording.getChannelData(channel);
      const output = phrase.getChannelData(channel);
      for (let i = 0; i < frames; i++) {
        const envelope = smoothstep(0, fadeFrames, Math.min(i, frames - 1 - i));
        output[i] = input[offset + i] * envelope;
        peak = Math.max(peak, Math.abs(output[i]));
      }
    }
    if (peak < .005) continue;
    for (let channel = 0; channel < phrase.numberOfChannels; channel++) {
      const output = phrase.getChannelData(channel);
      for (let i = 0; i < frames; i++) output[i] *= peakLevel / peak;
    }
    phrases.push(phrase);
  }
  return phrases;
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
  private readonly calls: CallEmitter<BackgroundKind>[];
  private readonly woodlandCalls: CallEmitter<WoodlandSpecies>[];
  private readonly voices = new Map<AudioBufferSourceNode, GainNode | undefined>();
  private level = 1;
  private disposed = false;
  private stopped = false;
  private windowWasOpen = false;
  private engineWasOff = false;
  private rainWasHeavy = false;
  private woodlandWasEligible = false;
  private readonly heardSpecies = new Set<WoodlandSpecies>();
  private woodlandNextAt = -Infinity;
  private lastWoodlandCall?: CallEmitter<WoodlandSpecies>;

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
    // The synthesised birds cover the first frames while recordings load, or a failed decode.
    const bright = BRIGHT_CALLS.map(notes => birdPhrase(ctx, notes, .28, random));
    const chatter = CHATTER_CALLS.map(notes => birdPhrase(ctx, notes, .48, random));
    this.calls = [
      this.callEmitter('near', -125, -14, bright),
      this.callEmitter('far', -103, 43, chatter),
      this.callEmitter('near', 78, 13, bright),
      this.callEmitter('far', 104, -44, chatter),
      this.callEmitter('bee', -126, 8, []),
      this.callEmitter('bee', 94, -7, []),
    ];
    // The forest approach and the trees beyond the bridge, within earshot of the tractor at +125 m.
    this.woodlandCalls = [
      this.callEmitter('cuckoo', -126, -49, []),
      this.callEmitter('woodpecker', -118, -22, []),
      this.callEmitter('oriole', -106, 27, []),
      this.callEmitter('cuckoo', 112, 53, []),
      this.callEmitter('woodpecker', 93, -20, []),
      this.callEmitter('oriole', 105, 27, []),
    ];
    for (const { species, url, phrases } of woodlandRecordings) {
      void this.loadRecording(url).then(recording => {
        if (!recording || this.disposed) return;
        this.setPhrases(species, recordedPhrases(ctx, recording, phrases, 0.045, 0.69));
      });
    }
    void this.loadRecording(birdsUrl).then(recording => {
      if (!recording || this.disposed) return;
      this.setPhrases('near', recordedPhrases(ctx, recording, NEAR_CLIPS, .065, .65));
      this.setPhrases('far', recordedPhrases(ctx, recording, FAR_CLIPS, .085, .65));
    });
    void this.loadRecording(beeUrl).then(recording => {
      if (!recording || this.disposed) return;
      this.setPhrases('bee', recordedPhrases(ctx, recording, BEE_CLIPS, .55, .42));
    });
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
      this.woodlandWasEligible = false;
      for (const call of [...this.calls, ...this.woodlandCalls]) {
        call.gain.gain.setTargetAtTime(0, now, .09);
        call.nextCallAt = undefined;
      }
    }
  }

  /** Distance is signed along the route, with negative metres on the forest approach. */
  update(metresFromBridge: number, rain: number, speedKmh: number, windowOpening: number, engineOff: boolean): void {
    if (this.disposed || this.level === 0 || this.ctx.state !== 'running') return;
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

    // Hysteresis keeps tiny speed changes at a stop from repeatedly prompting a bird.
    const stopped = speed * 90 <= (this.stopped ? 4 : 2);
    const windowOpen = opening >= .24;
    const heavyRain = wet >= (this.rainWasHeavy ? .46 : .57);
    const quietCab = windowOpen && (!this.windowWasOpen || (engineOff && !this.engineWasOff));
    const promptBirds = stopped && (!this.stopped || quietCab || (!heavyRain && this.rainWasHeavy));
    this.engineWasOff = engineOff;
    this.stopped = stopped;
    this.windowWasOpen = windowOpen;
    this.rainWasHeavy = heavyRain;

    const birdShelter = lerp(1, .16, smoothstep(.22, .76, wet));
    const beeShelter = 1 - smoothstep(.16, .46, wet);
    this.mixWoodlandCalls(position, opening, birdShelter, speed, !heavyRain, now);
    const woodlandSinging = this.lastWoodlandCall !== undefined && now < this.lastWoodlandCall.playingUntil;
    for (const call of this.calls) {
      const shelter = call.kind === 'bee' ? beeShelter : birdShelter * (woodlandSinging ? .55 : 1);
      this.mixCall(call, this.position(call, position, opening, now), shelter, speed, wet, promptBirds, now);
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

  private callEmitter<Kind extends CallKind>(kind: Kind, along: number, across: number, phrases: AudioBuffer[]): CallEmitter<Kind> {
    const emitter = this.emitter(along, across);
    const air = this.ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = CALL_MIX[kind].cutoff[0];
    air.Q.value = 0;
    air.connect(emitter.gain);
    return { ...emitter, kind, air, phrases, playingUntil: -Infinity };
  }

  private async loadRecording(url: string): Promise<AudioBuffer | null> {
    try {
      const response = await fetch(url);
      if (!response.ok || this.disposed) return null;
      return await this.ctx.decodeAudioData(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  private setPhrases(kind: CallKind, phrases: AudioBuffer[]): void {
    if (!phrases.length) return;
    for (const call of [...this.calls, ...this.woodlandCalls]) {
      if (call.kind === kind) call.phrases = phrases;
    }
  }

  private mixCall(
    call: CallEmitter<BackgroundKind>, distance: number, shelter: number, speed: number, wet: number,
    promptBirds: boolean, now: number,
  ): void {
    const mix = CALL_MIX[call.kind];
    const proximity = this.mixCallLevel(call, distance, shelter, speed, now);

    if (proximity < .08 || shelter < .04 || call.phrases.length === 0) {
      call.nextCallAt = undefined;
      return;
    }

    call.nextCallAt ??= now + lerp(mix.entry[0], mix.entry[1], Math.random());
    if (call.kind === 'near' && promptBirds) {
      call.nextCallAt = Math.min(call.nextCallAt, now + lerp(.65, 1.0, Math.random()));
    }
    if (call.nextCallAt > now || now < call.playingUntil + .32) return;

    this.playCall(call, now);
    call.nextCallAt = call.playingUntil + lerp(mix.pause[0], mix.pause[1], Math.random()) + wet * 5;
  }

  private mixWoodlandCalls(position: number, opening: number, shelter: number, speed: number, mayCall: boolean, now: number): void {
    const candidates: CallEmitter<WoodlandSpecies>[] = [];
    for (const call of this.woodlandCalls) {
      const proximity = this.mixCallLevel(call, this.position(call, position, opening, now), shelter, speed, now);
      if (mayCall && proximity >= .24 && call.phrases.length > 0) candidates.push(call);
    }
    if (!candidates.length) {
      this.woodlandWasEligible = false;
      return;
    }

    // Entering earshot or a clearing shower can arm the timer. Keep the cooldown across both, and across banks.
    if (!this.woodlandWasEligible) {
      this.woodlandWasEligible = true;
      this.woodlandNextAt = Math.max(this.woodlandNextAt, now + rand(Math.random, 7, 14));
    }
    if (now < this.woodlandNextAt) return;

    let fresh = candidates.filter(call => !this.heardSpecies.has(call.kind));
    if (!fresh.length) {
      this.heardSpecies.clear();
      fresh = candidates.filter(call => call.kind !== this.lastWoodlandCall?.kind);
    }
    const call = pick(Math.random, fresh.length ? fresh : candidates);
    this.heardSpecies.add(call.kind);
    this.playCall(call, now);
    this.lastWoodlandCall = call;
    this.woodlandNextAt = call.playingUntil + rand(Math.random, 13, 21);
  }

  private mixCallLevel(call: CallEmitter, distance: number, shelter: number, speed: number, now: number): number {
    const mix = CALL_MIX[call.kind];
    const proximity = 1 - smoothstep(12, mix.range, distance);
    call.air.frequency.setTargetAtTime(lerp(mix.cutoff[0], mix.cutoff[1], proximity), now, .16);
    call.gain.gain.setTargetAtTime(mix.gain * proximity * shelter * (1 - .46 * speed), now, .12);
    return proximity;
  }

  private playCall(call: CallEmitter, now: number): void {
    const phrases = call.phrases;
    const previous = call.lastPhrase && phrases.length > 1 ? phrases.indexOf(call.lastPhrase) : -1;
    const count = previous < 0 ? phrases.length : phrases.length - 1;
    const index = Math.floor(Math.random() * count);
    const phrase = phrases[previous >= 0 && index >= previous ? index + 1 : index];
    this.voice(phrase, call.air).start(now);
    call.lastPhrase = phrase;
    call.playingUntil = now + phrase.duration;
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
