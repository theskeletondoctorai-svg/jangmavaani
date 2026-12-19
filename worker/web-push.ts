/**
 * Zero-dependency Cloudflare Workers-native Web Push (VAPID ES256 + RFC 8291 aes128gcm).
 * Uses strictly standard Web Crypto API (crypto.subtle) — no Node-only `web-push` package.
 */

export interface VapidConfig {
  publicKey: string;
  privateJwk: string;
  subject: string;
}

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

const enc = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str: string): Uint8Array {
  const clean = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, data as BufferSource);
  return new Uint8Array(sig);
}

async function hkdfExpandSingle(
  prk: Uint8Array,
  info: Uint8Array,
  length: number
): Promise<Uint8Array> {
  const t1 = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return t1.slice(0, length);
}

export function resolveVapidConfig(env: {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_SUBJECT?: string;
}): VapidConfig | null {
  const pub = env.VAPID_PUBLIC_KEY?.trim() ?? '';
  const priv = env.VAPID_PRIVATE_JWK?.trim() ?? '';
  if (!pub || !priv) return null;
  const subject = env.VAPID_SUBJECT?.trim() || 'mailto:studio@jangamavaani.local';
  return { publicKey: pub, privateJwk: priv, subject };
}

export async function signVapidJwt(
  endpoint: string,
  config: VapidConfig,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<string> {
  const aud = new URL(endpoint).origin;
  const headerB64 = base64UrlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = base64UrlEncode(
    enc.encode(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: config.subject }))
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const jwk = JSON.parse(config.privateJwk) as JsonWebKey;
  const privKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, enc.encode(signingInput))
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export async function encryptWebPushPayload(
  plaintext: string,
  uaPublicKeyB64: string,
  authSecretB64: string,
  fixedSalt?: Uint8Array,
  fixedSenderKeys?: CryptoKeyPair
): Promise<{ body: Uint8Array; asPublicKey: Uint8Array; salt: Uint8Array }> {
  const uaPublicBytes = base64UrlDecode(uaPublicKeyB64);
  const authSecret = base64UrlDecode(authSecretB64);
  if (uaPublicBytes.byteLength !== 65 || authSecret.byteLength !== 16) {
    throw new Error('Invalid push subscription key material.');
  }

  const uaPubKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const senderPair =
    fixedSenderKeys ??
    ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ])) as CryptoKeyPair);
  const asPublicBytes = new Uint8Array(
    (await crypto.subtle.exportKey('raw', senderPair.publicKey)) as ArrayBuffer
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPubKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      senderPair.privateKey,
      256
    )
  );

  const salt = fixedSalt ?? crypto.getRandomValues(new Uint8Array(16));

  // RFC 8291 Section 3.3
  const prkKey = await hmacSha256(authSecret, ecdhSecret);
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfExpandSingle(prkKey, keyInfo, 32);

  // RFC 8188 Section 2.2 / 2.3
  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpandSingle(prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpandSingle(prk, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, [
    'encrypt',
  ]);
  const padded = concatBytes(enc.encode(plaintext), new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce as BufferSource, tagLength: 128 },
      aesKey,
      padded as BufferSource
    )
  );

  const rs = new Uint8Array([0x00, 0x00, 0x10, 0x00]); // 4096
  const idlen = new Uint8Array([asPublicBytes.byteLength]); // 65
  const body = concatBytes(salt, rs, idlen, asPublicBytes, ciphertext);
  return { body, asPublicKey: asPublicBytes, salt };
}

export async function deliverWebPush(
  sub: PushSubscriptionRow,
  payload: WebPushPayload,
  config: VapidConfig
): Promise<{ status: number; gone: boolean }> {
  const jwt = await signVapidJwt(sub.endpoint, config);
  const { body } = await encryptWebPushPayload(JSON.stringify(payload), sub.p256dh, sub.auth);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '86400',
      Urgency: 'high',
      Authorization: `vapid t=${jwt}, k=${config.publicKey}`,
    },
    body: body as BodyInit,
  });
  return { status: res.status, gone: res.status === 404 || res.status === 410 };
}

export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 16 || endpoint.length > 1024) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function dispatchPushToUsers(
  db: D1Database,
  env: { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_JWK?: string; VAPID_SUBJECT?: string },
  userIds: string[],
  payload: WebPushPayload
): Promise<number> {
  const config = resolveVapidConfig(env);
  if (!config || userIds.length === 0) return 0;

  const uniqueIds = Array.from(new Set(userIds)).slice(0, 20);
  const placeholders = uniqueIds.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${placeholders})`
    )
    .bind(...uniqueIds)
    .all<PushSubscriptionRow>();

  const subs = rows.results ?? [];
  if (subs.length === 0) return 0;

  let delivered = 0;
  const stale: string[] = [];
  await Promise.all(
    subs.map(async (sub) => {
      try {
        const res = await deliverWebPush(sub, payload, config);
        if (res.gone) stale.push(sub.endpoint);
        else if (res.status >= 200 && res.status < 300) delivered++;
      } catch {
        // Non-fatal push error
      }
    })
  );

  for (const endpoint of stale) {
    await db
      .prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`)
      .bind(endpoint)
      .run()
      .catch(() => {});
  }
  return delivered;
}
