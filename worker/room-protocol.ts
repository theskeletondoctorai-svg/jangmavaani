export const ROOM_IDLE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_ROOM_PEERS = 10;

const DEUTSCH_ACTIONS = new Set(['round-sync', 'score', 'prompt']);
const DEUTSCH_LEVELS = new Set(['ALL', 'A1', 'A2', 'B1']);
const DEUTSCH_TOPICS = new Set(['All', 'Café', 'Travel', 'Work', 'Small Talk', 'Tech']);

function boundedInt(val: unknown, min: number, max: number): number | null {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) return null;
  return val;
}

export function sanitizeDeutschRelay(
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string }
): Record<string, unknown> | null {
  const action = typeof raw.action === 'string' ? raw.action : '';
  if (!DEUTSCH_ACTIONS.has(action)) return null;

  if (action === 'round-sync') {
    const seed = boundedInt(raw.seed, 1, 999_999);
    const level = typeof raw.level === 'string' && DEUTSCH_LEVELS.has(raw.level) ? raw.level : 'ALL';
    if (seed === null) return null;
    return {
      type: 'deutsch',
      from: sender.peerId,
      fromName: sender.name,
      action,
      seed,
      level,
      ts: Date.now(),
    };
  }

  if (action === 'score') {
    const seed = boundedInt(raw.seed, 1, 999_999);
    const score = boundedInt(raw.score, 0, 500);
    const streak = boundedInt(raw.streak, 0, 50);
    const answered = boundedInt(raw.answered, 0, 50);
    const total = boundedInt(raw.total, 1, 50);
    if (seed === null || score === null || streak === null || answered === null || total === null) {
      return null;
    }
    return {
      type: 'deutsch',
      from: sender.peerId,
      fromName: sender.name,
      action,
      seed,
      score,
      streak,
      answered,
      total,
      ts: Date.now(),
    };
  }

  const promptIndex = boundedInt(raw.promptIndex, 0, 199);
  const topic = typeof raw.topic === 'string' && DEUTSCH_TOPICS.has(raw.topic) ? raw.topic : 'All';
  if (promptIndex === null) return null;
  return {
    type: 'deutsch',
    from: sender.peerId,
    fromName: sender.name,
    action,
    promptIndex,
    topic,
    ts: Date.now(),
  };
}
