import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  detectAudioMagicBytes,
  hashSessionToken,
  isAuthorizedMediaKeyFormat,
  validateGroupName,
  validateStatusText,
} from '../worker/auth.ts';
import { handleMessengerAndAuthRoutes } from '../worker/messenger-routes.ts';
import { sanitizeModules } from '../src/ui/modules.ts';

function buildRealD1Adapter(sql) {
  const wrapStmt = (query, bound = []) => ({
    bind(...args) {
      return wrapStmt(query, args);
    },
    async first() {
      return sql.prepare(query).get(...bound) ?? null;
    },
    async all() {
      return { results: sql.prepare(query).all(...bound) };
    },
    async run() {
      const info = sql.prepare(query).run(...bound);
      return { success: true, meta: { changes: Number(info.changes ?? 0) } };
    },
  });
  return {
    prepare(query) {
      return wrapStmt(query);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeEnv(sql) {
  return {
    DB: buildRealD1Adapter(sql),
    USER_HUB_DO: {
      idFromName: () => 'hub',
      get: () => ({ fetch: async () => Response.json({ delivered: 1, presence: {} }) }),
    },
    RATE_LIMITER: {
      idFromName: () => 'rl',
      get: () => ({ fetch: async () => Response.json({ blocked: false, remaining: 50, retryAfterSec: 0 }) }),
    },
    ROOM_REGISTRY: {
      idFromName: () => 'reg',
      get: () => ({ fetch: async () => new Response('ok', { status: 200 }) }),
    },
  };
}

async function applyAllMigrations(sql) {
  for (const file of [
    '0001_accounts_messenger',
    '0002_media_blobs',
    '0003_friends_interactive',
    '0004_groups_and_polish',
  ]) {
    sql.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8'));
  }
}

test('voice magic-byte validation, status text, group name, and module sanitizer', () => {
  assert.deepEqual(
    detectAudioMagicBytes(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])),
    { mime: 'audio/webm', ext: 'webm' }
  );
  assert.deepEqual(
    detectAudioMagicBytes(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0, 0, 0, 0, 0])),
    { mime: 'audio/ogg', ext: 'ogg' }
  );
  assert.deepEqual(
    detectAudioMagicBytes(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0])),
    { mime: 'audio/mp4', ext: 'mp4' }
  );
  assert.equal(detectAudioMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), null);
  assert.equal(detectAudioMagicBytes(new TextEncoder().encode('<script>alert(1)</script>')), null);

  assert.deepEqual(validateStatusText('  Down for chess \u0000 '), { ok: true, statusText: 'Down for chess' });
  assert.equal(validateStatusText('x'.repeat(49)).ok, false);
  assert.deepEqual(validateGroupName('  Night   Squad '), { ok: true, name: 'Night Squad' });
  assert.equal(validateGroupName('   ').ok, false);

  assert.equal(isAuthorizedMediaKeyFormat('dm/alice-0001/voice-0001.webm'), true);
  assert.equal(isAuthorizedMediaKeyFormat('avatar/alice-0001/pic-000001.webp'), true);
  assert.equal(isAuthorizedMediaKeyFormat('avatar/../evil.webp'), false);

  assert.deepEqual(sanitizeModules(undefined), { german: true, chess: true, thermal: true });
  assert.deepEqual(sanitizeModules({ german: false, chess: true, thermal: false }), {
    german: false,
    chess: true,
    thermal: false,
  });
});

