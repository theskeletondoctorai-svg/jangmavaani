export const DUAL_PING_WINDOW_MS = 500;
export const SELF_DESTRUCT_COOLDOWN_MS = 30_000;

export interface PingEntry {
  peerId: string;
  ts: number;
}

/**
 * Pure detector for Dual-Ping Shockwave:
 * Triggers ONLY when two DIFFERENT peers ping within 500ms.
 * Single-peer double-taps never trigger the shockwave.
 */
export function evaluateDualPing(
  recent: PingEntry[],
  peerId: string,
  now: number,
  windowMs = DUAL_PING_WINDOW_MS
): { triggered: boolean; matchedPeerId: string | null; nextRecent: PingEntry[] } {
  const fresh = recent.filter((entry) => now - entry.ts <= windowMs);
  const match = fresh.find((entry) => entry.peerId !== peerId);
  if (match) {
    return {
      triggered: true,
      matchedPeerId: match.peerId,
      nextRecent: [],
    };
  }
  const filteredSame = fresh.filter((entry) => entry.peerId !== peerId);
  return {
    triggered: false,
    matchedPeerId: null,
    nextRecent: [...filteredSame, { peerId, ts: now }].slice(-12),
  };
}

/**
 * Pure cooldown checker for /selfdestruct room command (30s cooldown per room).
 */
export function evaluateSelfDestructCooldown(
  lastTriggeredAt: number,
  now: number,
  cooldownMs = SELF_DESTRUCT_COOLDOWN_MS
): { allowed: boolean; waitSec: number; nextLastAt: number } {
  const elapsed = now - lastTriggeredAt;
  if (lastTriggeredAt > 0 && elapsed < cooldownMs) {
    return {
      allowed: false,
      waitSec: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)),
      nextLastAt: lastTriggeredAt,
    };
  }
  return {
    allowed: true,
    waitSec: 0,
    nextLastAt: now,
  };
}
