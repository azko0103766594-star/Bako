/* api.js – Client API Align (Render) */

const API_BASE = window.ALIGN_API_URL || "https://aligne2.onrender.com";
function getToken() {
  return localStorage.getItem("align_token");
}

function setToken(token) {
  if (token) localStorage.setItem("align_token", token);
  else localStorage.removeItem("align_token");
}

async function api(path, options = {}) {
  const headers = options.headers || {};
  headers["Content-Type"] = headers["Content-Type"] || "application/json";

  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(API_BASE + path, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));

  if (res.status === 401) {
    setToken(null);
    // Redirect to login
    if (typeof show === "function") show("screen-login");
    throw new Error("Session expirée");
  }

  if (!res.ok) {
    throw new Error(data.error || "Erreur serveur");
  }

  return data;
}

// Auth
// Jeton « pays » signé par Vercel (/api/geo). Sert uniquement à créer un NOUVEAU compte.
// ⚠️ Mets ici l'adresse de ta fonction Vercel (le projet Vercel qui contient api/geo.js)
const GEO_URL = window.ALIGN_GEO_URL || "https://REMPLACE-PAR-TON-PROJET.vercel.app/api/geo";
let _geo = null;
async function getGeoToken() {
  if (_geo && _geo.exp > Date.now()) return _geo.token;
  const r = await fetch(GEO_URL, { cache: "no-store" });
  if (!r.ok) return null;
  const d = await r.json();
  if (!d || !d.token) return null;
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
async function getSpaceMessagesApi(spaceId) {
  return api(`/api/spaces/${spaceId}/messages`);
}

async function sendSpaceMessageApi(spaceId, payload) {
  return api(`/api/spaces/${spaceId}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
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

async function getPrivateMessagesApi(code) {
  return api(`/api/private/${code}/messages`);
}

async function sendPrivateMessageApi(code, payload) {
  return api(`/api/private/${code}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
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


async function markPrivateReadApi(code) {
  return api(`/api/private/${code}/read`, { method: "POST", body: "{}" });
}

