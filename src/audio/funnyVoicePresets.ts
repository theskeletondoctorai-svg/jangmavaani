export type FunnyVoiceId =
  | 'off'
  | 'chipmunk'
  | 'grown-man'
  | 'pirate'
  | 'robot'
  | 'alien'
  | 'cave-giant'
  | 'walkie-talkie'
  | 'megaphone'
  | 'ghost'
  | 'arcade-8bit';

export type FunnyVoiceActiveId = Exclude<FunnyVoiceId, 'off'>;

export interface VoiceEqBand {
  type: 'highpass' | 'lowpass' | 'bandpass' | 'lowshelf' | 'highshelf' | 'peaking';
  freq: number;
  gainDb?: number;
  q?: number;
}

export interface FunnyVoicePreset {
  id: FunnyVoiceActiveId;
  label: string;
  shortLabel: string;
  icon: string;
  hint: string;
  dspMechanism: string;
  pitchSemitones: number;
  formantShift: number;
  eq: ReadonlyArray<VoiceEqBand>;
  drive: number;
  asymmetricDrive?: boolean;
  ringModHz?: number;
  combDelayMs?: number;
  combFeedback?: number;
  phaserLfoHz?: number;
  phaserDepth?: number;
  pitchWobbleHz?: number;
  pitchWobbleDepth?: number;
  reverbType?: 'cabin' | 'cavern' | 'icy-hall';
  reverbSec?: number;
  reverbWet?: number;
  slapDelayMs?: number;
  slapFeedback?: number;
  slapWet?: number;
  tremoloHz?: number;
  tremoloDepth?: number;
  staticFloor?: number;
  squelchTone?: boolean;
  hardClipRadio?: boolean;
  bitcrushBits?: number;
  bitcrushDownsample?: number;
  makeupGain: number;
}

/**
 * 10 wildly distinct funny character voices — zero overlap in acoustic/DSP mechanism.
 * Previous studio/artist presets are completely removed.
 */
