import { DurableObject } from 'cloudflare:workers';

export type HubPresenceStatus = 'online' | 'in_room' | 'offline';

interface HubAttachment {
  userId: string;
  username: string;
  status: 'online' | 'in_room';
  roomCode: string | null;
}

export interface HubPresenceInfo {
  online: boolean;
  status: HubPresenceStatus;
  roomCode: string | null;
}

/**
 * Global authenticated presence & real-time DM/invite delivery Durable Object.
 */
export class UserHubDO extends DurableObject {
  private socketsByUser(): Map<string, Array<{ ws: WebSocket; meta: HubAttachment }>> {
    const map = new Map<string, Array<{ ws: WebSocket; meta: HubAttachment }>>();
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as HubAttachment | null;
      if (!meta?.userId) continue;
      const list = map.get(meta.userId) ?? [];
      list.push({ ws, meta });
      map.set(meta.userId, list);
    }
    return map;
  }

  private broadcastPresence(userId: string, username: string, info: HubPresenceInfo): void {
    const payload = JSON.stringify({
      type: 'presence:update',
      userId,
      username,
      online: info.online,
      status: info.status,
      roomCode: info.roomCode,
    });
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as HubAttachment | null;
      if (!meta || meta.userId === userId) continue;
      try {
        ws.send(payload);
      } catch {
        // Ignore stale socket
      }
    }
  }

  private summarizeUser(
    list: Array<{ ws: WebSocket; meta: HubAttachment }> | undefined
  ): HubPresenceInfo {
    if (!list || list.length === 0) {
      return { online: false, status: 'offline', roomCode: null };
    }
    const inRoom = list.find((item) => item.meta.status === 'in_room');
    if (inRoom) {
      return { online: true, status: 'in_room', roomCode: inRoom.meta.roomCode };
    }
    return { online: true, status: 'online', roomCode: null };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const userId = (url.searchParams.get('userId') ?? '').trim().slice(0, 64);
      const username = (url.searchParams.get('username') ?? '').trim().slice(0, 20);
      if (!userId || !username) {
        return Response.json({ error: 'Missing authenticated user context.' }, { status: 400 });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const meta: HubAttachment = {
        userId,
        username,
        status: 'online',
        roomCode: null,
      };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(meta);

      try {
        server.send(
          JSON.stringify({
            type: 'hub:ready',
            userId,
            username,
            status: 'online',
          })
        );
      } catch {
        // Ignore
      }

      this.broadcastPresence(userId, username, {
        online: true,
        status: 'online',
        roomCode: null,
      });

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/push' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        targetUserId?: unknown;
        event?: unknown;
      } | null;
      if (!body || typeof body.targetUserId !== 'string' || !body.event || typeof body.event !== 'object') {
        return Response.json({ delivered: 0 }, { status: 400 });
      }
      const serialized = JSON.stringify(body.event);
      const list = this.socketsByUser().get(body.targetUserId) ?? [];
      let delivered = 0;
      for (const item of list) {
        try {
          item.ws.send(serialized);
          delivered++;
        } catch {
          // Ignore closing sockets
        }
      }
      return Response.json({ delivered });
    }

    if (url.pathname === '/presence' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { userIds?: unknown } | null;
      const userIds = Array.isArray(body?.userIds)
        ? body.userIds.filter((id): id is string => typeof id === 'string').slice(0, 100)
        : [];
      const map = this.socketsByUser();
      const presence: Record<string, HubPresenceInfo> = {};
      for (const id of userIds) {
        presence[id] = this.summarizeUser(map.get(id));
      }
      return Response.json({ presence });
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > 2048) return;
    const meta = ws.deserializeAttachment() as HubAttachment | null;
    if (!meta?.userId) return;

    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(message) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      data = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (data.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {
        // Ignore
      }
      return;
    }

    if (data.type === 'dm:typing' && typeof data.toUserId === 'string') {
      const targetId = data.toUserId.trim().slice(0, 64);
      if (!targetId || targetId === meta.userId) return;
      const payload = JSON.stringify({
        type: 'dm:typing',
        fromUserId: meta.userId,
        fromUsername: meta.username,
        active: data.active === true,
        ts: Date.now(),
      });
      const list = this.socketsByUser().get(targetId) ?? [];
      for (const item of list) {
        try {
          item.ws.send(payload);
        } catch {
          // Ignore stale socket
        }
      }
      return;
    }

    if (data.type === 'presence') {
      const nextStatus = data.status === 'in_room' ? 'in_room' : 'online';
      const rawCode = typeof data.roomCode === 'string' ? data.roomCode.trim() : '';
      const roomCode = nextStatus === 'in_room' && /^\d{4}$/.test(rawCode) ? rawCode : null;
      const updated: HubAttachment = {
        ...meta,
        status: roomCode ? 'in_room' : 'online',
        roomCode,
      };
      ws.serializeAttachment(updated);
      this.broadcastPresence(updated.userId, updated.username, {
        online: true,
        status: updated.status,
        roomCode: updated.roomCode,
      });
    }
  }

  private handleClose(ws: WebSocket): void {
    const meta = ws.deserializeAttachment() as HubAttachment | null;
    try {
      ws.close();
    } catch {
      // Ignore already closed
    }
    if (!meta?.userId) return;
    const remaining = (this.socketsByUser().get(meta.userId) ?? []).filter((item) => item.ws !== ws);
    const info = this.summarizeUser(remaining);
    this.broadcastPresence(meta.userId, meta.username, info);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleClose(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.handleClose(ws);
  }
}
