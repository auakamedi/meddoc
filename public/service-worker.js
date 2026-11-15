const CACHE = 'meddoc-shell-v2';
const OFFLINE = '/offline.html';

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([OFFLINE, '/css/action-cards.v1.css'])));
});
self.addEventListener('activate', event => {
    event.waitUntil(caches.keys().then(keys =>
        Promise.all(keys.filter(key => key.startsWith('meddoc-shell-') && key !== CACHE)
            .map(key => caches.delete(key)))
    ).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (url.origin === self.location.origin && url.pathname === '/css/action-cards.v1.css' && event.request.method === 'GET') {
        event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
        return;
    }
    if (event.request.method !== 'GET' || event.request.mode !== 'navigate' ||
        url.origin !== self.location.origin || url.pathname !== '/') return;
    event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE)));
});
