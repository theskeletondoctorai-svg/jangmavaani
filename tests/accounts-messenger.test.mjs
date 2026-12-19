import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSessionCookie,
  canonicalConversationPair,
  detectImageMagicBytes,
  hashPassword,
  hashSessionToken,
  isAuthorizedMediaKeyFormat,
  parseCookie,
  sanitizeUserMemoryPatch,
  validateDisplayName,
  validatePassword,
  validateUsername,
  verifyPassword,
} from '../worker/auth.ts';
import { handleMessengerAndAuthRoutes } from '../worker/messenger-routes.ts';

test('auth validation enforces username rules, reserved names, display name, and password length', () => {
  assert.deepEqual(validateUsername('  @Alice_01 '), { ok: true, username: 'alice_01' });
  assert.equal(validateUsername('ab').ok, false);
  assert.equal(validateUsername('admin').ok, false);
  assert.equal(validateUsername('system').ok, false);
  assert.equal(validateUsername('ash').ok, false);
  assert.equal(validateUsername('jangamavaani').ok, false);
  assert.equal(validateUsername('bad user!').ok, false);

  assert.deepEqual(validateDisplayName('  Aryan   Signal  '), {
    ok: true,
    displayName: 'Aryan Signal',
  });
  assert.equal(validateDisplayName('').ok, false);
  assert.equal(validateDisplayName('x'.repeat(33)).ok, false);

  assert.equal(validatePassword('short').ok, false);
  assert.equal(validatePassword('validpass123').ok, true);
});

test('PBKDF2 password hashing and constant-time verification succeed and reject wrong passwords', async () => {
  const { hashHex, saltHex } = await hashPassword('SignalStudio#2026');
  assert.equal(saltHex.length, 32);
  assert.equal(hashHex.length, 64);
  assert.equal(await verifyPassword('SignalStudio#2026', hashHex, saltHex), true);
  assert.equal(await verifyPassword('WrongPass#2026', hashHex, saltHex), false);
});

test('session cookies toggle Secure appropriately for HTTPS vs localhost dev', () => {
  const localHttp = new URL('http://127.0.0.1:8799/api/auth/login');
  const localCookie = buildSessionCookie('tok123', localHttp, 3600);
  assert.match(localCookie, /HttpOnly/);
  assert.match(localCookie, /SameSite=Lax/);
  assert.equal(localCookie.includes('Secure'), false);

  const prodHttps = new URL('https://jangamavaani.theskeletondoctorai.workers.dev/api/auth/login');
  const prodCookie = buildSessionCookie('tok123', prodHttps, 3600);
  assert.match(prodCookie, /Secure/);

  const req = new Request('https://example.com', {
    headers: { Cookie: 'other=1; jv_session=abc%2D123; foo=bar' },
  });
  assert.equal(parseCookie(req, 'jv_session'), 'abc-123');
});

test('image magic bytes detector accepts PNG/JPEG/WEBP and rejects SVG/HTML/text', () => {
  assert.deepEqual(
    detectImageMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])),
    { mime: 'image/png', ext: 'png' }
  );
  assert.deepEqual(
    detectImageMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])),
    { mime: 'image/jpeg', ext: 'jpg' }
  );
  assert.deepEqual(
    detectImageMagicBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])),
    { mime: 'image/webp', ext: 'webp' }
  );
  assert.equal(detectImageMagicBytes(new TextEncoder().encode('<svg onload=alert(1)>')), null);
});

test('memory sanitization, canonical pairs, and media key format validation work safely', () => {
  assert.equal(sanitizeUserMemoryPatch([]), null);
  assert.equal(sanitizeUserMemoryPatch({ german: 'bad' }), null);
  const clean = sanitizeUserMemoryPatch({
    german: { streakDays: 4 },
    chess: { wins: 2 },
  });
  assert.deepEqual(clean, { german: { streakDays: 4 }, chess: { wins: 2 } });

  assert.deepEqual(canonicalConversationPair('user-b', 'user-a'), ['user-a', 'user-b']);
  assert.equal(isAuthorizedMediaKeyFormat('dm/user-123456/file-123456.png'), true);
  assert.equal(isAuthorizedMediaKeyFormat('../secret.png'), false);
});

