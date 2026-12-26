import { needsAudioResume } from './resume';
import {
  getFunnyVoicePreset,
  type FunnyVoiceId,
} from './funnyVoicePresets';

const workletReady = new WeakMap<AudioContext, Promise<boolean>>();

function loadBitcrusherWorklet(ctx: AudioContext): Promise<boolean> {
  if (!ctx.audioWorklet?.addModule) return Promise.resolve(false);
  const cached = workletReady.get(ctx);
  if (cached) return cached;
  const p = ctx.audioWorklet
    .addModule('/worklets/bitcrusher-processor.js')
    .then(() => true)
    .catch(() => false);
  workletReady.set(ctx, p);
  return p;
}

function makeDriveCurve(amount: number, asymmetric = false, hardClip = false): Float32Array<ArrayBuffer> {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const k = Math.max(0.5, amount * 42);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    if (hardClip) {
      curve[i] = Math.max(-0.42, Math.min(0.42, x * (1 + amount * 5.2))) * 2.1;
    } else if (asymmetric) {
      const shaped = x >= 0 ? Math.tanh(x * (1 + k * 0.16)) : Math.tanh(x * (1 + k * 0.08)) * 0.88;
      curve[i] = shaped;
    } else {
      curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
    }
  }
  return curve;
}

function makeQuantizeCurve(levels = 8): Float32Array<ArrayBuffer> {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.round(x * levels) / levels;
  }
  return curve;
}

function buildImpulse(
  ctx: AudioContext,
  durationSec: number,
  kind: 'cabin' | 'cavern' | 'icy-hall'
): AudioBuffer {
  const sr = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sr * durationSec));
  const buf = ctx.createBuffer(2, length, sr);
  const decay = kind === 'cabin' ? 4.4 : kind === 'cavern' ? 2.4 : 2.1;

  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    let seed = 1337 + ch * 7919 + Math.round(durationSec * 100);
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      if (kind === 'cavern') {
        lp = lp * 0.84 + white * 0.16;
        data[i] = lp * env;
      } else if (kind === 'cabin') {
        lp = lp * 0.55 + white * 0.45;
        data[i] = lp * env;
      } else {
        // Icy hall: airy high-passed tail
        const hp = white - lp;
        lp = lp * 0.65 + white * 0.35;
        data[i] = hp * env * 0.85;
      }
    }
  }
  return buf;
}

function buildNoiseBuffer(ctx: AudioContext, seconds = 2): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, len, sr);
  const data = buf.getChannelData(0);
  let seed = 987654321;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buf;
}

function makePitchBuffers(
  ctx: AudioContext,
  semitones: number,
  windowSec = 0.085
): { d1: AudioBuffer; d2: AudioBuffer; g1: AudioBuffer; g2: AudioBuffer } {
  const ratio = Math.pow(2, semitones / 12);
  const diff = Math.abs(ratio - 1);
  // Delay sweep speed = |1 - ratio|, so buffer loop period T = windowSec / diff
  const loopSec = Math.max(0.055, Math.min(0.45, windowSec / Math.max(0.18, diff)));
  const len = Math.max(256, Math.floor(ctx.sampleRate * loopSec));

  const d1 = ctx.createBuffer(1, len, ctx.sampleRate);
  const d2 = ctx.createBuffer(1, len, ctx.sampleRate);
  const g1 = ctx.createBuffer(1, len, ctx.sampleRate);
  const g2 = ctx.createBuffer(1, len, ctx.sampleRate);
  const d1d = d1.getChannelData(0);
  const d2d = d2.getChannelData(0);
  const g1d = g1.getChannelData(0);
  const g2d = g2.getChannelData(0);

  const pitchUp = ratio >= 1;
  const basePad = 0.008;
  const depth = Math.min(0.095, windowSec);

  for (let i = 0; i < len; i++) {
    const p1 = i / len;
    const p2 = (p1 + 0.5) % 1;
    // Pitch UP sweeps delay DOWN; Pitch DOWN sweeps delay UP
    d1d[i] = basePad + (pitchUp ? depth * (1 - p1) : depth * p1);
    d2d[i] = basePad + (pitchUp ? depth * (1 - p2) : depth * p2);
    // Complementary raised-cosine Hann crossfade: w(p) + w(p + 0.5) === 1
    g1d[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * p1);
    g2d[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * p2);
  }
  return { d1, d2, g1, g2 };
}

