/* api.js – Client API Align (Render) */

const API_BASE = window.ALIGN_API_URL || "https://aligne2.onrender.com";
function getToken() {
  return localStorage.getItem("align_token");
}

function setToken(token) {
  if (token) localStorage.setItem("align_token", token);
  else {
    localStorage.removeItem("align_token");
    localStorage.removeItem("align_pending_code");
  }
  try { if (window.alignSyncSwAuth) window.alignSyncSwAuth(); } catch (e) {}
  if (token) setTimeout(function () { try { window.alignReportDevice(); } catch (e) {} }, 2500);
}

// Compteur d'installations (panneau admin) : un identifiant aléatoire par appareil, envoyé au plus 1 fois par jour,
// seulement quand Align tourne en appli installée (ou à l'événement « appinstalled »).
window.alignReportDevice = function (source) {
  try {
    if (!getToken()) return;
    var standalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true || /^android-app:\/\//.test(document.referrer || "");
    if (!standalone && source !== "installed") return;
    var day = new Date().toISOString().slice(0, 10);
    if (source !== "installed" && localStorage.getItem("align_dev_rep") === day) return;
    var id = localStorage.getItem("align_device");
    if (!id) {
      id = ((window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, "");
      localStorage.setItem("align_device", id);
    }
    api("/api/device", { method: "POST", body: JSON.stringify({ deviceId: id, source: source === "installed" ? "installed" : "standalone" }) })
      .then(function () { try { localStorage.setItem("align_dev_rep", day); } catch (e) {} })
      .catch(function () {});
  } catch (e) {}
};
window.addEventListener("appinstalled", function () { window.alignReportDevice("installed"); });
setTimeout(function () { window.alignReportDevice(); }, 5000);

// Liste d'attente : seules ces requêtes passent (même règle que le serveur)
const WAITLIST_OK = [
  "GET /api/auth/me", "POST /api/auth/logout", "GET /api/push/vapid-public",
  "POST /api/push/subscribe", "DELETE /api/push/subscribe", "POST /api/push/test", "POST /api/device",
];
function waitlistError() {
  const e = new Error("Liste d'attente : Align ouvre bientôt dans ton pays.");
  e.waitlist = true;
  return e;
}

async function api(path, options = {}) {
  if (window.__waitlist) {
    const key = (options.method || "GET").toUpperCase() + " " + String(path).split("?")[0];
    const setup = key === "PUT /api/profile" && typeof state !== "undefined" && state.user && !state.user.ok;
    if (!WAITLIST_OK.includes(key) && !setup) throw waitlistError();
  }

  const headers = options.headers || {};
  headers["Content-Type"] = headers["Content-Type"] || "application/json";

  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  // App en arrière-plan : ne pas me compter « en ligne » (présence)
  if (typeof document !== "undefined" && document.hidden) headers["X-Align-Bg"] = "1";

  const res = await fetch(API_BASE + path, Object.assign({}, options, { headers: headers }));

  const data = await res.json().catch(() => ({}));

  if (res.status === 401) {
    setToken(null);
    // Redirect to login
    if (typeof show === "function") show("screen-login");
    const e401 = new Error("Session expirée");
    e401.status = 401;
    throw e401;
  }

  if (res.status === 403 && data.code === "waitlist") throw waitlistError();

  if (!res.ok) {
    const err = new Error(data.error || "Erreur serveur");
    err.status = res.status;
    if (data.code) err.code = data.code;
    throw err;
  }

  return data;
}

// Auth
// ⚠️ Adresse de la fonction Vercel qui lit le pays (projet Vercel contenant api/geo.js)
const GEO_URL = window.ALIGN_GEO_URL || "https://bako-rosy.vercel.app/api/geo";
let _geo = null;
async function getGeoToken() {
  if (_geo && _geo.exp > Date.now()) return _geo.token;
  if (GEO_URL.includes("REMPLACE")) throw new Error("Adresse Vercel à renseigner dans api.js");
  const r = await fetch(GEO_URL, { cache: "no-store" });
  const d = r.ok ? await r.json().catch(() => null) : null;
  if (!d || !d.token) throw new Error("Impossible de vérifier ton pays. Réessaie.");
  _geo = { token: d.token, exp: Date.now() + 5 * 60 * 1000 };
  return d.token;
}

async function loginWithGoogle() {
  let url = API_BASE + "/api/auth/google";
  try {
    const g = await getGeoToken();
    if (g) url += "?geo=" + encodeURIComponent(g);
  } catch (e) { /* sans jeton : les comptes existants se connectent quand même */ }
  window.location.href = url;
}

function loginWithFacebook() {
  // Redirect to backend Facebook OAuth
  window.location.href = API_BASE + "/api/auth/facebook";
}

// Lier Facebook au compte déjà connecté (ex. depuis les paramètres)
async function linkFacebookApi() {
  const r = await api("/api/auth/facebook/link-start", { method: "POST" });
  if (r && r.url) window.location.href = r.url;
}

async function fetchMe() {
  return api("/api/auth/me");
}

async function logoutApi() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch (e) {}
  setToken(null);
}

