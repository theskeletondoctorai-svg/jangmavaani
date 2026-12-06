import { RateLimiterDO, type RateCheckResult } from './rate-limit';
import { RoomRegistryDO, RoomSessionDO, isTrivialCode } from './room-do';
import {
  configuredOrigin,
  isAllowedOrigin,
  readBoundedJson,
  withSecurityHeaders,
} from './security';

export { RateLimiterDO, RoomRegistryDO, RoomSessionDO };

export interface Env {
  ASSETS: Fetcher;
  PUBLIC_ORIGIN?: string;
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

async function resolveIceServers(
  env: Env
): Promise<Array<Record<string, unknown>>> {
  const stunUrl = env.STUN_URL?.trim();
  const ice: Array<Record<string, unknown>> = stunUrl
    ? [{ urls: stunUrl }]
    : [];

  // Optional server-side Metered TURN proxy using secret METERED_API_KEY
  if (env.METERED_API_KEY) {
    const domain = (
      env.METERED_APP_DOMAIN || 'jangamavani.metered.live'
    ).replace(/[^a-zA-Z0-9.-]/g, '');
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

    const publicUrl = configuredOrigin(env.PUBLIC_ORIGIN);
    const respond = (res: Response) =>
      withSecurityHeaders(res, request, publicUrl);

    try {
      if (url.pathname.startsWith('/api/')) {
      if (!isAllowedOrigin(origin, url, publicUrl)) {
        return respond(
          Response.json({ error: 'Origin not allowed.' }, { status: 403 })
        );
      }
      if (request.method === 'OPTIONS') {
        return respond(new Response(null, { status: 204 }));
      }
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return respond(
        Response.json({ ok: true, version: '3.0-motion', codeDigits: 4 })
      );
    }

    // Google Search Console HTML verification files (served directly without SPA fallback/redirect)
    const googleVerifications: Record<string, string> = {
      '/google3500b36120049a10.html':
        'google-site-verification: google3500b36120049a10.html',
      '/google4bacbec832b5de2b.html':
        'google-site-verification: google4bacbec832b5de2b.html',
    };
    if (request.method === 'GET' && url.pathname in googleVerifications) {
      return respond(
        new Response(googleVerifications[url.pathname], {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      );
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
      return respond(
        new Response(xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        })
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
      return respond(
        new Response(robots, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        })
      );
    }

    // Server-side ICE/TURN configuration proxy (keeps TURN secrets off client bundle)
    if (url.pathname === '/api/ice' && request.method === 'GET') {
      const iceServers = await resolveIceServers(env);
      return respond(
        Response.json(
          { iceServers },
          { headers: { 'Cache-Control': 'no-store' } }
        )
      );
    }

    // Create a collision-safe 4-digit room code (1000-9999, 15-min idle TTL)
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const ip = getClientIp(request);
      const allocLimiter = env.RATE_LIMITER.get(
        env.RATE_LIMITER.idFromName(`alloc:${ip}`)
      );
      const allocRes = await allocLimiter.fetch(
        'https://limiter/consume?limit=20',
        { method: 'POST' }
      );
      const allocCheck = (await allocRes.json()) as RateCheckResult;
      if (allocCheck.blocked) {
        return respond(
          Response.json(
            {
              error: `Too many rooms created. Try again in ${allocCheck.retryAfterSec}s.`,
              retryAfterSec: allocCheck.retryAfterSec,
            },
            {
              status: 429,
              headers: { 'Retry-After': String(allocCheck.retryAfterSec) },
            }
          )
        );
      }
      const parsed = await readBoundedJson<Record<string, unknown>>(
        request,
        512
      );
      if (!parsed.ok) {
        return respond(
          Response.json({ error: parsed.error }, { status: parsed.status })
        );
      }
      const registry = getRegistryStub(env);
      const res = await registry.fetch('https://registry/allocate', {
        method: 'POST',
      });
      return respond(res);
    }

    // Join / validate a 4-digit room code with per-IP brute-force protection
    if (url.pathname === '/api/rooms/join' && request.method === 'POST') {
      const ip = getClientIp(request);
      const limiter = getRateStub(env, ip);

      const preCheckRes = await limiter.fetch('https://limiter/check');
      const preCheck = (await preCheckRes.json()) as RateCheckResult;
      if (preCheck.blocked) {
        return respond(
          Response.json(
            {
              error: `Too many invalid room attempts. Try again in ${preCheck.retryAfterSec}s.`,
              retryAfterSec: preCheck.retryAfterSec,
            },
            {
              status: 429,
              headers: { 'Retry-After': String(preCheck.retryAfterSec) },
            }
          )
        );
      }

      const parsed = await readBoundedJson<{ code?: unknown }>(request, 1024);
      if (!parsed.ok) {
        return respond(
          Response.json({ error: parsed.error }, { status: parsed.status })
        );
      }
      const code = String(parsed.data.code ?? '').trim();

      if (!/^\d{4}$/.test(code) || isTrivialCode(code)) {
        const failRes = await limiter.fetch('https://limiter/fail', {
          method: 'POST',
        });
        const fail = (await failRes.json()) as RateCheckResult;
        if (fail.blocked) {
          return respond(
            Response.json(
              {
                error: `Too many invalid room attempts. Try again in ${fail.retryAfterSec}s.`,
                retryAfterSec: fail.retryAfterSec,
              },
              {
                status: 429,
                headers: { 'Retry-After': String(fail.retryAfterSec) },
              }
            )
          );
        }
        return respond(
          Response.json(
            {
              error: 'Enter a valid 4-digit room code (1000–9999).',
              remainingAttempts: fail.remaining,
            },
            { status: 400 }
          )
        );
      }

      const registry = getRegistryStub(env);
      const verifyRes = await registry.fetch('https://registry/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });

      if (verifyRes.status === 404) {
        const failRes = await limiter.fetch('https://limiter/fail', {
          method: 'POST',
        });
        const fail = (await failRes.json()) as RateCheckResult;
        if (fail.blocked) {
          return respond(
            Response.json(
              {
                error: `Too many invalid room attempts. Try again in ${fail.retryAfterSec}s.`,
                retryAfterSec: fail.retryAfterSec,
              },
              {
                status: 429,
                headers: { 'Retry-After': String(fail.retryAfterSec) },
              }
            )
          );
        }
        return respond(
          Response.json(
            {
              error: `Room ${code} was not found or expired after 15 minutes of inactivity.`,
              remainingAttempts: fail.remaining,
            },
            { status: 404 }
          )
        );
      }

      if (!verifyRes.ok) {
        const err = (await verifyRes.json().catch(() => ({}))) as {
          reason?: string;
        };
        return respond(
          Response.json(
            {
              error:
                err.reason === 'full'
                  ? 'Room is currently full.'
                  : 'Unable to join this room right now.',
            },
            { status: verifyRes.status }
          )
        );
      }

      const room = (await verifyRes.json()) as {
        code: string;
        token: string;
        expiresAt: number;
        peerCount: number;
      };
      return respond(Response.json(room));
    }

    // WebSocket signaling endpoint for an active 4-digit room
    const wsMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/ws$/);
    if (wsMatch) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return respond(
          new Response('Expected WebSocket upgrade', { status: 426 })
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
        return respond(
          Response.json(
            {
              error:
                verifyRes.status === 409
                  ? 'Room is currently full.'
                  : 'Room not found or expired',
            },
            { status: verifyRes.status }
          )
        );
      }
      const room = (await verifyRes.json()) as { code: string; token: string };
      const sessionStub = env.ROOM_SESSION.get(
        env.ROOM_SESSION.idFromName(`room:${room.token}`)
      );
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', room.code);
      forwardUrl.searchParams.set('token', room.token);
      return sessionStub.fetch(new Request(forwardUrl.toString(), request));
    }

      // Static assets fallback (Vite build in ./dist) with security headers
      const assetRes = await env.ASSETS.fetch(request);
      return respond(assetRes);
    } catch (err) {
      console.error('Worker request failure:', err instanceof Error ? err.name : 'Error');
      return respond(
        Response.json({ error: 'Internal service error.' }, { status: 500 })
      );
    }
  },
};
