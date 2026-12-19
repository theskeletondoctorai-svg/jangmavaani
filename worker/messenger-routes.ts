import {
  authenticateRequest,
  buildSessionCookie,
  canonicalConversationPair,
  detectAudioMagicBytes,
  detectImageMagicBytes,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  isAuthorizedMediaKeyFormat,
  MAX_AVATAR_UPLOAD_BYTES,
  MAX_DM_BODY_LENGTH,
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_VOICE_UPLOAD_BYTES,
  parseCookie,
  parseStoredMemoryRow,
  sanitizeUserMemoryPatch,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  USERNAME_RE,
  validateDisplayName,
  validatePassword,
  validateStatusText,
  validateUsername,
  verifyPassword,
  type UserRow,
} from './auth.ts';
import { handleGroupRoutes } from './group-routes.ts';
import type { RateCheckResult } from './rate-limit.ts';
import { boundedBody, readBoundedJson } from './security.ts';
import type { HubPresenceInfo } from './user-hub-do.ts';
import {
  base64UrlDecode,
  dispatchPushToUsers,
  isValidPushEndpoint,
  resolveVapidConfig,
} from './web-push.ts';

export interface MessengerEnv {
  DB: D1Database;
  USER_HUB_DO: DurableObjectNamespace;
  RATE_LIMITER: DurableObjectNamespace;
  ROOM_REGISTRY: DurableObjectNamespace;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_SUBJECT?: string;
}

const pushCooldown = new Map<string, number>();
function shouldSendMessagePush(key: string, windowMs = 20_000): boolean {
  const now = Date.now();
  const last = pushCooldown.get(key) ?? 0;
  if (now - last < windowMs) return false;
  pushCooldown.set(key, now);
  if (pushCooldown.size > 500) {
    for (const [k, t] of pushCooldown) {
      if (now - t > windowMs * 2) pushCooldown.delete(k);
    }
  }
  return true;
}

function schedulePush(
  ctx: ExecutionContext | undefined,
  promise: Promise<unknown>
): void {
  const safe = promise.catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(safe);
  }
}

const MEDIA_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const ORPHAN_UPLOAD_TTL_MS = 30 * 60 * 1000;
const ALLOWED_DM_REACTIONS = new Set(['👍', '❤️', '🔥', '😂', '⚡', '👏']);

type FriendStatus = 'none' | 'pending_out' | 'pending_in' | 'accepted';

function buildPairId(userA: string, userB: string): string {
  return `${userA}:${userB}`;
}

async function getFriendStatusMap(
  db: D1Database,
  myId: string,
  otherIds: string[]
): Promise<Map<string, FriendStatus>> {
  const map = new Map<string, FriendStatus>();
  if (otherIds.length === 0) return map;
  const rows = await db
    .prepare(
      `SELECT user_a, user_b, requester_id, status
       FROM friends
       WHERE user_a = ? OR user_b = ?`
    )
    .bind(myId, myId)
    .all<{ user_a: string; user_b: string; requester_id: string; status: string }>();
  const allowed = new Set(otherIds);
  for (const r of rows.results ?? []) {
    const other = r.user_a === myId ? r.user_b : r.user_a;
    if (!allowed.has(other)) continue;
    if (r.status === 'accepted') map.set(other, 'accepted');
    else map.set(other, r.requester_id === myId ? 'pending_out' : 'pending_in');
  }
  return map;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j]);
    }
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function cleanupExpiredMediaAndSessions(db: D1Database, now: number): Promise<void> {
  const expiredMediaBefore = now - MEDIA_RETENTION_MS;
  const orphanBefore = now - ORPHAN_UPLOAD_TTL_MS;
  await db.batch([
    db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).bind(now),
    db
      .prepare(
        `DELETE FROM media_blobs
         WHERE (
           created_at < ?
           AND media_key NOT IN (SELECT avatar_key FROM users WHERE avatar_key IS NOT NULL)
         ) OR (
           created_at < ?
           AND media_key NOT IN (SELECT media_key FROM messages WHERE media_key IS NOT NULL)
           AND media_key NOT IN (SELECT media_key FROM group_messages WHERE media_key IS NOT NULL)
           AND media_key NOT IN (SELECT avatar_key FROM users WHERE avatar_key IS NOT NULL)
         )`
      )
      .bind(expiredMediaBefore, orphanBefore),
  ]);
}

function getHubStub(env: MessengerEnv): DurableObjectStub {
  return env.USER_HUB_DO.get(env.USER_HUB_DO.idFromName('global-hub'));
}

async function fetchPresenceMap(
  env: MessengerEnv,
  userIds: string[]
): Promise<Record<string, HubPresenceInfo>> {
  if (userIds.length === 0) return {};
  try {
    const res = await getHubStub(env).fetch('https://hub/presence', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userIds }),
    });
    if (!res.ok) return {};
    const data = (await res.json()) as { presence?: Record<string, HubPresenceInfo> };
    return data.presence ?? {};
  } catch {
    return {};
  }
}

async function pushHubEvent(
  env: MessengerEnv,
  targetUserId: string,
  event: Record<string, unknown>
): Promise<number> {
  try {
    const res = await getHubStub(env).fetch('https://hub/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetUserId, event }),
    });
    if (!res.ok) return 0;
    const data = (await res.json().catch(() => ({}))) as { delivered?: number };
    return Number(data.delivered ?? 0);
  } catch {
    return 0;
  }
}

async function consumeRateLimit(
  env: MessengerEnv,
  key: string,
  limit: number
): Promise<RateCheckResult> {
  const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key));
  const res = await stub.fetch(`https://limiter/consume?limit=${limit}`, {
    method: 'POST',
  });
  return (await res.json()) as RateCheckResult;
}

async function createSessionForUser(
  env: MessengerEnv,
  userId: string,
  url: URL
): Promise<{ cookie: string; expiresAt: number }> {
  const token = generateSessionToken();
  const tokenHash = await hashSessionToken(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  )
    .bind(tokenHash, userId, expiresAt, now)
    .run();
  return {
    cookie: buildSessionCookie(token, url, Math.floor(SESSION_TTL_MS / 1000)),
    expiresAt,
  };
}

