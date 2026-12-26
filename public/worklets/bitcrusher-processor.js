/**
 * Static CSP-safe AudioWorklet bitcrusher loaded from same-origin /worklets/.
 * Performs real-time bit-depth quantization + sample-rate hold downsampling
 * for the "8-Bit Glitch" funny voice preset.
 */
class BitcrusherProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bits', defaultValue: 4, minValue: 1, maxValue: 16, automationRate: 'k-rate' },
      { name: 'downsample', defaultValue: 6, minValue: 1, maxValue: 24, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.phase = 0;
    this.lastLeft = 0;
    this.lastRight = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length || !output || !output.length) {
      return true;
    }

    const bits = Math.max(1, Math.min(16, parameters.bits[0] || 4));
    const downsample = Math.max(1, Math.min(24, Math.round(parameters.downsample[0] || 6)));
    const mix = Math.max(0, Math.min(1, parameters.mix[0] ?? 1));
    const step = Math.pow(0.5, bits - 1);
    const invStep = 1 / step;

    const frames = output[0].length;
    const chCount = Math.min(input.length, output.length);

    for (let i = 0; i < frames; i++) {
      this.phase++;
      if (this.phase >= downsample) {
        this.phase = 0;
        const l = input[0][i] || 0;
        this.lastLeft = Math.round(l * invStep) * step;
        if (chCount > 1) {
          const r = input[1][i] || 0;
          this.lastRight = Math.round(r * invStep) * step;
        } else {
          this.lastRight = this.lastLeft;
        }
      }

      for (let ch = 0; ch < chCount; ch++) {
        const dry = input[ch][i] || 0;
        const wet = ch === 0 ? this.lastLeft : this.lastRight;
        output[ch][i] = dry * (1 - mix) + wet * mix;
      }
    }

    return true;
  }
}

registerProcessor('bitcrusher-processor', BitcrusherProcessor);
