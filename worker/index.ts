import { RateLimiterDO, type RateCheckResult } from './rate-limit';
import { RoomRegistryDO, RoomSessionDO, isTrivialCode } from './room-do';
import {
  buildCorsHeaders,
  isAllowedOrigin,
  readBoundedJson,
  withSecurityHeaders,
} from './security';

export { RateLimiterDO, RoomRegistryDO, RoomSessionDO };

export interface Env {
  ASSETS: Fetcher;
  ROOM_REGISTRY: DurableObjectNamespace;
  ROOM_SESSION: DurableObjectNamespace;
  RATE_LIMITER: DurableObjectNamespace;
  // Secrets configured via `wrangler secret put` or `.dev.vars`
  METERED_API_KEY?: string;
  METERED_APP_DOMAIN?: string;
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  STUN_URL?: string;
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

async function resolveIceServers(env: Env): Promise<Array<Record<string, unknown>>> {
  const stunUrl = env.STUN_URL?.trim();
  const ice: Array<Record<string, unknown>> = stunUrl ? [{ urls: stunUrl }] : [];

  // Optional server-side Metered TURN proxy using secret METERED_API_KEY
  if (env.METERED_API_KEY) {
    const domain = (env.METERED_APP_DOMAIN || 'jangamavani.metered.live').replace(/[^a-zA-Z0-9.-]/g, '');
    try {
      const resp = await fetch(
        `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(env.METERED_API_KEY)}`
      );
      if (resp.ok) {
        const list = (await resp.json()) as Array<Record<string, unknown>>;
        if (Array.isArray(list) && list.length > 0) {
          return [...ice, ...list];
        }
      }
    } catch {
      // Fall back to configured static TURN/STUN below
    }
  }

  if (env.TURN_URL && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    ice.push({
      urls: env.TURN_URL,
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    });
  }

  return ice;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    if (url.pathname.startsWith('/api/')) {
      if (!isAllowedOrigin(origin, url)) {
        return withSecurityHeaders(
          Response.json({ error: 'Origin not allowed.' }, { status: 403 }),
          request
        );
      }
      if (request.method === 'OPTIONS') {
        return withSecurityHeaders(
          new Response(null, { status: 204, headers: buildCorsHeaders(request) }),
          request
        );
      }
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return withSecurityHeaders(
        Response.json({ ok: true, version: '2.1-secure-3d', codeDigits: 4 }),
        request
      );
    }

    // Google Search Console HTML verification files (served directly without SPA fallback/redirect)
    const googleVerifications: Record<string, string> = {
      '/google3500b36120049a10.html': 'google-site-verification: google3500b36120049a10.html',
      '/google4bacbec832b5de2b.html': 'google-site-verification: google4bacbec832b5de2b.html',
    };
    if (request.method === 'GET' && url.pathname in googleVerifications) {
      return new Response(googleVerifications[url.pathname], {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // Serve /sitemap.xml and /robots.txt explicitly so SPA catch-all never overrides them
    if (request.method === 'GET' && url.pathname === '/sitemap.xml') {
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/</loc>',
        '    <lastmod>2026-12-02</lastmod>',
        '    <changefreq>weekly</changefreq>',
        '    <priority>1.0</priority>',
        '  </url>',
        '</urlset>',
      ].join('\n');
      return withSecurityHeaders(
        new Response(xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
        request
      );
    }

    if (request.method === 'GET' && url.pathname === '/robots.txt') {
      const robots = [
        'User-agent: *',
        'Allow: /',
        'Disallow: /api/',
        '',
        'Sitemap: https://jangamavaani.theskeletondoctorai.workers.dev/sitemap.xml',
      ].join('\n');
      return withSecurityHeaders(
        new Response(robots, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
        request
      );
    }

    // Server-side ICE/TURN configuration proxy (keeps TURN secrets off client bundle)
    if (url.pathname === '/api/ice' && request.method === 'GET') {
      const iceServers = await resolveIceServers(env);
      return withSecurityHeaders(
        Response.json({ iceServers }, { headers: { 'Cache-Control': 'no-store' } }),
        request
      );
    }

    // Create a collision-safe 4-digit room code (1000-9999, 15-min idle TTL)
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const parsed = await readBoundedJson<Record<string, unknown>>(request, 512);
      if (!parsed.ok) {
        return withSecurityHeaders(
          Response.json({ error: parsed.error }, { status: parsed.status }),
          request
        );
      }
      const registry = getRegistryStub(env);
      const res = await registry.fetch('https://registry/allocate', { method: 'POST' });
      return withSecurityHeaders(res, request);
    }

    // Join / validate a 4-digit room code with per-IP brute-force protection
    if (url.pathname === '/api/rooms/join' && request.method === 'POST') {
      const ip = getClientIp(request);
      const limiter = getRateStub(env, ip);

      const preCheckRes = await limiter.fetch('https://limiter/check');
      const preCheck = (await preCheckRes.json()) as RateCheckResult;
      if (preCheck.blocked) {
        return withSecurityHeaders(
          Response.json(
            {
              error: `Too many invalid room attempts. Try again in ${preCheck.retryAfterSec}s.`,
              retryAfterSec: preCheck.retryAfterSec,
            },
            {
              status: 429,
              headers: { 'Retry-After': String(preCheck.retryAfterSec) },
            }
          ),
          request
        );
      }

      const parsed = await readBoundedJson<{ code?: unknown }>(request, 1024);
      if (!parsed.ok) {
        return withSecurityHeaders(
          Response.json({ error: parsed.error }, { status: parsed.status }),
          request
        );
      }
      const code = String(parsed.data.code ?? '').trim();

      if (!/^\d{4}$/.test(code) || isTrivialCode(code)) {
        const failRes = await limiter.fetch('https://limiter/fail', { method: 'POST' });
        const fail = (await failRes.json()) as RateCheckResult;
        if (fail.blocked) {
          return withSecurityHeaders(
            Response.json(
              {
                error: `Too many invalid room attempts. Try again in ${fail.retryAfterSec}s.`,
                retryAfterSec: fail.retryAfterSec,
              },
              { status: 429, headers: { 'Retry-After': String(fail.retryAfterSec) } }
            ),
            request
          );
        }
        return withSecurityHeaders(
          Response.json(
            {
              error: 'Enter a valid 4-digit room code (1000–9999).',
              remainingAttempts: fail.remaining,
            },
            { status: 400 }
          ),
          request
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
          return withSecurityHeaders(
            Response.json(
              {
                error: `Too many invalid room attempts. Try again in ${fail.retryAfterSec}s.`,
                retryAfterSec: fail.retryAfterSec,
              },
              { status: 429, headers: { 'Retry-After': String(fail.retryAfterSec) } }
            ),
            request
          );
        }
        return withSecurityHeaders(
          Response.json(
            {
              error: `Room ${code} was not found or expired after 15 minutes of inactivity.`,
              remainingAttempts: fail.remaining,
            },
            { status: 404 }
          ),
          request
        );
      }

      if (!verifyRes.ok) {
        const err = (await verifyRes.json().catch(() => ({}))) as { reason?: string };
        return withSecurityHeaders(
          Response.json(
            {
              error:
                err.reason === 'full'
                  ? 'This room already has six people. Create a new 4-digit room.'
                  : 'Unable to join this room right now.',
            },
            { status: verifyRes.status }
          ),
          request
        );
      }

      const room = (await verifyRes.json()) as {
        code: string;
        token: string;
        expiresAt: number;
        peerCount: number;
      };
      return withSecurityHeaders(Response.json(room), request);
    }

    // WebSocket signaling endpoint for an active 4-digit room
    const wsMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/ws$/);
    if (wsMatch) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return withSecurityHeaders(
          new Response('Expected WebSocket upgrade', { status: 426 }),
          request
        );
      }
      const code = wsMatch[1];
      const registry = getRegistryStub(env);
      const verifyRes = await registry.fetch('https://registry/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (!verifyRes.ok) {
        return withSecurityHeaders(
          Response.json({ error: 'Room not found or expired' }, { status: verifyRes.status }),
          request
        );
      }
      const room = (await verifyRes.json()) as { code: string; token: string };
      const sessionStub = env.ROOM_SESSION.get(env.ROOM_SESSION.idFromName(`room:${room.token}`));
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', room.code);
      forwardUrl.searchParams.set('token', room.token);
      return sessionStub.fetch(new Request(forwardUrl.toString(), request));
    }

    // Static assets fallback (Vite build in ./dist) with security headers
    const assetRes = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetRes, request);
  },
};
