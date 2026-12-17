/* Cache public application files only. Auth, API responses, Google data and
   document downloads are never handled by this service worker. */
const SHELL = __APP_SHELL__;
const DOCUMENT_TOOLS = __DOCUMENT_TOOLS__;
const CACHE = 'step-shell-__CACHE_VERSION__';
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('step-shell-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
});
self.addEventListener('message', (event) => {
  if (event.data === 'activate-update') self.skipWaiting();
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    event.request.headers.has('authorization')
  )
    return;
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((res) =>
          res.status >= 500 ? caches.match('/index.html').then((cached) => cached || res) : res,
        )
        .catch(() => caches.match('/index.html')),
    );
    return;
  }
  if (url.search) return;
  if (DOCUMENT_TOOLS.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const response = await fetch(event.request);
        if (
          response.ok &&
          !response.redirected &&
          /javascript/i.test(response.headers.get('content-type') || '') &&
          !/no-store|private/i.test(response.headers.get('cache-control') || '')
        ) {
          // Low storage on a phone must never prevent the tool from opening.
          await cache.put(event.request, response.clone()).catch(() => {});
        }
        return response;
      })(),
    );
    return;
  }
  if (!SHELL.includes(url.pathname)) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});
self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch {
      payload = {};
    }
  }
  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'STeP AI';
  const body =
    typeof payload.body === 'string' && payload.body ? payload.body : 'เปิดแอปเพื่อดูรายละเอียดล่าสุด';
  const url = typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/';
  const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : 'step-ai';
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag,
      renotify: true,
      data: { url },
    }),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target =
    event.notification.data &&
    typeof event.notification.data.url === 'string' &&
    event.notification.data.url.startsWith('/')
      ? event.notification.data.url
      : '/';
  const destination = new URL(target, self.location.origin).href;
  const tag = typeof event.notification.tag === 'string' ? event.notification.tag : '';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client && client.url.startsWith(self.location.origin)) {
          if ('postMessage' in client) {
            client.postMessage({ type: 'step-notification-open', url: target, tag });
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(destination);
    }),
  );
});
