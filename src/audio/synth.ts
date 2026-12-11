/**
 * Zero-asset Web Audio API synthesizer + subtle Vibration API haptics.
 * Unlocked safely on the user's first tap or Hold-to-Power-Up gesture.
 */
class AudioSynth {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  analyser: AnalyserNode | null = null;
  private enabled = true;
  private lastTick = 0;

  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = .68;
      this.analyser.connect(this.ctx.destination);
      this.noiseBuffer = null;
    }
    return this.ctx;
  }

  async unlock(): Promise<void> {
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Ignore autoplay restriction until user gesture
      }
    }
  }

  private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.25));
    }
    this.noiseBuffer = buf;
    return buf;
  }

  /** Crisp mechanical dial detent tick via bandpass-filtered noise burst + micro transient */
  tick(pitchMul = 1): void {
    if (!this.enabled) return;
    const nowMs = performance.now();
    if (nowMs - this.lastTick < 28) return;
    this.lastTick = nowMs;

    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;

    try {
      const src = ctx.createBufferSource();
      src.buffer = this.ensureNoiseBuffer(ctx);

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2200 * pitchMul, t);
      filter.Q.setValueAtTime(4.5, t);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.08, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.analyser!);
      src.start(t);
      src.stop(t + 0.032);

      // Micro-click body
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(980 * pitchMul, t);
      osc.frequency.exponentialRampToValueAtTime(260, t + 0.018);
      og.gain.setValueAtTime(0.045, t);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.02);
      osc.connect(og);
      og.connect(this.analyser!);
      osc.start(t);
      osc.stop(t + 0.022);
    } catch {
      // Non-critical
    }
  }

  /** Subtle tactile UI key click (OTP digit, button tap) */
  tap(hapticMs = 10): void {
    if (!this.enabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.tick(1.15);
    if (hapticMs > 0 && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {
        // Ignore
      }
    }
  }

  /** Harmonic lock-in chime when powering up or joining a room */
  lockIn(): void {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([12, 24, 18]);
      } catch {
        // Ignore
      }
    }
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const t = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const start = t + idx * 0.045;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.065, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.24);
      osc.connect(g);
      g.connect(this.analyser!);
      osc.start(start);
      osc.stop(start + 0.26);
    });
  }

  /** Soft chat pop chime */
  pop(): void {
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(840, t);
    osc.frequency.exponentialRampToValueAtTime(380, t + 0.085);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.085, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    osc.connect(g);
    g.connect(this.analyser!);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  /** Continuous rising harmonic pulse during Hold-to-Power-Up */
  holdPulse(progress: number): void {
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220 + progress * 440, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.032, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    osc.connect(g);
    g.connect(this.analyser!);
    osc.start(t);
    osc.stop(t + 0.075);
  }

  /** Soft low thud on invalid code / rate limit */
  error(): void {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([25, 30, 25]);
      } catch {
        // Ignore
      }
    }
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(95, t + 0.14);
    g.gain.setValueAtTime(0.08, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(g);
    g.connect(this.analyser!);
    osc.start(t);
    osc.stop(t + 0.17);
  }

  /** Ham-radio "73" (--... ...--) CW Morse beacon for Station 73 Easter egg */
  beacon73(
    onSymbol?: (sym: '.' | '-', step: number) => void,
    onDone?: () => void
  ): () => void {
    const pattern: Array<'.' | '-' | ' '> = [
      '-', '-', '.', '.', '.', ' ', '.', '.', '.', '-', '-',
    ];
    const dot = 0.068;
    const timers: number[] = [];
    const stops: Array<() => void> = [];
    let cancelled = false;

    const ctx = this.enabled ? this.getContext() : null;
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    let offset = 0.03;
    let symIdx = 0;
    for (const item of pattern) {
      if (item === ' ') {
        offset += dot * 2.5;
        continue;
      }
      const dur = item === '-' ? dot * 3 : dot;
      const startOffset = offset;
      const currentIdx = symIdx++;

      timers.push(
        window.setTimeout(() => {
          if (!cancelled) onSymbol?.(item, currentIdx);
        }, Math.round(startOffset * 1000))
      );

      if (this.enabled && ctx) {
        const start = ctx.currentTime + startOffset;
        const osc = ctx.createOscillator();
        const overtone = ctx.createOscillator();
        const g = ctx.createGain();
        const g2 = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(740, start);
        overtone.type = 'sine';
        overtone.frequency.setValueAtTime(1480, start);

        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(0.075, start + 0.007);
        g.gain.setValueAtTime(0.075, start + Math.max(0.01, dur - 0.008));
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

        g2.gain.setValueAtTime(0.012, start);

        osc.connect(g);
        overtone.connect(g2);
        g2.connect(g);
        g.connect(this.analyser!);

        osc.start(start);
        overtone.start(start);
        osc.stop(start + dur + 0.015);
        overtone.stop(start + dur + 0.015);

        stops.push(() => {
          try {
            g.gain.cancelScheduledValues(ctx.currentTime);
            g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.004);
            osc.stop(ctx.currentTime + 0.02);
            overtone.stop(ctx.currentTime + 0.02);
          } catch {
            // Ignore already stopped
          }
        });
      }

      offset += dur + dot;
    }

    timers.push(
      window.setTimeout(() => {
        if (!cancelled) onDone?.();
      }, Math.round((offset + 0.12) * 1000))
    );

    return () => {
      if (cancelled) return;
      cancelled = true;
      timers.forEach((id) => window.clearTimeout(id));
      stops.forEach((fn) => fn());
    };
  }

  /** Warm crystalline Jarvis-inspired ASH arrival chime */
  ashBoot(): void {
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const t = ctx.currentTime;
    const chord = [293.66, 440.0, 587.33, 880.0];
    chord.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const start = t + idx * 0.055;
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.055 - idx * 0.008, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.48);
      osc.connect(g);
      g.connect(this.analyser!);
      osc.start(start);
      osc.stop(start + 0.5);
    });
  }

  /** Dual-pulse telemetry chime for ASH completion or timer alert */
  ashPing(): void {
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const t = ctx.currentTime;
    [659.25, 987.77].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const start = t + idx * 0.11;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.065, start + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.26);
      osc.connect(g);
      g.connect(this.analyser!);
      osc.start(start);
      osc.stop(start + 0.28);
    });
  }

  /** Mechanical leaf-shutter snap for Thermal Snap-Strip */
  shutterClick(): void {
    if (!this.enabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {}
    }
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    try {
      [0, 0.036].forEach((offset, i) => {
        const src = ctx.createBufferSource();
        src.buffer = this.ensureNoiseBuffer(ctx);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(i === 0 ? 3100 : 1850, t + offset);
        filter.Q.setValueAtTime(3.2, t + offset);
        const g = ctx.createGain();
        g.gain.setValueAtTime(i === 0 ? 0.12 : 0.08, t + offset);
        g.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.03);
        src.connect(filter);
        filter.connect(g);
        g.connect(this.analyser!);
        src.start(t + offset);
        src.stop(t + offset + 0.035);
      });
    } catch {}
  }

  /** Stepper-motor thermal printhead whirring during strip extrusion */
  thermalPrint(durationMs = 1350): () => void {
    if (!this.enabled) return () => {};
    const ctx = this.getContext();
    if (!ctx) return () => {};
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    const dur = Math.max(0.3, durationMs / 1000);
    let stopped = false;

    try {
      const osc = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const g = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(142, t);
      osc.frequency.linearRampToValueAtTime(168, t + dur);

      lfo.type = 'square';
      lfo.frequency.setValueAtTime(18, t);
      lfoGain.gain.setValueAtTime(18, t);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(920, t);

      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.038, t + 0.08);
      g.gain.setValueAtTime(0.035, t + Math.max(0.1, dur - 0.12));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(lp);
      lp.connect(g);
      g.connect(this.analyser!);

      osc.start(t);
      lfo.start(t);
      osc.stop(t + dur + 0.02);
      lfo.stop(t + dur + 0.02);

      return () => {
        if (stopped) return;
        stopped = true;
        try {
          g.gain.cancelScheduledValues(ctx.currentTime);
          g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.01);
          osc.stop(ctx.currentTime + 0.03);
          lfo.stop(ctx.currentTime + 0.03);
        } catch {}
      };
    } catch {
      return () => {};
    }
  }

  /** Crisp filtered-noise paper tear sound */
  paperTear(): void {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {}
    }
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    try {
      const len = Math.floor(ctx.sampleRate * 0.16);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.45));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(1500, t);
      hp.frequency.exponentialRampToValueAtTime(4200, t + 0.14);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      src.connect(hp);
      hp.connect(g);
      g.connect(this.analyser!);
      src.start(t);
      src.stop(t + 0.17);
    } catch {}
  }

  /** Tactile metallic-stone clack for 3D Chess placement */
  chessMove(): void {
    if (!this.enabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {}
    }
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    try {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(340, t);
      osc.frequency.exponentialRampToValueAtTime(110, t + 0.045);
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      osc.connect(g);
      g.connect(this.analyser!);
      osc.start(t);
      osc.stop(t + 0.06);
    } catch {}
  }

  /** Deeper resonant thud for captures */
  chessCapture(): void {
    if (!this.enabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {}
    }
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    try {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(220, t);
      osc.frequency.exponentialRampToValueAtTime(62, t + 0.09);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      osc.connect(g);
      g.connect(this.analyser!);
      osc.start(t);
      osc.stop(t + 0.11);
    } catch {}
  }

  /** Rapid double-clack for castling */
  chessCastle(): void {
    this.chessMove();
    window.setTimeout(() => this.chessMove(), 85);
  }

  /** Crisp high alert chime for check / checkmate */
  chessCheck(): void {
    if (!this.enabled) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    try {
      [784, 1046.5].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        const s = t + i * 0.065;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, s);
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.075, s + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, s + 0.22);
        osc.connect(g);
        g.connect(this.analyser!);
        osc.start(s);
        osc.stop(s + 0.24);
      });
    } catch {}
  }
}

export const synth = new AudioSynth();
