export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceServerEnv {
  STUN_URL?: string;
  TURNIX_API_TOKEN?: string;
  METERED_APP_NAME?: string;
  METERED_API_KEY?: string;
}

export type IceProvider = 'turnix' | 'metered' | 'stun';

export interface IceResolutionResult {
  iceServers: IceServerEntry[];
  expiresAt?: string | number;
  provider: IceProvider;
  fallbackReason?: string;
}

export interface ResolveIceOptions {
  clientIp?: string | null;
  turnixTimeoutMs?: number;
  meteredTimeoutMs?: number;
}

export const DEFAULT_STUN_SERVERS: ReadonlyArray<IceServerEntry> = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.cloudflare.com:443' },
  { urls: 'stun:stun.l.google.com:19302' },
];

const TURNIX_ENDPOINT = 'https://turnix.io/api/v1/credentials/ice';
const TURNIX_DEFAULT_TIMEOUT_MS = 8000;
const METERED_DEFAULT_TIMEOUT_MS = 3000;
const TURNIX_TTL_SECONDS = 3600;

function isValidIceServer(entry: unknown): entry is IceServerEntry {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const obj = entry as Record<string, unknown>;
  const urls = Array.isArray(obj.urls) ? obj.urls : [obj.urls];
  if (!urls.length) return false;
  for (const url of urls) {
    if (typeof url !== 'string') return false;
    const match = /^(stuns?|turns?):(?:[a-z0-9._-]+|\[[\da-f:]+\])(?::(\d{1,5}))?(\?transport=(?:tcp|udp))?$/i.exec(url);
    if (!match || (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535))) return false;
    if (/^turn/i.test(match[1])) {
      if (!obj.username || !obj.credential) return false;
    } else if (match[3]) return false;
  }
  if (obj.username !== undefined && typeof obj.username !== 'string') return false;
  if (obj.credential !== undefined && typeof obj.credential !== 'string') return false;
  return true;
}

function sanitizeIceList(candidates: ReadonlyArray<unknown>): IceServerEntry[] {
  const out: IceServerEntry[] = [];
  appendUniqueServers(out, candidates);
  return out;
}

function appendUniqueServers(
  target: IceServerEntry[],
  candidates: ReadonlyArray<unknown>
): void {
  const seen = new Set<string>(
    target.map((item) =>
      JSON.stringify({
        urls: item.urls,
        username: item.username ?? '',
        credential: item.credential ?? '',
      })
    )
  );
  for (const raw of candidates) {
    if (!isValidIceServer(raw)) continue;
    const clean: IceServerEntry = {
      urls: Array.isArray(raw.urls) ? [...raw.urls] : raw.urls,
      ...(raw.username ? { username: raw.username } : {}),
      ...(raw.credential ? { credential: raw.credential } : {}),
    };
    const key = JSON.stringify({
      urls: clean.urls,
      username: clean.username ?? '',
      credential: clean.credential ?? '',
    });
    if (!seen.has(key)) {
      seen.add(key);
      target.push(clean);
    }
  }
}

/**
 * Returns a trimmed client IP suitable for Turnix `X-TURN-CLIENT-IP` geo-routing,
 * or null for absent/loopback/local-dev addresses (avoids HTTP 422 in local dev).
 */
export function isValidClientIpForTurnix(rawIp: string | null | undefined): string | null {
  if (!rawIp) return null;
  const ip = rawIp.trim();
  if (!ip || ip === 'local-dev') return null;
  const lower = ip.toLowerCase();
  if (
    lower === '::1' ||
    lower === '::' ||
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower.startsWith('127.') ||
    lower.startsWith('::ffff:127.')
  ) {
    return null;
  }
  // Allow plain IPv4 or IPv6 literals only
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || /^[0-9a-fA-F:]+$/.test(ip)) {
    return ip;
  }
  return null;
}

// Use the same strict origin comparison on both ICE aliases and signaling.
export { isAllowedOrigin as isAllowedIceOrigin } from './security.ts';

function hasRelay(servers: IceServerEntry[]): boolean {
  return servers.some(({ urls }) => [urls].flat().some((url) => /^turns?:/i.test(url)));
}

function makeTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error('timeout');
    err.name = 'TimeoutError';
    controller.abort(err);
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function safeErrorTag(err: unknown): string {
  const name = (err as { name?: string } | undefined)?.name;
  const msg = String((err as { message?: string } | undefined)?.message ?? '').toLowerCase();
  if (name === 'TimeoutError' || name === 'AbortError' || msg.includes('timeout')) {
    return 'timeout';
  }
  return 'error';
}

async function fetchTurnixOnce(
  token: string,
  clientIp: string | null,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  if (clientIp) {
    headers['X-TURN-CLIENT-IP'] = clientIp;
  }

  // Prefer native AbortSignal.timeout(8000) when running real fetch without custom timeout mocks
  const signalObj =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? { signal: AbortSignal.timeout(timeoutMs), cleanup: () => {} }
      : makeTimeoutSignal(timeoutMs);

  try {
    return await fetchImpl(TURNIX_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ttl: TURNIX_TTL_SECONDS }),
      redirect: 'manual',
      signal: signalObj.signal,
    });
  } finally {
    signalObj.cleanup();
  }
}

