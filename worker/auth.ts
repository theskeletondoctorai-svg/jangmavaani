export const SESSION_COOKIE_NAME = 'jv_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_MEDIA_UPLOAD_BYTES = 300 * 1024;
export const MAX_VOICE_UPLOAD_BYTES = 250 * 1024;
export const MAX_AVATAR_UPLOAD_BYTES = 64 * 1024;
export const MAX_GROUP_MEMBERS = 10;
export const MAX_DM_BODY_LENGTH = 1000;
export const MAX_STATUS_TEXT_LENGTH = 48;
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'system',
  'ash',
  'jangamavaani',
  'jangamavani',
  'root',
  'support',
  'moderator',
  'mod',
  'staff',
  'security',
  'api',
  'null',
  'undefined',
]);

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  password_salt: string;
  avatar_key: string | null;
  status_text?: string | null;
  created_at: number;
}

export interface AuthenticatedUser {
  id: string;
  username: string;
  displayName: string;
  avatarKey: string | null;
  statusText: string | null;
}

export interface UserMemoryPayload {
  german: Record<string, unknown>;
  chess: Record<string, unknown>;
  preferences: Record<string, unknown>;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function constantTimeEqualHex(aHex: string, bHex: string): boolean {
  const a = hexToBytes(aHex);
  const b = hexToBytes(bHex);
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function validateUsername(raw: unknown):
  | { ok: true; username: string }
  | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Username is required.' };
  }
  const normalized = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!USERNAME_RE.test(normalized)) {
    return {
      ok: false,
      error: 'Username must be 3–20 lowercase letters, numbers, or underscores.',
    };
  }
  if (RESERVED_USERNAMES.has(normalized)) {
    return { ok: false, error: 'That username is reserved.' };
  }
  return { ok: true, username: normalized };
}

export function validateDisplayName(raw: unknown):
  | { ok: true; displayName: string }
  | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Display name is required.' };
  }
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 1 || cleaned.length > 32) {
    return { ok: false, error: 'Display name must be 1–32 characters.' };
  }
  return { ok: true, displayName: cleaned };
}

export function validatePassword(raw: unknown):
  | { ok: true; password: string }
  | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 128) {
    return { ok: false, error: 'Password must be between 8 and 128 characters.' };
  }
  return { ok: true, password: raw };
}

export async function hashPassword(
  password: string,
  saltHex?: string
): Promise<{ hashHex: string; saltHex: string }> {
  const salt = saltHex
    ? hexToBytes(saltHex)
    : crypto.getRandomValues(new Uint8Array(16));
  if (!salt || salt.length !== 16) {
    throw new Error('Invalid password salt');
  }
  const enc = new TextEncoder().encode(password);
  const key = await crypto.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    key,
    256
  );
  return {
    hashHex: bytesToHex(new Uint8Array(bits)),
    saltHex: bytesToHex(salt),
  };
}

export async function verifyPassword(
  password: string,
  storedHashHex: string,
  storedSaltHex: string
): Promise<boolean> {
  if (!storedHashHex || !storedSaltHex) return false;
  try {
    const derived = await hashPassword(password, storedSaltHex);
    return constantTimeEqualHex(derived.hashHex, storedHashHex);
  } catch {
    return false;
  }
}

export function generateSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return bytesToHex(new Uint8Array(digest));
}

export function parseCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(token: string, requestUrl: URL, maxAgeSec: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  const isLocalHttp =
    requestUrl.protocol === 'http:' &&
    (requestUrl.hostname === 'localhost' || requestUrl.hostname === '127.0.0.1');
  if (requestUrl.protocol === 'https:' || !isLocalHttp) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function validateStatusText(raw: unknown):
  | { ok: true; statusText: string | null }
  | { ok: false; error: string } {
  if (raw === null || raw === '') return { ok: true, statusText: null };
  if (typeof raw !== 'string') return { ok: false, error: 'Status text must be text.' };
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length > MAX_STATUS_TEXT_LENGTH) {
    return { ok: false, error: `Status line must be ${MAX_STATUS_TEXT_LENGTH} characters or fewer.` };
  }
  return { ok: true, statusText: cleaned || null };
}

