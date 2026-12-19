export const MAX_DJ_QUEUE_ITEMS = 20;

export interface DjQueueItem {
  id: string;
  videoId: string;
  title: string;
  addedByPeerId: string;
  addedByName: string;
  addedAt: number;
}

export interface DjQueueState {
  mode: 'watch' | 'radio';
  currentItem: DjQueueItem | null;
  queue: DjQueueItem[];
  skipVotes: string[];
  updatedAt: number;
}

export function createInitialDjState(): DjQueueState {
  return {
    mode: 'watch',
    currentItem: null,
    queue: [],
    skipVotes: [],
    updatedAt: Date.now(),
  };
}

export function extractYouTubeVideoId(raw: string): string | null {
  const input = raw.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
  try {
    const u = new URL(input.startsWith('http') ? input : `https://${input}`);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      const idx = parts.findIndex((p) => ['embed', 'shorts', 'live'].includes(p));
      if (idx >= 0 && parts[idx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[idx + 1])) {
        return parts[idx + 1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function djSkipThreshold(connectedPeerCount: number): number {
  return Math.max(1, Math.ceil(Math.max(1, connectedPeerCount) / 2));
}

export function applyDjAction(
  state: DjQueueState,
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string },
  connectedPeerCount: number,
  now = Date.now()
): { next: DjQueueState; advanced: boolean } | null {
  const type = String(raw.type ?? '');
  const safeName = sender.name.trim().slice(0, 24) || 'Peer';

  if (type === 'dj:enqueue') {
    const rawTarget = String(raw.videoId ?? raw.url ?? '').trim();
    const videoId = extractYouTubeVideoId(rawTarget);
    if (!videoId) return null;
    const rawTitle = typeof raw.title === 'string' ? raw.title.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
    const title = (rawTitle || `YouTube · ${videoId}`).slice(0, 72);
    const mode: 'watch' | 'radio' = raw.mode === 'radio' ? 'radio' : raw.mode === 'watch' ? 'watch' : state.mode;

    if (state.currentItem && state.queue.length >= MAX_DJ_QUEUE_ITEMS) {
      return null;
    }

    const item: DjQueueItem = {
      id: crypto.randomUUID().slice(0, 10),
      videoId,
      title,
      addedByPeerId: sender.peerId,
      addedByName: safeName,
      addedAt: now,
    };

    if (!state.currentItem) {
      return {
        next: {
          mode,
          currentItem: item,
          queue: [...state.queue],
          skipVotes: [],
          updatedAt: now,
        },
        advanced: true,
      };
    }

    return {
      next: {
        mode,
        currentItem: state.currentItem,
        queue: [...state.queue, item].slice(0, MAX_DJ_QUEUE_ITEMS),
        skipVotes: [...state.skipVotes],
        updatedAt: now,
      },
      advanced: false,
    };
  }

  if (type === 'dj:remove') {
    const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim() : '';
    if (!itemId) return null;
    const target = state.queue.find((it) => it.id === itemId);
    if (!target || target.addedByPeerId !== sender.peerId) return null;
    return {
      next: {
        ...state,
        queue: state.queue.filter((it) => it.id !== itemId),
        updatedAt: now,
      },
      advanced: false,
    };
  }

  if (type === 'dj:vote-skip') {
    if (!state.currentItem) return null;
    const set = new Set(state.skipVotes);
    if (set.has(sender.peerId)) set.delete(sender.peerId);
    else set.add(sender.peerId);
    const nextVotes = Array.from(set);
    if (nextVotes.length >= djSkipThreshold(connectedPeerCount)) {
      const [nextTrack, ...rest] = state.queue;
      return {
        next: {
          ...state,
          currentItem: nextTrack ?? null,
          queue: rest,
          skipVotes: [],
          updatedAt: now,
        },
        advanced: true,
      };
    }
    return {
      next: { ...state, skipVotes: nextVotes, updatedAt: now },
      advanced: false,
    };
  }

  if (type === 'dj:advance') {
    const expectedId = typeof raw.currentId === 'string' ? raw.currentId : '';
    if (expectedId && state.currentItem && state.currentItem.id !== expectedId) {
      return null;
    }
    if (!state.currentItem && state.queue.length === 0) return null;
    const [nextTrack, ...rest] = state.queue;
    return {
      next: {
        ...state,
        currentItem: nextTrack ?? null,
        queue: rest,
        skipVotes: [],
        updatedAt: now,
      },
      advanced: true,
    };
  }

  return null;
}

export interface ScoreBreakdown {
  drawGuess: number;
  impostor: number;
  trivia: number;
  chess: number;
}

export interface ScoreboardEntry {
  peerId: string;
  name: string;
  totalPoints: number;
  breakdown: ScoreBreakdown;
  wins: number;
}

export type ScoreCategory = keyof ScoreBreakdown;

export interface RoomScoreboardState {
  entries: Record<string, ScoreboardEntry>;
  updatedAt: number;
}

export function createInitialScoreboard(): RoomScoreboardState {
  return { entries: {}, updatedAt: Date.now() };
}

export function awardRoomPoints(
  board: RoomScoreboardState,
  peer: { peerId: string; name: string },
  category: ScoreCategory,
  points: number,
  win = false,
  now = Date.now()
): RoomScoreboardState {
  if (!peer.peerId || points <= 0) return board;
  const prev = board.entries[peer.peerId] ?? {
    peerId: peer.peerId,
    name: peer.name.trim().slice(0, 24) || 'Peer',
    totalPoints: 0,
    breakdown: { drawGuess: 0, impostor: 0, trivia: 0, chess: 0 },
    wins: 0,
  };
  const nextBreakdown: ScoreBreakdown = {
    ...prev.breakdown,
    [category]: prev.breakdown[category] + points,
  };
  return {
    entries: {
      ...board.entries,
      [peer.peerId]: {
        peerId: peer.peerId,
        name: peer.name.trim().slice(0, 24) || prev.name,
        totalPoints: prev.totalPoints + points,
        breakdown: nextBreakdown,
        wins: prev.wins + (win ? 1 : 0),
      },
    },
    updatedAt: now,
  };
}

export function rankedScoreboardList(board: RoomScoreboardState): ScoreboardEntry[] {
  return Object.values(board.entries).sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.wins !== a.wins) return b.wins - a.wins;
    return a.name.localeCompare(b.name);
  });
}

