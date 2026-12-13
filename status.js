/* status.js – Statuts Align (24 h) : barre d'accueil, lecteur plein écran, création.
   Dépend de api.js (api, *StatusApi), utils.js (toast, show) et state.js (state).
   Tout texte venu d'un autre utilisateur est inséré avec textContent (jamais innerHTML). */
(function () {
  'use strict';

  var IMG_MS = 5000;
  var MAX_IMG_BYTES = 3 * 1024 * 1024;        // photo brute acceptée par le serveur
  var IMG_TARGET_BYTES = 280 * 1024;          // objectif photo : 100–300 Ko
  var MAX_VIDEO_BYTES = 20 * 1024 * 1024;     // vidéo brute acceptée par le serveur
  var VIDEO_TARGET_BYTES = 3 * 1024 * 1024;   // objectif vidéo : 3 Mo
  var MAX_VIDEO_SECS = 30;
  var MAX_VIDEOS_PER_DAY = 2;
  var VIS_KEY = 'align_status_visibility';
  var TEXT_MAX = 700;
  var BG_COLORS = ['#5B3CF0', '#7C3AED', '#DB2777', '#E11D48', '#EA580C', '#CA8A04', '#16A34A', '#0891B2', '#1D4ED8', '#111827'];
  var FG_COLORS = ['#FFFFFF', '#111827', '#FDE68A', '#BBF7D0', '#BFDBFE', '#FBCFE8'];

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function notify(msg) { if (typeof toast === 'function') toast(msg); }

  /* URL utilisable dans src= (DOM, pas innerHTML) : http(s), blob:, data:image, chemin du site */
  function safeSrc(u) {
    u = String(u == null ? '' : u).trim();
    if (/^(https?:)?\/\//i.test(u) || /^blob:/i.test(u) || /^data:image\//i.test(u) || /^\/[^/\\]/.test(u)) return u;
    return '';
  }
  function validColor(c, fallback) { return /^#[0-9a-fA-F]{6}$/.test(c || '') ? c : fallback; }

  function ago(ts) {
    var s = Math.max(0, Math.floor(Date.now() / 1000 - Number(ts)));
    if (s < 60) return "À l'instant";
    if (s < 3600) return 'Il y a ' + Math.floor(s / 60) + ' min';
    if (s < 86400) return 'Il y a ' + Math.floor(s / 3600) + ' h';
    var d = new Date(Number(ts) * 1000);
    return d.getDate() + '/' + (d.getMonth() + 1) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function avatarNode(user, cls) {
    var a = el('span', 'al-avatar ' + (cls || ''));
    var src = safeSrc(user && (user.avatar_url || user.avatar));
    if (src) {
      var img = document.createElement('img');
      img.src = src;
      img.alt = '';
      a.appendChild(img);
    } else {
      a.textContent = ((user && user.name) || '?').charAt(0).toUpperCase();
    }
    return a;
  }

  /* ====================================================================== */
  /* Données                                                                 */
  /* ====================================================================== */
  var data = { me: { statuses: [] }, friends: [] };
  var lastLoad = 0;
  var loading = false;

  function myUser() {
    var u = (typeof state !== 'undefined' && state.user) || {};
    return {
      id: u.id,
      name: u.firstname || u.name || 'Moi',
      avatar_url: u.avatar || u.avatar_url || ''
    };
  }

  async function loadStatuses(force) {
    if (loading) return;
    if (typeof getToken !== 'function' || !getToken() || window.__waitlist) return;
    if (!force && Date.now() - lastLoad < 5000) return;
    loading = true;
    try {
      var d = await listStatusesApi();
      data.me = d.me || { statuses: [] };
      if (data.me.video_quota && data.me.video_quota.max) MAX_VIDEOS_PER_DAY = data.me.video_quota.max;
      data.friends = d.friends || [];
      lastLoad = Date.now();
    } catch (e) {
      // Hors ligne / API pas encore déployée : on garde l'affichage actuel
      console.warn('statuses', e && e.message);
    } finally {
      loading = false;
    }
    renderRow();
  }

  /* ====================================================================== */
  /* Barre de cercles                                                        */
  /* ====================================================================== */
  /* Anneau segmenté (un arc par statut) : violet = non vu, gris = vu */
  function ringBackground(viewedList) {
    var n = viewedList.length;
    if (!n) return '';
    var c = function (v) { return v ? 'var(--st-seen)' : 'var(--st-unseen)'; };
    if (n === 1 || n > 20) return c(viewedList.every(Boolean));
    var gap = 8, seg = 360 / n, parts = [];
    for (var i = 0; i < n; i++) {
      var a = i * seg + gap / 2, b = (i + 1) * seg - gap / 2;
      parts.push('transparent ' + (i * seg) + 'deg ' + a + 'deg', c(viewedList[i]) + ' ' + a + 'deg ' + b + 'deg', 'transparent ' + b + 'deg ' + ((i + 1) * seg) + 'deg');
    }
    return 'conic-gradient(' + parts.join(',') + ')';
  }

  function mkItem(label, ring, inner, seen) {
    var b = el('button', 'st-item' + (seen ? ' seen' : ''));
    b.type = 'button';
    b.appendChild(ring);
    b.appendChild(el('span', 'st-name', label));
    return b;
  }

  function mineItem() {
    var mine = data.me.statuses || [];
    var ring = el('span', 'st-ring' + (mine.length ? '' : ' empty'));
    var inner = el('span', 'st-ring-in');
    var b;
    if (!mine.length) {
      inner.textContent = '+';
      ring.appendChild(inner);
      b = mkItem('Mon statut', ring, inner, false);
      b.setAttribute('aria-label', 'Ajouter un statut');
      b.onclick = openChooser;
    } else {
      ring.style.setProperty('--st-ring', ringBackground(mine.map(function () { return false; })));
      inner.appendChild(avatarNode(myUser()));
      ring.appendChild(inner);
      var plus = el('span', 'st-plus', '+');
      plus.setAttribute('role', 'button');
      plus.setAttribute('aria-label', 'Ajouter un statut');
      plus.onclick = function (e) { e.stopPropagation(); openChooser(); };
      ring.appendChild(plus);
      b = mkItem('Mon statut', ring, inner, false);
      b.onclick = function () { openViewer([mineGroup()], 0); };
    }
    return b;
  }

  function mineGroup() {
    return { user: myUser(), statuses: data.me.statuses || [], mine: true };
  }

  /* Pastille « compte vérifié » (texte inséré par textContent) */
  function officialBadge() {
    var b = el('span', 'st-badge', '✓');
    b.setAttribute('aria-label', 'Compte officiel');
    return b;
  }

  function friendItem(g, idx) {
    var allSeen = g.statuses.every(function (s) { return s.viewed; });
    var ring = el('span', 'st-ring' + (g.official ? ' official' : ''));
    ring.style.setProperty('--st-ring', ringBackground(g.statuses.map(function (s) { return !!s.viewed; })));
    var inner = el('span', 'st-ring-in');
    inner.appendChild(avatarNode(g.user));
    ring.appendChild(inner);
    if (g.official) ring.appendChild(officialBadge());
    var label = g.official ? 'Align' : (g.user.firstname || g.user.name || (g.is_friend === false ? 'Utilisateur' : 'Ami'));
    var b = mkItem((g.is_friend === false && !g.official ? '🌍 ' : '') + label, ring, inner, allSeen);
    if (g.official) { b.classList.add('official'); b.title = 'Compte officiel Align'; }
    else if (g.is_friend === false) b.title = 'Statut public';
    b.onclick = function () { openViewer(data.friends.slice(idx), 0); };
    return b;
  }

  function renderRow() {
    var row = $('st-row');
    if (!row) return;
    row.textContent = '';
    row.appendChild(mineItem());
    data.friends.forEach(function (g, i) { row.appendChild(friendItem(g, i)); });
    var all = $('st-seeall');
    if (all) all.hidden = !data.friends.length;
  }

  /* « Voir tous » : liste des statuts récents des amis */
  function openAllSheet() {
    var box = el('div');
    box.appendChild(el('div', 'st-sheet-title', 'Statuts récents'));
    if (!data.friends.length) box.appendChild(el('div', 'st-empty', 'Aucun statut pour le moment.'));
    data.friends.forEach(function (g, i) {
      var allSeen = g.statuses.every(function (s) { return s.viewed; });
      var row = el('div', 'st-person');
      row.style.cursor = 'pointer';
      var ring = el('span', 'st-ring' + (g.official ? ' official' : ''));
      ring.style.width = ring.style.height = '48px';
      ring.style.setProperty('--st-ring', ringBackground(g.statuses.map(function (s) { return !!s.viewed; })));
      var inner = el('span', 'st-ring-in');
      inner.appendChild(avatarNode(g.user));
      ring.appendChild(inner);
      row.appendChild(ring);
      var main = el('div', 'st-person-main');
      var pname = el('div', 'st-person-name', g.user.name || 'Ami');
      if (g.official) pname.appendChild(el('span', 'st-badge-inline', '✓ Officiel'));
      main.appendChild(pname);
      main.appendChild(el('div', 'st-person-sub', ago(g.latest_at) + (g.official ? ' · Compte officiel' : g.is_friend === false ? ' · 🌍 Public' : '') + (allSeen ? '' : ' · Nouveau')));
      row.appendChild(main);
      row.onclick = function () { closeSheet(); openViewer(data.friends.slice(i), 0); };
      box.appendChild(row);
    });
    openSheet(box);
  }

  /* ====================================================================== */
  /* Fenêtre du bas                                                          */
  /* ====================================================================== */
  var sheetOnClose = null;
  function openSheet(node, onClose) {
    var panel = $('st-sheet-panel');
    panel.textContent = '';
    panel.appendChild(node);
    sheetOnClose = onClose || null;
    $('st-sheet').hidden = false;
  }
  function closeSheet() {
    var s = $('st-sheet');
    if (s.hidden) return;
    s.hidden = true;
    $('st-sheet-panel').textContent = '';
    var cb = sheetOnClose;
    sheetOnClose = null;
    if (cb) cb();
  }

  /* ====================================================================== */
  /* Lecteur plein écran                                                     */
  /* ====================================================================== */
  var V = {
    open: false, queue: [], gi: 0, si: 0, elapsed: 0, dur: IMG_MS, ready: false,
    pauses: {}, raf: 0, last: 0, video: null, token: 0, muted: false,
    down: null, holdTimer: 0, bars: [], histPushed: false
  };

  function curGroup() { return V.queue[V.gi]; }
  function curStatus() { var g = curGroup(); return g && g.statuses[V.si]; }

  function hasPause() { return Object.keys(V.pauses).length > 0; }
  function setPause(reason, on) {
    if (on) V.pauses[reason] = true; else delete V.pauses[reason];
    syncPlayback();
  }
  function syncPlayback() {
    var v = V.video;
    if (!v) return;
    if (hasPause()) v.pause();
    else if (V.ready) {
      var p = v.play();
      if (p && p.catch) p.catch(function () {
        // Lecture avec son refusée par le navigateur : on relance sans le son
        v.muted = true; V.muted = true; updateSoundBtn();
        v.play().catch(function () {});
      });
    }
  }

  function openViewer(queue, startIdx) {
    queue = (queue || []).filter(function (g) { return g && g.statuses && g.statuses.length; });
    if (!queue.length) return;
    V.queue = queue;
    V.gi = startIdx || 0;
    V.pauses = {};
    V.open = true;
    $('st-viewer').hidden = false;
    document.body.classList.add('st-lock');
    // Bouton « retour » du téléphone = fermer le lecteur
    try { history.pushState({ stViewer: 1 }, ''); V.histPushed = true; } catch (e) { V.histPushed = false; }
    startGroup();
    V.last = performance.now();
    cancelAnimationFrame(V.raf);
    V.raf = requestAnimationFrame(tick);
  }

  function startGroup() {
    var g = curGroup();
    var first = 0;
    for (var i = 0; i < g.statuses.length; i++) { if (!g.statuses[i].viewed && !g.mine) { first = i; break; } }
    V.si = first;
    showCurrent();
  }

  function clearStage() {
    if (V.video) {
      try { V.video.pause(); V.video.removeAttribute('src'); V.video.load(); } catch (e) {}
      V.video = null;
    }
    $('st-v-stage').textContent = '';
  }

  function buildBars() {
    var wrap = $('st-v-bars');
    wrap.textContent = '';
    V.bars = [];
    curGroup().statuses.forEach(function (s, i) {
      var bar = el('div', 'st-v-bar');
      var fill = el('div', 'st-v-fill');
      fill.style.transform = 'scaleX(' + (i < V.si ? 1 : 0) + ')';
      bar.appendChild(fill);
      wrap.appendChild(bar);
      V.bars.push(fill);
    });
  }

  function showCurrent() {
    var g = curGroup(), s = curStatus();
    if (!g || !s) return closeViewer();
    var my = ++V.token;
    clearStage();
    V.elapsed = 0; V.ready = false; V.dur = IMG_MS;
    buildBars();

    $('st-v-avatar').textContent = '';
    $('st-v-avatar').appendChild(avatarNode(g.user).firstChild || document.createTextNode(((g.user.name || '?')).charAt(0).toUpperCase()));
    $('st-v-name').textContent = g.mine ? 'Mon statut' : (g.user.name || 'Ami');
    if (g.official) $('st-v-name').appendChild(el('span', 'st-badge-inline', '✓ Officiel'));
    $('st-v-time').textContent = ago(s.created_at) + (g.official ? ' · Compte officiel Align' : '') + (g.mine ? (s.visibility === 'public' ? ' · 🌍 Tout le monde' : ' · 👥 Mes amis') : '');
    $('st-v-caption').textContent = s.type === 'text' ? '' : (s.content || '');
    $('st-v-sound').hidden = s.type !== 'video';
    $('st-v-del').hidden = !g.mine;
    $('st-v-add').hidden = !g.mine;
    var vb = $('st-v-views');
    vb.hidden = !g.mine;
    $('st-v-viewcount').textContent = String(s.view_count || 0);
    renderLike(s, g);
    renderReplyBar(s, g);

    var stage = $('st-v-stage');
    if (s.type === 'text') {
      var t = el('div', 'st-v-text', s.content || '');
      var len = (s.content || '').length;
      t.className += len > 220 ? ' s' : len > 90 ? ' m' : ' l';
      t.style.background = validColor(s.background_color, '#5B3CF0');
      t.style.color = validColor(s.text_color, '#FFFFFF');
      stage.appendChild(t);
      V.dur = Math.min(10000, Math.max(IMG_MS, 3000 + len * 40));
      V.ready = true;
    } else if (s.type === 'image') {
      var loader = el('div', 'st-v-loader');
      stage.appendChild(loader);
      var img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.onload = function () {
        if (my !== V.token) return;
        loader.remove();
        stage.appendChild(img);
        V.ready = true;
      };
      img.onerror = function () {
        if (my !== V.token) return;
        loader.remove();
        notify('Image indisponible');
        setTimeout(function () { if (my === V.token) next(); }, 1200);
      };
      img.src = safeSrc(s.media_url);
    } else if (s.type === 'video') {
      var ld = el('div', 'st-v-loader');
      stage.appendChild(ld);
      var v = document.createElement('video');
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.preload = 'auto';
      v.muted = V.muted;
      v.onloadedmetadata = function () {
        if (my !== V.token) return;
        if (isFinite(v.duration) && v.duration > 0) V.dur = v.duration * 1000;
      };
      v.oncanplay = function () {
        if (my !== V.token || V.ready) return;
        ld.remove();
        V.ready = true;
        syncPlayback();
      };
      v.onwaiting = function () { if (my === V.token && !ld.parentNode) stage.appendChild(ld); };
      v.onplaying = function () { if (ld.parentNode) ld.remove(); };
      v.onended = function () { if (my === V.token) next(); };
      v.onerror = function () {
        if (my !== V.token) return;
        ld.remove();
        notify('Vidéo illisible');
        setTimeout(function () { if (my === V.token) next(); }, 1200);
      };
      // Cache vidéo (state.js) : une vidéo déjà vue est relue depuis le téléphone, sans réseau
      var vurl = safeSrc(s.media_url);
      if (window.AlignVideoCache && AlignVideoCache.isCacheable(vurl)) {
        AlignVideoCache.getObjectUrl(vurl)
          .then(function (local) { if (my === V.token) v.src = local; })
          .catch(function () { if (my === V.token) v.src = vurl; });
      } else {
        v.src = vurl;
      }
      stage.appendChild(v);
      V.video = v;
      updateSoundBtn();
    }
    markViewed(s, g);
  }

  /* ---------- J'aime ---------- */
  function likeApi(id, on) {
    return api('/api/statuses/' + encodeURIComponent(id) + '/like', { method: on ? 'POST' : 'DELETE', body: '{}' });
  }

  function likeBtn() {
    var b = $('st-v-like');
    if (b) return b;
    var anchor = $('st-v-views');
    if (!anchor || !anchor.parentNode) return null;
    b = el('button', 'st-v-like');
    b.id = 'st-v-like';
    b.type = 'button';
    b.appendChild(el('span', 'st-v-like-ic'));
    b.appendChild(el('span', 'st-v-like-n'));
    // Empêche l'appui de passer au lecteur (suivant / pause)
    ['pointerdown', 'pointerup'].forEach(function (ev) { b.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    b.onclick = function (e) { e.stopPropagation(); toggleLike(); };
    anchor.parentNode.insertBefore(b, anchor.nextSibling);
    return b;
  }

  function renderLike(s, g) {
    var b = likeBtn();
    if (!b || !s) return;
    if (s.type == null) { b.hidden = true; return; }
    b.hidden = false;
    var n = Number(s.like_count) || 0;
    b.classList.toggle('on', !!s.liked);
    b.classList.toggle('owner', !!g.mine);
    b.disabled = !!g.mine; // le propriétaire voit le nombre, sans pouvoir aimer
    b.querySelector('.st-v-like-ic').textContent = (s.liked || (g.mine && n)) ? '❤️' : '🤍';
    b.querySelector('.st-v-like-n').textContent = String(n);
    b.setAttribute('aria-pressed', s.liked ? 'true' : 'false');
    b.setAttribute('aria-label', g.mine ? (n + " J'aime") : (s.liked ? "Retirer J'aime" : "J'aime"));
  }

  async function toggleLike() {
    var s = curStatus(), g = curGroup();
    if (!s || !g || g.mine || s._likeBusy) return;
    var want = !s.liked;
    var before = { liked: !!s.liked, n: Number(s.like_count) || 0 };
    s._likeBusy = true;
    s.liked = want;
    s.like_count = Math.max(0, before.n + (want ? 1 : -1));
    renderLike(s, g); // affichage immédiat
    try {
      var d = await likeApi(s.id, want);
      s.liked = !!d.liked;
      s.like_count = Number(d.like_count) || 0;
    } catch (e) {
      s.liked = before.liked;
      s.like_count = before.n;
      notify((e && e.message) || "J'aime impossible");
    } finally {
      s._likeBusy = false;
      if (curStatus() === s) renderLike(s, g);
    }
  }

  /* ---------- Répondre à un statut ---------- */
  var replyBound = false;
  function renderReplyBar(s, g) {
    var f = $('st-v-reply'), inp = $('st-v-reply-input');
    if (!f || !inp) return;
    // Pas de réponse sur mes statuts ni sur ceux du compte officiel
    var show = !!(s && g && !g.mine && !g.official);
    f.hidden = !show;
    // On change de statut : texte et identifiant d'envoi repartent à zéro
    if (inp.dataset.statusId !== String(s && s.id)) {
      inp.value = '';
      inp.dataset.statusId = String(s ? s.id : '');
      delete inp.dataset.cid;
    }
    if (replyBound) return;
    replyBound = true;
    ['pointerdown', 'pointerup'].forEach(function (ev) { f.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    // Pendant la saisie, le statut se met en pause
    inp.addEventListener('focus', function () { setPause('reply', true); });
    inp.addEventListener('blur', function () { setPause('reply', false); });
    inp.addEventListener('keydown', function (e) { e.stopPropagation(); });
    f.addEventListener('submit', function (e) { e.preventDefault(); sendReply(); });
  }

  async function sendReply() {
    var inp = $('st-v-reply-input'), btn = $('st-v-reply-send');
    var s = curStatus(), g = curGroup();
    if (!inp || !s || !g || g.mine || g.official) return;
    var text = inp.value.trim();
    if (!text || btn.disabled) return;
    // Même identifiant tant que ça n'a pas réussi : un nouvel essai ne crée jamais de doublon
    if (!inp.dataset.cid) inp.dataset.cid = (typeof newClientId === 'function') ? newClientId() : String(Date.now()) + Math.random().toString(36).slice(2, 10);
    btn.disabled = true;
    try {
      var d = await replyToStatusApi(s.id, text, inp.dataset.cid);
      inp.value = '';
      delete inp.dataset.cid;
      inp.blur();
      notify(d && d.request ? 'Demande de message envoyée à ' + (g.user.name || 'cette personne') : 'Réponse envoyée');
    } catch (e) {
      var code = e && e.code;
      if (code === 'replies_off' || code === 'replies_friends' || (e && e.status === 403) || (e && e.status === 404)) {
        delete inp.dataset.cid;
        notify((e && e.message) || 'Réponse impossible');
      } else {
        notify('Connexion instable : ta réponse n\'est pas partie, réessaie');
      }
    } finally {
      btn.disabled = false;
    }
  }

  function updateSoundBtn() {
    var b = $('st-v-sound');
    if (!b) return;
    b.textContent = V.muted ? '🔇' : '🔊';
    b.setAttribute('aria-label', V.muted ? 'Activer le son' : 'Couper le son');
  }

  function markViewed(s, g) {
    if (g.mine || s.viewed) return;
    s.viewed = true;
    viewStatusApi(s.id).catch(function (e) {
      if (!e || !e.status || e.status >= 500) s.viewed = false; // réessai à la prochaine ouverture
    });
  }

  function setProgress(p) {
    var f = V.bars[V.si];
    if (f) f.style.transform = 'scaleX(' + Math.max(0, Math.min(1, p)) + ')';
  }

  function tick(t) {
    if (!V.open) return;
    V.raf = requestAnimationFrame(tick);
    var dt = t - V.last;
    V.last = t;
    if (hasPause() || !V.ready) return;
    if (V.video) {
      if (isFinite(V.video.duration) && V.video.duration > 0) V.dur = V.video.duration * 1000;
      V.elapsed = V.video.currentTime * 1000;
    } else {
      V.elapsed += Math.min(dt, 100);
    }
    setProgress(V.elapsed / V.dur);
    if (!V.video && V.elapsed >= V.dur) next();
  }

  function next() {
    var g = curGroup();
    if (V.si < g.statuses.length - 1) { V.si++; return showCurrent(); }
    if (V.gi < V.queue.length - 1) { V.gi++; V.si = 0; return startGroupFromFirst(); }
    closeViewer();
  }
  function startGroupFromFirst() { V.si = 0; showCurrent(); }

  function prev() {
    if (V.elapsed > 1000) return showCurrent(); // relire le statut en cours
    if (V.si > 0) { V.si--; return showCurrent(); }
    if (V.gi > 0) { V.gi--; V.si = curGroup().statuses.length - 1; return showCurrent(); }
    showCurrent();
  }

  function closeViewer(fromPop) {
    if (!V.open) return;
    V.open = false;
    V.token++;
    cancelAnimationFrame(V.raf);
    clearTimeout(V.holdTimer);
    clearStage();
    closeSheet();
    $('st-viewer').hidden = true;
    $('st-viewer').classList.remove('holding');
    document.body.classList.remove('st-lock');
    V.pauses = {};
    if (V.histPushed && !fromPop) { V.histPushed = false; try { history.back(); } catch (e) {} }
    V.histPushed = false;
    renderRow();
    loadStatuses(true);
  }

  /* Appui prolongé = pause ; appui court = gauche : précédent / droite : suivant ; glisser vers le bas = fermer */
  function bindViewer() {
    var touch = $('st-v-touch');
    function endPress() {
      clearTimeout(V.holdTimer);
      if (V.down && V.down.held) {
        setPause('hold', false);
        $('st-viewer').classList.remove('holding');
      }
    }
    touch.addEventListener('pointerdown', function (e) {
      V.down = { x: e.clientX, y: e.clientY, held: false, moved: false };
      try { touch.setPointerCapture(e.pointerId); } catch (err) {}
      clearTimeout(V.holdTimer);
      V.holdTimer = setTimeout(function () {
        if (!V.down) return;
        V.down.held = true;
        setPause('hold', true);
        $('st-viewer').classList.add('holding');
      }, 250);
    });
    touch.addEventListener('pointermove', function (e) {
      if (!V.down) return;
      var dx = e.clientX - V.down.x, dy = e.clientY - V.down.y;
      if (Math.abs(dx) > 12 || Math.abs(dy) > 12) V.down.moved = true;
      if (dy > 110 && Math.abs(dx) < 90) { endPress(); V.down = null; closeViewer(); }
    });
    touch.addEventListener('pointerup', function (e) {
      if (!V.down) return;
      var d = V.down;
      endPress();
      V.down = null;
      if (d.held || d.moved) return;
      if (e.clientX < window.innerWidth / 3) prev(); else next();
    });
    touch.addEventListener('pointercancel', function () { endPress(); V.down = null; });
    touch.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    $('st-v-close').onclick = function () { closeViewer(); };
    $('st-v-sound').onclick = function () {
      V.muted = !V.muted;
      if (V.video) V.video.muted = V.muted;
      updateSoundBtn();
    };
    $('st-v-add').onclick = function () { closeViewer(); openChooser(); };
    $('st-v-del').onclick = askDelete;
    $('st-v-views').onclick = showViewers;

    document.addEventListener('keydown', function (e) {
      if (!V.open) return;
      if (e.target && e.target.id === 'st-v-reply-input') { if (e.key === 'Escape') e.target.blur(); return; }
      if (e.key === 'Escape') closeViewer();
      else if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') prev();
    });
    // Appli en arrière-plan : pause (reprise au retour)
    document.addEventListener('visibilitychange', function () {
      if (V.open) setPause('hidden', document.hidden);
      else if (!document.hidden) maybeRefreshHome();
    });
    window.addEventListener('pagehide', function () { if (V.open) setPause('hidden', true); });
    window.addEventListener('popstate', function () { if (V.open) { V.histPushed = false; closeViewer(true); } });
  }

  /* Propriétaire : liste des spectateurs */
  async function showViewers() {
    var s = curStatus(), g = curGroup();
    if (!s || !g || !g.mine) return;
    setPause('sheet', true);
    var box = el('div');
    box.appendChild(el('div', 'st-sheet-title', 'Vu par'));
    var body = el('div');
    body.appendChild(el('div', 'st-empty', 'Chargement…'));
    box.appendChild(body);
    openSheet(box, function () { setPause('sheet', false); });
    try {
      var d = await statusViewsApi(s.id);
      var list = d.viewers || [];
      s.view_count = list.length;
      if (d.like_count != null) { s.like_count = Number(d.like_count) || 0; renderLike(s, g); }
      $('st-v-viewcount').textContent = String(list.length);
      box.firstChild.textContent = 'Vu par ' + list.length + ' · ❤️ ' + (Number(s.like_count) || 0);
      body.textContent = '';
      if (!list.length) body.appendChild(el('div', 'st-empty', "Personne n'a encore vu ce statut."));
      list.forEach(function (v) {
        var row = el('div', 'st-person');
        row.appendChild(avatarNode(v.user, 'sm'));
        var main = el('div', 'st-person-main');
        main.appendChild(el('div', 'st-person-name', (v.user && v.user.name) || 'Utilisateur'));
        main.appendChild(el('div', 'st-person-sub', ago(v.viewed_at)));
        row.appendChild(main);
        if (v.liked) row.appendChild(el('span', 'st-person-like', '❤️'));
        body.appendChild(row);
      });
    } catch (e) {
      body.textContent = '';
      body.appendChild(el('div', 'st-empty', (e && e.message) || 'Erreur'));
    }
  }

  /* Propriétaire : suppression */
  function askDelete() {
    var s = curStatus();
    if (!s) return;
    setPause('sheet', true);
    var box = el('div');
    box.appendChild(el('div', 'st-sheet-title', 'Supprimer ce statut ?'));
    box.appendChild(el('div', 'st-sheet-text', 'Il disparaîtra pour tout le monde.'));
    var actions = el('div', 'st-sheet-actions');
    var no = el('button', 'al-btn soft', 'Annuler'); no.type = 'button';
    var yes = el('button', 'al-btn danger solid', 'Supprimer'); yes.type = 'button';
    no.onclick = closeSheet;
    yes.onclick = async function () {
      yes.disabled = true;
      try {
        await deleteStatusApi(s.id);
        var g = curGroup();
        var idx = g.statuses.indexOf(s);
        if (idx >= 0) g.statuses.splice(idx, 1);
        closeSheet();
        if (!g.statuses.length) { closeViewer(); }
        else { if (V.si >= g.statuses.length) V.si = g.statuses.length - 1; showCurrent(); }
        notify('Statut supprimé');
      } catch (e) {
        yes.disabled = false;
        notify((e && e.message) || 'Suppression impossible');
      }
    };
    actions.appendChild(no);
    actions.appendChild(yes);
    box.appendChild(actions);
    openSheet(box, function () { setPause('sheet', false); });
  }

  /* ====================================================================== */
  /* Création                                                                */
  /* ====================================================================== */
  var C = { kind: null, file: null, previewUrl: null, bg: BG_COLORS[0], fg: FG_COLORS[0], busy: false, prep: null, job: null, visibility: 'friends' };
  try { if (localStorage.getItem(VIS_KEY) === 'public') C.visibility = 'public'; } catch (e) {}

  function videosLeft() {
    var q = data.me && data.me.video_quota;
    return q && typeof q.remaining === 'number' ? q.remaining : MAX_VIDEOS_PER_DAY;
  }

  function openChooser() {
    var box = el('div');
    box.appendChild(el('div', 'st-sheet-title', 'Nouveau statut'));
    var grid = el('div', 'st-choices');
    [['📷', 'Photo', 'image'], ['🎥', 'Vidéo', 'video'], ['✏️', 'Texte', 'text']].forEach(function (c) {
      var b = el('button', 'st-choice');
      b.type = 'button';
      b.appendChild(el('span', null, c[0]));
      b.appendChild(el('span', null, c[1]));
      if (c[2] === 'video') {
        b.appendChild(el('span', 'st-choice-sub', videosLeft() + '/' + MAX_VIDEOS_PER_DAY + " aujourd'hui"));
        if (videosLeft() <= 0) b.classList.add('off');
      }
      b.onclick = function () {
        closeSheet();
        if (c[2] === 'text') startComposer('text', null);
        else if (c[2] === 'video' && videosLeft() <= 0) notify('Limite atteinte : ' + MAX_VIDEOS_PER_DAY + ' vidéos de statut par jour');
        else { var inp = $(c[2] === 'image' ? 'st-in-image' : 'st-in-video'); inp.value = ''; inp.click(); }
      };
      grid.appendChild(b);
    });
    box.appendChild(grid);
    openSheet(box);
  }

  function videoDuration(file) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var v = document.createElement('video');
      var done = function (d) { URL.revokeObjectURL(url); resolve(d); };
      v.preload = 'metadata';
      v.onloadedmetadata = function () { done(v.duration); };
      v.onerror = function () { done(null); }; // illisible ici : le serveur tranchera
      v.src = url;
    });
  }

  /* Photo : redimensionnée + qualité ajustée jusqu'à ~100–300 Ko (JPG) */
  function canvasBlob(c, q) {
    return new Promise(function (resolve) { c.toBlob(function (bl) { resolve(bl); }, 'image/jpeg', q); });
  }
  function compressImage(file) {
    return new Promise(function (resolve) {
      if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) return resolve(file);
      if (/gif/i.test(file.type) && file.size <= IMG_TARGET_BYTES) return resolve(file); // GIF animé léger : intact
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = async function () {
        try {
          var w0 = img.naturalWidth, h0 = img.naturalHeight;
          var max = 1280, best = null;
          for (var round = 0; round < 4 && !best; round++) {
            var k = Math.min(1, max / Math.max(w0, h0));
            var c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
            var ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; // fond blanc pour les PNG transparents
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            var q = 0.82, blob = null;
            while (q >= 0.42) {
              blob = await canvasBlob(c, q);
              if (blob && blob.size <= IMG_TARGET_BYTES) break;
              q -= 0.1;
            }
            if (blob && blob.size <= IMG_TARGET_BYTES) best = blob;
            else if (round === 3) best = blob; // dernier essai : on garde le plus léger obtenu
            max = Math.round(max * 0.8);
          }
          URL.revokeObjectURL(url);
          if (!best || (best.size >= file.size && file.size <= IMG_TARGET_BYTES)) return resolve(file);
          resolve(new File([best], 'statut.jpg', { type: 'image/jpeg' }));
        } catch (e) { URL.revokeObjectURL(url); resolve(file); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  /* Vidéo : coupée à 30 s et réencodée (~3 Mo) dans le navigateur quand c'est possible.
     Le serveur recompresse aussi (Cloudinary) : la limite est garantie même si ce navigateur ne sait pas. */
  function canReencode() {
    var v = document.createElement('video');
    return typeof MediaRecorder !== 'undefined' &&
      (typeof v.captureStream === 'function' || typeof v.mozCaptureStream === 'function');
  }

  function compressVideo(file, duration, job) {
    return new Promise(function (resolve) {
      if (!canReencode()) return resolve(null);
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return resolve(null); // sans Web Audio on perdrait le son : Cloudinary compressera
      var url = URL.createObjectURL(file);
      var v = document.createElement('video');
      v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto';
      var actx = null;
      v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;';
      document.body.appendChild(v);
      var done = false, rec = null, stopTimer = 0, progTimer = 0;
      function finish(result) {
        if (done) return;
        done = true;
        clearTimeout(stopTimer); clearInterval(progTimer);
        try { v.pause(); } catch (e) {}
        try { if (actx) actx.close(); } catch (e) {}
        v.remove();
        URL.revokeObjectURL(url);
        resolve(result);
      }
      job.cancel = function () { try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (e) {} finish(null); };
      v.onerror = function () { finish(null); };
      v.onloadedmetadata = async function () {
        try {
          var len = Math.min(isFinite(v.duration) && v.duration > 0 ? v.duration : (duration || MAX_VIDEO_SECS), MAX_VIDEO_SECS);
          // Le son passe par Web Audio (capturé, mais pas joué dans le haut-parleur)
          actx = new Ctx();
          var dest = actx.createMediaStreamDestination();
          actx.createMediaElementSource(v).connect(dest);
          v.muted = false;
          await actx.resume();
          await v.play(); // si le navigateur refuse la lecture → catch → envoi sans réencodage
          var cap = typeof v.captureStream === 'function' ? v.captureStream() : v.mozCaptureStream();
          var stream = new MediaStream(cap.getVideoTracks().concat(dest.stream.getAudioTracks()));
          var types = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
          var mime = '';
          for (var i = 0; i < types.length; i++) { if (MediaRecorder.isTypeSupported(types[i])) { mime = types[i]; break; } }
          // ~3 Mo / 30 s ≈ 800 kb/s au total → marge : 650 kb/s vidéo + 48 kb/s audio
          var bits = Math.floor((VIDEO_TARGET_BYTES * 8 * 0.85) / Math.max(1, len)) - 48000;
          var vbps = Math.max(250000, Math.min(1200000, bits));
          try { rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: vbps, audioBitsPerSecond: 48000 }); }
          catch (e) { rec = new MediaRecorder(stream); }
          var chunks = [];
          rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
          rec.onerror = function () { finish(null); };
          rec.onstop = function () {
            try { stream.getTracks().forEach(function (t) { t.stop(); }); cap.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
            var type = (rec.mimeType || mime || 'video/webm').split(';')[0];
            var blob = new Blob(chunks, { type: type });
            if (!blob.size) return finish(null);
            finish(new File([blob], 'statut.' + (type.indexOf('mp4') >= 0 ? 'mp4' : 'webm'), { type: type }));
          };
          rec.start(500);
          progTimer = setInterval(function () { if (job.onProgress) job.onProgress(Math.min(1, v.currentTime / len)); }, 300);
          stopTimer = setTimeout(function () { if (rec.state !== 'inactive') rec.stop(); }, Math.ceil(len * 1000) + 300);
          v.onended = function () { if (rec.state !== 'inactive') rec.stop(); };
        } catch (e) { finish(null); }
      };
      v.src = url;
    });
  }

  /* Prépare la vidéo à envoyer : garde l'original s'il respecte déjà les limites */
  async function prepareVideo(file, duration, job) {
    var tooLong = duration && duration > MAX_VIDEO_SECS + 0.5;
    if (!tooLong && file.size <= VIDEO_TARGET_BYTES) return file;
    var out = await compressVideo(file, duration, job);
    if (job.cancelled) return null;
    if (out && out.size > 1000 && (tooLong || out.size < file.size)) return out;
    if (file.size > MAX_VIDEO_BYTES) throw new Error('Vidéo trop lourde (' + Math.round(MAX_VIDEO_BYTES / 1048576) + ' Mo max), raccourcis-la');
    if (tooLong) notify('Seules les ' + MAX_VIDEO_SECS + ' premières secondes seront publiées');
    return file; // le serveur coupe à 30 s et compresse
  }

  async function onFilePicked(kind, input) {
    var f = input.files && input.files[0];
    if (!f) return;
    if (kind === 'image') {
      if (!/^image\//.test(f.type)) return notify('Choisis une photo');
      notify('Compression de la photo…');
      f = await compressImage(f);
      if (f.size > MAX_IMG_BYTES) return notify('Photo trop lourde (' + Math.round(MAX_IMG_BYTES / 1048576) + ' Mo max)');
      startComposer(kind, f);
    } else {
      if (!/^video\//.test(f.type)) return notify('Choisis une vidéo');
      if (videosLeft() <= 0) return notify('Limite atteinte : ' + MAX_VIDEOS_PER_DAY + ' vidéos de statut par jour');
      var d = await videoDuration(f);
      if (d && d > MAX_VIDEO_SECS + 0.5 && !canReencode() && f.size > MAX_VIDEO_BYTES) {
        return notify('Vidéo trop longue (' + MAX_VIDEO_SECS + ' s max)');
      }
      startComposer(kind, f);
      // Compression en arrière-plan pendant que l'utilisateur écrit sa légende
      var job = { cancelled: false, cancel: null, onProgress: null };
      C.job = job;
      if (d && d > MAX_VIDEO_SECS + 0.5) notify('Vidéo coupée à ' + MAX_VIDEO_SECS + ' s');
      C.prep = prepareVideo(f, d, job);
      C.prep.catch(function () {}); // l'erreur est affichée à la publication
    }
  }

  function swatches(boxId, colors, key) {
    var box = $(boxId);
    box.querySelectorAll('.st-sw').forEach(function (n) { n.remove(); });
    colors.forEach(function (col) {
      var b = el('button', 'st-sw' + (C[key] === col ? ' on' : ''));
      b.type = 'button';
      b.style.background = col;
      b.setAttribute('aria-label', col);
      b.onclick = function () { C[key] = col; applyTextColors(); swatches(boxId, colors, key); };
      box.appendChild(b);
    });
  }

  function applyTextColors() {
    var st = $('st-c-stage');
    st.style.setProperty('--st-bg', C.bg);
    st.style.setProperty('--st-fg', C.fg);
  }

  /* Choix « Mes amis » / « Tout le monde » (ajouté au compositeur, au-dessus de la barre d'envoi) */
  function visibilityControl() {
    var box = $('st-c-vis');
    if (!box) {
      var bar = $('st-c-send') && $('st-c-send').parentNode;
      if (!bar || !bar.parentNode) return;
      box = el('div', 'st-c-vis');
      box.id = 'st-c-vis';
      box.setAttribute('role', 'radiogroup');
      box.setAttribute('aria-label', 'Qui peut voir ce statut');
      [['friends', '👥 Mes amis'], ['public', '🌍 Tout le monde']].forEach(function (o) {
        var b = el('button', 'st-c-vis-opt', o[1]);
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.dataset.vis = o[0];
        b.onclick = function () {
          if (C.busy) return;
          C.visibility = o[0];
          try { localStorage.setItem(VIS_KEY, o[0]); } catch (e) {}
          visibilityControl();
        };
        box.appendChild(b);
      });
      bar.parentNode.insertBefore(box, bar);
    }
    box.querySelectorAll('.st-c-vis-opt').forEach(function (b) {
      var on = b.dataset.vis === C.visibility;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function startComposer(kind, file) {
    if (C.job) { C.job.cancelled = true; if (C.job.cancel) C.job.cancel(); }
    C.job = null; C.prep = null;
    C.kind = kind; C.file = file; C.busy = false;
    if (C.previewUrl) { URL.revokeObjectURL(C.previewUrl); C.previewUrl = null; }
    var stage = $('st-c-stage');
    stage.textContent = '';
    stage.className = 'st-c-stage' + (kind === 'text' ? ' text' : '');
    $('st-c-title').textContent = kind === 'image' ? 'Photo' : kind === 'video' ? 'Vidéo' : 'Texte';
    $('st-c-progress').style.width = '0';
    var cap = $('st-c-caption'), cnt = $('st-c-count');
    cap.value = '';
    $('st-c-send').disabled = false;

    if (kind === 'text') {
      C.bg = BG_COLORS[0]; C.fg = FG_COLORS[0];
      var ta = el('textarea', 'st-c-text');
      ta.id = 'st-c-text';
      ta.maxLength = TEXT_MAX;
      ta.placeholder = 'Écris ton statut…';
      ta.oninput = function () {
        var n = ta.value.length;
        ta.className = 'st-c-text' + (n > 220 ? ' s' : n > 90 ? ' m' : '');
        cnt.textContent = n + '/' + TEXT_MAX;
      };
      stage.appendChild(ta);
      applyTextColors();
      swatches('st-c-bg', BG_COLORS, 'bg');
      swatches('st-c-fg', FG_COLORS, 'fg');
      $('st-c-tools').hidden = false;
      cap.hidden = true; cnt.hidden = false; cnt.textContent = '0/' + TEXT_MAX;
      setTimeout(function () { ta.focus(); }, 80);
    } else {
      $('st-c-tools').hidden = true;
      cap.hidden = false; cnt.hidden = true;
      C.previewUrl = URL.createObjectURL(file);
      if (kind === 'image') {
        var img = document.createElement('img');
        img.alt = '';
        img.src = C.previewUrl;
        stage.appendChild(img);
      } else {
        var v = document.createElement('video');
        v.src = C.previewUrl;
        v.controls = true;
        v.playsInline = true;
        v.muted = true;
        stage.appendChild(v);
      }
    }
    visibilityControl();
    $('st-composer').hidden = false;
    document.body.classList.add('st-lock');
  }

  function closeComposer() {
    if (C.busy) return;
    $('st-composer').hidden = true;
    $('st-c-stage').textContent = '';
    if (C.previewUrl) { URL.revokeObjectURL(C.previewUrl); C.previewUrl = null; }
    if (C.job) { C.job.cancelled = true; if (C.job.cancel) C.job.cancel(); }
    C.job = null; C.prep = null;
    C.file = null;
    if (!V.open) document.body.classList.remove('st-lock');
  }

  async function publish() {
    if (C.busy) return;
    var fields = { type: C.kind, visibility: C.visibility === 'public' ? 'public' : 'friends' };
    if (C.kind === 'text') {
      var txt = ($('st-c-text').value || '').trim();
      if (!txt) return notify('Écris un texte');
      fields.content = txt;
      fields.background_color = C.bg;
      fields.text_color = C.fg;
    } else {
      fields.content = ($('st-c-caption').value || '').trim();
    }
    C.busy = true;
    $('st-c-send').disabled = true;
    try {
      var file = C.kind === 'text' ? null : C.file;
      var upFrom = 0; // part de la barre déjà utilisée par la compression
      if (C.kind === 'video' && C.prep) {
        upFrom = 0.5;
        if (C.job) C.job.onProgress = function (p) { $('st-c-progress').style.width = Math.round(p * 50) + '%'; };
        notify('Compression de la vidéo…');
        file = await C.prep;
        if (!file) throw new Error('Compression annulée');
      }
      await createStatusApi(fields, file, function (p) {
        $('st-c-progress').style.width = Math.round((upFrom + p * (1 - upFrom)) * 100) + '%';
      });
      if (C.kind === 'video' && data.me.video_quota) {
        data.me.video_quota.used = (data.me.video_quota.used || 0) + 1;
        data.me.video_quota.remaining = Math.max(0, (data.me.video_quota.remaining || 0) - 1);
      }
      C.busy = false;
      closeComposer();
      notify('Statut publié ✅');
      loadStatuses(true);
    } catch (e) {
      C.busy = false;
      $('st-c-send').disabled = false;
      $('st-c-progress').style.width = '0';
      if (e && e.status === 429 && C.kind === 'video' && data.me) {
        data.me.video_quota = { max: MAX_VIDEOS_PER_DAY, used: MAX_VIDEOS_PER_DAY, remaining: 0 };
      }
      notify((e && e.message) || 'Publication impossible');
    }
  }

  /* ====================================================================== */
  /* Démarrage                                                               */
  /* ====================================================================== */
  function maybeRefreshHome() {
    var home = $('screen-home');
    if (home && home.classList.contains('active')) loadStatuses(false);
  }

  function init() {
    var home = $('screen-home');
    if (!home || !$('st-row')) return;
    renderRow(); // « Mon statut + » visible tout de suite
    bindViewer();

    $('st-seeall').onclick = openAllSheet;
    $('st-sheet').addEventListener('click', function (e) { if (e.target === this) closeSheet(); });
    $('st-c-close').onclick = closeComposer;
    $('st-c-send').onclick = publish;
    $('st-in-image').onchange = function () { onFilePicked('image', this); };
    $('st-in-video').onchange = function () { onFilePicked('video', this); };

    new MutationObserver(function () {
      if (home.classList.contains('active')) { renderRow(); loadStatuses(false); }
    }).observe(home, { attributes: true, attributeFilter: ['class'] });
    if (home.classList.contains('active')) loadStatuses(true);

    // Rafraîchissement doux tant que l'accueil est affiché
    setInterval(function () { if (!document.hidden && !V.open) maybeRefreshHome(); }, 90000);
  }

  /* Ouvre directement un statut (depuis une notification) */
  window.alignOpenStatus = async function (id) {
    try {
      var d = await getStatusApi(id);
      if (!d || !d.status) throw new Error('introuvable');
      var st = d.status;
      openViewer([{ user: d.user || {}, statuses: [st], mine: !!st.mine, official: !!st.official }], 0);
      return true;
    } catch (e) {
      notify('Ce statut n\u2019est plus disponible');
      return false;
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
