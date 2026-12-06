import { Chess, type Square, type PieceSymbol, type Color } from 'chess.js';
import type { RoomRtcEngine } from '../net/rtc';
import type { RoomMember } from '../types';
import { synth } from '../audio/synth';

const PIECE_GLYPHS: Record<string, string> = {
  wK: '♔', wQ: '♕', wR: '♖', wB: '♗', wN: '♘', wP: '♙',
  bK: '♚', bQ: '♛', bR: '♜', bB: '♝', bN: '♞', bP: '♟',
};

const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000,
};

export class ChessController {
  private rtc: RoomRtcEngine;
  private dialog: HTMLDialogElement;
  private boardEl: HTMLElement;
  private statusEl: HTMLElement;
  private movesEl: HTMLElement;
  private challengerSelect: HTMLSelectElement;
  private levelSelect: HTMLSelectElement;
  private inviteBanner: HTMLElement;
  private inviteText: HTMLElement;
  private promoOverlay: HTMLElement;
  private promoOptions: HTMLElement;

  private chess = new Chess();
  private mode: 'none' | 'bot' | 'peer' = 'none';
  private myColor: Color = 'w';
  private opponentPeerId: string | null = null;
  private opponentName = 'Engine';
  private flipped = false;
  private selectedSquare: Square | null = null;
  private pendingPromo: { from: Square; to: Square } | null = null;
  private incomingOffer: { fromPeerId: string; id: string; color: Color } | null = null;
  private botTimer: number | null = null;
  private soundOn = true;

  constructor(rtc: RoomRtcEngine) {
    this.rtc = rtc;
    this.dialog = document.getElementById('chessDialog') as HTMLDialogElement;
    this.boardEl = document.getElementById('chessBoard')!;
    this.statusEl = document.getElementById('chessState')!;
    this.movesEl = document.getElementById('chessMoves')!;
    this.challengerSelect = document.getElementById('chessOpponent') as HTMLSelectElement;
    this.levelSelect = document.getElementById('chessLevel') as HTMLSelectElement;
    this.inviteBanner = document.getElementById('chessInvitation')!;
    this.inviteText = document.getElementById('chessInviteText')!;
    this.promoOverlay = document.getElementById('chessPromotion')!;
    this.promoOptions = document.getElementById('chessPromotionOptions')!;

    this.wireEvents();
    this.render();
  }

  private wireEvents(): void {
    document.getElementById('chessComputer')?.addEventListener('click', () => {
      synth.tap();
      this.startBotGame();
    });
    document.getElementById('chessChallenge')?.addEventListener('click', () => {
      synth.tap();
      this.challengePeer();
    });
    document.getElementById('chessAccept')?.addEventListener('click', () => {
      synth.lockIn();
      this.acceptOffer();
    });
    document.getElementById('chessDecline')?.addEventListener('click', () => {
      synth.tap();
      this.declineOffer();
    });
    document.getElementById('chessFlip')?.addEventListener('click', () => {
      synth.tap();
      this.flipped = !this.flipped;
      this.render();
    });
    document.getElementById('chessResign')?.addEventListener('click', () => {
      synth.tap();
      this.endGame(true);
    });
    document.getElementById('chessNew')?.addEventListener('click', () => {
      synth.tap();
      this.endGame(false);
    });
    document.getElementById('chessSound')?.addEventListener('click', (e) => {
      this.soundOn = !this.soundOn;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.setAttribute('aria-pressed', String(this.soundOn));
      btn.textContent = this.soundOn ? 'Sound on' : 'Sound off';
    });
    document.getElementById('chessCancelPromotion')?.addEventListener('click', () => {
      this.pendingPromo = null;
      this.promoOverlay.classList.add('hidden');
    });
  }

