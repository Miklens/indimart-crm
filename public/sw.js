/**
 * Zero-Cache Security-First PWA Service Worker for IndiaMART CRM
 * Enables native WebAPK installation & standalone mode on mobile devices
 * while guaranteeing ZERO CRM data, HTML, or API responses are stored in CacheStorage.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Strictly network-only pass-through: never cache CRM data, HTML, or auth responses
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
