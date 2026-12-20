const CACHE_NAME = 'jangamavaani-studio-2026-v8b';
const SHELL_URLS = [
  '/',
  '/manifest.json',
  '/og-card.png',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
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
    const isStandalonePage = /^\/(ash|rooms|chess|german)\/?$/.test(url.pathname);
    if (isStandalonePage) {
      event.respondWith(
        fetch(event.request).catch(() =>
          caches.match(event.request).then((cached) => cached || Response.error())
        )
      );
      return;
    }
    const isBaseShell = url.pathname === '/' && !url.searchParams.has('code') && !url.searchParams.has('open');
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (isBaseShell && res.ok && res.headers.get('Content-Type')?.includes('text/html')) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((res) => {
        const ct = res.headers.get('Content-Type') || '';
        if (
          res.ok &&
          !ct.includes('text/html') &&
          (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/hardware/') || url.pathname.startsWith('/audio/') || url.pathname === '/og-card.png')
        ) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return res;
      });
    })
  );
});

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
  const targetUrl =
    typeof event.notification?.data?.url === 'string' && event.notification.data.url.startsWith('/')
      ? event.notification.data.url
      : '/?open=comms';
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
