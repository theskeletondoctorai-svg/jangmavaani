import { normalizeGuessText } from '../src/games/normalizeGuess.ts';
export const ROOM_IDLE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export { updateStage, emptyStage } from './stage-protocol.ts';
import { Chess } from 'chess.js';
import { IMPOSTOR_BANK as FULL_IMPOSTOR_BANK, type ImpostorWordPair } from '../src/games/impostorBank.ts';
import {
  DRAW_WORDS,
  buildProgressiveMask,
  levenshteinDistance,
  type DrawOp,
  type DrawWordEntry,
} from '../src/games/drawWords.ts';
import { pickFromShuffleBag } from '../src/games/shuffleBag.ts';

export const MAX_ROOM_PEERS = 10;
export const MAX_THERMAL_WALL_STRIPS = 12;
export const MAX_THERMAL_PAYLOAD_BYTES = 36_864; // 36 KB
export const MAX_ROOM_CHAT_HISTORY = 40;

const DEUTSCH_ACTIONS = new Set(['round-sync', 'score', 'prompt']);
const DEUTSCH_LEVELS = new Set(['ALL', 'A1', 'A2', 'B1']);
const DEUTSCH_TOPICS = new Set(['All', 'Café', 'Travel', 'Work', 'Small Talk', 'Tech']);
const THERMAL_STOCKS = new Set([
  'ORIGINAL',
  'SILVER-HALIDE',
  'THERMAL',
  'VHS-90S',
  'DISPO-FILM',
  'NIGHT-VISION',
  'FISHEYE',
  'COMIC-INK',
  'CYBER-GLITCH',
  'MIRROR-TWIN',
  'PIXEL-8BIT',
  'NOIR-DITHER',
  'NEWSPRINT',
  'CHARCOAL-EDGE',
  'XRAY-NEGATIVE',
  'SCANLINE-CRT',
  'CYAN-THERMAL',
  'MINT-PHOSPHOR',
  'CAD-WIREFRAME',
]);
const THERMAL_DATA_RE = /^data:image\/(webp|png);base64,[A-Za-z0-9+/=]+$/;

export interface ThermalStrip {
  id: string;
  peerId: string;
  name: string;
  stock: string;
  caption: string;
  dataUrl: string;
  createdAt: number;
}

export function sanitizeThermalPacket(
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string }
):
  | { kind: 'post-strip'; strip: ThermalStrip }
  | { kind: 'group-snap'; countdownMs: number; from: string; fromName: string }
  | null {
  const action = typeof raw.action === 'string' ? raw.action : '';

  if (action === 'group-snap') {
    const ms =
      typeof raw.countdownMs === 'number' && Number.isInteger(raw.countdownMs)
        ? Math.max(1000, Math.min(5000, raw.countdownMs))
        : 3000;
    return { kind: 'group-snap', countdownMs: ms, from: sender.peerId, fromName: sender.name };
  }

  if (action === 'post-strip') {
    const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
    if (!dataUrl || dataUrl.length > MAX_THERMAL_PAYLOAD_BYTES || !THERMAL_DATA_RE.test(dataUrl)) {
      return null;
    }
    const caption =
      typeof raw.caption === 'string'
        ? raw.caption.replace(/[\r\n]+/g, ' ').trim().slice(0, 32)
        : '';
    const stock =
      typeof raw.stock === 'string' && THERMAL_STOCKS.has(raw.stock)
        ? raw.stock
        : 'CYAN-THERMAL';
    return {
      kind: 'post-strip',
      strip: {
        id: crypto.randomUUID().slice(0, 12),
        peerId: sender.peerId,
        name: sender.name,
        stock,
        caption,
        dataUrl,
        createdAt: Date.now(),
      },
    };
  }

  return null;
}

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

export type ChessClockPreset = 'none' | '3+2' | '5+0' | '10+0';

export interface ChessSeatPlayer {
  peerId: string;
  name: string;
}

export interface ChessRoomState {
  white: ChessSeatPlayer | null;
  black: ChessSeatPlayer | null;
  fen: string;
  pgn: string;
  turn: 'w' | 'b';
  clockPreset: ChessClockPreset;
  whiteMs: number;
  blackMs: number;
  lastMoveAt: number | null;
  lastMove: { from: string; to: string; san: string } | null;
  status: 'waiting' | 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'timeout';
  winner: 'w' | 'b' | 'draw' | null;
  drawOfferFrom: 'w' | 'b' | null;
  moveCount: number;
}

