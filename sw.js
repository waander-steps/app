// Waander Steps — tiene l'app disponibile anche senza rete (le mappe di sfondo no)
const CACHE = 'ws-v25';
const SHELL = ['./', './index.html', './style.css', './app.js', './book.js', './drive.js', './config.js', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './lib/leaflet.js', './lib/leaflet.css', './lib/images/layers.png', './lib/images/layers-2x.png',
  './lib/fonts/caveat-latin-500-normal.woff2', './lib/fonts/caveat-latin-700-normal.woff2', './lib/fonts/instrument-sans-latin-400-normal.woff2',
  './lib/fonts/instrument-sans-latin-600-normal.woff2', './lib/fonts/instrument-sans-latin-700-normal.woff2', './lib/fonts/special-elite-latin-400-normal.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // prima la rete, così gli aggiornamenti arrivano subito; ma con il segnale debole in montagna
  // dopo 3 secondi si usa la copia salvata (intanto la rete, se risponde, la aggiorna)
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (!hit) return net;
    return Promise.race([net.then(r => r.ok ? r : hit, () => hit), new Promise(ok => setTimeout(() => ok(hit), 3000))]);
  })());
});
