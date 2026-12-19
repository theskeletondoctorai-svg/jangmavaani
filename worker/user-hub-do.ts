import { DurableObject } from 'cloudflare:workers';

export type HubPresenceStatus = 'online' | 'in_room' | 'chess_match' | 'german_drill' | 'watch_party' | 'offline';

interface HubAttachment {
  seen?:number;
  userId: string;
  username: string;
  status: Exclude<HubPresenceStatus, 'offline'>;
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
      if (!meta?.userId || ws.readyState !== WebSocket.OPEN) continue;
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
    const active = list.find(item => item.meta.status !== 'online');
    return { online: true, status: active?.meta.status ?? 'online', roomCode: null };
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
        seen:Date.now(),
        status: 'online',
        roomCode: null,
      };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(meta);
      if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now()+90000);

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

      this.broadcastPresence(userId, username, this.summarizeUser(this.socketsByUser().get(userId)));

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/push-many' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        targetUserIds?: unknown;
        event?: unknown;
      } | null;
      if (!body || !Array.isArray(body.targetUserIds) || !body.event || typeof body.event !== 'object') {
        return Response.json({ delivered: 0 }, { status: 400 });
      }
      const serialized = JSON.stringify(body.event);
      const map = this.socketsByUser();
      let delivered = 0;
      const deliveredUserIds: string[] = [];
      const seen = new Set<string>();
      for (const rawId of body.targetUserIds.slice(0, 64)) {
        if (typeof rawId !== 'string' || seen.has(rawId)) continue;
        seen.add(rawId);
        const list = map.get(rawId) ?? [];
        let sentToUser = false;
        for (const item of list) {
          try {
            item.ws.send(serialized);
            delivered++;
            sentToUser = true;
          } catch {
            // Ignore closing sockets
          }
        }
        if (sentToUser) deliveredUserIds.push(rawId);
      }
      return Response.json({ delivered, deliveredUserIds });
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

    meta.seen=Date.now(); ws.serializeAttachment(meta);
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
      const status = data.status;
      if (status !== 'online' && status !== 'in_room' && status !== 'german_drill' && status !== 'chess_match' && status !== 'watch_party') return;
      const updated: HubAttachment = { ...meta, status, roomCode: null };
      ws.serializeAttachment(updated);
      this.broadcastPresence(updated.userId, updated.username, this.summarizeUser(this.socketsByUser().get(updated.userId)));
    }
  }

  async alarm() {
    const now=Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const meta=ws.deserializeAttachment() as HubAttachment | null;
      if (!meta?.seen || now-meta.seen > 150000) this.handleClose(ws);
    }
    if (this.socketsByUser().size) await this.ctx.storage.setAlarm(now+90000);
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
