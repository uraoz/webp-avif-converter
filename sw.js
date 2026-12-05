'use strict';
// Minimal cache-first service worker. Bump CACHE when shipping new files.
const CACHE = 'wic-v1.1.1';
const ASSETS = ['./', 'index.html', 'licenses.html', 'app.js', 'core.js', 'heic.js', 'manifest.webmanifest', 'icon.svg', 'icons/icon-192x192.png', 'icons/icon-512x512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  // vendor/ (HEIC decoder, ~0.5 MB) is not precached; cached on first use so it works offline afterwards.
  const runtime = new URL(e.request.url).pathname.includes('/vendor/');
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
    if (runtime && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  })));
});