const CHESS_INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const CHESS_UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const CLOCK_PRESETS: Record<ChessClockPreset, { baseMs: number; incMs: number }> = {
  none: { baseMs: 0, incMs: 0 },
  '3+2': { baseMs: 180_000, incMs: 2_000 },
  '5+0': { baseMs: 300_000, incMs: 0 },
  '10+0': { baseMs: 600_000, incMs: 0 },
};

export function createInitialChessRoomState(clockPreset: ChessClockPreset = 'none'): ChessRoomState {
  const baseMs = CLOCK_PRESETS[clockPreset].baseMs;
  return {
    white: null,
    black: null,
    fen: CHESS_INITIAL_FEN,
    pgn: '',
    turn: 'w',
    clockPreset,
    whiteMs: baseMs,
    blackMs: baseMs,
    lastMoveAt: null,
    lastMove: null,
    status: 'waiting',
    winner: null,
    drawOfferFrom: null,
    moveCount: 0,
  };
}

export function vacateChessSeat(state: ChessRoomState, peerId: string): ChessRoomState | null {
  const wasWhite = state.white?.peerId === peerId;
  const wasBlack = state.black?.peerId === peerId;
  if (!wasWhite && !wasBlack) return null;
  return {
    ...state,
    white: wasWhite ? null : state.white,
    black: wasBlack ? null : state.black,
    drawOfferFrom:
      (wasWhite && state.drawOfferFrom === 'w') || (wasBlack && state.drawOfferFrom === 'b')
        ? null
        : state.drawOfferFrom,
  };
}

export function applyChessPacket(
  state: ChessRoomState,
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string },
  now = Date.now()
): ChessRoomState | null {
  const action = typeof raw.action === 'string' ? raw.action : '';
  const senderColor: 'w' | 'b' | null =
    state.white?.peerId === sender.peerId ? 'w' : state.black?.peerId === sender.peerId ? 'b' : null;

  if (action === 'take-seat') {
    const seat = raw.seat;
    if (seat !== 'w' && seat !== 'b' && seat !== 'spectator') return null;
    if (seat === 'spectator') {
      return vacateChessSeat(state, sender.peerId) ?? state;
    }
    const occupied = seat === 'w' ? state.white : state.black;
    if (occupied && occupied.peerId !== sender.peerId) return null;
    const player: ChessSeatPlayer = { peerId: sender.peerId, name: sender.name.slice(0, 24) || 'Friend' };
    const next: ChessRoomState = {
      ...state,
      white: seat === 'w' ? player : state.white?.peerId === sender.peerId ? null : state.white,
      black: seat === 'b' ? player : state.black?.peerId === sender.peerId ? null : state.black,
    };
    if (next.status === 'waiting' && next.white && next.black) {
      next.status = 'active';
    }
    return next;
  }

  if (action === 'swap-sides') {
    if (state.moveCount > 0 || !senderColor) return null;
    return {
      ...state,
      white: state.black,
      black: state.white,
      drawOfferFrom: null,
    };
  }

  if (action === 'set-clock') {
    if (state.moveCount > 0 || !senderColor) return null;
    const preset = typeof raw.preset === 'string' ? (raw.preset as ChessClockPreset) : null;
    if (!preset || !(preset in CLOCK_PRESETS)) return null;
    const baseMs = CLOCK_PRESETS[preset].baseMs;
    return {
      ...state,
      clockPreset: preset,
      whiteMs: baseMs,
      blackMs: baseMs,
      lastMoveAt: null,
    };
  }

  if (action === 'move') {
    if (state.status !== 'waiting' && state.status !== 'active') return null;
    if (senderColor !== state.turn) return null;
    const uci = typeof raw.uci === 'string' ? raw.uci.trim().toLowerCase() : '';
    if (!CHESS_UCI_RE.test(uci)) return null;

    let whiteMs = state.whiteMs;
    let blackMs = state.blackMs;
    const cfg = CLOCK_PRESETS[state.clockPreset];
    if (state.clockPreset !== 'none' && state.lastMoveAt !== null) {
      const elapsed = Math.max(0, now - state.lastMoveAt);
      if (state.turn === 'w') {
        whiteMs = Math.max(0, whiteMs - elapsed);
        if (whiteMs === 0) {
          return { ...state, whiteMs: 0, status: 'timeout', winner: 'b', drawOfferFrom: null };
        }
        whiteMs += cfg.incMs;
      } else {
        blackMs = Math.max(0, blackMs - elapsed);
        if (blackMs === 0) {
          return { ...state, blackMs: 0, status: 'timeout', winner: 'w', drawOfferFrom: null };
        }
        blackMs += cfg.incMs;
      }
    }

    const chess = new Chess();
    if (state.pgn) {
      try {
        chess.loadPgn(state.pgn);
      } catch {
        chess.load(state.fen);
      }
    } else if (state.fen !== CHESS_INITIAL_FEN) {
      chess.load(state.fen);
    }

    let moveResult;
    try {
      moveResult = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length === 5 ? uci[4] : undefined,
      });
    } catch {
      return null;
    }
    if (!moveResult) return null;

    let status: ChessRoomState['status'] = 'active';
    let winner: ChessRoomState['winner'] = null;
    if (chess.isCheckmate()) {
      status = 'checkmate';
      winner = moveResult.color;
    } else if (chess.isStalemate()) {
      status = 'stalemate';
      winner = 'draw';
    } else if (chess.isDraw()) {
      status = 'draw';
      winner = 'draw';
    }

    return {
      ...state,
      fen: chess.fen(),
      pgn: chess.pgn(),
      turn: chess.turn(),
      whiteMs,
      blackMs,
      lastMoveAt: status === 'active' && state.clockPreset !== 'none' ? now : null,
      lastMove: { from: moveResult.from, to: moveResult.to, san: moveResult.san },
      status,
      winner,
      drawOfferFrom: null,
      moveCount: state.moveCount + 1,
    };
  }

  if (action === 'resign') {
    if (!senderColor || (state.status !== 'active' && state.status !== 'waiting')) return null;
    return {
      ...state,
      status: 'resigned',
      winner: senderColor === 'w' ? 'b' : 'w',
      drawOfferFrom: null,
      lastMoveAt: null,
    };
  }

  if (action === 'offer-draw') {
    if (!senderColor || state.status !== 'active') return null;
    return { ...state, drawOfferFrom: senderColor };
  }

  if (action === 'accept-draw') {
    if (!senderColor || !state.drawOfferFrom || state.drawOfferFrom === senderColor) return null;
    return {
      ...state,
      status: 'draw',
      winner: 'draw',
      drawOfferFrom: null,
      lastMoveAt: null,
    };
  }

  if (action === 'decline-draw') {
    if (!senderColor || !state.drawOfferFrom || state.drawOfferFrom === senderColor) return null;
    return { ...state, drawOfferFrom: null };
  }

  if (action === 'rematch') {
    if (!senderColor) return null;
    const swap = raw.swap === true;
    const base = createInitialChessRoomState(state.clockPreset);
    const white = swap ? state.black : state.white;
    const black = swap ? state.white : state.black;
    return {
      ...base,
      white,
      black,
      status: white && black ? 'active' : 'waiting',
    };
  }

  return null;
}

