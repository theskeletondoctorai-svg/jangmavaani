export interface CreateRoomResponse {
  code: string;
  token: string;
  ticket?: string;
  ticketExpiresAt?: number;
  expiresAt: number;
  ttlSeconds: number;
}

export interface JoinRoomResponse {
  ok: true;
  code: string;
  token: string;
  ticket?: string;
  ticketExpiresAt?: number;
  expiresAt: number;
  peerCount: number;
}

let activeRoomTicket = '';

export function setActiveRoomTicket(ticket: string): void {
  activeRoomTicket = typeof ticket === 'string' ? ticket.trim() : '';
}

export function getActiveRoomTicket(): string {
  return activeRoomTicket;
}

export class ApiRateLimitError extends Error {
  readonly retryAfterSec: number;
  constructor(message: string, retryAfterSec: number) {
    super(message);
    this.name = 'ApiRateLimitError';
    this.retryAfterSec = retryAfterSec;
  }
}

export async function createFourDigitRoom(): Promise<CreateRoomResponse> {
  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  });
  const data = (await res.json().catch(() => ({}))) as Partial<CreateRoomResponse> & { error?: string };
  if (!res.ok || !data.code || !data.token) {
    throw new Error(data.error ?? 'Could not allocate a 4-digit room right now.');
  }
  return data as CreateRoomResponse;
}

export function readAllowCustomCodes(): boolean {
  try {
    return localStorage.getItem('jv.allowCustomCodes') !== 'off';
  } catch {
    return true;
  }
}

export async function verifyFourDigitRoom(code: string): Promise<JoinRoomResponse> {
  const res = await fetch('/api/rooms/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, allowCustom: readAllowCustomCodes() }),
  });

  const data = (await res.json().catch(() => ({}))) as Partial<JoinRoomResponse> & {
    error?: string;
    retryAfterSec?: number;
    remainingAttempts?: number;
  };

  if (res.status === 429) {
    const retry = Math.max(1, Number(data.retryAfterSec ?? res.headers.get('Retry-After') ?? 60));
    throw new ApiRateLimitError(
      data.error ?? `Too many invalid attempts. Try again in ${retry}s.`,
      retry
    );
  }

  if (!res.ok || !data.ok) {
    const suffix =
      typeof data.remainingAttempts === 'number'
        ? ` (${data.remainingAttempts} attempt${data.remainingAttempts === 1 ? '' : 's'} left before cooldown)`
        : '';
    throw new Error((data.error ?? 'Unable to join room.') + suffix);
  }

  return data as JoinRoomResponse;
}

const CLIENT_ID_KEY = 'jv.tabClientId';

export function getOrCreateTabClientId(): string {
  try {
    const existing = window.sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,48}$/.test(existing)) return existing;
    const generated = `c_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    window.sessionStorage.setItem(CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    return `c_${Math.random().toString(36).slice(2, 14)}`;
  }
}

export function buildSignalingWsUrl(code: string, name: string, ticket?: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${proto}//${window.location.host}/api/rooms/${encodeURIComponent(code)}/ws`);
  url.searchParams.set('name', name);
  url.searchParams.set('clientId', getOrCreateTabClientId());
  const activeTicket = (ticket ?? activeRoomTicket).trim();
  if (activeTicket) url.searchParams.set('ticket', activeTicket);
  return url.toString();
}

export const FALLBACK_STUN: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.cloudflare.com:443' },
  { urls: 'stun:stun.l.google.com:19302' },
];

export interface IceConfigResult {
  iceServers: RTCIceServer[];
  expiresAt?: string | number;
  expiresAtMs: number | null;
  unauthorized?: boolean;
}

export function parseExpiresAtMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Treat 10-digit values as Unix seconds, larger values as Unix milliseconds
    return raw < 10_000_000_000 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 10_000_000_000 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function isIceConfigExpiringSoon(
  expiresAtMs: number | null,
  nowMs = Date.now(),
  thresholdMs = 60_000
): boolean {
  if (expiresAtMs === null) return false;
  return expiresAtMs - nowMs < thresholdMs;
}

/**
 * Fetches ICE/TURN servers strictly into memory (never stored in localStorage).
 */
export async function fetchIceConfig(ticket?: string): Promise<IceConfigResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const activeTicket = (ticket ?? activeRoomTicket).trim();
    const res = await fetch('/api/ice-servers', {
      cache: 'no-store',
      signal: controller.signal,
      ...(activeTicket ? { headers: { 'X-Room-Ticket': activeTicket } } : {}),
    });
    if (!res.ok) {
      return {
        iceServers: FALLBACK_STUN,
        expiresAtMs: null,
        ...(res.status === 401 ? { unauthorized: true } : {}),
      };
    }
    const data = (await res.json()) as {
      iceServers?: RTCIceServer[];
      expiresAt?: string | number;
    };
    const iceServers =
      Array.isArray(data.iceServers) && data.iceServers.length > 0
        ? data.iceServers
        : FALLBACK_STUN;
    return {
      iceServers,
      ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}),
      expiresAtMs: parseExpiresAtMs(data.expiresAt),
    };
  } catch {
    return { iceServers: FALLBACK_STUN, expiresAtMs: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchIceServers(): Promise<RTCIceServer[]> {
  const cfg = await fetchIceConfig();
  return cfg.iceServers;
}

export function buildRoomShareUrl(code: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('code', code);
  return url.toString();
}

export function parseDeepLinkCode(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('code') ?? params.get('room') ?? '';
  const digits = raw.replace(/\D/g, '');
  return digits.length === 4 ? digits : '';
}
