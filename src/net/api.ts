export interface CreateRoomResponse {
  code: string;
  token: string;
  expiresAt: number;
  ttlSeconds: number;
}

export interface JoinRoomResponse {
  ok: true;
  code: string;
  token: string;
  expiresAt: number;
  peerCount: number;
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

export async function verifyFourDigitRoom(code: string): Promise<JoinRoomResponse> {
  const res = await fetch('/api/rooms/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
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

export function buildSignalingWsUrl(code: string, name: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${proto}//${window.location.host}/api/rooms/${encodeURIComponent(code)}/ws`);
  url.searchParams.set('name', name);
  return url.toString();
}

export async function fetchIceServers(): Promise<RTCIceServer[]> {
  try {
    const res = await fetch('/api/ice', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as { iceServers?: RTCIceServer[] };
    return Array.isArray(data.iceServers) ? data.iceServers : [];
  } catch {
    return [];
  }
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
