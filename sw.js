// Keeps the app working with no signal: serve from cache, refresh the cache in the background.
const CACHE = 'radio-programmer-v2';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon.svg',
  'src/app.js', 'src/codec.js', 'src/gmrs.js', 'src/links.js', 'src/protocol.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // Network first, so fixes arrive at once; the cache is the fallback with no signal.
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