  open(): void {
    this.refreshChallengers();
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  refreshChallengers(): void {
    const prev = this.challengerSelect.value;
    this.challengerSelect.replaceChildren();
    let count = 0;
    for (const m of this.rtc.members.values()) {
      if (m.dc?.readyState === 'open') {
        const opt = new Option(m.name, m.peerId);
        this.challengerSelect.add(opt);
        count++;
      }
    }
    if (count === 0) {
      this.challengerSelect.add(new Option('No peers connected yet', ''));
    } else if (prev) {
      this.challengerSelect.value = prev;
    }
  }

  private startBotGame(): void {
    if (this.botTimer) window.clearTimeout(this.botTimer);
    this.chess = new Chess();
    this.mode = 'bot';
    this.myColor = 'w';
    this.opponentPeerId = null;
    this.opponentName = `Engine · Lv ${this.levelSelect.value}`;
    this.flipped = false;
    this.selectedSquare = null;
    this.render();
  }

  private challengePeer(): void {
    const peerId = this.challengerSelect.value;
    const member = this.rtc.members.get(peerId);
    if (!member) {
      this.statusEl.textContent = 'Select a connected peer to challenge.';
      return;
    }
    const id = `${this.rtc.myPeerId}.${crypto.randomUUID()}`;
    this.rtc.sendTo(member, { t: 'chessOffer', id, color: 'w' });
    this.statusEl.textContent = `Challenge sent to ${member.name}…`;
  }

  private acceptOffer(): void {
    if (!this.incomingOffer) return;
    const { fromPeerId, id, color } = this.incomingOffer;
    const member = this.rtc.members.get(fromPeerId);
    this.incomingOffer = null;
    this.inviteBanner.classList.add('hidden');
    if (!member) return;

    this.chess = new Chess();
    this.mode = 'peer';
    this.myColor = color === 'w' ? 'b' : 'w';
    this.opponentPeerId = fromPeerId;
    this.opponentName = member.name;
    this.flipped = this.myColor === 'b';
    this.selectedSquare = null;
    this.rtc.sendTo(member, { t: 'chessAccept', id });
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  private declineOffer(): void {
    if (!this.incomingOffer) return;
    const member = this.rtc.members.get(this.incomingOffer.fromPeerId);
    if (member) {
      this.rtc.sendTo(member, { t: 'chessDecline', id: this.incomingOffer.id });
    }
    this.incomingOffer = null;
    this.inviteBanner.classList.add('hidden');
  }

  private endGame(notifyPeer: boolean): void {
    if (this.botTimer) window.clearTimeout(this.botTimer);
    if (notifyPeer && this.mode === 'peer' && this.opponentPeerId) {
      const m = this.rtc.members.get(this.opponentPeerId);
      if (m) this.rtc.sendTo(m, { t: 'chessEnd' });
    }
    this.mode = 'none';
    this.opponentPeerId = null;
    this.selectedSquare = null;
    this.chess = new Chess();
    this.render();
  }

  handlePacket(member: RoomMember, d: Record<string, unknown>): boolean {
    if (d.t === 'chessOffer') {
      if (this.mode !== 'none') {
        this.rtc.sendTo(member, { t: 'chessDecline', id: d.id });
        return true;
      }
      this.incomingOffer = {
        fromPeerId: member.peerId,
        id: String(d.id ?? ''),
        color: d.color === 'b' ? 'b' : 'w',
      };
      this.inviteText.textContent = `${member.name} challenges you to a game of chess.`;
      this.inviteBanner.classList.remove('hidden');
      this.refreshChallengers();
      if (!this.dialog.open) {
        this.dialog.showModal();
      }
      return true;
    }

    if (d.t === 'chessAccept') {
      this.chess = new Chess();
      this.mode = 'peer';
      this.myColor = 'w';
      this.opponentPeerId = member.peerId;
      this.opponentName = member.name;
      this.flipped = false;
      this.selectedSquare = null;
      this.render();
      return true;
    }

    if (d.t === 'chessDecline') {
      this.statusEl.textContent = `${member.name} declined the chess challenge.`;
      return true;
    }

    if (d.t === 'chessMove' && this.mode === 'peer' && this.opponentPeerId === member.peerId) {
      const from = String(d.from ?? '') as Square;
      const to = String(d.to ?? '') as Square;
      const promotion = typeof d.promotion === 'string' ? (d.promotion as PieceSymbol) : undefined;
      try {
        this.chess.move({ from, to, promotion });
        if (this.soundOn) synth.tick(0.95);
        this.selectedSquare = null;
        this.render();
      } catch {
        // Ignore out-of-sync move
      }
      return true;
    }

    if (d.t === 'chessEnd' && this.mode === 'peer' && this.opponentPeerId === member.peerId) {
      this.statusEl.textContent = `${member.name} ended the game.`;
      this.mode = 'none';
      this.opponentPeerId = null;
      this.render();
      return true;
    }

    return false;
  }

  private onSquareClick(sq: Square): void {
    if (this.mode === 'none' || this.chess.isGameOver()) return;
    if (this.chess.turn() !== this.myColor) return;

    if (this.selectedSquare) {
      if (this.selectedSquare === sq) {
        this.selectedSquare = null;
        this.render();
        return;
      }

      const moves = this.chess.moves({ square: this.selectedSquare, verbose: true });
      const matching = moves.filter((m) => m.to === sq);
      if (matching.length > 0) {
        if (matching.some((m) => m.promotion)) {
          this.pendingPromo = { from: this.selectedSquare, to: sq };
          this.showPromotionPicker();
          return;
        }
        this.applyMyMove(this.selectedSquare, sq);
        return;
      }
    }

    const piece = this.chess.get(sq);
    if (piece && piece.color === this.myColor) {
      this.selectedSquare = sq;
      if (this.soundOn) synth.tap(4);
      this.render();
    } else {
      this.selectedSquare = null;
      this.render();
    }
  }

  private showPromotionPicker(): void {
    this.promoOptions.replaceChildren();
    const choices: PieceSymbol[] = ['q', 'r', 'b', 'n'];
    for (const p of choices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-glass promo-btn';
      btn.textContent = PIECE_GLYPHS[`${this.myColor}${p.toUpperCase()}`];
      btn.onclick = () => {
        if (!this.pendingPromo) return;
        const { from, to } = this.pendingPromo;
        this.pendingPromo = null;
        this.promoOverlay.classList.add('hidden');
        this.applyMyMove(from, to, p);
      };
      this.promoOptions.appendChild(btn);
    }
    this.promoOverlay.classList.remove('hidden');
  }

  private applyMyMove(from: Square, to: Square, promotion?: PieceSymbol): void {
    try {
      this.chess.move({ from, to, promotion });
      if (this.soundOn) synth.tick(1.1);
      this.selectedSquare = null;

      if (this.mode === 'peer' && this.opponentPeerId) {
        const m = this.rtc.members.get(this.opponentPeerId);
        if (m) this.rtc.sendTo(m, { t: 'chessMove', from, to, promotion });
      }
      this.render();

      if (this.mode === 'bot' && !this.chess.isGameOver()) {
        this.scheduleBotMove();
      }
    } catch {
      this.selectedSquare = null;
      this.render();
    }
  }

  private scheduleBotMove(): void {
    this.statusEl.textContent = 'Engine thinking…';
    const depth = Number(this.levelSelect.value) >= 3 ? 2 : 1;
    this.botTimer = window.setTimeout(() => {
      const best = this.findBestMove(depth);
      if (best) {
        this.chess.move(best);
        if (this.soundOn) synth.tick(0.9);
      }
      this.render();
    }, 260);
  }

  private evaluateBoard(): number {
    let score = 0;
    const board = this.chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const sq = board[r][c];
        if (!sq) continue;
        const val = PIECE_VALUE[sq.type];
        score += sq.color === 'b' ? val : -val;
      }
    }
    return score;
  }

