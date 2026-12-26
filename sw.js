// sw.js — Service Worker per Progressive Web App (PWA) 100% offline per aula e tablet.
// Strategia:
//  - Navigazioni / HTML: Network-First con fallback istantaneo alla cache offline
//  - Bundle JS, CSS, icone e asset statici: Cache-First con aggiornamento in cache

const CACHE_NAME = 'formule-inverse-v2.2.0';

// Risorse statiche core da pre-memorizzare nella cache all'installazione
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './js/bundle.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/icon.svg',
  './icons/icon-maskable.svg',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png'
];

// Installazione: pre-caching di tutti gli asset essenziali
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('Avviso pre-caching PWA:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// Attivazione: rimozione delle vecchie cache
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

function isHtmlRequest(request, url) {
  if (request.mode === 'navigate') return true;
  const accept = request.headers.get('accept') || '';
  if (accept.includes('text/html')) return true;
  return url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
}

// Fetch: Network-First per HTML; Cache-First per bundle, CSS, icone e asset
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (!url.protocol.startsWith('http')) return;

  // 1. HTML / Navigazioni: Network-First (sempre aggiornato online, 100% offline-ready)
  if (isHtmlRequest(event.request, url)) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.match(event.request).then((cached) => {
            return cached || caches.match('./index.html');
          });
        })
    );
    return;
  }

  // 2. Bundle, CSS, icone, font e altri asset: Cache-First
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && (networkResponse.status === 200 || networkResponse.type === 'opaque')) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
          return networkResponse;
        })
        .catch(() => null);
    })
  );
});

// Permette all'app di forzare l'attivazione immediata di una nuova versione
self.addEventListener('message', (event) => {
  if (event.data && event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }
});