export interface RoomChatReply {
  name: string;
  text: string;
}

export interface RoomChatRecord {
  id: string;
  msgId?: string;
  peerId: string;
  senderId?: string;
  name: string;
  senderName?: string;
  text: string;
  reply: RoomChatReply | null;
  ts: number;
  timestamp?: number;
}

export interface WatchSyncRecord {
  active: boolean;
  kind: 'youtube' | 'local';
  videoId: string;
  title: string;
  playing: boolean;
  positionSec: number;
  updatedAt: number;
  by: string;
}

const YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const CHAT_ID_RE = /^[a-zA-Z0-9._-]{4,64}$/;

export function sanitizeRoomChatPacket(
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string }
): RoomChatRecord | null {
  const rawText = typeof raw.text === 'string' ? raw.text.trim().slice(0, 1200) : '';
  if (!rawText) return null;

  const rawId = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '';
  const id = CHAT_ID_RE.test(rawId)
    ? rawId
    : `${sender.peerId}.${crypto.randomUUID().slice(0, 12)}`;

  let reply: RoomChatReply | null = null;
  if (raw.reply && typeof raw.reply === 'object' && !Array.isArray(raw.reply)) {
    const rep = raw.reply as Record<string, unknown>;
    const rName = typeof rep.name === 'string' ? rep.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 24) : '';
    const rText = typeof rep.text === 'string' ? rep.text.replace(/[\r\n]+/g, ' ').trim().slice(0, 160) : '';
    if (rName && rText) {
      reply = { name: rName, text: rText };
    }
  }

  const safeName = sender.name.slice(0, 24) || 'Peer';
  const now = Date.now();
  return {
    id,
    msgId: id,
    peerId: sender.peerId,
    senderId: sender.peerId,
    name: safeName,
    senderName: safeName,
    text: rawText,
    reply,
    ts: now,
    timestamp: now,
  };
}

