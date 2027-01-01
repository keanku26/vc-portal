/* Vintage Cool Hub — Production Service Worker (v16)
   Strategy:
   - Static app shell (HTML, CSS, JS, manifest, icons) cached for instant launch
     on Android, iOS/iPadOS, and Desktop PWAs.
   - Live Supabase business data & all non-GET writes are NEVER cached. */

const VERSION = 'vc-hub-v16';
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icons/favicon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/tokens.css',
  './css/layout.css',
  './css/components.css',
  './js/app.js',
  './js/icons.js',
  './js/utils.js',
  './js/excel.js',
  './js/api/supabase.js',
  './js/api/offlineQueue.js',
  './js/auth/session.js',
  './js/state/store.js',
  './js/state/metrics.js',
  './js/views/ownerOverview.js',
  './js/views/managerToday.js',
  './js/views/production.js',
  './js/views/stock.js',
  './js/views/trips.js',
  './js/views/sales.js',
  './js/views/customers.js',
  './js/views/credit.js',
  './js/views/expenses.js',
  './js/views/profitLoss.js',
  './js/views/finance.js',
  './js/views/ledgerEntry.js',
  './js/views/admin.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // never intercept writes
  const url = new URL(req.url);
  if (url.hostname.indexOf('supabase.co') !== -1) return; // live business data NEVER cached

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.match(req).then((hit) => {
        const refresh = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(VERSION).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => hit);
        return hit || refresh;
      })
    );
  }
});
