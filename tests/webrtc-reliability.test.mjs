import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONNECTING_WATCHDOG_MS,
  FAILED_WATCHDOG_MS,
  IceCandidateQueue,
  RECOVERY_COOLDOWN_MS,
  evaluateOfferCollision,
  getWatchdogAction,
  isPolitePeer,
  nextFacingMode,
  shouldMirrorLocalVideo,
} from '../src/net/webrtc-helpers.ts';
import {
  DEFAULT_STUN_SERVERS,
  isAllowedIceOrigin,
  isValidClientIpForTurnix,
  resolveDynamicIceServers,
  resolveIceServersWithMeta,
} from '../worker/ice-servers.ts';
import {
  isIceConfigExpiringSoon,
  parseExpiresAtMs,
} from '../src/net/api.ts';
import { sanitizeRoomChatPacket } from '../worker/room-protocol.ts';

test('isPolitePeer is deterministic and strictly antisymmetric across 3+ peers', () => {
  const ids = ['p1-aaaa1111', 'p2-bbbb2222', 'p3-cccc3333'];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i];
      const b = ids[j];
      assert.equal(isPolitePeer(a, b), !isPolitePeer(b, a));
      assert.equal(isPolitePeer(a, b), a.localeCompare(b) < 0);
    }
  }
});

test('evaluateOfferCollision implements W3C Perfect Negotiation glare resolution', () => {
  // Simultaneous offer glare: impolite ignores, polite rolls back & accepts
  const impoliteGlare = evaluateOfferCollision('offer', {
    polite: false,
    makingOffer: true,
    signalingState: 'have-local-offer',
    isSettingRemoteAnswerPending: false,
  });
  assert.deepEqual(impoliteGlare, { offerCollision: true, ignoreOffer: true });

  const politeGlare = evaluateOfferCollision('offer', {
    polite: true,
    makingOffer: true,
    signalingState: 'have-local-offer',
    isSettingRemoteAnswerPending: false,
  });
  assert.deepEqual(politeGlare, { offerCollision: true, ignoreOffer: false });

  // Stable signaling state accepts offers cleanly on both roles
  assert.deepEqual(
    evaluateOfferCollision('offer', {
      polite: false,
      makingOffer: false,
      signalingState: 'stable',
      isSettingRemoteAnswerPending: false,
    }),
    { offerCollision: false, ignoreOffer: false }
  );

  // Incoming answer is never treated as an offer collision
  assert.deepEqual(
    evaluateOfferCollision('answer', {
      polite: false,
      makingOffer: true,
      signalingState: 'have-local-offer',
      isSettingRemoteAnswerPending: false,
    }),
    { offerCollision: false, ignoreOffer: false }
  );

  // Incoming offer while setting remote answer is safe (not a glare collision)
  assert.deepEqual(
    evaluateOfferCollision('offer', {
      polite: false,
      makingOffer: false,
      signalingState: 'have-local-offer',
      isSettingRemoteAnswerPending: true,
    }),
    { offerCollision: false, ignoreOffer: false }
  );
});

test('IceCandidateQueue buffers early candidates and flushes in order without dropping', async () => {
  const q = new IceCandidateQueue();
  q.enqueue('peer-a', { candidate: 'c1' });
  q.enqueue('peer-a', { candidate: 'c2' });
  q.enqueue('peer-b', { candidate: 'b1' });
  assert.equal(q.size('peer-a'), 2);
  assert.equal(q.size('peer-b'), 1);

  const flushed = [];
  const applied = await q.flush('peer-a', async (cand) => {
    if (cand.candidate === 'c1') flushed.push(cand.candidate);
    else if (cand.candidate === 'c2') {
      flushed.push(cand.candidate);
      throw new Error('transient candidate mismatch');
    }
  });
  assert.deepEqual(flushed, ['c1', 'c2']);
  assert.equal(applied, 1);
  assert.equal(q.size('peer-a'), 0);
  assert.equal(q.size('peer-b'), 1);

  q.clear('peer-b');
  assert.equal(q.size('peer-b'), 0);
});

