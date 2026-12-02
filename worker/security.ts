const PROD_ORIGIN = 'https://jangamavaani.theskeletondoctorai.workers.dev';

export function isAllowedOrigin(origin: string | null, requestUrl?: URL): boolean {
  if (!origin) return true; // Same-origin navigations or direct health probes
  if (origin === PROD_ORIGIN) return true;
  if (requestUrl && origin === requestUrl.origin && requestUrl.hostname !== 'jangamavaani.theskeletondoctorai.workers.dev') {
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

export function buildCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !isAllowedOrigin(origin, new URL(request.url))) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export function buildSecurityHeaders(request: Request): Record<string, string> {
  const url = new URL(request.url);
  const isProd = url.hostname === 'jangamavaani.theskeletondoctorai.workers.dev';
  const connectExtra = isProd
    ? ''
    : ` ws://${url.host} wss://${url.host} ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:*`;

  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob: data:",
      `connect-src 'self' ${PROD_ORIGIN} wss://jangamavaani.theskeletondoctorai.workers.dev${connectExtra}`,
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
    'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()',
  };
}

export function withSecurityHeaders(
  response: Response,
  request: Request,
  extraHeaders?: Record<string, string>
): Response {
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(buildSecurityHeaders(request))) {
    headers.set(k, v);
  }
  for (const [k, v] of Object.entries(buildCorsHeaders(request))) {
    headers.set(k, v);
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function readBoundedJson<T>(
  request: Request,
  maxBytes = 2048
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const cl = request.headers.get('Content-Length');
  if (cl && Number(cl) > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload too large.' };
  }
  const raw = await request.text();
  if (raw.length > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload too large.' };
  }
  if (!raw.trim()) {
    return { ok: true, data: {} as T };
  }
  try {
    return { ok: true, data: JSON.parse(raw) as T };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request body.' };
  }
}