export function sanitizeWatchPacket(
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string }
): WatchSyncRecord | null {
  const now = Date.now();
  const by = sender.name.slice(0, 24) || 'Peer';
  if (raw.active === false) {
    return {
      active: false,
      kind: 'youtube',
      videoId: '',
      title: '',
      playing: false,
      positionSec: 0,
      updatedAt: now,
      by,
    };
  }

  const kind = raw.kind === 'local' ? 'local' : 'youtube';
  const videoId = typeof raw.videoId === 'string' ? raw.videoId.trim() : '';
  if (kind === 'youtube' && !YT_ID_RE.test(videoId)) return null;

  const title =
    typeof raw.title === 'string'
      ? raw.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 120)
      : kind === 'youtube'
        ? `YouTube · ${videoId}`
        : 'Local video';
  const playing = raw.playing === true;
  const rawPos =
    typeof raw.positionSec === 'number' && Number.isFinite(raw.positionSec)
      ? raw.positionSec
      : 0;
  const positionSec = Math.max(0, Math.min(86_400, rawPos));

  return {
    active: true,
    kind,
    videoId: kind === 'youtube' ? videoId : '',
    title,
    playing,
    positionSec,
    updatedAt: now,
    by,
  };
}

// ---------------------------------------------------------------------------
// Privacy-Preserving Room Party Games: Impostor (Word Spy) & Draw & Guess
// ---------------------------------------------------------------------------

export type ImpostorHelpMode = 'decoy' | 'category' | 'blank';
export type ImpostorStatus = 'reveal-role' | 'clue' | 'voting' | 'last-chance' | 'revealed';

export interface ImpostorRoundState {
  roundId: string;
  status: ImpostorStatus;
  category: string;
  word: string;
  decoyWord: string;
  subtleHint: string;
  helpMode: ImpostorHelpMode;
  impostorPeerId: string;
  impostorPeerIds: string[];
  hostPeerId: string;
  players: Record<string, string>; // peerId -> name
  turnOrder: string[];
  turnIndex: number;
  clues: Record<string, string>;
  votes: Record<string, string>; // voterPeerId -> targetPeerId
  scores: Record<string, number>;
  roundNumber: number;
  totalRounds: number;
  discussionSec: number;
  discussionEndsAt: number;
  lastChanceEndsAt: number;
  caughtCorrectly: boolean | null;
  lastChanceGuess: string | null;
  lastChanceHit: boolean | null;
  selectedCategories: string[];
  pairId: string;
  startedAt: number;
}

export interface ImpostorClientView {
  roundId: string;
  status: ImpostorStatus;
  category: string;
  helpMode: ImpostorHelpMode;
  yourRole: 'impostor' | 'crew';
  secretWord: string | null;
  decoyWord: string | null;
  subtleHint: string | null;
  impostorPeerId: string | null;
  impostorPeerIds: string[];
  hostPeerId: string;
  players: Array<{ peerId: string; name: string }>;
  turnOrder: string[];
  turnIndex: number;
  clues: Record<string, string>;
  votes: Record<string, string>;
  scores: Record<string, number>;
  roundNumber: number;
  totalRounds: number;
  discussionSec: number;
  discussionEndsAt: number;
  lastChanceEndsAt: number;
  caughtCorrectly: boolean | null;
  lastChanceGuess: string | null;
  lastChanceHit: boolean | null;
}

export interface ImpostorCreateOptions {
  categories?: string[];
  helpMode?: ImpostorHelpMode;
  impostorCount?: 1 | 2;
  discussionSec?: 60 | 90 | 120;
  totalRounds?: 1 | 3 | 5;
  roundNumber?: number;
  scores?: Record<string, number>;
  usedIds?: string[];
  startPhase?: 'reveal-role' | 'clue';
}

// Legacy 4-category bank retained strictly for backward-compatible unit calls passing 'Places'
const LEGACY_IMPOSTOR_CATEGORIES = new Map<string, string>([
  ['places', 'Places & Hangouts'],
  ['food & drink', 'Desi Street Food & Dishes'],
  ['tech & objects', 'Everyday Objects'],
  ['german a1', 'Everyday Objects'],
]);

