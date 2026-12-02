import { RateLimiterDO, type RateCheckResult } from './rate-limit';
import { RoomRegistryDO, RoomSessionDO, isTrivialCode } from './room-do';

export { RateLimiterDO, RoomRegistryDO, RoomSessionDO };

export interface Env {
  ASSETS: Fetcher;
  ROOM_REGISTRY: DurableObjectNamespace;
  ROOM_SESSION: DurableObjectNamespace;
  RATE_LIMITER: DurableObjectNamespace;
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp) return cfIp;
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) return xff.split(',')[0].trim();
  return 'local-dev';
}

function getRegistryStub(env: Env): DurableObjectStub {
  return env.ROOM_REGISTRY.get(env.ROOM_REGISTRY.idFromName('global-registry'));
}

function getRateStub(env: Env, ip: string): DurableObjectStub {
  return env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`ip:${ip}`));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, version: '2.0-3d', codeDigits: 4 });
    }

    // Create a collision-safe 4-digit room code (1000-9999, 15-min idle TTL)
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const registry = getRegistryStub(env);
      return registry.fetch('https://registry/allocate', { method: 'POST' });
    }

    // Join / validate a 4-digit room code with per-IP brute-force protection
    if (url.pathname === '/api/rooms/join' && request.method === 'POST') {
      const ip = getClientIp(request);
      const limiter = getRateStub(env, ip);

      const preCheckRes = await limiter.fetch('https://limiter/check');
      const preCheck = (await preCheckRes.json()) as RateCheckResult;
      if (preCheck.blocked) {
        return Response.json(
          {
            error: `Too many invalid room attempts. Try again in ${preCheck.retryAfterSec}s.`,
            retryAfterSec: preCheck.retryAfterSec,
          },
          {
            status: 429,
            headers: { 'Retry-After': String(preCheck.retryAfterSec) },
          }
        );
      }

      const body = (await request.json().catch(() => ({}))) as { code?: string };
      const code = String(body.code ?? '').trim();

      if (!/^\d{4}$/.test(code) || isTrivialCode(code)) {
        const failRes = await limiter.fetch('https://limiter/fail', { method: 'POST' });
        const fail = (await failRes.json()) as RateCheckResult;
        if (fail.blocked) {
          return Response.json(
            {
              error: `Too many invalid room attempts. Try again in ${fail.retryAfterSec}s.`,
              retryAfterSec: fail.retryAfterSec,
            },
            { status: 429, headers: { 'Retry-After': String(fail.retryAfterSec) } }
          );
        }
        return Response.json(
          {
            error: 'Enter a valid 4-digit room code (1000–9999).',
            remainingAttempts: fail.remaining,
          },
          { status: 400 }
        );
      }

      const registry = getRegistryStub(env);
      const verifyRes = await registry.fetch('https://registry/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });

      if (verifyRes.status === 404) {
        const failRes = await limiter.fetch('https://limiter/fail', { method: 'POST' });
        const fail = (await failRes.json()) as RateCheckResult;
        if (fail.blocked) {
          return Response.json(
            {
              error: `Too many invalid room attempts. Try again in ${fail.retryAfterSec}s.`,
              retryAfterSec: fail.retryAfterSec,
            },
            { status: 429, headers: { 'Retry-After': String(fail.retryAfterSec) } }
          );
        }
        return Response.json(
          {
            error: `Room ${code} was not found or expired after 15 minutes of inactivity.`,
            remainingAttempts: fail.remaining,
          },
          { status: 404 }
        );
      }

      if (!verifyRes.ok) {
        const err = (await verifyRes.json().catch(() => ({}))) as { reason?: string };
        return Response.json(
          {
            error:
              err.reason === 'full'
                ? 'This room already has six people. Create a new 4-digit room.'
                : 'Unable to join this room right now.',
          },
          { status: verifyRes.status }
        );
      }

      const room = (await verifyRes.json()) as {
        code: string;
        token: string;
        expiresAt: number;
        peerCount: number;
      };
      return Response.json(room);
    }

    // WebSocket signaling endpoint for an active 4-digit room
    const wsMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/ws$/);
    if (wsMatch) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      const code = wsMatch[1];
      const registry = getRegistryStub(env);
      const verifyRes = await registry.fetch('https://registry/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (!verifyRes.ok) {
        return Response.json({ error: 'Room not found or expired' }, { status: verifyRes.status });
      }
      const room = (await verifyRes.json()) as { code: string; token: string };
      const sessionStub = env.ROOM_SESSION.get(env.ROOM_SESSION.idFromName(`room:${room.token}`));
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', room.code);
      forwardUrl.searchParams.set('token', room.token);
      return sessionStub.fetch(new Request(forwardUrl.toString(), request));
    }

    // Static assets fallback (Vite build in ./dist)
    return env.ASSETS.fetch(request);
  },
};
