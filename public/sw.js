/**
 * Security-First PWA Service Worker for IndiaMART CRM
 *
 * Security model:
 * - Caches ONLY immutable Vite static JS/CSS bundles (/assets/*) and static app icons.
 * - NEVER caches HTML/navigation responses, Firebase/Firestore requests, Auth tokens,
 *   Google Apps Script endpoints, or any dynamic CRM data.
 * - Provides a branded offline reconnect fallback page when offline navigation fails.
 */

const SHELL_CACHE = 'indimart-shell-v5';
const STATIC_ASSET_PATHS = new Set([
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
]);

function isImmutableStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/assets/')) return true;
  return STATIC_ASSET_PATHS.has(url.pathname);
}

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#070d18" />
  <title>Offline · IndiaMART CRM</title>
  <style>
    body {
      margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
      background: #070d18; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif;
      padding: 24px; box-sizing: border-box; text-align: center;
    }
    .card {
      max-width: 360px; width: 100%; background: #0e172a; border: 1px solid rgba(255,255,255,0.1);
      border-radius: 18px; padding: 28px 22px; box-shadow: 0 20px 50px rgba(0,0,0,0.6);
    }
    .badge {
      width: 52px; height: 52px; border-radius: 14px; margin: 0 auto 14px;
      background: linear-gradient(135deg, #10b981, #059669); display: flex;
      align-items: center; justify-content: center; font-weight: 800; font-size: 18px; color: #fff;
    }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 800; }
    p { margin: 0 0 20px; font-size: 13px; color: #94a3b8; line-height: 1.5; }
    a.btn {
      display: inline-block; width: 100%; box-sizing: border-box; padding: 12px 16px;
      background: linear-gradient(135deg, #10b981, #059669); color: #fff; text-decoration: none;
      border-radius: 10px; font-weight: 700; font-size: 14px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">IM</div>
    <h1>You Are Offline</h1>
    <p>IndiaMART CRM stays zero-cache for data security. Reconnect to mobile data or Wi-Fi to load your live Firebase leads &amp; invoices.</p>
    <a class="btn" href="">Retry Connection</a>
  </div>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(['/favicon.svg', '/icon-192.png', '/icon-512.png']).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== SHELL_CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: strictly network-only for fresh auth/HTML, branded offline fallback on failure
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => new Response(OFFLINE_HTML, {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }))
    );
    return;
  }

  // Immutable hashed JS/CSS chunks & app icons only (zero CRM/API data)
  if (isImmutableStaticAsset(url)) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // All API/Firebase/Apps Script/other requests pass straight to network
  event.respondWith(fetch(event.request));
});
