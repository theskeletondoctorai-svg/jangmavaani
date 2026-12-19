const PROD_ORIGIN = 'https://jangamavaani.theskeletondoctorai.workers.dev';

// A reverse proxy may send a different host and protocol to the Worker.
// Take the browser-facing origin from the deployment configuration.
export function configuredOrigin(value?: string): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:')
      return new URL(url.origin);
  } catch {
    // Ignore malformed deployment settings.
  }
}

export function isAllowedOrigin(
  origin: string | null,
  requestUrl?: URL,
  publicUrl?: URL
): boolean {
  if (!origin) return true; // Same-origin navigations or direct health probes
  if (origin === PROD_ORIGIN || origin === publicUrl?.origin) return true;
  if (
    requestUrl &&
    origin === requestUrl.origin &&
    requestUrl.hostname !== 'jangamavaani.theskeletondoctorai.workers.dev'
  ) {
    return true; // Local dev LAN/Wi-Fi origin (e.g. wrangler dev --ip 0.0.0.0)
  }
  try {
    const u = new URL(origin);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function buildCorsHeaders(
  request: Request,
  publicUrl?: URL
): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !isAllowedOrigin(origin, new URL(request.url), publicUrl)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function buildSecurityHeaders(
  request: Request,
  publicUrl?: URL
): Record<string, string> {
  const url = new URL(request.url);
  const isProd =
    url.hostname === 'jangamavaani.theskeletondoctorai.workers.dev';
  const connectExtra = isProd
    ? ''
    : ` ws://${url.host} wss://${url.host} ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:*`;

  const publicSocket = publicUrl
    ? ` ${publicUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${publicUrl.host}`
    : '';

  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob: data:",
      `connect-src 'self' ${PROD_ORIGIN} wss://jangamavaani.theskeletondoctorai.workers.dev https://www.youtube.com${connectExtra}${publicSocket}`,
      'frame-src https://www.youtube-nocookie.com',
      "worker-src 'self' blob:",
      "manifest-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; '),
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy':
      'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=(), bluetooth=()',
  };
}

export function withSecurityHeaders(
  response: Response,
  request: Request,
  publicUrl?: URL
): Response {
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(
    buildSecurityHeaders(request, publicUrl)
  )) {
    headers.set(k, v);
  }
  for (const [k, v] of Object.entries(buildCorsHeaders(request, publicUrl))) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function boundedBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('Content-Length')) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { void reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

export async function readBoundedJson<T>(
  request: Request,
  maxBytes = 2048
): Promise<
  { ok: true; data: T } | { ok: false; status: number; error: string }
> {
  try {
    const bytes = await boundedBody(request, maxBytes);
    if (!bytes) return { ok: false, status: 413, error: 'Request payload too large.' };
    const raw = new TextDecoder().decode(bytes).trim();
    const data = raw ? JSON.parse(raw) : {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
    return { ok: true, data };
  } catch {
    return { ok: false, status: 400, error: 'Expected a JSON object.' };
  }
}