export function scoreImpostorReveal(
  board: RoomScoreboardState,
  impostorState: {
    impostorPeerId: string;
    players: Record<string, string>;
    votes: Record<string, string>;
  },
  now = Date.now()
): RoomScoreboardState {
  const impId = impostorState.impostorPeerId;
  const playerIds = Object.keys(impostorState.players);
  if (!impId || playerIds.length < 2) return board;

  const tally = new Map<string, number>();
  for (const target of Object.values(impostorState.votes)) {
    tally.set(target, (tally.get(target) ?? 0) + 1);
  }
  let topTarget = '';
  let topCount = 0;
  let tied = false;
  for (const [tid, count] of tally) {
    if (count > topCount) {
      topTarget = tid;
      topCount = count;
      tied = false;
    } else if (count === topCount) {
      tied = true;
    }
  }

  const caught = topCount > 0 && !tied && topTarget === impId;
  let next = board;
  if (caught) {
    for (const [voterId, target] of Object.entries(impostorState.votes)) {
      if (voterId !== impId && target === impId) {
        next = awardRoomPoints(
          next,
          { peerId: voterId, name: impostorState.players[voterId] ?? 'Peer' },
          'impostor',
          15,
          true,
          now
        );
      }
    }
  } else {
    next = awardRoomPoints(
      next,
      { peerId: impId, name: impostorState.players[impId] ?? 'Peer' },
      'impostor',
      20,
      true,
      now
    );
  }
  return next;
}
