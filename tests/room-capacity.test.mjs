import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_ROOM_PEERS,
  MAX_THERMAL_PAYLOAD_BYTES,
  sanitizeDeutschRelay,
  sanitizeThermalPacket,
} from '../worker/room-protocol.ts';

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

test('sanitizeThermalPacket enforces <= 36 KB data URL, valid MIME, and <= 32 char caption', () => {
  const sender = { peerId: 'p2-test', name: 'Ash' };
  const ok = sanitizeThermalPacket(
    {
      action: 'post-strip',
      stock: 'CYAN-THERMAL',
      caption: '   1234567890123456789012345678901234567890   ',
      dataUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4',
    },
    sender
  );
  assert.ok(ok && ok.kind === 'post-strip');
  assert.equal(ok.strip.caption.length, 32);

  const bwNoir = sanitizeThermalPacket(
    {
      action: 'post-strip',
      stock: 'NOIR-DITHER',
      caption: 'Monochrome effect check',
      dataUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4',
    },
    sender
  );
  assert.ok(bwNoir && bwNoir.kind === 'post-strip');
  assert.equal(bwNoir.strip.stock, 'NOIR-DITHER');

  // Disallowed SVG / oversized payload rejected
  assert.equal(
    sanitizeThermalPacket(
      {
        action: 'post-strip',
        dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      },
      sender
    ),
    null
  );

  const huge = 'data:image/png;base64,' + 'A'.repeat(MAX_THERMAL_PAYLOAD_BYTES);
  assert.equal(sanitizeThermalPacket({ action: 'post-strip', dataUrl: huge }, sender), null);

  const snap = sanitizeThermalPacket({ action: 'group-snap', countdownMs: 99999 }, sender);
  assert.ok(snap && snap.kind === 'group-snap');
  assert.equal(snap.countdownMs, 5000);
});
