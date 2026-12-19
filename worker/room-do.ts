import { emptyStage, updateStage, type StageState } from './stage-protocol';
import { DurableObject } from 'cloudflare:workers';
import {
  applyDjAction,
  awardRoomPoints,
  createInitialDjState,
  createInitialScoreboard,
  djSkipThreshold,
  rankedScoreboardList,
  scoreImpostorReveal,
  type DjQueueState,
  type RoomScoreboardState,
} from './dj-scoreboard-protocol';
import {
  applyChessPacket,
  applyImpostorAction,
  buildDrawGuessClientView,
  buildImpostorClientView,
  checkDrawGuess,
  createDrawGuessRound,
  createImpostorRound,
  createInitialChessRoomState,
  MAX_ROOM_CHAT_HISTORY,
  MAX_ROOM_PEERS,
  MAX_THERMAL_PAYLOAD_BYTES,
  MAX_THERMAL_WALL_STRIPS,
  ROOM_IDLE_TTL_MS,
  sanitizeDeutschRelay,
  sanitizeRoomChatPacket,
  sanitizeThermalPacket,
  sanitizeWatchPacket,
  vacateChessSeat,
  type ChessRoomState,
  type DrawGuessState,
  type ImpostorRoundState,
  type RoomChatRecord,
  type ThermalStrip,
  type WatchSyncRecord,
} from './room-protocol';

export {
  MAX_ROOM_CHAT_HISTORY,
  MAX_ROOM_PEERS,
  ROOM_IDLE_TTL_MS,
  sanitizeDeutschRelay,
  sanitizeRoomChatPacket,
  sanitizeThermalPacket,
  sanitizeWatchPacket,
};

const TRIVIAL_CODES = new Set([
  '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
  '0123', '1234', '2345', '3456', '4567', '5678', '6789',
  '9876', '8765', '7654', '6543', '5432', '4321', '3210',
  '1212', '2121', '1010', '2020', '2024', '2025', '2026', '1000', '6969', '4200',
]);

export function isTrivialCode(code: string): boolean {
  if (!/^\d{4}$/.test(code)) return true;
  if (TRIVIAL_CODES.has(code)) return true;
  if (code[0] === code[1] && code[1] === code[2] && code[2] === code[3]) return true;
  if (code[0] === code[2] && code[1] === code[3]) return true;
  if (code[0] === code[1] && code[2] === code[3]) return true;
  return false;
}

function randomFourDigitCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(1000 + (buf[0] % 9000));
}

type RoomRow = Record<string, SqlStorageValue> & {
  code: string;
  token: string;
  created_at: number;
  expires_at: number;
  peer_count: number;
};

/**
 * Global registry Durable Object for collision-safe 4-digit room allocation and 15-min idle TTL cleanup.
 */
