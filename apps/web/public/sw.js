// Almost Real PWA service worker: cache app shell only; no telemetry, no external reporting.
const CACHE = 'almost-real-shell-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.svg'];
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => undefined),
  );
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') return;
  event.respondWith(fetch(req).catch(() => caches.match(req).then((r) => r || caches.match('/'))));
});
self.addEventListener('push', (event) => {
  let payload = { title: 'Almost Real', body: '她给你发了一条消息' };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    // 非 JSON 推送就显示默认提醒
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, { body: payload.body, icon: '/icons/icon-192.svg' }),
  );
});