export function createImpostorRound(
  peers: Array<{ peerId: string; name: string }>,
  hostPeerId: string,
  categoryHint?: string,
  rand = Math.random,
  options?: ImpostorCreateOptions
): ImpostorRoundState | null {
  if (peers.length < 2) return null;

  const requestedCats =
    options?.categories && options.categories.length > 0
      ? options.categories
      : categoryHint && categoryHint.trim()
        ? [LEGACY_IMPOSTOR_CATEGORIES.get(categoryHint.trim().toLowerCase()) ?? categoryHint.trim()]
        : [];

  let pool: ReadonlyArray<ImpostorWordPair> = FULL_IMPOSTOR_BANK;
  if (requestedCats.length > 0) {
    const allowed = new Set(requestedCats.map((c) => c.toLowerCase()));
    const filtered = FULL_IMPOSTOR_BANK.filter((p) => allowed.has(p.category.toLowerCase()));
    if (filtered.length > 0) pool = filtered;
  }

  const { picked } = pickFromShuffleBag(pool, options?.usedIds ?? [], 1, rand);
  const chosen = picked[0] ?? pool[Math.floor(rand() * pool.length)];

  const maxImpostors = peers.length >= 5 && options?.impostorCount === 2 ? 2 : 1;
  const shuffledPeers = [...peers];
  for (let i = shuffledPeers.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = shuffledPeers[i];
    shuffledPeers[i] = shuffledPeers[j];
    shuffledPeers[j] = tmp;
  }
  const impostorPeerIds = shuffledPeers.slice(0, maxImpostors).map((p) => p.peerId);
  const turnOrder = peers.map((p) => p.peerId);
  const players: Record<string, string> = {};
  for (const p of peers) players[p.peerId] = p.name.slice(0, 24) || 'Peer';

  const now = Date.now();
  const discussionSec = options?.discussionSec === 60 || options?.discussionSec === 120 ? options.discussionSec : 90;
  const helpMode: ImpostorHelpMode =
    options?.helpMode === 'decoy' || options?.helpMode === 'blank' ? options.helpMode : 'category';
  const totalRounds = options?.totalRounds === 3 || options?.totalRounds === 5 ? options.totalRounds : 1;
  const roundNumber = Math.max(1, options?.roundNumber ?? 1);

  return {
    roundId: crypto.randomUUID().slice(0, 12),
    status: options?.startPhase ?? 'clue',
    category: chosen.category,
    word: chosen.word,
    decoyWord: chosen.decoyWord,
    subtleHint: chosen.subtleHint,
    helpMode,
    impostorPeerId: impostorPeerIds[0],
    impostorPeerIds,
    hostPeerId,
    players,
    turnOrder,
    turnIndex: 0,
    clues: {},
    votes: {},
    scores: { ...(options?.scores ?? {}) },
    roundNumber,
    totalRounds,
    discussionSec,
    discussionEndsAt: now + discussionSec * 1000,
    lastChanceEndsAt: 0,
    caughtCorrectly: null,
    lastChanceGuess: null,
    lastChanceHit: null,
    selectedCategories: requestedCats,
    pairId: chosen.id,
    startedAt: now,
  };
}

export function buildImpostorClientView(state: ImpostorRoundState, recipientPeerId: string): ImpostorClientView {
  const isImpostor = state.impostorPeerIds.includes(recipientPeerId) || recipientPeerId === state.impostorPeerId;
  const reveal = state.status === 'revealed';
  const showImpostorHelp = isImpostor && !reveal;

  return {
    roundId: state.roundId,
    status: state.status,
    category: state.helpMode === 'blank' && isImpostor && !reveal ? 'Hidden Category' : state.category,
    helpMode: state.helpMode,
    yourRole: isImpostor ? 'impostor' : 'crew',
    // Strict anti-cheat: Impostor NEVER receives secretWord before reveal; Crew NEVER receives impostorPeerId before reveal
    secretWord: reveal || !isImpostor ? state.word : null,
    decoyWord: showImpostorHelp && state.helpMode === 'decoy' ? state.decoyWord : null,
    subtleHint: showImpostorHelp && state.helpMode !== 'blank' ? state.subtleHint : null,
    impostorPeerId: reveal || (state.status === 'last-chance' && state.caughtCorrectly) ? state.impostorPeerId : null,
    impostorPeerIds: reveal || (state.status === 'last-chance' && state.caughtCorrectly) ? [...state.impostorPeerIds] : [],
    hostPeerId: state.hostPeerId,
    players: Object.entries(state.players).map(([peerId, name]) => ({ peerId, name })),
    turnOrder: [...state.turnOrder],
    turnIndex: state.turnIndex,
    clues: { ...state.clues },
    votes: { ...state.votes },
    scores: { ...state.scores },
    roundNumber: state.roundNumber,
    totalRounds: state.totalRounds,
    discussionSec: state.discussionSec,
    discussionEndsAt: state.discussionEndsAt,
    lastChanceEndsAt: state.lastChanceEndsAt,
    caughtCorrectly: state.caughtCorrectly,
    lastChanceGuess: state.lastChanceGuess,
    lastChanceHit: state.lastChanceHit,
  };
}

