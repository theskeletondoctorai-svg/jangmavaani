export interface MyInstantsSound {
  id: string;
  title: string;
  audioPath: string;
  color: string;
}

export const MYINSTANTS_AUDIO_PATH_RE = /^\/media\/sounds\/[a-zA-Z0-9._%-]+\.mp3$/;
export const MAX_MYINSTANTS_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MB
const UPSTREAM_TIMEOUT_MS = 5000;
const LIST_CACHE_TTL_SEC = 3600; // 1 hour
const AUDIO_CACHE_TTL_SEC = 86400; // 24 hours
const ALLOWED_REGIONS = new Set(['in', 'us', 'en']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const UPSTREAM_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (compatible; JangamavaaniBot/1.0; +https://jangamavaani.theskeletondoctorai.workers.dev)',
  Accept: 'text/html,application/xhtml+xml',
};

/**
 * Strict SSRF guard for MyInstants audio proxy paths.
 * Accepts ONLY `/media/sounds/<safe-filename>.mp3` and rejects traversal,
 * encoded slashes/dots, query strings, external URLs, and non-MP3 extensions.
 */
export function isSafeMyInstantsAudioPath(raw: string): boolean {
  if (!raw || typeof raw !== 'string' || raw.length > 220) return false;
  if (!MYINSTANTS_AUDIO_PATH_RE.test(raw)) return false;
  if (raw.includes('..') || raw.includes('//') || raw.includes('\\')) return false;
  const lower = raw.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) return false;
  return true;
}

