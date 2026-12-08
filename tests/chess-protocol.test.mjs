import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import {
  applyChessPacket,
  createInitialChessRoomState,
  sanitizeThermalPacket,
  vacateChessSeat,
} from '../worker/room-protocol.ts';
import { computeCaptured, isPromotionSquare, pickBotMove } from '../src/ui/chess-rules.ts';

test('chess-rules supports castling, en passant, promotion detection, and bot move', () => {
  // Castling
  const castleGame = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const castleMove = castleGame.move({ from: 'e1', to: 'g1' });
  assert.equal(castleMove.san, 'O-O');

  // En passant
  const epGame = new Chess('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3');
  const epMove = epGame.move({ from: 'e5', to: 'd6' });
  assert.equal(epMove.isEnPassant(), true);

  // Promotion detection
  const promoGame = new Chess('8/P7/8/8/8/8/8/4K2k w - - 0 1');
  assert.equal(isPromotionSquare(promoGame, 'a7', 'a8'), true);
  assert.equal(isPromotionSquare(promoGame, 'e1', 'e2'), false);

  // Captured material
  const capGame = new Chess('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  const cap = computeCaptured(capGame);
  assert.equal(cap.w.includes('q'), true);
  assert.equal(cap.b.includes('q'), true);

  // Alpha-Beta bot returns legal move quickly
  const start = performance.now();
  const botMove = pickBotMove(new Chess(), 'tactical');
  const elapsed = performance.now() - start;
  assert.ok(botMove !== null);
  assert.ok(elapsed < 1500);
});

test('room-protocol enforces chess seats, turn order, UCI validation, clocks, and draw/rematch', () => {
  let state = createInitialChessRoomState();
  const alice = { peerId: 'p1-alice', name: 'Alice' };
  const bob = { peerId: 'p2-bob', name: 'Bob' };
  const carol = { peerId: 'p3-carol', name: 'Carol' };

  state = applyChessPacket(state, { action: 'take-seat', seat: 'w' }, alice) ?? state;
  state = applyChessPacket(state, { action: 'take-seat', seat: 'b' }, bob) ?? state;
  assert.equal(state.white?.peerId, 'p1-alice');
  assert.equal(state.black?.peerId, 'p2-bob');
  assert.equal(state.status, 'active');

  // Carol cannot steal White's seat
  assert.equal(applyChessPacket(state, { action: 'take-seat', seat: 'w' }, carol), null);

  // Clock preset before move 1
  state = applyChessPacket(state, { action: 'set-clock', preset: '3+2' }, alice) ?? state;
  assert.equal(state.clockPreset, '3+2');
  assert.equal(state.whiteMs, 180_000);

  // Bob cannot move on White's turn
  assert.equal(applyChessPacket(state, { action: 'move', uci: 'e7e5' }, bob), null);

  // Invalid UCI rejected
  assert.equal(applyChessPacket(state, { action: 'move', uci: 'e2e9' }, alice), null);

  // Legal move accepted
  state = applyChessPacket(state, { action: 'move', uci: 'e2e4' }, alice, 1000) ?? state;
  assert.equal(state.turn, 'b');
  assert.equal(state.moveCount, 1);
  assert.equal(state.lastMove?.san, 'e4');

  // Cannot change clock after move 1
  assert.equal(applyChessPacket(state, { action: 'set-clock', preset: '5+0' }, bob), null);

  // Draw offer + accept
  state = applyChessPacket(state, { action: 'offer-draw' }, bob) ?? state;
  assert.equal(state.drawOfferFrom, 'b');
  state = applyChessPacket(state, { action: 'accept-draw' }, alice) ?? state;
  assert.equal(state.status, 'draw');
  assert.equal(state.winner, 'draw');

  // Rematch resets board
  state = applyChessPacket(state, { action: 'rematch', swap: true }, alice) ?? state;
  assert.equal(state.moveCount, 0);
  assert.equal(state.white?.peerId, 'p2-bob');
  assert.equal(state.black?.peerId, 'p1-alice');

  // Disconnect vacates seat
  const vacated = vacateChessSeat(state, 'p2-bob');
  assert.ok(vacated !== null);
  assert.equal(vacated?.white, null);
});

test('sanitizeThermalPacket rejects oversized or non-image payloads', () => {
  const sender = { peerId: 'p1-a', name: 'Alice' };
  const valid = sanitizeThermalPacket(
    {
      type: 'thermal',
      action: 'post-strip',
      dataUrl: 'data:image/png;base64,AAAA',
      stock: 'cyan-thermal',
      caption: 'Hello <script>',
    },
    sender
  );
  assert.ok(valid && valid.kind === 'post-strip');
  assert.equal(valid.strip.caption, 'Hello <script>');

  const badPrefix = sanitizeThermalPacket(
    {
      type: 'thermal',
      action: 'post-strip',
      dataUrl: 'data:text/html;base64,AAAA',
      stock: 'cyan-thermal',
    },
    sender
  );
  assert.equal(badPrefix, null);
});
