// Keeps the app working with no signal: serve from cache, refresh the cache in the background.
const CACHE = 'radio-programmer-v4';
const FILES = ['./', 'index.html', 'app.css', 'manifest.webmanifest', 'icon.svg',
  'src/app.js', 'src/codec.js', 'src/gmrs.js', 'src/home.js', 'src/links.js', 'src/protocol.js'];

const OWN = new Set(FILES.map((f) => new URL(f, self.registration.scope).pathname));

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Only the app's own files: sign-in and the home server's answers must always come fresh.
  if (e.request.method !== 'GET' || url.origin !== location.origin || !OWN.has(url.pathname)) return;
  // Network first, so fixes arrive at once; the cache is the fallback with no signal.
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
