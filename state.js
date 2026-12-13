/* state.js – État global + persistance (token + cache local) */

const state = {
  user: null,
  spaces: [],
  currentSpaceId: null,
  currentThread: "general",
  messages: {},
  decisions: {},
  privateChats: {},
  currentPrivateCode: null,
  privateFilter: "all",
  selectedMsgId: null,
  loading: false,
};

function load() {
  // On garde un petit cache local pour le mode offline / fallback
  try {
    const s = localStorage.getItem("align_v5_cache");
    if (s) {
      const p = JSON.parse(s);
      state.spaces = Array.isArray(p.spaces) ? p.spaces : [];
      state.messages = p.messages || {};
      state.decisions = p.decisions || {};
      state.privateChats = p.privateChats || {};
    }
  } catch (e) {
    localStorage.removeItem("align_v5_cache");
  }
}

// Cache local léger : seulement les derniers messages de chaque conversation (le reste se recharge à la demande)
const CACHE_MSG_MAX = 120;
function trimCache(obj) {
  const out = {};
  Object.keys(obj || {}).forEach((k) => {
    const c = obj[k];
    out[k] = c && Array.isArray(c.messages) && c.messages.length > CACHE_MSG_MAX
      ? Object.assign({}, c, { messages: c.messages.slice(-CACHE_MSG_MAX), hasMore: true })
      : c;
  });
  return out;
}
function trimThreads(msgs) {
  const out = {};
  Object.keys(msgs || {}).forEach((sid) => {
    const th = msgs[sid] || {};
    out[sid] = {};
    Object.keys(th).forEach((k) => {
      out[sid][k] = Array.isArray(th[k]) && th[k].length > CACHE_MSG_MAX ? th[k].slice(-CACHE_MSG_MAX) : th[k];
    });
  });
  return out;
}

function save() {
  try {
    localStorage.setItem(
      "align_v5_cache",
      JSON.stringify({
        spaces: state.spaces,
        messages: trimThreads(state.messages),
        decisions: state.decisions,
        privateChats: trimCache(state.privateChats),
      })
    );
  } catch (e) {
    console.error(e);
  }
}

function setUser(user) {
  state.user = user;
  if (typeof applyWaitlist === "function") applyWaitlist(user && user.waitlist);
}

/* ===================================================================
 * CACHE VIDÉO (messages privés, groupes et statuts)
 * Une vidéo Cloudinary n'est téléchargée qu'une fois : elle est gardée
 * dans le Cache Storage du navigateur (sur l'appareil) puis relue de là.
 * → moins de bande passante Cloudinary, moins de données mobiles.
 * =================================================================== */
