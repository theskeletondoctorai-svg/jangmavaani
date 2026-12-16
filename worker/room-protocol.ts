export const ROOM_IDLE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export { updateStage, emptyStage } from './stage-protocol.ts';
import { Chess } from 'chess.js';

export const MAX_ROOM_PEERS = 10;
export const MAX_THERMAL_WALL_STRIPS = 12;
export const MAX_THERMAL_PAYLOAD_BYTES = 36_864; // 36 KB
export const MAX_ROOM_CHAT_HISTORY = 40;

const DEUTSCH_ACTIONS = new Set(['round-sync', 'score', 'prompt']);
const DEUTSCH_LEVELS = new Set(['ALL', 'A1', 'A2', 'B1']);
const DEUTSCH_TOPICS = new Set(['All', 'Café', 'Travel', 'Work', 'Small Talk', 'Tech']);
const THERMAL_STOCKS = new Set([
  'CYAN-THERMAL',
  'MINT-PHOSPHOR',
  'SILVER-HALIDE',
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
  peerId: string;
  name: string;
  text: string;
  reply: RoomChatReply | null;
  ts: number;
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

  return {
    id,
    peerId: sender.peerId,
    name: sender.name.slice(0, 24) || 'Peer',
    text: rawText,
    reply,
    ts: Date.now(),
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
