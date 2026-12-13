/* Align Service Worker – cache + push notifications */
const CACHE = 'align-v5';
const PRECACHE = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Médias externes (Cloudinary : photos/vidéos des statuts) : le navigateur les gère seul
  // (le passage par le service worker peut casser la lecture vidéo par morceaux).
  if (url.origin !== self.location.origin) return;

  // Jamais cacher l'API, les uploads, ni les scripts JS (sinon notifs.js reste bloqué en cache)
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/uploads/') ||
    url.pathname.endsWith('.js') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  // Pages HTML : réseau d'abord (toujours la dernière version, évite « ancien HTML + nouveau JS »).
  // Si le réseau/serveur met plus de 4 s (serveur endormi), on ouvre tout de suite la version en cache.
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    const network = fetch(req).then((res) => {
      if (res && res.ok && url.origin === self.location.origin) {
        const clone = res.clone();
        caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
      }
      return res;
    });
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 4000));
    event.respondWith(
      Promise.race([network, timeout])
        .then((res) => res || caches.match(req).then((c) => c || caches.match('/index.html')).then((c) => c || network))
        .catch(() => caches.match(req).then((c) => c || caches.match('/index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const fetched = fetch(req).then((res) => {
        if (res && res.ok && url.origin === self.location.origin) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || fetched;
    })
  );
});

self.addEventListener('push', (event) => {
  let data = { title: 'Align', body: 'Nouveau message', url: '/' };
  try {
    if (event.data) {
      const json = event.data.json();
      data = Object.assign({}, data, json);
    }
  } catch (e) {
    try {
      data.body = event.data ? event.data.text() : data.body;
    } catch (e2) {}
  }

  const options = {
    body: data.body || 'Nouveau message',
    icon: (typeof data.icon === 'string' && /^https:\/\//.test(data.icon)) ? data.icon : '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || ('align-msg-' + Date.now()),
    renotify: true,
    data: { url: data.url || '/' },
    vibrate: [120, 60, 120],
    requireInteraction: false
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'Align', options).then(() => {
      // Prévient l'app ouverte (pastille de la cloche) : seulement pour les catégories du centre de notifications
      if (!data.category) return;
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        list.forEach((c) => c.postMessage({ type: 'align-push', category: data.category }));
      });
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          // Lien profond (statut, espace…) : on le transmet à l'app déjà ouverte, sans la recharger.
          // Notifications de messages (« / ») : comportement d'origine inchangé.
          if (target !== '/' && target.indexOf('?open=') !== -1) {
            client.postMessage({ type: 'align-open', url: target });
            return client.focus();
          }
          client.navigate(target);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    })
  );
});