export function parseMyInstantsRegion(raw: string | null): 'in' | 'us' | 'en' | null {
  const value = (raw ?? 'in').trim().toLowerCase();
  if (!value) return 'in';
  if (ALLOWED_REGIONS.has(value)) return value as 'in' | 'us' | 'en';
  return null;
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number.parseInt(n, 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
      const code = Number.parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

function sanitizeId(raw: string, fallbackPath: string): string {
  const base = (raw || fallbackPath.replace(/^\/media\/sounds\/|\.mp3$/gi, ''))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'instant';
}

function sanitizeTitle(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/**
 * Parses MyInstants listing HTML (`class="instant"` cards) using linear scanning
 * (zero backtracking regexes) and returns up to `limit` sanitized sound entries.
 */
export function parseMyInstantsHtml(html: string, limit = 30): MyInstantsSound[] {
  if (!html || typeof html !== 'string') return [];
  const out: MyInstantsSound[] = [];
  const seenPaths = new Set<string>();
  const marker = 'class="instant"';
  let cursor = 0;

  while (out.length < limit && cursor < html.length) {
    const start = html.indexOf(marker, cursor);
    if (start === -1) break;
    const nextStart = html.indexOf(marker, start + marker.length);
    const sliceEnd = nextStart === -1 ? Math.min(html.length, start + 2400) : Math.min(nextStart, start + 2400);
    const block = html.slice(start, sliceEnd);
    cursor = nextStart === -1 ? html.length : nextStart;

    const playMatch = block.match(/play\(\s*'([^']+)'\s*,\s*'[^']*'\s*(?:,\s*'([^']*)')?/);
    if (!playMatch) continue;
    const audioPath = playMatch[1].trim();
    if (!isSafeMyInstantsAudioPath(audioPath) || seenPaths.has(audioPath)) continue;

    let title = '';
    const linkMatch = block.match(/class="instant-link[^"]*"[^>]*>([\s\S]*?)<\/a>/);
    if (linkMatch) {
      title = sanitizeTitle(linkMatch[1]);
    }
    if (!title) {
      const btnTitle = block.match(/title="Play\s+([^"]+?)(\s+sound)?"/i);
      if (btnTitle) title = sanitizeTitle(btnTitle[1]);
    }
    if (!title) {
      title = sanitizeTitle(audioPath.replace(/^\/media\/sounds\/|\.mp3$/gi, '').replace(/[-_]+/g, ' '));
    }

    const colorMatch = block.match(/background-color:\s*(#[0-9a-fA-F]{6})/);
    const color = colorMatch && HEX_COLOR_RE.test(colorMatch[1]) ? colorMatch[1] : '#38BDF8';
    const slug = playMatch[2] ?? '';
    const id = sanitizeId(slug, audioPath);

    seenPaths.add(audioPath);
    out.push({ id, title, audioPath, color });
  }

  return out;
}

function getDefaultCache(): Cache | null {
  try {
    const g = globalThis as unknown as { caches?: { default?: Cache } };
    return g.caches?.default ?? null;
  } catch {
    return null;
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedResponseBytes(
  response: Response,
  limit: number
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(response.headers.get('Content-Length')) > limit) return null;
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export async function handleMyInstantsRequest(
  request: Request,
  url: URL,
  ctx?: ExecutionContext,
  fetchImpl: typeof fetch = fetch
): Promise<Response | null> {
  if (request.method !== 'GET') return null;

  const isTrending = url.pathname === '/api/myinstants/trending';
  const isSearch = url.pathname === '/api/myinstants/search';
  const isAudio = url.pathname === '/api/myinstants/audio';
  if (!isTrending && !isSearch && !isAudio) return null;

  const cache = getDefaultCache();

  if (isAudio) {
    const audioPath = (url.searchParams.get('path') ?? '').trim();
    if (!isSafeMyInstantsAudioPath(audioPath)) {
      return Response.json(
        { error: 'Invalid audio path. Only /media/sounds/*.mp3 paths are permitted.' },
        { status: 400 }
      );
    }

    const cacheKey = new Request(url.toString(), { method: 'GET' });
    if (cache) {
      const hit = await cache.match(cacheKey).catch(() => undefined);
      if (hit) return hit;
    }

    try {
      const upstream = await fetchWithTimeout(
        `https://www.myinstants.com${audioPath}`,
        {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': UPSTREAM_HEADERS['User-Agent'],
            Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.1',
          },
        },
        UPSTREAM_TIMEOUT_MS,
        fetchImpl
      );
      if (upstream.status >= 300 && upstream.status < 400) {
        return Response.json(
          { error: 'Unexpected upstream redirect blocked.' },
          { status: 502 }
        );
      }
      if (!upstream.ok) {
        return Response.json(
          { error: 'Sound clip could not be fetched from MyInstants.' },
          { status: upstream.status === 404 ? 404 : 502 }
        );
      }
      const ct = (upstream.headers.get('content-type') ?? '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) {
        return Response.json({ error: 'Upstream returned unexpected content.' }, { status: 502 });
      }
      const lenHeader = Number(upstream.headers.get('content-length') ?? '0');
      if (lenHeader > MAX_MYINSTANTS_AUDIO_BYTES) {
        return Response.json({ error: 'Audio clip exceeds 2 MB limit.' }, { status: 413 });
      }
      const bytes = await readBoundedResponseBytes(upstream, MAX_MYINSTANTS_AUDIO_BYTES);
      if (!bytes || bytes.byteLength === 0) {
        return Response.json(
          { error: 'Audio clip exceeds 2 MB limit or is empty.' },
          { status: bytes ? 502 : 413 }
        );
      }
      const res = new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Cache-Control': `public, max-age=${AUDIO_CACHE_TTL_SEC}`,
          'X-Content-Type-Options': 'nosniff',
        },
      });
      if (cache) {
        const putPromise = cache.put(cacheKey, res.clone()).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(putPromise);
      }
      return res;
    } catch {
      return Response.json(
        { error: 'MyInstants audio timed out or is unreachable.' },
        { status: 502 }
      );
    }
  }

  let upstreamUrl = '';
  if (isTrending) {
    const region = parseMyInstantsRegion(url.searchParams.get('region'));
    if (!region) {
      return Response.json(
        { error: 'Invalid region. Allowed values: in, us, en.' },
        { status: 400 }
      );
    }
    upstreamUrl = `https://www.myinstants.com/en/index/${region}/`;
  } else {
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 60);
    if (!query) {
      return Response.json([], {
        headers: { 'Cache-Control': 'public, max-age=300' },
      });
    }
    upstreamUrl = `https://www.myinstants.com/en/search/?name=${encodeURIComponent(query)}`;
  }

  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) return hit;
  }

  try {
    const upstream = await fetchWithTimeout(
      upstreamUrl,
      {
        method: 'GET',
        redirect: 'follow',
        headers: UPSTREAM_HEADERS,
      },
      UPSTREAM_TIMEOUT_MS,
      fetchImpl
    );
    if (!upstream.ok) {
      return Response.json(
        { error: 'MyInstants is temporarily unavailable. Use Built-In pads.' },
        { status: 502 }
      );
    }
    const html = await upstream.text();
    const sounds = parseMyInstantsHtml(html, 30);
    const res = Response.json(sounds, {
      headers: {
        'Cache-Control': `public, max-age=${LIST_CACHE_TTL_SEC}`,
      },
    });
    if (cache) {
      const putPromise = cache.put(cacheKey, res.clone()).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(putPromise);
    }
    return res;
  } catch {
    return Response.json(
      { error: 'MyInstants took too long to respond. Try Built-In pads.' },
      { status: 502 }
    );
  }
}
