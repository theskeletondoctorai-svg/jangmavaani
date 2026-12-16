import { visibleInterval } from './visible-interval';
import '../styles/chess.css';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import { Chess3DArena, type ChessBoardSquareState, type ChessMoveVisual } from '../three/chess-3d';
import {
  computeCaptured,
  formatChessStatus,
  isPromotionSquare,
  pickBotMove,
  type BotLevel,
} from './chess-rules';
import { safeVibrate, synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import type { ChessClockPreset, ChessRoomState } from '../../worker/room-protocol';
import type { RoomMember } from '../types';

const PIECE_UNICODE: Record<Color, Record<PieceSymbol, string>> = {
  w: { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' },
  b: { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' },
};

const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const CLOCK_PRESETS: Record<ChessClockPreset, { baseMs: number; incMs: number }> = {
  none: { baseMs: 0, incMs: 0 },
  '3+2': { baseMs: 180_000, incMs: 2_000 },
  '5+0': { baseMs: 300_000, incMs: 0 },
  '10+0': { baseMs: 600_000, incMs: 0 },
};

function formatClock(ms: number, preset: ChessClockPreset): string {
  if (preset === 'none') return '∞';
  const clamped = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

import { saveChessStats, loadChessStats, type ChessStatsMemory } from '../net/chess-memory';

export class ChessController {
  private rtc: RoomRtcEngine;
  private onActiveChange?: (active: boolean) => void;

  private dialog = document.getElementById('chessDialog') as HTMLDialogElement;
  private stageEl = document.getElementById('chessStage') as HTMLElement;
  private stateEl = document.getElementById('chessState') as HTMLElement;
  private movesEl = document.getElementById('chessMoves') as HTMLElement;

  private seatWhiteBtn = document.getElementById('chessSeatWhite') as HTMLButtonElement;
  private seatBlackBtn = document.getElementById('chessSeatBlack') as HTMLButtonElement;
  private whiteNameEl = document.getElementById('chessWhiteName') as HTMLElement;
  private blackNameEl = document.getElementById('chessBlackName') as HTMLElement;
  private whiteClockEl = document.getElementById('chessWhiteClock') as HTMLElement;
  private blackClockEl = document.getElementById('chessBlackClock') as HTMLElement;
  private swapBtn = document.getElementById('chessSwapSeats') as HTMLButtonElement;

  private levelSelect = document.getElementById('chessLevel') as HTMLSelectElement;
  private clockSelect = document.getElementById('chessClockPreset') as HTMLSelectElement;
  private soloBtn = document.getElementById('chessSoloBtn') as HTMLButtonElement;
  private spectateBtn = document.getElementById('chessSpectateBtn') as HTMLButtonElement;

  private drawBanner = document.getElementById('chessDrawBanner') as HTMLElement;
  private drawText = document.getElementById('chessDrawText') as HTMLElement;
  private acceptDrawBtn = document.getElementById('chessAcceptDraw') as HTMLButtonElement;
  private declineDrawBtn = document.getElementById('chessDeclineDraw') as HTMLButtonElement;

  private topCapturedEl = document.getElementById('chessTopCaptured') as HTMLElement;
  private topAdvEl = document.getElementById('chessTopAdv') as HTMLElement;
  private bottomCapturedEl = document.getElementById('chessBottomCaptured') as HTMLElement;
  private bottomAdvEl = document.getElementById('chessBottomAdv') as HTMLElement;

  private promoWrap = document.getElementById('chessPromotion') as HTMLElement;
  private promoOptions = document.getElementById('chessPromotionOptions') as HTMLElement;
  private cancelPromoBtn = document.getElementById('chessCancelPromotion') as HTMLButtonElement;

  private soundBtn = document.getElementById('chessSound') as HTMLButtonElement;
  private undoBtn = document.getElementById('chessUndo') as HTMLButtonElement;
  private offerDrawBtn = document.getElementById('chessOfferDraw') as HTMLButtonElement;
  private resignBtn = document.getElementById('chessResign') as HTMLButtonElement;
  private newBtn = document.getElementById('chessNew') as HTMLButtonElement;
  private copyPgnBtn = document.getElementById('chessCopyPgn') as HTMLButtonElement;
  private reviewBar = document.getElementById('chessReviewBar') as HTMLElement | null;

  private arena: Chess3DArena | null = null;
  private chess = new Chess();
  private mode: 'solo' | 'room' = 'solo';
  private soloHumanColor: Color = 'w';
  private perspective: Color = 'w';
  private soundOn = true;

  private selectedSquare: Square | null = null;
  private pendingPromo: { from: Square; to: Square } | null = null;
  private lastMove: { from: Square; to: Square } | null = null;
  private localOverStatus: string | null = null;

  private localClockPreset: ChessClockPreset = 'none';
  private localWhiteMs = 0;
  private localBlackMs = 0;
  private localLastTickAt: number | null = null;

  private roomState: ChessRoomState | null = null;
  private roomServerOffsetMs = 0;
  private clockTimer: (()=>void) | null = null;
  private botTimer: number | null = null;
  private recordedOutcome = false;

  constructor(rtc: RoomRtcEngine, onActiveChange?: (active: boolean) => void) {
    this.rtc = rtc;
    this.onActiveChange = onActiveChange;
    this.wireUi();
  }

  private wireUi(): void {
    const review = document.querySelector<HTMLButtonElement>('#reviewChess')!;
    const output = document.getElementById('chessReviewText')!;
    review.onclick = async () => {
      review.disabled = true;
      output.textContent = 'Reviewing moves…';
      this.reviewBar?.classList.remove('hidden');
      try {
        const pgn = this.chess.pgn({ maxWidth: 0 }).replace(/\[[^\]]*\]/g, '').trim();
        const r = await fetch('/api/ash', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            prompt:
              'Review this PGN in three bullets: turning point, best move missed, one concrete next-game tip. ' +
              pgn,
          }),
        });
        const data = await r.json();
        output.textContent = r.ok ? data.reply : data.error || 'Review unavailable.';
      } catch {
        output.textContent = 'Could not reach ASH.';
      } finally {
        review.disabled = false;
      }
    };
    this.dialog.addEventListener('close', () => {
      this.cleanupOnClose();
    });

    this.soundBtn.addEventListener('click', () => {
      this.soundOn = !this.soundOn;
      this.soundBtn.textContent = this.soundOn ? 'Sound on' : 'Sound off';
      this.soundBtn.setAttribute('aria-pressed', String(this.soundOn));
      synth.tap();
    });

    this.seatWhiteBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'take-seat', seat: 'w' });
      } else if (this.chess.history().length === 0) {
        this.soloHumanColor = 'w';
        this.perspective = 'w';
        this.arena?.setPerspective('w');
        this.render();
      }
    });

    this.seatBlackBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'take-seat', seat: 'b' });
      } else if (this.chess.history().length === 0) {
        this.soloHumanColor = 'b';
        this.perspective = 'b';
        this.arena?.setPerspective('b');
        this.render();
        this.maybeTriggerBot();
      }
    });

    this.swapBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'swap-sides' });
      } else if (this.chess.history().length === 0) {
        this.soloHumanColor = this.soloHumanColor === 'w' ? 'b' : 'w';
        this.perspective = this.soloHumanColor;
        this.arena?.setPerspective(this.perspective);
        this.render();
        this.maybeTriggerBot();
      }
    });

    this.spectateBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'take-seat', seat: 'spectator' });
      }
    });

    this.soloBtn.addEventListener('click', () => {
      synth.tap();
      this.mode = this.mode === 'solo' && this.rtc.joined ? 'room' : 'solo';
      if (this.mode === 'solo') {
        this.resetSolo();
      } else if (this.roomState) {
        this.applyRoomState(this.roomState);
      }
      this.render();
    });

    this.clockSelect.addEventListener('change', () => {
      const preset = this.clockSelect.value as ChessClockPreset;
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'set-clock', preset });
      } else if (this.chess.history().length === 0) {
        this.localClockPreset = preset;
        this.localWhiteMs = CLOCK_PRESETS[preset].baseMs;
        this.localBlackMs = CLOCK_PRESETS[preset].baseMs;
        this.renderClocks();
      }
    });

    document.getElementById('chessCam3d')?.addEventListener('click', () => {
      synth.tap();
      this.arena?.applyPreset('3d');
    });
    document.getElementById('chessCamTop')?.addEventListener('click', () => {
      synth.tap();
      this.arena?.applyPreset('top');
    });
    document.getElementById('chessFlip')?.addEventListener('click', () => {
      synth.tap();
      this.perspective = this.perspective === 'w' ? 'b' : 'w';
      this.arena?.applyPreset('flip');
      this.renderTrays();
    });

    this.undoBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode !== 'solo') return;
      if (this.botTimer !== null) {
        clearTimeout(this.botTimer);
        this.botTimer = null;
      }
      if (this.chess.history().length === 0) return;
      // Undo back to human's previous turn cleanly
      if (this.chess.turn() !== this.soloHumanColor) {
        this.chess.undo();
      } else {
        this.chess.undo();
        if (this.chess.history().length > 0 && this.chess.turn() !== this.soloHumanColor) {
          this.chess.undo();
        }
      }
      const remaining = this.chess.history({ verbose: true });
      const last = remaining[remaining.length - 1];
      this.lastMove = last ? { from: last.from, to: last.to } : null;
      this.localOverStatus = null;
      this.recordedOutcome = false;
      this.selectedSquare = null;
      this.pendingPromo = null;
      this.promoWrap.classList.add('hidden');
      this.arena?.setSelection(null, []);
      this.syncArenaBoard(null);
      this.render();
    });

    this.offerDrawBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'offer-draw' });
      }
    });

    this.acceptDrawBtn.addEventListener('click', () => {
      synth.tap();
      this.rtc.sendWs({ type: 'chess', action: 'accept-draw' });
    });

    this.declineDrawBtn.addEventListener('click', () => {
      synth.tap();
      this.rtc.sendWs({ type: 'chess', action: 'decline-draw' });
    });

    this.resignBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'resign' });
      } else if (!this.localOverStatus && !this.chess.isGameOver()) {
        this.localOverStatus = `${this.soloHumanColor === 'w' ? 'White' : 'Black'} resigned`;
        this.render();
      }
    });

    this.newBtn.addEventListener('click', () => {
      synth.tap();
      if (this.mode === 'room' && this.rtc.joined) {
        this.rtc.sendWs({ type: 'chess', action: 'rematch', swap: false });
      } else {
        this.resetSolo();
      }
    });

    this.cancelPromoBtn.addEventListener('click', () => {
      this.pendingPromo = null;
      this.promoWrap.classList.add('hidden');
      this.selectedSquare = null;
      this.arena?.setSelection(null, []);
    });

    this.copyPgnBtn.addEventListener('click', () => {
      const pgn = this.chess.pgn() || this.chess.fen();
      void navigator.clipboard?.writeText(pgn).then(() => {
        this.copyPgnBtn.textContent = 'Copied';
        window.setTimeout(() => {
          this.copyPgnBtn.textContent = 'PGN';
        }, 1200);
      });
    });
  }

  open(): void {
    if (!this.dialog.open) {
      this.onActiveChange?.(true);
      this.dialog.showModal();
    }

    if (this.rtc.joined && this.roomState) {
      this.mode = 'room';
      this.applyRoomState(this.roomState);
    } else if (!this.rtc.joined) {
      this.mode = 'solo';
    }

    if (!this.arena) {
      this.arena = new Chess3DArena(this.stageEl, {
        onSquareTap: (sq) => this.handleSquareTap(sq),
      });
      this.arena.setPerspective(this.perspective);
      this.syncArenaBoard(null);
    }

    if (this.clockTimer === null) {
      this.clockTimer = visibleInterval(() => this.renderClocks(), 250);
    }

    this.render();
    this.maybeTriggerBot();
  }

  private cleanupOnClose(): void {
    if (this.clockTimer !== null) {
      this.clockTimer();
      this.clockTimer = null;
    }
    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
    this.arena?.dispose();
    this.arena = null;
    this.onActiveChange?.(false);
  }

  resetRoomOnLeave(): void {
    this.roomState = null;
    if (this.mode === 'room') {
      this.mode = 'solo';
      this.resetSolo();
    }
  }

  refreshChallengers(): void {
    if (this.dialog.open) this.render();
  }

  handlePacket(_member: RoomMember, _packet: Record<string, unknown>): void {
    // Room chess now syncs authoritatively through RoomSessionDO WebSocket state.
  }

  handleWsPacket(packet: Record<string, unknown>): void {
    if (packet.type !== 'chess' || !packet.state || typeof packet.state !== 'object') return;
    const nextState = packet.state as ChessRoomState;
    const serverNow = typeof packet.serverNow === 'number' ? packet.serverNow : Date.now();
    this.roomServerOffsetMs = serverNow - Date.now();
    const prevMoveCount = this.roomState?.moveCount ?? 0;
    this.roomState = nextState;

    if (this.rtc.joined) {
      this.mode = 'room';
      if (prevMoveCount > nextState.moveCount) {
      this.recordedOutcome = false;
    }
      const anim = this.applyRoomState(nextState, nextState.moveCount > prevMoveCount);
      this.maybeRecordOutcome();
      if (this.dialog.open) {
        this.syncArenaBoard(anim);
        this.render();
      }
    }
  }

  private applyRoomState(state: ChessRoomState, playAudio = false): ChessMoveVisual | null {
    const nextChess = new Chess();
    if (state.pgn) {
      try {
        nextChess.loadPgn(state.pgn);
      } catch {
        nextChess.load(state.fen);
      }
    } else {
      nextChess.load(state.fen);
    }
    this.chess = nextChess;
    this.lastMove = state.lastMove ? { from: state.lastMove.from as Square, to: state.lastMove.to as Square } : null;
    this.selectedSquare = null;
    this.pendingPromo = null;
    this.promoWrap.classList.add('hidden');

    const mySeat = this.getMyRoomSeat();
    if (mySeat) {
      this.perspective = mySeat;
      this.arena?.setPerspective(mySeat);
    }

    const hist = this.chess.history({ verbose: true });
    const latest = hist[hist.length - 1];
    if (playAudio && latest) {
      this.playMoveFeedback(latest);
    }

    if (latest) {
      return {
        from: latest.from,
        to: latest.to,
        piece: latest.piece,
        color: latest.color,
      };
    }
    return null;
  }

  private getMyRoomSeat(): Color | null {
    if (!this.roomState || !this.rtc.myPeerId) return null;
    if (this.roomState.white?.peerId === this.rtc.myPeerId) return 'w';
    if (this.roomState.black?.peerId === this.rtc.myPeerId) return 'b';
    return null;
  }

  private canHumanMove(): boolean {
    if (this.mode === 'solo') {
      return !this.localOverStatus && !this.chess.isGameOver() && this.chess.turn() === this.soloHumanColor;
    }
    if (!this.roomState) return false;
    if (this.roomState.status !== 'waiting' && this.roomState.status !== 'active') return false;
    return this.getMyRoomSeat() === this.chess.turn();
  }

  private handleSquareTap(square: Square): void {
    if (!this.canHumanMove()) return;

    if (this.selectedSquare) {
      if (this.selectedSquare === square) {
        this.selectedSquare = null;
        this.arena?.setSelection(null, []);
        return;
      }

      const legal = this.chess.moves({ square: this.selectedSquare, verbose: true });
      const matching = legal.filter((m) => m.to === square);
      if (matching.length > 0) {
        if (isPromotionSquare(this.chess, this.selectedSquare, square)) {
          this.showPromotionPicker(this.selectedSquare, square);
          return;
        }
        this.executeMove(this.selectedSquare, square);
        return;
      }
    }

    const piece = this.chess.get(square);
    if (piece && piece.color === this.chess.turn()) {
      this.selectedSquare = square;
      const legal = this.chess.moves({ square, verbose: true }).map((m) => ({
        to: m.to,
        isCapture: m.isCapture() || m.isEnPassant(),
      }));
      this.arena?.setSelection(square, legal);
      if (this.soundOn) synth.tap();
    } else {
      this.selectedSquare = null;
      this.arena?.setSelection(null, []);
    }
  }

  private showPromotionPicker(from: Square, to: Square): void {
    this.pendingPromo = { from, to };
    const color = this.chess.turn();
    const choices: PieceSymbol[] = ['q', 'r', 'b', 'n'];
    this.promoOptions.replaceChildren(
      ...choices.map((piece) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-glass chess-promo-btn';
        btn.textContent = PIECE_UNICODE[color][piece];
        btn.setAttribute('aria-label', `Promote to ${piece}`);
        btn.addEventListener('click', () => {
          const pending = this.pendingPromo;
          this.pendingPromo = null;
          this.promoWrap.classList.add('hidden');
          if (pending) {
            this.executeMove(pending.from, pending.to, piece);
          }
        });
        return btn;
      })
    );
    this.promoWrap.classList.remove('hidden');
  }

  private executeMove(from: Square, to: Square, promotion?: PieceSymbol): void {
    this.selectedSquare = null;
    this.arena?.setSelection(null, []);

    if (this.mode === 'room' && this.rtc.joined) {
      const uci = `${from}${to}${promotion ?? ''}`;
      this.rtc.sendWs({ type: 'chess', action: 'move', uci });
      return;
    }

    // Solo mode
    const now = Date.now();
    if (this.localClockPreset !== 'none' && this.localLastTickAt !== null) {
      const elapsed = now - this.localLastTickAt;
      const inc = CLOCK_PRESETS[this.localClockPreset].incMs;
      if (this.chess.turn() === 'w') {
        this.localWhiteMs = Math.max(0, this.localWhiteMs - elapsed) + inc;
      } else {
        this.localBlackMs = Math.max(0, this.localBlackMs - elapsed) + inc;
      }
    }

    let move: Move;
    try {
      move = this.chess.move({ from, to, promotion });
    } catch {
      return;
    }

    this.localLastTickAt = this.chess.isGameOver() || this.localClockPreset === 'none' ? null : now;
    this.lastMove = { from: move.from, to: move.to };
    this.playMoveFeedback(move);
    this.syncArenaBoard({ from: move.from, to: move.to, piece: move.piece, color: move.color });
    this.render();
    this.maybeTriggerBot();
  }

  private maybeTriggerBot(): void {
    if (this.mode !== 'solo' || this.localOverStatus || this.chess.isGameOver()) return;
    if (this.chess.turn() === this.soloHumanColor) return;

    if (this.botTimer !== null) clearTimeout(this.botTimer);
    this.botTimer = window.setTimeout(() => {
      this.botTimer = null;
      if (this.mode !== 'solo' || this.chess.isGameOver() || this.chess.turn() === this.soloHumanColor) return;
      const level = (this.levelSelect.value as BotLevel) || 'tactical';
      const move = pickBotMove(this.chess, level);
      if (!move) return;
      this.executeMove(move.from, move.to, move.promotion);
    }, 260);
  }

  private resetSolo(): void {
    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
    this.chess = new Chess();
    this.selectedSquare = null;
    this.pendingPromo = null;
    this.lastMove = null;
    this.localOverStatus = null;
    this.localLastTickAt = null;
    this.localClockPreset = (this.clockSelect.value as ChessClockPreset) || 'none';
    this.localWhiteMs = CLOCK_PRESETS[this.localClockPreset].baseMs;
    this.localBlackMs = CLOCK_PRESETS[this.localClockPreset].baseMs;
    this.promoWrap.classList.add('hidden');
    this.arena?.setSelection(null, []);
    this.recordedOutcome = false;
    const reviewOut = document.getElementById('chessReviewText');
    if (reviewOut) reviewOut.textContent = '';
    this.reviewBar?.classList.add('hidden');
    this.syncArenaBoard(null);
    this.render();
    this.maybeTriggerBot();
  }

  private playMoveFeedback(move: Move): void {
    if (this.soundOn) {
      if (this.chess.inCheck()) synth.chessCheck();
      else if (move.isKingsideCastle() || move.isQueensideCastle()) synth.chessCastle();
      else if (move.isCapture() || move.isEnPassant()) synth.chessCapture();
      else synth.chessMove();
    }
    safeVibrate(move.isCapture() || this.chess.inCheck() ? 12 : 8);
  }

  private syncArenaBoard(animateMove: ChessMoveVisual | null): void {
    if (!this.arena) return;
    const squares: ChessBoardSquareState[] = [];
    const board = this.chess.board();
    let checkSquare: Square | null = null;
    const inCheck = this.chess.inCheck();
    const turn = this.chess.turn();

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const piece = board[r][f];
        if (!piece) continue;
        squares.push({ square: piece.square, type: piece.type, color: piece.color });
        if (inCheck && piece.type === 'k' && piece.color === turn) {
          checkSquare = piece.square;
        }
      }
    }

    this.arena.syncBoard(squares, {
      lastMove: this.lastMove,
      checkSquare,
      animateMove,
    });
  }

  private render(): void {
    const inRoom = this.mode === 'room' && this.rtc.joined && this.roomState !== null;
    const mySeat = inRoom ? this.getMyRoomSeat() : this.soloHumanColor;

    this.soloBtn.classList.toggle('hidden', !this.rtc.joined);
    if (this.rtc.joined) {
      this.soloBtn.textContent = this.mode === 'room' ? 'Solo ASH' : 'Room Match';
    }
    this.levelSelect.classList.toggle('hidden', inRoom);
    this.spectateBtn.classList.toggle('hidden', !inRoom || mySeat === null);

    if (inRoom && this.roomState) {
      this.whiteNameEl.textContent = this.roomState.white?.name ?? 'Open Seat';
      this.blackNameEl.textContent = this.roomState.black?.name ?? 'Open Seat';
      this.seatWhiteBtn.classList.toggle('is-mine', mySeat === 'w');
      this.seatBlackBtn.classList.toggle('is-mine', mySeat === 'b');
      this.clockSelect.value = this.roomState.clockPreset;
      this.clockSelect.disabled = this.roomState.moveCount > 0 || !mySeat;
      this.swapBtn.disabled = this.roomState.moveCount > 0 || !mySeat;

      const offer = this.roomState.drawOfferFrom;
      const showDrawBanner = Boolean(offer && mySeat && offer !== mySeat);
      this.drawBanner.classList.toggle('hidden', !showDrawBanner);
      if (showDrawBanner) {
        this.drawText.textContent = `${offer === 'w' ? 'White' : 'Black'} offers a draw.`;
      }
      this.offerDrawBtn.classList.remove('hidden');
      this.undoBtn.classList.add('hidden');
      this.newBtn.textContent = 'Rematch';
      this.offerDrawBtn.disabled = !mySeat || this.roomState.status !== 'active' || offer !== null;
      this.resignBtn.disabled = !mySeat || (this.roomState.status !== 'active' && this.roomState.status !== 'waiting');
    } else {
      this.whiteNameEl.textContent = this.soloHumanColor === 'w' ? 'You' : 'ASH Core';
      this.blackNameEl.textContent = this.soloHumanColor === 'b' ? 'You' : 'ASH Core';
      this.seatWhiteBtn.classList.toggle('is-mine', this.soloHumanColor === 'w');
      this.seatBlackBtn.classList.toggle('is-mine', this.soloHumanColor === 'b');
      this.clockSelect.disabled = this.chess.history().length > 0;
      this.swapBtn.disabled = this.chess.history().length > 0;
      this.drawBanner.classList.add('hidden');
      this.offerDrawBtn.classList.add('hidden');
      this.undoBtn.classList.remove('hidden');
      const minUndoMoves = this.soloHumanColor === 'w' ? 1 : 2;
      this.undoBtn.disabled = this.chess.history().length < minUndoMoves;
      this.newBtn.textContent = 'New Game';
      this.offerDrawBtn.disabled = true;
      this.resignBtn.disabled = Boolean(this.localOverStatus) || this.chess.isGameOver();
    }

    this.seatWhiteBtn.classList.toggle('is-active', this.chess.turn() === 'w');
    this.seatBlackBtn.classList.toggle('is-active', this.chess.turn() === 'b');

    if (inRoom && this.roomState) {
      if (this.roomState.status === 'resigned') {
        this.stateEl.textContent = `${this.roomState.winner === 'w' ? 'White' : 'Black'} wins by resignation`;
      } else if (this.roomState.status === 'timeout') {
        this.stateEl.textContent = `${this.roomState.winner === 'w' ? 'White' : 'Black'} wins on time`;
      } else if (this.roomState.status === 'draw') {
        this.stateEl.textContent = 'Draw agreed';
      } else {
        this.stateEl.textContent = formatChessStatus(this.chess);
      }
    } else {
      this.stateEl.textContent = this.localOverStatus ?? formatChessStatus(this.chess);
    }

    const hist = this.chess.history();
    const pairs: string[] = [];
    for (let i = 0; i < hist.length; i += 2) {
      pairs.push(`${Math.floor(i / 2) + 1}. ${hist[i]}${hist[i + 1] ? ` ${hist[i + 1]}` : ''}`);
    }
    this.movesEl.textContent = pairs.length > 0 ? pairs.join('  ') : 'No moves yet · Drag to orbit, tap to move';
    this.movesEl.scrollTop = this.movesEl.scrollHeight;

    this.renderTrays();
    this.renderClocks();
    this.maybeRecordOutcome();
    const canReview =
      this.chess.history().length >= 6 ||
      this.recordedOutcome ||
      this.chess.isGameOver() ||
      (this.mode === 'room' && this.roomState !== null && !['waiting', 'active'].includes(this.roomState.status));
    document.getElementById('reviewChess')!.hidden = !canReview;
    this.reviewBar?.classList.toggle('hidden', !canReview);
  }

  private maybeRecordOutcome(): void {
    if (this.recordedOutcome) return;
    const inRoom = this.mode === 'room' && this.rtc.joined && this.roomState !== null;
    if (inRoom && this.roomState) {
      const s = this.roomState.status;
      if (s !== 'checkmate' && s !== 'resigned' && s !== 'timeout' && s !== 'draw' && s !== 'stalemate') {
        return;
      }
      const mySeat = this.getMyRoomSeat();
      if (!mySeat) return;
      this.recordedOutcome = true;
      const stats = loadChessStats();
      stats.gamesPlayed += 1;
      stats.lastPlayedAt = Date.now();
      if (this.roomState.winner === 'draw') stats.draws += 1;
      else if (this.roomState.winner === mySeat) stats.wins += 1;
      else stats.losses += 1;
      this.saveOutcome(stats);
      return;
    }

    if (!this.localOverStatus && !this.chess.isGameOver()) return;
    if (this.chess.history().length === 0 && !this.localOverStatus) return;
    this.recordedOutcome = true;
    const stats = loadChessStats();
    stats.gamesPlayed += 1;
    stats.lastPlayedAt = Date.now();
    if (this.localOverStatus?.includes('wins on time')) {
      const winner: Color = this.localOverStatus.startsWith('White') ? 'w' : 'b';
      if (winner === this.soloHumanColor) stats.wins += 1;
      else stats.losses += 1;
    } else if (this.localOverStatus?.includes('resigned')) {
      stats.losses += 1;
    } else if (this.chess.isCheckmate()) {
      const winner: Color = this.chess.turn() === 'w' ? 'b' : 'w';
      if (winner === this.soloHumanColor) stats.wins += 1;
      else stats.losses += 1;
    } else {
      stats.draws += 1;
    }
    this.saveOutcome(stats);
  }

  private saveOutcome(stats: ChessStatsMemory) {
    const status = this.mode === 'room' ? this.roomState?.status : this.localOverStatus || this.chess.pgn().split(' ').pop();
    stats.recentGames = [...(stats.recentGames ?? []), String(status) + ' · ' + this.chess.history().slice(-8).join(' ')].slice(-5);
    saveChessStats(stats);
  }
  private renderTrays(): void {
    const cap = computeCaptured(this.chess);
    const wScore = cap.b.reduce((sum, p) => sum + PIECE_VALUES[p], 0);
    const bScore = cap.w.reduce((sum, p) => sum + PIECE_VALUES[p], 0);
    const topColor: Color = this.perspective === 'w' ? 'b' : 'w';
    const bottomColor: Color = this.perspective;

    const topPieces = topColor === 'w' ? cap.b : cap.w;
    const bottomPieces = bottomColor === 'w' ? cap.b : cap.w;
    const topAdv = topColor === 'w' ? wScore - bScore : bScore - wScore;
    const bottomAdv = bottomColor === 'w' ? wScore - bScore : bScore - wScore;

    this.topCapturedEl.textContent =
      topPieces.map((p) => PIECE_UNICODE[topColor === 'w' ? 'b' : 'w'][p]).join(' ') || '—';
    this.bottomCapturedEl.textContent =
      bottomPieces.map((p) => PIECE_UNICODE[bottomColor === 'w' ? 'b' : 'w'][p]).join(' ') || '—';
    this.topAdvEl.textContent = topAdv > 0 ? `+${topAdv}` : '';
    this.bottomAdvEl.textContent = bottomAdv > 0 ? `+${bottomAdv}` : '';
  }

  private renderClocks(): void {
    if (this.mode === 'room' && this.roomState) {
      const preset = this.roomState.clockPreset;
      let wMs = this.roomState.whiteMs;
      let bMs = this.roomState.blackMs;
      if (preset !== 'none' && this.roomState.status === 'active' && this.roomState.lastMoveAt !== null) {
        const elapsed = Math.max(0, Date.now() + this.roomServerOffsetMs - this.roomState.lastMoveAt);
        if (this.roomState.turn === 'w') wMs = Math.max(0, wMs - elapsed);
        else bMs = Math.max(0, bMs - elapsed);
      }
      this.whiteClockEl.textContent = formatClock(wMs, preset);
      this.blackClockEl.textContent = formatClock(bMs, preset);
      return;
    }

    let wMs = this.localWhiteMs;
    let bMs = this.localBlackMs;
    if (this.localClockPreset !== 'none' && this.localLastTickAt !== null && !this.localOverStatus && !this.chess.isGameOver()) {
      const elapsed = Math.max(0, Date.now() - this.localLastTickAt);
      if (this.chess.turn() === 'w') {
        wMs = Math.max(0, wMs - elapsed);
        if (wMs === 0) {
          this.localOverStatus = 'Black wins on time';
          this.localLastTickAt = null;
          this.render();
        }
      } else {
        bMs = Math.max(0, bMs - elapsed);
        if (bMs === 0) {
          this.localOverStatus = 'White wins on time';
          this.localLastTickAt = null;
          this.render();
        }
      }
    }
    this.whiteClockEl.textContent = formatClock(wMs, this.localClockPreset);
    this.blackClockEl.textContent = formatClock(bMs, this.localClockPreset);
  }
}
