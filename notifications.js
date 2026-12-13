/* notifications.js – PWA + Web Push + notifs locales */
(function () {
  let VAPID_PUBLIC =
    (window.ALIGN_VAPID_PUBLIC_KEY || window.VAPID_PUBLIC_KEY || '').trim();

  function apiBase() {
    // Même origine (tout-en-un Render) → relative = plus fiable
    if (typeof location !== 'undefined' && location.origin && !location.origin.includes('localhost')) {
      // Si l'API est sur le même host, on préfère l'origine courante
      const hard = (typeof API_BASE !== 'undefined' && API_BASE) ? API_BASE : (window.ALIGN_API_URL || '');
      if (!hard || hard.replace(/\/$/, '') === location.origin) {
        return location.origin;
      }
      if (hard) return hard.replace(/\/$/, '');
    }
    if (typeof API_BASE !== 'undefined' && API_BASE) return API_BASE.replace(/\/$/, '');
    if (window.ALIGN_API_URL) return window.ALIGN_API_URL.replace(/\/$/, '');
    return location.origin || 'https://aligne2.onrender.com';
  }

  async function loadVapidPublic() {
    if (VAPID_PUBLIC) return VAPID_PUBLIC;
    try {
      const res = await fetch(apiBase() + '/api/push/vapid-public');
      const data = await res.json();
      if (data && data.publicKey && String(data.publicKey).trim()) {
        VAPID_PUBLIC = String(data.publicKey).trim();
        window.ALIGN_VAPID_PUBLIC_KEY = VAPID_PUBLIC;
      } else {
        console.warn('[Align] VAPID publicKey vide – vérifie VAPID_PUBLIC_KEY sur le serveur');
      }
    } catch (e) {
      console.warn('[Align] fetch vapid-public', e);
    }
    return VAPID_PUBLIC;
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      // Force update si nouveau SW
      if (reg.update) {
        try { await reg.update(); } catch (e) {}
      }
      await navigator.serviceWorker.ready;
      return reg;
    } catch (err) {
      console.warn('[Align] SW register', err);
      return null;
    }
  }

  async function ensurePermission() {
    if (!('Notification' in window)) {
      if (typeof toast === 'function') toast('Ce navigateur ne gère pas les notifications');
      return false;
    }
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') {
      if (typeof toast === 'function') {
        toast('Notifs bloquées. Chrome : ⋮ → Infos du site → Notifications → Autoriser');
      }
      return false;
    }
    const r = await Notification.requestPermission();
    return r === 'granted';
  }

  async function saveSubToServer(sub) {
    const token = typeof getToken === 'function' ? getToken() : localStorage.getItem('align_token');
    if (!token || !sub) {
      console.warn('[Align] saveSub: pas de token ou sub');
      return false;
    }
    try {
      const res = await fetch(apiBase() + '/api/push/subscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token
        },
        body: JSON.stringify(sub.toJSON())
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        console.warn('[Align] subscribe api', res.status, data);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('[Align] saveSub network', e);
      return false;
    }
  }

  async function subscribePush(reg, forceNew) {
    await loadVapidPublic();
    if (!reg || !VAPID_PUBLIC) {
      console.warn('[Align] Push: pas de clé VAPID publique');
      return null;
    }
    if (!reg.pushManager) {
      console.warn('[Align] pushManager indisponible (HTTPS / navigateur trop vieux ?)');
      return null;
    }
    try {
      let sub = await reg.pushManager.getSubscription();
      if (!sub || forceNew) {
        if (sub) {
          try { await sub.unsubscribe(); } catch (e) {}
        }
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC)
        });
      }

      const token = typeof getToken === 'function' ? getToken() : localStorage.getItem('align_token');
      if (!token) {
        console.warn('[Align] pas de token – connecte-toi avant d’activer les notifs');
        return null;
      }

      const ok = await saveSubToServer(sub);
      if (!ok) {
        try {
          if (sub) await sub.unsubscribe();
        } catch (e) {}
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC)
        });
        if (!(await saveSubToServer(sub))) return null;
      }
      console.log('[Align] push abonné OK', sub.endpoint.slice(0, 60) + '…');
      window.__alignPushReady = true;
      return sub;
    } catch (err) {
      console.warn('[Align] subscribePush', err);
      return null;
    }
  }

  let resubTimer = null;
  function startResubscribeLoop() {
    if (resubTimer) return;
    resubTimer = setInterval(() => {
      if (Notification.permission === 'granted' && typeof getToken === 'function' && getToken()) {
        registerServiceWorker().then((reg) => {
          if (reg) subscribePush(reg, false);
        });
      }
    }, 5 * 60 * 1000);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Notification.permission === 'granted') {
      registerServiceWorker().then((reg) => {
        if (reg) subscribePush(reg, false);
      });
    }
  });

  /** Envoie une notif de test via le serveur */
  window.testAlignNotification = async function () {
    try {
      if (Notification.permission === 'granted') {
        window.showAlignNotification('Align', 'Test local – si tu vois ça, les notifs système marchent');
      }
      const token = typeof getToken === 'function' ? getToken() : localStorage.getItem('align_token');
      if (!token) {
        if (typeof toast === 'function') toast('Connecte-toi d’abord');
        return;
      }
      // Force un nouvel abonnement avant le test
      const reg = await registerServiceWorker();
      if (reg) await subscribePush(reg, true);

      const res = await fetch(apiBase() + '/api/push/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token
        }
      });
      const data = await res.json().catch(() => ({}));
      console.log('[Align] test push response', res.status, data);
      if (!res.ok) {
        if (typeof toast === 'function') toast('Test push échoué: ' + (data.error || res.status));
        return;
      }
      if (typeof toast === 'function') {
        if (data.sent && data.delivered > 0) {
          toast('Push envoyé (' + data.delivered + ') – regarde tes notifs');
        } else if (data.sent && data.subscriptions) {
          toast('Push tenté (' + data.subscriptions + ' abo) – regarde les notifs / logs serveur');
        } else {
          toast(data.error || 'Aucun abonnement en base – réactive les notifs');
        }
      }
    } catch (e) {
      console.warn('[Align] testAlignNotification', e);
      if (typeof toast === 'function') toast('Erreur test: ' + (e.message || ''));
    }
  };

  /** Notification locale (app ouverte ou onglet en fond) */
  window.showAlignNotification = function (title, body, url) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const icon = '/icon-192.png';
    const opts = {
      body: body || '',
      icon: icon,
      badge: icon,
      tag: 'align-' + Date.now(),
      renotify: true,
      data: { url: url || '/' }
    };
    try {
      const n = new Notification(title || 'Align', opts);
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch (e) {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then((reg) => {
          reg.showNotification(title || 'Align', opts);
        });
      }
    }
  };

  /** À appeler après login ou bouton Paramètres */
  window.initAlignNotifications = async function () {
    if (!window.isSecureContext && location.hostname !== 'localhost') {
      if (typeof toast === 'function') toast('HTTPS requis pour les notifications');
      return { permission: 'denied', subscribed: false };
    }

    const reg = await registerServiceWorker();
    if (!reg) {
      if (typeof toast === 'function') toast('Service Worker indisponible sur ce navigateur');
      return { permission: Notification.permission, subscribed: false };
    }

    const ok = await ensurePermission();
    if (!ok) {
      return { permission: Notification.permission, subscribed: false };
    }

    // Force new pour être sûr après une réactivation
    const sub = await subscribePush(reg, true);
    startResubscribeLoop();
    if (typeof toast === 'function') {
      if (sub) toast('✅ Notifications activées');
      else toast('Permission OK, mais abonnement push échoué – regarde la console (F12)');
    }
    return { permission: 'granted', subscribed: !!sub };
  };

  /** Install PWA prompt */
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    window.alignInstallPrompt = deferredPrompt;
    const btn = document.getElementById('btn-install-pwa');
    if (btn) btn.style.display = '';
  });

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('btn-install-pwa');
    if (btn) btn.style.display = '';
  });

  window.installAlignPWA = async function () {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(navigator.userAgent);

    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (typeof toast === 'function') {
        toast(outcome === 'accepted' ? 'Align installé !' : 'Installation annulée');
      }
      return outcome === 'accepted';
    }

    if (isIOS) {
      if (typeof toast === 'function') {
        toast('iPhone : Safari → bouton Partager (□↑) → « Sur l’écran d’accueil »');
      }
      alert(
        'Installer Align sur iPhone :\n\n' +
        '1. Ouvre ce site dans Safari\n' +
        '2. Appuie sur Partager (carré avec flèche)\n' +
        '3. Choisis « Sur l’écran d’accueil »\n' +
        '4. Valide\n\n' +
        'Ensuite ouvre Align depuis l’icône pour les notifications.'
      );
      return false;
    }

    if (isAndroid) {
      if (typeof toast === 'function') {
        toast('Chrome : menu ⋮ → « Installer l’application » ou « Ajouter à l’écran d’accueil »');
      }
      alert(
        'Installer Align sur Android :\n\n' +
        '1. Ouvre ce site dans Chrome\n' +
        '2. Menu ⋮ en haut à droite\n' +
        '3. « Installer l’application »\n' +
        '   (ou « Ajouter à l’écran d’accueil »)\n\n' +
        'Si tu ne vois pas l’option, recharge la page et réessaie.'
      );
      return false;
    }

    if (typeof toast === 'function') {
      toast('Utilise le menu du navigateur → Installer / Ajouter à l’écran d’accueil');
    }
    return false;
  };



  /** Diagnostic complet – coller dans la console : debugAlignPush() */
  window.debugAlignPush = async function () {
    const out = {
      permission: typeof Notification !== 'undefined' ? Notification.permission : 'N/A',
      secure: window.isSecureContext,
      sw: 'serviceWorker' in navigator,
      token: !!(typeof getToken === 'function' ? getToken() : localStorage.getItem('align_token')),
      apiBase: null,
      vapid: null,
      subscription: null,
      serverSubscribe: null,
      serverTest: null,
    };
    try {
      out.apiBase = (function () {
        if (typeof location !== 'undefined' && location.origin) return location.origin;
        return 'https://aligne2.onrender.com';
      })();
      const vr = await fetch(out.apiBase + '/api/push/vapid-public');
      out.vapid = await vr.json();
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        out.swActive = !!(reg && reg.active);
        out.swScript = reg && reg.active ? reg.active.scriptURL : null;
        if (reg && reg.pushManager) {
          const sub = await reg.pushManager.getSubscription();
          out.subscription = sub ? { endpoint: sub.endpoint.slice(0, 80), hasKeys: !!sub.toJSON().keys } : null;
        }
      }
      const token = typeof getToken === 'function' ? getToken() : localStorage.getItem('align_token');
      if (token) {
        const tr = await fetch(out.apiBase + '/api/push/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }
        });
        out.serverTest = { status: tr.status, body: await tr.json().catch(() => ({})) };
      }
    } catch (e) {
      out.error = e.message || String(e);
    }
    console.log('[Align] debugAlignPush', out);
    alert(JSON.stringify(out, null, 2));
    return out;
  };

  // Auto register SW au chargement (sans demander la permission tout de suite)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => registerServiceWorker());
  } else {
    registerServiceWorker();
  }
})();

