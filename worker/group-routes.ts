import {
  authenticateRequest,
  isAuthorizedMediaKeyFormat,
  MAX_DM_BODY_LENGTH,
  MAX_GROUP_MEMBERS,
  USERNAME_RE,
  validateGroupEmoji,
  validateGroupName,
  validateUsername,
} from './auth.ts';
import type { MessengerEnv } from './messenger-routes.ts';
import type { RateCheckResult } from './rate-limit.ts';
import { readBoundedJson } from './security.ts';
import type { HubPresenceInfo } from './user-hub-do.ts';
import { dispatchPushToUsers } from './web-push.ts';

const ALLOWED_GROUP_REACTIONS = new Set(['👍', '❤️', '🔥', '😂', '⚡', '👏']);
const groupPushCooldown = new Map<string, number>();

function allowGroupPush(key: string, windowMs = 20_000): boolean {
  const now = Date.now();
  const prev = groupPushCooldown.get(key) ?? 0;
  if (now - prev < windowMs) return false;
  groupPushCooldown.set(key, now);
  return true;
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

export async function pushHubEventMany(
  env: MessengerEnv,
  targetUserIds: string[],
  event: Record<string, unknown>
): Promise<string[]> {
  if (targetUserIds.length === 0) return [];
  try {
    const res = await getHubStub(env).fetch('https://hub/push-many', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetUserIds, event }),
    });
    if (!res.ok) return [];
    const data = (await res.json().catch(() => ({}))) as { deliveredUserIds?: string[] };
    return Array.isArray(data.deliveredUserIds) ? data.deliveredUserIds : [];
  } catch {
    return [];
  }
}

async function consumeRateLimit(
  env: MessengerEnv,
  key: string,
  limit: number
): Promise<RateCheckResult> {
  const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key));
  const res = await stub.fetch(`https://limiter/consume?limit=${limit}`, { method: 'POST' });
  return (await res.json()) as RateCheckResult;
}

function previewForKind(kind: string | null, body: string | null, roomCode: string | null): string {
  if (kind === 'image') return body ? `📷 ${body.slice(0, 60)}` : 'Sent a photo';
  if (kind === 'voice') return 'Voice note';
  if (kind === 'room_invite') return `Invited to Room ${roomCode ?? ''}`;
  return (body ?? '').slice(0, 80);
}

async function loadMembership(
  db: D1Database,
  groupId: string,
  userId: string
): Promise<{ role: 'owner' | 'member' } | null> {
  const row = await db
    .prepare(`SELECT role FROM group_members WHERE group_id = ? AND user_id = ?`)
    .bind(groupId, userId)
    .first<{ role: 'owner' | 'member' }>();
  return row ?? null;
}

async function loadGroupMemberIds(db: D1Database, groupId: string): Promise<string[]> {
  const res = await db
    .prepare(`SELECT user_id FROM group_members WHERE group_id = ?`)
    .bind(groupId)
    .all<{ user_id: string }>();
  return (res.results ?? []).map((r) => r.user_id);
}

