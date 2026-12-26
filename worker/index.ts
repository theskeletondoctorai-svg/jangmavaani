import { actionInstructions, cleanField, parseAshReply } from '../src/ash-protocol';
import { dailyBudget, generatePack } from './ash';
import { evaluateGerman, withDeadline } from './examiner';
import { isAllowedIceOrigin, resolveIceServersWithMeta } from './ice-servers';
import { handleMyInstantsRequest } from './myinstants';
import { handleTriviaFetch, handleTriviaGenerate } from './trivia';
import { RateLimiterDO, type RateCheckResult } from './rate-limit';
import { RoomRegistryDO, RoomSessionDO, isTrivialCode } from './room-do';
import { signRoomTicket, verifyRoomTicket } from './room-ticket';
import { isSecretFrequencyCode } from '../src/config/easterEggs';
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
  ROOM_TICKET_SECRET?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_MODEL?: string;
  STUN_URL?: string;
  TURNIX_API_TOKEN?: string;
  METERED_APP_NAME?: string;
  METERED_API_KEY?: string;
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
  return 'local-dev';
}

function getRegistryStub(env: Env): DurableObjectStub {
  return env.ROOM_REGISTRY.get(env.ROOM_REGISTRY.idFromName('global-registry'));
}

let cachedTicketSecret = '';
async function getTicketSecret(env: Env): Promise<string> {
  const configured = env.ROOM_TICKET_SECRET?.trim();
  if (configured && configured.length >= 16) return configured;
  if (cachedTicketSecret) return cachedTicketSecret;
  const res = await getRegistryStub(env).fetch('https://registry/ticket-secret');
  const data = (await res.json()) as { secret?: string };
  if (typeof data.secret === 'string' && data.secret.length >= 32) {
    cachedTicketSecret = data.secret;
    return cachedTicketSecret;
  }
  throw new Error('Ticket signing secret unavailable');
}

function getRateStub(env: Env, ip: string): DurableObjectStub {
  return env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`ip:${ip}`));
}

function cooldown(retryAfterSec: number): Response {
  return Response.json({ error: 'Too many requests.', retryAfterSec }, {
    status: 429,
    headers: { 'Retry-After': String(retryAfterSec), 'Cache-Control': 'no-store' },
  });
}

