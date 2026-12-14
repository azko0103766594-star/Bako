/* utils.js – Helpers UI et utilitaires */

/* ===== Sécurité : tout texte venant d'un autre utilisateur doit être échappé avant d'aller dans innerHTML ===== */
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** URL d'image/média : seulement http(s), blob:, data:image/audio/video ou chemin du site. Sinon vide. */
function safeUrl(url) {
  const u = String(url == null ? '' : url).trim();
  if (/^(https?:)?\/\//i.test(u) || /^blob:/i.test(u) || /^data:(image|audio|video)\//i.test(u) || /^\/[^/\\]/.test(u)) {
    return escapeHtml(u);
  }
  return '';
}


function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById(id);
  if (el) el.classList.add('active');
  try { if (typeof alignNavGuardMaybe === 'function') alignNavGuardMaybe(id); } catch (e) {}
}

/* ============================================================
   BOUTON RETOUR DU TÉLÉPHONE (Android)
   Sans ça, « retour » quitte l'application d'un coup. On garde une entrée d'historique « sentinelle » :
   à chaque appui sur retour, on remonte d'un cran dans l'app (fermer une fenêtre, quitter un chat, revenir à l'accueil…).
   Sur l'accueil : « Appuie encore sur retour pour quitter » puis l'app se ferme.
   ============================================================ */
(function () {
  var installed = false, armedUntil = 0, waitingTap = false;
  var SUB = ['screen-private-chat', 'screen-space', 'screen-notifications', 'screen-settings', 'screen-group-detail', 'screen-group-invite', 'screen-create'];
  function isAppScreen(id) {
    var el = document.getElementById(id);
    return !!el && (el.hasAttribute('data-has-nav') || SUB.indexOf(id) >= 0);
  }
  function push() { try { history.pushState({ alignGuard: 1 }, ''); } catch (e) {} }
  function install() {
    if (installed) return;
    installed = true;
    push();
  }
  window.alignNavGuardMaybe = function (id) {
    if (installed || !isAppScreen(id)) return;
    // Chrome ignore les entrées d'historique ajoutées avant toute interaction : on attend le premier toucher
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) {
      if (waitingTap) return;
      waitingTap = true;
      window.addEventListener('pointerdown', function once() {
        window.removeEventListener('pointerdown', once, true);
        waitingTap = false;
        var cur = document.querySelector('.screen.active');
        if (cur && isAppScreen(cur.id)) install();
      }, true);
      return;
    }
    install();
  };

  window.addEventListener('popstate', function (e) {
    if (!installed) return;
    // On est revenu SUR la sentinelle (ex. fermeture du lecteur de statuts, qui gère son propre retour) : rien à faire
    if (e.state && e.state.alignGuard) return;
    // La sentinelle vient d'être consommée par un appui sur retour
    var cur = document.querySelector('.screen.active');
    var id = cur ? cur.id : '';
    // 1) une fenêtre ouverte (confirmation, édition…) : on la ferme
    var modal = document.querySelector('.modal.show');
    if (modal) { modal.classList.remove('show'); push(); return; }
    // 2) appel en cours / entrant : retour ne raccroche pas par accident
    var call = document.getElementById('call-screen');
    if (call && (call.classList.contains('active') || call.classList.contains('show'))) { push(); return; }
    if (!cur || !isAppScreen(id)) { installed = false; return; }   // connexion / inscription : retour normal
    // 3) écran avec bouton ← : même action que ce bouton
    var back = cur.querySelector('.back, [id^="btn-back"]');
    if (back) { push(); back.click(); return; }
    // 4) onglet autre que l'accueil : retour à l'accueil
    if (id !== 'screen-home') {
      push();
      if (typeof goTo === 'function') goTo('screen-home'); else show('screen-home');
      return;
    }
    // 5) accueil : double appui pour quitter
    if (Date.now() < armedUntil) { installed = false; history.back(); return; }
    armedUntil = Date.now() + 2200;
    if (typeof toast === 'function') toast('Appuie encore sur retour pour quitter');
    push();
  });
})();

function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2800);
}

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function code() { return String(Math.floor(100000 + Math.random() * 900000)); }
function initial(n) { return n ? n.charAt(0).toUpperCase() : '?'; }