export async function handleGroupRoutes(
  request: Request,
  env: MessengerEnv,
  url: URL,
  respond: (res: Response) => Response,
  ctx?: ExecutionContext
): Promise<Response | null> {
  if (url.pathname !== '/api/groups' && !url.pathname.startsWith('/api/groups/')) {
    return null;
  }

  const user = await authenticateRequest(request, env.DB);
  if (!user) {
    return respond(Response.json({ error: 'Sign in required.' }, { status: 401 }));
  }

  // GET /api/groups
  if (url.pathname === '/api/groups' && request.method === 'GET') {
    const rows = await env.DB.prepare(
      `SELECT
         g.id,
         g.name,
         g.emoji,
         g.creator_id,
         g.pinned_message_id,
         g.last_message_at,
         gm.role,
         gm.last_read_at,
         (SELECT COUNT(*) FROM group_members mcnt WHERE mcnt.group_id = g.id) AS member_count,
         (SELECT kind FROM group_messages lm1 WHERE lm1.group_id = g.id ORDER BY lm1.created_at DESC LIMIT 1) AS last_kind,
         (SELECT body FROM group_messages lm2 WHERE lm2.group_id = g.id ORDER BY lm2.created_at DESC LIMIT 1) AS last_body,
         (SELECT room_code FROM group_messages lm3 WHERE lm3.group_id = g.id ORDER BY lm3.created_at DESC LIMIT 1) AS last_room_code,
         (SELECT COUNT(*) FROM group_messages uc WHERE uc.group_id = g.id AND uc.sender_id != ? AND uc.created_at > gm.last_read_at) AS unread_count
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = ?
       ORDER BY g.last_message_at DESC
       LIMIT 30`
    )
      .bind(user.id, user.id)
      .all<{
        id: string;
        name: string;
        emoji: string;
        creator_id: string;
        pinned_message_id: string | null;
        last_message_at: number;
        role: 'owner' | 'member';
        last_read_at: number;
        member_count: number;
        last_kind: string | null;
        last_body: string | null;
        last_room_code: string | null;
        unread_count: number;
      }>();

    const groups = rows.results ?? [];
    return respond(
      Response.json(
        {
          groups: groups.map((g) => ({
            id: g.id,
            name: g.name,
            emoji: g.emoji,
            role: g.role,
            memberCount: Number(g.member_count ?? 1),
            pinnedMessageId: g.pinned_message_id,
            lastKind: g.last_kind ?? 'text',
            lastPreview: g.last_kind
              ? previewForKind(g.last_kind, g.last_body, g.last_room_code)
              : 'Squad ready — say hi!',
            lastMessageAt: Number(g.last_message_at ?? 0),
            unreadCount: Number(g.unread_count ?? 0),
          })),
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    );
  }

  // POST /api/groups
  if (url.pathname === '/api/groups' && request.method === 'POST') {
    const rate = await consumeRateLimit(env, `grp-create:${user.id}`, 12);
    if (rate.blocked) {
      return respond(
        Response.json(
          { error: `Too many squads created. Try again in ${rate.retryAfterSec}s.` },
          { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
        )
      );
    }

    const parsed = await readBoundedJson<{
      name?: unknown;
      emoji?: unknown;
      usernames?: unknown;
    }>(request, 2048);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }

    const nameCheck = validateGroupName(parsed.data.name);
    if (!nameCheck.ok) {
      return respond(Response.json({ error: nameCheck.error }, { status: 400 }));
    }
    const emoji = validateGroupEmoji(parsed.data.emoji);

    const rawList = Array.isArray(parsed.data.usernames) ? parsed.data.usernames : [];
    const cleanedNames = Array.from(
      new Set(
        rawList
          .map((u) => validateUsername(u))
          .filter((res): res is { ok: true; username: string } => res.ok)
          .map((res) => res.username)
          .filter((name) => name !== user.username)
      )
    ).slice(0, MAX_GROUP_MEMBERS - 1);

    if (cleanedNames.length === 0) {
      return respond(
        Response.json({ error: 'Pick at least one valid @username to form a squad.' }, { status: 400 })
      );
    }

    const placeholders = cleanedNames.map(() => '?').join(',');
    const foundRows = await env.DB.prepare(
      `SELECT id, username, display_name, avatar_key FROM users WHERE username IN (${placeholders})`
    )
      .bind(...cleanedNames)
      .all<{ id: string; username: string; display_name: string; avatar_key: string | null }>();

    const targets = (foundRows.results ?? []).slice(0, MAX_GROUP_MEMBERS - 1);
    if (targets.length === 0) {
      return respond(Response.json({ error: 'No matching @usernames found.' }, { status: 404 }));
    }

    const groupId = crypto.randomUUID();
    const now = Date.now();
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(
        `INSERT INTO groups (id, name, emoji, creator_id, pinned_message_id, last_message_at, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`
      ).bind(groupId, nameCheck.name, emoji, user.id, now, now),
      env.DB.prepare(
        `INSERT INTO group_members (group_id, user_id, role, joined_at, last_read_at)
         VALUES (?, ?, 'owner', ?, ?)`
      ).bind(groupId, user.id, now, now),
    ];
    for (const member of targets) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO group_members (group_id, user_id, role, joined_at, last_read_at)
           VALUES (?, ?, 'member', ?, 0)`
        ).bind(groupId, member.id, now)
      );
    }
    await env.DB.batch(stmts);

    const summary = {
      id: groupId,
      name: nameCheck.name,
      emoji,
      role: 'owner' as const,
      memberCount: 1 + targets.length,
      pinnedMessageId: null,
      lastKind: 'text',
      lastPreview: 'Squad ready — say hi!',
      lastMessageAt: now,
      unreadCount: 0,
    };

    await pushHubEventMany(
      env,
      targets.map((t) => t.id),
      { type: 'group:created', group: { ...summary, role: 'member' }, byUsername: user.username }
    );

    return respond(Response.json({ group: summary }, { status: 201, headers: { 'Cache-Control': 'no-store' } }));
  }

  // Match /api/groups/:id/...
  const msgMatch = url.pathname.match(/^\/api\/groups\/([a-zA-Z0-9-]{8,64})\/messages$/);
  if (msgMatch) {
    const groupId = msgMatch[1];
    const membership = await loadMembership(env.DB, groupId, user.id);
    if (!membership) {
      return respond(Response.json({ error: 'Not a member of this group.' }, { status: 403 }));
    }

    if (request.method === 'GET') {
      const groupRow = await env.DB.prepare(
        `SELECT id, name, emoji, creator_id, pinned_message_id, last_message_at FROM groups WHERE id = ?`
      )
        .bind(groupId)
        .first<{
          id: string;
          name: string;
          emoji: string;
          creator_id: string;
          pinned_message_id: string | null;
          last_message_at: number;
        }>();
      if (!groupRow) {
        return respond(Response.json({ error: 'Group not found.' }, { status: 404 }));
      }

      const now = Date.now();
      await env.DB.prepare(
        `UPDATE group_members SET last_read_at = ? WHERE group_id = ? AND user_id = ?`
      )
        .bind(now, groupId, user.id)
        .run();

      const memberRows = await env.DB.prepare(
        `SELECT gm.role, u.id, u.username, u.display_name, u.avatar_key, u.status_text
         FROM group_members gm
         JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = ?
         ORDER BY gm.joined_at ASC`
      )
        .bind(groupId)
        .all<{
          role: 'owner' | 'member';
          id: string;
          username: string;
          display_name: string;
          avatar_key: string | null;
          status_text: string | null;
        }>();

      const membersRaw = memberRows.results ?? [];
      const presence = await fetchPresenceMap(
        env,
        membersRaw.map((m) => m.id)
      );
      const userMap = new Map<
        string,
        { username: string; displayName: string; avatarKey: string | null }
      >();
      const members = membersRaw.map((m) => {
        userMap.set(m.id, {
          username: m.username,
          displayName: m.display_name,
          avatarKey: m.avatar_key,
        });
        return {
          id: m.id,
          username: m.username,
          displayName: m.display_name,
          avatarKey: m.avatar_key,
          statusText: m.status_text ?? null,
          role: m.role,
          online: presence[m.id]?.online ?? false,
          status: presence[m.id]?.status ?? 'offline',
        };
      });

      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') ?? 50)));
      const beforeParam = Number(url.searchParams.get('before') ?? '0');
      const msgQuery =
        Number.isFinite(beforeParam) && beforeParam > 0
          ? env.DB.prepare(
              `SELECT m.id, m.group_id, m.sender_id, m.kind, m.body, m.media_key, m.room_code, m.reply_to_id, m.created_at,
                      rm.sender_id AS reply_sender_id, rm.kind AS reply_kind, rm.body AS reply_body
               FROM group_messages m
               LEFT JOIN group_messages rm ON rm.id = m.reply_to_id
               WHERE m.group_id = ? AND m.created_at < ?
               ORDER BY m.created_at DESC LIMIT ?`
            ).bind(groupId, beforeParam, limit)
          : env.DB.prepare(
              `SELECT m.id, m.group_id, m.sender_id, m.kind, m.body, m.media_key, m.room_code, m.reply_to_id, m.created_at,
                      rm.sender_id AS reply_sender_id, rm.kind AS reply_kind, rm.body AS reply_body
               FROM group_messages m
               LEFT JOIN group_messages rm ON rm.id = m.reply_to_id
               WHERE m.group_id = ?
               ORDER BY m.created_at DESC LIMIT ?`
            ).bind(groupId, limit);

      const res = await msgQuery.all<{
        id: string;
        group_id: string;
        sender_id: string;
        kind: string;
        body: string | null;
        media_key: string | null;
        room_code: string | null;
        reply_to_id: string | null;
        created_at: number;
        reply_sender_id: string | null;
        reply_kind: string | null;
        reply_body: string | null;
      }>();

      const msgRows = (res.results ?? []).reverse();
      const reactRows = await env.DB.prepare(
        `SELECT r.message_id, r.user_id, r.emoji
         FROM group_message_reactions r
         JOIN group_messages m ON m.id = r.message_id
         WHERE m.group_id = ?`
      )
        .bind(groupId)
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

      let pinnedMessage: { id: string; senderUsername: string; kind: string; body: string } | null = null;
      if (groupRow.pinned_message_id) {
        const pinRow = await env.DB.prepare(
          `SELECT id, sender_id, kind, body, room_code FROM group_messages WHERE id = ? AND group_id = ?`
        )
          .bind(groupRow.pinned_message_id, groupId)
          .first<{ id: string; sender_id: string; kind: string; body: string | null; room_code: string | null }>();
        if (pinRow) {
          pinnedMessage = {
            id: pinRow.id,
            senderUsername: userMap.get(pinRow.sender_id)?.username ?? 'member',
            kind: pinRow.kind,
            body: previewForKind(pinRow.kind, pinRow.body, pinRow.room_code),
          };
        }
      }

      const messages = msgRows.map((m) => {
        const sender = userMap.get(m.sender_id);
        const replySender = m.reply_sender_id ? userMap.get(m.reply_sender_id) : undefined;
        const em = reactByMsg.get(m.id);
        return {
          id: m.id,
          groupId: m.group_id,
          senderId: m.sender_id,
          senderUsername: sender?.username ?? 'member',
          senderDisplayName: sender?.displayName ?? 'Member',
          senderAvatarKey: sender?.avatarKey ?? null,
          mine: m.sender_id === user.id,
          kind: m.kind,
          body: m.body,
          mediaKey: m.media_key,
          roomCode: m.room_code,
          replyTo: m.reply_to_id
            ? {
                id: m.reply_to_id,
                senderUsername: replySender?.username ?? 'member',
                kind: m.reply_kind ?? 'text',
                body: previewForKind(m.reply_kind, m.reply_body, null).slice(0, 100),
              }
            : null,
          reactions: em
            ? Array.from(em.entries()).map(([emoji, info]) => ({
                emoji,
                count: info.count,
                mine: info.mine,
              }))
            : [],
          createdAt: m.created_at,
        };
      });

      return respond(
        Response.json(
          {
            group: {
              id: groupRow.id,
              name: groupRow.name,
              emoji: groupRow.emoji,
              role: membership.role,
              memberCount: members.length,
              pinnedMessageId: groupRow.pinned_message_id,
              pinnedMessage,
              lastMessageAt: groupRow.last_message_at,
            },
            members,
            messages,
          },
          { headers: { 'Cache-Control': 'no-store' } }
        )
      );
    }

    if (request.method === 'POST') {
      const rate = await consumeRateLimit(env, `grp-msg:${user.id}`, 60);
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
        if (
          !isAuthorizedMediaKeyFormat(rawKey) ||
          (!rawKey.startsWith(`dm/${user.id}/`) && !rawKey.startsWith(`grp/${user.id}/`))
        ) {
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
        bodyText = `Squad Call · Room ${rawCode}`;
      } else {
        return respond(Response.json({ error: 'Unsupported message kind.' }, { status: 400 }));
      }

      let replyTo: { id: string; senderUsername: string; kind: string; body: string } | null = null;
      const rawReplyId = typeof parsed.data.replyToId === 'string' ? parsed.data.replyToId.trim() : '';
      if (rawReplyId) {
        const ref = await env.DB.prepare(
          `SELECT m.id, m.kind, m.body, u.username
           FROM group_messages m
           JOIN users u ON u.id = m.sender_id
           WHERE m.id = ? AND m.group_id = ?`
        )
          .bind(rawReplyId, groupId)
          .first<{ id: string; kind: string; body: string | null; username: string }>();
        if (ref) {
          replyTo = {
            id: ref.id,
            senderUsername: ref.username,
            kind: ref.kind,
            body: previewForKind(ref.kind, ref.body, null).slice(0, 100),
          };
        }
      }

      const now = Date.now();
      const msgId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO group_messages (id, group_id, sender_id, kind, body, media_key, room_code, reply_to_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(msgId, groupId, user.id, kind, bodyText, mediaKey, roomCode, replyTo?.id ?? null, now),
        env.DB.prepare(`UPDATE groups SET last_message_at = ? WHERE id = ?`).bind(now, groupId),
        env.DB.prepare(`UPDATE group_members SET last_read_at = ? WHERE group_id = ? AND user_id = ?`).bind(now, groupId, user.id),
      ]);

      const groupMeta = await env.DB.prepare(`SELECT name, emoji FROM groups WHERE id = ?`)
        .bind(groupId)
        .first<{ name: string; emoji: string }>();

      const outbound = {
        id: msgId,
        groupId,
        groupName: groupMeta?.name ?? 'Squad',
        groupEmoji: groupMeta?.emoji ?? '⚡',
        senderId: user.id,
        senderUsername: user.username,
        senderDisplayName: user.displayName,
        senderAvatarKey: user.avatarKey,
        kind,
        body: bodyText,
        mediaKey,
        roomCode,
        replyTo,
        reactions: [] as Array<{ emoji: string; count: number; mine: boolean }>,
        createdAt: now,
      };

      const memberIds = await loadGroupMemberIds(env.DB, groupId);
      const others = memberIds.filter((id) => id !== user.id);
      const deliveredUserIds = await pushHubEventMany(env, others, {
        type: kind === 'room_invite' ? 'group:invite' : 'group:message',
        groupId,
        message: outbound,
      });

      if (kind === 'room_invite' && roomCode) {
        const task = dispatchPushToUsers(env.DB, env, others, {
          title: `Squad Call · Room #${roomCode}`,
          body: `${user.displayName} invited ${groupMeta?.name ?? 'the squad'} — tap to join`,
          url: `/?code=${roomCode}`,
          tag: `jv-invite-${roomCode}`,
        }).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
      } else {
        const deliveredSet = new Set(deliveredUserIds);
        const offline = others.filter(
          (id) => !deliveredSet.has(id) && allowGroupPush(`grp:${groupId}:${id}`)
        );
        if (offline.length > 0) {
          const preview = previewForKind(kind, bodyText, roomCode);
          const task = dispatchPushToUsers(env.DB, env, offline, {
            title: `${groupMeta?.emoji ?? '⚡'} ${groupMeta?.name ?? 'Squad'}`,
            body: `@${user.username}: ${preview}`,
            url: '/?open=comms',
            tag: `jv-grp-${groupId}`,
          }).catch(() => {});
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
        }
      }

      return respond(
        Response.json({ message: { ...outbound, mine: true } }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
      );
    }
  }

  // POST /api/groups/:id/react
  const reactMatch = url.pathname.match(/^\/api\/groups\/([a-zA-Z0-9-]{8,64})\/react$/);
  if (reactMatch && request.method === 'POST') {
    const groupId = reactMatch[1];
    if (!(await loadMembership(env.DB, groupId, user.id))) {
      return respond(Response.json({ error: 'Not a member of this group.' }, { status: 403 }));
    }
    const parsed = await readBoundedJson<{ messageId?: unknown; emoji?: unknown }>(request, 512);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const messageId = typeof parsed.data.messageId === 'string' ? parsed.data.messageId.trim() : '';
    const emoji = typeof parsed.data.emoji === 'string' ? parsed.data.emoji.trim() : '';
    if (!messageId || (emoji !== '' && !ALLOWED_GROUP_REACTIONS.has(emoji))) {
      return respond(Response.json({ error: 'Invalid reaction.' }, { status: 400 }));
    }
    const targetMsg = await env.DB.prepare(
      `SELECT id FROM group_messages WHERE id = ? AND group_id = ?`
    )
      .bind(messageId, groupId)
      .first<{ id: string }>();
    if (!targetMsg) {
      return respond(Response.json({ error: 'Message not found.' }, { status: 404 }));
    }
    const existing = await env.DB.prepare(
      `SELECT emoji FROM group_message_reactions WHERE message_id = ? AND user_id = ?`
    )
      .bind(messageId, user.id)
      .first<{ emoji: string }>();
    if (!emoji || existing?.emoji === emoji) {
      await env.DB.prepare(`DELETE FROM group_message_reactions WHERE message_id = ? AND user_id = ?`)
        .bind(messageId, user.id)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO group_message_reactions (message_id, user_id, emoji, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET
           emoji = excluded.emoji,
           updated_at = excluded.updated_at`
      )
        .bind(messageId, user.id, emoji, Date.now())
        .run();
    }

    const allReacts = await env.DB.prepare(
      `SELECT user_id, emoji FROM group_message_reactions WHERE message_id = ?`
    )
      .bind(messageId)
      .all<{ user_id: string; emoji: string }>();
    const counts = new Map<string, { total: number; my: boolean }>();
    for (const r of allReacts.results ?? []) {
      const prev = counts.get(r.emoji) ?? { total: 0, my: false };
      counts.set(r.emoji, { total: prev.total + 1, my: prev.my || r.user_id === user.id });
    }
    const myReactions = Array.from(counts.entries()).map(([em, c]) => ({
      emoji: em,
      count: c.total,
      mine: c.my,
    }));
    const broadcastReactions = Array.from(counts.entries()).map(([em, c]) => ({
      emoji: em,
      count: c.total,
    }));
    const others = (await loadGroupMemberIds(env.DB, groupId)).filter((id) => id !== user.id);
    await pushHubEventMany(env, others, {
      type: 'group:reaction',
      groupId,
      messageId,
      byUsername: user.username,
      reactions: broadcastReactions,
    });
    return respond(Response.json({ reactions: myReactions }));
  }

  // POST /api/groups/:id/pin
  const pinMatch = url.pathname.match(/^\/api\/groups\/([a-zA-Z0-9-]{8,64})\/pin$/);
  if (pinMatch && request.method === 'POST') {
    const groupId = pinMatch[1];
    if (!(await loadMembership(env.DB, groupId, user.id))) {
      return respond(Response.json({ error: 'Not a member of this group.' }, { status: 403 }));
    }
    const parsed = await readBoundedJson<{ messageId?: unknown }>(request, 512);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const messageId =
      typeof parsed.data.messageId === 'string' && parsed.data.messageId.trim()
        ? parsed.data.messageId.trim()
        : null;

    let pinnedMessage: { id: string; senderUsername: string; kind: string; body: string } | null = null;
    if (messageId) {
      const ref = await env.DB.prepare(
        `SELECT m.id, m.kind, m.body, m.room_code, u.username
         FROM group_messages m JOIN users u ON u.id = m.sender_id
         WHERE m.id = ? AND m.group_id = ?`
      )
        .bind(messageId, groupId)
        .first<{ id: string; kind: string; body: string | null; room_code: string | null; username: string }>();
      if (!ref) {
        return respond(Response.json({ error: 'Message not found in this group.' }, { status: 404 }));
      }
      pinnedMessage = {
        id: ref.id,
        senderUsername: ref.username,
        kind: ref.kind,
        body: previewForKind(ref.kind, ref.body, ref.room_code),
      };
    }

    await env.DB.prepare(`UPDATE groups SET pinned_message_id = ? WHERE id = ?`)
      .bind(messageId, groupId)
      .run();

    const others = (await loadGroupMemberIds(env.DB, groupId)).filter((id) => id !== user.id);
    await pushHubEventMany(env, others, {
      type: 'group:pin',
      groupId,
      pinnedMessageId: messageId,
      pinnedMessage,
    });
    return respond(Response.json({ pinnedMessageId: messageId, pinnedMessage }));
  }

  // POST /api/groups/:id/typing
  const typingMatch = url.pathname.match(/^\/api\/groups\/([a-zA-Z0-9-]{8,64})\/typing$/);
  if (typingMatch && request.method === 'POST') {
    const groupId = typingMatch[1];
    if (!(await loadMembership(env.DB, groupId, user.id))) {
      return respond(Response.json({ error: 'Not a member of this group.' }, { status: 403 }));
    }
    const rate = await consumeRateLimit(env, `grp-typ:${user.id}`, 60);
    if (rate.blocked) {
      return respond(Response.json({ ok: true }));
    }
    const parsed = await readBoundedJson<{ active?: unknown }>(request, 256);
    const active = parsed.ok && parsed.data.active === true;
    const others = (await loadGroupMemberIds(env.DB, groupId)).filter((id) => id !== user.id);
    await pushHubEventMany(env, others, {
      type: 'typing',
      scope: 'group',
      groupId,
      fromUserId: user.id,
      fromUsername: user.username,
      active,
      ts: Date.now(),
    });
    return respond(Response.json({ ok: true }));
  }

  // POST /api/groups/:id/members
  const addMemberMatch = url.pathname.match(/^\/api\/groups\/([a-zA-Z0-9-]{8,64})\/members$/);
  if (addMemberMatch && request.method === 'POST') {
    const groupId = addMemberMatch[1];
    if (!(await loadMembership(env.DB, groupId, user.id))) {
      return respond(Response.json({ error: 'Not a member of this group.' }, { status: 403 }));
    }
    const parsed = await readBoundedJson<{ username?: unknown }>(request, 512);
    if (!parsed.ok) {
      return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
    }
    const uCheck = validateUsername(parsed.data.username);
    if (!uCheck.ok) {
      return respond(Response.json({ error: uCheck.error }, { status: 400 }));
    }
    const target = await env.DB.prepare(
      `SELECT id, username, display_name, avatar_key, status_text FROM users WHERE username = ?`
    )
      .bind(uCheck.username)
      .first<{
        id: string;
        username: string;
        display_name: string;
        avatar_key: string | null;
        status_text: string | null;
      }>();
    if (!target) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    const existing = await loadMembership(env.DB, groupId, target.id);
    if (existing) {
      return respond(Response.json({ status: 'already_member' }));
    }
    const countRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM group_members WHERE group_id = ?`
    )
      .bind(groupId)
      .first<{ cnt: number }>();
    if (Number(countRow?.cnt ?? 0) >= MAX_GROUP_MEMBERS) {
      return respond(Response.json({ error: 'This squad is currently full.' }, { status: 400 }));
    }
    await env.DB.prepare(
      `INSERT INTO group_members (group_id, user_id, role, joined_at, last_read_at)
       VALUES (?, ?, 'member', ?, 0)`
    )
      .bind(groupId, target.id, Date.now())
      .run();
    await pushHubEventMany(env, [target.id], {
      type: 'group:created',
      groupId,
      byUsername: user.username,
    });
    return respond(
      Response.json(
        {
          member: {
            id: target.id,
            username: target.username,
            displayName: target.display_name,
            avatarKey: target.avatar_key,
            statusText: target.status_text ?? null,
            role: 'member',
          },
        },
        { status: 201 }
      )
    );
  }

  // DELETE /api/groups/:id/members/:username
  const delMemberMatch = url.pathname.match(
    /^\/api\/groups\/([a-zA-Z0-9-]{8,64})\/members\/([a-zA-Z0-9_@.-]+)$/
  );
  if (delMemberMatch && request.method === 'DELETE') {
    const groupId = delMemberMatch[1];
    const membership = await loadMembership(env.DB, groupId, user.id);
    if (!membership) {
      return respond(Response.json({ error: 'Not a member of this group.' }, { status: 403 }));
    }
    const targetUsername = decodeURIComponent(delMemberMatch[2]).trim().replace(/^@+/, '').toLowerCase();
    if (!USERNAME_RE.test(targetUsername)) {
      return respond(Response.json({ error: 'Invalid username.' }, { status: 400 }));
    }
    const target = await env.DB.prepare(`SELECT id, username FROM users WHERE username = ?`)
      .bind(targetUsername)
      .first<{ id: string; username: string }>();
    if (!target) {
      return respond(Response.json({ error: 'User not found.' }, { status: 404 }));
    }
    if (target.id !== user.id && membership.role !== 'owner') {
      return respond(Response.json({ error: 'Only the squad owner can remove others.' }, { status: 403 }));
    }
    await env.DB.prepare(`DELETE FROM group_members WHERE group_id = ? AND user_id = ?`)
      .bind(groupId, target.id)
      .run();

    const remaining = await env.DB.prepare(
      `SELECT user_id, role FROM group_members WHERE group_id = ? ORDER BY joined_at ASC`
    )
      .bind(groupId)
      .all<{ user_id: string; role: string }>();
    const remList = remaining.results ?? [];
    if (remList.length === 0) {
      await env.DB.prepare(`DELETE FROM groups WHERE id = ?`).bind(groupId).run();
    } else if (!remList.some((m) => m.role === 'owner')) {
      await env.DB.prepare(
        `UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?`
      )
        .bind(groupId, remList[0].user_id)
        .run();
    }
    return respond(Response.json({ status: 'removed', deletedGroup: remList.length === 0 }));
  }

  return null;
}
