import { synth } from "./synth";
export class FocusRadio {
  private voices: AudioScheduledSourceNode[] = [];
  private filter?: BiquadFilterNode;
  private gain?: GainNode;
  volume = 0.18;
  setVolume(v: number) {
    this.volume = v;
    if (this.gain) this.gain.gain.value = v * 0.25;
  }
  stop() {
    for (const voice of this.voices) {
      voice.stop();
      voice.disconnect();
    }
    this.voices = [];
    this.filter?.disconnect();
    this.gain?.disconnect();
    this.gain = undefined;
  }
  play(mode: string) {
    this.stop();
    if (mode === "Off") return;
    const ctx = synth.getContext();
    if (!ctx) return;
    void synth.unlock();
    this.gain = ctx.createGain();
    this.gain.connect(ctx.destination);
    this.setVolume(this.volume);
    if (mode === "Alpha Focus") {
      for (const hz of [110, 165, 220.5]) {
        const osc = ctx.createOscillator();
        osc.frequency.value = hz;
        osc.connect(this.gain);
        osc.start();
        this.voices.push(osc);
      }
      return;
    }
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    let b0 = 0,
      b1 = 0,
      b2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const n = 2 * Math.random() - 1;
      b0 = 0.99765 * b0 + n * 0.099046;
      b1 = 0.963 * b1 + n * 0.2965164;
      b2 = 0.57 * b2 + n * 1.0526913;
      samples[i] =
        mode === "Studio Rain"
          ? 0.18 * (b0 + b1 + b2 + n * 0.1848)
          : 0.07 * b1 + (Math.random() < 0.0005 ? 0.85 * n : 0);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = "lowpass";
    this.filter.frequency.value = mode === "Studio Rain" ? 4200 : 1800;
    src.connect(this.filter);
    this.filter.connect(this.gain);
    src.start();
    this.voices.push(src);
  }
}
