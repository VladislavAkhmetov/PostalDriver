import { clamp, mulberry32 } from '../core/math';
import type { RailEmitter, RailSound } from '../world/Railway';

interface RollingVoice {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  level: GainNode;
  pan: StereoPannerNode;
  silentSince: number | null;
}

/** World freight audio, with rolling sources alive only around an audible pass. */
export class FreightPass {
  private diesel: AudioBuffer | null = null;
  private wagonLoop: AudioBuffer | null = null;
  private impacts: AudioBuffer[] | null = null;
  private impactIndex = 0;
  private readonly voices: (RollingVoice | null)[] = [null, null, null];

  constructor(private ctx: AudioContext, private world: AudioNode, private wagonNoise: AudioBuffer) {
    void fetch(`${import.meta.env.BASE_URL}sound-samples/freight-diesel.wav`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => { this.diesel = monoRecording(ctx, buffer); })
      .catch((error) => console.warn('World freight diesel recording unavailable', error));
  }

  update(sound: RailSound, yaw: number): void {
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
    this.roll(0, this.diesel, sound.diesel[0], 0.82, 1, 0, rightX, rightZ, now);
    this.roll(1, this.diesel, sound.diesel[1], 0.76, 0.991, 0.41, rightX, rightZ, now);
    if (sound.wagons.gain > 0) this.wagonLoop ??= loopWagonNoise(this.ctx, this.wagonNoise);
    this.roll(2, this.wagonLoop, sound.wagons, 0.31, 1, 0, rightX, rightZ, now);

    if (sound.hitCount === 0 || sound.joint.gain === 0) return;
    this.impacts ??= [axleImpact(this.ctx, 0), axleImpact(this.ctx, 1), axleImpact(this.ctx, 2), axleImpact(this.ctx, 3)];
    const pan = panAt(sound.joint, rightX, rightZ);
    for (let i = 0; i < sound.hitCount; i++) {
      const level = 0.49 * sound.joint.gain * sound.hitWeights[i];
      // Recover sub-frame onset times with enough look-ahead for the longest drive tick (50 ms).
      const time = now + Math.max(0.005, 0.055 - sound.hitAges[i]);
      this.impact(this.impacts[this.impactIndex++ % this.impacts.length], level, sound.joint.cutoff, pan, time);
    }
  }

  private roll(
    slot: number, buffer: AudioBuffer | null, emitter: RailEmitter, scale: number, tune: number, phase: number,
    rightX: number, rightZ: number, now: number,
  ): void {
    const level = emitter.gain * scale;
    let voice = this.voices[slot];
    if (!buffer || level < 0.0003) {
      if (!voice) return;
      if (voice.silentSince === null) {
        voice.silentSince = now;
        voice.level.gain.setTargetAtTime(0, now, 0.025);
      } else if (now - voice.silentSince >= 0.18) {
        voice.source.stop(now);
        this.voices[slot] = null;
      }
      return;
    }

    const pitch = emitter.pitch * tune;
    const pan = panAt(emitter, rightX, rightZ);
    if (!voice) {
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = pitch;
      voice = this.connect(source, emitter.cutoff, 0, pan);
      source.start(now, (now * tune + buffer.duration * phase) % buffer.duration);
      this.voices[slot] = voice;
    }
    voice.silentSince = null;
    voice.level.gain.setTargetAtTime(level, now, 0.033);
    voice.filter.frequency.setTargetAtTime(emitter.cutoff, now, 0.055);
    voice.pan.pan.setTargetAtTime(pan, now, 0.055);
    voice.source.playbackRate.setTargetAtTime(pitch, now, 0.055);
  }

  private impact(buffer: AudioBuffer, volume: number, cutoff: number, pan: number, time: number): void {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    this.connect(source, cutoff, volume, pan);
    source.start(time);
  }

  private connect(source: AudioBufferSourceNode, cutoff: number, volume: number, pan: number): RollingVoice {
    const filter = this.ctx.createBiquadFilter();
    filter.frequency.value = cutoff;
    filter.Q.value = 0.5;
    const level = this.ctx.createGain();
    level.gain.value = volume;
    const stereo = this.ctx.createStereoPanner();
    stereo.pan.value = pan;
    source.connect(filter).connect(level).connect(stereo).connect(this.world);
    source.onended = () => { source.disconnect(); filter.disconnect(); level.disconnect(); stereo.disconnect(); };
    return { source, filter, level, pan: stereo, silentSince: null };
  }
}

function panAt(emitter: RailEmitter, rightX: number, rightZ: number): number {
  const { dx, dz } = emitter;
  const horizontal = dx * rightX + dz * rightZ;
  return clamp(horizontal / (5 + Math.hypot(dx, dz)), -0.92, 0.92);
}

function monoRecording(ctx: AudioContext, buffer: AudioBuffer): AudioBuffer {
  if (buffer.numberOfChannels === 1) return buffer;
  const mono = ctx.createBuffer(1, buffer.length, buffer.sampleRate);
  const samples = mono.getChannelData(0);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const part = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) samples[i] += part[i] / buffer.numberOfChannels;
  }
  return mono;
}

function loopWagonNoise(ctx: AudioContext, buffer: AudioBuffer): AudioBuffer {
  const overlap = Math.round(buffer.sampleRate * 0.13);
  const samples = buffer.getChannelData(0);
  const loop = ctx.createBuffer(1, samples.length - overlap, buffer.sampleRate);
  const output = loop.getChannelData(0);
  output.set(samples.subarray(overlap));
  // Join the end to the skipped lead-in so the noise keeps rolling across the seam.
  const start = output.length - overlap;
  for (let i = 0; i < overlap; i++) {
    const phase = i / overlap * Math.PI / 2;
    output[start + i] = output[start + i] * Math.cos(phase) + samples[i] * Math.sin(phase);
  }
  return loop;
}

/** A hammer-like contact, a damped wheel/rail body and inharmonic steel modes. */
function axleImpact(ctx: AudioContext, variant: number): AudioBuffer {
  const duration = 0.115;
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil(duration * rate), rate);
  const samples = buffer.getChannelData(0);
  const random = mulberry32(9403 + variant);
  const tune = 0.95 + variant * 0.033;
  let low = 0, peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const phase = t * 2 * Math.PI * tune;
    const noise = random() * 2 - 1;
    low += 0.105 * (noise - low);
    const contact = (0.44 * (noise - low) + 0.86 * low) * Math.exp(-t / 0.004);
    const body = (0.57 * Math.sin(122 * phase) + 0.26 * Math.sin(264 * phase)) * Math.exp(-t / 0.017);
    const steel = 0.22 * Math.sin(821 * phase) * Math.exp(-t / 0.024)
      + 0.19 * Math.sin(1471 * phase) * Math.exp(-t / 0.015)
      + 0.15 * Math.sin(2383 * phase) * Math.exp(-t / 0.011)
      + 0.11 * Math.sin(3427 * phase) * Math.exp(-t / 0.007);
    const attack = Math.min(1, t / 0.001);
    const tail = Math.min(1, Math.max(0, (duration - t) / 0.021));
    samples[i] = (contact + body + steel) * attack * tail;
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  for (let i = 0; i < samples.length; i++) samples[i] *= 0.9 / peak;
  return buffer;
}