export class RoomRegistryDO extends DurableObject {
  private initialized = false;

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        peer_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_rooms_expires ON rooms(expires_at);
    `);
    this.initialized = true;
  }

  private pruneExpired(now: number): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      `DELETE FROM rooms WHERE expires_at <= ? AND peer_count <= 0`,
      now
    );
    // Also clean hard-abandoned rooms older than 12 hours even if peer_count drifted
    this.ctx.storage.sql.exec(
      `DELETE FROM rooms WHERE expires_at <= ?`,
      now - 12 * 60 * 60 * 1000
    );
  }

  private async scheduleCleanup(): Promise<void> {
    const row = this.ctx.storage.sql
      .exec<{ next_exp: number | null }>(`SELECT MIN(expires_at) AS next_exp FROM rooms`)
      .one();
    if (row?.next_exp) {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 5000, row.next_exp + 1000));
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const now = Date.now();
    this.pruneExpired(now);

    if (url.pathname === '/allocate' && request.method === 'POST') {
      let chosen: string | null = null;
      for (let attempt = 0; attempt < 96; attempt++) {
        const candidate = randomFourDigitCode();
        if (isTrivialCode(candidate)) continue;
        const existing = this.ctx.storage.sql
          .exec<{ code: string }>(`SELECT code FROM rooms WHERE code = ?`, candidate)
          .toArray();
        if (existing.length === 0) {
          chosen = candidate;
          break;
        }
      }
      if (!chosen) {
        return Response.json({ error: 'All room slots busy. Try again shortly.' }, { status: 503 });
      }

      const token = crypto.randomUUID();
      const expiresAt = now + ROOM_IDLE_TTL_MS;
      this.ctx.storage.sql.exec(
        `INSERT INTO rooms (code, token, created_at, expires_at, peer_count) VALUES (?, ?, ?, ?, 0)`,
        chosen,
        token,
        now,
        expiresAt
      );
      await this.scheduleCleanup();

      return Response.json({
        code: chosen,
        token,
        expiresAt,
        ttlSeconds: Math.floor(ROOM_IDLE_TTL_MS / 1000),
      });
    }

    if (url.pathname === '/status' && request.method === 'GET') {
      const code = String(url.searchParams.get('code') ?? '').trim();
      if (!/^\d{4}$/.test(code)) {
        return Response.json({ active: false });
      }
      const rows = this.ctx.storage.sql
        .exec<{ code: string }>(`SELECT code FROM rooms WHERE code = ?`, code)
        .toArray();
      return Response.json({ active: rows.length > 0 });
    }

    if (url.pathname === '/verify' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { code?: string };
      const code = String(body.code ?? '').trim();
      if (!/^\d{4}$/.test(code)) {
        return Response.json({ ok: false, reason: 'invalid_format' }, { status: 400 });
      }
      const rows = this.ctx.storage.sql
        .exec<RoomRow>(`SELECT code, token, created_at, expires_at, peer_count FROM rooms WHERE code = ?`, code)
        .toArray();
      if (rows.length === 0) {
        return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
      }
      const room = rows[0];
      if (room.peer_count >= MAX_ROOM_PEERS) {
        return Response.json({ ok: false, reason: 'full' }, { status: 409 });
      }
      const expiresAt = now + ROOM_IDLE_TTL_MS;
      this.ctx.storage.sql.exec(
        `UPDATE rooms SET expires_at = ? WHERE code = ?`,
        expiresAt,
        code
      );
      await this.scheduleCleanup();
      return Response.json({
        ok: true,
        code: room.code,
        token: room.token,
        expiresAt,
        peerCount: room.peer_count,
      });
    }

    if (url.pathname === '/heartbeat' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        code?: string;
        token?: string;
        peerCount?: number;
      };
      const code = String(body.code ?? '');
      const token = String(body.token ?? '');
      const peerCount = Math.max(0, Math.min(MAX_ROOM_PEERS, Number(body.peerCount ?? 0)));
      const expiresAt = now + ROOM_IDLE_TTL_MS;
      this.ctx.storage.sql.exec(
        `UPDATE rooms SET peer_count = ?, expires_at = ? WHERE code = ? AND token = ?`,
        peerCount,
        expiresAt,
        code,
        token
      );
      await this.scheduleCleanup();
      return Response.json({ ok: true, expiresAt });
    }

    return new Response('Not found', { status: 404 });
  }

  async alarm(): Promise<void> {
    this.pruneExpired(Date.now());
    await this.scheduleCleanup();
  }
}

interface PeerAttachment {
  peerId: string;
  slot: number;
  name: string;
  code: string;
  token: string;
}

export interface RoomEnv {
  ROOM_REGISTRY: DurableObjectNamespace;
}

/**
 * Per-room Durable Object managing WebSocket signaling, slot assignment (1..10), and presence.
 */
export class RoomSessionDO extends DurableObject<RoomEnv> {
  private stage = emptyStage();
  private stageRates = new Map<string, { window: number; count: number }>();
  private chatRates = new Map<string, { window: number; count: number }>();
  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.stage = await ctx.storage.get<StageState>('stage') ?? emptyStage();
      this.chessState = await ctx.storage.get<ChessRoomState>('chess') ?? createInitialChessRoomState();
      this.chatHistory = await ctx.storage.get<RoomChatRecord[]>('chat') ?? [];
      this.watchState = await ctx.storage.get<WatchSyncRecord>('watch') ?? null;
      this.djState = await ctx.storage.get<DjQueueState>('dj') ?? createInitialDjState();
      this.scoreboard = await ctx.storage.get<RoomScoreboardState>('scoreboard') ?? createInitialScoreboard();
    });
  }
  private thermalWall: ThermalStrip[] = [];
  private chatHistory: RoomChatRecord[] = [];
  private watchState: WatchSyncRecord | null = null;
  private djState: DjQueueState = createInitialDjState();
  private scoreboard: RoomScoreboardState = createInitialScoreboard();
  private scoredImpostorRoundId = '';
  private scoredChessRoundKey = '';
  private triviaAnswerKey = new Map<string, { fastestClaimed: boolean; correctMap: Map<string, number> }>();
  private chessState: ChessRoomState = createInitialChessRoomState();
  private impostorState: ImpostorRoundState | null = null;
  private drawGuessState: DrawGuessState | null = null;

  private broadcastScoreboard(): void {
    const packet = JSON.stringify({
      type: 'scoreboard:state',
      scoreboard: this.scoreboard,
      ranked: rankedScoreboardList(this.scoreboard),
    });
    for (const p of this.getPeers()) {
      try {
        p.ws.send(packet);
      } catch {}
    }
  }

  private broadcastDjState(advanced = false): void {
    const peers = this.getPeers();
    const packet = JSON.stringify({
      type: 'dj:state',
      dj: this.djState,
      skipThreshold: djSkipThreshold(peers.length),
      advanced,
    });
    for (const p of peers) {
      try {
        p.ws.send(packet);
      } catch {}
    }
  }

  private sendImpostorViews(): void {
    if (!this.impostorState) return;
    for (const p of this.getPeers()) {
      try {
        p.ws.send(
          JSON.stringify({
            type: 'activity:impostor-state',
            state: buildImpostorClientView(this.impostorState, p.meta.peerId),
          })
        );
      } catch {
        // Ignore stale socket
      }
    }
  }

  private sendDrawGuessViews(): void {
    if (!this.drawGuessState) return;
    for (const p of this.getPeers()) {
      try {
        p.ws.send(
          JSON.stringify({
            type: 'activity:drawguess-state',
            state: buildDrawGuessClientView(this.drawGuessState, p.meta.peerId),
          })
        );
      } catch {
        // Ignore stale socket
      }
    }
  }

  private getPeers(): Array<{ ws: WebSocket; meta: PeerAttachment }> {
    const out: Array<{ ws: WebSocket; meta: PeerAttachment }> = [];
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as PeerAttachment | null;
      if (meta) out.push({ ws, meta });
    }
    return out;
  }

  private async syncRegistry(code: string, token: string, peerCount: number): Promise<void> {
    try {
      const stub = this.env.ROOM_REGISTRY.get(this.env.ROOM_REGISTRY.idFromName('global-registry'));
      await stub.fetch('https://registry/heartbeat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, token, peerCount }),
      });
    } catch {
      // Best-effort heartbeat
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const code = url.searchParams.get('code') ?? '';
    const token = url.searchParams.get('token') ?? '';
    const rawName = (url.searchParams.get('name') ?? 'Friend').trim().slice(0, 24) || 'Friend';

    const peers = this.getPeers();
    if (peers.length >= MAX_ROOM_PEERS) {
      return Response.json({ error: 'Room is currently full.' }, { status: 409 });
    }

    const usedSlots = new Set(peers.map((p) => p.meta.slot));
    let slot = 1;
    while (usedSlots.has(slot) && slot <= MAX_ROOM_PEERS) slot++;
    if (slot > MAX_ROOM_PEERS) {
      return Response.json({ error: 'Room is currently full.' }, { status: 409 });
    }

    const peerId = `p${slot}-${crypto.randomUUID().slice(0, 8)}`;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const meta: PeerAttachment = { peerId, slot, name: rawName, code, token };
    await this.ctx.storage.deleteAlarm();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(meta);

    // Send current peers & ephemeral thermal wall snapshot to newcomer
    server.send(
      JSON.stringify({
        type: 'welcome',
        peerId,
        slot,
        code,
        peers: peers.map((p) => ({
          peerId: p.meta.peerId,
          slot: p.meta.slot,
          name: p.meta.name,
        })),
        stage: this.stage, serverNow: Date.now(),
        thermalWall: this.thermalWall,
        chessState: this.chessState,
        chatHistory: this.chatHistory,
        watchState: this.watchState,
        djState: this.djState,
        djSkipThreshold: djSkipThreshold(peers.length + 1),
        scoreboard: this.scoreboard,
        scoreboardRanked: rankedScoreboardList(this.scoreboard),
        impostorView: this.impostorState ? buildImpostorClientView(this.impostorState, peerId) : null,
        drawGuessView: this.drawGuessState ? buildDrawGuessClientView(this.drawGuessState, peerId) : null,
      })
    );

    // Announce newcomer to existing peers
    const joinNotice = JSON.stringify({
      type: 'peer-joined',
      peer: { peerId, slot, name: rawName },
    });
    for (const p of peers) {
      try {
        p.ws.send(joinNotice);
      } catch {
        // Ignore stale socket
      }
    }

    await this.syncRegistry(code, token, peers.length + 1);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > MAX_THERMAL_PAYLOAD_BYTES) return;
    const sender = ws.deserializeAttachment() as PeerAttachment | null;
    if (!sender) return;

    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(message) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      data = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (data.type === 'thermal') {
      const res = sanitizeThermalPacket(data, sender);
      if (!res) return;
      if (res.kind === 'post-strip') {
        this.thermalWall = [...this.thermalWall, res.strip].slice(-MAX_THERMAL_WALL_STRIPS);
        const packet = JSON.stringify({ type: 'thermal', action: 'post-strip', strip: res.strip });
        for (const p of this.getPeers()) {
          try {
            p.ws.send(packet);
          } catch {}
        }
      } else {
        const packet = JSON.stringify({
          type: 'thermal',
          action: 'group-snap',
          countdownMs: res.countdownMs,
          from: res.from,
          fromName: res.fromName,
        });
        for (const p of this.getPeers()) {
          if (p.meta.peerId !== sender.peerId) {
            try {
              p.ws.send(packet);
            } catch {}
          }
        }
      }
      return;
    }

    if (message.length > 32_768) return;

    if (data.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {
        return;
      }
      await this.syncRegistry(sender.code, sender.token, this.getPeers().length);
      return;
    }

    if (data.type === 'rename' && typeof data.name === 'string') {
      sender.name = data.name.trim().slice(0, 24) || 'Friend';
      ws.serializeAttachment(sender);
      const notice = JSON.stringify({
        type: 'peer-updated',
        peerId: sender.peerId,
        name: sender.name,
      });
      for (const p of this.getPeers()) {
        if (p.meta.peerId !== sender.peerId) {
          try {
            p.ws.send(notice);
          } catch {
            // Ignore
          }
        }
      }
      return;
    }

    if (typeof data.type === 'string' && /^(?:blueprint|sprint):/.test(data.type)) {
      if (message.length > 1536) return;
      const now = Date.now();
      const window = Math.floor(now / 1000);
      let rate = this.stageRates.get(sender.peerId);
      if (rate?.window !== window) {
        rate = { window, count: 0 };
        this.stageRates.set(sender.peerId, rate);
      }
      if (++rate.count > 16) return;
      const event = updateStage(this.stage, data, sender.peerId, now);
      if (!event) return;
      const serialized = JSON.stringify(event);
      this.ctx.storage.put('stage', this.stage);
      for (const peer of this.getPeers()) {
        try { peer.ws.send(serialized); } catch { /* Closing peer */ }
      }
      return;
    }

    if (data.type === 'chess') {
      if (message.length > 2048) return;
      const prevStatus = this.chessState.status;
      const next = applyChessPacket(this.chessState, data, sender);
      if (!next) return;
      this.chessState = next;
      this.ctx.storage.put('chess', next);
      // Score peer-vs-peer room chess match completions once
      if (
        prevStatus === 'active' &&
        next.white &&
        next.black &&
        next.white.peerId !== next.black.peerId &&
        next.status !== 'active' &&
        next.status !== 'waiting'
      ) {
        const key = `${next.fen}:${next.moveCount}:${next.status}`;
        if (key !== this.scoredChessRoundKey) {
          this.scoredChessRoundKey = key;
          if (next.winner === 'w') {
            this.scoreboard = awardRoomPoints(this.scoreboard, next.white, 'chess', 25, true);
          } else if (next.winner === 'b') {
            this.scoreboard = awardRoomPoints(this.scoreboard, next.black, 'chess', 25, true);
          } else if (next.winner === 'draw') {
            this.scoreboard = awardRoomPoints(this.scoreboard, next.white, 'chess', 10, false);
            this.scoreboard = awardRoomPoints(this.scoreboard, next.black, 'chess', 10, false);
          }
          this.ctx.storage.put('scoreboard', this.scoreboard);
          this.broadcastScoreboard();
        }
      }
      const packet = JSON.stringify({
        type: 'chess',
        state: this.chessState,
        serverNow: Date.now(),
      });
      for (const p of this.getPeers()) {
        try {
          p.ws.send(packet);
        } catch {
          // Ignore stale socket
        }
      }
      return;
    }

    if (data.type === 'room-chat') {
      if (message.length > 4096) return;
      const now = Date.now();
      const win = Math.floor(now / 5000);
      let rate = this.chatRates.get(sender.peerId);
      if (rate?.window !== win) {
        rate = { window: win, count: 0 };
        this.chatRates.set(sender.peerId, rate);
      }
      if (++rate.count > 16) return;
      const record = sanitizeRoomChatPacket(data, sender);
      if (!record) return;
      const peers = this.getPeers();

      // Auto-score incoming room chat guesses when Draw & Guess is active
      if (this.drawGuessState && this.drawGuessState.status === 'active') {
        const res = checkDrawGuess(this.drawGuessState, sender, record.text, now);
        if (res.outcome === 'exact') {
          const isFastest = this.drawGuessState.solvedBy.length === 0;
          const boardPts = isFastest ? 15 : 10;
          this.drawGuessState.solvedBy.push({
            peerId: sender.peerId,
            name: sender.name,
            points: boardPts,
          });
          this.drawGuessState.scores[sender.peerId] =
            (this.drawGuessState.scores[sender.peerId] ?? 0) + boardPts;
          if (isFastest) {
            this.drawGuessState.scores[this.drawGuessState.drawerPeerId] =
              (this.drawGuessState.scores[this.drawGuessState.drawerPeerId] ?? 0) + 10;
            this.scoreboard = awardRoomPoints(
              this.scoreboard,
              { peerId: this.drawGuessState.drawerPeerId, name: this.drawGuessState.drawerName },
              'drawGuess',
              10,
              false,
              now
            );
          }
          this.scoreboard = awardRoomPoints(this.scoreboard, sender, 'drawGuess', boardPts, isFastest, now);
          this.ctx.storage.put('scoreboard', this.scoreboard);
          this.broadcastScoreboard();
          const totalGuessers = Math.max(1, peers.length - 1);
          if (this.drawGuessState.solvedBy.length >= totalGuessers) {
            this.drawGuessState.status = 'ended';
          }
          const hitPacket = JSON.stringify({
            type: 'activity:drawguess-hit',
            peerId: sender.peerId,
            name: sender.name,
            points: boardPts,
          });
          for (const p of peers) {
            try {
              p.ws.send(hitPacket);
            } catch {}
          }
          this.sendDrawGuessViews();
          // Mask winning word from chat transcript so remaining players aren't spoiled
          record.text = `Guessed the word! (+${boardPts} pts)`;
        } else if (res.outcome === 'close') {
          try {
            ws.send(
              JSON.stringify({
                type: 'activity:drawguess-close',
                guess: record.text.slice(0, 32),
              })
            );
          } catch {}
        }
      }

      if (!this.chatHistory.some((m) => m.id === record.id)) {
        this.chatHistory = [...this.chatHistory, record].slice(-MAX_ROOM_CHAT_HISTORY);
        this.ctx.storage.put('chat', this.chatHistory);
      }
      const packet = JSON.stringify({ type: 'room-chat', message: record });
      let relayedPeers = 0;
      for (const p of peers) {
        if (p.meta.peerId !== sender.peerId) {
          try {
            p.ws.send(packet);
            relayedPeers++;
          } catch {
            // Ignore stale socket
          }
        }
      }
      try {
        ws.send(JSON.stringify({ type: 'room-chat-ack', id: record.id, peers: relayedPeers }));
      } catch {
        // Ignore
      }
      return;
    }

    if (data.type === 'activity:impostor') {
      const action = typeof data.action === 'string' ? data.action : '';
      if (action === 'start') {
        const peers = this.getPeers().map((p) => ({ peerId: p.meta.peerId, name: p.meta.name }));
        const round = createImpostorRound(
          peers,
          sender.peerId,
          typeof data.category === 'string' ? data.category : undefined
        );
        if (!round) {
          try {
            ws.send(
              JSON.stringify({
                type: 'activity:error',
                message: 'Need at least 2 players in the room to start Impostor.',
              })
            );
          } catch {}
          return;
        }
        this.impostorState = round;
        this.sendImpostorViews();
        return;
      }
      const next = applyImpostorAction(this.impostorState, data, sender);
      if (next) {
        this.impostorState = next;
        if (next.status === 'revealed' && next.roundId !== this.scoredImpostorRoundId) {
          this.scoredImpostorRoundId = next.roundId;
          this.scoreboard = scoreImpostorReveal(this.scoreboard, next);
          this.ctx.storage.put('scoreboard', this.scoreboard);
          this.broadcastScoreboard();
        }
        this.sendImpostorViews();
      }
      return;
    }

    if (data.type === 'activity:drawguess') {
      const action = typeof data.action === 'string' ? data.action : '';
      if (action === 'start') {
        const deck = data.deck === 'german' ? 'german' : 'party';
        this.drawGuessState = createDrawGuessRound(
          sender,
          deck,
          this.drawGuessState?.scores ?? {}
        );
        this.sendDrawGuessViews();
        return;
      }
      if (action === 'end' && this.drawGuessState && this.drawGuessState.status === 'active') {
        this.drawGuessState.status = 'ended';
        this.sendDrawGuessViews();
      }
      return;
    }

    if (data.type === 'activity:room' && message.length <= 4096) {
      const serialized = JSON.stringify({
        type: 'activity:room',
        from: sender.peerId,
        fromName: sender.name,
        payload: data.payload && typeof data.payload === 'object' ? data.payload : null,
      });
      for (const p of this.getPeers()) {
        if (p.meta.peerId !== sender.peerId) {
          try {
            p.ws.send(serialized);
          } catch {}
        }
      }
      return;
    }

    if (data.type === 'scoreboard:score-trivia' && message.length <= 512) {
      const matchId = typeof data.matchId === 'string' ? data.matchId.slice(0, 24) : '';
      const qIndex = Number.isInteger(data.qIndex) ? Number(data.qIndex) : -1;
      const correct = data.correct === true;
      if (matchId && qIndex >= 0 && qIndex < 20 && correct) {
        const key = `${matchId}:${qIndex}`;
        let tracker = this.triviaAnswerKey.get(key);
        if (!tracker) {
          tracker = { fastestClaimed: false, correctMap: new Map() };
          this.triviaAnswerKey.set(key, tracker);
          if (this.triviaAnswerKey.size > 100) {
            const firstKey = this.triviaAnswerKey.keys().next().value;
            if (firstKey) this.triviaAnswerKey.delete(firstKey);
          }
        }
        if (!tracker.correctMap.has(sender.peerId)) {
          const pts = tracker.fastestClaimed ? 10 : 15;
          tracker.fastestClaimed = true;
          tracker.correctMap.set(sender.peerId, pts);
          this.scoreboard = awardRoomPoints(this.scoreboard, sender, 'trivia', pts, pts === 15);
          this.ctx.storage.put('scoreboard', this.scoreboard);
          this.broadcastScoreboard();
        }
      }
      return;
    }

    if (data.type === 'scoreboard:reset') {
      this.scoreboard = createInitialScoreboard();
      this.scoredImpostorRoundId = '';
      this.scoredChessRoundKey = '';
      this.triviaAnswerKey.clear();
      this.ctx.storage.put('scoreboard', this.scoreboard);
      this.broadcastScoreboard();
      return;
    }

    if (
      typeof data.type === 'string' &&
      (data.type === 'dj:enqueue' ||
        data.type === 'dj:remove' ||
        data.type === 'dj:vote-skip' ||
        data.type === 'dj:advance')
    ) {
      if (message.length > 1024) return;
      const peers = this.getPeers();
      const res = applyDjAction(this.djState, data, sender, peers.length);
      if (!res) return;
      this.djState = res.next;
      this.ctx.storage.put('dj', this.djState);
      if (res.advanced && this.djState.currentItem) {
        if (this.djState.mode === 'watch') {
          this.watchState = {
            active: true,
            kind: 'youtube',
            videoId: this.djState.currentItem.videoId,
            title: this.djState.currentItem.title,
            playing: true,
            positionSec: 0,
            updatedAt: Date.now(),
            by: this.djState.currentItem.addedByName,
          };
          this.ctx.storage.put('watch', this.watchState);
          const wp = JSON.stringify({ type: 'watch', watch: this.watchState });
          for (const p of peers) {
            try { p.ws.send(wp); } catch {}
          }
        } else {
          const rp = JSON.stringify({
            type: 'radio:sync',
            fromName: this.djState.currentItem.addedByName,
            videoId: this.djState.currentItem.videoId,
            title: this.djState.currentItem.title,
            playing: true,
          });
          for (const p of peers) {
            try { p.ws.send(rp); } catch {}
          }
        }
      }
      this.broadcastDjState(res.advanced);
      return;
    }

    if (data.type === 'radio:sync' && message.length <= 1024) {
      const videoId = typeof data.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(data.videoId) ? data.videoId : '';
      const title = typeof data.title === 'string' ? data.title.trim().slice(0, 64) : '';
      if (!videoId) return;
      const serialized = JSON.stringify({
        type: 'radio:sync',
        fromName: sender.name,
        videoId,
        title,
        playing: data.playing === true,
      });
      for (const p of this.getPeers()) {
        if (p.meta.peerId !== sender.peerId) {
          try {
            p.ws.send(serialized);
          } catch {}
        }
      }
      return;
    }

    if (data.type === 'watch') {
      if (message.length > 2048) return;
      const nextWatch = sanitizeWatchPacket(data, sender);
      if (!nextWatch) return;
      this.watchState = nextWatch.active ? nextWatch : null;
      if (this.watchState) this.ctx.storage.put('watch', this.watchState);
      else this.ctx.storage.delete('watch');
      const packet = JSON.stringify({ type: 'watch', watch: nextWatch });
      for (const p of this.getPeers()) {
        if (p.meta.peerId !== sender.peerId) {
          try {
            p.ws.send(packet);
          } catch {
            // Ignore stale socket
          }
        }
      }
      return;
    }

    if (data.type === 'deutsch') {
      if (message.length > 2048) return;
      const relay = sanitizeDeutschRelay(data, sender);
      if (!relay) return;
      const serialized = JSON.stringify(relay);
      for (const p of this.getPeers()) {
        if (p.meta.peerId !== sender.peerId) {
          try {
            p.ws.send(serialized);
          } catch {
            // Ignore stale socket
          }
        }
      }
      return;
    }

    if (data.type === 'signal' && typeof data.to === 'string') {
      const target = this.getPeers().find((p) => p.meta.peerId === data.to);
      if (target) {
        try {
          target.ws.send(
            JSON.stringify({
              type: 'signal',
              from: sender.peerId,
              slot: sender.slot,
              name: sender.name,
              payload: data.payload,
            })
          );
        } catch {
          // Ignore
        }
      }
    }
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const sender = ws.deserializeAttachment() as PeerAttachment | null;
    try {
      ws.close();
    } catch {
      // Ignore already closed
    }
    if (!sender) return;

    const remaining = this.getPeers().filter((p) => p.meta.peerId !== sender.peerId);
    this.stageRates.delete(sender.peerId);
    this.chatRates.delete(sender.peerId);
    const vacated = vacateChessSeat(this.chessState, sender.peerId);
    if (vacated) {
      this.chessState = vacated;
      this.ctx.storage.put('chess', vacated);
    }
    if (remaining.length === 0) {
      // Preserve ephemeral room chat, watch state, chess & stage across quick reloads/network hops (90s TTL when empty)
      await this.ctx.storage.setAlarm(Date.now() + 90_000);
    } else {
      if (this.djState.skipVotes.includes(sender.peerId)) {
        const nextVotes = this.djState.skipVotes.filter((id) => id !== sender.peerId);
        if (nextVotes.length >= djSkipThreshold(remaining.length) && this.djState.currentItem) {
          const [nextTrack, ...rest] = this.djState.queue;
          this.djState = {
            ...this.djState,
            currentItem: nextTrack ?? null,
            queue: rest,
            skipVotes: [],
            updatedAt: Date.now(),
          };
          this.ctx.storage.put('dj', this.djState);
          this.broadcastDjState(true);
        } else {
          this.djState = { ...this.djState, skipVotes: nextVotes };
          this.broadcastDjState(false);
        }
      }
      if (vacated) {
        const chessUpdate = JSON.stringify({
          type: 'chess',
          state: this.chessState,
          serverNow: Date.now(),
        });
        for (const p of remaining) {
          try {
            p.ws.send(chessUpdate);
          } catch {
            // Ignore
          }
        }
      }
    }
    const leftNotice = JSON.stringify({
      type: 'peer-left',
      peerId: sender.peerId,
      slot: sender.slot,
    });
    for (const p of remaining) {
      try {
        p.ws.send(leftNotice);
      } catch {
        // Ignore
      }
    }
    await this.syncRegistry(sender.code, sender.token, remaining.length);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async alarm(): Promise<void> {
    if (this.getPeers().length > 0) return;
    this.stage = emptyStage();
    this.thermalWall = [];
    this.chatHistory = [];
    this.watchState = null;
    this.djState = createInitialDjState();
    this.scoreboard = createInitialScoreboard();
    this.scoredImpostorRoundId = '';
    this.scoredChessRoundKey = '';
    this.triviaAnswerKey.clear();
    this.impostorState = null;
    this.drawGuessState = null;
    this.chessState = createInitialChessRoomState();
    await this.ctx.storage.delete(['stage', 'chess', 'chat', 'watch', 'dj', 'scoreboard']);
  }
}
