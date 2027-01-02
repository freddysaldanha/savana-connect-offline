'use strict';
// Change RELEASE and the versioned asset URLs for each future deployment.
// Cache the complete static shell before replacing the previously working version.
const RELEASE = '2.42.1-charger-diag';
const PREFIX = 'savana-connect-shell-';
const CACHE = PREFIX + RELEASE;
const BASE = new URL(self.registration.scope);
const files = [
  './', 'index.html', 'Diagnostico.html', 'Captura.html', 'Instrumentos.html',
  'Temperatura.html', 'Savana239.html', 'TesteTPMS.html', 'captura.js', 'captura.js?v=2.23',
  'expedition.js?v=2.42.1', 'starlink.js?v=2.42.1', 'offline.js?v=2.42.1',
  'manifest.webmanifest'
];
const urls = files.map(path => new URL(path, BASE).href);
const assets = new Set(urls);
const pages = new Set(files.filter(path => path === './' || path.endsWith('.html'))
  .map(path => new URL(path, BASE).pathname));

async function ensureCache() {
  const cache = await caches.open(CACHE);
  const missing = [];
  for (const url of urls) if (!(await cache.match(url))) missing.push(url);
  if (missing.length) {
    await cache.addAll(missing.map(url => new Request(url, {cache: 'reload'})));
  }
  return cache;
}
self.addEventListener('install', event => {
  // Installation only succeeds when every part of the offline release is saved.
  event.waitUntil(ensureCache());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  // Never cache live telemetry, network probes, camera requests or credentials.
  if (request.method !== 'GET' || url.origin !== BASE.origin) return;
  if (request.mode === 'navigate' && pages.has(url.pathname)) url.search = '';
  if (!assets.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(url.href);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && !response.redirected) await cache.put(url.href, response.clone()).catch(() => {});
    return response;
  })());
});
self.addEventListener('message', event => {
  const type = event.data && event.data.type;
  if (type === 'APPLY_UPDATE') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (type !== 'CHECK_CACHE' || !event.ports[0]) return;
  event.waitUntil((async () => {
    try {
      const cache = await ensureCache();
      const stored = await Promise.all(urls.map(url => cache.match(url)));
      event.ports[0].postMessage({ready: stored.every(Boolean), release: RELEASE});
    } catch {
      event.ports[0].postMessage({ready: false, release: RELEASE});
    }
  })());
});

