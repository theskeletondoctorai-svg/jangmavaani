/**
 * Short-lived HMAC-SHA256 signed room ticket (5-minute TTL, bound to `code` + `exp`).
 * Pure Web Crypto API (works identically in Cloudflare Workers and Node 22+).
 */

export const ROOM_TICKET_TTL_MS = 5 * 60_000;

export interface RoomTicketPayload {
  code: string;
  exp: number;
}

export type VerifyTicketResult =
  | { ok: true; code: string; exp: number }
  | { ok: false; reason: 'missing' | 'malformed' | 'bad_sig' | 'expired' | 'code_mismatch' };

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  try {
    const bin = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signRoomTicket(
  secret: string,
  code: string,
  nowMs = Date.now(),
  ttlMs = ROOM_TICKET_TTL_MS
): Promise<{ ticket: string; expiresAt: number }> {
  const expiresAt = nowMs + ttlMs;
  const payloadBytes = new TextEncoder().encode(JSON.stringify({ code, exp: expiresAt }));
  const payloadB64 = toBase64Url(payloadBytes);
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return {
    ticket: `${payloadB64}.${toBase64Url(new Uint8Array(sigBuf))}`,
    expiresAt,
  };
}

export async function verifyRoomTicket(
  secret: string,
  ticket: string | null | undefined,
  expectedCode?: string,
  nowMs = Date.now()
): Promise<VerifyTicketResult> {
  if (!ticket || typeof ticket !== 'string') return { ok: false, reason: 'missing' };
  const parts = ticket.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };

  const sigBytes = fromBase64Url(parts[1]);
  if (!sigBytes || sigBytes.length !== 32) return { ok: false, reason: 'malformed' };

  const key = await importHmacKey(secret);
  const validSig = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    new TextEncoder().encode(parts[0])
  );
  if (!validSig) return { ok: false, reason: 'bad_sig' };

  const payloadBytes = fromBase64Url(parts[0]);
  if (!payloadBytes) return { ok: false, reason: 'malformed' };
  let parsed: Partial<RoomTicketPayload>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<RoomTicketPayload>;
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (
    typeof parsed.code !== 'string' ||
    !/^\d{4}$/.test(parsed.code) ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  if (parsed.exp <= nowMs) return { ok: false, reason: 'expired' };
  if (expectedCode && parsed.code !== expectedCode) return { ok: false, reason: 'code_mismatch' };
  return { ok: true, code: parsed.code, exp: parsed.exp };
}
