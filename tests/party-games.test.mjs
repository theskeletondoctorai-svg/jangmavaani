import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DRAW_WORDS,
  buildProgressiveMask,
  clampNorm,
  levenshteinDistance,
  validateDrawOp,
} from '../src/games/drawWords.ts';
import { IMPOSTOR_BANK, IMPOSTOR_PACKS } from '../src/games/impostorBank.ts';
import { pickFromShuffleBag } from '../src/games/shuffleBag.ts';
import { TRIVIA_BANK, TRIVIA_CATEGORIES } from '../src/games/triviaBank.ts';
import { handleTriviaFetch, parseOpenTdbPayload, validateAiTriviaJson } from '../worker/trivia.ts';
import {
  applyImpostorAction,
  buildDrawGuessClientView,
  buildImpostorClientView,
  checkDrawGuess,
  createDrawPickerRound,
  createImpostorRound,
} from '../worker/room-protocol.ts';

test('built-in content banks meet massive counts with zero duplicate IDs or prompts', () => {
  // Trivia >= 240 across 8 categories (30+ each)
  assert.ok(TRIVIA_BANK.length >= 240, `expected >= 240 trivia, got ${TRIVIA_BANK.length}`);
  assert.equal(TRIVIA_CATEGORIES.length, 8);
  assert.equal(new Set(TRIVIA_BANK.map((q) => q.id)).size, TRIVIA_BANK.length);
  assert.equal(
    new Set(TRIVIA_BANK.map((q) => q.question.toLowerCase())).size,
    TRIVIA_BANK.length
  );
  for (const cat of TRIVIA_CATEGORIES) {
    const count = TRIVIA_BANK.filter((q) => q.category === cat).length;
    assert.ok(count >= 30, `expected >= 30 in ${cat}, got ${count}`);
  }
  for (const q of TRIVIA_BANK) {
    assert.equal(q.choices.length, 4);
    assert.ok(q.correct >= 0 && q.correct <= 3);
  }

  // Impostor >= 250 across 10 packs
  assert.ok(IMPOSTOR_BANK.length >= 250, `expected >= 250 impostor pairs, got ${IMPOSTOR_BANK.length}`);
  assert.equal(IMPOSTOR_PACKS.length, 10);
  assert.equal(new Set(IMPOSTOR_BANK.map((p) => p.id)).size, IMPOSTOR_BANK.length);
  assert.equal(
    new Set(IMPOSTOR_BANK.map((p) => p.word.toLowerCase())).size,
    IMPOSTOR_BANK.length
  );

  // Draw words >= 300 with 100+ Easy, Medium, Hard
  assert.ok(DRAW_WORDS.length >= 300, `expected >= 300 draw words, got ${DRAW_WORDS.length}`);
  assert.equal(new Set(DRAW_WORDS.map((w) => w.id)).size, DRAW_WORDS.length);
  assert.equal(
    new Set(DRAW_WORDS.map((w) => w.word.toLowerCase())).size,
    DRAW_WORDS.length
  );
  assert.ok(DRAW_WORDS.filter((w) => w.difficulty === 'easy').length >= 100);
  assert.ok(DRAW_WORDS.filter((w) => w.difficulty === 'medium').length >= 100);
  assert.ok(DRAW_WORDS.filter((w) => w.difficulty === 'hard').length >= 100);
});

test('pickFromShuffleBag never repeats items until pool is exhausted then reshuffles cleanly', () => {
  const pool = [
    { id: 'a' },
    { id: 'b' },
    { id: 'c' },
    { id: 'd' },
  ];
  const r1 = pickFromShuffleBag(pool, [], 2);
  assert.equal(r1.picked.length, 2);
  assert.equal(new Set(r1.picked.map((x) => x.id)).size, 2);

  const r2 = pickFromShuffleBag(pool, r1.nextUsed, 2);
  assert.equal(r2.picked.length, 2);
  const combined = [...r1.picked, ...r2.picked].map((x) => x.id);
  assert.equal(new Set(combined).size, 4, 'all 4 unique items seen before any repeat');

  // Next draw triggers clean reshuffle
  const r3 = pickFromShuffleBag(pool, r2.nextUsed, 2);
  assert.equal(r3.picked.length, 2);
  assert.equal(new Set(r3.picked.map((x) => x.id)).size, 2);
});

