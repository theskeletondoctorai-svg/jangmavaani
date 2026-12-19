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
  'SILVER-HALIDE',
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

// ---------------------------------------------------------------------------
// Privacy-Preserving Room Party Games: Impostor (Word Spy) & Draw & Guess
// ---------------------------------------------------------------------------

export interface ImpostorRoundState {
  roundId: string;
  status: 'clue' | 'voting' | 'revealed';
  category: string;
  word: string;
  impostorPeerId: string;
  hostPeerId: string;
  players: Record<string, string>; // peerId -> name
  clues: Record<string, string>;
  votes: Record<string, string>; // voterPeerId -> targetPeerId
  startedAt: number;
}

export interface ImpostorClientView {
  roundId: string;
  status: 'clue' | 'voting' | 'revealed';
  category: string;
  yourRole: 'impostor' | 'crew';
  secretWord: string | null;
  impostorPeerId: string | null;
  hostPeerId: string;
  players: Array<{ peerId: string; name: string }>;
  clues: Record<string, string>;
  votes: Record<string, string>;
}

const IMPOSTOR_BANK: ReadonlyArray<{ category: string; words: readonly string[] }> = [
  { category: 'Places', words: ['Metro Station', 'Rooftop Cafe', 'Airport Lounge', 'Night Market', 'Public Library', 'Aquarium', 'Hospital ER'] },
  { category: 'Food & Drink', words: ['Masala Chai', 'Pepperoni Pizza', 'Sushi Platter', 'Butter Croissant', 'Pani Puri', 'Cold Brew', 'Döner Kebab'] },
  { category: 'Tech & Objects', words: ['Noise-Cancelling Headphones', 'Mechanical Keyboard', 'Solar Powerbank', 'Thermal Camera', 'Submarine', 'Space Telescope'] },
  { category: 'German A1', words: ['der Bahnhof', 'das Frühstück', 'die Fahrkarte', 'das Krankenhaus', 'der Supermarkt', 'der Flughafen', 'die Bäckerei'] },
];

export function createImpostorRound(
  peers: Array<{ peerId: string; name: string }>,
  hostPeerId: string,
  categoryHint?: string,
  rand = Math.random
): ImpostorRoundState | null {
  if (peers.length < 2) return null;
  const matching = categoryHint
    ? IMPOSTOR_BANK.find((c) => c.category.toLowerCase() === categoryHint.trim().toLowerCase())
    : undefined;
  const bucket = matching ?? IMPOSTOR_BANK[Math.floor(rand() * IMPOSTOR_BANK.length)];
  const word = bucket.words[Math.floor(rand() * bucket.words.length)];
  const impostorIdx = Math.floor(rand() * peers.length);
  const players: Record<string, string> = {};
  for (const p of peers) players[p.peerId] = p.name.slice(0, 24) || 'Peer';
  return {
    roundId: crypto.randomUUID().slice(0, 12),
    status: 'clue',
    category: bucket.category,
    word,
    impostorPeerId: peers[impostorIdx].peerId,
    hostPeerId,
    players,
    clues: {},
    votes: {},
    startedAt: Date.now(),
  };
}

export function buildImpostorClientView(state: ImpostorRoundState, recipientPeerId: string): ImpostorClientView {
  const isImpostor = recipientPeerId === state.impostorPeerId;
  const reveal = state.status === 'revealed';
  return {
    roundId: state.roundId,
    status: state.status,
    category: state.category,
    yourRole: isImpostor ? 'impostor' : 'crew',
    // Strict security check: Impostor never sees secretWord before reveal; crew never sees impostorPeerId before reveal
    secretWord: reveal || !isImpostor ? state.word : null,
    impostorPeerId: reveal ? state.impostorPeerId : null,
    hostPeerId: state.hostPeerId,
    players: Object.entries(state.players).map(([peerId, name]) => ({ peerId, name })),
    clues: { ...state.clues },
    votes: { ...state.votes },
  };
}

