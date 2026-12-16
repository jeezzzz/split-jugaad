// Service worker: keeps the app itself on the phone so it opens with no network.
// Data offline is handled in app.js (saved copy + queue of unsynced changes).
// IMPORTANT: change VERSION whenever any app file changes, or phones keep the old copy.
const VERSION = 'sj-v3-2026-12-16d';
const SUPA = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js';
const SHELL = ['./', 'index.html', 'app.js', 'balance.js', 'config.js', 'manifest.json',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'favicon-32.png', SUPA];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) =>
    fetch(new Request(u, { cache: 'reload' })).then((r) => {
      if (!r.ok) throw new Error('Could not cache ' + u);
      return c.put(u, r);
    })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin && r.url !== SUPA) return; // Supabase API calls go straight to the network
  if (r.mode === 'navigate') {
    e.respondWith(caches.match('index.html', { cacheName: VERSION }).then((c) => c || fetch(r)));
    return;
  }
  e.respondWith(caches.match(r, { ignoreSearch: true, cacheName: VERSION }).then((c) => c || fetch(r)));
});
