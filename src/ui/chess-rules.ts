import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';

export type BotLevel = 'casual' | 'tactical' | 'master';

const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

// Piece-square bonus tables from White's perspective (rank 8 -> rank 1)
const PAWN_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 25, 25, 10, 5, 5,
  0, 0, 0, 20, 20, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0,
];

const KNIGHT_PST = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50,
];

const BISHOP_PST = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 5, 5, 10, 10, 5, 5, -10,
  -10, 0, 10, 10, 10, 10, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -20, -10, -10, -10, -10, -10, -10, -20,
];

const CENTER_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, 10, 10, 10, 10, 5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 0, 5, 5, 0, 0, 0,
];

function pstBonus(type: PieceSymbol, color: Color, row: number, col: number): number {
  const r = color === 'w' ? row : 7 - row;
  const idx = r * 8 + col;
  if (type === 'p') return PAWN_PST[idx];
  if (type === 'n') return KNIGHT_PST[idx];
  if (type === 'b') return BISHOP_PST[idx];
  if (type === 'r' || type === 'q') return CENTER_PST[idx];
  return 0;
}

export function evaluatePosition(chess: Chess): number {
  if (chess.isCheckmate()) {
    return chess.turn() === 'w' ? -99999 : 99999;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isThreefoldRepetition() || chess.isInsufficientMaterial()) {
    return 0;
  }

  let score = 0;
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      if (!cell) continue;
      const val = PIECE_VALUE[cell.type] + pstBonus(cell.type, cell.color, r, c);
      score += cell.color === 'w' ? val : -val;
    }
  }
  return score;
}

function orderMoves(moves: Move[]): Move[] {
  return [...moves].sort((a, b) => {
    const sa =
      (a.captured ? PIECE_VALUE[a.captured] * 10 - PIECE_VALUE[a.piece] : 0) +
      (a.promotion ? PIECE_VALUE[a.promotion] : 0) +
      (a.san.includes('+') ? 45 : 0);
    const sb =
      (b.captured ? PIECE_VALUE[b.captured] * 10 - PIECE_VALUE[b.piece] : 0) +
      (b.promotion ? PIECE_VALUE[b.promotion] : 0) +
      (b.san.includes('+') ? 45 : 0);
    return sb - sa;
  });
}

function alphabeta(
  chess: Chess,
  depth: number,
  alpha: number,
  beta: number,
  maximizing: boolean,
  deadlineMs: number
): number {
  if (depth <= 0 || chess.isGameOver() || performance.now() > deadlineMs) {
    return evaluatePosition(chess);
  }
  const moves = orderMoves(chess.moves({ verbose: true }));
  if (maximizing) {
    let best = -Infinity;
    for (const m of moves) {
      chess.move(m);
      const val = alphabeta(chess, depth - 1, alpha, beta, false, deadlineMs);
      chess.undo();
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return best;
  } else {
    let best = Infinity;
    for (const m of moves) {
      chess.move(m);
      const val = alphabeta(chess, depth - 1, alpha, beta, true, deadlineMs);
      chess.undo();
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (alpha >= beta) break;
    }
    return best;
  }
}

export function pickBotMove(chess: Chess, level: BotLevel): Move | null {
  const moves = orderMoves(chess.moves({ verbose: true }));
  if (moves.length === 0) return null;
  if (level === 'casual' && Math.random() < 0.32) {
    return moves[Math.floor(Math.random() * Math.min(moves.length, 5))];
  }

  const depth = level === 'casual' ? 1 : level === 'tactical' ? 2 : 3;
  const deadlineMs = performance.now() + 72;
  const maximizing = chess.turn() === 'w';

  let bestMove = moves[0];
  let bestVal = maximizing ? -Infinity : Infinity;

  for (const m of moves) {
    chess.move(m);
    const val = alphabeta(chess, depth - 1, -Infinity, Infinity, !maximizing, deadlineMs);
    chess.undo();
    if (maximizing ? val > bestVal : val < bestVal) {
      bestVal = val;
      bestMove = m;
    }
    if (performance.now() > deadlineMs) break;
  }
  return bestMove;
}

export const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

export function computeCaptured(chess: Chess): { w: PieceSymbol[]; b: PieceSymbol[] } {
  const start: Record<PieceSymbol, number> = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
  const countW: Record<PieceSymbol, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  const countB: Record<PieceSymbol, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      if (cell.color === 'w') countW[cell.type]++;
      else countB[cell.type]++;
    }
  }
  const order: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];
  const lostByW: PieceSymbol[] = [];
  const lostByB: PieceSymbol[] = [];
  for (const p of order) {
    for (let i = 0; i < Math.max(0, start[p] - countW[p]); i++) lostByW.push(p);
    for (let i = 0; i < Math.max(0, start[p] - countB[p]); i++) lostByB.push(p);
  }
  // White captured Black's lost pieces (`w`), Black captured White's lost pieces (`b`)
  return { w: lostByB, b: lostByW };
}

export function isPromotionSquare(chess: Chess, from: Square, to: Square): boolean {
  return chess
    .moves({ square: from, verbose: true })
    .some((m) => m.to === to && Boolean(m.promotion));
}

export function formatChessStatus(chess: Chess): string {
  const side = chess.turn() === 'w' ? 'White' : 'Black';
  if (chess.isCheckmate()) return `Checkmate · ${chess.turn() === 'w' ? 'Black' : 'White'} wins`;
  if (chess.isStalemate()) return 'Draw · Stalemate';
  if (chess.isThreefoldRepetition()) return 'Draw · Threefold repetition';
  if (chess.isInsufficientMaterial()) return 'Draw · Insufficient material';
  if (chess.isDraw()) return 'Draw · 50-move rule';
  return chess.inCheck() ? `${side} to move · CHECK` : `${side} to move`;
}