export const FUNNY_VOICE_PRESETS: ReadonlyArray<FunnyVoicePreset> = [
  {
    id: 'chipmunk',
    label: 'Chipmunk',
    shortLabel: 'Chipmunk',
    icon: '🐿️',
    hint: '+8st pitch & bright formant',
    dspMechanism: 'dual-grain-pitch-up-formant-lift',
    pitchSemitones: 8,
    formantShift: 0.3,
    eq: [
      { type: 'highpass', freq: 220, q: 0.7 },
      { type: 'peaking', freq: 2900, gainDb: 7.5, q: 1.0 },
      { type: 'highshelf', freq: 5200, gainDb: 3.5 },
    ],
    drive: 0,
    makeupGain: 1.15,
  },
  {
    id: 'grown-man',
    label: 'Grown Man',
    shortLabel: 'Grown Man',
    icon: '🧔',
    hint: '-5st clean deep dry chest',
    dspMechanism: 'clean-deep-pitch-dry-chest',
    pitchSemitones: -5,
    formantShift: -0.28,
    eq: [
      { type: 'highpass', freq: 55, q: 0.7 },
      { type: 'lowshelf', freq: 160, gainDb: 4, q: 0.8 },
      { type: 'peaking', freq: 950, gainDb: -3, q: 1.1 },
      { type: 'lowpass', freq: 4800, q: 0.7 },
    ],
    drive: 0,
    reverbWet: 0,
    slapWet: 0,
    makeupGain: 1.12,
  },
  {
    id: 'pirate',
    label: 'Pirate',
    shortLabel: 'Pirate',
    icon: '🏴‍☠️',
    hint: '-1.5st rasp + wooden cabin',
    dspMechanism: 'asymmetric-waveshaper-rasp-cabin-ir',
    pitchSemitones: -1.5,
    formantShift: -0.1,
    eq: [
      { type: 'highpass', freq: 85, q: 0.7 },
      { type: 'peaking', freq: 240, gainDb: 3.5, q: 1.1 },
      { type: 'peaking', freq: 1950, gainDb: 3.0, q: 1.3 },
    ],
    drive: 0.45,
    asymmetricDrive: true,
    reverbType: 'cabin',
    reverbSec: 0.65,
    reverbWet: 0.18,
    makeupGain: 1.05,
  },
  {
    id: 'robot',
    label: 'Robot',
    shortLabel: 'Robot',
    icon: '🤖',
    hint: '75Hz ring mod + 14ms comb',
    dspMechanism: 'ring-mod-75hz-metallic-comb',
    pitchSemitones: 0,
    formantShift: 0,
    eq: [
      { type: 'highpass', freq: 180, q: 0.8 },
      { type: 'peaking', freq: 1200, gainDb: 4.5, q: 1.8 },
      { type: 'lowpass', freq: 5200, q: 0.8 },
    ],
    drive: 0.18,
    ringModHz: 75,
    combDelayMs: 14,
    combFeedback: 0.55,
    makeupGain: 1.22,
  },
  {
    id: 'alien',
    label: 'Alien',
    shortLabel: 'Alien',
    icon: '👽',
    hint: '6.5Hz phaser + pitch wobble',
    dspMechanism: 'dual-allpass-phaser-6.5hz-wobble',
    pitchSemitones: 2.5,
    formantShift: 0.16,
    eq: [
      { type: 'highpass', freq: 150, q: 0.7 },
      { type: 'peaking', freq: 3400, gainDb: 5.5, q: 2.2 },
    ],
    drive: 0.08,
    phaserLfoHz: 6.5,
    phaserDepth: 950,
    pitchWobbleHz: 6.5,
    pitchWobbleDepth: 0.0022,
    makeupGain: 1.08,
  },
  {
    id: 'cave-giant',
    label: 'Cave Giant',
    shortLabel: 'Cave Giant',
    icon: '🪨',
    hint: '-9st booming 3.8s cavern',
    dspMechanism: 'sub-pitch-cavern-convolver-slap',
    pitchSemitones: -9,
    formantShift: -0.35,
    eq: [
      { type: 'lowshelf', freq: 140, gainDb: 5.5, q: 0.8 },
      { type: 'lowpass', freq: 1900, q: 0.75 },
    ],
    drive: 0.12,
    reverbType: 'cavern',
    reverbSec: 3.8,
    reverbWet: 0.42,
    slapDelayMs: 280,
    slapFeedback: 0.28,
    slapWet: 0.24,
    makeupGain: 1.18,
  },
  {
    id: 'walkie-talkie',
    label: 'Walkie-Talkie',
    shortLabel: 'Walkie',
    icon: '📻',
    hint: '450Hz–2.4kHz + gated static',
    dspMechanism: 'steep-bandpass-gated-static-squelch',
    pitchSemitones: 0,
    formantShift: 0,
    eq: [
      { type: 'highpass', freq: 450, q: 1.8 },
      { type: 'lowpass', freq: 2400, q: 1.8 },
      { type: 'peaking', freq: 1550, gainDb: 5.0, q: 1.6 },
    ],
    drive: 0.48,
    hardClipRadio: true,
    staticFloor: 0.045,
    squelchTone: true,
    makeupGain: 1.12,
  },
  {
    id: 'megaphone',
    label: 'Megaphone',
    shortLabel: 'Megaphone',
    icon: '📣',
    hint: '+9dB bullhorn & 120ms slap',
    dspMechanism: 'bullhorn-peak-overdrive-120ms-slap',
    pitchSemitones: 0,
    formantShift: 0,
    eq: [
      { type: 'highpass', freq: 600, q: 1.5 },
      { type: 'lowpass', freq: 3600, q: 1.5 },
      { type: 'peaking', freq: 1400, gainDb: 9.0, q: 2.0 },
    ],
    drive: 0.55,
    slapDelayMs: 120,
    slapFeedback: 0.16,
    slapWet: 0.22,
    makeupGain: 1.04,
  },
  {
    id: 'ghost',
    label: 'Ghost',
    shortLabel: 'Ghost',
    icon: '👻',
    hint: '3.2Hz tremolo + 4.2s icy hall',
    dspMechanism: 'mid-scoop-tremolo-4.2s-icy-hall',
    pitchSemitones: 1.0,
    formantShift: 0.12,
    eq: [
      { type: 'highpass', freq: 260, q: 0.7 },
      { type: 'peaking', freq: 1000, gainDb: -7.0, q: 1.3 },
      { type: 'highshelf', freq: 3800, gainDb: 4.0 },
    ],
    drive: 0,
    tremoloHz: 3.2,
    tremoloDepth: 0.52,
    reverbType: 'icy-hall',
    reverbSec: 4.2,
    reverbWet: 0.5,
    makeupGain: 1.15,
  },
  {
    id: 'arcade-8bit',
    label: '8-Bit Glitch',
    shortLabel: '8-Bit',
    icon: '👾',
    hint: '4-bit / 6× AudioWorklet crush',
    dspMechanism: 'audioworklet-bitcrusher-4bit-6x',
    pitchSemitones: 0,
    formantShift: 0,
    eq: [
      { type: 'highpass', freq: 180, q: 0.8 },
      { type: 'lowpass', freq: 6200, q: 0.8 },
    ],
    drive: 0.15,
    bitcrushBits: 4,
    bitcrushDownsample: 6,
    makeupGain: 1.16,
  },
];

export const FUNNY_VOICE_MAP: ReadonlyMap<FunnyVoiceActiveId, FunnyVoicePreset> = new Map(
  FUNNY_VOICE_PRESETS.map((p) => [p.id, p])
);

export function getFunnyVoicePreset(id: FunnyVoiceId): FunnyVoicePreset | null {
  if (id === 'off') return null;
  return FUNNY_VOICE_MAP.get(id) ?? null;
}
