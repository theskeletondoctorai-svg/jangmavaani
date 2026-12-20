import { evaluateGerman, withDeadline } from './examiner';
import { RateLimiterDO, type RateCheckResult } from './rate-limit';
import { RoomRegistryDO, RoomSessionDO, isTrivialCode } from './room-do';
import { UserHubDO } from './user-hub-do';
import { handleMessengerAndAuthRoutes } from './messenger-routes';
import { authenticateRequest, parseStoredMemoryRow } from './auth';
import {
  configuredOrigin,
  isAllowedOrigin,
  readBoundedJson,
  withSecurityHeaders,
} from './security';

export { RateLimiterDO, RoomRegistryDO, RoomSessionDO, UserHubDO };

export interface Env {
  ASSETS: Fetcher;
  PUBLIC_ORIGIN?: string;
  ROOM_REGISTRY: DurableObjectNamespace;
  ROOM_SESSION: DurableObjectNamespace;
  RATE_LIMITER: DurableObjectNamespace;
  USER_HUB_DO: DurableObjectNamespace;
  DB: D1Database;
  AI?: Ai;
  // Secrets configured via `wrangler secret put` or `.dev.vars`
  NVIDIA_API_KEY?: string;
  NVIDIA_MODEL?: string;
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  STUN_URL?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_SUBJECT?: string;
}