export function applyImpostorAction(
  state: ImpostorRoundState | null,
  raw: Record<string, unknown>,
  sender: { peerId: string; name: string }
): ImpostorRoundState | null {
  if (!state) return null;
  const action = typeof raw.action === 'string' ? raw.action : '';
  if (!state.players[sender.peerId]) {
    state.players[sender.peerId] = sender.name.slice(0, 24) || 'Peer';
  }
  if (action === 'clue' && state.status === 'clue') {
    const clue = typeof raw.text === 'string' ? raw.text.replace(/[\r\n]+/g, ' ').trim().slice(0, 32) : '';
    if (!clue) return null;
    return {
      ...state,
      clues: { ...state.clues, [sender.peerId]: clue },
    };
  }
  if (action === 'start-vote' && state.status === 'clue') {
    return { ...state, status: 'voting' };
  }
  if (action === 'vote' && state.status === 'voting') {
    const target = typeof raw.targetPeerId === 'string' ? raw.targetPeerId : '';
    if (!state.players[target] || target === sender.peerId) return null;
    const nextVotes = { ...state.votes, [sender.peerId]: target };
    const playerCount = Object.keys(state.players).length;
    const allVoted = Object.keys(nextVotes).length >= playerCount;
    return {
      ...state,
      votes: nextVotes,
      status: allVoted ? 'revealed' : state.status,
    };
  }
  if (action === 'reveal') {
    return { ...state, status: 'revealed' };
  }
  return null;
}

export interface DrawGuessState {
  roundId: string;
  deck: 'party' | 'german';
  drawerPeerId: string;
  drawerName: string;
  word: string;
  hintLabel: string;
  endsAt: number;
  solvedBy: Array<{ peerId: string; name: string; points: number }>;
  scores: Record<string, number>;
  status: 'active' | 'ended';
}

export interface DrawGuessClientView {
  roundId: string;
  deck: 'party' | 'german';
  drawerPeerId: string;
  drawerName: string;
  maskedWord: string;
  secretWord: string | null;
  hintLabel: string;
  endsAt: number;
  solvedBy: Array<{ peerId: string; name: string; points: number }>;
  scores: Record<string, number>;
  status: 'active' | 'ended';
}

const DRAW_WORDS_PARTY = [
  'Bicycle', 'Telescope', 'Astronaut', 'Espresso Machine', 'Waterfall', 'Dragonfly',
  'Lighthouse', 'Skateboard', 'Volcano', 'Sandcastle', 'Microscope', 'Saxophone',
];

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

export function normalizeGuessText(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/^(der|die|das|ein|eine|the|a|an)\s+/i, '')
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]/g, '');
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let diffs = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      if (++diffs > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < a.length || j < b.length) diffs++;
  return diffs <= 1;
}

export function maskSecretWord(word: string): string {
  return word.replace(/[A-Za-zÄÖÜäöüß0-9]/g, '_ ').trim();
}

export function createDrawGuessRound(
  drawer: { peerId: string; name: string },
  deck: 'party' | 'german',
  prevScores: Record<string, number> = {},
  rand = Math.random,
  now = Date.now()
): DrawGuessState {
  const isDe = deck === 'german';
  const entry = isDe
    ? DRAW_WORDS_GERMAN[Math.floor(rand() * DRAW_WORDS_GERMAN.length)]
    : null;
  const word = entry ? entry[0] : DRAW_WORDS_PARTY[Math.floor(rand() * DRAW_WORDS_PARTY.length)];
  const hintLabel = entry ? entry[1] : `Party Sketch · ${word.length} letters`;
  return {
    roundId: crypto.randomUUID().slice(0, 12),
    deck,
    drawerPeerId: drawer.peerId,
    drawerName: drawer.name.slice(0, 24) || 'Peer',
    word,
    hintLabel: isDe ? `German A1/A2 · ${word.length} letters` : hintLabel,
    endsAt: now + 60_000,
    solvedBy: [],
    scores: { ...prevScores },
    status: 'active',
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
    const remainingSec = Math.max(5, Math.ceil((state.endsAt - now) / 1000));
    const points = Math.max(50, 60 + remainingSec);
    return { outcome: 'exact', points };
  }
  if (target.length >= 5 && editDistanceAtMostOne(guess, target)) {
    return { outcome: 'close', points: 0 };
  }
  return { outcome: 'miss', points: 0 };
}

export function buildDrawGuessClientView(state: DrawGuessState, recipientPeerId: string): DrawGuessClientView {
  const isDrawer = recipientPeerId === state.drawerPeerId;
  const reveal = state.status === 'ended';
  return {
    roundId: state.roundId,
    deck: state.deck,
    drawerPeerId: state.drawerPeerId,
    drawerName: state.drawerName,
    maskedWord: maskSecretWord(state.word),
    secretWord: isDrawer || reveal ? state.word : null,
    hintLabel: reveal ? `Word: ${state.word} (${state.hintLabel})` : state.hintLabel,
    endsAt: state.endsAt,
    solvedBy: [...state.solvedBy],
    scores: { ...state.scores },
    status: state.status,
  };
}