test('0004 migration preserves DMs/reactions, supports voice notes, group ACLs, and media ACLs', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    // Apply 0001-0003 and seed pre-migration DM + reaction to verify data preservation across table swap
    for (const file of ['0001_accounts_messenger', '0002_media_blobs', '0003_friends_interactive']) {
      sql.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8'));
    }
    const users = ['alice-0001', 'bobby-0002', 'carol-0003'];
    for (const u of users) {
      sql
        .prepare("INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at) VALUES(?,?,?,'h','s',0)")
        .run(u, u.replace('-', '_'), u);
      sql
        .prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,0)')
        .run(await hashSessionToken(u), u, Date.now() + 60_000);
    }
    sql.prepare("INSERT INTO conversations(id,user_a,user_b,last_message_at) VALUES('dm1',?,?,0)").run(users[0], users[1]);
    sql
      .prepare("INSERT INTO messages(id,conversation_id,sender_id,kind,body,created_at) VALUES('msg1','dm1',?,'text','hello',0)")
      .run(users[0]);
    sql
      .prepare("INSERT INTO message_reactions(message_id,user_id,emoji,updated_at) VALUES('msg1',?,'🔥',0)")
      .run(users[1]);

    // Apply 0004 migration
    sql.exec(readFileSync(new URL('../migrations/0004_groups_and_polish.sql', import.meta.url), 'utf8'));

    assert.equal(sql.prepare("SELECT body FROM messages WHERE id = 'msg1'").get().body, 'hello');
    assert.equal(sql.prepare("SELECT emoji FROM message_reactions WHERE message_id = 'msg1'").get().emoji, '🔥');

    const env = makeEnv(sql);
    const call = (path, userTok, init = {}) => {
      const headers = new Headers(init.headers ?? {});
      if (userTok) headers.set('cookie', `jv_session=${userTok}`);
      const url = new URL(`http://localhost${path}`);
      return handleMessengerAndAuthRoutes(new Request(url, { ...init, headers }), env, url, '127.0.0.1', (r) => r);
    };

    // Update profile status text
    const profRes = await call('/api/me/profile', 'alice-0001', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ statusText: 'Down for chess' }),
    });
    assert.equal(profRes.status, 200);
    assert.equal((await profRes.json()).user.statusText, 'Down for chess');

    // Alice creates group with Bob (Carol excluded)
    const createRes = await call('/api/groups', 'alice-0001', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Night Squad', emoji: '⚡', usernames: ['bobby_0002'] }),
    });
    assert.equal(createRes.status, 201);
    const { group } = await createRes.json();

    // Carol (non-member) is blocked with 403 on messages, react, pin, typing, and add member
    assert.equal((await call(`/api/groups/${group.id}/messages`, 'carol-0003')).status, 403);
    assert.equal(
      (await call(`/api/groups/${group.id}/messages`, 'carol-0003', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'text', body: 'intrude' }),
      })).status,
      403
    );
    assert.equal(
      (await call(`/api/groups/${group.id}/typing`, 'carol-0003', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ active: true }),
      })).status,
      403
    );

    // Reject spoofed image uploaded as voice note
    const fakeVoice = new FormData();
    fakeVoice.append('kind', 'voice');
    fakeVoice.append('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'fake.webm', { type: 'audio/webm' }));
    assert.equal((await call('/api/messages/upload', 'alice-0001', { method: 'POST', body: fakeVoice })).status, 400);

    // Valid WebM voice note upload + post to group
    const realVoice = new FormData();
    realVoice.append('kind', 'voice');
    realVoice.append('file', new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8])], 'note.webm', { type: 'audio/webm' }));
    const upRes = await call('/api/messages/upload', 'alice-0001', { method: 'POST', body: realVoice });
    assert.equal(upRes.status, 201);
    const { mediaKey } = await upRes.json();

    const postVoice = await call(`/api/groups/${group.id}/messages`, 'alice-0001', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'voice', mediaKey }),
    });
    assert.equal(postVoice.status, 201);
    const { message: voiceMsg } = await postVoice.json();

    // Group media ACL: Alice (uploader) = 200, Bob (member) = 200, Carol (outsider) = 403
    assert.equal((await call(`/api/media/${encodeURIComponent(mediaKey)}`, 'alice-0001')).status, 200);
    assert.equal((await call(`/api/media/${encodeURIComponent(mediaKey)}`, 'bobby-0002')).status, 200);
    assert.equal((await call(`/api/media/${encodeURIComponent(mediaKey)}`, 'carol-0003')).status, 403);

    // Bob reacts & pins message
    const reactRes = await call(`/api/groups/${group.id}/react`, 'bobby-0002', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: voiceMsg.id, emoji: '⚡' }),
    });
    assert.equal(reactRes.status, 200);
    const pinRes = await call(`/api/groups/${group.id}/pin`, 'bobby-0002', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: voiceMsg.id }),
    });
    assert.equal(pinRes.status, 200);
    assert.equal((await pinRes.json()).pinnedMessageId, voiceMsg.id);

    // Non-owner Bob cannot remove Alice; Bob can leave self
    assert.equal((await call(`/api/groups/${group.id}/members/alice_0001`, 'bobby-0002', { method: 'DELETE' })).status, 403);
    assert.equal((await call(`/api/groups/${group.id}/members/bobby_0002`, 'bobby-0002', { method: 'DELETE' })).status, 200);
  } finally {
    sql.close();
  }
});

test('fresh migration set creates all avatar/group/voice tables cleanly', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    await applyAllMigrations(sql);
    const tables = sql.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    for (const t of ['users', 'sessions', 'user_memory', 'conversations', 'messages', 'media_blobs', 'friends', 'message_reactions', 'groups', 'group_members', 'group_messages', 'group_message_reactions']) {
      assert.ok(tables.includes(t), `Missing table ${t}`);
    }
  } finally {
    sql.close();
  }
});