export async function handleMessengerAndAuthRoutes(
  request: Request,
  env: MessengerEnv,
  url: URL,
  clientIp: string,
  respond: (res: Response) => Response,
  ctx?: ExecutionContext
): Promise<Response | null> {
  // GET /api/push/public-key (public VAPID key so client & health checks get 200)
  if (url.pathname === '/api/push/public-key' && request.method === 'GET') {
    const cfg = resolveVapidConfig(env);
    return respond(
      Response.json(
        { enabled: Boolean(cfg), publicKey: cfg?.publicKey ?? null },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // POST /api/push/subscribe
  if (url.pathname === '/api/push/subscribe' && request.method === 'POST') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const parsed = await readBoundedJson<{
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
    }>(request, 2048);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const endpoint = parsed.data.endpoint;
    const p256dh = typeof parsed.data.keys?.p256dh === 'string' ? parsed.data.keys.p256dh.trim() : '';
    const auth = typeof parsed.data.keys?.auth === 'string' ? parsed.data.keys.auth.trim() : '';
    if (!isValidPushEndpoint(endpoint)) {
      return respond(Response.json({ error: 'Valid HTTPS push endpoint required.' }, { status: 400 }));
    }
    try {
      const pubBytes = base64UrlDecode(p256dh);
      const authBytes = base64UrlDecode(auth);
      if (pubBytes.byteLength !== 65 || authBytes.byteLength !== 16) {
        return respond(Response.json({ error: 'Invalid push encryption keys.' }, { status: 400 }));
      }
    } catch {
      return respond(Response.json({ error: 'Invalid push encryption keys.' }, { status: 400 }));
    }

    const ua = (request.headers.get('User-Agent') ?? '').slice(0, 180);
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         updated_at = excluded.updated_at`
    )
      .bind(endpoint, user.id, p256dh, auth, ua || null, now, now)
      .run();

    // Cap max 5 active devices per user (drop oldest beyond 5)
    await env.DB.prepare(
      `DELETE FROM push_subscriptions
       WHERE user_id = ? AND endpoint NOT IN (
         SELECT endpoint FROM push_subscriptions
         WHERE user_id = ?
         ORDER BY updated_at DESC
         LIMIT 5
       )`
    )
      .bind(user.id, user.id)
      .run();

    return respond(
      Response.json(
        { ok: true, enabled: Boolean(resolveVapidConfig(env)) },
        { status: 201, headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // POST /api/push/unsubscribe
  if (url.pathname === '/api/push/unsubscribe' && request.method === 'POST') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const parsed = await readBoundedJson<{ endpoint?: unknown }>(request, 1280);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const endpoint = typeof parsed.data.endpoint === 'string' ? parsed.data.endpoint.trim() : '';
    if (endpoint) {
      await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?`)
        .bind(endpoint, user.id)
        .run();
    } else {
      await env.DB.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?`).bind(user.id).run();
    }
    return respond(Response.json({ ok: true }));
  }

  // POST /api/auth/register
  if (url.pathname === '/api/auth/register' && request.method === 'POST') {
    const rate = await consumeRateLimit(env, `auth-reg:${clientIp}`, 12);
    if (rate.blocked) {
      return respond(
        Response.json(
          { error: `Too many sign-up attempts. Try again in ${rate.retryAfterSec}s.` },
          { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
        )
      );
    }

    const parsed = await readBoundedJson<{
      username?: unknown;
      displayName?: unknown;
      password?: unknown;
    }>(request, 2048);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }

    const uCheck = validateUsername(parsed.data.username);
    if (!uCheck.ok) {
      return respond(Response.json({ error: uCheck.error }, { status: 400 }));
    }
    const dCheck = validateDisplayName(parsed.data.displayName);
    if (!dCheck.ok) {
      return respond(Response.json({ error: dCheck.error }, { status: 400 }));
    }
    const pCheck = validatePassword(parsed.data.password);
    if (!pCheck.ok) {
      return respond(Response.json({ error: pCheck.error }, { status: 400 }));
    }

    const existing = await env.DB.prepare(`SELECT id FROM users WHERE username = ?`)
      .bind(uCheck.username)
      .first<{ id: string }>();
    if (existing) {
      return respond(
        Response.json({ error: `@${uCheck.username} is already taken.` }, { status: 409 })
      );
    }

    const userId = crypto.randomUUID();
    const now = Date.now();
    const { hashHex, saltHex } = await hashPassword(pCheck.password);

    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO users (id, username, display_name, password_hash, password_salt, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(userId, uCheck.username, dCheck.displayName, hashHex, saltHex, now),
        env.DB.prepare(
          `INSERT INTO user_memory (user_id, german_progress_json, chess_stats_json, preferences_json, updated_at)
           VALUES (?, '{}', '{}', '{}', ?)`
        ).bind(userId, now),
      ]);
    } catch {
      return respond(
        Response.json({ error: `@${uCheck.username} is already taken.` }, { status: 409 })
      );
    }

    const session = await createSessionForUser(env, userId, url);
    return respond(
      Response.json(
        {
          user: {
            id: userId,
            username: uCheck.username,
            displayName: dCheck.displayName,
            avatarKey: null,
            statusText: null,
            online: true,
          },
          memory: { german: {}, chess: {}, preferences: {} },
        },
        {
          status: 201,
          headers: {
            'Set-Cookie': session.cookie,
            'Cache-Control': 'no-store',
          },
        }
      )
    );
  }

  // POST /api/auth/login
  if (url.pathname === '/api/auth/login' && request.method === 'POST') {
    const limiter = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`auth-login:${clientIp}`));
    const preCheck = (await (await limiter.fetch('https://limiter/check')).json()) as RateCheckResult;
    if (preCheck.blocked) {
      return respond(
        Response.json(
          { error: `Too many failed logins. Try again in ${preCheck.retryAfterSec}s.` },
          { status: 429, headers: { 'Retry-After': String(preCheck.retryAfterSec) } }
        )
      );
    }

    const parsed = await readBoundedJson<{ username?: unknown; password?: unknown }>(request, 1024);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }

    const uCheck = validateUsername(parsed.data.username);
    const password = typeof parsed.data.password === 'string' ? parsed.data.password : '';
    if (!uCheck.ok || !password) {
      await limiter.fetch('https://limiter/fail', { method: 'POST' });
      return respond(Response.json({ error: 'Invalid username or password.' }, { status: 401 }));
    }

    const userRow = await env.DB.prepare(
      `SELECT id, username, display_name, password_hash, password_salt, avatar_key, status_text, created_at
       FROM users WHERE username = ?`
    )
      .bind(uCheck.username)
      .first<UserRow>();

    const valid = userRow
      ? await verifyPassword(password, userRow.password_hash, userRow.password_salt)
      : false;

    if (!userRow || !valid) {
      const fail = (await (
        await limiter.fetch('https://limiter/fail', { method: 'POST' })
      ).json()) as RateCheckResult;
      return respond(
        Response.json(
          {
            error: fail.blocked
              ? `Too many failed logins. Try again in ${fail.retryAfterSec}s.`
              : 'Invalid username or password.',
          },
          { status: fail.blocked ? 429 : 401 }
        )
      );
    }

    const memRow = await env.DB.prepare(
      `SELECT german_progress_json, chess_stats_json, preferences_json FROM user_memory WHERE user_id = ?`
    )
      .bind(userRow.id)
      .first<{
        german_progress_json: string;
        chess_stats_json: string;
        preferences_json: string;
      }>();

    const session = await createSessionForUser(env, userRow.id, url);
    return respond(
      Response.json(
        {
          user: {
            id: userRow.id,
            username: userRow.username,
            displayName: userRow.display_name,
            avatarKey: userRow.avatar_key ?? null,
            statusText: userRow.status_text ?? null,
            online: true,
          },
          memory: parseStoredMemoryRow(memRow),
        },
        {
          headers: {
            'Set-Cookie': session.cookie,
            'Cache-Control': 'no-store',
          },
        }
      )
    );
  }

  // POST /api/auth/logout
  if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
    const rawToken = parseCookie(request, SESSION_COOKIE_NAME);
    if (rawToken) {
      const tokenHash = await hashSessionToken(rawToken);
      await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
    }
    return respond(
      Response.json(
        { ok: true },
        {
          headers: {
            'Set-Cookie': buildSessionCookie('', url, 0),
            'Cache-Control': 'no-store',
          },
        }
      )
    );
  }

  // GET /api/me
  if (url.pathname === '/api/me' && request.method === 'GET') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(
        Response.json({ user: null, memory: null }, { headers: { 'Cache-Control': 'no-store' } })
      );
    }
    const memRow = await env.DB.prepare(
      `SELECT german_progress_json, chess_stats_json, preferences_json FROM user_memory WHERE user_id = ?`
    )
      .bind(user.id)
      .first<{
        german_progress_json: string;
        chess_stats_json: string;
        preferences_json: string;
      }>();
    const presenceMap = await fetchPresenceMap(env, [user.id]);
    return respond(
      Response.json(
        {
          user: {
            id: user.id,
            username: user.username,
            displayName: user.displayName,
            avatarKey: user.avatarKey,
            statusText: user.statusText,
            online: presenceMap[user.id]?.online ?? true,
          },
          memory: parseStoredMemoryRow(memRow),
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // PUT /api/me/profile (displayName, statusText, avatarKey)
  if (url.pathname === '/api/me/profile' && request.method === 'PUT') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const parsed = await readBoundedJson<{
      displayName?: unknown;
      statusText?: unknown;
      avatarKey?: unknown;
    }>(request, 1024);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }

    let nextDisplayName = user.displayName;
    if ('displayName' in parsed.data) {
      const d = validateDisplayName(parsed.data.displayName);
      if (!d.ok) return respond(Response.json({ error: d.error }, { status: 400 }));
      nextDisplayName = d.displayName;
    }

    let nextStatusText = user.statusText;
    if ('statusText' in parsed.data) {
      const s = validateStatusText(parsed.data.statusText);
      if (!s.ok) return respond(Response.json({ error: s.error }, { status: 400 }));
      nextStatusText = s.statusText;
    }

    let nextAvatarKey = user.avatarKey;
    if ('avatarKey' in parsed.data) {
      if (parsed.data.avatarKey === null || parsed.data.avatarKey === '') {
        nextAvatarKey = null;
      } else if (typeof parsed.data.avatarKey === 'string') {
        const key = parsed.data.avatarKey.trim();
        if (!isAuthorizedMediaKeyFormat(key) || !key.startsWith(`avatar/${user.id}/`)) {
          return respond(Response.json({ error: 'Invalid avatar reference.' }, { status: 403 }));
        }
        const blob = await env.DB.prepare(
          `SELECT media_key, mime_type FROM media_blobs WHERE media_key = ? AND uploader_id = ?`
        )
          .bind(key, user.id)
          .first<{ media_key: string; mime_type: string }>();
        if (!blob || !blob.mime_type.startsWith('image/')) {
          return respond(Response.json({ error: 'Uploaded avatar not found.' }, { status: 404 }));
        }
        nextAvatarKey = key;
      } else {
        return respond(Response.json({ error: 'Invalid avatar reference.' }, { status: 400 }));
      }
    }

    await env.DB.prepare(
      `UPDATE users SET display_name = ?, status_text = ?, avatar_key = ? WHERE id = ?`
    )
      .bind(nextDisplayName, nextStatusText, nextAvatarKey, user.id)
      .run();

    return respond(
      Response.json(
        {
          user: {
            id: user.id,
            username: user.username,
            displayName: nextDisplayName,
            avatarKey: nextAvatarKey,
            statusText: nextStatusText,
            online: true,
          },
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // PUT /api/me/memory
  if (url.pathname === '/api/me/memory' && request.method === 'PUT') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }

    const parsed = await readBoundedJson<unknown>(request, 49_152);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const patch = sanitizeUserMemoryPatch(parsed.data);
    if (!patch) {
      return respond(Response.json({ error: 'Invalid memory payload.' }, { status: 400 }));
    }

    const owner = (parsed.data as {owner?:unknown}).owner;
    if (owner !== undefined && owner !== user.id) return respond(Response.json({error:'Account changed.'},{status:409}));
    const row = await env.DB.prepare(
      `INSERT INTO user_memory (user_id,german_progress_json,chess_stats_json,preferences_json,updated_at)
       VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET
       german_progress_json=json_patch(german_progress_json,excluded.german_progress_json),
       chess_stats_json=json_patch(chess_stats_json,excluded.chess_stats_json),
       preferences_json=json_patch(preferences_json,excluded.preferences_json), updated_at=excluded.updated_at
       RETURNING german_progress_json,chess_stats_json,preferences_json`
    ).bind(user.id,JSON.stringify(patch.german ?? {}),JSON.stringify(patch.chess ?? {}),JSON.stringify(patch.preferences ?? {}),Date.now())
      .first<{german_progress_json:string;chess_stats_json:string;preferences_json:string}>();
    const merged = parseStoredMemoryRow(row);
    return respond(
      Response.json({ memory: merged }, { headers: { 'Cache-Control': 'no-store' } })
    );
  }

  // GET /api/users/search?q=
  if (url.pathname === '/api/users/search' && request.method === 'GET') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const q = (url.searchParams.get('q') ?? '').trim().replace(/^@+/, '').toLowerCase().slice(0, 20);
    if (!q || !/^[a-z0-9_]{1,20}$/.test(q)) {
      return respond(Response.json({ users: [] }, { headers: { 'Cache-Control': 'no-store' } }));
    }
    const rows = await env.DB.prepare(
      `SELECT id, username, display_name, avatar_key, status_text
       FROM users
       WHERE username LIKE ? AND id != ?
       ORDER BY username ASC
       LIMIT 10`
    )
      .bind(`${q}%`, user.id)
      .all<{ id: string; username: string; display_name: string; avatar_key: string | null; status_text: string | null }>();

    const results = rows.results ?? [];
    const ids = results.map((r) => r.id);
    const [presence, friendMap] = await Promise.all([
      fetchPresenceMap(env, ids),
      getFriendStatusMap(env.DB, user.id, ids),
    ]);
    return respond(
      Response.json(
        {
          users: results.map((r) => {
            const fStatus = friendMap.get(r.id) ?? 'none';
            return {
              id: r.id,
              username: r.username,
              displayName: r.display_name,
              avatarKey: r.avatar_key ?? null,
              statusText: r.status_text ?? null,
              online: presence[r.id]?.online ?? false,
              status: presence[r.id]?.status ?? 'offline',
              roomCode: fStatus === 'accepted' ? (presence[r.id]?.roomCode ?? null) : null,
              friendStatus: fStatus,
            };
          }),
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // GET /api/friends
  if (url.pathname === '/api/friends' && request.method === 'GET') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }

    const rows = await env.DB.prepare(
      `SELECT
         f.pair_id,
         f.requester_id,
         f.status,
         f.updated_at,
         u.id AS peer_id,
         u.username AS peer_username,
         u.display_name AS peer_display_name,
         u.avatar_key AS peer_avatar_key,
         u.status_text AS peer_status_text
       FROM friends f
       JOIN users u ON u.id = CASE WHEN f.user_a = ? THEN f.user_b ELSE f.user_a END
       WHERE f.user_a = ? OR f.user_b = ?
       ORDER BY f.updated_at DESC
       LIMIT 100`
    )
      .bind(user.id, user.id, user.id)
      .all<{
        pair_id: string;
        requester_id: string;
        status: string;
        updated_at: number;
        peer_id: string;
        peer_username: string;
        peer_display_name: string;
        peer_avatar_key: string | null;
        peer_status_text: string | null;
      }>();

    const list = rows.results ?? [];
    const presence = await fetchPresenceMap(
      env,
      list.map((r) => r.peer_id)
    );

    const friends = [];
    const incoming = [];
    const outgoing = [];
    for (const r of list) {
      const p = presence[r.peer_id];
      const profile = {
        id: r.peer_id,
        username: r.peer_username,
        displayName: r.peer_display_name,
        avatarKey: r.peer_avatar_key ?? null,
        statusText: r.peer_status_text ?? null,
        online: p?.online ?? false,
        status: p?.status ?? 'offline',
        roomCode: r.status === 'accepted' ? (p?.roomCode ?? null) : null,
      };
      if (r.status === 'accepted') {
        friends.push(profile);
      } else if (r.requester_id === user.id) {
        outgoing.push(profile);
      } else {
        incoming.push(profile);
      }
    }
    return respond(
      Response.json({ friends, incoming, outgoing }, { headers: { 'Cache-Control': 'no-store' } })
    );
  }

  // POST /api/friends/request
  if (url.pathname === '/api/friends/request' && request.method === 'POST') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const parsed = await readBoundedJson<{ username?: unknown }>(request, 512);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const uCheck = validateUsername(parsed.data.username);
    if (!uCheck.ok) {
      return respond(Response.json({ error: uCheck.error }, { status: 400 }));
    }
    const peer = await env.DB.prepare(
      `SELECT id, username, display_name FROM users WHERE username = ?`
    )
      .bind(uCheck.username)
      .first<{ id: string; username: string; display_name: string }>();
    if (!peer) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    if (peer.id === user.id) {
      return respond(Response.json({ error: 'Cannot add yourself.' }, { status: 400 }));
    }

    const [userA, userB] = canonicalConversationPair(user.id, peer.id);
    const pairId = buildPairId(userA, userB);
    const now = Date.now();
    const existing = await env.DB.prepare(
      `SELECT requester_id, status FROM friends WHERE pair_id = ?`
    )
      .bind(pairId)
      .first<{ requester_id: string; status: string }>();

    if (existing?.status === 'accepted') {
      return respond(Response.json({ status: 'accepted' }));
    }
    if (existing && existing.requester_id === peer.id) {
      await env.DB.prepare(`UPDATE friends SET status = 'accepted', updated_at = ? WHERE pair_id = ?`)
        .bind(now, pairId)
        .run();
      await pushHubEvent(env, peer.id, {
        type: 'friend:accepted',
        user: { id: user.id, username: user.username, displayName: user.displayName },
      });
      return respond(Response.json({ status: 'accepted' }));
    }
    if (!existing) {
      await env.DB.prepare(
        `INSERT INTO friends (pair_id, user_a, user_b, requester_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`
      )
        .bind(pairId, userA, userB, user.id, now, now)
        .run();
    }
    await pushHubEvent(env, peer.id, {
      type: 'friend:request',
      user: { id: user.id, username: user.username, displayName: user.displayName },
    });
    return respond(Response.json({ status: 'pending_out' }, { status: 201 }));
  }

  // POST /api/friends/respond
  if (url.pathname === '/api/friends/respond' && request.method === 'POST') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const parsed = await readBoundedJson<{ username?: unknown; accept?: unknown }>(request, 512);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const uCheck = validateUsername(parsed.data.username);
    if (!uCheck.ok) {
      return respond(Response.json({ error: uCheck.error }, { status: 400 }));
    }
    const peer = await env.DB.prepare(
      `SELECT id, username, display_name FROM users WHERE username = ?`
    )
      .bind(uCheck.username)
      .first<{ id: string; username: string; display_name: string }>();
    if (!peer) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    const [userA, userB] = canonicalConversationPair(user.id, peer.id);
    const pairId = buildPairId(userA, userB);
    const existing = await env.DB.prepare(
      `SELECT requester_id, status FROM friends WHERE pair_id = ?`
    )
      .bind(pairId)
      .first<{ requester_id: string; status: string }>();
    if (!existing || existing.status !== 'pending' || existing.requester_id !== peer.id) {
      return respond(Response.json({ error: 'Friend request not found.' }, { status: 404 }));
    }
    if (parsed.data.accept === true) {
      await env.DB.prepare(`UPDATE friends SET status = 'accepted', updated_at = ? WHERE pair_id = ?`)
        .bind(Date.now(), pairId)
        .run();
      await pushHubEvent(env, peer.id, {
        type: 'friend:accepted',
        user: { id: user.id, username: user.username, displayName: user.displayName },
      });
      return respond(Response.json({ status: 'accepted' }));
    }
    await env.DB.prepare(`DELETE FROM friends WHERE pair_id = ?`).bind(pairId).run();
    return respond(Response.json({ status: 'declined' }));
  }

  // DELETE /api/friends/:username
  const delFriendMatch = url.pathname.match(/^\/api\/friends\/([a-zA-Z0-9_@.-]+)$/);
  if (delFriendMatch && request.method === 'DELETE') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const targetUsername = decodeURIComponent(delFriendMatch[1]).trim().replace(/^@+/, '').toLowerCase();
    if (!USERNAME_RE.test(targetUsername)) {
      return respond(Response.json({ error: 'Invalid username.' }, { status: 400 }));
    }
    const peer = await env.DB.prepare(`SELECT id FROM users WHERE username = ?`)
      .bind(targetUsername)
      .first<{ id: string }>();
    if (!peer) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    const [userA, userB] = canonicalConversationPair(user.id, peer.id);
    await env.DB.prepare(`DELETE FROM friends WHERE pair_id = ?`).bind(buildPairId(userA, userB)).run();
    return respond(Response.json({ status: 'removed' }));
  }

  // GET /api/hub/ws
  if (url.pathname === '/api/hub/ws') {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return respond(new Response('Expected WebSocket upgrade', { status: 426 }));
    }
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const hubUrl = new URL(request.url);
    hubUrl.pathname = '/ws';
    hubUrl.searchParams.set('userId', user.id);
    hubUrl.searchParams.set('username', user.username);
    return getHubStub(env).fetch(new Request(hubUrl.toString(), request));
  }

  // POST /api/messages/upload
  if (url.pathname === '/api/messages/upload' && request.method === 'POST') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const rate = await consumeRateLimit(env, `upload:${user.id}`, 24);
    if (rate.blocked) {
      return respond(
        Response.json(
          { error: `Upload limit reached. Try again in ${rate.retryAfterSec}s.` },
          { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
        )
      );
    }

    const cl = Number(request.headers.get('Content-Length') ?? '0');
    if (cl > MAX_MEDIA_UPLOAD_BYTES + 32_768) {
      return respond(Response.json({ error: 'Image must be 300 KB or smaller.' }, { status: 413 }));
    }

    let formData: FormData;
    try {
      const body = await boundedBody(request, MAX_MEDIA_UPLOAD_BYTES + 32_768);
      if (!body) return respond(Response.json({ error: 'Image is too large.' }, { status: 413 }));
      formData = await new Response(body, { headers: request.headers }).formData();
    } catch {
      return respond(Response.json({ error: 'Invalid multipart upload.' }, { status: 400 }));
    }

    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof File)) {
      return respond(Response.json({ error: 'Missing media file.' }, { status: 400 }));
    }
    const rawKind = String(formData.get('kind') ?? 'image').trim().toLowerCase();
    const uploadKind: 'image' | 'voice' | 'avatar' =
      rawKind === 'voice' ? 'voice' : rawKind === 'avatar' ? 'avatar' : 'image';

    const maxBytes =
      uploadKind === 'avatar'
        ? MAX_AVATAR_UPLOAD_BYTES
        : uploadKind === 'voice'
          ? MAX_VOICE_UPLOAD_BYTES
          : MAX_MEDIA_UPLOAD_BYTES;

    if (fileEntry.size <= 0 || fileEntry.size > maxBytes) {
      return respond(
        Response.json(
          { error: `File must be between 1 byte and ${Math.round(maxBytes / 1024)} KB.` },
          { status: 413 }
        )
      );
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      return respond(
        Response.json({ error: `File must be ${Math.round(maxBytes / 1024)} KB or smaller.` }, { status: 413 })
      );
    }

    const detected =
      uploadKind === 'voice' ? detectAudioMagicBytes(bytes) : detectImageMagicBytes(bytes);
    if (!detected) {
      return respond(
        Response.json(
          {
            error:
              uploadKind === 'voice'
                ? 'Only WebM, OGG, or MP4 voice notes are allowed.'
                : 'Only PNG, JPEG, or WebP images are allowed.',
          },
          { status: 400 }
        )
      );
    }

    const now = Date.now();
    const prefix = uploadKind === 'avatar' ? 'avatar' : 'dm';
    const mediaKey = `${prefix}/${user.id}/${crypto.randomUUID()}.${detected.ext}`;
    const dataB64 = bytesToBase64(bytes);
    await env.DB.prepare(
      `INSERT INTO media_blobs (media_key, uploader_id, mime_type, size_bytes, data_b64, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(mediaKey, user.id, detected.mime, bytes.byteLength, dataB64, now)
      .run();
    if (uploadKind === 'avatar') {
      await env.DB.prepare(`UPDATE users SET avatar_key = ? WHERE id = ?`)
        .bind(mediaKey, user.id)
        .run();
    }
    void cleanupExpiredMediaAndSessions(env.DB, now).catch(() => {});
    return respond(
      Response.json(
        { mediaKey, mime: detected.mime, sizeBytes: bytes.byteLength },
        { status: 201, headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // GET /api/media/:key
  if (url.pathname.startsWith('/api/media/') && request.method === 'GET') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    let key = '';
    try {
      key = decodeURIComponent(url.pathname.slice('/api/media/'.length));
    } catch {
      return respond(Response.json({ error: 'Invalid media key.' }, { status: 400 }));
    }
    if (!isAuthorizedMediaKeyFormat(key)) {
      return respond(Response.json({ error: 'Not found.' }, { status: 404 }));
    }

    const blob = key.startsWith('avatar/')
      ? await env.DB.prepare(
          `SELECT mime_type, data_b64 FROM media_blobs AS media
           WHERE media.media_key = ? AND (media.uploader_id = ? OR EXISTS (
             SELECT 1 FROM users u WHERE u.avatar_key = media.media_key
           ))`
        )
          .bind(key, user.id)
          .first<{ mime_type: string; data_b64: string }>()
      : await env.DB.prepare(
          `SELECT mime_type, data_b64 FROM media_blobs AS media
           WHERE media.media_key = ? AND (media.uploader_id = ? OR EXISTS (
             SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
             WHERE m.media_key = media.media_key AND (c.user_a = ? OR c.user_b = ?)
           ) OR EXISTS (
             SELECT 1 FROM group_messages gm JOIN group_members gmem ON gmem.group_id = gm.group_id
             WHERE gm.media_key = media.media_key AND gmem.user_id = ?
           ))`
        )
          .bind(key, user.id, user.id, user.id, user.id)
          .first<{ mime_type: string; data_b64: string }>();
    if (!blob) return respond(Response.json({ error: 'Forbidden.' }, { status: 403 }));

    const rawBytes = base64ToBytes(blob.data_b64);
    const headers = new Headers();
    headers.set('Content-Type', blob.mime_type);
    headers.set('Content-Length', String(rawBytes.byteLength));
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    return respond(new Response(rawBytes, { status: 200, headers }));
  }

  // GET /api/messages/threads
  if (url.pathname === '/api/messages/threads' && request.method === 'GET') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }

    const rows = await env.DB.prepare(
      `SELECT
         c.id AS conv_id,
         c.last_message_at,
         u.id AS peer_id,
         u.username AS peer_username,
         u.display_name AS peer_display_name,
         u.avatar_key AS peer_avatar_key,
         u.status_text AS peer_status_text,
         (
           SELECT body FROM messages m1
           WHERE m1.conversation_id = c.id
           ORDER BY m1.created_at DESC LIMIT 1
         ) AS last_body,
         (
           SELECT kind FROM messages m2
           WHERE m2.conversation_id = c.id
           ORDER BY m2.created_at DESC LIMIT 1
         ) AS last_kind,
         (
           SELECT room_code FROM messages m3
           WHERE m3.conversation_id = c.id
           ORDER BY m3.created_at DESC LIMIT 1
         ) AS last_room_code,
         (
           SELECT COUNT(*) FROM messages m4
           WHERE m4.conversation_id = c.id AND m4.sender_id != ? AND m4.read_at IS NULL
         ) AS unread_count
       FROM conversations c
       JOIN users u ON u.id = CASE WHEN c.user_a = ? THEN c.user_b ELSE c.user_a END
       WHERE c.user_a = ? OR c.user_b = ?
       ORDER BY c.last_message_at DESC
       LIMIT 40`
    )
      .bind(user.id, user.id, user.id, user.id)
      .all<{
        conv_id: string;
        last_message_at: number;
        peer_id: string;
        peer_username: string;
        peer_display_name: string;
        peer_avatar_key: string | null;
        peer_status_text: string | null;
        last_body: string | null;
        last_kind: string | null;
        last_room_code: string | null;
        unread_count: number;
      }>();

    const list = rows.results ?? [];
    const presence = await fetchPresenceMap(
      env,
      list.map((r) => r.peer_id)
    );
    return respond(
      Response.json(
        {
          threads: list.map((r) => ({
            conversationId: r.conv_id,
            lastMessageAt: r.last_message_at,
            peer: {
              id: r.peer_id,
              username: r.peer_username,
              displayName: r.peer_display_name,
              avatarKey: r.peer_avatar_key ?? null,
              statusText: r.peer_status_text ?? null,
              online: presence[r.peer_id]?.online ?? false,
              status: presence[r.peer_id]?.status ?? 'offline',
            },
            lastKind: r.last_kind ?? 'text',
            lastPreview:
              r.last_kind === 'image'
                ? 'Sent a photo'
                : r.last_kind === 'voice'
                  ? 'Voice note'
                  : r.last_kind === 'room_invite'
                    ? `Invited to Room ${r.last_room_code ?? ''}`
                    : (r.last_body ?? '').slice(0, 80),
            unreadCount: Number(r.unread_count ?? 0),
          })),
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // GET / POST /api/messages/:username
  const dmMatch = url.pathname.match(/^\/api\/messages\/([a-zA-Z0-9_@.-]+)$/);
  if (dmMatch && dmMatch[1] !== 'threads' && dmMatch[1] !== 'upload') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const targetUsername = decodeURIComponent(dmMatch[1]).trim().replace(/^@+/, '').toLowerCase();
    if (!USERNAME_RE.test(targetUsername)) {
      return respond(Response.json({ error: 'Invalid username.' }, { status: 400 }));
    }

    const peer = await env.DB.prepare(
      `SELECT id, username, display_name, avatar_key, status_text FROM users WHERE username = ?`
    )
      .bind(targetUsername)
      .first<{
        id: string;
        username: string;
        display_name: string;
        avatar_key: string | null;
        status_text: string | null;
      }>();
    if (!peer) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    if (peer.id === user.id) {
      return respond(
        Response.json({ error: 'Cannot open a direct message thread with yourself.' }, { status: 400 })
      );
    }

    const [userA, userB] = canonicalConversationPair(user.id, peer.id);

    if (request.method === 'GET') {
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') ?? 50)));
      const beforeParam = Number(url.searchParams.get('before') ?? '0');
      const conv = await env.DB.prepare(
        `SELECT id FROM conversations WHERE user_a = ? AND user_b = ?`
      )
        .bind(userA, userB)
        .first<{ id: string }>();

      const presence = await fetchPresenceMap(env, [peer.id]);
      if (!conv) {
        return respond(
          Response.json(
            {
              peer: {
                id: peer.id,
                username: peer.username,
                displayName: peer.display_name,
                avatarKey: peer.avatar_key ?? null,
                statusText: peer.status_text ?? null,
                online: presence[peer.id]?.online ?? false,
                status: presence[peer.id]?.status ?? 'offline',
              },
              messages: [],
            },
            { headers: { 'Cache-Control': 'no-store' } }
          )
        );
      }

      const now = Date.now();
      await env.DB.prepare(
        `UPDATE messages SET read_at = ?
         WHERE conversation_id = ? AND sender_id = ? AND read_at IS NULL`
      )
        .bind(now, conv.id, peer.id)
        .run();

      const msgQuery =
        Number.isFinite(beforeParam) && beforeParam > 0
          ? env.DB.prepare(
              `SELECT m.id, m.sender_id, m.kind, m.body, m.media_key, m.room_code, m.created_at, m.read_at, m.reply_to_id,
                      rm.sender_id AS reply_sender_id, rm.kind AS reply_kind, rm.body AS reply_body
               FROM messages m
               LEFT JOIN messages rm ON rm.id = m.reply_to_id
               WHERE m.conversation_id = ? AND m.created_at < ?
               ORDER BY m.created_at DESC LIMIT ?`
            ).bind(conv.id, beforeParam, limit)
          : env.DB.prepare(
              `SELECT m.id, m.sender_id, m.kind, m.body, m.media_key, m.room_code, m.created_at, m.read_at, m.reply_to_id,
                      rm.sender_id AS reply_sender_id, rm.kind AS reply_kind, rm.body AS reply_body
               FROM messages m
               LEFT JOIN messages rm ON rm.id = m.reply_to_id
               WHERE m.conversation_id = ?
               ORDER BY m.created_at DESC LIMIT ?`
            ).bind(conv.id, limit);

      const res = await msgQuery.all<{
        id: string;
        sender_id: string;
        kind: string;
        body: string | null;
        media_key: string | null;
        room_code: string | null;
        created_at: number;
        read_at: number | null;
        reply_to_id: string | null;
        reply_sender_id: string | null;
        reply_kind: string | null;
        reply_body: string | null;
      }>();

      const msgRows = (res.results ?? []).reverse();
      const reactRows = await env.DB.prepare(
        `SELECT r.message_id, r.user_id, r.emoji
         FROM message_reactions r
         JOIN messages m ON m.id = r.message_id
         WHERE m.conversation_id = ?`
      )
        .bind(conv.id)
        .all<{ message_id: string; user_id: string; emoji: string }>();

      const reactByMsg = new Map<string, Map<string, { count: number; mine: boolean }>>();
      for (const rr of reactRows.results ?? []) {
        let emojiMap = reactByMsg.get(rr.message_id);
        if (!emojiMap) {
          emojiMap = new Map();
          reactByMsg.set(rr.message_id, emojiMap);
        }
        const prev = emojiMap.get(rr.emoji) ?? { count: 0, mine: false };
        emojiMap.set(rr.emoji, {
          count: prev.count + 1,
          mine: prev.mine || rr.user_id === user.id,
        });
      }

      const ordered = msgRows.map((m) => {
        const em = reactByMsg.get(m.id);
        const reactions = em
          ? Array.from(em.entries()).map(([emoji, info]) => ({ emoji, count: info.count, mine: info.mine }))
          : [];
        return {
          id: m.id,
          senderId: m.sender_id,
          senderUsername: m.sender_id === user.id ? user.username : peer.username,
          mine: m.sender_id === user.id,
          kind: m.kind,
          body: m.body,
          mediaKey: m.media_key,
          roomCode: m.room_code,
          replyTo: m.reply_to_id
            ? {
                id: m.reply_to_id,
                senderUsername: m.reply_sender_id === user.id ? user.username : peer.username,
                kind: m.reply_kind ?? 'text',
                body: (m.reply_body ?? (m.reply_kind === 'image' ? 'Photo' : '')).slice(0, 100),
              }
            : null,
          reactions,
          createdAt: m.created_at,
          readAt: m.read_at,
        };
      });

      return respond(
        Response.json(
          {
            peer: {
              id: peer.id,
              username: peer.username,
              displayName: peer.display_name,
              avatarKey: peer.avatar_key ?? null,
              statusText: peer.status_text ?? null,
              online: presence[peer.id]?.online ?? false,
              status: presence[peer.id]?.status ?? 'offline',
            },
            messages: ordered,
          },
          { headers: { 'Cache-Control': 'no-store' } }
        )
      );
    }

    if (request.method === 'POST') {
      const rate = await consumeRateLimit(env, `dm:${user.id}`, 45);
      if (rate.blocked) {
        return respond(
          Response.json(
            { error: `Messaging too quickly. Try again in ${rate.retryAfterSec}s.` },
            { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
          )
        );
      }

      const parsed = await readBoundedJson<{
        kind?: unknown;
        body?: unknown;
        chess?: unknown;
        mediaKey?: unknown;
        roomCode?: unknown;
        replyToId?: unknown;
      }>(request, 4096);
      if (!parsed.ok) {
        return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
      }

      const kind = parsed.data.kind;
      let bodyText: string | null = null;
      let mediaKey: string | null = null;
      let roomCode: string | null = null;

      if (kind === 'text') {
        const clean = typeof parsed.data.body === 'string' ? parsed.data.body.trim() : '';
        if (clean.length < 1 || clean.length > MAX_DM_BODY_LENGTH) {
          return respond(
            Response.json({ error: 'Message text must be 1–1000 characters.' }, { status: 400 })
          );
        }
        bodyText = clean;
      } else if (kind === 'image' || kind === 'voice') {
        const rawKey = typeof parsed.data.mediaKey === 'string' ? parsed.data.mediaKey.trim() : '';
        if (!isAuthorizedMediaKeyFormat(rawKey) || !rawKey.startsWith(`dm/${user.id}/`)) {
          return respond(Response.json({ error: 'Invalid or unauthorized media reference.' }, { status: 403 }));
        }
        const blobRow = await env.DB.prepare(
          `SELECT media_key, mime_type FROM media_blobs WHERE media_key = ? AND uploader_id = ?`
        )
          .bind(rawKey, user.id)
          .first<{ media_key: string; mime_type: string }>();
        if (!blobRow) {
          return respond(Response.json({ error: 'Uploaded media not found.' }, { status: 404 }));
        }
        if (kind === 'voice' && !blobRow.mime_type.startsWith('audio/')) {
          return respond(Response.json({ error: 'Voice message requires an audio upload.' }, { status: 400 }));
        }
        if (kind === 'image' && !blobRow.mime_type.startsWith('image/')) {
          return respond(Response.json({ error: 'Image message requires an image upload.' }, { status: 400 }));
        }
        mediaKey = rawKey;
        const caption = typeof parsed.data.body === 'string' ? parsed.data.body.trim().slice(0, 160) : '';
        bodyText = caption || null;
      } else if (kind === 'room_invite') {
        const rawCode = typeof parsed.data.roomCode === 'string' ? parsed.data.roomCode.trim() : '';
        if (!/^\d{4}$/.test(rawCode)) {
          return respond(Response.json({ error: 'Valid 4-digit room code is required.' }, { status: 400 }));
        }
        const regStub = env.ROOM_REGISTRY.get(env.ROOM_REGISTRY.idFromName('global-registry'));
        const verifyRes = await regStub.fetch('https://registry/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: rawCode }),
        });
        if (!verifyRes.ok) {
          return respond(Response.json({ error: `Room ${rawCode} is not active.` }, { status: 404 }));
        }
        roomCode = rawCode;
        bodyText = parsed.data.chess === true ? `Chess challenge · Room ${rawCode}` : `Join my Jangamavaani room ${rawCode}`;
      } else {
        return respond(Response.json({ error: 'Unsupported message kind.' }, { status: 400 }));
      }

      const now = Date.now();
      let conv = await env.DB.prepare(
        `SELECT id FROM conversations WHERE user_a = ? AND user_b = ?`
      )
        .bind(userA, userB)
        .first<{ id: string }>();

      const convId = conv?.id ?? crypto.randomUUID();
      const msgId = crypto.randomUUID();

      if (!conv) {
        await env.DB.prepare(
          `INSERT INTO conversations (id, user_a, user_b, last_message_at) VALUES (?, ?, ?, ?)`
        )
          .bind(convId, userA, userB, now)
          .run();
      } else {
        await env.DB.prepare(`UPDATE conversations SET last_message_at = ? WHERE id = ?`)
          .bind(now, convId)
          .run();
      }

      let replyTo: { id: string; senderUsername: string; kind: string; body: string } | null = null;
      const rawReplyId = typeof parsed.data.replyToId === 'string' ? parsed.data.replyToId.trim() : '';
      if (rawReplyId && conv) {
        const ref = await env.DB.prepare(
          `SELECT id, sender_id, kind, body FROM messages WHERE id = ? AND conversation_id = ?`
        )
          .bind(rawReplyId, conv.id)
          .first<{ id: string; sender_id: string; kind: string; body: string | null }>();
        if (ref) {
          replyTo = {
            id: ref.id,
            senderUsername: ref.sender_id === user.id ? user.username : peer.username,
            kind: ref.kind,
            body: (ref.body ?? (ref.kind === 'image' ? 'Photo' : '')).slice(0, 100),
          };
        }
      }

      await env.DB.prepare(
        `INSERT INTO messages (id, conversation_id, sender_id, kind, body, media_key, room_code, created_at, reply_to_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(msgId, convId, user.id, kind, bodyText, mediaKey, roomCode, now, replyTo?.id ?? null)
        .run();

      const outbound = {
        id: msgId,
        conversationId: convId,
        senderId: user.id,
        senderUsername: user.username,
        senderDisplayName: user.displayName,
        recipientUsername: peer.username,
        kind,
        body: bodyText,
        mediaKey,
        roomCode,
        replyTo,
        reactions: [] as Array<{ emoji: string; count: number; mine: boolean }>,
        createdAt: now,
        readAt: null,
      };

      const deliveredCount = await pushHubEvent(env, peer.id, {
        type: kind === 'room_invite' ? 'dm:invite' : 'dm:message',
        message: outbound,
      });

      if (kind === 'room_invite' && roomCode) {
        schedulePush(
          ctx,
          dispatchPushToUsers(env.DB, env, [peer.id], {
            title: `Squad Call · Room #${roomCode}`,
            body: `${user.displayName} invited you — tap to join`,
            url: `/?code=${roomCode}`,
            tag: `jv-invite-${roomCode}`,
          })
        );
      } else if (deliveredCount === 0 && shouldSendMessagePush(`dm:${convId}:${peer.id}`)) {
        const preview =
          kind === 'image' ? 'Sent a photo' : kind === 'voice' ? 'Sent a voice note' : (bodyText ?? '').slice(0, 90);
        schedulePush(
          ctx,
          dispatchPushToUsers(env.DB, env, [peer.id], {
            title: `@${user.username}`,
            body: preview || 'New message on Jangamavaani',
            url: '/?open=comms',
            tag: `jv-dm-${convId}`,
          })
        );
      }

      return respond(
        Response.json(
          { message: { ...outbound, mine: true } },
          { status: 201, headers: { 'Cache-Control': 'no-store' } }
        )
      );
    }
  }

  // POST /api/messages/:username/react
  const reactMatch = url.pathname.match(/^\/api\/messages\/([a-zA-Z0-9_@.-]+)\/react$/);
  if (reactMatch && request.method === 'POST') {
    const user = await authenticateRequest(request, env.DB);
    if (!user) {
      return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
    }
    const targetUsername = decodeURIComponent(reactMatch[1]).trim().replace(/^@+/, '').toLowerCase();
    if (!USERNAME_RE.test(targetUsername)) {
      return respond(Response.json({ error: 'Invalid username.' }, { status: 400 }));
    }
    const peer = await env.DB.prepare(`SELECT id, username FROM users WHERE username = ?`)
      .bind(targetUsername)
      .first<{ id: string; username: string }>();
    if (!peer) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    const parsed = await readBoundedJson<{ messageId?: unknown; emoji?: unknown }>(request, 512);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const messageId = typeof parsed.data.messageId === 'string' ? parsed.data.messageId.trim() : '';
    const emoji = typeof parsed.data.emoji === 'string' ? parsed.data.emoji.trim() : '';
    if (!messageId || (emoji !== '' && !ALLOWED_DM_REACTIONS.has(emoji))) {
      return respond(Response.json({ error: 'Invalid reaction.' }, { status: 400 }));
    }

    const [userA, userB] = canonicalConversationPair(user.id, peer.id);
    const conv = await env.DB.prepare(`SELECT id FROM conversations WHERE user_a = ? AND user_b = ?`)
      .bind(userA, userB)
      .first<{ id: string }>();
    if (!conv) {
      return respond(Response.json({ error: 'Conversation not found.' }, { status: 404 }));
    }
    const targetMsg = await env.DB.prepare(
      `SELECT id FROM messages WHERE id = ? AND conversation_id = ?`
    )
      .bind(messageId, conv.id)
      .first<{ id: string }>();
    if (!targetMsg) {
      return respond(Response.json({ error: 'Message not found.' }, { status: 404 }));
    }

    const existing = await env.DB.prepare(
      `SELECT emoji FROM message_reactions WHERE message_id = ? AND user_id = ?`
    )
      .bind(messageId, user.id)
      .first<{ emoji: string }>();

    if (!emoji || existing?.emoji === emoji) {
      await env.DB.prepare(`DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?`)
        .bind(messageId, user.id)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO message_reactions (message_id, user_id, emoji, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET
           emoji = excluded.emoji,
           updated_at = excluded.updated_at`
      )
        .bind(messageId, user.id, emoji, Date.now())
        .run();
    }

    const allReacts = await env.DB.prepare(
      `SELECT user_id, emoji FROM message_reactions WHERE message_id = ?`
    )
      .bind(messageId)
      .all<{ user_id: string; emoji: string }>();
    const counts = new Map<string, { my: boolean; peer: boolean; total: number }>();
    for (const r of allReacts.results ?? []) {
      const prev = counts.get(r.emoji) ?? { my: false, peer: false, total: 0 };
      counts.set(r.emoji, {
        my: prev.my || r.user_id === user.id,
        peer: prev.peer || r.user_id === peer.id,
        total: prev.total + 1,
      });
    }

    const myReactions = Array.from(counts.entries()).map(([em, c]) => ({
      emoji: em,
      count: c.total,
      mine: c.my,
    }));
    const peerReactions = Array.from(counts.entries()).map(([em, c]) => ({
      emoji: em,
      count: c.total,
      mine: c.peer,
    }));

    await pushHubEvent(env, peer.id, {
      type: 'dm:react',
      messageId,
      fromUsername: user.username,
      reactions: peerReactions,
    });

    return respond(Response.json({ reactions: myReactions }));
  }

  return handleGroupRoutes(request, env, url, respond, ctx);
}
