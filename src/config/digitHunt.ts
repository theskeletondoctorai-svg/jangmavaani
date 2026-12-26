import { SECRET_FREQUENCY_CODES, matchSecretFrequency } from './easterEggs.ts';

export function parseHuntPrefix(search: string): string | null {
  const params = new URLSearchParams(search);
  // Never take over an invitation. Preserve leading zeroes and reject ambiguous links.
  if (params.has('code') || params.has('room')) return null;
  const prefixes = params.getAll('hunt');
  if (prefixes.length !== 1 || !/^[0-9]{3}$/.test(prefixes[0])) return null;
  const prefix = prefixes[0];
  return [...SECRET_FREQUENCY_CODES].some(code => code.startsWith(prefix)) ? prefix : null;
}

// Multiple signals can share a prefix. Distance wraps around the ten-position bezel.
export function huntFeedback(prefix: string, digit: number) {
  const signal = matchSecretFrequency(prefix + digit);
  let distance = 5;
  for (const code of SECRET_FREQUENCY_CODES) {
    if (!code.startsWith(prefix)) continue;
    const gap = Math.abs(Number(code[3]) - digit);
    distance = Math.min(distance, gap, 10 - gap);
  }
  return { signal, pitch: 0.82 + (5 - distance) * 0.16 };
}