test('media authorization rejects unauthenticated and non-participant requests', async () => {
  const token = 'tok_carol_1';
  const tokenHash = await hashSessionToken(token);
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes('FROM sessions s')) {
                  return args[0] === tokenHash
                    ? {
                        id: 'user-carol-id',
                        username: 'carol',
                        display_name: 'Carol',
                        avatar_key: null,
                        expires_at: Date.now() + 60_000,
                      }
                    : null;
                }
                if (sql.includes('WHERE m.media_key = ? AND (c.user_a = ? OR c.user_b = ?)')) {
                  // Only alice & bob are participants for this photo
                  return null;
                }
                return null;
              },
              async run() {
                return { success: true };
              },
            };
          },
        };
      },
    },
    USER_HUB_DO: {
      idFromName: () => 'hub',
      get: () => ({ fetch: async () => new Response('{}') }),
    },
    RATE_LIMITER: {
      idFromName: () => 'rl',
      get: () => ({ fetch: async () => Response.json({ blocked: false, remaining: 10, retryAfterSec: 0 }) }),
    },
    ROOM_REGISTRY: {
      idFromName: () => 'reg',
      get: () => ({ fetch: async () => new Response('{}') }),
    },
  };

  // Unauthenticated /api/me/memory returns 401
  const unauthMem = await handleMessengerAndAuthRoutes(
    new Request('http://127.0.0.1:8799/api/me/memory', {
      method: 'PUT',
      body: JSON.stringify({ chess: { wins: 1 } }),
    }),
    env,
    new URL('http://127.0.0.1:8799/api/me/memory'),
    '127.0.0.1',
    (r) => r
  );
  assert.equal(unauthMem?.status, 401);

  // Carol (not in Alice-Bob conversation) requesting Alice's photo gets 403
  const forbiddenMedia = await handleMessengerAndAuthRoutes(
    new Request('http://127.0.0.1:8799/api/media/dm%2Falice-123456%2Fphoto-123456.png', {
      headers: { Cookie: `jv_session=${token}` },
    }),
    env,
    new URL('http://127.0.0.1:8799/api/media/dm%2Falice-123456%2Fphoto-123456.png'),
    '127.0.0.1',
    (r) => r
  );
  assert.equal(forbiddenMedia?.status, 403);

  // Over-300 KB image upload is rejected with 413
  const bigForm = new FormData();
  const bigBuf = new Uint8Array(301 * 1024);
  bigBuf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bigForm.append('file', new File([bigBuf], 'big.png', { type: 'image/png' }));
  const tooLargeRes = await handleMessengerAndAuthRoutes(
    new Request('http://127.0.0.1:8799/api/messages/upload', {
      method: 'POST',
      headers: { Cookie: `jv_session=${token}` },
      body: bigForm,
    }),
    env,
    new URL('http://127.0.0.1:8799/api/messages/upload'),
    '127.0.0.1',
    (r) => r
  );
  assert.equal(tooLargeRes?.status, 413);

  // Friend request without auth returns 401
  const unauthFriend = await handleMessengerAndAuthRoutes(
    new Request('http://127.0.0.1:8799/api/friends/request', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice_01' }),
    }),
    env,
    new URL('http://127.0.0.1:8799/api/friends/request'),
    '127.0.0.1',
    (r) => r
  );
  assert.equal(unauthFriend?.status, 401);

  // Disallowed DM reaction emoji returns 400
  const envWithUser = {
    ...env,
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes('FROM sessions s')) {
                  return args[0] === tokenHash
                    ? {
                        id: 'user-carol-id',
                        username: 'carol',
                        display_name: 'Carol',
                        avatar_key: null,
                        expires_at: Date.now() + 60_000,
                      }
                    : null;
                }
                if (sql.includes('SELECT id, username FROM users WHERE username = ?')) {
                  return { id: 'user-alice-id', username: 'alice_01' };
                }
                return null;
              },
              async run() {
                return { success: true };
              },
            };
          },
        };
      },
    },
  };
  const badReact = await handleMessengerAndAuthRoutes(
    new Request('http://127.0.0.1:8799/api/messages/alice_01/react', {
      method: 'POST',
      headers: { Cookie: `jv_session=${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: 'm1', emoji: '<script>' }),
    }),
    envWithUser,
    new URL('http://127.0.0.1:8799/api/messages/alice_01/react'),
    '127.0.0.1',
    (r) => r
  );
  assert.equal(badReact?.status, 400);
});
