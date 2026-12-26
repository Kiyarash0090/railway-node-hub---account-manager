// Lightweight service worker for the Cloudflare hub: network-first
// navigation (never serve a stale shell), cache-first hashed assets,
// /api/* always network. A new deploy installs a waiting worker and
// the in-app banner (UpdatePrompt) offers the update.
const CACHE = 'railway-hub-cf-v1';

self.addEventListener('install', () => {
  // Wait for the user's tap on the update banner (SKIP_WAITING).
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/index.html')),
    );
    return;
  }
  event.respondWith((async () => {
    const cached = await caches.match(event.request);
    if (cached) return cached;
    const res = await fetch(event.request);
    if (res.ok) {
      const cache = await caches.open(CACHE);
      cache.put(event.request, res.clone());
    }
    return res;
  })());
});
