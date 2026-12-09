/* ==========================================================================
   AFRISTORY WORKBOX SERVICE WORKER
   File: public/sw.js
   Caching Rules:
   • Unhashed JS & CSS             -> NetworkFirst (always updates on deploy)
   • Fonts & Public Thumbnails     -> CacheFirst with expiration (0 KB repeat)
   • Public Feeds, Series, Stories -> NetworkFirst (never serves stale data)
   • Auth, Wallet, Payments        -> NetworkOnly (NEVER cached)
   • Video Streams, /media, Export -> NetworkOnly (NEVER cached)
   ========================================================================== */

const CACHE_VERSION = 'v20261209-r2';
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
          if (!validCacheNames.has(key)) {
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
  if (/\/api\/episodes\/[^/]+\/media(\/|$)/i.test(path)) return true;
  if (path.startsWith('/stream/') || path.includes('/hls/')) return true;
  return /\.(mp4|m4s|ts|m3u8|webm|mkv|mov)(\?|$)/i.test(path);
}

if (self.workbox) {
  const { registerRoute } = self.workbox.routing;
  const { CacheFirst, NetworkFirst, NetworkOnly } = self.workbox.strategies;
  const { ExpirationPlugin } = self.workbox.expiration;
  const { CacheableResponsePlugin } = self.workbox.cacheableResponse;

  // 1. Auth, Wallet, Payments -> strictly NetworkOnly
  registerRoute(
    ({ url }) => isSensitivePrivateRoute(url),
    new NetworkOnly()
  );

  // 2. Video streams, /media redirects & Export files -> strictly NetworkOnly
  registerRoute(
    ({ request, url }) => isVideoOrExportRoute(request, url),
    new NetworkOnly()
  );

  // 3. JavaScript -> NetworkFirst so deploys update automatically
  registerRoute(
    ({ request, url }) =>
      request.destination === 'script' || /\.js(\?|$)/i.test(url.pathname),
    new NetworkFirst({
      cacheName: CACHES.js,
      networkTimeoutSeconds: 4,
      plugins: [
        new CacheableResponsePlugin({ statuses: [200] }),
        new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 7 * 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 4. CSS -> NetworkFirst so style updates apply immediately
  registerRoute(
    ({ request, url }) =>
      request.destination === 'style' || /\.css(\?|$)/i.test(url.pathname),
    new NetworkFirst({
      cacheName: CACHES.css,
      networkTimeoutSeconds: 4,
      plugins: [
        new CacheableResponsePlugin({ statuses: [200] }),
        new ExpirationPlugin({ maxEntries: 40, maxAgeSeconds: 7 * 24 * 60 * 60, purgeOnQuotaError: true })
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

  // 6. Public Thumbnails -> CacheFirst with expiration (0 KB repeat image loads)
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

  // 7. Public Written Stories -> NetworkFirst (offline fallback only)
  registerRoute(
    ({ request, url }) =>
      request.method === 'GET' &&
      (url.pathname.startsWith('/api/stories') || url.pathname.startsWith('/api/chapters')),
    new NetworkFirst({
      cacheName: CACHES.stories,
      networkTimeoutSeconds: 5,
      plugins: [
        new CacheableResponsePlugin({ statuses: [200] }),
        new ExpirationPlugin({ maxEntries: 80, maxAgeSeconds: 24 * 60 * 60, purgeOnQuotaError: true })
      ]
    })
  );

  // 8. Public Feeds, Episodes & Series Catalogs -> NetworkFirst (never serves stale data)
  registerRoute(
    ({ request, url }) =>
      request.method === 'GET' &&
      (url.pathname.startsWith('/api/feed') ||
        url.pathname.startsWith('/api/episodes') ||
        url.pathname.startsWith('/api/series') ||
        url.pathname.startsWith('/api/trending')),
    new NetworkFirst({
      cacheName: CACHES.feeds,
      networkTimeoutSeconds: 5,
      plugins: [
        new CacheableResponsePlugin({ statuses: [200] }),
        new ExpirationPlugin({ maxEntries: 50, maxAgeSeconds: 12 * 60 * 60, purgeOnQuotaError: true })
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

    // CacheFirst only for immutable fonts and images
    if (req.destination === 'font' || req.destination === 'image') {
      const targetCache = req.destination === 'image' ? CACHES.thumbnails : CACHES.fonts;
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
      return;
    }

    // NetworkFirst for JS, CSS, and public API feeds so updates always load
    if (
      req.destination === 'script' ||
      req.destination === 'style' ||
      url.pathname.startsWith('/api/')
    ) {
      const targetCache = req.destination === 'script'
        ? CACHES.js
        : req.destination === 'style'
          ? CACHES.css
          : CACHES.feeds;

      event.respondWith(
        fetch(req)
          .then((netRes) => {
            if (netRes && netRes.ok) {
              const copy = netRes.clone();
              caches.open(targetCache).then((cache) => cache.put(req, copy));
            }
            return netRes;
          })
          .catch(() => caches.match(req))
      );
    }
  });
}