/* ========================================================================
   Centre de notifications (groupes, statuts) : cloche, liste, réglages,
   liens profonds, suggestions @. Réutilise le même Service Worker / push.
   Les notifications de messages privés ne passent pas par ici.
   ======================================================================== */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var PAGE = 25;
  var cur = { cat: '', before: 0, loading: false };

  function loggedIn() {
    return typeof getToken === 'function' && !!getToken() && !window.__waitlist;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* ---------- Pastille de la cloche (1 requête légère) ---------- */
  var lastCount = 0, lastFetch = 0;
  function setBadge(n) {
    lastCount = n;
    var b = $('notif-badge');
    if (!b) return;
    b.hidden = !(n > 0);
    b.textContent = n > 99 ? '99+' : String(n);
  }
  async function refreshBadge(force) {
    if (!loggedIn() || document.hidden) return;
    if (!force && Date.now() - lastFetch < 20000) return;
    lastFetch = Date.now();
    try {
      var d = await notificationsUnreadApi();
      setBadge((d && d.unread) || 0);
    } catch (e) { /* hors ligne : on garde l'ancienne valeur */ }
  }

  /* ---------- Texte de chaque type ---------- */
  function ago(ts) {
    var s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
    if (s < 60) return "à l'instant";
    if (s < 3600) return Math.floor(s / 60) + ' min';
    if (s < 86400) return Math.floor(s / 3600) + ' h';
    if (s < 7 * 86400) return Math.floor(s / 86400) + ' j';
    return new Date(ts * 1000).toLocaleDateString();
  }
  function phrase(n) {
    var sp = n.space_name ? ' « ' + n.space_name + ' »' : '';
    switch (n.type) {
      case 'mention': return "t'a mentionné dans" + (sp || ' un groupe');
      case 'decision_new': return 'attend ton vote dans' + (sp || ' un groupe');
      case 'member_joined': return 'a rejoint' + (sp || ' ton espace');
      case 'status_like': return 'a aimé ton statut';
      case 'status_new': return 'a publié un statut';
      default: return n.body || 'Nouvelle activité';
    }
  }
  function detail(n) {
    if (n.type === 'mention' || n.type === 'decision_new') return n.body || '';
    return '';
  }
  function avatarNode(a) {
    var wrap = el('span', 'notif-avatar');
    var name = (a && a.name) || '?';
    if (a && a.avatar_url) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = a.avatar_url;
      img.onerror = function () { wrap.textContent = name.charAt(0).toUpperCase(); img.remove(); };
      wrap.appendChild(img);
    } else {
      wrap.textContent = name.charAt(0).toUpperCase();
    }
    return wrap;
  }

  /* ---------- Liste ---------- */
  function renderItem(n) {
    var row = el('button', 'notif-item' + (n.read ? '' : ' unread'));
    row.type = 'button';
    row.dataset.id = n.id;
    row.appendChild(avatarNode(n.actor));
    var main = el('span', 'notif-main');
    var line = el('span', 'notif-line');
    line.appendChild(el('b', null, (n.actor && n.actor.name) || 'Align'));
    line.appendChild(document.createTextNode(' ' + phrase(n)));
    main.appendChild(line);
    var d = detail(n);
    if (d) main.appendChild(el('span', 'notif-detail', d));
    main.appendChild(el('span', 'notif-time', ago(n.created_at)));
    row.appendChild(main);
    if (!n.read) row.appendChild(el('span', 'notif-dot'));
    row.onclick = function () { openNotification(n, row); };
    return row;
  }

  async function loadPage(reset) {
    if (cur.loading || !loggedIn()) return;
    cur.loading = true;
    var list = $('notif-list');
    try {
      if (reset) { cur.before = 0; list.textContent = ''; }
      var d = await listNotificationsApi({ limit: PAGE, before: cur.before || undefined, category: cur.cat || undefined });
      var items = (d && d.notifications) || [];
      items.forEach(function (n) { list.appendChild(renderItem(n)); });
      if (items.length) cur.before = items[items.length - 1].created_at;
      $('btn-notif-more').hidden = !(d && d.hasMore);
      $('notif-empty').hidden = list.children.length > 0;
    } catch (e) {
      if (reset) toast((e && e.message) || 'Notifications indisponibles');
    } finally {
      cur.loading = false;
    }
  }

  function openCenter() {
    if (typeof show === 'function') show('screen-notifications');
    cur.cat = '';
    document.querySelectorAll('#notif-filters .notif-chip').forEach(function (c) { c.classList.toggle('active', !c.dataset.cat); });
    loadPage(true);
  }

  async function openNotification(n, row) {
    if (!n.read) {
      n.read = true;
      row.classList.remove('unread');
      var dot = row.querySelector('.notif-dot'); if (dot) dot.remove();
      setBadge(Math.max(0, lastCount - 1));
      markNotificationsReadApi({ ids: [n.id] }).catch(function () {});
    }
    if (n.status_id) {
      if (typeof alignOpenStatus === 'function') await alignOpenStatus(n.status_id);
    } else if (n.space_id) {
      await openSpaceById(n.space_id, n.type === 'decision_new' ? 'plans' : '');
    }
  }

  async function openSpaceById(id, tab) {
    try {
      if (!(state.spaces || []).some(function (s) { return s.id === id; }) && typeof refreshSpacesFromApi === 'function') {
        await refreshSpacesFromApi();
      }
      if (!(state.spaces || []).some(function (s) { return s.id === id; })) { toast('Espace introuvable'); return; }
      openSpace(id);
      if (tab) {
        var t = document.querySelector('.tab[data-tab="' + tab + '"]');
        if (t) t.click();
      }
    } catch (e) { toast('Ouverture impossible'); }
  }

  /* ---------- Liens profonds (?open=status&id=… / ?open=space&id=…&tab=plans) ---------- */
  var pending = null;
  function parseOpen(urlStr) {
    try {
      var u = new URL(urlStr, location.origin);
      var o = u.searchParams.get('open'), id = u.searchParams.get('id');
      if (!o || !id || id.length > 64) return null;
      return { open: o, id: id, tab: u.searchParams.get('tab') || '' };
    } catch (e) { return null; }
  }
  function runOpen(p) {
    if (!p) return;
    if (p.open === 'status' && typeof alignOpenStatus === 'function') alignOpenStatus(p.id);
    else if (p.open === 'space') openSpaceById(p.id, p.tab === 'plans' ? 'plans' : '');
    else if (p.open === 'call' && typeof window.alignCheckCalls === 'function') window.alignCheckCalls(); // l'écran d'appel entrant s'affiche si l'appel sonne encore
  }
  function appReady() {
    return typeof state !== 'undefined' && state.user && state.user.ok && loggedIn();
  }
  function waitThenOpen(p) {
    pending = p;
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      if (appReady()) { clearInterval(t); var q = pending; pending = null; runOpen(q); }
      else if (tries > 60) { clearInterval(t); pending = null; }
    }, 500);
  }

  /* ---------- Réglages par catégorie ---------- */
  var prefsBusy = false;
  async function loadPrefs() {
    var box = $('notif-prefs');
    if (!box || !loggedIn()) return;
    var warn = $('notif-prefs-warn');
    if (warn) {
      var perm = ('Notification' in window) ? Notification.permission : 'unsupported';
      warn.hidden = perm === 'granted';
      warn.textContent = perm === 'denied'
        ? 'Les notifications sont bloquées sur ce téléphone : Chrome → ⋮ → Infos du site → Notifications → Autoriser.'
        : perm === 'default' ? 'Active d’abord les notifications avec le bouton ci-dessus pour les recevoir quand l’app est fermée.' : '';
    }
    try {
      var d = await getNotificationPrefsApi();
      var p = (d && d.prefs) || {};
      box.querySelectorAll('input[data-pref]').forEach(function (i) { i.checked = p[i.dataset.pref] !== false; });
    } catch (e) { /* on garde l'affichage */ }
  }
  function bindPrefs() {
    var box = $('notif-prefs');
    if (!box) return;
    box.addEventListener('change', async function (e) {
      var i = e.target.closest('input[data-pref]');
      if (!i || prefsBusy) return;
      var body = {}; body[i.dataset.pref] = i.checked;
      try {
        await setNotificationPrefsApi(body);
      } catch (err) {
        i.checked = !i.checked;
        toast((err && err.message) || 'Réglage non enregistré');
      }
    });
    var s = $('screen-settings');
    if (s) new MutationObserver(function () { if (s.classList.contains('active')) loadPrefs(); })
      .observe(s, { attributes: true, attributeFilter: ['class'] });
  }

  /* ---------- Suggestions @ dans les discussions de groupe ---------- */
  function bindMentionSuggest() {
    var input = $('message-input');
    var row = input && input.closest('.input-row');
    if (!input || !row) return;
    var bar = el('div', 'mention-bar'); bar.hidden = true;
    row.parentNode.insertBefore(bar, row);
    function hide() { bar.hidden = true; bar.textContent = ''; }
    input.addEventListener('input', function () {
      var pos = input.selectionStart || 0;
      var m = /(^|\s)@([\p{L}\p{N}._-]{0,30})$/u.exec(input.value.slice(0, pos));
      if (!m) return hide();
      var q = m[2].toLowerCase();
      var sp = (state.spaces || []).find(function (s) { return s.id === state.currentSpaceId; });
      var me = (state.user && state.user.username) || '';
      var list = ((sp && sp.members) || []).filter(function (x) {
        return x.username && x.username !== me &&
          (x.username.toLowerCase().indexOf(q) === 0 || String(x.firstname || '').toLowerCase().indexOf(q) === 0);
      }).slice(0, 5);
      if (!list.length) return hide();
      bar.textContent = '';
      list.forEach(function (x) {
        var b = el('button', 'mention-opt', '@' + x.username + (x.firstname ? ' · ' + x.firstname : ''));
        b.type = 'button';
        b.onmousedown = function (ev) { ev.preventDefault(); };
        b.onclick = function () {
          var before = input.value.slice(0, pos).replace(/@[\p{L}\p{N}._-]*$/u, '@' + x.username + ' ');
          input.value = before + input.value.slice(pos);
          input.focus();
          input.setSelectionRange(before.length, before.length);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          hide();
        };
        bar.appendChild(b);
      });
      bar.hidden = false;
    });
    input.addEventListener('blur', function () { setTimeout(hide, 150); });
  }

  /* ---------- Démarrage ---------- */
  function init() {
    var bell = $('btn-notif-bell');
    if (bell) bell.onclick = openCenter;
    var back = $('btn-back-notifs');
    if (back) back.onclick = function () { if (typeof goTo === 'function') goTo('screen-home').then(function () { refreshBadge(true); }); else show('screen-home'); };
    var all = $('btn-notif-readall');
    if (all) all.onclick = async function () {
      try {
        await markNotificationsReadApi({ all: true, category: cur.cat || undefined });
        document.querySelectorAll('#notif-list .notif-item.unread').forEach(function (r) {
          r.classList.remove('unread'); var d = r.querySelector('.notif-dot'); if (d) d.remove();
        });
        refreshBadge(true);
      } catch (e) { toast((e && e.message) || 'Action impossible'); }
    };
    var more = $('btn-notif-more');
    if (more) more.onclick = function () { loadPage(false); };
    document.querySelectorAll('#notif-filters .notif-chip').forEach(function (c) {
      c.onclick = function () {
        cur.cat = c.dataset.cat || '';
        document.querySelectorAll('#notif-filters .notif-chip').forEach(function (x) { x.classList.toggle('active', x === c); });
        loadPage(true);
      };
    });
    bindPrefs();
    bindMentionSuggest();

    // Pastille : à l'ouverture de l'accueil, au retour au premier plan, à la réception d'un push, puis doucement
    var home = $('screen-home');
    if (home) new MutationObserver(function () { if (home.classList.contains('active')) refreshBadge(false); })
      .observe(home, { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshBadge(false); });
    setInterval(function () { refreshBadge(false); }, 120000);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (e) {
        var m = e.data || {};
        if (m.type === 'align-push') { refreshBadge(true); var nl = $('screen-notifications'); if (nl && nl.classList.contains('active')) loadPage(true); }
        else if (m.type === 'align-open') { var p = parseOpen(m.url); if (p) { if (appReady()) runOpen(p); else waitThenOpen(p); } }
      });
    }

    // Ouverture depuis un lien (app fermée au moment du clic sur la notification)
    var p0 = parseOpen(location.href);
    if (p0) {
      try { history.replaceState(history.state, '', location.pathname); } catch (e) {}
      waitThenOpen(p0);
    }
    setTimeout(function () { refreshBadge(true); }, 2500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ============================================================
   Alertes en direct : une seule bannière + un seul bip par message, jamais en double avec la notification système
   Règle :  app visible  → bannière + bip (sauf si c'est le chat déjà ouvert)
            app cachée/fermée → notification système du Push (son du canal Android)
            (repli : si le Push n'est pas actif sur cet appareil, notification locale)
   ============================================================ */
(function () {
  var SEEN_MAX = 300, seen = {}, order = [];
  function once(id) {
    if (!id) return true;
    id = String(id);
    if (seen[id]) return false;
    seen[id] = 1; order.push(id);
    if (order.length > SEEN_MAX) delete seen[order.shift()];
    return true;
  }
  function soundOn() { try { return localStorage.getItem('align_sound') !== '0'; } catch (e) { return true; } }

  // --- Session déposée pour le service worker (bouton « Refuser » de la notification d'appel)
  window.alignSyncSwAuth = function () {
    try {
      if (!window.indexedDB) return;
      var token = localStorage.getItem('align_token');
      var api = (typeof API_BASE !== 'undefined' && API_BASE) ? String(API_BASE).replace(/\/$/, '') : location.origin;
      var r = indexedDB.open('align-sw', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () {
        var db = r.result, st = db.transaction('kv', 'readwrite').objectStore('kv');
        if (token) st.put({ token: token, api: api }, 'auth'); else st.delete('auth');
      };
    } catch (e) {}
  };

  // --- Bip court (Web Audio) : une fois par message
  var actx = null;
  function beep() {
    if (!soundOn()) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      actx = actx || new AC();
      if (actx.state === 'suspended') actx.resume();
      var t = actx.currentTime;
      [[880, 0], [1175, 0.13]].forEach(function (n) {
        var o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, t + n[1]);
        g.gain.exponentialRampToValueAtTime(0.25, t + n[1] + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + n[1] + 0.22);
        o.connect(g); g.connect(actx.destination);
        o.start(t + n[1]); o.stop(t + n[1] + 0.25);
      });
    } catch (e) {}
    try { if (navigator.vibrate) navigator.vibrate([80, 40, 80]); } catch (e) {}
  }

  function openChat(chat) {
    try {
      var m = /^(private|space)-(.+)$/.exec(chat || '');
      if (!m) return;
      if (m[1] === 'private' && typeof openPrivateChat === 'function') { if (typeof show === 'function') show('screen-messages'); openPrivateChat(m[2]); }
      else if (m[1] === 'space' && typeof openSpace === 'function') openSpace(m[2]);
    } catch (e) {}
  }

  function activeChatKey() {
    var pc = document.getElementById('screen-private-chat');
    if (pc && pc.classList.contains('active') && state.currentPrivateCode) return 'private-' + state.currentPrivateCode;
    var sp = document.getElementById('screen-space');
    if (sp && sp.classList.contains('active') && state.currentSpaceId) return 'space-' + state.currentSpaceId;
    return '';
  }

  var bannerTimer = null;
  function banner(title, body, chat) {
    var b = document.getElementById('al-inapp');
    if (!b) {
      b = document.createElement('button');
      b.id = 'al-inapp'; b.type = 'button';
      b.innerHTML = '<strong></strong><span></span>';
      document.body.appendChild(b);
    }
    b.firstChild.textContent = title || 'Align';
    b.lastChild.textContent = body || '';
    b.onclick = function () { b.classList.remove('show'); openChat(chat); };
    b.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { b.classList.remove('show'); }, 4500);
  }

  /** opts : { id, title, body, chat } – id = identifiant unique du message */
  window.alignNotifyIncoming = function (o) {
    if (!o || !once(o.id)) return;
    var key = activeChatKey();
    if (document.hidden) {
      // Le Push (service worker) s'en charge. Repli local seulement si ce téléphone n'a pas de Push actif.
      var pushOk = window.__alignPushReady && ('Notification' in window) && Notification.permission === 'granted';
      if (!pushOk && typeof window.showAlignNotification === 'function') window.showAlignNotification(o.title || 'Align', o.body || 'Nouveau message');
      return;
    }
    if (o.chat && key === o.chat) return;      // on lit déjà cette conversation
    banner(o.title, o.body, o.chat);
    beep();
  };

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      var m = e.data || {};
      if (m.type === 'align-msg') window.alignNotifyIncoming({ id: m.msgId, title: m.title, body: m.body, chat: m.chat });
      else if ((m.type === 'align-call' || m.type === 'align-call-end') && typeof window.alignCheckCalls === 'function') window.alignCheckCalls();
    });
  }
  window.addEventListener('DOMContentLoaded', function () { window.alignSyncSwAuth(); });
  window.addEventListener('load', function () { window.alignSyncSwAuth(); });

  // --- Réglage « bip dans l'app »
  window.addEventListener('DOMContentLoaded', function () {
    var c = document.getElementById('pref-inapp-sound');
    if (!c) return;
    c.checked = soundOn();
    c.addEventListener('change', function () { try { localStorage.setItem('align_sound', c.checked ? '1' : '0'); } catch (e) {} if (c.checked) beep(); });
  });
})();