test('normalized stroke serialization, progressive masks, and Levenshtein close-guess detection', () => {
  assert.equal(clampNorm(-0.5), 0);
  assert.equal(clampNorm(1.7), 1);
  assert.equal(clampNorm(0.423456), 0.4235);

  const stroke = validateDrawOp(
    {
      kind: 'stroke',
      color: '#00F0A0',
      width: 0.016,
      eraser: false,
      points: [
        [-0.2, 0.5],
        [1.4, 0.8],
      ],
    },
    'p1'
  );
  assert.ok(stroke && stroke.kind === 'stroke');
  assert.deepEqual(stroke.points, [
    [0, 0.5],
    [1, 0.8],
  ]);

  const fill = validateDrawOp({ kind: 'fill', color: 'bad', x: 0.3, y: 0.9 }, 'p1');
  assert.ok(fill && fill.kind === 'fill');
  assert.equal(fill.color, '#38BDF8');
  assert.equal(validateDrawOp({ kind: 'fill', color: '#654321' }, 'p1').color, '#38BDF8');
  assert.equal(validateDrawOp({ kind: 'fill', color: '#00f0a0' }, 'p1').color, '#00F0A0');

  assert.equal(buildProgressiveMask('Bicycle', 0.1), '_ _ _ _ _ _ _');
  assert.equal(buildProgressiveMask('Bicycle', 0.5).startsWith('B'), true);
  assert.equal(buildProgressiveMask('Bicycle', 0.8).includes('C'), true);

  assert.equal(levenshteinDistance('bicycle', 'bicicle'), 1);
  assert.equal(levenshteinDistance('telescope', 'teleskope'), 1);

  const picker = createDrawPickerRound(
    { peerId: 'p1', name: 'Alice' },
    [DRAW_WORDS[0], DRAW_WORDS[110], DRAW_WORDS[220]],
    { turnSec: 80, roundNumber: 1, totalRounds: 3, turnQueue: ['p1', 'p2'], turnIndex: 0, prevScores: {} }
  );
  assert.equal(buildDrawGuessClientView(picker, 'p1').choices.length, 3);
  assert.equal(buildDrawGuessClientView(picker, 'p2').choices.length, 0);

  const activeDraw = { ...picker, status: 'active', word: 'Telescope', startedAt: 1000, endsAt: 81000 };
  assert.equal(checkDrawGuess(activeDraw, { peerId: 'p2', name: 'Bob' }, 'teleskop', 20000).outcome, 'close');
  assert.equal(checkDrawGuess(activeDraw, { peerId: 'p2', name: 'Bob' }, 'telescope', 20000).outcome, 'exact');
});

test('impostor decoy help mode, 2 impostors (5+ players), and last-chance guess work securely', () => {
  const peers5 = [1, 2, 3, 4, 5].map((n) => ({ peerId: `p${n}`, name: `P${n}` }));
  const round = createImpostorRound(peers5, 'p1', undefined, () => 0.25, {
    helpMode: 'decoy',
    impostorCount: 2,
    startPhase: 'reveal-role',
    totalRounds: 3,
  });
  assert.ok(round);
  assert.equal(round.impostorPeerIds.length, 2);
  const impId = round.impostorPeerIds[0];
  const crewId = peers5.find((p) => !round.impostorPeerIds.includes(p.peerId)).peerId;

  const impView = buildImpostorClientView(round, impId);
  assert.equal(impView.secretWord, null);
  assert.equal(impView.decoyWord, round.decoyWord);
  assert.equal(impView.impostorPeerId, null);

  const crewView = buildImpostorClientView(round, crewId);
  assert.equal(crewView.secretWord, round.word);
  assert.equal(crewView.decoyWord, null);

  // Category mode triggers 15s last-chance guess when caught
  const catRound = createImpostorRound(peers5.slice(0, 3), 'p1', undefined, () => 0.0, {
    helpMode: 'category',
    startPhase: 'voting',
  });
  assert.ok(catRound);
  const cImp = catRound.impostorPeerId;
  const voters = peers5.slice(0, 3).map((p) => p.peerId);
  let state = catRound;
  for (const v of voters) {
    const target = v === cImp ? voters.find((id) => id !== cImp) : cImp;
    state = applyImpostorAction(state, { action: 'vote', targetPeerId: target }, { peerId: v, name: v }) ?? state;
  }
  assert.equal(state.status, 'last-chance');
  state = applyImpostorAction(state, { action: 'last-chance-guess', guess: state.word }, { peerId: cImp, name: 'Imp' }) ?? state;
  assert.equal(state.status, 'revealed');
  assert.equal(state.lastChanceHit, true);
  assert.ok((state.scores[cImp] ?? 0) >= 80);
});

test('OpenTDB decoder, Workers AI JSON validator, and fallback safety work cleanly', async () => {
  const parsed = parseOpenTdbPayload({
    response_code: 0,
    results: [
      {
        difficulty: 'easy',
        question: 'What%20is%202%20%2B%202%3F',
        correct_answer: '4',
        incorrect_answers: ['3', '5', '6'],
      },
    ],
  });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].question, 'What is 2 + 2?');
  assert.equal(parsed[0].choices[parsed[0].correct], '4');

  // Non-zero response_code falls back cleanly
  assert.deepEqual(parseOpenTdbPayload({ response_code: 1, results: [] }), []);

  // AI JSON validator strips markdown fences & rejects bad objects
  const aiItems = validateAiTriviaJson('```json\n[{"question":"Capital of India?","choices":["Delhi","Goa","Pune","Agra"],"correct":0},{"bad":true}]\n```');
  assert.equal(aiItems.length, 1);
  assert.equal(aiItems[0].question, 'Capital of India?');

  // Fetch fallback when OpenTDB fails
  const base = 'https://jangamavaani.theskeletondoctorai.workers.dev';
  const res = await handleTriviaFetch(
    new Request(`${base}/api/trivia/fetch?amount=10`),
    new URL(`${base}/api/trivia/fetch?amount=10`),
    undefined,
    async () => {
      throw new Error('timeout');
    }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.source, 'local');
  assert.equal(body.questions.length, 10);
});