export function validateGroupName(raw: unknown):
  | { ok: true; name: string }
  | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Group name is required.' };
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 1 || cleaned.length > 40) {
    return { ok: false, error: 'Group name must be 1–40 characters.' };
  }
  return { ok: true, name: cleaned };
}

export function validateGroupEmoji(raw: unknown): string {
  if (typeof raw !== 'string') return '⚡';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) return '⚡';
  return Array.from(cleaned).slice(0, 2).join('');
}

export function detectAudioMagicBytes(
  bytes: Uint8Array
): { mime: 'audio/webm' | 'audio/ogg' | 'audio/mp4'; ext: 'webm' | 'ogg' | 'mp4' } | null {
  if (bytes.length < 12) return null;
  // WebM / EBML: 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { mime: 'audio/webm', ext: 'webm' };
  }
  // OggS: 4F 67 67 53
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return { mime: 'audio/ogg', ext: 'ogg' };
  }
  // MP4 / M4A: bytes 4..7 == 'ftyp'
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return { mime: 'audio/mp4', ext: 'mp4' };
  }
  return null;
}

export function detectImageMagicBytes(
  bytes: Uint8Array
): { mime: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

export function canonicalConversationPair(userId1: string, userId2: string): [string, string] {
  return userId1 < userId2 ? [userId1, userId2] : [userId2, userId1];
}

function safeJsonParseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore corrupt JSON
  }
  return {};
}

function sanitizeBoundedJsonSection(
  raw: unknown,
  maxBytes = 24_576
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const serialized = JSON.stringify(raw);
  if (serialized.length > maxBytes) return null;
  return JSON.parse(serialized) as Record<string, unknown>;
}

export function sanitizeUserMemoryPatch(raw: unknown): Partial<UserMemoryPayload> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: Partial<UserMemoryPayload> = {};
  if ('german' in src) {
    const g = sanitizeBoundedJsonSection(src.german);
    if (!g) return null;
    out.german = g;
  }
  if ('chess' in src) {
    const c = sanitizeBoundedJsonSection(src.chess, 8192);
    if (!c) return null;
    out.chess = c;
  }
  if ('preferences' in src) {
    const p = sanitizeBoundedJsonSection(src.preferences, 8192);
    if (!p) return null;
    out.preferences = p;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function parseStoredMemoryRow(row: {
  german_progress_json?: string | null;
  chess_stats_json?: string | null;
  preferences_json?: string | null;
} | null): UserMemoryPayload {
  return {
    german: safeJsonParseObject(row?.german_progress_json),
    chess: safeJsonParseObject(row?.chess_stats_json),
    preferences: safeJsonParseObject(row?.preferences_json),
  };
}

export async function authenticateRequest(
  request: Request,
  db: D1Database
): Promise<AuthenticatedUser | null> {
  const rawToken = parseCookie(request, SESSION_COOKIE_NAME);
  if (!rawToken || rawToken.length > 256) return null;
  const tokenHash = await hashSessionToken(rawToken);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_key, u.status_text, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first<{
      id: string;
      username: string;
      display_name: string;
      avatar_key: string | null;
      status_text?: string | null;
      expires_at: number;
    }>();

  if (!row) return null;
  if (row.expires_at <= now) {
    await db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
    return null;
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarKey: row.avatar_key,
    statusText: row.status_text ?? null,
  };
}

export function isAuthorizedMediaKeyFormat(key: string): boolean {
  return /^(dm|grp|avatar)\/[a-zA-Z0-9-]{8,64}\/[a-zA-Z0-9-]{8,64}\.(png|jpg|webp|webm|ogg|mp4)$/.test(key);
}