function scoreImpostorOutcome(state: ImpostorRoundState, caught: boolean, lastChanceHit: boolean): Record<string, number> {
  const next = { ...state.scores };
  const impSet = new Set(state.impostorPeerIds);
  if (caught) {
    for (const pid of Object.keys(state.players)) {
      if (!impSet.has(pid)) next[pid] = (next[pid] ?? 0) + 100;
    }
    for (const [voter, target] of Object.entries(state.votes)) {
      if (!impSet.has(voter) && impSet.has(target)) next[voter] = (next[voter] ?? 0) + 50;
    }
    if (lastChanceHit) {
      for (const imp of impSet) next[imp] = (next[imp] ?? 0) + 80;
    }
  } else {
    for (const imp of impSet) next[imp] = (next[imp] ?? 0) + 150;
  }
  return next;
}

export function applyImpostorAction(
  state: ImpostorRoundState | null,
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string },
  now = Date.now()
): ImpostorRoundState | null {
  if (!state) return null;
  const action = typeof raw.action === 'string' ? raw.action : '';
  if (!state.players[sender.peerId]) {
    state.players[sender.peerId] = sender.name.slice(0, 24) || 'Peer';
  }
  if (action === 'begin-clues' && state.status === 'reveal-role') {
    return {
      ...state,
      status: 'clue',
      turnIndex: 0,
      discussionEndsAt: now + state.discussionSec * 1000,
    };
  }
  if (action === 'advance-turn' && state.status === 'clue') {
    return { ...state, turnIndex: (state.turnIndex + 1) % Math.max(1, state.turnOrder.length) };
  }
  if (action === 'clue' && state.status === 'clue') {
    const clue = typeof raw.text === 'string' ? raw.text.replace(/[\r\n]+/g, ' ').trim().slice(0, 32) : '';
    if (!clue) return null;
    const nextClues = { ...state.clues, [sender.peerId]: clue };
    const isCurrentTurn = state.turnOrder[state.turnIndex] === sender.peerId;
    const nextTurnIndex = isCurrentTurn
      ? (state.turnIndex + 1) % Math.max(1, state.turnOrder.length)
      : state.turnIndex;
    return { ...state, clues: nextClues, turnIndex: nextTurnIndex };
  }
  if (action === 'start-vote' && (state.status === 'clue' || state.status === 'reveal-role')) {
    return { ...state, status: 'voting' };
  }
  if (action === 'vote' && state.status === 'voting') {
    const target = typeof raw.targetPeerId === 'string' ? raw.targetPeerId : '';
    if (!state.players[target] || target === sender.peerId) return null;
    const nextVotes = { ...state.votes, [sender.peerId]: target };
    const playerCount = Object.keys(state.players).length;
    const allVoted = Object.keys(nextVotes).length >= playerCount;
    if (!allVoted) {
      return { ...state, votes: nextVotes };
    }
    const tallies = new Map<string, number>();
    for (const voted of Object.values(nextVotes)) {
      tallies.set(voted, (tallies.get(voted) ?? 0) + 1);
    }
    let topId = '';
    let topCount = -1;
    for (const [pid, cnt] of tallies) {
      if (cnt > topCount) {
        topId = pid;
        topCount = cnt;
      }
    }
    const caught = state.impostorPeerIds.includes(topId);
    if (caught && state.helpMode !== 'decoy') {
      return {
        ...state,
        votes: nextVotes,
        caughtCorrectly: true,
        status: 'last-chance',
        lastChanceEndsAt: now + 15_000,
      };
    }
    return {
      ...state,
      votes: nextVotes,
      caughtCorrectly: caught,
      scores: scoreImpostorOutcome({ ...state, votes: nextVotes }, caught, false),
      status: 'revealed',
    };
  }
  if (action === 'last-chance-guess' && state.status === 'last-chance') {
    if (!state.impostorPeerIds.includes(sender.peerId) && sender.peerId !== state.hostPeerId) return null;
    const guess = typeof raw.guess === 'string' ? raw.guess.trim().slice(0, 48) : '';
    const normGuess = normalizeGuessText(guess);
    const normWord = normalizeGuessText(state.word);
    const hit = Boolean(normGuess && normGuess === normWord);
    return {
      ...state,
      lastChanceGuess: guess,
      lastChanceHit: hit,
      scores: scoreImpostorOutcome(state, true, hit),
      status: 'revealed',
    };
  }
  if (action === 'reveal') {
    const caught = state.caughtCorrectly === true;
    return {
      ...state,
      status: 'revealed',
      scores: state.status === 'revealed' ? state.scores : scoreImpostorOutcome(state, caught, false),
    };
  }
  return null;
}

