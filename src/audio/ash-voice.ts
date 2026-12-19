export type AshTone = 'studio' | 'deep' | 'crisp' | 'warm';

export const ASH_VOICE_KEY = 'jv.ashVoice';
export const ASH_VOICE_URI_KEY = 'jv.ashVoiceUri';
export const ASH_TONE_KEY = 'jv.ashTone';

export const ASH_TONES: Record<AshTone, { label: string; pitch: number; rate: number }> = {
  studio: { label: 'Calm Studio', pitch: 0.94, rate: 1.03 },
  deep: { label: 'Deep Core', pitch: 0.78, rate: 0.96 },
  crisp: { label: 'Crisp UK', pitch: 1.04, rate: 1.12 },
  warm: { label: 'Slow Tutor', pitch: 1.0, rate: 0.9 },
};

export function readAshVoiceConfig(): {
  enabled: boolean;
  voiceUri: string;
  tone: AshTone;
} {
  try {
    const enabled = localStorage.getItem(ASH_VOICE_KEY) !== 'off';
    const voiceUri = localStorage.getItem(ASH_VOICE_URI_KEY) ?? '';
    const rawTone = localStorage.getItem(ASH_TONE_KEY) ?? 'studio';
    const tone: AshTone = rawTone in ASH_TONES ? (rawTone as AshTone) : 'studio';
    return { enabled, voiceUri, tone };
  } catch {
    return { enabled: true, voiceUri: '', tone: 'studio' };
  }
}

export function saveAshVoiceEnabled(on: boolean): void {
  try {
    localStorage.setItem(ASH_VOICE_KEY, on ? 'on' : 'off');
  } catch {}
}

export function saveAshVoiceUri(uri: string): void {
  try {
    localStorage.setItem(ASH_VOICE_URI_KEY, uri);
  } catch {}
}

export function saveAshTone(tone: AshTone): void {
  try {
    localStorage.setItem(ASH_TONE_KEY, tone);
  } catch {}
}

export function listEnglishVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const all = window.speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang.toLowerCase().startsWith('en'));
  const pool = en.length > 0 ? en : all;
  return [...pool].sort((a, b) => {
    const score = (v: SpeechSynthesisVoice) => {
      const l = v.lang.toLowerCase();
      if (l === 'en-gb') return 0;
      if (l === 'en-in') return 1;
      if (l === 'en-us') return 2;
      return 3;
    };
    return score(a) - score(b) || a.name.localeCompare(b.name);
  });
}

export function pickAshEnglishVoice(
  voices: SpeechSynthesisVoice[],
  savedUri: string
): SpeechSynthesisVoice | undefined {
  if (savedUri) {
    const exact = voices.find((v) => v.voiceURI === savedUri);
    if (exact) return exact;
  }
  const preferredNames = /daniel|arthur|oliver|google uk english male|rishi|samantha/i;
  return (
    voices.find((v) => v.lang.toLowerCase() === 'en-gb' && preferredNames.test(v.name)) ??
    voices.find((v) => v.lang.toLowerCase() === 'en-gb') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en') && preferredNames.test(v.name)) ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en'))
  );
}

export function speakWithAshSettings(
  text: string,
  options: {
    force?: boolean;
    rate?: number;
    lang?: 'en' | 'de-DE';
    onStart?: () => void;
    onEnd?: () => void;
  } = {}
): void {
  const cfg = readAshVoiceConfig();
  if ((!cfg.enabled && !options.force) || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    options.onEnd?.();
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const clean = text.replace(/\[Say it like:[^\]]+\]/gi, '').replace(/DE:\s*/gi, '').trim();
    const utter = new SpeechSynthesisUtterance(clean);
    const voices = window.speechSynthesis.getVoices();

    if (options.lang === 'de-DE') {
      utter.lang = 'de-DE';
      utter.rate = options.rate ?? 1;
      const de = pickGermanVoice(voices);
      if (de) utter.voice = de;
    } else {
      const preset = ASH_TONES[cfg.tone];
      utter.pitch = preset.pitch;
      utter.rate = preset.rate;
      const chosen = pickAshEnglishVoice(voices, cfg.voiceUri);
      utter.lang = chosen?.lang || 'en-GB';
      if (chosen) utter.voice = chosen;
    }

    utter.onstart = () => options.onStart?.();
    utter.onend = () => options.onEnd?.();
    utter.onerror = () => options.onEnd?.();
    window.speechSynthesis.speak(utter);
  } catch {
    options.onEnd?.();
  }
}

export function pickGermanVoice(voices: SpeechSynthesisVoice[]) {
  const quality = (v: SpeechSynthesisVoice) =>
    Number(v.lang.toLowerCase() === 'de-de') * 8 + Number(/premium|enhanced|neural|natural/i.test(v.name)) * 4 + Number(v.localService);
  return voices.filter(v => /^de(?:-|$)/i.test(v.lang)).sort((a,b) => quality(b) - quality(a))[0];
}
