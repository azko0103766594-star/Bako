/* outbox.js – Mode connexion instable
 *
 * - Un message n'est jamais perdu : il est gardé sur le téléphone (localStorage) jusqu'à ce que le serveur le confirme.
 * - Renvoi automatique après une coupure : au retour du réseau, au retour dans l'app, puis par essais espacés (2 s → 60 s).
 * - Jamais de doublon : l'identifiant du message est fabriqué ICI avant l'envoi et le serveur ignore un identifiant déjà reçu.
 * - Les messages restent dans l'ordre : un message en attente bloque ceux qui le suivent dans la même conversation.
 *
 * Chaque message en attente est affiché dans la conversation avec l'état :
 *   status = 'pending' (🕓 en attente) · 'failed' (⚠ refusé par le serveur, à renvoyer ou supprimer) · absent = envoyé.
 */
(function () {
  'use strict';
  var KEY = 'align_outbox_v1';
  var BACKOFF = [2000, 5000, 10000, 20000, 40000, 60000];
  var SEND_TIMEOUT = 20000;            // une requête qui traîne plus de 20 s est coupée puis réessayée
  var MAX_AGE = 7 * 24 * 3600 * 1000;  // au-delà, on abandonne (et on le dit)
  var queue = [];
  var running = false;
  var timer = null;
  var listeners = [];

  function readStore() {
    try {
      var a = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function writeStore() {
    try { localStorage.setItem(KEY, JSON.stringify(queue)); } catch (e) { /* stockage plein : la file reste en mémoire */ }
  }
  function emit() {
    listeners.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function onChange(fn) { listeners.push(fn); }

  /* ---------- Accès aux messages affichés (cache local) ---------- */
  function listFor(item) {
    if (typeof state === 'undefined') return null;
    if (item.kind === 'private') {
      var c = state.privateChats && state.privateChats[item.target];
      return c ? c.messages : null;
    }
    var sp = state.messages && state.messages[item.target];
    var th = (item.payload && item.payload.thread) || 'general';
    return sp ? sp[th] : null;
  }
  function findLocal(item) {
    var l = listFor(item);
    if (!l) return null;
    for (var i = l.length - 1; i >= 0; i--) if (String(l[i].id) === item.cid) return l[i];
    return null;
  }
  function refreshView(item) {
    try {
      if (item.kind === 'private' && state.currentPrivateCode === item.target && typeof renderPrivateMessages === 'function') renderPrivateMessages();
      if (item.kind === 'space' && state.currentSpaceId === item.target && typeof renderMessages === 'function') renderMessages(false);
      if (item.kind === 'private' && typeof renderPrivateList === 'function') {
        var s = document.getElementById('screen-messages');
        if (s && s.classList.contains('active')) renderPrivateList();
      }
    } catch (e) { /* l'affichage ne doit jamais bloquer l'envoi */ }
  }
  function setLocal(item, status, error) {
    var m = findLocal(item);
    if (m) {
      if (status) m.status = status; else delete m.status;
      if (error) m.error = error; else delete m.error;
    }
    if (typeof save === 'function') save();
    refreshView(item);
  }

  /* ---------- Envoi ---------- */
  function isNetworkError(err) {
    if (!err) return true;
    if (err.name === 'AbortError' || err.name === 'TypeError') return true; // fetch sans réseau / coupé
    var s = err.status;
    if (s === undefined) return false;   // erreur applicative sans code HTTP (ex. liste d'attente) : inutile de réessayer
    return s === 408 || s === 425 || s === 429 || s >= 500;
  }

  async function sendOne(item) {
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var to = ctl ? setTimeout(function () { ctl.abort(); }, SEND_TIMEOUT) : null;
    var body = Object.assign({}, item.payload, { id: item.cid });
    var extra = ctl ? { signal: ctl.signal } : undefined;
    try {
      if (item.kind === 'private') return await sendPrivateMessageApi(item.target, body, extra);
      return await sendSpaceMessageApi(item.target, body, extra);
    } finally {
      if (to) clearTimeout(to);
    }
  }

  function schedule() {
    if (timer) { clearTimeout(timer); timer = null; }
    var next = Infinity;
    queue.forEach(function (it) { if (it.state !== 'failed' && it.nextAt < next) next = it.nextAt; });
    if (next === Infinity) return;
    var wait = Math.max(300, next - Date.now());
    timer = setTimeout(flush, Math.min(wait, 60000));
  }

  async function flush() {
    if (running) return;
    if (typeof getToken === 'function' && !getToken()) return;           // déconnecté : on attend la reconnexion
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { schedule(); return; }
    running = true;
    try {
      var blocked = {};   // conversations dont le premier message est encore en attente → on garde l'ordre
      for (var i = 0; i < queue.length; i++) {
        var it = queue[i];
        if (it.state === 'failed') continue;
        var gk = it.kind + ':' + it.target;
        if (blocked[gk]) continue;
        if (Date.now() - it.createdAt > MAX_AGE) {
          it.state = 'failed'; it.error = 'Message trop ancien, non envoyé';
          setLocal(it, 'failed', it.error); continue;
        }
        if (it.nextAt > Date.now()) { blocked[gk] = true; continue; }
        try {
          await sendOne(it);
          queue.splice(i, 1); i--;
          setLocal(it, null, null);               // confirmé : plus d'état « en attente »
          emit();
        } catch (err) {
          if (err && err.status === 401) { running = false; writeStore(); return; }   // session expirée : reprise à la reconnexion
          if (isNetworkError(err)) {
            it.tries = (it.tries || 0) + 1;
            it.nextAt = Date.now() + BACKOFF[Math.min(it.tries - 1, BACKOFF.length - 1)];
            blocked[gk] = true;
          } else {
            it.state = 'failed';
            it.error = (err && err.message) || 'Message refusé';
            setLocal(it, 'failed', it.error);
          }
        }
        writeStore();
      }
    } finally {
      running = false;
      writeStore();
      emit();
      schedule();
    }
  }

  /* ---------- API publique ---------- */
  function enqueue(kind, target, cid, payload) {
    queue.push({ kind: kind, target: String(target), cid: String(cid), payload: payload || {}, createdAt: Date.now(), nextAt: 0, tries: 0, state: 'pending' });
    writeStore();
    emit();
    flush();
  }
  function retry(cid) {
    queue.forEach(function (it) {
      if (it.cid === String(cid)) { it.state = 'pending'; it.nextAt = 0; it.tries = 0; delete it.error; setLocal(it, 'pending', null); }
    });
    writeStore(); emit(); flush();
  }
  function discard(cid) {
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].cid === String(cid)) {
        var it = queue[i];
        queue.splice(i, 1);
        var l = listFor(it);
        if (l) { var k = l.findIndex(function (m) { return String(m.id) === it.cid; }); if (k >= 0) l.splice(k, 1); }
        if (typeof save === 'function') save();
        refreshView(it);
        break;
      }
    }
    writeStore(); emit();
  }
  function has(cid) {
    return queue.some(function (it) { return it.cid === String(cid); });
  }
  function counts() {
    var p = 0, f = 0;
    queue.forEach(function (it) { if (it.state === 'failed') f++; else p++; });
    return { pending: p, failed: f };
  }
  /** Ids (cid) en file pour une conversation / un espace */
  function idsFor(kind, target) {
    var s = {};
    queue.forEach(function (it) { if (it.kind === kind && it.target === String(target)) s[it.cid] = it; });
    return s;
  }
  function retryAllNow() {
    queue.forEach(function (it) { if (it.state !== 'failed') it.nextAt = 0; });
    flush();
  }
  function clearFailed() {
    queue.filter(function (it) { return it.state === 'failed'; }).forEach(function (it) { discard(it.cid); });
  }

  /**
   * Fusionne la page de messages reçue du serveur avec ce qui est affiché :
   *  - les messages en attente / en échec sont conservés (jamais effacés par un rafraîchissement) ;
   *  - les pages d'historique déjà chargées plus haut sont conservées ;
   *  - un message confirmé par le serveur remplace sa version locale (même identifiant → pas de doublon).
   * @returns {{messages:Array, hasMore:boolean}}
   */
  function merge(kind, target, localList, serverList, serverHasMore) {
    var pend = idsFor(kind, target);
    var srvIds = {};
    serverList.forEach(function (m) { srvIds[String(m.id)] = true; });
    var out = serverList.slice();
    var hasMore = !!serverHasMore;

    if (serverHasMore && serverList.length && localList && localList.length) {
      var start = serverList[0].time;
      var older = localList.filter(function (m) { return !pend[String(m.id)] && !srvIds[String(m.id)] && m.time < start; });
      var overlap = localList.some(function (m) { return srvIds[String(m.id)]; });
      // Pas de trou : l'historique déjà chargé rejoint la page reçue (sinon on repart des derniers messages)
      if (older.length && overlap) { out = older.concat(out); hasMore = localHasMore(kind, target); }
    }
    // En attente / en échec (pas encore confirmés par le serveur) : à la fin, dans l'ordre d'envoi
    (localList || []).forEach(function (m) {
      var id = String(m.id);
      if (pend[id] && !srvIds[id]) out.push(m);
    });
    return { messages: out, hasMore: hasMore };
  }
  function localHasMore(kind, target) {
    if (kind === 'private') { var c = state.privateChats[target]; return !!(c && c.hasMore); }
    var s = state.spaceHasMore && state.spaceHasMore[target];
    return !!s;
  }

  /* ---------- Démarrage ---------- */
  queue = readStore();
  queue.forEach(function (it) { it.nextAt = 0; if (it.state === 'sending') it.state = 'pending'; });

  window.addEventListener('online', function () { retryAllNow(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) retryAllNow(); });
  setTimeout(flush, 1500);

  window.AlignOutbox = {
    enqueue: enqueue, retry: retry, discard: discard, has: has, counts: counts,
    idsFor: idsFor, merge: merge, flush: flush, retryAllNow: retryAllNow, clearFailed: clearFailed, onChange: onChange,
  };
})();
