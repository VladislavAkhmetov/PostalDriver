import { clamp } from '../core/math';
import type { RailEmitter, RailSound } from '../world/Railway';

interface RollingVoice {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  level: GainNode;
  pan: StereoPannerNode;
}

/** Recorded freight and crossing audio through the exterior mix. */
export class FreightPass {
  private diesel: AudioBuffer | null = null;
  private rolling: AudioBuffer | null = null;
  private bell: AudioBuffer | null = null;
  private horn: AudioBuffer | null = null;
  private readonly impacts: AudioBuffer[] = [];
  private lastImpact = -1;
  private readonly voices: (RollingVoice | null)[] = [null, null, null, null];

  constructor(private ctx: AudioContext, private world: AudioNode) {
    void this.loadRecording('freight-diesel.wav').then((buffer) => { this.diesel = buffer; });
    void this.loadRecording('rail/rolling.wav').then((buffer) => { this.rolling = buffer; });
    void this.loadRecording('rail/crossing-bell.wav').then((buffer) => { this.bell = buffer; });
    void this.loadRecording('rail/horn.wav').then((buffer) => { this.horn = buffer; });
    for (let i = 1; i <= 4; i++) {
      void this.loadRecording(`rail/joint-${i}.wav`).then((buffer) => {
        if (buffer) this.impacts.push(buffer);
      });
    }
  }

  private async loadRecording(file: string): Promise<AudioBuffer | null> {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}sound-samples/${file}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = await this.ctx.decodeAudioData(await response.arrayBuffer());
      return monoRecording(this.ctx, buffer);
    } catch (error) {
      console.warn('World freight recording unavailable', file, error);
      return null;
    }
  }

  update(sound: RailSound, yaw: number): void {
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
    this.roll(0, this.diesel, sound.diesel[0], 0.82, 1, 0, rightX, rightZ, now);
    this.roll(1, this.diesel, sound.diesel[1], 0.76, 0.991, 0.41, rightX, rightZ, now);
    this.roll(2, this.rolling, sound.wagons, 0.72, 1, 0, rightX, rightZ, now);
    this.roll(3, this.bell, sound.bell, 0.19, 1, null, rightX, rightZ, now);
    // Railway emits one positive horn value on the approach frame.
    if (this.horn && sound.horn.gain > 0) {
      const horn = sound.horn;
      this.playOnce(this.horn, 0.52 * horn.gain, horn.cutoff, 0.7 * panAt(horn, rightX, rightZ), now);
    }

    if (sound.hitCount === 0 || sound.joint.gain === 0 || this.impacts.length === 0) return;
    const pan = panAt(sound.joint, rightX, rightZ);
    for (let i = 0; i < sound.hitCount; i++) {
      const level = 0.96 * sound.joint.gain * sound.hitWeights[i];
      // Recover sub-frame onset times with enough look-ahead for the longest drive tick (50 ms).
      const time = now + Math.max(0.005, 0.055 - sound.hitAges[i]);
      // Vary the steel impact on successive axles while preserving the bogie's timing.
      const count = this.impacts.length;
      const choices = this.lastImpact < 0 ? count : Math.max(1, count - 1);
      this.lastImpact = (this.lastImpact + 1 + Math.floor(Math.random() * choices)) % count;
      this.playOnce(this.impacts[this.lastImpact], level, sound.joint.cutoff, pan, time);
    }
  }

  private roll(
    slot: number, buffer: AudioBuffer | null, emitter: RailEmitter, scale: number, tune: number, phase: number | null,
    rightX: number, rightZ: number, now: number,
  ): void {
    const level = emitter.gain * scale;
    let voice = this.voices[slot];
    if (!buffer || level < 0.0003) {
      if (!voice) return;
      const stop = now + 0.18;
      voice.level.gain.setTargetAtTime(0, now, 0.025);
      voice.level.gain.setValueAtTime(0, stop);
      voice.source.stop(stop);
      this.voices[slot] = null;
      return;
    }

    const pitch = emitter.pitch * tune;
    const pan = panAt(emitter, rightX, rightZ);
    if (!voice) {
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = pitch;
      voice = this.connect(source, emitter.cutoff, pan);
      source.start(now, phase === null ? 0 : (now * tune + buffer.duration * phase) % buffer.duration);
      this.voices[slot] = voice;
    }
    voice.level.gain.setTargetAtTime(level, now, 0.033);
    voice.filter.frequency.setTargetAtTime(emitter.cutoff, now, 0.055);
    voice.pan.pan.setTargetAtTime(pan, now, 0.055);
    voice.source.playbackRate.setTargetAtTime(pitch, now, 0.055);
  }

  private playOnce(buffer: AudioBuffer, volume: number, cutoff: number, pan: number, time: number): void {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const { level } = this.connect(source, cutoff, pan);
    const end = time + buffer.duration;
    const fade = Math.min(0.002, buffer.duration / 2);
    level.gain.setValueAtTime(0, time);
    level.gain.linearRampToValueAtTime(volume, time + fade);
    level.gain.setValueAtTime(volume, end - fade);
    level.gain.linearRampToValueAtTime(0, end);
    source.start(time);
  }

  private connect(source: AudioBufferSourceNode, cutoff: number, pan: number): RollingVoice {
    const filter = this.ctx.createBiquadFilter();
    filter.frequency.value = cutoff;
    filter.Q.value = 0.5;
    const level = this.ctx.createGain();
    level.gain.value = 0;
    const stereo = this.ctx.createStereoPanner();
    stereo.pan.value = pan;
    source.connect(filter).connect(level).connect(stereo).connect(this.world);
    source.onended = () => { source.disconnect(); filter.disconnect(); level.disconnect(); stereo.disconnect(); };
    return { source, filter, level, pan: stereo };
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