async function callNvidiaAsh(
  apiKey: string,
  model: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
): Promise<string> {
  const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.6,
      top_p: 0.95,
      max_tokens: 700,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`NVIDIA NIM HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const raw = String(data?.choices?.[0]?.message?.content ?? '');
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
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

  if (env.TURN_URL && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    ice.push({
      urls: env.TURN_URL,
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    });
  }

  return ice;
}

function buildLocalAshFallback(prompt: string, callsign: string, inRoom: boolean): string {
  const q = prompt.trim().toLowerCase();
  if (/^(hi|hello|hey|yo|servus|hallo|moin|good morning|good evening)/.test(q)) {
    return `${callsign}, online and ready. Tell me what you need—room setup, 3D Chess, German practice, or studio commands.`;
  }
  if (/\b(german|deutsch|sprechen|schreiben|der|die|das|phrase|translate)\b/.test(q)) {
    return `Deutsch quick cue: DE: "Wie geht es Ihnen?" [Say it like: vee gayt es EE-nen] — How are you? Open Deutsch Lab for full A1/A2 cards and the Goethe AI Examiner.`;
  }
  if (/\b(chess|opening|gambit|checkmate|elo|endgame)\b/.test(q)) {
    return `Control the center early, develop knights before bishops, and castle before opening central files. Open 3D Chess to spar ASH Core or copy your PGN for review.`;
  }
  if (/\b(mixer|fx|voice|audio|sound)\b/.test(q)) {
    return `Audio Mixer & Voice FX lets you set individual peer volume (0%-150%) and switch live mic FX like Walkie-Talkie or Deep Radio inside a call.`;
  }
  return inRoom
    ? `${callsign}, room telemetry is live. Ask me to open 3D Chess, Deutsch Lab, Thermal Booth, Spatial Stage, or set a study sprint.`
    : `${callsign}, studio console is ready. I can launch a 4-digit room, 3D Chess, Deutsch Lab, Thermal Booth, or @username Messenger.`;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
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
        Response.json({
          ok: true,
          version: '7.0-squads',
          codeDigits: 4,
          ash: Boolean(env.AI || env.NVIDIA_API_KEY),
        })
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

    // Serve standalone crawlable pages (/ash, /rooms, /chess, /german) directly without SPA index.html fallback
    const standalonePages = new Set(['/ash', '/rooms', '/chess', '/german']);
    const normalizedPage = url.pathname.endsWith('/') && url.pathname.length > 1
      ? url.pathname.slice(0, -1)
      : url.pathname;
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      standalonePages.has(normalizedPage)
    ) {
      let pageRes = await env.ASSETS.fetch(new Request(`${url.origin}${normalizedPage}/`, { method: 'GET' }));
      if (pageRes.status >= 300 && pageRes.status < 400) {
        const loc = pageRes.headers.get('location');
        if (loc) {
          pageRes = await env.ASSETS.fetch(
            new Request(new URL(loc, url.origin).toString(), { method: 'GET' })
          );
        }
      }
      if (!pageRes.ok) {
        pageRes = await env.ASSETS.fetch(
          new Request(`${url.origin}${normalizedPage}/index.html`, { method: 'GET' })
        );
      }
      if (pageRes.ok && pageRes.headers.get('content-type')?.includes('text/html')) {
        const headers = new Headers(pageRes.headers);
        headers.set('Content-Type', 'text/html; charset=utf-8');
        headers.set('Cache-Control', 'public, max-age=600');
        return respond(
          new Response(request.method === 'HEAD' ? null : pageRes.body, {
            status: 200,
            headers,
          })
        );
      }
    }

    // Serve /sitemap.xml and /robots.txt explicitly so SPA catch-all never overrides them
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/sitemap.xml') {
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/</loc>',
        '    <lastmod>2026-12-20</lastmod>',
        '    <changefreq>weekly</changefreq>',
        '    <priority>1.0</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/ash</loc>',
        '    <lastmod>2026-12-20</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.9</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/rooms</loc>',
        '    <lastmod>2026-12-20</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.85</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/chess</loc>',
        '    <lastmod>2026-12-20</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.85</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/german</loc>',
        '    <lastmod>2026-12-20</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.85</priority>',
        '  </url>',
        '</urlset>',
      ].join('\n');
      return respond(
        new Response(request.method === 'HEAD' ? null : xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        })
      );
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/robots.txt') {
      const robots = [
        'User-agent: *',
        'Allow: /',
        'Disallow: /api/',
        '',
        '# Explicit AI search & retrieval crawler access',
        'User-agent: GPTBot',
        'Allow: /',
        'Disallow: /api/',
        '',
        'User-agent: OAI-SearchBot',
        'Allow: /',
        'Disallow: /api/',
        '',
        'User-agent: ChatGPT-User',
        'Allow: /',
        'Disallow: /api/',
        '',
        'User-agent: PerplexityBot',
        'Allow: /',
        'Disallow: /api/',
        '',
        'User-agent: ClaudeBot',
        'Allow: /',
        'Disallow: /api/',
        '',
        'User-agent: Google-Extended',
        'Allow: /',
        'Disallow: /api/',
        '',
        'Sitemap: https://jangamavaani.theskeletondoctorai.workers.dev/sitemap.xml',
      ].join('\n');
      return respond(
        new Response(request.method === 'HEAD' ? null : robots, {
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

    const messengerRes = await handleMessengerAndAuthRoutes(
      request,
      env,
      url,
      getClientIp(request),
      respond,
      ctx
    );
    if (messengerRes) {
      return messengerRes;
    }

    if (url.pathname === '/api/german/evaluate' && request.method === 'POST') {
      const limiter = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName('exam:' + getClientIp(request)));
      const rate = await limiter.fetch('https://limiter/consume?limit=12', { method: 'POST' });
      const { blocked, retryAfterSec } = await rate.json<RateCheckResult>();
      if (blocked) return respond(Response.json({ error: 'Examiner cooldown.' }, { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }));
      return respond(await evaluateGerman(request, env.AI));
    }

    // ASH conversational assistant via Cloudflare Workers AI (rate-limited, edge-only)
    if (url.pathname === '/api/ash' && request.method === 'POST') {
      const ip = getClientIp(request);
      const ashLimiter = env.RATE_LIMITER.get(
        env.RATE_LIMITER.idFromName(`ash:${ip}`)
      );
      const ashCheckRes = await ashLimiter.fetch(
        'https://limiter/consume?limit=18',
        { method: 'POST' }
      );
      const ashCheck = (await ashCheckRes.json()) as RateCheckResult;
      if (ashCheck.blocked) {
        return respond(
          Response.json(
            {
              error: `ASH cooldown active. Try again in ${ashCheck.retryAfterSec}s.`,
              retryAfterSec: ashCheck.retryAfterSec,
            },
            {
              status: 429,
              headers: { 'Retry-After': String(ashCheck.retryAfterSec) },
            }
          )
        );
      }

      const parsed = await readBoundedJson<{
        prompt?: unknown;
        history?: unknown;
        context?: { inRoom?: unknown; peerCount?: unknown; callsign?: unknown };
      }>(request, 8192);
      if (!parsed.ok) {
        return respond(
          Response.json({ error: parsed.error }, { status: parsed.status })
        );
      }

      const prompt = String(parsed.data.prompt ?? '').trim().slice(0, 6000);
      if (!prompt) {
        return respond(
          Response.json({ error: 'Ask ASH a question first.' }, { status: 400 })
        );
      }

      if (!env.AI && !env.NVIDIA_API_KEY) {
        return respond(
          Response.json(
            {
              reply:
                'Cloudflare Workers AI link is offline here. Local studio commands, timers, and German lookups remain active.',
              fallback: true,
            },
            { headers: { 'Cache-Control': 'no-store' } }
          )
        );
      }

      const ctx = parsed.data.context ?? {};
      const callsign = String(ctx.callsign ?? 'Operator').replace(/[^\w .-]/g, '').slice(0, 24) || 'Operator';
      const inRoom = ctx.inRoom === true;
      const peerCount =
        typeof ctx.peerCount === 'number' && Number.isInteger(ctx.peerCount)
          ? Math.max(1, Math.min(10, ctx.peerCount))
          : 1;

      let memoryNote = '';
      try {
        const authUser = env.DB ? await authenticateRequest(request, env.DB) : null;
        if (authUser) {
          const memRow = await env.DB.prepare(
            `SELECT german_progress_json, chess_stats_json, preferences_json FROM user_memory WHERE user_id = ?`
          )
            .bind(authUser.id)
            .first<{
              german_progress_json: string;
              chess_stats_json: string;
              preferences_json: string;
            }>();
          const mem = parseStoredMemoryRow(memRow);
          const gMastered = Array.isArray(mem.german.masteredIds) ? mem.german.masteredIds.length : 0;
          const gStreak = Number(mem.german.streakDays ?? 0) || 0;
          const cWins = Number(mem.chess.wins ?? 0) || 0;
          const cGames = Number(mem.chess.gamesPlayed ?? 0) || 0;
          memoryNote = `Signed-in user: @${authUser.username} (${authUser.displayName}). Saved progress: ${gMastered} German words mastered (${gStreak}d streak), ${cWins}/${cGames} Chess wins.`;
        }
      } catch {
        // Non-fatal memory context fallback
      }

      const systemPrompt = [
        'You are ASH, a versatile, razor-sharp Jarvis-style AI assistant built inside Jangamavaani Signal Studio.',
        `Operator callsign: ${callsign}. State: ${inRoom ? `Live 4-digit room (${peerCount} online)` : 'Lobby console'}.`,
        memoryNote,
        'Answer ANY question accurately and directly—whether general knowledge, science, coding, math, everyday questions, German tutoring, chess strategy, or studio help.',
        'Jangamavaani features you also know about: 4-digit WebRTC rooms, Friends & @username Messenger, Thermal Snap-Strip photo booth, Deutsch Lab (A1/A2/B1 + Goethe AI Examiner), 3D Chess, Watch Together, Spatial Stage, and Blueprint Board.',
        'For a chess game review return three concise bullets grounded in legal positions from the supplied PGN. Otherwise reply clearly and concisely with zero fluff.',
        'When teaching a German phrase or translation, include DE: "..." followed by [Say it like: phonetics] and English meaning.',
      ]
        .filter(Boolean)
        .join(' ');

      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: systemPrompt },
      ];

      if (Array.isArray(parsed.data.history)) {
        for (const item of parsed.data.history.slice(-8)) {
          if (
            item &&
            typeof item === 'object' &&
            (item.role === 'user' || item.role === 'assistant') &&
            typeof item.content === 'string'
          ) {
            messages.push({ role: item.role, content: item.content.slice(0, 500) });
          }
        }
      }
      messages.push({ role: 'user', content: prompt });

      try {
        let reply = '';
        let lastErr: unknown = null;

        if (env.NVIDIA_API_KEY?.trim()) {
          try {
            reply = await callNvidiaAsh(
              env.NVIDIA_API_KEY.trim(),
              env.NVIDIA_MODEL?.trim() || 'nvidia/nemotron-3-ultra-550b-a55b',
              messages
            );
          } catch (nvErr) {
            lastErr = nvErr;
          }
        }

        if (!reply && env.AI) {
          const candidates = [
            '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            '@cf/meta/llama-3.1-8b-instruct-fast',
            '@cf/meta/llama-4-scout-17b-16e-instruct',
          ] as const;
          for (const model of candidates) {
            try {
              const result = (await withDeadline(
                env.AI.run(model as keyof AiModels, {
                  messages,
                  max_tokens: 600,
                  temperature: 0.45,
                  top_p: 0.9,
                  repetition_penalty: 1.08,
                }),
                12000
              )) as { response?: string };
              reply = String(result?.response ?? '').trim();
              if (reply) break;
            } catch (innerErr) {
              lastErr = innerErr;
            }
          }
        }
        if (!reply && lastErr) {
          console.error(
            'ASH AI run failed:',
            lastErr instanceof Error ? lastErr.message : String(lastErr)
          );
        }

        const qLower = `${prompt} ${reply}`.toLowerCase();
        const suggestedActions: string[] = [];
        if (/\b(friend|friends|messenger|message|dm|chat|@\w+)\b/.test(qLower)) suggestedActions.push('comms');
        if (/\b(german|deutsch|article|pronounc|der|die|das)\b/.test(qLower)) suggestedActions.push('deutsch');
        if (/\b(chess|gambit|checkmate|pawn)\b/.test(qLower)) suggestedActions.push('chess');
        if (/\b(thermal|photo booth|snap|dither)\b/.test(qLower)) suggestedActions.push('thermal');
        if (!inRoom && /\b(create room|new room|start room|call)\b/.test(qLower)) suggestedActions.push('create_room');

        return respond(
          Response.json(
            {
              reply: reply || buildLocalAshFallback(prompt, callsign, inRoom),
              suggestedActions: suggestedActions.slice(0, 3),
              fallback: !reply,
            },
            { headers: { 'Cache-Control': 'no-store' } }
          )
        );
      } catch (err) {
        console.error(
          'ASH AI failure:',
          err instanceof Error ? err.message : String(err)
        );
        return respond(
          Response.json(
            {
              reply: buildLocalAshFallback(prompt, callsign, inRoom),
              fallback: true,
            },
            { headers: { 'Cache-Control': 'no-store' } }
          )
        );
      }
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
      const isStaticAssetPath =
        url.pathname.startsWith('/assets/') ||
        /\.(?:js|mjs|css|json|png|jpg|jpeg|webp|svg|woff2|ico|xml|txt)$/i.test(url.pathname);
      const isDocProbe = /\.(?:txt|xml)$/i.test(url.pathname);
      if (isStaticAssetPath && assetRes.headers.get('content-type')?.includes('text/html')) {
        if (isDocProbe) {
          return respond(
            new Response('Not found', {
              status: 404,
              headers: {
                'content-type': 'text/plain; charset=utf-8',
                'cache-control': 'public, max-age=60',
              },
            })
          );
        }
        return respond(
          new Response('Static asset temporarily unavailable', {
            status: 503,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'cache-control': 'no-store, max-age=0',
              'retry-after': '2',
            },
          })
        );
      }

      // Dynamic WhatsApp / Instagram Link Previews on GET /?code=XXXX via native HTMLRewriter
      const rawCode = url.searchParams.get('code')?.trim() ?? '';
      if (
        request.method === 'GET' &&
        (url.pathname === '/' || url.pathname === '/index.html') &&
        /^\d{4}$/.test(rawCode) &&
        assetRes.headers.get('content-type')?.includes('text/html')
      ) {
        let isActive = false;
        try {
          const stRes = await getRegistryStub(env).fetch(
            `https://registry/status?code=${encodeURIComponent(rawCode)}`
          );
          if (stRes.ok) {
            const st = (await stRes.json()) as { active?: boolean };
            isActive = st.active === true;
          }
        } catch {
          isActive = false;
        }
        const ogTitle = isActive
          ? `Room #${rawCode} is live · Jangamavaani`
          : `Join Room #${rawCode} · Jangamavaani`;
        const ogDesc = isActive
          ? 'Tap to join live voice, Watch Party DJ queue, meme soundboard & games — zero sign-up.'
          : 'Open or join a private 4-digit voice, video, watch party & game studio in one tap.';
        const ogUrl = `${url.origin}/?code=${rawCode}`;

        const headers = new Headers(assetRes.headers);
        headers.set('Cache-Control', 'no-store');
        const baseRes = new Response(assetRes.body, { status: assetRes.status, headers });

        if (typeof HTMLRewriter !== 'undefined') {
          const rewritten = new HTMLRewriter()
            .on('title', {
              element(el) {
                el.setInnerContent(ogTitle);
              },
            })
            .on('meta[property="og:title"]', {
              element(el) {
                el.setAttribute('content', ogTitle);
              },
            })
            .on('meta[property="og:description"]', {
              element(el) {
                el.setAttribute('content', ogDesc);
              },
            })
            .on('meta[property="og:url"]', {
              element(el) {
                el.setAttribute('content', ogUrl);
              },
            })
            .on('meta[name="twitter:title"]', {
              element(el) {
                el.setAttribute('content', ogTitle);
              },
            })
            .on('meta[name="twitter:description"]', {
              element(el) {
                el.setAttribute('content', ogDesc);
              },
            })
            .transform(baseRes);
          return respond(rewritten);
        }
        return respond(baseRes);
      }

      // Ensure /, /index.html, and /og-card.png return clean 200 + explicit content-type on HEAD & GET (LinkedIn scraper compatibility)
      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        url.pathname === '/og-card.png' &&
        assetRes.ok
      ) {
        const headers = new Headers(assetRes.headers);
        headers.set('Content-Type', 'image/png');
        headers.set('Cache-Control', 'public, max-age=3600');
        return respond(
          new Response(request.method === 'HEAD' ? null : assetRes.body, {
            status: 200,
            headers,
          })
        );
      }

      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        (url.pathname === '/' || url.pathname === '/index.html') &&
        assetRes.ok &&
        assetRes.headers.get('content-type')?.includes('text/html') &&
        !/^\d{4}$/.test(rawCode)
      ) {
        const headers = new Headers(assetRes.headers);
        headers.set('Content-Type', 'text/html; charset=utf-8');
        return respond(
          new Response(request.method === 'HEAD' ? null : assetRes.body, {
            status: 200,
            headers,
          })
        );
      }

      return respond(assetRes);
    } catch (err) {
      console.error('Worker request failure:', err instanceof Error ? err.name : 'Error');
      return respond(
        Response.json({ error: 'Internal service error.' }, { status: 500 })
      );
    }
  },
};
