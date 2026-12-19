import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  base64UrlDecode,
  base64UrlEncode,
  encryptWebPushPayload,
  isValidPushEndpoint,
  resolveVapidConfig,
  signVapidJwt,
} from '../worker/web-push.ts';
import {
  applyDjAction,
  awardRoomPoints,
  createInitialDjState,
  createInitialScoreboard,
  djSkipThreshold,
  extractYouTubeVideoId,
  MAX_DJ_QUEUE_ITEMS,
  rankedScoreboardList,
  scoreImpostorReveal,
} from '../worker/dj-scoreboard-protocol.ts';
import { hashSessionToken } from '../worker/auth.ts';
import { handleMessengerAndAuthRoutes } from '../worker/messenger-routes.ts';

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

function concatBytes(...parts) {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

async function decryptRfc8291ForTest(body, receiverPair, authSecretBytes) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublicBytes = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);

  const asPubKey = await crypto.subtle.importKey(
    'raw',
    asPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const uaPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', receiverPair.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: asPubKey }, receiverPair.privateKey, 256)
  );
  const enc = new TextEncoder();
  const prkKey = await hmacSha256(authSecretBytes, ecdhSecret);
  const ikm = (await hmacSha256(prkKey, concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes, new Uint8Array([1])))).slice(0, 32);
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, ciphertext));
  assert.equal(padded[padded.length - 1], 2);
  return new TextDecoder().decode(padded.slice(0, padded.length - 1));
}

test('Workers-native VAPID ES256 JWT signs & verifies and RFC 8291 round-trips cleanly', async () => {
  // Generate VAPID P-256 keypair
  const vapidPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', vapidPair.publicKey));
  const privJwk = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);

  const cfg = {
    publicKey: base64UrlEncode(pubRaw),
    privateJwk: JSON.stringify(privJwk),
    subject: 'mailto:test@jangamavaani.local',
  };

  const jwt = await signVapidJwt('https://fcm.googleapis.com/fcm/send/abc123', cfg, 1700000000);
  const [h, p, s] = jwt.split('.');
  assert.ok(h && p && s);
  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(p)));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'mailto:test@jangamavaani.local');

  const okSig = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    vapidPair.publicKey,
    base64UrlDecode(s),
    new TextEncoder().encode(`${h}.${p}`)
  );
  assert.equal(okSig, true);

  // RFC 8291 aes128gcm round-trip decrypt
  const receiverPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', receiverPair.publicKey)));
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  const authB64 = base64UrlEncode(authBytes);

  const sample = JSON.stringify({ title: 'Squad Call · Room #4821', body: 'Alice invited you', url: '/?code=4821' });
  const encrypted = await encryptWebPushPayload(sample, uaPub, authB64);
  const decrypted = await decryptRfc8291ForTest(encrypted.body, receiverPair, authBytes);
  assert.equal(decrypted, sample);

  // Unset VAPID secrets gracefully no-op
  assert.equal(resolveVapidConfig({}), null);
  assert.equal(isValidPushEndpoint('http://insecure.example.com/push'), false);
  assert.equal(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/ok'), true);
});

test('push subscription CRUD enforces auth, HTTPS, and max 5 devices per user cap', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    for (const file of [
      '0001_accounts_messenger',
      '0002_media_blobs',
      '0003_friends_interactive',
      '0004_groups_and_polish',
      '0005_push_subscriptions',
    ]) {
      sql.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8'));
    }
    sql.prepare("INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at) VALUES('u1','alice_01','Alice','h','s',0)").run();
    sql.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,0)').run(await hashSessionToken('tok1'), 'u1', Date.now() + 60_000);

    const wrap = (q, b = []) => ({
      bind: (...a) => wrap(q, a),
      first: async () => sql.prepare(q).get(...b) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...b) }),
      run: async () => ({ success: true, meta: { changes: Number(sql.prepare(q).run(...b).changes ?? 0) } }),
    });
    const env = {
      DB: { prepare: (q) => wrap(q), batch: async (st) => Promise.all(st.map((s) => s.run())) },
      USER_HUB_DO: { idFromName: () => 'h', get: () => ({ fetch: async () => Response.json({ delivered: 0 }) }) },
      RATE_LIMITER: { idFromName: () => 'r', get: () => ({ fetch: async () => Response.json({ blocked: false, remaining: 50, retryAfterSec: 0 }) }) },
      ROOM_REGISTRY: { idFromName: () => 'g', get: () => ({ fetch: async () => new Response('ok') }) },
    };

    const call = (path, init = {}) => {
      const url = new URL(`http://localhost${path}`);
      return handleMessengerAndAuthRoutes(new Request(url, init), env, url, '127.0.0.1', (r) => r);
    };

    // Public key endpoint works cleanly when VAPID is unset (graceful no-op)
    const pk = await (await call('/api/push/public-key')).json();
    assert.deepEqual(pk, { enabled: false, publicKey: null });

    // Unauthenticated subscribe returns 401
    assert.equal((await call('/api/push/subscribe', { method: 'POST', body: '{}' })).status, 401);

    // Valid subscription keys
    const p256dh = base64UrlEncode(new Uint8Array(65).fill(4));
    const auth = base64UrlEncode(new Uint8Array(16).fill(7));

    // Reject HTTP insecure endpoint
    assert.equal(
      (await call('/api/push/subscribe', {
        method: 'POST',
        headers: { cookie: 'jv_session=tok1', 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: 'http://evil.local/push', keys: { p256dh, auth } }),
      })).status,
      400
    );

    // Subscribe 6 devices -> capped at 5 most recent
    for (let i = 1; i <= 6; i++) {
      const res = await call('/api/push/subscribe', {
        method: 'POST',
        headers: { cookie: 'jv_session=tok1', 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: `https://push.example.com/dev/${i}`, keys: { p256dh, auth } }),
      });
      assert.equal(res.status, 201);
    }
    const count = sql.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?').get('u1').cnt;
    assert.equal(count, 5);

    // Unsubscribe removes endpoint
    assert.equal(
      (await call('/api/push/unsubscribe', {
        method: 'POST',
        headers: { cookie: 'jv_session=tok1', 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: 'https://push.example.com/dev/6' }),
      })).status,
      200
    );
    assert.equal(sql.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?').get('u1').cnt, 4);
  } finally {
    sql.close();
  }
});