export type SoloTestState = 'idle' | 'recording' | 'playing';

export interface VoiceFxStateSnapshot {
  preset: FunnyVoiceId;
  intensity: number;
  monitor: boolean;
  soloState: SoloTestState;
  hasSoloClip: boolean;
  soloSecLeft: number;
  workletMode: 'idle' | 'worklet' | 'fallback';
}

/**
 * Unified real-time Web Audio DSP engine for the 10 Funny Character Voices.
 * - Live WebRTC call mic processing + click-free setTargetAtTime transitions
 * - Master brickwall limiter (-1.5dB, 20:1) to prevent pops/clipping on preset switch
 * - Self-Monitor (Headphones) strictly OFF by default
 * - 10-second Solo Record & Loop Preview (in-memory only, zero uploads)
 * - CSP-safe static AudioWorklet bitcrusher with fallback quantizer
 */
export class VoiceFxEngine {
  private preset: FunnyVoiceId = 'off';
  private intensity = 0.85;
  private monitor = false;
  private workletMode: 'idle' | 'worklet' | 'fallback' = 'idle';

  private ctx: AudioContext | null = null;
  private rawMicTrack: MediaStreamTrack | null = null;
  private liveSrc: MediaStreamAudioSourceNode | null = null;
  private liveDest: MediaStreamAudioDestinationNode | null = null;
  private inputBus: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private monitorGain: GainNode | null = null;
  private activeBranchCleanup: (() => void) | null = null;
  private irCache = new Map<string, AudioBuffer>();
  private noiseCache: AudioBuffer | null = null;
  private squelchTimer = 0;

  // 10s Solo Record & Loop Preview (strictly in RAM)
  private soloState: SoloTestState = 'idle';
  private soloBuffer: AudioBuffer | null = null;
  private soloSource: AudioBufferSourceNode | null = null;
  private soloMediaRecorder: MediaRecorder | null = null;
  private soloTempStream: MediaStream | null = null;
  private soloCountdownTimer: number | null = null;
  private soloSecLeft = 0;
  private buildSeq = 0;

  private listeners = new Set<(snap: VoiceFxStateSnapshot) => void>();