// Profile
async function updateProfileApi(data) {
  return api("/api/profile", { method: "PUT", body: JSON.stringify(data) });
}

// Spaces
async function listSpacesApi() {
  return api("/api/spaces");
}

async function createSpaceApi(name, description, avatar) {
  const body = { name, description };
  if (avatar) body.avatar = avatar;
  return api("/api/spaces", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

async function joinSpaceApi(code) {
  return api("/api/spaces/join", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

// Messages
// opts : { thread, limit, before, beforeId } – sans opts : les derniers messages (chargement progressif)
function pageQuery(opts) {
  const q = new URLSearchParams();
  const o = opts || {};
  if (o.thread) q.set("thread", o.thread);
  if (o.limit) q.set("limit", o.limit);
  if (o.before != null) { q.set("before", o.before); q.set("beforeId", o.beforeId || ""); }
  const s = q.toString();
  return s ? "?" + s : "";
}

async function getSpaceMessagesApi(spaceId, opts) {
  return api(`/api/spaces/${spaceId}/messages` + pageQuery(opts));
}

// extra : { signal } pour couper une requête qui traîne (réseau instable)
async function sendSpaceMessageApi(spaceId, payload, extra) {
  return api(`/api/spaces/${spaceId}/messages`, Object.assign({
    method: "POST",
    body: JSON.stringify(payload),
  }, extra || {}));
}

// Private
async function listPrivateChatsApi() {
  return api("/api/private");
}

async function startPrivateChatApi(code) {
  return api("/api/private/start", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

async function startPrivateChatByUserApi(userId) {
  // Utilise la même route /start (plus fiable que start-user)
  return api("/api/private/start", {
    method: "POST",
    body: JSON.stringify({ userId }),
  });
}

async function getPrivateMessagesApi(code, opts) {
  return api(`/api/private/${code}/messages` + pageQuery(opts));
}

async function sendPrivateMessageApi(code, payload, extra) {
  return api(`/api/private/${code}/messages`, Object.assign({
    method: "POST",
    body: JSON.stringify(payload),
  }, extra || {}));
}

// Demandes de message (inconnu → accepter / refuser)
async function acceptMessageRequestApi(code) {
  return api(`/api/private/${code}/request/accept`, { method: "POST", body: "{}" });
}
async function declineMessageRequestApi(code) {
  return api(`/api/private/${code}/request/decline`, { method: "POST", body: "{}" });
}

// Répondre à un statut (arrive dans la messagerie de l'auteur)
async function replyToStatusApi(statusId, text, clientId) {
  return api(`/api/statuses/${encodeURIComponent(statusId)}/reply`, {
    method: "POST",
    body: JSON.stringify({ text: text, id: clientId }),
  });
}

// Confidentialité
async function getPrivacyApi() {
  return api("/api/privacy");
}
async function setPrivacyApi(body) {
  return api("/api/privacy", { method: "PUT", body: JSON.stringify(body || {}) });
}

async function deleteMessageApi(msgId, opts) {
  return api(`/api/messages/${encodeURIComponent(msgId)}`, {
    method: "DELETE",
    body: JSON.stringify(opts || {}),
  });
}

// Media
async function uploadMediaApi(file) {
  const form = new FormData();
  form.append("file", file);
  const token = getToken();
  const res = await fetch(API_BASE + "/api/media/upload", {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Upload failed");
  return data;
}

// ========== STATUTS (24 h) ==========
async function listStatusesApi() {
  return api("/api/statuses");
}

async function getStatusApi(id) {
  return api(`/api/statuses/${encodeURIComponent(id)}`);
}

async function viewStatusApi(id) {
  return api(`/api/statuses/${encodeURIComponent(id)}/view`, { method: "POST", body: "{}" });
}

async function statusViewsApi(id) {
  return api(`/api/statuses/${encodeURIComponent(id)}/views`);
}

async function deleteStatusApi(id) {
  return api(`/api/statuses/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
}

// Publication (multipart : texte, légende, couleurs + fichier éventuel) avec progression
function createStatusApi(fields, file, onProgress) {
  return new Promise((resolve, reject) => {
    if (window.__waitlist) return reject(waitlistError());
    const form = new FormData();
    Object.keys(fields || {}).forEach((k) => {
      if (fields[k] != null) form.append(k, fields[k]);
    });
    if (file) form.append("file", file, file.name || "statut");

    const xhr = new XMLHttpRequest();
    xhr.open("POST", API_BASE + "/api/statuses");
    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.timeout = 180000;
    xhr.upload.onprogress = (e) => {
      if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch (e) {}
      if (xhr.status === 401) {
        setToken(null);
        if (typeof show === "function") show("screen-login");
        const e401 = new Error("Session expirée");
        e401.status = 401;
        return reject(e401);
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      const err = new Error(data.error || "Erreur serveur");
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => reject(new Error("Connexion impossible. Réessaie."));
    xhr.ontimeout = () => reject(new Error("Envoi trop long. Réessaie."));
    xhr.send(form);
  });
}

// Decisions
async function getDecisionsApi(spaceId) {
  return api(`/api/spaces/${spaceId}/decisions`);
}

async function createDecisionApi(spaceId, question, options) {
  return api(`/api/spaces/${spaceId}/decisions`, {
    method: "POST",
    body: JSON.stringify({ question, options }),
  });
}

async function voteDecisionApi(decisionId, optionId) {
  return api(`/api/decisions/${decisionId}/vote`, {
    method: "POST",
    body: JSON.stringify({ optionId }),
  });
}

// ========== CALLS ==========
async function startCallApi(payload) {
  return api("/api/calls/start", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

async function answerCallApi(callId) {
  return api(`/api/calls/${callId}/answer`, { method: "POST", body: "{}" });
}

async function rejectCallApi(callId) {
  return api(`/api/calls/${callId}/reject`, { method: "POST", body: "{}" });
}

async function endCallApi(callId) {
  return api(`/api/calls/${callId}/end`, { method: "POST", body: "{}" });
}

async function sendCallSignalApi(callId, toUser, kind, payload) {
  return api(`/api/calls/${callId}/signal`, {
    method: "POST",
    body: JSON.stringify({ toUser, kind, payload }),
  });
}

async function pollCallsApi(afterId) {
  return api(`/api/calls/poll?after=${afterId || 0}`);
}


// Présence + blocage
async function presenceHeartbeatApi() {
  return api("/api/presence", { method: "POST", body: "{}" });
}

// Appelé quand l'app passe en arrière-plan : « keepalive » = part même si la page se ferme
function presenceOfflineApi() {
  const token = getToken();
  if (!token) return;
  try {
    fetch(API_BASE + "/api/presence/offline", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: "{}",
    }).catch(() => {});
  } catch (e) {}
}

async function blockUserApi(userId) {
  return api(`/api/blocks/${encodeURIComponent(userId)}`, { method: "POST", body: "{}" });
}

async function unblockUserApi(userId) {
  return api(`/api/blocks/${encodeURIComponent(userId)}`, { method: "DELETE", body: "{}" });
}

async function markPrivateReadApi(code) {
  return api(`/api/private/${code}/read`, { method: "POST", body: "{}" });
}


// ========== NOTIFICATIONS (centre + réglages) ==========
async function listNotificationsApi(opts) {
  const o = opts || {};
  const q = new URLSearchParams();
  if (o.limit) q.set("limit", o.limit);
  if (o.before) q.set("before", o.before);
  if (o.category) q.set("category", o.category);
  const qs = q.toString();
  return api("/api/notifications" + (qs ? "?" + qs : ""));
}
async function notificationsUnreadApi() {
  return api("/api/notifications/unread-count");
}
async function markNotificationsReadApi(body) {
  return api("/api/notifications/read", { method: "POST", body: JSON.stringify(body || {}) });
}
async function getNotificationPrefsApi() {
  return api("/api/notifications/prefs");
}
async function setNotificationPrefsApi(prefs) {
  return api("/api/notifications/prefs", { method: "PUT", body: JSON.stringify(prefs || {}) });
}


// « En train d'écrire… » (aucune écriture en base côté serveur ; erreurs ignorées)
function sendTypingApi(kind, target) {
  const path = kind === "private" ? `/api/private/${target}/typing` : `/api/spaces/${target}/typing`;
  return api(path, { method: "POST", body: "{}" }).catch(function () {});
}