function defaultAvatar(name) {
  try {
    const c = document.createElement('canvas');
    c.width = 80; c.height = 80;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#4F46E5';
    ctx.fillRect(0, 0, 80, 80);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 32px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initial(name), 40, 44);
    return c.toDataURL();
  } catch (e) { return ''; }
}

function getBaseUrl() { return window.location.origin; }

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
  }
  return d.getDate() + '/' + (d.getMonth() + 1);
}

/** dataURL → { url, mime } pour lecture Samsung/Chrome */
function dataUrlToObjectUrl(dataUrl) {
  try {
    if (!dataUrl || typeof dataUrl !== 'string') return { url: dataUrl || '', mime: 'video/mp4' };
    if (!dataUrl.startsWith('data:')) return { url: dataUrl, mime: 'video/mp4' };
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return { url: dataUrl, mime: 'video/mp4' };
    const meta = dataUrl.slice(0, comma);
    const base64 = dataUrl.slice(comma + 1);
    const mimeMatch = meta.match(/data:([^;,]+)/);
    let mime = (mimeMatch && mimeMatch[1]) ? mimeMatch[1].trim() : 'video/mp4';
    if (mime === 'application/octet-stream' || mime === 'video') mime = 'video/mp4';
    if (mime.indexOf('webm') >= 0) mime = 'video/webm';
    if (mime.indexOf('mp4') >= 0 || mime.indexOf('m4v') >= 0 || mime.indexOf('quicktime') >= 0) mime = 'video/mp4';

    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    return { url: URL.createObjectURL(blob), mime: mime };
  } catch (e) {
    console.error('dataUrlToObjectUrl', e);
    return { url: dataUrl, mime: 'video/mp4' };
  }
}

/* ===== Zone de saisie type WhatsApp (textarea qui grandit) ===== */
function autoGrowInput(el) {
  if (!el) return;
  var max = parseFloat(getComputedStyle(el).maxHeight) || 142;
  el.style.height = 'auto';
  var border = el.offsetHeight - el.clientHeight;
  var h = Math.min(el.scrollHeight + border, max);
  el.style.height = h + 'px';
  el.style.overflowY = (el.scrollHeight + border > max) ? 'auto' : 'hidden';
}

function initAutoGrowInput(inputId, areaId) {
  var el = document.getElementById(inputId);
  if (!el || el.dataset.autogrow) return;
  el.dataset.autogrow = '1';
  var run = function () {
    var area = areaId ? document.getElementById(areaId) : null;
    var nearBottom = area ? (area.scrollHeight - area.scrollTop - area.clientHeight < 80) : false;
    autoGrowInput(el);
    if (area && nearBottom) area.scrollTop = area.scrollHeight;
  };
  el.addEventListener('input', run);
  window.addEventListener('resize', run);
}

function clearChatInput(el) {
  if (!el) return;
  el.value = '';
  el.style.height = '';
  el.style.overflowY = 'hidden';
  try { el.focus({ preventScroll: true }); } catch (e) {}
}

/* Surligne les @pseudo dans un texte DÉJÀ échappé (escapeHtml) : aucune injection possible */
function highlightMentions(escaped) {
  return String(escaped).replace(/(^|[\s(])@([\p{L}\p{N}._-]{2,30})/gu, function (m, pre, name) {
    return pre + '<span class="mention">@' + name + '</span>';
  });
}

/* Identifiant de message fabriqué sur le téléphone : renvoyé tel quel au serveur, qui ignore les doublons */
function newClientId() {
  try {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  } catch (e) {
    return (Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).slice(0, 24).padEnd(16, '0');
  }
}


/** Envoie « je suis en train d'écrire » (au plus une fois toutes les 3 s tant qu'on tape, jamais pour un champ vide) */
function bindTypingSignal(inputId, kind, getTarget) {
  var el = document.getElementById(inputId);
  if (!el || el.dataset.typingBound) return;
  el.dataset.typingBound = '1';
  var last = 0;
  el.addEventListener('input', function () {
    if (!el.value.trim()) { last = 0; return; }
    var now = Date.now();
    if (now - last < 3000) return;
    var target = getTarget();
    if (!target || typeof sendTypingApi !== 'function') return;
    last = now;
    sendTypingApi(kind, target);
  });
}
