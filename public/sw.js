/**
 * Offline-Resilient, Security-First PWA Service Worker for IndiaMART CRM (v8)
 *
 * Security model:
 * - Caches static app shell (HTML shell, manifest, icons, and Vite JS/CSS bundles)
 *   so the CRM opens and generates invoices even with zero mobile network.
 * - NEVER caches Firebase/Firestore network responses, Auth tokens, Google Apps Script
 *   endpoints, or any dynamic API payloads.
 * - Live CRM data & offline writes live inside Firebase Auth + Firestore's authenticated
 *   IndexedDB persistentLocalCache and remain gated by Biometric / PIN / 2FA lock.
 */

const SHELL_CACHE = 'indimart-shell-v8';
const CORE_SHELL_PATHS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/qrcode.min.js',
];

function isImmutableStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/assets/')) return true;
  return CORE_SHELL_PATHS.includes(url.pathname);
}

const OFFLINE_FALLBACK_HTML = `<!doctype html>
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
    <h1>First-Time Setup Needs Network</h1>
    <p>Open the app once while connected to Wi-Fi or mobile data so your offline app shell and encrypted database can initialize.</p>
    <a class="btn" href="/">Retry Connection</a>
  </div>
</body>
</html>`;

async function precacheShellAndAssets() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.allSettled(
    CORE_SHELL_PATHS.map(async (path) => {
      try {
        const res = await fetch(path, { cache: 'reload' });
        if (res && res.ok) await cache.put(path, res);
      } catch { /* ignore individual failures */ }
    })
  );

  try {
    const manifestRes = await fetch('/sw-precache.json', { cache: 'no-store' });
    if (manifestRes && manifestRes.ok) {
      const data = await manifestRes.json();
      const assets = Array.isArray(data?.assets) ? data.assets : [];
      await Promise.allSettled(
        assets.map(async (assetUrl) => {
          try {
            const existing = await cache.match(assetUrl);
            if (existing) return;
            const res = await fetch(assetUrl);
            if (res && res.ok && res.type === 'basic') {
              await cache.put(assetUrl, res);
            }
          } catch { /* ignore */ }
        })
      );
    }
  } catch { /* ignore in dev or missing manifest */ }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheShellAndAssets().then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== SHELL_CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'GET_SW_STATUS' && event.ports?.[0]) {
    caches.open(SHELL_CACHE)
      .then((cache) => cache.keys())
      .then((keys) => {
        event.ports[0].postMessage({ version: SHELL_CACHE, cachedCount: keys.length });
      })
      .catch(() => {
        event.ports[0].postMessage({ version: SHELL_CACHE, cachedCount: 0 });
      });
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'indimart-crm-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => client.postMessage({ type: 'APP_BACKGROUND_SYNC' }));
      })
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus();
          if (targetUrl !== '/' && 'navigate' in client) return client.navigate(targetUrl);
          return client;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return null;
    })
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: Network-First for fresh HTML deployments, falling back to cached SPA shell offline
  if (event.request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const networkRes = await fetch(event.request);
        if (networkRes && networkRes.ok && networkRes.type === 'basic') {
          const cache = await caches.open(SHELL_CACHE);
          cache.put('/', networkRes.clone()).catch(() => {});
        }
        return networkRes;
      } catch {
        const cache = await caches.open(SHELL_CACHE);
        const cachedShell = (await cache.match('/')) || (await cache.match('/index.html'));
        if (cachedShell) return cachedShell;
        return new Response(OFFLINE_FALLBACK_HTML, {
          status: 503,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
    })());
    return;
  }

  // Static hashed JS/CSS chunks & app icons only (zero CRM/API data)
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
  }
});
