/* ==========================================================================
   AFRISTORY WORKBOX SERVICE WORKER
   File: public/sw.js
   Caching Rules (Blueprint Section 9):
   • Versioned JS, CSS, Fonts      -> CacheFirst
   • Public Thumbnails             -> CacheFirst with expiration
   • Public Feeds & Stories        -> StaleWhileRevalidate
   • Auth, Wallet, Payments        -> NetworkOnly (NEVER cached)
   • Video & Export Downloads      -> NetworkOnly (NO automatic precaching)
   ========================================================================== */

const CACHE_VERSION = 'v20261209';
const CACHES = {
  js: `afristory-js-${CACHE_VERSION}`,
  css: `afristory-css-${CACHE_VERSION}`,
  fonts: `afristory-fonts-${CACHE_VERSION}`,
  thumbnails: `afristory-thumbs-${CACHE_VERSION}`,
  feeds: `afristory-feeds-${CACHE_VERSION}`,
  stories: `afristory-stories-${CACHE_VERSION}`
};

// Load Google Workbox CDN safely with native fallback if offline/restricted
try {
  importScripts('https://storage.googleapis.com/workbox-cdn/releases/7.1.0/workbox-sw.js');
} catch (_) {}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const validCacheNames = new Set(Object.values(CACHES));
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key.startsWith('afristory-') && !validCacheNames.has(key)) {
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      )
    ).then(() => self.clients.claim())
  );
});

function isSensitivePrivateRoute(url) {
  const path = url.pathname.toLowerCase();
  return (
    path.startsWith('/api/auth') ||
    path.startsWith('/auth') ||
    path.includes('/login') ||
    path.includes('/register') ||
    path.includes('/logout') ||
    path.startsWith('/api/wallet') ||
    path.includes('/wallet') ||
    path.includes('/coins') ||
    path.includes('/earnings') ||
    path.startsWith('/api/payment') ||
    path.startsWith('/api/paystack') ||
    path.includes('/paystack') ||
    path.includes('/withdraw') ||
    path.startsWith('/api/admin') ||
    path.startsWith('/api/creators/me')
  );
}

function isVideoOrExportRoute(request, url) {
  const path = url.pathname.toLowerCase();
  if (request.headers.has('range')) return true;
  if (path.startsWith('/api/export/')) return true;
  if (path.startsWith('/stream/') || path.includes('/hls/')) return true;
  return /\.(mp4|m4s|ts|m3u8|webm|mkv|mov)(\?|$)/i.test(path);
}

if (self.workbox) {
  const { registerRoute } = self.workbox.routing;
  const { CacheFirst, StaleWhileRevalidate, NetworkOnly } = self.workbox.strategies;
  const { ExpirationPlugin } = self.workbox.expiration;
  const { CacheableResponsePlugin } = self.workbox.cacheableResponse;

  // 1. Auth, Wallet, Payments -> strictly NetworkOnly
  registerRoute(
    ({ url }) => isSensitivePrivateRoute(url),
    new NetworkOnly()
  );

  // 2. Video streams & Export files -> strictly NetworkOnly (no automatic caching)
  registerRoute(
    ({ request, url }) => isVideoOrExportRoute(request, url),
    new NetworkOnly()
  );

  // 3. Versioned JavaScript -> CacheFirst
  registerRoute(
    ({ request, url }) =>
      request.destination === 'script' || /\.js(\?|$)/i.test(url.pathname),
    new CacheFirst({
      cacheName: CACHES.js,
      plugins: [
        new CacheableResponsePlugin({ statuses: [0, 200] }),
        new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 4. Versioned CSS -> CacheFirst
  registerRoute(
    ({ request, url }) =>
      request.destination === 'style' || /\.css(\?|$)/i.test(url.pathname),
    new CacheFirst({
      cacheName: CACHES.css,
      plugins: [
        new CacheableResponsePlugin({ statuses: [0, 200] }),
        new ExpirationPlugin({ maxEntries: 40, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 5. Fonts -> CacheFirst
  registerRoute(
    ({ request, url }) =>
      request.destination === 'font' || /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(url.pathname),
    new CacheFirst({
      cacheName: CACHES.fonts,
      plugins: [
        new CacheableResponsePlugin({ statuses: [0, 200] }),
        new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 60 * 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 6. Public Thumbnails -> CacheFirst with expiration
  registerRoute(
    ({ request, url }) =>
      request.destination === 'image' ||
      /\.(avif|webp|jpe?g|png|gif|svg|ico)(\?|$)/i.test(url.pathname) ||
      url.hostname.includes('res.cloudinary.com'),
    new CacheFirst({
      cacheName: CACHES.thumbnails,
      plugins: [
        new CacheableResponsePlugin({ statuses: [0, 200] }),
        new ExpirationPlugin({ maxEntries: 150, maxAgeSeconds: 7 * 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 7. Public Written Stories -> StaleWhileRevalidate
  registerRoute(
    ({ request, url }) =>
      request.method === 'GET' &&
      (url.pathname.startsWith('/api/stories') || url.pathname.startsWith('/api/chapters')),
    new StaleWhileRevalidate({
      cacheName: CACHES.stories,
      plugins: [
        new CacheableResponsePlugin({ statuses: [200] }),
        new ExpirationPlugin({ maxEntries: 80, maxAgeSeconds: 7 * 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 8. Public Feeds & Series Catalogs -> StaleWhileRevalidate
  registerRoute(
    ({ request, url }) =>
      request.method === 'GET' &&
      (url.pathname.startsWith('/api/feed') ||
        url.pathname.startsWith('/api/series') ||
        url.pathname.startsWith('/api/trending')),
    new StaleWhileRevalidate({
      cacheName: CACHES.feeds,
      plugins: [
        new CacheableResponsePlugin({ statuses: [200] }),
        new ExpirationPlugin({ maxEntries: 50, maxAgeSeconds: 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );
} else {
  // Native fallback when Workbox CDN is offline/blocked
  self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    if (isSensitivePrivateRoute(url) || isVideoOrExportRoute(req, url)) {
      return; // NetworkOnly
    }

    if (
      req.destination === 'script' ||
      req.destination === 'style' ||
      req.destination === 'font' ||
      req.destination === 'image'
    ) {
      const targetCache = req.destination === 'image'
        ? CACHES.thumbnails
        : req.destination === 'style'
          ? CACHES.css
          : req.destination === 'font'
            ? CACHES.fonts
            : CACHES.js;

      event.respondWith(
        caches.open(targetCache).then((cache) =>
          cache.match(req).then((cached) => {
            if (cached) return cached;
            return fetch(req).then((netRes) => {
              if (netRes && netRes.ok) {
                cache.put(req, netRes.clone());
              }
              return netRes;
            });
          })
        )
      );
    }
  });
}