function buildLocalAshFallback(prompt: string, callsign: string, inRoom: boolean): string {
  const q = prompt.trim().toLowerCase();
  if (/^(hi|hello|hey|yo|good morning|good evening)\b/.test(q)) {
    return `${callsign}, ASH here. I can host a party game, cue the soundboard or set a timer.`;
  }
  if (/\b(chess|opening|gambit|checkmate|elo|endgame)\b/.test(q)) {
    return `Control the center early, develop knights before bishops, and castle before opening central files. Open 3D Chess to spar ASH Core or copy your PGN for review.`;
  }
  if (/\b(mixer|fx|voice|audio|sound)\b/.test(q)) {
    return `Audio Mixer & Voice FX lets you set individual peer volume (0%-150%) and switch live mic FX like Walkie-Talkie or Deep Radio inside a call.`;
  }
  return inRoom
    ? `${callsign}, try Watch Party for a movie or Impostor for a little friendly suspicion.`
    : `${callsign}, open a room for party games and the meme soundboard, or try solo 3D Chess.`;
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
        headers.set('Cache-Control', 'no-cache');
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
        '    <lastmod>2026-12-26</lastmod>',
        '    <changefreq>weekly</changefreq>',
        '    <priority>1.0</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/ash</loc>',
        '    <lastmod>2026-12-26</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.9</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/rooms</loc>',
        '    <lastmod>2026-12-26</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.85</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/chess</loc>',
        '    <lastmod>2026-12-26</lastmod>',
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.85</priority>',
        '  </url>',
        '  <url>',
        '    <loc>https://jangamavaani.theskeletondoctorai.workers.dev/german</loc>',
        '    <lastmod>2026-12-26</lastmod>',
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

    // Server-side ICE/TURN configuration proxy (requires valid signed room ticket)
    if ((url.pathname === '/api/ice-servers' || url.pathname === '/api/ice') && request.method === 'GET') {
      const site = request.headers.get('Sec-Fetch-Site');
      if (!isAllowedIceOrigin(origin, url, publicUrl) ||
          (!origin && site && site !== 'same-origin')) {
        return respond(
          Response.json({ error: 'Origin not allowed.' }, { status: 403 })
        );
      }
      const rawTicket = request.headers.get('X-Room-Ticket') ?? url.searchParams.get('ticket');
      const secret = await getTicketSecret(env);
      const checked = await verifyRoomTicket(secret, rawTicket);
      if (!checked.ok) {
        return respond(
          Response.json(
            { error: 'Valid signed room ticket required.' },
            { status: 401, headers: { 'Cache-Control': 'no-store' } }
          )
        );
      }
      // Same bucket for both aliases. Allow a ten-person room behind one NAT to reconnect.
      const limiter = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName('ice:' + getClientIp(request)));
      const limit = await limiter.fetch('https://limiter/consume?limit=20', { method: 'POST' });
      const rate = await limit.json<RateCheckResult>();
      if (rate.blocked) return respond(cooldown(rate.retryAfterSec));
      const resolved = await resolveIceServersWithMeta(env, {
        clientIp: request.headers.get('CF-Connecting-IP'),
      });
      const headers: Record<string, string> = {
        'Cache-Control': 'no-store',
        'X-ICE-Provider': resolved.provider,
      };
      if (resolved.fallbackReason) {
        headers['X-ICE-Fallback-Reason'] = resolved.fallbackReason;
      }
      return respond(
        Response.json(
          {
            iceServers: resolved.iceServers,
            ...(resolved.expiresAt !== undefined ? { expiresAt: resolved.expiresAt } : {}),
          },
          { headers }
        )
      );
    }

    // Edge-cached MyInstants proxy with per-IP rate limiting
    if (url.pathname.startsWith('/api/myinstants/')) {
      const miLimiter = env.RATE_LIMITER.get(
        env.RATE_LIMITER.idFromName(`mi:${getClientIp(request)}`)
      );
      const miRate = await (
        await miLimiter.fetch('https://limiter/consume?limit=40', { method: 'POST' })
      ).json<RateCheckResult>();
      if (miRate.blocked) return respond(cooldown(miRate.retryAfterSec));
    }
    const myInstantsRes = await handleMyInstantsRequest(request, url, ctx);
    if (myInstantsRes) {
      return respond(myInstantsRes);
    }

    // Free Open Trivia DB proxy with 5.5s polite throttle + local 256-question fallback
    if (url.pathname === '/api/trivia/fetch' && request.method === 'GET') {
      return respond(await handleTriviaFetch(request, url, ctx));
    }

    // Free Workers AI custom-topic trivia generator (rate-limited, strict JSON validation)
    if (url.pathname === '/api/trivia/generate' && request.method === 'POST') {
      const limiter = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName('trivia:' + getClientIp(request)));
      const rate = await limiter.fetch('https://limiter/consume?limit=8', { method: 'POST' });
      const { blocked, retryAfterSec } = await rate.json<RateCheckResult>();
      if (blocked) {
        return respond(
          Response.json(
            { error: `Trivia generator cooldown. Try again in ${retryAfterSec}s.` },
            { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
          )
        );
      }
      const parsed = await readBoundedJson<{ topic?: unknown; difficulty?: unknown; count?: unknown }>(request, 1024);
      if (!parsed.ok) {
        return respond(Response.json({ error: parsed.error }, { status: parsed.status }));
      }
      const topic = typeof parsed.data.topic === 'string' ? parsed.data.topic.trim() : '';
      if (!topic) {
        return respond(Response.json({ error: 'Enter a trivia topic.' }, { status: 400 }));
      }
      const diff =
        parsed.data.difficulty === 'easy' || parsed.data.difficulty === 'hard'
          ? parsed.data.difficulty
          : 'medium';
      const count = Number.isInteger(parsed.data.count) ? Number(parsed.data.count) : 10;
      return respond(await handleTriviaGenerate(topic, diff, count, env.AI));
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

    const isPack = url.pathname === '/api/ash/game-pack';
    if ((url.pathname === '/api/ash' || isPack) && request.method === 'POST') {
      let roomCode = '';
      if (isPack) {
        const ticket = request.headers.get('X-Room-Ticket');
        const verified = ticket && await verifyRoomTicket(await getTicketSecret(env), ticket);
        if (!verified || !verified.ok) {
          return respond(Response.json({ error: 'Valid signed room ticket required.' }, { status: 401 }));
        }
        roomCode = verified.code;
      }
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

      // All ASH entry points share the ash-global-daily UTC budget.
      const dailyCheck = await dailyBudget(env);
      if (dailyCheck.blocked) {
        return respond(
          Response.json(
            {
              reply: 'Daily AI budget reached. Local commands, timers and built-in games are ready.',
              actions: [],
              fallback: true,
            },
            { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(dailyCheck.retryAfterSec) } }
          )
        );
      }

      if (isPack) {
        const body = await readBoundedJson<{ mode?: unknown; topic?: unknown }>(request, 1024);
        if (!body.ok) return respond(Response.json({ error: body.error }, { status: body.status }));
        const mode = body.data?.mode;
        const topic = cleanField(body.data?.topic, 60);
        if (!topic || (mode !== 'impostor' && mode !== 'trivia' && mode !== 'draw')) {
          return respond(Response.json({ error: 'Choose a game and enter a topic.' }, { status: 400 }));
        }
        const generated = await generatePack(env, mode, topic);
        const headers = { 'Cache-Control': 'no-store' };
        if (!generated) return respond(Response.json({ fallback: true }, { headers }));
        // The arena requests a one-use handle so even the host cannot inspect hidden words.
        if (mode !== 'trivia' && request.headers.get('X-Ash-Private') === '1') {
          const found = await getRegistryStub(env).fetch('https://registry/verify', {
            method: 'POST', body: JSON.stringify({ code: roomCode, upgrade: true }),
          });
          if (!found.ok) return respond(Response.json({ fallback: true }, { headers }));
          const { token } = await found.json<{ token: string }>();
          const session = env.ROOM_SESSION.get(env.ROOM_SESSION.idFromName(`room:${token}`));
          const staged = await session.fetch('https://session/ash-pack', {
            method: 'POST', body: JSON.stringify(generated),
          });
          return respond(staged);
        }
        return respond(Response.json({ ...generated, fallback: false }, { headers }));
      }

      const parsed = await readBoundedJson<{
        prompt?: unknown;
        history?: unknown;
        context?: { inRoom?: unknown; peerCount?: unknown; callsign?: unknown };
      }>(request, 4096);
      if (!parsed.ok) {
        return respond(
          Response.json({ error: parsed.error }, { status: parsed.status })
        );
      }

      const prompt = typeof parsed.data.prompt === 'string' ? parsed.data.prompt.trim().slice(0, 1500) : '';
      if (!prompt) {
        return respond(
          Response.json({ error: 'Ask ASH a question first.' }, { status: 400 })
        );
      }

      if (!env.AI && !env.NVIDIA_API_KEY) {
        return respond(
          Response.json(
            {
              reply: 'AI is offline here. Local commands, timers and built-in games still work.',
              actions: [],
              fallback: true,
            },
            { headers: { 'Cache-Control': 'no-store' } }
          )
        );
      }

      const ctx = parsed.data.context ?? {};
      const callsign = (typeof ctx.callsign === 'string' ? ctx.callsign : 'Operator').replace(/[^\w .-]/g, '').slice(0, 24) || 'Operator';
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
            `SELECT chess_stats_json FROM user_memory WHERE user_id = ?`
          ).bind(authUser.id).first<{ chess_stats_json: string }>();
          const mem = parseStoredMemoryRow(memRow);
          const cWins = Number(mem.chess.wins ?? 0) || 0;
          const cGames = Number(mem.chess.gamesPlayed ?? 0) || 0;
          memoryNote = `Signed-in user. Saved Chess wins: ${cWins}/${cGames}.`;
        }
      } catch {
        // Non-fatal memory context fallback
      }

      const systemPrompt = [
        'You are ASH, the sharp, witty Signal Studio Co-Host & Game Master inside Jangamavaani.',
        `State: ${inRoom ? `Live 4-digit room (${peerCount} online)` : 'Lobby console'}.`,
        memoryNote,
        'Answer general questions directly. Help with rooms, Watch Party, the meme soundboard, 3D Chess, Impostor, Trivia and Draw & Guess. Use activities for party games.',
        'For chess reviews give three concise points based on legal positions in the supplied PGN.',
        actionInstructions,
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
      messages.push({ role: 'user', content: `My callsign is ${JSON.stringify(callsign)}.\n${prompt}` });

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
            lastErr instanceof Error ? lastErr.name : 'Error'
          );
        }

        const turn = reply ? parseAshReply(reply) : {
          reply: buildLocalAshFallback(prompt, callsign, inRoom), actions: [], fallback: true,
        };
        return respond(Response.json(turn, { headers: { 'Cache-Control': 'no-store' } }));
      } catch (err) {
        console.error(
          'ASH AI failure:',
          err instanceof Error ? err.name : 'Error'
        );
        return respond(
          Response.json(
            {
              reply: buildLocalAshFallback(prompt, callsign, inRoom),
              actions: [],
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
      if (!res.ok) return respond(res);
      const allocated = (await res.json()) as {
        code: string;
        token: string;
        expiresAt: number;
        ttlSeconds: number;
      };
      const secret = await getTicketSecret(env);
      const signed = await signRoomTicket(secret, allocated.code);
      return respond(
        Response.json(
          { ...allocated, ticket: signed.ticket, ticketExpiresAt: signed.expiresAt },
          { headers: { 'Cache-Control': 'no-store' } }
        )
      );
    }

    // Join / validate a 4-digit room code (counts ALL attempts against per-IP rate limit)
    if (url.pathname === '/api/rooms/join' && request.method === 'POST') {
      const ip = getClientIp(request);
      const allJoinLimiter = env.RATE_LIMITER.get(
        env.RATE_LIMITER.idFromName(`join-all:${ip}`)
      );
      const allJoinCheck = await (
        await allJoinLimiter.fetch('https://limiter/consume?limit=15', { method: 'POST' })
      ).json<RateCheckResult>();
      if (allJoinCheck.blocked) {
        return respond(cooldown(allJoinCheck.retryAfterSec));
      }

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

      const parsed = await readBoundedJson<{ code?: unknown; allowCustom?: unknown }>(request, 1024);
      if (!parsed.ok) {
        return respond(
          Response.json({ error: parsed.error }, { status: parsed.status })
        );
      }
      const code = String(parsed.data.code ?? '').trim();
      const allowCustom = parsed.data.allowCustom === true;

      if (!/^\d{4}$/.test(code) || (!allowCustom && isTrivialCode(code) && !isSecretFrequencyCode(code))) {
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
        body: JSON.stringify({ code, allowCustom }),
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
      const secret = await getTicketSecret(env);
      const signed = await signRoomTicket(secret, room.code);
      return respond(
        Response.json(
          { ...room, ticket: signed.ticket, ticketExpiresAt: signed.expiresAt },
          { headers: { 'Cache-Control': 'no-store' } }
        )
      );
    }

    // WebSocket signaling endpoint for an active 4-digit room (requires signed room ticket)
    const wsMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/ws$/);
    if (wsMatch) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return respond(
          new Response('Expected WebSocket upgrade', { status: 426 })
        );
      }
      const code = wsMatch[1];
      const rawTicket = url.searchParams.get('ticket') ?? request.headers.get('X-Room-Ticket');
      const secret = await getTicketSecret(env);
      const ticketCheck = await verifyRoomTicket(secret, rawTicket, code);
      if (!ticketCheck.ok) {
        return respond(
          Response.json(
            { error: 'Valid signed room ticket required.' },
            { status: 401, headers: { 'Cache-Control': 'no-store' } }
          )
        );
      }
      // Direct upgrades must respect the same failed-code budget as /join.
      const limiter = getRateStub(env, getClientIp(request));
      const check = await (await limiter.fetch('https://limiter/check')).json<RateCheckResult>();
      if (check.blocked) return respond(cooldown(check.retryAfterSec));
      const registry = getRegistryStub(env);
      const verifyRes = await registry.fetch('https://registry/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, upgrade: true }),
      });
      if (verifyRes.status === 404) {
        await limiter.fetch('https://limiter/fail', { method: 'POST' });
      }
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
      let assetRes = await env.ASSETS.fetch(request);
      const isAsset = url.pathname.startsWith('/assets/');
      const isHtml = /^text\/html\b/i.test(assetRes.headers.get('content-type') ?? '');
      const isShell = isHtml || url.pathname === '/' || /\/(?:index\.html|sw\.js)$/i.test(url.pathname);
      if (isShell || isAsset) {
        const headers = new Headers(assetRes.headers);
        const versioned = /-[\w-]{8}\.(?:m?js|css|woff2|svg|png|jpe?g|webp|wasm)$/i.test(url.pathname);
        const immutable = isAsset && versioned && !isShell && assetRes.status === 200;
        headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-store');
        assetRes = new Response(assetRes.body, {
          status: assetRes.status, statusText: assetRes.statusText, headers,
        });
      }
      const isStaticAssetPath =
        url.pathname.startsWith('/assets/') ||
        /\.(?:js|mjs|css|json|png|jpg|jpeg|webp|svg|woff2|ico|xml|txt)$/i.test(url.pathname);
      const isDocProbe = /\.(?:txt|xml)$/i.test(url.pathname);
      if (isStaticAssetPath && isHtml && assetRes.ok) {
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

      // Neutral WhatsApp / Instagram Link Previews on GET /?code=XXXX (zero room-existence enumeration)
      const rawCode = url.searchParams.get('code')?.trim() ?? '';
      if (
        request.method === 'GET' &&
        (url.pathname === '/' || url.pathname === '/index.html') &&
        /^\d{4}$/.test(rawCode) &&
        assetRes.headers.get('content-type')?.includes('text/html')
      ) {
        const ogTitle = `Join Room #${rawCode} · Jangamavaani`;
        const ogDesc =
          'Open or join a private 4-digit voice, video, watch party & game studio in one tap.';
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
