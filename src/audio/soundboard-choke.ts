/**
 * Pure, testable monophonic choke controller for the Meme Soundboard.
 * Guarantees strictly ONE sound plays at any time across Built-In, MyInstants,
 * Pinned, Custom, and synced remote `meme_play` events.
 */
export interface SfxFadeableNode {
  gain: {
    value: number;
    cancelScheduledValues(startTime: number): unknown;
    setValueAtTime(value: number, startTime: number): unknown;
    linearRampToValueAtTime(value: number, endTime: number): unknown;
  };
  source: {
    onended: ((ev: never) => unknown) | null;
    stop(when?: number): void;
    disconnect(): void;
  };
  disconnectGain(): void;
}

export const CHOKE_FADE_SEC = 0.012;

export function fadeAndStopSfxEntry(
  entry: SfxFadeableNode,
  nowSec: number,
  scheduleCleanup?: (fn: () => void, delayMs: number) => void
): void {
  entry.source.onended = null;
  const endAt = Math.max(0, nowSec) + CHOKE_FADE_SEC;
  try {
    const current = Number.isFinite(entry.gain.value) ? Math.max(0, entry.gain.value) : 1;
    entry.gain.cancelScheduledValues(nowSec);
    entry.gain.setValueAtTime(current, nowSec);
    entry.gain.linearRampToValueAtTime(0.0001, endAt);
  } catch {
    // Fallback if AudioParam automation isn't available
  }
  try {
    entry.source.stop(endAt + 0.004);
  } catch {
    try {
      entry.source.stop();
    } catch {}
  }
  const disconnect = () => {
    try {
      entry.source.disconnect();
    } catch {}
    try {
      entry.disconnectGain();
    } catch {}
  };
  if (scheduleCleanup) {
    scheduleCleanup(disconnect, Math.ceil((CHOKE_FADE_SEC + 0.025) * 1000));
  } else {
    disconnect();
  }
}

export class SfxChokeController {
  private playToken = 0;
  private activeId: string | null = null;
  private readonly onStopActive: () => void;
  private readonly onStateChange: (activeMemeId: string | null) => void;

  constructor(opts: {
    onStopActive: () => void;
    onStateChange?: (activeMemeId: string | null) => void;
  }) {
    this.onStopActive = opts.onStopActive;
    this.onStateChange = opts.onStateChange ?? (() => {});
  }

  get activePlayToken(): number {
    return this.playToken;
  }

  get activeMemeId(): string | null {
    return this.activeId;
  }

  /**
   * Immediately increments `activePlayToken` (invalidating any slower in-flight fetch/decode)
   * and chokes any currently playing sound before returning the new token.
   */
  beginPlay(memeId: string): number {
    this.playToken += 1;
    const myToken = this.playToken;
    this.onStopActive();
    this.activeId = memeId;
    this.onStateChange(this.activeId);
    return myToken;
  }

  isCurrent(token: number): boolean {
    return token === this.playToken;
  }

  /**
   * Clears active state on natural completion ONLY when `token === activePlayToken`.
   */
  finishPlay(token: number): boolean {
    if (token !== this.playToken) return false;
    this.activeId = null;
    this.onStateChange(null);
    return true;
  }

  /**
   * Cancels any failed pending load only if it is still the latest request.
   */
  cancelIfCurrent(token: number): boolean {
    if (token !== this.playToken) return false;
    this.activeId = null;
    this.onStateChange(null);
    return true;
  }

  stopAll(): number {
    this.playToken += 1;
    this.onStopActive();
    this.activeId = null;
    this.onStateChange(null);
    return this.playToken;
  }
}
