export const SECRET_FREQUENCIES = {
  GHOST_CHANNEL: '0000',
  CRT_PHOSPHOR: '1337',
  NUMBERS_STATION: '0404',
  CREATOR_FREQUENCY: '0001',
  HOLIDAY_FREQUENCY: '1225',
} as const;

export type SecretFrequencyKey = keyof typeof SECRET_FREQUENCIES;
export type SecretFrequencyCode = (typeof SECRET_FREQUENCIES)[SecretFrequencyKey];

export type SignalId =
  | 'ghost_channel'
  | 'crt_phosphor'
  | 'numbers_station'
  | 'creator_frequency'
  | 'dual_ping_shockwave'
  | 'self_destruct'
  | 'bass_mode'
  | 'holiday_frequency';

export interface SignalMeta {
  id: SignalId;
  title: string;
  hint: string;
  reward?: string;
}

export const ALL_SIGNALS: ReadonlyArray<SignalMeta> = [
  {
    id: 'ghost_channel',
    title: 'Ghost Channel',
    hint: 'Four zeros open a whisper line that erases itself.',
  },
  {
    id: 'crt_phosphor',
    title: 'CRT Phosphor',
    hint: 'Classic terminal digits wake the green cathode tube.',
    reward: 'Unlocks CRT Phosphor theme',
  },
  {
    id: 'numbers_station',
    title: 'Numbers Station',
    hint: 'Dial a missing-page error alone and listen closely.',
  },
  {
    id: 'creator_frequency',
    title: 'Creator Frequency',
    hint: 'Channel one carries the engineer’s signature.',
    reward: 'Unlocks Stealth Chrome finish',
  },
  {
    id: 'dual_ping_shockwave',
    title: 'Dual-Ping Shockwave',
    hint: 'Two operators pinging within half a second bend the room.',
  },
  {
    id: 'self_destruct',
    title: 'Self-Destruct Protocol',
    hint: 'A dramatic slash command in room chat tests everyone’s nerves.',
  },
  {
    id: 'bass_mode',
    title: 'Bass Reactive Mode',
    hint: 'A low-frequency slash command in chat pulses the stage.',
  },
  {
    id: 'holiday_frequency',
    title: 'Winter Frequency',
    hint: 'December twenty-fifth wakes a quiet alpine broadcast.',
    reward: 'Unlocks Frost Pine theme',
  },
];

export const SIGNALS_STORAGE_KEY = 'janga_signals_found';

export const SECRET_FREQUENCY_CODES: ReadonlySet<string> = new Set(
  Object.values(SECRET_FREQUENCIES)
);

export function isSecretFrequencyCode(code: string): boolean {
  return SECRET_FREQUENCY_CODES.has(code);
}

export function matchSecretFrequency(code: string): SignalId | null {
  if (code === SECRET_FREQUENCIES.GHOST_CHANNEL) return 'ghost_channel';
  if (code === SECRET_FREQUENCIES.CRT_PHOSPHOR) return 'crt_phosphor';
  if (code === SECRET_FREQUENCIES.NUMBERS_STATION) return 'numbers_station';
  if (code === SECRET_FREQUENCIES.CREATOR_FREQUENCY) return 'creator_frequency';
  if (code === SECRET_FREQUENCIES.HOLIDAY_FREQUENCY) return 'holiday_frequency';
  return null;
}

/**
 * Generates a random 4-digit code (1000-9999) guaranteed never to land on any secret frequency.
 */
export function pickNonSecretCode(rand: () => number = Math.random): string {
  for (let i = 0; i < 64; i++) {
    const n = 1000 + Math.floor(rand() * 9000);
    const code = String(Math.min(9999, Math.max(1000, n)));
    if (!isSecretFrequencyCode(code)) return code;
  }
  return '4821';
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VALID_SIGNAL_IDS = new Set<string>(ALL_SIGNALS.map((s) => s.id));

function canUseStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

// In-app browsers can deny storage. Keep those discoveries usable in the
// current tab for the reveal, rewards and passport without requiring an account.
let unsaved: SignalId[] = [];

export function readDiscoveredSignals(storage?: StorageLike): SignalId[] {
  const found = new Set<SignalId>(storage ? [] : unsaved);
  try {
    const raw = canUseStorage(storage)?.getItem(SIGNALS_STORAGE_KEY);
    const parsed: unknown = raw && JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const id of parsed) if (VALID_SIGNAL_IDS.has(id)) found.add(id);
    }
  } catch { /* Use in-memory progress if storage is unavailable. */ }
  return [...found];
}

export function hasSignal(id: SignalId, storage?: StorageLike): boolean {
  return readDiscoveredSignals(storage).includes(id);
}

export function unlockSignal(
  id: SignalId,
  storage?: StorageLike
): { unlockedNow: boolean; found: SignalId[] } {
  const current = readDiscoveredSignals(storage);
  if (current.includes(id)) {
    return { unlockedNow: false, found: current };
  }
  const next = [...current, id];
  const store = canUseStorage(storage);
  if (!storage && 'window' in globalThis) unsaved = next;
  try {
    if (store) {
      store.setItem(SIGNALS_STORAGE_KEY, JSON.stringify(next));
      if (!storage) unsaved = [];
    }
  } catch { /* Keep the unsaved set for this session. */ }
  const g = globalThis as unknown as {
    dispatchEvent?: (ev: Event) => boolean;
    CustomEvent?: new (type: string, init?: { detail?: unknown }) => Event;
  };
  if (typeof g.dispatchEvent === 'function' && typeof g.CustomEvent === 'function') {
    g.dispatchEvent(new g.CustomEvent('janga:signals', { detail: { id, found: next } }));
  }
  return { unlockedNow: true, found: next };
}
