const CACHE_NAME = 'jangamavaani-studio-2026-v13';
const SHELL_URLS = [
  '/manifest.json',
  '/og-card.png',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // Never skipWaiting() unconditionally mid-call; main.ts sends ACTIVATE when idle.
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('jangamavaani-studio-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'ACTIVATE') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (event.request.headers.get('Upgrade')?.toLowerCase() === 'websocket') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return;

  if (event.request.mode === 'navigate') {
    // Never cache invitations, preview metadata or error pages as the app shell.
    const base = url.pathname === '/' && !url.search;
    event.respondWith((async () => {
      let response;
      try {
        response = await fetch(event.request, { cache: 'no-store' });
      } catch {
        if (url.pathname !== '/' && url.pathname !== '/index.html') return Response.error();
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match('/')) || Response.error();
      }
      if (base && response.status === 200 && !response.redirected &&
          /^text\/html\b/i.test(response.headers.get('Content-Type') || '')) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put('/', copy)).catch(() => {}));
      }
      return response;
    })());
    return;
  }

  // Cache-first is safe for content-addressed files only. Bypass unversioned
  // scripts, the service worker itself, partial media responses and documents.
  const hashed = /^\/assets\/[^/]+-[\w-]{8}\.(?:m?js|css|woff2|svg|png|jpe?g|webp|wasm)$/i.test(url.pathname);
  const media = /^\/(?:icons|hardware|audio)\/.*\.(?:svg|png|webp|mp3|wav|ogg)$/i.test(url.pathname)
    || SHELL_URLS.includes(url.pathname);
  if ((!hashed && !media) || url.search || event.request.headers.has('Range')) return;
  event.respondWith((async () => {
    let cache;
    try {
      cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(event.request);
      if (cached) return cached;
    } catch {
      // Storage can be disabled or full. Keep the online app usable.
      cache = null;
    }
    const response = await fetch(event.request);
    if (cache && response.status === 200 && !response.redirected &&
        !/^text\/html\b/i.test(response.headers.get('Content-Type') || '') &&
        !/\bno-store\b/i.test(response.headers.get('Cache-Control') || '')) {
      event.waitUntil(cache.put(event.request, response.clone()).catch(() => {}));
    }
    return response;
  })());
});

function safeTarget(path) {
  if (typeof path === 'string' && path.startsWith('/')) {
    try {
      const url = new URL(path, self.location.origin);
      if (url.origin === self.location.origin) return url.href;
    } catch { /* Fall back to the inbox. */ }
  }
  return '/?open=comms';
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Jangamavaani',
    body: 'New activity in Signal Studio.',
    url: '/?open=comms',
    tag: 'jv-general',
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' ? parsed.title.slice(0, 80) : payload.title,
          body: typeof parsed.body === 'string' ? parsed.body.slice(0, 180) : payload.body,
          url: typeof parsed.url === 'string' && parsed.url.startsWith('/') ? parsed.url : payload.url,
          tag: typeof parsed.tag === 'string' ? parsed.tag.slice(0, 48) : payload.tag,
        };
      }
    }
  } catch {
    // Use fallback payload
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: payload.tag,
      renotify: true,
      data: { url: payload.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = safeTarget(event.notification?.data?.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.navigate(targetUrl).then(() => client.focus()).catch(() => client.focus());
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