export interface DrawGuessState {
  roundId: string;
  deck: 'party' | 'german';
  drawerPeerId: string;
  drawerName: string;
  word: string;
  wordId?: string;
  wordPoints?: number;
  hintLabel: string;
  turnSec: number;
  startedAt: number;
  endsAt: number;
  pickEndsAt: number;
  choices: DrawWordEntry[];
  solvedBy: Array<{ peerId: string; name: string; points: number }>;
  scores: Record<string, number>;
  status: 'picking' | 'active' | 'ended' | 'podium';
  roundNumber: number;
  totalRounds: number;
  turnQueue: string[];
  turnIndex: number;
  ops: DrawOp[];
}

export interface DrawGuessClientView {
  roundId: string;
  deck: 'party' | 'german';
  drawerPeerId: string;
  drawerName: string;
  maskedWord: string;
  secretWord: string | null;
  hintLabel: string;
  turnSec: number;
  startedAt: number;
  endsAt: number;
  pickEndsAt: number;
  choices: DrawWordEntry[];
  solvedBy: Array<{ peerId: string; name: string; points: number }>;
  scores: Record<string, number>;
  status: 'picking' | 'active' | 'ended' | 'podium';
  roundNumber: number;
  totalRounds: number;
  turnQueue: string[];
  turnIndex: number;
  ops: DrawOp[];
}

const DRAW_WORDS_GERMAN: ReadonlyArray<[string, string]> = [
  ['Bahnhof', 'Train station (der Bahnhof)'],
  ['Regenschirm', 'Umbrella (der Regenschirm)'],
  ['Schlüssel', 'Key (der Schlüssel)'],
  ['Kaffee', 'Coffee (der Kaffee)'],
  ['Fahrrad', 'Bicycle (das Fahrrad)'],
  ['Flughafen', 'Airport (der Flughafen)'],
  ['Krankenhaus', 'Hospital (das Krankenhaus)'],
  ['Brille', 'Glasses (die Brille)'],
  ['Bäckerei', 'Bakery (die Bäckerei)'],
  ['Uhr', 'Clock / Watch (die Uhr)'],
];

export { normalizeGuessText };

export function maskSecretWord(word: string, elapsedRatio = 0): string {
  return buildProgressiveMask(word, elapsedRatio);
}

export function createDrawGuessRound(
  drawer: { peerId: string; name: string },
  deck: 'party' | 'german',
  prevScores: Record<string, number> = {},
  rand = Math.random,
  now = Date.now(),
  opts?: { usedIds?: string[]; turnSec?: number; totalRounds?: number; roundNumber?: number; turnQueue?: string[]; turnIndex?: number }
): DrawGuessState {
  const isDe = deck === 'german';
  const turnSec = opts?.turnSec === 60 || opts?.turnSec === 100 ? opts.turnSec : 60;
  let word = '';
  let hintLabel = '';
  let wordId: string | undefined;
  let wordPoints = 100;

  if (isDe) {
    const entry = DRAW_WORDS_GERMAN[Math.floor(rand() * DRAW_WORDS_GERMAN.length)];
    word = entry[0];
    hintLabel = `German A1/A2 · ${word.length} letters`;
  } else {
    const { picked } = pickFromShuffleBag(DRAW_WORDS, opts?.usedIds ?? [], 1, rand);
    const entry = picked[0] ?? DRAW_WORDS[0];
    word = entry.word;
    wordId = entry.id;
    wordPoints = entry.points;
    hintLabel = `${entry.category} · ${entry.difficulty.toUpperCase()} · ${word.length} letters`;
  }

  return {
    roundId: crypto.randomUUID().slice(0, 12),
    deck,
    drawerPeerId: drawer.peerId,
    drawerName: drawer.name.slice(0, 24) || 'Peer',
    word,
    wordId,
    wordPoints,
    hintLabel,
    turnSec,
    startedAt: now,
    endsAt: now + turnSec * 1000,
    pickEndsAt: 0,
    choices: [],
    solvedBy: [],
    scores: { ...prevScores },
    status: 'active',
    roundNumber: opts?.roundNumber ?? 1,
    totalRounds: opts?.totalRounds ?? 3,
    turnQueue: opts?.turnQueue ?? [drawer.peerId],
    turnIndex: opts?.turnIndex ?? 0,
    ops: [],
  };
}

