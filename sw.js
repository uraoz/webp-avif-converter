'use strict';
// Minimal cache-first service worker. Bump CACHE when shipping new files.
const CACHE = 'wic-v1';
const ASSETS = ['./', 'index.html', 'app.js', 'core.js', 'manifest.webmanifest', 'icon.svg', 'icons/icon-192x192.png', 'icons/icon-512x512.png'];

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
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
