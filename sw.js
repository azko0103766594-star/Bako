/* Align Service Worker – cache + push notifications */
const CACHE = 'align-v6';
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

/* ============================================================
   NOTIFICATIONS : une seule alerte par événement
   - App ouverte et visible : AUCUNE notification système (l'app affiche elle-même une bannière + un bip si besoin).
   - App fermée / en arrière-plan / téléphone verrouillé : ce service worker affiche la notification (son du canal Android).
   - Chaque message a son identifiant (msgId) → tag « msg-<id> » : deux messages différents = deux notifications,
     le même message reçu deux fois = une seule.
   - Appels : notification « Appel entrant » avec Répondre / Refuser, retirée dès que l'appel est répondu, refusé ou annulé.
   ============================================================ */

function visibleWindows() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) =>
    list.filter((c) => c.visibilityState === 'visible'));
}
function allWindows() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
}
function safeIcon(d) {
  return (typeof d.icon === 'string' && /^https:\/\//.test(d.icon)) ? d.icon : '/icon-192.png';
}

// Petit coffre (IndexedDB) : la page y dépose la session pour que « Refuser » fonctionne sans ouvrir l'app
function kvOpen() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('align-sw', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function kvGet(key) {
  return kvOpen().then((db) => new Promise((resolve) => {
    const q = db.transaction('kv').objectStore('kv').get(key);
    q.onsuccess = () => resolve(q.result || null);
    q.onerror = () => resolve(null);
  })).catch(() => null);
}

async function handleMessagePush(data) {
  const wins = await visibleWindows();
  if (wins.length) {
    // App visible : pas de notification système. On prévient l'app (bannière + bip si ce n'est pas le chat ouvert).
    wins.forEach((c) => c.postMessage({
      type: 'align-msg', msgId: data.msgId, chat: data.tag || '', title: data.title || 'Align', body: data.body || '', url: data.url || '/'
    }));
    return;
  }
  return self.registration.showNotification(data.title || 'Align', {
    body: data.body || 'Nouveau message',
    icon: safeIcon(data),
    badge: '/icon-192.png',
    tag: 'msg-' + data.msgId,      // même message = même notification ; messages différents = notifications différentes
    renotify: false,
    silent: false,                  // son/vibration du canal Android de Align
    vibrate: [120, 60, 120],
    timestamp: Date.now(),
    requireInteraction: false,
    data: { url: data.url || '/', msgId: data.msgId, kind: 'message' }
  });
}

async function handleCallPush(data) {
  const wins = await allWindows();
  // L'app (même en arrière-plan) vérifie tout de suite les appels entrants
  wins.forEach((c) => c.postMessage({ type: 'align-call', callId: data.callId }));
  // App vraiment au premier plan (visible ET active) : écran d'appel + sonnerie de l'app, pas de notification.
  // Dans tous les autres cas (arrière-plan, autre appli au-dessus, écran verrouillé) : notification d'appel.
  if (wins.some((c) => c.visibilityState === 'visible' && c.focused !== false)) return;
  const video = data.callType === 'video';
  return self.registration.showNotification(data.title || 'Appel entrant', {
    body: data.body || (video ? 'Appel vidéo entrant' : 'Appel audio entrant'),
    icon: safeIcon(data),
    badge: '/icon-192.png',
    tag: 'call-' + data.callId,     // un seul « appel entrant » par appel
    renotify: false,
    silent: false,
    requireInteraction: true,       // reste affiché tant qu'on n'a pas répondu
    vibrate: [500, 250, 500, 250, 500, 250, 500, 250, 500],
    timestamp: Date.now(),
    actions: [
      { action: 'answer', title: video ? '📹 Répondre' : '📞 Répondre' },
      { action: 'decline', title: '✖ Refuser' }
    ],
    data: { url: data.url || '/', callId: data.callId, kind: 'call' }
  });
}

async function closeCallNotifications(callId) {
  const list = await self.registration.getNotifications({ tag: 'call-' + callId });
  list.forEach((n) => n.close());
  return list.length;
}

async function handleCallUpdatePush(data) {
  const wins = await allWindows();
  wins.forEach((c) => c.postMessage({ type: 'align-call-end', callId: data.callId }));
  const closed = await closeCallNotifications(data.callId);
  const visible = wins.some((c) => c.visibilityState === 'visible');
  if (data.kind === 'call-missed' && !visible) {
    // Appel annulé / sans réponse : la notification « Appel entrant » est remplacée par « Appel manqué » (sans sonnerie)
    return self.registration.showNotification(data.title || 'Appel manqué', {
      body: data.body || 'Appel manqué',
      icon: safeIcon(data),
      badge: '/icon-192.png',
      tag: 'call-missed-' + data.callId,
      renotify: false,
      silent: true,
      timestamp: Date.now(),
      data: { url: '/', kind: 'call-missed' }
    });
  }
  // Appel traité ailleurs : si aucune alerte n'était affichée, on laisse un silence propre (rien à montrer)
  return closed;
}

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

  if (data.kind === 'call' && data.callId) { event.waitUntil(handleCallPush(data)); return; }
  if ((data.kind === 'call-close' || data.kind === 'call-missed') && data.callId) { event.waitUntil(handleCallUpdatePush(data)); return; }
  if (data.kind === 'message' && data.msgId) { event.waitUntil(handleMessagePush(data)); return; }

  // Autres notifications (centre de notifications : mentions, statuts…) : comportement inchangé
  const options = {
    body: data.body || 'Nouveau message',
    icon: safeIcon(data),
    badge: '/icon-192.png',
    tag: data.tag || ('align-msg-' + Date.now()),
    renotify: true,
    silent: false,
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

// « Refuser » depuis la notification : on prévient le serveur directement, sans ouvrir l'app
async function declineCallFromNotification(callId) {
  const auth = await kvGet('auth');
  if (!auth || !auth.token || !auth.api) return false;
  try {
    const r = await fetch(auth.api + '/api/calls/' + encodeURIComponent(callId) + '/reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token },
      body: '{}'
    });
    return r.ok;
  } catch (e) { return false; }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const d = event.notification.data || {};
  const target = d.url || '/';

  if (d.kind === 'call' && event.action === 'decline') {
    event.waitUntil(declineCallFromNotification(d.callId).then((ok) => {
      if (ok) return;
      // Session introuvable : on ouvre l'app sur l'appel, l'utilisateur pourra refuser dedans
      return self.clients.openWindow ? self.clients.openWindow(target) : null;
    }));
    return;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          // Lien profond (statut, espace, appel…) : on le transmet à l'app déjà ouverte, sans la recharger.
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