test('Shared DJ Queue validates YouTube IDs, enforces max 20 bound, ownership removal, and vote-skip threshold', () => {
  assert.equal(extractYouTubeVideoId('https://youtu.be/jfKfPfyJRdk'), 'jfKfPfyJRdk');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=4xDzrJKXOOY&t=12'), '4xDzrJKXOOY');
  assert.equal(extractYouTubeVideoId('not-a-valid-id'), null);

  assert.equal(djSkipThreshold(1), 1);
  assert.equal(djSkipThreshold(2), 1);
  assert.equal(djSkipThreshold(3), 2);
  assert.equal(djSkipThreshold(4), 2);
  assert.equal(djSkipThreshold(5), 3);

  const p1 = { peerId: 'p1', name: 'Alice' };
  const p2 = { peerId: 'p2', name: 'Bob' };
  const p3 = { peerId: 'p3', name: 'Carol' };

  let st = createInitialDjState();
  // First enqueue becomes currentItem immediately
  let r = applyDjAction(st, { type: 'dj:enqueue', videoId: 'jfKfPfyJRdk', title: 'Track 1', mode: 'watch' }, p1, 3);
  assert.ok(r && r.advanced);
  st = r.next;
  assert.equal(st.currentItem.videoId, 'jfKfPfyJRdk');

  // Fill queue up to MAX_DJ_QUEUE_ITEMS (20)
  for (let i = 0; i < MAX_DJ_QUEUE_ITEMS; i++) {
    r = applyDjAction(st, { type: 'dj:enqueue', videoId: '4xDzrJKXOOY', title: `Up ${i}` }, p2, 3);
    assert.ok(r);
    st = r.next;
  }
  assert.equal(st.queue.length, MAX_DJ_QUEUE_ITEMS);
  // 21st queued item must be rejected
  assert.equal(applyDjAction(st, { type: 'dj:enqueue', videoId: 'lTRiuFIWV54', title: 'Overflow' }, p1, 3), null);

  // Carol cannot remove Bob's queued track; Bob can
  const bobItemId = st.queue[0].id;
  assert.equal(applyDjAction(st, { type: 'dj:remove', itemId: bobItemId }, p3, 3), null);
  r = applyDjAction(st, { type: 'dj:remove', itemId: bobItemId }, p2, 3);
  assert.ok(r);
  st = r.next;
  assert.equal(st.queue.length, MAX_DJ_QUEUE_ITEMS - 1);

  // 3 peers -> threshold = 2. First vote doesn't skip; second vote skips & advances!
  r = applyDjAction(st, { type: 'dj:vote-skip' }, p1, 3);
  assert.ok(r && !r.advanced);
  st = r.next;
  assert.equal(st.skipVotes.length, 1);

  r = applyDjAction(st, { type: 'dj:vote-skip' }, p2, 3);
  assert.ok(r && r.advanced);
  st = r.next;
  assert.equal(st.currentItem.videoId, '4xDzrJKXOOY');
  assert.equal(st.skipVotes.length, 0);
});

test('Game Night Scoreboard aggregates Draw&Guess, Impostor, Trivia, Chess and resets cleanly', () => {
  const alice = { peerId: 'p1', name: 'Alice' };
  const bob = { peerId: 'p2', name: 'Bob' };
  const carol = { peerId: 'p3', name: 'Carol' };

  let board = createInitialScoreboard();
  board = awardRoomPoints(board, alice, 'drawGuess', 15, true);
  board = awardRoomPoints(board, bob, 'drawGuess', 10, false);
  board = awardRoomPoints(board, carol, 'trivia', 15, true);
  board = awardRoomPoints(board, alice, 'chess', 25, true);

  // Impostor caught by Bob & Carol (+15 each)
  board = scoreImpostorReveal(board, {
    impostorPeerId: 'p1',
    players: { p1: 'Alice', p2: 'Bob', p3: 'Carol' },
    votes: { p1: 'p2', p2: 'p1', p3: 'p1' },
  });

  // Uncaught impostor awards +20 to Alice
  board = scoreImpostorReveal(board, {
    impostorPeerId: 'p1',
    players: { p1: 'Alice', p2: 'Bob', p3: 'Carol' },
    votes: { p1: 'p2', p2: 'p3', p3: 'p2' },
  });

  const ranked = rankedScoreboardList(board);
  assert.equal(ranked[0].peerId, 'p1');
  assert.equal(ranked[0].totalPoints, 60); // 15 + 25 + 20
  assert.equal(ranked[0].wins, 3);
  assert.equal(ranked[1].totalPoints, 30); // Carol: 15 + 15

  // Reset clears scoreboard cleanly
  board = createInitialScoreboard();
  assert.equal(rankedScoreboardList(board).length, 0);
});

test('public/og-card.png exists and is a valid 1200x630 PNG', () => {
  const buf = readFileSync(new URL('../public/og-card.png', import.meta.url));
  assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  assert.equal(width, 1200);
  assert.equal(height, 630);
});