const AlignVideoCache = (() => {
  const CACHE_NAME = "align-videos-v1";
  const INDEX_KEY = "align_video_cache_idx";      // { url: { t: dernier usage (ms), s: taille } }
  const MAX_TOTAL_BYTES = 150 * 1024 * 1024;       // 150 Mo max sur l'appareil
  const MAX_ITEM_BYTES = 40 * 1024 * 1024;         // on ne garde pas les vidéos > 40 Mo
  const MAX_AGE_MS = 7 * 24 * 3600 * 1000;         // 7 jours (les statuts expirent en 24 h)

  const memUrls = new Map();   // url → blob: URL (session en cours)
  const inflight = new Map();  // url → Promise<Blob> (évite 2 téléchargements simultanés)
  const hasCacheApi = typeof caches !== "undefined" && window.isSecureContext !== false;

  function key(url) {
    return String(url || "").split("#")[0];
  }

  function isCacheable(url) {
    return /^https:\/\/res\.cloudinary\.com\//i.test(String(url || ""));
  }

  function readIndex() {
    try { return JSON.parse(localStorage.getItem(INDEX_KEY) || "{}") || {}; }
    catch (e) { return {}; }
  }

  function writeIndex(idx) {
    try { localStorage.setItem(INDEX_KEY, JSON.stringify(idx)); } catch (e) {}
  }

  function touch(url, size) {
    const idx = readIndex();
    const prev = idx[url] || {};
    idx[url] = { t: Date.now(), s: size != null ? size : (prev.s || 0) };
    writeIndex(idx);
  }

  async function openCache() {
    if (!hasCacheApi) return null;
    try { return await caches.open(CACHE_NAME); } catch (e) { return null; }
  }

  /** Supprime les vidéos trop vieilles, puis les moins utilisées si on dépasse le quota */
  async function prune() {
    const cache = await openCache();
    if (!cache) return;
    const idx = readIndex();
    const nowMs = Date.now();
    const entries = Object.entries(idx).sort((a, b) => a[1].t - b[1].t); // plus ancien d'abord
    let total = entries.reduce((sum, [, v]) => sum + (v.s || 0), 0);
    for (const [url, v] of entries) {
      if (nowMs - v.t > MAX_AGE_MS || total > MAX_TOTAL_BYTES) {
        await cache.delete(url).catch(() => {});
        total -= v.s || 0;
        delete idx[url];
        const mem = memUrls.get(url);
        if (mem) { try { URL.revokeObjectURL(mem); } catch (e) {} memUrls.delete(url); }
      }
    }
    writeIndex(idx);
  }

  /** true si la vidéo est déjà sur l'appareil (aucun téléchargement nécessaire) */
  async function has(url) {
    url = key(url);
    if (memUrls.has(url)) return true;
    const cache = await openCache();
    if (!cache) return false;
    try { return !!(await cache.match(url)); } catch (e) { return false; }
  }

  /** Renvoie le Blob de la vidéo : cache d'abord, réseau seulement si absente */
  function getBlob(url) {
    url = key(url);
    if (inflight.has(url)) return inflight.get(url);
    const p = (async () => {
      const cache = isCacheable(url) ? await openCache() : null;
      if (cache) {
        try {
          const hit = await cache.match(url);
          if (hit) {
            const blob = await hit.blob();
            if (blob && blob.size > 100) {
              touch(url, blob.size);
              return blob;
            }
          }
        } catch (e) {}
      }

      const res = await fetch(url, { mode: "cors", credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const blob = await res.blob();
      if (!blob || blob.size < 100) throw new Error("empty");

      if (cache && blob.size <= MAX_ITEM_BYTES) {
        try {
          await cache.put(url, new Response(blob, {
            headers: { "Content-Type": blob.type || "video/mp4", "Content-Length": String(blob.size) }
          }));
          touch(url, blob.size);
          prune().catch(() => {});
        } catch (e) {
          console.warn("[video-cache] stockage impossible", e); // quota plein : on lit quand même
        }
      }
      return blob;
    })();
    inflight.set(url, p);
    p.finally(() => inflight.delete(url)).catch(() => {});
    return p;
  }

  /** URL locale (blob:) prête pour <video src>, réutilisée pendant toute la session */
  async function getObjectUrl(url) {
    url = key(url);
    if (memUrls.has(url)) {
      touch(url);
      return memUrls.get(url);
    }
    const blob = await getBlob(url);
    const objUrl = URL.createObjectURL(blob);
    memUrls.set(url, objUrl);
    return objUrl;
  }

  async function clear() {
    memUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} });
    memUrls.clear();
    try { localStorage.removeItem(INDEX_KEY); } catch (e) {}
    if (hasCacheApi) { try { await caches.delete(CACHE_NAME); } catch (e) {} }
  }

  // ---------- Branchement automatique des <video> Cloudinary (ex. statuts) ----------
  // Toute balise <video> qui pointe vers Cloudinary passe par le cache, sans
  // modifier le code qui l'affiche. Les lecteurs des messages (blob:) ne sont pas touchés.
  function cloudSrcOf(el) {
    const direct = el.getAttribute("src") || "";
    if (isCacheable(direct)) return direct;
    const source = el.querySelector("source[src]");
    const s = source ? source.getAttribute("src") : "";
    return isCacheable(s) ? s : "";
  }

  async function switchToCache(el, remoteUrl, thenPlay) {
    el._alignCacheBusy = true;
    try {
      const objUrl = await getObjectUrl(remoteUrl);
      if (el._alignCacheFor !== remoteUrl) return; // la vidéo a changé entre-temps
      el.querySelectorAll("source").forEach(s => s.remove());
      el._alignCacheSetting = true;
      el.src = objUrl;
      el._alignCacheSetting = false;
      try { el.load(); } catch (e) {}
      if (thenPlay) HTMLMediaElement.prototype.play.call(el).catch(() => {});
    } catch (e) {
      // En cas d'échec, on remet l'URL Cloudinary : la vidéo reste lisible
      console.warn("[video-cache] repli réseau", e);
      if (el._alignCacheFor === remoteUrl && !String(el.src).startsWith("blob:")) {
        el._alignCacheSetting = true;
        el.src = remoteUrl;
        el._alignCacheSetting = false;
        if (thenPlay) HTMLMediaElement.prototype.play.call(el).catch(() => {});
      }
    } finally {
      el._alignCacheBusy = false;
    }
  }

  async function attach(el) {
    if (!el || el._alignCacheSetting) return;
    const remoteUrl = cloudSrcOf(el);
    if (!remoteUrl) return;
    if (el._alignCacheFor === remoteUrl && (el._alignCacheBusy || el._alignPlayHooked)) return;
    el._alignCacheFor = remoteUrl;

    const wantsPlay = el.autoplay || el.hasAttribute("autoplay");

    // Déjà sur l'appareil, ou lecture automatique (visionneuse de statut) → on passe par le cache tout de suite
    if (wantsPlay || await has(remoteUrl)) {
      // On coupe le chargement réseau du navigateur pour éviter un double téléchargement
      el._alignCacheSetting = true;
      el.removeAttribute("src");
      el._alignCacheSetting = false;
      switchToCache(el, remoteUrl, wantsPlay);
      return;
    }

    // Sinon (aperçu, miniature…) : on attend la lecture pour télécharger via le cache
    if (!el._alignPlayHooked) {
      el._alignPlayHooked = true;
      el.play = function () {
        const target = this._alignCacheFor;
        if (target && !String(this.src).startsWith("blob:")) {
          return switchToCache(this, target, true);
        }
        return HTMLMediaElement.prototype.play.call(this);
      };
      el.addEventListener("play", () => {
        const target = el._alignCacheFor;
        if (target && !el._alignCacheBusy && !String(el.src).startsWith("blob:")) {
          el.pause();
          switchToCache(el, target, true);
        }
      });
    }
  }

  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.tagName === "VIDEO") attach(root);
    root.querySelectorAll("video").forEach(attach);
  }

  function startObserver() {
    if (typeof MutationObserver === "undefined" || !document.body) return;
    scan(document.body);
    new MutationObserver(records => {
      for (const r of records) {
        if (r.type === "attributes") {
          const t = r.target;
          if (t.tagName === "VIDEO") attach(t);
          else if (t.tagName === "SOURCE" && t.parentElement && t.parentElement.tagName === "VIDEO") attach(t.parentElement);
        } else {
          r.addedNodes.forEach(n => { if (n.nodeType === 1) scan(n.tagName === "SOURCE" ? n.parentElement : n); });
        }
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startObserver);
  else startObserver();
  setTimeout(() => prune().catch(() => {}), 5000);

  return { has, getBlob, getObjectUrl, prefetch: getBlob, clear, isCacheable };
})();
window.AlignVideoCache = AlignVideoCache;
