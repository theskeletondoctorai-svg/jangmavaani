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
  let wBishops = 0;
  let bBishops = 0;
  let nonPawnMaterial = 0;
  let wKingPos: [number, number] | null = null;
  let bKingPos: [number, number] | null = null;
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      if (!cell) continue;
      if (cell.type === 'b') {
        if (cell.color === 'w') wBishops++;
        else bBishops++;
      }
      if (cell.type === 'k') {
        if (cell.color === 'w') wKingPos = [r, c];
        else bKingPos = [r, c];
      }
      if (cell.type !== 'p' && cell.type !== 'k') {
        nonPawnMaterial += PIECE_VALUE[cell.type];
      }
      const val = PIECE_VALUE[cell.type] + pstBonus(cell.type, cell.color, r, c);
      score += cell.color === 'w' ? val : -val;
    }
  }
  if (wBishops >= 2) score += 28;
  if (bBishops >= 2) score -= 28;

  // King safety in middlegame vs active king in endgame
  const isEndgame = nonPawnMaterial < 2400;
  if (wKingPos) {
    const [kr, kc] = wKingPos;
    if (isEndgame) {
      score += Math.round((3.5 - (Math.abs(3.5 - kr) + Math.abs(3.5 - kc))) * 12);
    } else if (kr === 7 && (kc >= 6 || kc <= 2)) {
      score += 36;
    } else if (kc >= 3 && kc <= 4 && kr >= 6) {
      score -= 18;
    }
  }
  if (bKingPos) {
    const [kr, kc] = bKingPos;
    if (isEndgame) {
      score -= Math.round((3.5 - (Math.abs(3.5 - kr) + Math.abs(3.5 - kc))) * 12);
    } else if (kr === 0 && (kc >= 6 || kc <= 2)) {
      score -= 36;
    } else if (kc >= 3 && kc <= 4 && kr <= 1) {
      score += 18;
    }
  }
  return score;
}

function orderMoves(moves: Move[]): Move[] {
  return [...moves].sort((a, b) => {
    const sa =
      (a.san.includes('#') ? 10000 : 0) +
      (a.captured ? PIECE_VALUE[a.captured] * 10 - PIECE_VALUE[a.piece] : 0) +
      (a.promotion ? PIECE_VALUE[a.promotion] : 0) +
      (a.isKingsideCastle() || a.isQueensideCastle() ? 70 : 0) +
      (a.san.includes('+') ? 85 : 0);
    const sb =
      (b.san.includes('#') ? 10000 : 0) +
      (b.captured ? PIECE_VALUE[b.captured] * 10 - PIECE_VALUE[b.piece] : 0) +
      (b.promotion ? PIECE_VALUE[b.promotion] : 0) +
      (b.isKingsideCastle() || b.isQueensideCastle() ? 70 : 0) +
      (b.san.includes('+') ? 85 : 0);
    return sb - sa;
  });
}

function quiescence(
  chess: Chess,
  alpha: number,
  beta: number,
  maximizing: boolean,
  qDepth: number,
  deadlineMs: number
): number {
  const standPat = evaluatePosition(chess);
  if (qDepth <= 0 || chess.isGameOver() || performance.now() > deadlineMs) {
    return standPat;
  }

  if (maximizing) {
    let best = standPat;
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
    const captures = orderMoves(
      chess.moves({ verbose: true }).filter((m) => Boolean(m.captured || m.promotion))
    ).slice(0, 6);
    for (const m of captures) {
      chess.move(m);
      const val = quiescence(chess, alpha, beta, false, qDepth - 1, deadlineMs);
      chess.undo();
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return best;
  } else {
    let best = standPat;
    if (best <= alpha) return best;
    if (best < beta) beta = best;
    const captures = orderMoves(
      chess.moves({ verbose: true }).filter((m) => Boolean(m.captured || m.promotion))
    ).slice(0, 6);
    for (const m of captures) {
      chess.move(m);
      const val = quiescence(chess, alpha, beta, true, qDepth - 1, deadlineMs);
      chess.undo();
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (alpha >= beta) break;
    }
    return best;
  }
}

function alphabeta(
  chess: Chess,
  depth: number,
  alpha: number,
  beta: number,
  maximizing: boolean,
  deadlineMs: number
): number {
  if (chess.isGameOver() || performance.now() > deadlineMs) {
    return evaluatePosition(chess);
  }
  if (depth <= 0) {
    return quiescence(chess, alpha, beta, maximizing, 1, deadlineMs);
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

  // Immediate checkmate-in-1 detection across all levels
  for (const m of moves) {
    if (m.san.includes('#')) return m;
  }

  if (level === 'casual' && Math.random() < 0.25) {
    return moves[Math.floor(Math.random() * Math.min(moves.length, 4))];
  }

  const maxDepth = level === 'casual' ? 1 : level === 'tactical' ? 2 : 3;
  const deadlineMs = performance.now() + 70;
  const maximizing = chess.turn() === 'w';
  const ply = chess.history().length;
  const prevMoves = chess.history({ verbose: true });
  const myLastMove = prevMoves.length >= 2 ? prevMoves[prevMoves.length - 2] : null;

  let overallBestMove = moves[0];
  let rankedMoves = moves;

  // Iterative deepening ensures depth 1/2 always completes even if depth 3 hits time budget
  for (let depth = 1; depth <= maxDepth; depth++) {
    let iterBestMove = rankedMoves[0];
    let iterBestVal = maximizing ? -Infinity : Infinity;
    let alpha = -Infinity;
    let beta = Infinity;
    let aborted = false;
    const scored: Array<{ move: Move; val: number }> = [];

    for (const m of rankedMoves) {
      chess.move(m);
      let val = alphabeta(chess, depth - 1, alpha, beta, !maximizing, deadlineMs);
      if (chess.isThreefoldRepetition()) {
        val += maximizing ? -40 : 40;
      }
      chess.undo();

      let bonus = 0;
      if (m.isKingsideCastle() || m.isQueensideCastle()) bonus += 24;
      if (ply < 10 && m.piece === 'q' && !m.captured) bonus -= 18;
      if (ply < 12 && (m.piece === 'n' || m.piece === 'b') && (m.from[1] === '1' || m.from[1] === '8')) {
        bonus += 12;
      }
      if (myLastMove && m.from === myLastMove.to && m.to === myLastMove.from && !m.captured) {
        bonus -= 22;
      }
      val += maximizing ? bonus : -bonus;
      scored.push({ move: m, val });

      if (maximizing) {
        if (val > iterBestVal) {
          iterBestVal = val;
          iterBestMove = m;
        }
        if (val > alpha) alpha = val;
      } else {
        if (val < iterBestVal) {
          iterBestVal = val;
          iterBestMove = m;
        }
        if (val < beta) beta = val;
      }

      if (depth > 1 && performance.now() > deadlineMs) {
        aborted = true;
        break;
      }
    }

    if (!aborted) {
      overallBestMove = iterBestMove;
      scored.sort((a, b) => (maximizing ? b.val - a.val : a.val - b.val));
      rankedMoves = scored.map((s) => s.move);
    }
    if (performance.now() > deadlineMs) break;
  }

  return overallBestMove;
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