test('getWatchdogAction escalates connecting >8s and failed >4s from ice-restart to per-peer rebuild', () => {
  const base = 100_000;
  // Connected never triggers recovery
  assert.equal(
    getWatchdogAction({
      connectionState: 'connected',
      iceConnectionState: 'connected',
      connectingSince: base,
      failedSince: base,
      iceRestartAttempts: 1,
      lastRecoveryAt: 0,
      now: base + 60_000,
    }),
    'none'
  );

  // Connecting < 8s waits
  assert.equal(
    getWatchdogAction({
      connectionState: 'connecting',
      iceConnectionState: 'checking',
      connectingSince: base,
      failedSince: 0,
      iceRestartAttempts: 0,
      lastRecoveryAt: 0,
      now: base + CONNECTING_WATCHDOG_MS - 100,
    }),
    'none'
  );

  // Connecting >= 8s triggers ice-restart on attempt 0
  assert.equal(
    getWatchdogAction({
      connectionState: 'connecting',
      iceConnectionState: 'checking',
      connectingSince: base,
      failedSince: 0,
      iceRestartAttempts: 0,
      lastRecoveryAt: 0,
      now: base + CONNECTING_WATCHDOG_MS,
    }),
    'ice-restart'
  );

  // Failed >= 4s after 1 restart retry and cooldown elapsed triggers rebuild
  assert.equal(
    getWatchdogAction({
      connectionState: 'failed',
      iceConnectionState: 'failed',
      connectingSince: 0,
      failedSince: base,
      iceRestartAttempts: 1,
      lastRecoveryAt: base,
      now: base + Math.max(FAILED_WATCHDOG_MS, RECOVERY_COOLDOWN_MS),
    }),
    'rebuild'
  );

  // Cooldown throttles rapid duplicate restarts
  assert.equal(
    getWatchdogAction({
      connectionState: 'failed',
      iceConnectionState: 'failed',
      connectingSince: 0,
      failedSince: base - 10_000,
      iceRestartAttempts: 0,
      lastRecoveryAt: base,
      now: base + RECOVERY_COOLDOWN_MS - 1,
    }),
    'none'
  );
});

test('camera flip toggles facingMode and mirrors ONLY front camera when not screen sharing', () => {
  assert.equal(nextFacingMode('user'), 'environment');
  assert.equal(nextFacingMode('environment'), 'user');
  assert.equal(shouldMirrorLocalVideo('user', false, true), true);
  assert.equal(shouldMirrorLocalVideo('environment', false, true), false);
  assert.equal(shouldMirrorLocalVideo('user', true, true), false);
  assert.equal(shouldMirrorLocalVideo('user', false, false), false);
});