  onStateChange(cb: (snap: VoiceFxStateSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  getSnapshot(): VoiceFxStateSnapshot {
    return {
      preset: this.preset,
      intensity: this.intensity,
      monitor: this.monitor,
      soloState: this.soloState,
      hasSoloClip: Boolean(this.soloBuffer),
      soloSecLeft: this.soloSecLeft,
      workletMode: this.workletMode,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
  }

  getPreset(): FunnyVoiceId {
    return this.preset;
  }

  getIntensity(): number {
    return this.intensity;
  }

  isMonitorOn(): boolean {
    return this.monitor;
  }

  private ensureGraph(ctx: AudioContext): {
    inputBus: GainNode;
    dryGain: GainNode;
    wetGain: GainNode;
    limiter: DynamicsCompressorNode;
    monitorGain: GainNode;
    liveDest: MediaStreamAudioDestinationNode;
  } {
    if (this.ctx !== ctx || !this.inputBus || !this.dryGain || !this.wetGain || !this.limiter || !this.monitorGain || !this.liveDest) {
      this.teardownGraph();
      this.ctx = ctx;

      const inputBus = ctx.createGain();
      inputBus.gain.value = 1;

      const dryGain = ctx.createGain();
      dryGain.gain.value = 1;

      const wetGain = ctx.createGain();
      wetGain.gain.value = 0;

      // Brickwall master limiter prevents clipping when switching Chipmunk -> Megaphone -> Cave Giant
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 1;

      const monitorGain = ctx.createGain();
      monitorGain.gain.value = this.monitor ? 0.9 : 0;

      const liveDest = ctx.createMediaStreamDestination();

      inputBus.connect(dryGain);
      dryGain.connect(limiter);
      wetGain.connect(limiter);
      limiter.connect(masterGain);
      masterGain.connect(liveDest);
      masterGain.connect(monitorGain);
      monitorGain.connect(ctx.destination);

      this.inputBus = inputBus;
      this.dryGain = dryGain;
      this.wetGain = wetGain;
      this.limiter = limiter;
      this.masterGain = masterGain;
      this.monitorGain = monitorGain;
      this.liveDest = liveDest;
    }

    return {
      inputBus: this.inputBus,
      dryGain: this.dryGain,
      wetGain: this.wetGain,
      limiter: this.limiter,
      monitorGain: this.monitorGain,
      liveDest: this.liveDest,
    };
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.noiseCache || this.noiseCache.sampleRate !== ctx.sampleRate) {
      this.noiseCache = buildNoiseBuffer(ctx, 2);
    }
    return this.noiseCache;
  }

  private getImpulse(ctx: AudioContext, type: 'cabin' | 'cavern' | 'icy-hall', sec: number): AudioBuffer {
    const key = `${type}-${sec}-${ctx.sampleRate}`;
    let buf = this.irCache.get(key);
    if (!buf) {
      buf = buildImpulse(ctx, sec, type);
      this.irCache.set(key, buf);
    }
    return buf;
  }

  private smoothMix(dry: number, wet: number): void {
    if (!this.ctx || !this.dryGain || !this.wetGain) return;
    const t = this.ctx.currentTime;
    this.dryGain.gain.cancelScheduledValues(t);
    this.wetGain.gain.cancelScheduledValues(t);
    this.dryGain.gain.setTargetAtTime(dry, t, 0.025);
    this.wetGain.gain.setTargetAtTime(wet, t, 0.025);
  }

  private triggerSquelch(ctx: AudioContext, target: AudioNode, strength = 0.09): void {
    const nowMs = Date.now();
    if (nowMs - this.squelchTimer < 2200) return;
    this.squelchTimer = nowMs;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, t);
    osc.frequency.setValueAtTime(1640, t + 0.045);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(strength, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    osc.connect(g);
    g.connect(target);
    osc.start(t);
    osc.stop(t + 0.12);
    osc.onended = () => {
      try {
        osc.disconnect();
        g.disconnect();
      } catch {}
    };
  }

  /**
   * Attaches the live raw mic track and returns a processed MediaStreamTrack
   * (or the original raw track directly when bypassed with `off`).
   */
  attachLiveMic(ctx: AudioContext, rawTrack: MediaStreamTrack): MediaStreamTrack {
    this.rawMicTrack = rawTrack;
    try {
      this.liveSrc?.disconnect();
    } catch {}
    this.liveSrc = null;

    if (this.preset === 'off' && this.soloState === 'idle') {
      return rawTrack;
    }

    const { inputBus, liveDest } = this.ensureGraph(ctx);
    const src = ctx.createMediaStreamSource(new MediaStream([rawTrack]));
    src.connect(inputBus);
    this.liveSrc = src;
    void this.rebuildActiveBranch(ctx);
    return liveDest.stream.getAudioTracks()[0];
  }

  detachLiveMic(): void {
    try {
      this.liveSrc?.disconnect();
    } catch {}
    this.liveSrc = null;
    this.rawMicTrack = null;
    if (this.soloState === 'idle') {
      this.clearBranch();
      this.smoothMix(1, 0);
    }
  }

  async setPreset(ctx: AudioContext | null, id: FunnyVoiceId): Promise<MediaStreamTrack | null> {
    this.preset = id;
    if (!ctx) {
      this.emit();
      return this.rawMicTrack;
    }
    if (needsAudioResume(ctx.state)) {
      await ctx.resume().catch(() => {});
    }

    if (id === 'off') {
      this.clearBranch();
      this.smoothMix(1, 0);
      this.workletMode = 'idle';
      this.emit();
      return this.rawMicTrack;
    }

    const { liveDest } = this.ensureGraph(ctx);
    if (this.rawMicTrack && !this.liveSrc) {
      const src = ctx.createMediaStreamSource(new MediaStream([this.rawMicTrack]));
      src.connect(this.inputBus!);
      this.liveSrc = src;
    }
    await this.rebuildActiveBranch(ctx);
    this.emit();
    return this.rawMicTrack ? liveDest.stream.getAudioTracks()[0] : null;
  }

  setIntensity(value01: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value01) ? value01 : 0.85));
    this.intensity = clamped;
    if (this.preset !== 'off' && this.ctx) {
      const preset = getFunnyVoicePreset(this.preset);
      if (preset) {
        const dryMix = preset.ringModHz || preset.pitchSemitones !== 0 ? 1 - clamped * 0.92 : 1 - clamped * 0.88;
        this.smoothMix(dryMix, clamped * preset.makeupGain);
      }
    }
    this.emit();
  }

  setMonitor(on: boolean, ctx?: AudioContext | null): void {
    this.monitor = on;
    const activeCtx = ctx ?? this.ctx;
    if (activeCtx && this.monitorGain) {
      const t = activeCtx.currentTime;
      this.monitorGain.gain.cancelScheduledValues(t);
      this.monitorGain.gain.setTargetAtTime(on ? 0.88 : 0, t, 0.025);
    }
    this.emit();
  }

  private clearBranch(): void {
    this.buildSeq++;
    try {
      this.activeBranchCleanup?.();
    } catch {}
    this.activeBranchCleanup = null;
  }

  private async rebuildActiveBranch(ctx: AudioContext): Promise<void> {
    this.clearBranch();
    const mySeq = this.buildSeq;
    const preset = getFunnyVoicePreset(this.preset);
    if (!preset) {
      this.smoothMix(1, 0);
      this.workletMode = 'idle';
      return;
    }

    const { inputBus, wetGain } = this.ensureGraph(ctx);
    const extras: AudioNode[] = [];
    const stops: Array<() => void> = [];
    const timers: number[] = [];

    const registerCleanup = () => {
      this.activeBranchCleanup = () => {
        for (const id of timers) window.clearInterval(id);
        for (const fn of stops) fn();
        for (const n of extras) {
          try {
            n.disconnect();
          } catch {}
        }
      };
    };

    const connectChain = (prev: AudioNode, next: AudioNode): AudioNode => {
      prev.connect(next);
      extras.push(next);
      return next;
    };

    let cursor: AudioNode = inputBus;

    // 1. Optional pitch shifter (dual Hann-window fractional delay grains)
    if (Math.abs(preset.pitchSemitones) > 0.05 || preset.pitchWobbleHz) {
      const d1 = ctx.createDelay(0.45);
      const d2 = ctx.createDelay(0.45);
      const g1 = ctx.createGain();
      const g2 = ctx.createGain();
      const sum = ctx.createGain();
      g1.gain.value = 0;
      g2.gain.value = 0;
      sum.gain.value = 1;

      const shiftSt = Math.abs(preset.pitchSemitones) > 0.05 ? preset.pitchSemitones : 0;
      const bufs = makePitchBuffers(ctx, shiftSt || 0.25);

      const startLoop = (buffer: AudioBuffer, param: AudioParam) => {
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.loop = true;
        node.connect(param);
        node.start();
        stops.push(() => {
          try {
            node.stop();
            node.disconnect();
          } catch {}
        });
      };

      startLoop(bufs.d1, d1.delayTime);
      startLoop(bufs.d2, d2.delayTime);
      startLoop(bufs.g1, g1.gain);
      startLoop(bufs.g2, g2.gain);

      if (preset.pitchWobbleHz && preset.pitchWobbleDepth) {
        const wob = ctx.createOscillator();
        wob.type = 'sine';
        wob.frequency.value = preset.pitchWobbleHz;
        const wobAmt = ctx.createGain();
        wobAmt.gain.value = preset.pitchWobbleDepth;
        wob.connect(wobAmt);
        wobAmt.connect(d1.delayTime);
        wobAmt.connect(d2.delayTime);
        wob.start();
        extras.push(wobAmt);
        stops.push(() => {
          try {
            wob.stop();
            wob.disconnect();
          } catch {}
        });
      }

      cursor.connect(d1);
      cursor.connect(d2);
      d1.connect(g1);
      d2.connect(g2);
      g1.connect(sum);
      g2.connect(sum);
      extras.push(d1, d2, g1, g2, sum);
      cursor = sum;
    }

    // 2. EQ & formant shaping stack
    for (const band of preset.eq) {
      const f = ctx.createBiquadFilter();
      f.type = band.type;
      f.frequency.value = band.freq;
      if (band.gainDb !== undefined) f.gain.value = band.gainDb;
      if (band.q !== undefined) f.Q.value = band.q;
      cursor = connectChain(cursor, f);
    }

    // Optional formant emphasis tilt
    if (Math.abs(preset.formantShift) > 0.02) {
      const formant = ctx.createBiquadFilter();
      formant.type = 'peaking';
      formant.frequency.value = preset.formantShift > 0 ? 2800 : 480;
      formant.Q.value = 1.1;
      formant.gain.value = Math.sign(preset.formantShift) * Math.min(8, Math.abs(preset.formantShift) * 20);
      cursor = connectChain(cursor, formant);
    }

    // 3. True AudioWorklet Bitcrusher (8-Bit Glitch) with graceful WaveShaper fallback
    if (preset.bitcrushBits && preset.bitcrushDownsample) {
      const ok = await loadBitcrusherWorklet(ctx);
      if (mySeq !== this.buildSeq) return;
      if (ok && typeof AudioWorkletNode !== 'undefined') {
        try {
          const crusher = new AudioWorkletNode(ctx, 'bitcrusher-processor', {
            parameterData: {
              bits: preset.bitcrushBits,
              downsample: preset.bitcrushDownsample,
              mix: 1,
            },
          });
          cursor = connectChain(cursor, crusher);
          this.workletMode = 'worklet';
        } catch {
          const fallbackShaper = ctx.createWaveShaper();
          fallbackShaper.curve = makeQuantizeCurve(6);
          cursor = connectChain(cursor, fallbackShaper);
          this.workletMode = 'fallback';
        }
      } else {
        const fallbackShaper = ctx.createWaveShaper();
        fallbackShaper.curve = makeQuantizeCurve(6);
        cursor = connectChain(cursor, fallbackShaper);
        this.workletMode = 'fallback';
      }
    } else {
      this.workletMode = 'idle';
    }

    // 4. Ring Modulator + Metallic Comb (Robot)
    if (preset.ringModHz) {
      const modGain = ctx.createGain();
      modGain.gain.value = 0; // Multiplied purely by sine carrier
      const carrier = ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.value = preset.ringModHz;
      carrier.connect(modGain.gain);
      carrier.start();
      stops.push(() => {
        try {
          carrier.stop();
          carrier.disconnect();
        } catch {}
      });
      cursor = connectChain(cursor, modGain);

      if (preset.combDelayMs && preset.combFeedback) {
        const comb = ctx.createDelay(0.08);
        comb.delayTime.value = preset.combDelayMs / 1000;
        const cfb = ctx.createGain();
        cfb.gain.value = preset.combFeedback;
        const combMix = ctx.createGain();
        combMix.gain.value = 0.85;
        cursor.connect(comb);
        comb.connect(cfb);
        cfb.connect(comb);
        comb.connect(combMix);
        cursor.connect(combMix);
        extras.push(comb, cfb, combMix);
        cursor = combMix;
      }
    }

    // 5. Dual Allpass Phaser Sweep (Alien)
    if (preset.phaserLfoHz && preset.phaserDepth) {
      const ap1 = ctx.createBiquadFilter();
      ap1.type = 'allpass';
      ap1.frequency.value = 900;
      ap1.Q.value = 3.2;
      const ap2 = ctx.createBiquadFilter();
      ap2.type = 'allpass';
      ap2.frequency.value = 1850;
      ap2.Q.value = 3.4;
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = preset.phaserLfoHz;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = preset.phaserDepth;
      lfo.connect(lfoGain);
      lfoGain.connect(ap1.frequency);
      lfoGain.connect(ap2.frequency);
      lfo.start();
      stops.push(() => {
        try {
          lfo.stop();
          lfo.disconnect();
        } catch {}
      });
      const phSum = ctx.createGain();
      phSum.gain.value = 0.85;
      cursor.connect(ap1);
      ap1.connect(ap2);
      ap2.connect(phSum);
      cursor.connect(phSum);
      extras.push(ap1, ap2, lfoGain, phSum);
      cursor = phSum;
    }

    // 6. Drive / Asymmetric Rasp / Hard-Clipped Radio Compression
    if (preset.drive > 0 || preset.hardClipRadio) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDriveCurve(preset.drive, preset.asymmetricDrive, preset.hardClipRadio);
      shaper.oversample = '2x';
      cursor = connectChain(cursor, shaper);

      if (preset.hardClipRadio) {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -24;
        comp.ratio.value = 14;
        comp.attack.value = 0.002;
        comp.release.value = 0.06;
        cursor = connectChain(cursor, comp);
      }
    }

    // 7. Tremolo (Ghost)
    if (preset.tremoloHz && preset.tremoloDepth) {
      const tremGain = ctx.createGain();
      tremGain.gain.value = 1 - preset.tremoloDepth * 0.5;
      const tremOsc = ctx.createOscillator();
      tremOsc.type = 'sine';
      tremOsc.frequency.value = preset.tremoloHz;
      const tremAmt = ctx.createGain();
      tremAmt.gain.value = preset.tremoloDepth * 0.5;
      tremOsc.connect(tremAmt);
      tremAmt.connect(tremGain.gain);
      tremOsc.start();
      extras.push(tremAmt);
      stops.push(() => {
        try {
          tremOsc.stop();
          tremOsc.disconnect();
        } catch {}
      });
      cursor = connectChain(cursor, tremGain);
    }

    // 8. Output bus with optional slapback echo + convolver IR reverb
    const stageOut = ctx.createGain();
    stageOut.gain.value = 1;
    cursor.connect(stageOut);
    extras.push(stageOut);

    if (preset.slapDelayMs && preset.slapWet && preset.slapWet > 0) {
      const sd = ctx.createDelay(0.6);
      sd.delayTime.value = preset.slapDelayMs / 1000;
      const sfb = ctx.createGain();
      sfb.gain.value = preset.slapFeedback ?? 0.18;
      const sdamp = ctx.createBiquadFilter();
      sdamp.type = 'lowpass';
      sdamp.frequency.value = 2600;
      const sw = ctx.createGain();
      sw.gain.value = preset.slapWet;
      cursor.connect(sd);
      sd.connect(sdamp);
      sdamp.connect(sfb);
      sfb.connect(sd);
      sdamp.connect(sw);
      sw.connect(stageOut);
      extras.push(sd, sfb, sdamp, sw);
    }

    if (preset.reverbType && preset.reverbSec && preset.reverbWet && preset.reverbWet > 0) {
      const conv = ctx.createConvolver();
      conv.buffer = this.getImpulse(ctx, preset.reverbType, preset.reverbSec);
      const rw = ctx.createGain();
      rw.gain.value = preset.reverbWet;
      cursor.connect(conv);
      conv.connect(rw);
      rw.connect(stageOut);
      extras.push(conv, rw);
    }

    // 9. Walkie-Talkie speech-gated static noise + squelch chirp
    if (preset.staticFloor && preset.staticFloor > 0) {
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this.getNoiseBuffer(ctx);
      noiseSrc.loop = true;
      const nbp = ctx.createBiquadFilter();
      nbp.type = 'bandpass';
      nbp.frequency.value = 1750;
      nbp.Q.value = 1.1;
      const gateGain = ctx.createGain();
      gateGain.gain.value = 0.003;
      noiseSrc.connect(nbp);
      nbp.connect(gateGain);
      gateGain.connect(stageOut);
      noiseSrc.start();
      extras.push(nbp, gateGain);
      stops.push(() => {
        try {
          noiseSrc.stop();
          noiseSrc.disconnect();
        } catch {}
      });

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      inputBus.connect(analyser);
      extras.push(analyser);
      const sample = new Uint8Array(analyser.fftSize);
      let wasSpeaking = false;
      const timerId = window.setInterval(() => {
        if (mySeq !== this.buildSeq) return;
        analyser.getByteTimeDomainData(sample);
        let sum = 0;
        for (let i = 0; i < sample.length; i++) {
          const v = (sample[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / sample.length);
        const speaking = rms > 0.025;
        const level = speaking ? preset.staticFloor! * this.intensity : 0.002;
        gateGain.gain.setTargetAtTime(level, ctx.currentTime, speaking ? 0.02 : 0.09);
        if (speaking && !wasSpeaking && preset.squelchTone) {
          this.triggerSquelch(ctx, stageOut, 0.06);
        }
        wasSpeaking = speaking;
      }, 45);
      timers.push(timerId);
      if (preset.squelchTone) {
        this.triggerSquelch(ctx, stageOut, 0.08);
      }
    }

    stageOut.connect(wetGain);
    registerCleanup();

    const dryMix = preset.ringModHz || preset.pitchSemitones !== 0 ? 1 - this.intensity * 0.92 : 1 - this.intensity * 0.88;
    this.smoothMix(dryMix, this.intensity * preset.makeupGain);
  }

  /**
   * 10-Second Solo Record & Loop Preview: captures raw mic into RAM only,
   * never uploads anywhere, and loops it through the exact same live DSP rack
   * so the user can tap through all 10 funny voices hands-free.
   */
  async toggleSoloTest(ctx: AudioContext): Promise<void> {
    if (this.soloState === 'recording') {
      this.stopSoloRecording();
      return;
    }
    if (this.soloState === 'playing') {
      this.stopSoloPlayback();
      return;
    }
    if (this.soloBuffer) {
      this.startSoloPlayback(ctx);
      return;
    }
    await this.startSoloRecording(ctx);
  }

  async startSoloRecording(ctx: AudioContext): Promise<void> {
    this.stopSoloPlayback();
    this.clearSoloTimer();
    if (needsAudioResume(ctx.state)) await ctx.resume().catch(() => {});

    let stream: MediaStream;
    let ownsStream = false;
    if (this.rawMicTrack && this.rawMicTrack.readyState === 'live') {
      stream = new MediaStream([this.rawMicTrack]);
    } else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      ownsStream = true;
      this.soloTempStream = stream;
    }

    if (typeof MediaRecorder === 'undefined') {
      if (ownsStream) stream.getTracks().forEach((t) => t.stop());
      this.soloTempStream = null;
      throw new Error('Recording preview is unavailable in this browser.');
    }

    const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const chunks: BlobPart[] = [];
    this.soloMediaRecorder = recorder;
    this.soloState = 'recording';
    this.soloSecLeft = 10;
    this.emit();

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    recorder.onstop = () => {
      this.clearSoloTimer();
      this.soloMediaRecorder = null;
      if (this.soloTempStream) {
        this.soloTempStream.getTracks().forEach((t) => t.stop());
        this.soloTempStream = null;
      }
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      void blob
        .arrayBuffer()
        .then((arr) => ctx.decodeAudioData(arr))
        .then((decoded) => {
          this.soloBuffer = decoded;
          this.startSoloPlayback(ctx);
        })
        .catch(() => {
          this.soloState = 'idle';
          this.soloSecLeft = 0;
          this.emit();
        });
    };

    recorder.start(200);
    this.soloCountdownTimer = window.setInterval(() => {
      this.soloSecLeft -= 1;
      if (this.soloSecLeft <= 0) {
        this.stopSoloRecording();
      } else {
        this.emit();
      }
    }, 1000);
  }

  stopSoloRecording(): void {
    this.clearSoloTimer();
    try {
      if (this.soloMediaRecorder && this.soloMediaRecorder.state !== 'inactive') {
        this.soloMediaRecorder.stop();
      }
    } catch {}
  }

  startSoloPlayback(ctx: AudioContext): void {
    if (!this.soloBuffer) return;
    this.stopSoloPlayback();
    const { inputBus } = this.ensureGraph(ctx);
    const src = ctx.createBufferSource();
    src.buffer = this.soloBuffer;
    src.loop = true;
    src.connect(inputBus);
    // Ensure solo preview is audible even when live mic Self-Monitor is OFF
    if (this.monitorGain) {
      this.monitorGain.gain.setTargetAtTime(0.92, ctx.currentTime, 0.02);
    }
    src.start();
    this.soloSource = src;
    this.soloState = 'playing';
    this.soloSecLeft = 0;
    if (this.preset !== 'off') {
      void this.rebuildActiveBranch(ctx);
    } else {
      this.smoothMix(1, 0);
    }
    this.emit();
  }

  stopSoloPlayback(): void {
    if (this.soloSource) {
      try {
        this.soloSource.stop();
        this.soloSource.disconnect();
      } catch {}
      this.soloSource = null;
    }
    if (this.soloState === 'playing') {
      this.soloState = 'idle';
    }
    if (this.ctx && this.monitorGain) {
      this.monitorGain.gain.setTargetAtTime(this.monitor ? 0.88 : 0, this.ctx.currentTime, 0.02);
    }
    this.emit();
  }

  clearSoloClip(): void {
    this.stopSoloRecording();
    this.stopSoloPlayback();
    this.soloBuffer = null;
    this.emit();
  }

  private clearSoloTimer(): void {
    if (this.soloCountdownTimer !== null) {
      window.clearInterval(this.soloCountdownTimer);
      this.soloCountdownTimer = null;
    }
  }

  private teardownGraph(): void {
    this.clearBranch();
    try {
      this.liveSrc?.disconnect();
      this.inputBus?.disconnect();
      this.dryGain?.disconnect();
      this.wetGain?.disconnect();
      this.limiter?.disconnect();
      this.masterGain?.disconnect();
      this.monitorGain?.disconnect();
      this.liveDest?.stream.getTracks().forEach((t) => {
        if (t !== this.rawMicTrack) t.stop();
      });
    } catch {}
    this.liveSrc = null;
    this.inputBus = null;
    this.dryGain = null;
    this.wetGain = null;
    this.limiter = null;
    this.masterGain = null;
    this.monitorGain = null;
    this.liveDest = null;
    this.ctx = null;
  }

  dispose(): void {
    this.stopSoloRecording();
    this.stopSoloPlayback();
    this.soloBuffer = null;
    this.rawMicTrack = null;
    this.teardownGraph();
    this.irCache.clear();
    this.noiseCache = null;
    this.preset = 'off';
    this.monitor = false;
    this.workletMode = 'idle';
    this.emit();
  }
}

export function getVoicePresetLabel(id: FunnyVoiceId): string {
  const preset = getFunnyVoicePreset(id);
  return preset ? `${preset.icon} ${preset.label}` : 'OFF (Raw Mic)';
}