/**
 * Resolves ICE/TURN servers with provider priority:
 * 1. Primary: Turnix.io (`TURNIX_API_TOKEN`, 8s timeout, `ttl: 3600`, geo-routed `X-TURN-CLIENT-IP`)
 * 2. Fallback: Metered (`METERED_APP_NAME` + `METERED_API_KEY`, 3s timeout)
 * 3. Final fallback: Free Cloudflare + Google STUN
 *
 * NEVER logs or returns API tokens, usernames, or credentials outside the `iceServers` response payload.
 */
export async function resolveIceServersWithMeta(
  env: IceServerEnv,
  opts: ResolveIceOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<IceResolutionResult> {
  const turnixToken = env.TURNIX_API_TOKEN?.trim();
  const turnixTimeoutMs = opts.turnixTimeoutMs ?? TURNIX_DEFAULT_TIMEOUT_MS;
  const meteredTimeoutMs = opts.meteredTimeoutMs ?? METERED_DEFAULT_TIMEOUT_MS;
  const clientIp = isValidClientIpForTurnix(opts.clientIp);

  let fallbackReason: string | undefined;

  // 1. Primary Provider — Turnix.io
  if (turnixToken) {
    try {
      let res = await fetchTurnixOnce(turnixToken, clientIp, turnixTimeoutMs, fetchImpl);

      // If X-TURN-CLIENT-IP triggered HTTP 422, retry once immediately without it
      if (res.status === 422 && clientIp) {
        console.warn('[ice-servers] turnix_422_with_client_ip_retrying');
        res = await fetchTurnixOnce(turnixToken, null, turnixTimeoutMs, fetchImpl);
      }

      if (res.ok) {
        const data = (await res.json()) as {
          iceServers?: unknown;
          expiresAt?: string | number;
        };
        const rawList = Array.isArray(data?.iceServers) ? data.iceServers : [];
        const cleanServers = sanitizeIceList(rawList);
        if (hasRelay(cleanServers)) {
          return {
            iceServers: cleanServers,
            ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}),
            provider: 'turnix',
          };
        }
        fallbackReason = 'turnix_empty';
        console.warn('[ice-servers] turnix_empty');
      } else {
        fallbackReason = `turnix_${res.status}`;
        console.warn(`[ice-servers] ${fallbackReason}`);
      }
    } catch (err) {
      fallbackReason = `turnix_${safeErrorTag(err)}`;
      console.warn(`[ice-servers] ${fallbackReason}`);
    }
  }

  // 2. Automatic Fallback — Metered
  const meteredApp = env.METERED_APP_NAME?.trim();
  const meteredKey = env.METERED_API_KEY?.trim();
  if (meteredApp && meteredKey && /^[a-zA-Z0-9-]+$/.test(meteredApp)) {
    const { signal, cleanup } = makeTimeoutSignal(meteredTimeoutMs);
    try {
      const endpoint = `https://${encodeURIComponent(meteredApp)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredKey)}`;
      const res = await fetchImpl(endpoint, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal,
      });
      if (res.ok) {
        const data = (await res.json()) as unknown;
        const rawList = Array.isArray(data)
          ? data
          : data &&
              typeof data === 'object' &&
              Array.isArray((data as { iceServers?: unknown }).iceServers)
            ? (data as { iceServers: unknown[] }).iceServers
            : [];
        const meteredServers = sanitizeIceList(rawList);
        if (hasRelay(meteredServers)) {
          const combined: IceServerEntry[] = [];
          appendUniqueServers(combined, DEFAULT_STUN_SERVERS);
          appendUniqueServers(combined, meteredServers);
          return {
            iceServers: combined,
            provider: 'metered',
            ...(fallbackReason ? { fallbackReason } : {}),
          };
        }
      } else {
        const reason = `metered_${res.status}`;
        console.warn(`[ice-servers] ${reason}`);
        if (!fallbackReason) fallbackReason = reason;
      }
    } catch (err) {
      const reason = `metered_${safeErrorTag(err)}`;
      console.warn(`[ice-servers] ${reason}`);
      if (!fallbackReason) fallbackReason = reason;
    } finally {
      cleanup();
    }
  }

  // 3. Final Fallback — Free STUN
  const stunList: IceServerEntry[] = [];
  appendUniqueServers(stunList, DEFAULT_STUN_SERVERS);
  const customStun = env.STUN_URL?.trim();
  if (customStun) {
    appendUniqueServers(stunList, [{ urls: customStun }]);
  }
  return {
    iceServers: stunList,
    provider: 'stun',
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

/**
 * Backward-compatible helper returning only the resolved ICE servers array.
 */
export async function resolveDynamicIceServers(
  env: IceServerEnv,
  fetchImpl: typeof fetch = fetch
): Promise<IceServerEntry[]> {
  const result = await resolveIceServersWithMeta(env, {}, fetchImpl);
  return result.iceServers;
}