  private findBestMove(depth: number) {
    const moves = this.chess.moves({ verbose: true });
    if (moves.length === 0) return null;
    if (Number(this.levelSelect.value) === 1 && Math.random() < 0.35) {
      return moves[Math.floor(Math.random() * moves.length)];
    }

    let bestScore = -Infinity;
    let bestMove = moves[0];
    for (const m of moves) {
      this.chess.move(m);
      const score = -this.negamax(depth - 1, -Infinity, Infinity, -1);
      this.chess.undo();
      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    }
    return bestMove;
  }

  private negamax(depth: number, alpha: number, beta: number, colorSign: number): number {
    if (this.chess.isCheckmate()) return -100000 - depth;
    if (this.chess.isDraw()) return 0;
    if (depth <= 0) return colorSign * this.evaluateBoard();

    let best = -Infinity;
    const moves = this.chess.moves({ verbose: true });
    for (const m of moves) {
      this.chess.move(m);
      const val = -this.negamax(depth - 1, -beta, -alpha, -colorSign);
      this.chess.undo();
      if (val > best) best = val;
      if (val > alpha) alpha = val;
      if (alpha >= beta) break;
    }
    return best;
  }

  render(): void {
    this.boardEl.replaceChildren();
    const legalTargets = new Set<Square>();
    if (this.selectedSquare) {
      for (const m of this.chess.moves({ square: this.selectedSquare, verbose: true })) {
        legalTargets.add(m.to);
      }
    }

    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const ranks = ['8', '7', '6', '5', '4', '3', '2', '1'];
    const rowOrder = this.flipped ? [...ranks].reverse() : ranks;
    const colOrder = this.flipped ? [...files].reverse() : files;

    for (let rIdx = 0; rIdx < 8; rIdx++) {
      for (let cIdx = 0; cIdx < 8; cIdx++) {
        const sq = `${colOrder[cIdx]}${rowOrder[rIdx]}` as Square;
        const isDark = (files.indexOf(colOrder[cIdx]) + Number(rowOrder[rIdx])) % 2 === 1;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `chess-sq ${isDark ? 'dark' : 'light'}`;
        if (this.selectedSquare === sq) btn.classList.add('is-selected');
        if (legalTargets.has(sq)) btn.classList.add('is-legal');

        const piece = this.chess.get(sq);
        if (piece) {
          btn.textContent = PIECE_GLYPHS[`${piece.color}${piece.type.toUpperCase()}`];
          btn.classList.add(piece.color === 'w' ? 'piece-w' : 'piece-b');
        }
        btn.setAttribute('aria-label', sq);
        btn.onclick = () => this.onSquareClick(sq);
        this.boardEl.appendChild(btn);
      }
    }

    if (this.mode === 'none') {
      this.statusEl.textContent = 'Start a quick match vs Engine or challenge a friend in your room.';
    } else if (this.chess.isCheckmate()) {
      const winner = this.chess.turn() === 'w' ? 'Black' : 'White';
      this.statusEl.textContent = `Checkmate · ${winner} wins!`;
    } else if (this.chess.isDraw()) {
      this.statusEl.textContent = 'Draw.';
    } else {
      const yourTurn = this.chess.turn() === this.myColor;
      const check = this.chess.inCheck() ? ' · Check!' : '';
      this.statusEl.textContent = `${yourTurn ? 'Your turn' : `${this.opponentName}'s turn`}${check}`;
    }

    const hist = this.chess.history();
    const pairs: string[] = [];
    for (let i = 0; i < hist.length; i += 2) {
      pairs.push(`${Math.floor(i / 2) + 1}. ${hist[i]} ${hist[i + 1] ?? ''}`.trim());
    }
    this.movesEl.textContent = pairs.join('  ') || 'No moves yet.';
  }
}