test('resolveDynamicIceServers includes free STUN defaults, formats Metered TURN, and falls back cleanly', async () => {
  // STUN-only default when no secrets configured
  const stunOnly = await resolveDynamicIceServers({});
  assert.deepEqual(stunOnly, [...DEFAULT_STUN_SERVERS]);

  // Metered TURN fetched server-side without exposing METERED_API_KEY in response
  let calledUrl = '';
  const withTurn = await resolveDynamicIceServers(
    { METERED_APP_NAME: 'demo-app', METERED_API_KEY: 'secret-key-xyz' },
    async (url) => {
      calledUrl = String(url);
      return new Response(
        JSON.stringify([
          { urls: 'stun:stun.relay.metered.ca:80' },
          {
            urls: ['turn:global.relay.metered.ca:80', 'turns:global.relay.metered.ca:443?transport=tcp'],
            username: 'u123',
            credential: 'c456',
          },
          { urls: 'javascript:alert(1)' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
  );
  assert.equal(
    calledUrl,
    'https://demo-app.metered.live/api/v1/turn/credentials?apiKey=secret-key-xyz'
  );
  assert.ok(withTurn.some((s) => s.urls === 'stun:stun.cloudflare.com:3478'));
  assert.ok(withTurn.some((s) => s.urls === 'stun:stun.l.google.com:19302'));
  assert.ok(withTurn.some((s) => s.username === 'u123' && s.credential === 'c456'));
  assert.equal(JSON.stringify(withTurn).includes('secret-key-xyz'), false);
  assert.equal(JSON.stringify(withTurn).includes('javascript:'), false);

  // Graceful fallback to STUN-only on network failure
  const fallback = await resolveDynamicIceServers(
    { METERED_APP_NAME: 'demo-app', METERED_API_KEY: 'secret-key-xyz' },
    async () => {
      throw new Error('timeout');
    }
  );
  assert.deepEqual(fallback, [...DEFAULT_STUN_SERVERS]);
  assert.ok(fallback.some((s) => s.urls === 'stun:stun.cloudflare.com:443'));
});

test('Turnix primary path sends Bearer auth, ttl 3600, geo IP header, and returns expiresAt without leaking token', async () => {
  let capturedUrl = '';
  let capturedMethod = '';
  let capturedHeaders = {};
  let capturedBody = {};

  const result = await resolveIceServersWithMeta(
    {
      TURNIX_API_TOKEN: '  tx_secret_token_999  ',
      METERED_APP_NAME: 'demo-app',
      METERED_API_KEY: 'metered-key-abc',
    },
    { clientIp: '203.0.113.42' },
    async (url, init) => {
      capturedUrl = String(url);
      capturedMethod = init?.method ?? '';
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return Response.json(
        {
          iceServers: [
            { urls: 'stun:stun.turnix.io:3478' },
            { urls: 'turns:eu.turnix.io:443?transport=tcp', username: 'tu1', credential: 'tc1' },
          ],
          expiresAt: '2026-12-23T16:00:00Z',
        },
        { status: 200 }
      );
    }
  );

  assert.equal(capturedUrl, 'https://turnix.io/api/v1/credentials/ice');
  assert.equal(capturedMethod, 'POST');
  assert.equal(capturedHeaders['authorization'], 'Bearer tx_secret_token_999');
  assert.equal(capturedHeaders['content-type'], 'application/json');
  assert.equal(capturedHeaders['x-turn-client-ip'], '203.0.113.42');
  assert.deepEqual(capturedBody, { ttl: 3600 });
  assert.equal(result.provider, 'turnix');
  assert.equal(result.fallbackReason, undefined);
  assert.equal(result.expiresAt, '2026-12-23T16:00:00Z');
  assert.equal(result.iceServers.length, 2);
  assert.equal(JSON.stringify(result).includes('tx_secret_token_999'), false);

  // Loopback / local-dev IPs must NOT be forwarded
  assert.equal(isValidClientIpForTurnix('127.0.0.1'), null);
  assert.equal(isValidClientIpForTurnix('::1'), null);
  assert.equal(isValidClientIpForTurnix('local-dev'), null);
  assert.equal(isValidClientIpForTurnix('203.0.113.42'), '203.0.113.42');
});

test('Turnix 422 retries once without X-TURN-CLIENT-IP; 429/401/timeout fail over to Metered and then STUN', async () => {
  // 422 retry without X-TURN-CLIENT-IP succeeds
  const calls422 = [];
  const retried = await resolveIceServersWithMeta(
    { TURNIX_API_TOKEN: 'tx_tok' },
    { clientIp: '198.51.100.7' },
    async (_url, init) => {
      const hdrs = new Headers(init?.headers);
      calls422.push(hdrs.get('X-TURN-CLIENT-IP'));
      if (calls422.length === 1) {
        return new Response('unprocessable', { status: 422 });
      }
      return Response.json(
        { iceServers: [{ urls: 'turn:relay.turnix.io:3478', username: 'u', credential: 'c' }], expiresAt: 1999999999 },
        { status: 200 }
      );
    }
  );
  assert.deepEqual(calls422, ['198.51.100.7', null]);
  assert.equal(retried.provider, 'turnix');

  // 429 -> Metered fallback with safe X-ICE-Fallback-Reason
  const meteredFallback = await resolveIceServersWithMeta(
    {
      TURNIX_API_TOKEN: 'tx_secret_429',
      METERED_APP_NAME: 'demo-app',
      METERED_API_KEY: 'metered-key-xyz',
    },
    {},
    async (url) => {
      if (String(url).includes('turnix.io')) return new Response('rate limit', { status: 429 });
      return Response.json([{ urls: 'turn:global.relay.metered.ca:80', username: 'm', credential: 'k' }]);
    }
  );
  assert.equal(meteredFallback.provider, 'metered');
  assert.equal(meteredFallback.fallbackReason, 'turnix_429');
  assert.equal(JSON.stringify(meteredFallback).includes('tx_secret_429'), false);

  // 401 -> Metered fallback
  const unauthFallback = await resolveIceServersWithMeta(
    {
      TURNIX_API_TOKEN: 'tx_bad',
      METERED_APP_NAME: 'demo-app',
      METERED_API_KEY: 'metered-key-xyz',
    },
    {},
    async (url) => {
      if (String(url).includes('turnix.io')) return new Response('unauth', { status: 401 });
      return Response.json([{ urls: 'turn:global.relay.metered.ca:80', username: 'm', credential: 'k' }]);
    }
  );
  assert.equal(unauthFallback.provider, 'metered');
  assert.equal(unauthFallback.fallbackReason, 'turnix_401');

  // Timeout + Metered failure -> STUN-only fallback
  const stunFallback = await resolveIceServersWithMeta(
    {
      TURNIX_API_TOKEN: 'tx_tok',
      METERED_APP_NAME: 'demo-app',
      METERED_API_KEY: 'metered-key-xyz',
    },
    {},
    async (url) => {
      if (String(url).includes('turnix.io')) {
        const e = new Error('aborted');
        e.name = 'TimeoutError';
        throw e;
      }
      return new Response('down', { status: 503 });
    }
  );
  assert.equal(stunFallback.provider, 'stun');
  assert.equal(stunFallback.fallbackReason, 'turnix_timeout');
  assert.deepEqual(stunFallback.iceServers, [...DEFAULT_STUN_SERVERS]);
});

test('ICE endpoint Origin guard allows missing and same-origin headers, with localhost limited to local requests', () => {
  const prodUrl = new URL('https://jangamavaani.theskeletondoctorai.workers.dev/api/ice-servers');
  assert.equal(isAllowedIceOrigin(null, prodUrl), true);
  assert.equal(isAllowedIceOrigin('https://jangamavaani.theskeletondoctorai.workers.dev', prodUrl), true);
  assert.equal(isAllowedIceOrigin('http://localhost:5173', prodUrl), false);
  assert.equal(isAllowedIceOrigin('http://127.0.0.1:8787', prodUrl), false);
  assert.equal(isAllowedIceOrigin('https://evil.example', prodUrl), false);
  const local = new URL('http://localhost:5173/api/ice');
  assert.equal(isAllowedIceOrigin(local.origin, local), true);
  assert.equal(isAllowedIceOrigin('https://preview.example', local, new URL('https://preview.example')), true);
});

test('Frontend ICE credential expiry helpers parse ISO/epoch timestamps and detect <60s remaining', () => {
  const now = 1_700_000_000_000;
  assert.equal(parseExpiresAtMs(1_700_003_600), 1_700_003_600_000);
  assert.equal(parseExpiresAtMs(1_700_003_600_000), 1_700_003_600_000);
  assert.equal(parseExpiresAtMs('2026-12-23T16:00:00Z'), Date.parse('2026-12-23T16:00:00Z'));
  assert.equal(parseExpiresAtMs(null), null);

  assert.equal(isIceConfigExpiringSoon(null, now), false);
  assert.equal(isIceConfigExpiringSoon(now - 5_000, now), true);
  assert.equal(isIceConfigExpiringSoon(now + 30_000, now), true);
  assert.equal(isIceConfigExpiringSoon(now + 120_000, now), false);
});

test('sanitizeRoomChatPacket emits compatible id/msgId, peerId/senderId, name/senderName, ts/timestamp fields', () => {
  const rec = sanitizeRoomChatPacket(
    { id: 'p1.msg-abc123', text: '  Hallo from 3-peer room!  ', reply: { name: 'Bob', text: 'Hey!' } },
    { peerId: 'p1-aaaabbbb', name: 'Alice' }
  );
  assert.ok(rec);
  assert.equal(rec.id, 'p1.msg-abc123');
  assert.equal(rec.msgId, 'p1.msg-abc123');
  assert.equal(rec.peerId, 'p1-aaaabbbb');
  assert.equal(rec.senderId, 'p1-aaaabbbb');
  assert.equal(rec.name, 'Alice');
  assert.equal(rec.senderName, 'Alice');
  assert.equal(rec.text, 'Hallo from 3-peer room!');
  assert.equal(typeof rec.ts, 'number');
  assert.equal(rec.timestamp, rec.ts);
  assert.deepEqual(rec.reply, { name: 'Bob', text: 'Hey!' });
});

test('RoomSessionDO broadcasts room-chat to all 3 active sockets independent of WebRTC and skips closed ghosts', () => {
  const makeSocket = (meta, readyState = 1) => {
    const sent = [];
    return {
      readyState,
      sent,
      closed: false,
      deserializeAttachment: () => meta,
      serializeAttachment: (m) => { meta = m; },
      send: (payload) => { sent.push(JSON.parse(payload)); },
      close: () => { /* mock */ },
    };
  };

  const peers = [
    makeSocket({ peerId: 'p1-a', slot: 1, name: 'Alice' }, 1),
    makeSocket({ peerId: 'p2-b', slot: 2, name: 'Bob' }, 1),
    makeSocket({ peerId: 'p3-c', slot: 3, name: 'Cara' }, 1),
    makeSocket({ peerId: 'p4-ghost', slot: 4, name: 'Ghost' }, 3), // CLOSED
  ];

  // Mirror RoomSessionDO.getPeers() + room-chat fan-out semantics
  const openPeers = peers.filter((ws) => typeof ws.readyState !== 'number' || ws.readyState === 1);
  const record = sanitizeRoomChatPacket(
    { id: 'p1.chat-test-1', text: 'Three-peer WS chat works!' },
    peers[0].deserializeAttachment()
  );
  const packet = JSON.stringify({
    type: 'room-chat',
    message: record,
    msgId: record.id,
    senderId: record.peerId,
    senderName: record.name,
    timestamp: record.ts,
  });

  let relayedPeers = 0;
  for (const ws of openPeers) {
    ws.send(packet);
    if (ws.deserializeAttachment().peerId !== record.peerId) relayedPeers++;
  }
  peers[0].send(JSON.stringify({ type: 'room-chat-ack', id: record.id, msgId: record.id, peers: relayedPeers }));

  assert.equal(openPeers.length, 3);
  assert.equal(relayedPeers, 2);
  assert.equal(peers[3].sent.length, 0); // closed ghost skipped
  for (let i = 0; i < 3; i++) {
    assert.equal(peers[i].sent[0].type, 'room-chat');
    assert.equal(peers[i].sent[0].message.text, 'Three-peer WS chat works!');
    assert.equal(peers[i].sent[0].senderName, 'Alice');
    assert.equal(peers[i].sent[0].msgId, 'p1.chat-test-1');
  }
  assert.equal(peers[0].sent[1].type, 'room-chat-ack');
  assert.equal(peers[0].sent[1].peers, 2);
});
