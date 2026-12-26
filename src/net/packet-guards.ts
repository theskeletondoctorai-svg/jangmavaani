// Bound independent bursts per connection. Keep ICE and drawing traffic separate from UI events.
export class PacketBudget {
  private windows = new Map<string, { until: number; count: number }>();

  allow(bucket: string, limit: number, interval = 1000, now = Date.now()): boolean {
    let current = this.windows.get(bucket);
    if (!current || now >= current.until) {
      current = { until: now + interval, count: 0 };
      this.windows.set(bucket, current);
    }
    return ++current.count <= limit;
  }
}

export function displayName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim().slice(0, 24) || 'Friend';
}

export function ownsActivity(id: unknown, peerId: string): id is string {
  return typeof id === 'string' && id.length <= 64 && id.startsWith(peerId + '.') &&
    /^[\w-]+\.[\w-]+$/.test(id);
}

// Sender identity comes from the socket attachment. A client cannot revise another peer's poll.
export function validPoll(p: Record<string, unknown>, peerId: string): boolean {
  const options = p.options;
  return ownsActivity(p.id, peerId) && Number.isSafeInteger(p.revision) && Number(p.revision) > 0 &&
    typeof p.question === 'string' && !!p.question.trim() && p.question.length <= 180 &&
    Array.isArray(options) && options.length >= 2 && options.length <= 4 &&
    options.every(o => typeof o === 'string' && !!o.trim() && o.length <= 70) &&
    Array.isArray(p.counts) && p.counts.length === options.length &&
    p.counts.every(n => Number.isInteger(n) && n >= 0 && n <= 10) &&
    p.counts.reduce((a, b) => a + b, 0) <= 10;
}

// Bound allocations before the UI builds wheel segments or an entire quiz.
export function validGamePacket(p: Record<string, unknown>): boolean {
  if (p.game === 'wheel') {
    return Array.isArray(p.slices) && p.slices.length >= 2 && p.slices.length <= 12 &&
      p.slices.every(s => typeof s === 'string' && s.length > 0 && s.length <= 28) &&
      Number.isInteger(p.winnerIdx) && Number(p.winnerIdx) >= 0 && Number(p.winnerIdx) < p.slices.length &&
      Number.isInteger(p.rotations) && Number(p.rotations) >= 4 && Number(p.rotations) <= 6;
  }
  if (p.game !== 'trivia' && p.game !== 'trivia-v2') return false;
  if (typeof p.matchId !== 'string' || !p.matchId || p.matchId.length > 24) return false;
  switch (p.action) {
    case 'start':
      return Array.isArray(p.questions) && p.questions.length > 0 && p.questions.length <= 20 &&
        p.questions.every(q => q &&
          (p.game === 'trivia' ? typeof q.cat === 'string' && typeof q.q === 'string' :
            typeof q.category === 'string' && typeof q.difficulty === 'string' && typeof q.question === 'string') &&
          Array.isArray(q.choices) && q.choices.length === 4 && q.choices.every((c: unknown) => typeof c === 'string') &&
          Number.isInteger(q.correct) && q.correct >= 0 && q.correct < 4);
    case 'answer':
      return Number.isInteger(p.choice) && Number(p.choice) >= 0 && Number(p.choice) < 4 &&
        (p.elapsedMs === undefined || Number.isFinite(p.elapsedMs));
    case 'next':
      return Number.isInteger(p.qIndex) && Number(p.qIndex) >= 1 && Number(p.qIndex) <= 20;
    default:
      return p.game === 'trivia-v2' && (p.action === 'reveal' || p.action === 'podium');
  }
}