export function createDrawPickerRound(
  drawer: { peerId: string; name: string },
  choices: DrawWordEntry[],
  opts: {
    turnSec: 60 | 80 | 100;
    roundNumber: number;
    totalRounds: number;
    turnQueue: string[];
    turnIndex: number;
    prevScores: Record<string, number>;
    now?: number;
  }
): DrawGuessState {
  const now = opts.now ?? Date.now();
  return {
    roundId: crypto.randomUUID().slice(0, 12),
    deck: 'party',
    drawerPeerId: drawer.peerId,
    drawerName: drawer.name.slice(0, 24) || 'Peer',
    word: choices[0]?.word ?? 'Bicycle',
    wordId: choices[0]?.id,
    wordPoints: choices[0]?.points ?? 100,
    hintLabel: 'Choosing a word…',
    turnSec: opts.turnSec,
    startedAt: now,
    endsAt: now + opts.turnSec * 1000,
    pickEndsAt: now + 10_000,
    choices,
    solvedBy: [],
    scores: { ...opts.prevScores },
    status: 'picking',
    roundNumber: opts.roundNumber,
    totalRounds: opts.totalRounds,
    turnQueue: opts.turnQueue,
    turnIndex: opts.turnIndex,
    ops: [],
  };
}

export function checkDrawGuess(
  state: DrawGuessState,
  sender: { peerId: string; name: string },
  guessText: string,
  now = Date.now()
): { outcome: 'exact' | 'close' | 'miss'; points: number } {
  if (state.status !== 'active' || now > state.endsAt) return { outcome: 'miss', points: 0 };
  if (sender.peerId === state.drawerPeerId) return { outcome: 'miss', points: 0 };
  if (state.solvedBy.some((s) => s.peerId === sender.peerId)) return { outcome: 'miss', points: 0 };
  const target = normalizeGuessText(state.word);
  const guess = normalizeGuessText(guessText);
  if (!guess || !target) return { outcome: 'miss', points: 0 };
  if (guess === target) {
    const base = state.wordPoints ?? 100;
    const remainingRatio = Math.max(0, Math.min(1, (state.endsAt - now) / (state.turnSec * 1000 || 60_000)));
    const points = Math.round(base * (0.55 + remainingRatio * 0.65));
    return { outcome: 'exact', points };
  }
  if (target.length >= 5 && levenshteinDistance(guess, target) <= 1) {
    return { outcome: 'close', points: 0 };
  }
  if (target.length >= 8 && levenshteinDistance(guess, target) <= 2) {
    return { outcome: 'close', points: 0 };
  }
  return { outcome: 'miss', points: 0 };
}

export function buildDrawGuessClientView(
  state: DrawGuessState,
  recipientPeerId: string,
  now = Date.now()
): DrawGuessClientView {
  const isDrawer = recipientPeerId === state.drawerPeerId;
  const reveal = state.status === 'ended' || state.status === 'podium';
  const elapsedRatio =
    state.status === 'active'
      ? Math.max(0, Math.min(1, (now - state.startedAt) / Math.max(1000, state.turnSec * 1000)))
      : 0;
  return {
    roundId: state.roundId,
    deck: state.deck,
    drawerPeerId: state.drawerPeerId,
    drawerName: state.drawerName,
    maskedWord: state.status === 'picking' ? '_ _ _' : maskSecretWord(state.word, elapsedRatio),
    secretWord: isDrawer || reveal ? state.word : null,
    hintLabel: reveal ? `Word: ${state.word} (${state.hintLabel})` : state.hintLabel,
    turnSec: state.turnSec,
    startedAt: state.startedAt,
    endsAt: state.endsAt,
    pickEndsAt: state.pickEndsAt,
    choices: isDrawer && state.status === 'picking' ? [...state.choices] : [],
    solvedBy: [...state.solvedBy],
    scores: { ...state.scores },
    status: state.status,
    roundNumber: state.roundNumber,
    totalRounds: state.totalRounds,
    turnQueue: [...state.turnQueue],
    turnIndex: state.turnIndex,
    ops: [...state.ops],
  };
}
