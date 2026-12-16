import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import {
  applyChessPacket,
  applyImpostorAction,
  buildDrawGuessClientView,
  buildImpostorClientView,
  checkDrawGuess,
  createDrawGuessRound,
  createImpostorRound,
  createInitialChessRoomState,
  MAX_ROOM_CHAT_HISTORY,
  sanitizeRoomChatPacket,
  sanitizeThermalPacket,
  sanitizeWatchPacket,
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

test('sanitizeRoomChatPacket validates, bounds, and preserves deduplication IDs', () => {
  const sender = { peerId: 'p1-alice', name: 'Alice' };
  assert.equal(MAX_ROOM_CHAT_HISTORY, 40);
  assert.equal(sanitizeRoomChatPacket({ text: '   ' }, sender), null);

  const rec = sanitizeRoomChatPacket(
    {
      id: 'p1-alice.msg-42',
      text: '  Hallo Freunde!  ',
      reply: { name: 'Bob', text: 'Wie geht es dir?\n' },
    },
    sender
  );
  assert.ok(rec !== null);
  assert.equal(rec.id, 'p1-alice.msg-42');
  assert.equal(rec.text, 'Hallo Freunde!');
  assert.equal(rec.peerId, 'p1-alice');
  assert.deepEqual(rec.reply, { name: 'Bob', text: 'Wie geht es dir?' });

  const longRec = sanitizeRoomChatPacket({ text: 'x'.repeat(2000), id: 'bad id with spaces' }, sender);
  assert.ok(longRec !== null);
  assert.equal(longRec.text.length, 1200);
  assert.notEqual(longRec.id, 'bad id with spaces');
});

test('sanitizeWatchPacket validates YouTube IDs, local positions, and close packets', () => {
  const sender = { peerId: 'p2-bob', name: 'Bob' };
  assert.equal(sanitizeWatchPacket({ active: true, kind: 'youtube', videoId: 'bad-id' }, sender), null);

  const yt = sanitizeWatchPacket(
    { active: true, kind: 'youtube', videoId: 'dQw4w9WgXcQ', playing: true, positionSec: 95.5 },
    sender
  );
  assert.ok(yt !== null);
  assert.equal(yt.videoId, 'dQw4w9WgXcQ');
  assert.equal(yt.playing, true);
  assert.equal(yt.positionSec, 95.5);

  const closed = sanitizeWatchPacket({ active: false }, sender);
  assert.ok(closed !== null);
  assert.equal(closed.active, false);
  assert.equal(closed.videoId, '');

  const localClamped = sanitizeWatchPacket(
    { active: true, kind: 'local', title: 'Movie\nTitle', positionSec: 999_999 },
    sender
  );
  assert.ok(localClamped !== null);
  assert.equal(localClamped.title, 'Movie Title');
  assert.equal(localClamped.positionSec, 86_400);
});

test('upgraded chess AI finds hanging queen capture and forced mate-in-1', () => {
  const hangingQueen = new Chess('4k3/8/8/3q4/8/3R4/8/4K3 w - - 0 1');
  const qCapture = pickBotMove(hangingQueen, 'tactical');
  assert.ok(qCapture !== null);
  assert.equal(`${qCapture.from}${qCapture.to}`, 'd3d5');

  const mateInOne = new Chess('6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1');
  const mate = pickBotMove(mateInOne, 'master');
  assert.ok(mate !== null);
  assert.equal(`${mate.from}${mate.to}`, 'd1d8');
});

test('impostor protocol never leaks secret word to impostor or culprit to crew until revealed', () => {
  const peers = [
    { peerId: 'p1', name: 'Alice' },
    { peerId: 'p2', name: 'Bob' },
    { peerId: 'p3', name: 'Carol' },
  ];
  let round = createImpostorRound(peers, 'p1', 'Places', () => 0.4);
  assert.ok(round !== null);
  const impId = round.impostorPeerId;
  const crewId = peers.find((p) => p.peerId !== impId)?.peerId;
  assert.ok(crewId);

  const impView = buildImpostorClientView(round, impId);
  assert.equal(impView.yourRole, 'impostor');
  assert.equal(impView.secretWord, null);
  assert.equal(impView.impostorPeerId, null);

  const crewView = buildImpostorClientView(round, crewId);
  assert.equal(crewView.yourRole, 'crew');
  assert.equal(crewView.secretWord, round.word);
  assert.equal(crewView.impostorPeerId, null);

  // Self-vote blocked; revealing unlocks both fields
  round = applyImpostorAction(round, { action: 'start-vote' }, peers[0]) ?? round;
  assert.equal(applyImpostorAction(round, { action: 'vote', targetPeerId: 'p1' }, peers[0]), null);
  round = applyImpostorAction(round, { action: 'reveal' }, peers[0]) ?? round;
  const revView = buildImpostorClientView(round, impId);
  assert.equal(revView.secretWord, round.word);
  assert.equal(revView.impostorPeerId, impId);
});

test('draw & guess normalizes articles/umlauts, hides secret word from guessers, and awards points', () => {
  const drawer = { peerId: 'p1', name: 'Alice' };
  const guesser = { peerId: 'p2', name: 'Bob' };
  const state = createDrawGuessRound(drawer, 'german', {}, () => 0.0, 10_000);
  // 0.0 picks index 0: 'Bahnhof'
  assert.equal(state.word, 'Bahnhof');
  assert.equal(buildDrawGuessClientView(state, drawer.peerId).secretWord, 'Bahnhof');
  assert.equal(buildDrawGuessClientView(state, guesser.peerId).secretWord, null);

  // Drawer cannot score on own word; typo within 1 edit distance triggers close hint
  assert.equal(checkDrawGuess(state, drawer, 'Bahnhof', 20_000).outcome, 'miss');
  assert.equal(checkDrawGuess(state, guesser, 'Banhof', 20_000).outcome, 'close');

  const hit = checkDrawGuess(state, guesser, 'der Bahnhof!', 25_000);
  assert.equal(hit.outcome, 'exact');
  assert.ok(hit.points >= 60);
});
