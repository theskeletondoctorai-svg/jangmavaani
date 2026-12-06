import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_ROOM_PEERS, sanitizeDeutschRelay } from '../worker/room-protocol.ts';

test('silent room capacity limit is set to 10 without exposing internals', () => {
  assert.equal(MAX_ROOM_PEERS, 10);
});

test('sanitizeDeutschRelay accepts valid bounded payloads and rejects malformed scores', () => {
  const sender = { peerId: 'p1-test', name: 'Ash' };

  const validScore = sanitizeDeutschRelay(
    { action: 'score', seed: 4242, score: 120, streak: 4, answered: 6, total: 10 },
    sender
  );
  assert.ok(validScore);
  assert.equal(validScore.score, 120);
  assert.equal(validScore.from, 'p1-test');

  // Out-of-bounds score (> 500) must be dropped
  assert.equal(
    sanitizeDeutschRelay(
      { action: 'score', seed: 4242, score: 9999, streak: 1, answered: 1, total: 10 },
      sender
    ),
    null
  );

  // Unknown action or invalid level defaults safely / drops
  assert.equal(sanitizeDeutschRelay({ action: 'exec-js', seed: 1 }, sender), null);

  const validPrompt = sanitizeDeutschRelay(
    { action: 'prompt', promptIndex: 3, topic: 'Café' },
    sender
  );
  assert.ok(validPrompt);
  assert.equal(validPrompt.topic, 'Café');
});
