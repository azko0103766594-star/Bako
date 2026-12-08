/* auth-align.js – « Continuer avec Align » : pseudo + mot de passe + code de récupération */
(function () {
  const $ = (id) => document.getElementById(id);

  // Filet de sécurité : si api.js est ancien ou illisible sur ce navigateur, on garde un getGeoToken local
  if (typeof window.getGeoToken !== "function") {
    window.getGeoToken = async function () {
      const url = window.ALIGN_GEO_URL || "https://bako-rosy.vercel.app/api/geo";
      const r = await fetch(url, { cache: "no-store" });
      const d = r.ok ? await r.json().catch(function () { return null; }) : null;
      if (!d || !d.token) throw new Error("Impossible de vérifier ton pays. Réessaie.");
      return d.token;
    };
  }
  let mode = "login"; // login | register | recover
  let busy = false;

  async function post(path, body) {
    const res = await fetch(API_BASE + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Erreur serveur");
    return data;
  }

  function setError(msg) { $("aa-error").textContent = msg || ""; }

  function setMode(m) {
    mode = m;
    setError("");
    const isLogin = m === "login", isReg = m === "register", isRec = m === "recover";
    $("aa-tabs").hidden = isRec;
    $("aa-tab-login").classList.toggle("active", isLogin);
    $("aa-tab-register").classList.toggle("active", isReg);
    $("aa-f-code").hidden = !isRec;
    $("aa-f-confirm").hidden = isLogin;
    $("aa-forgot").hidden = !isLogin;
    $("aa-back-login").hidden = !isRec;
    $("aa-l-pass").textContent = isRec ? "Nouveau mot de passe" : "Mot de passe";
    $("aa-password").autocomplete = isLogin ? "current-password" : "new-password";
    $("aa-title").textContent = isRec ? "Mot de passe oublié" : "Continuer avec Align";
    $("aa-sub").textContent = isRec
      ? "Entre ton pseudo, ton code de récupération et choisis un nouveau mot de passe."
      : isReg ? "Crée ton compte en 20 secondes. Aucun e-mail nécessaire."
              : "Connecte-toi avec ton pseudo.";
    $("aa-submit").textContent = isRec ? "Changer mon mot de passe" : isReg ? "Créer mon compte" : "Se connecter";
  }

  function validate() {
    const u = $("aa-username").value.trim();
    const p = $("aa-password").value;
    if (!/^[A-Za-z0-9_.]{3,20}$/.test(u)) return "Pseudo : 3 à 20 caractères (lettres, chiffres, _ et .)";
    if (mode === "recover" && $("aa-code").value.replace(/[^A-Za-z0-9]/g, "").length < 12) return "Entre ton code de récupération complet";
    if (!p) return "Entre ton mot de passe";
    if (mode !== "login") {
      if (p.length < 8) return "Mot de passe : 8 caractères minimum";
      if (p !== $("aa-confirm").value) return "Les deux mots de passe sont différents";
    }
    return "";
  }

  // Réessaie plusieurs fois (≈ 48 s) : laisse le temps au serveur de se réveiller.
  // Seule une réponse 401 prouve que la session est invalide ; une panne réseau ou serveur ne déconnecte JAMAIS.
  async function fetchMeRetry() {
    const waits = window.ALIGN_RETRY_WAITS || [0, 1500, 4000, 8000, 15000, 20000];
    let last;
    for (const w of waits) {
      if (w) await new Promise((r) => setTimeout(r, w));
      try {
        return await fetchMe();
      } catch (e) {
        last = e;
        if (e && e.status === 401) throw e;
      }
    }
    throw last;
  }

  async function enterApp(preMe) {
    try {
      const me = preMe || (await fetchMe());
      setUser(me);
      if (me.ok) {
        renderHome();
        show("screen-home");
        if (typeof refreshSpacesFromApi === "function") refreshSpacesFromApi();
        if (typeof syncPrivateChatsFromServer === "function") syncPrivateChatsFromServer().catch(() => {});
        if (typeof initAlignNotifications === "function" && "Notification" in window && Notification.permission !== "denied") {
          setTimeout(() => initAlignNotifications().catch(() => {}), 1500);
        }
      } else {
        show("screen-profile");
      }
    } catch (e) {
      if (e && e.status === 401) {
        setToken(null);
        show("screen-login");
        toast("Session expirée. Reconnecte-toi.");
        return;
      }
      return restoreSession(); // panne réseau/serveur : on garde la session
    }
  }

  async function restoreSession() {
    $("boot-msg").textContent = "Connexion à Align…";
    $("boot-retry").hidden = true;
    $("boot-other").hidden = true;
    show("screen-boot");
    let me;
    try {
      me = await fetchMeRetry();
    } catch (e) {
      if (e && e.status === 401) {
        setToken(null);
        show("screen-login");
        toast("Session expirée. Reconnecte-toi.");
        return;
      }
      $("boot-msg").textContent = "Connexion lente. Vérifie ton internet puis réessaie.";
      $("boot-retry").hidden = false;
      $("boot-other").hidden = false;
      return;
    }
    // Code de récupération pas encore confirmé : on le remontre tant qu'il n'est pas noté
    const pending = localStorage.getItem("align_pending_code");
    if (pending) {
      setUser(me);
      showRecovery(pending);
      return;
    }
    return enterApp(me);
  }
  window.alignRestoreSession = restoreSession;

  function showRecovery(code) {
    $("rc-code").textContent = code;
    $("rc-check").checked = false;
    $("rc-continue").disabled = true;
    show("screen-recovery-code");
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const err = validate();
    if (err) return setError(err);
    setError("");
    busy = true;
    $("aa-submit").disabled = true;
    const username = $("aa-username").value.trim();
    const password = $("aa-password").value;
    try {
      if (mode === "login") {
        const r = await post("/api/auth/local/login", { username, password });
        setToken(r.token);
        clearForm();
        await enterApp();
      } else if (mode === "register") {
        let geoToken = null;
        try { geoToken = await getGeoToken(); } catch (e) { throw new Error(e.message || "Impossible de vérifier ton pays"); }
        const r = await post("/api/auth/local/register", { username, password, geoToken });
        setToken(r.token);
        localStorage.setItem("align_pending_code", r.recoveryCode);
        localStorage.setItem("align_share_pending", "1");
        clearForm();
        showRecovery(r.recoveryCode);
      } else {
        const r = await post("/api/auth/local/recover", {
          username, recoveryCode: $("aa-code").value, newPassword: password,
        });
        setToken(r.token);
        localStorage.setItem("align_pending_code", r.recoveryCode);
        clearForm();
        showRecovery(r.recoveryCode);
      }
    } catch (ex) {
      setError(ex.message);
    } finally {
      busy = false;
      $("aa-submit").disabled = false;
    }
  }

  function clearForm() {
    ["aa-password", "aa-confirm", "aa-code"].forEach((id) => { $(id).value = ""; });
  }

  async function copyCode() {
    const code = $("rc-code").textContent;
    try {
      await navigator.clipboard.writeText(code);
    } catch (e) {
      const r = document.createRange();
      r.selectNodeContents($("rc-code"));
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      try { document.execCommand("copy"); } catch (e2) {}
    }
    toast("Code copié");
  }

  // ===== Liste d'attente : interface visible, boutons bloqués, paramètres actifs =====
  window.applyWaitlist = function (w) {
    window.__waitlist = w || null;
    document.body.classList.toggle("waitlisted", !!w);
    const b = $("waitlist-banner");
    if (!b) return;
    if (!w) { b.hidden = true; return; }
    let name = w.country;
    try { name = new Intl.DisplayNames(["fr"], { type: "region" }).of(w.country) || w.country; } catch (e) {}
    b.textContent = "⏳ Liste d'attente · " + name + " · n° " + w.position + " sur " + w.total;
    b.hidden = false;
  };

  // Bloque tout bouton hors paramètres / navigation / partage / déconnexion
  document.addEventListener("click", function (e) {
    if (!window.__waitlist) return;
    const t = e.target.closest("button, a, [data-go], [role='button'], .al-hero, .al-menu-item, .share-btn, label, summary");
    if (!t) return;
    const setup = typeof state !== "undefined" && state.user && !state.user.ok;
    const allowed =
      t.closest("#screen-settings, #screen-share, #screen-install, #screen-privacy, #screen-login, #screen-align-auth, #screen-recovery-code, #waitlist-banner, #al-gt, #al-ig, #al-ib, #al-cb") ||
      t.matches(".al-nav-item, .back, #btn-settings, #btn-logout-me, #btn-logout") ||
      (setup && t.closest("#screen-profile"));
    if (allowed) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    toast("Liste d'attente : Align ouvre bientôt dans ton pays.");
  }, true);

  // Un seul message « liste d'attente » toutes les 8 s (évite le spam des écrans vides)
  const _toast = window.toast;
  let lastWl = 0;
  window.toast = function (m) {
    if (window.__waitlist && typeof m === "string" && m.indexOf("Liste d'attente") === 0) {
      if (Date.now() - lastWl < 8000) return;
      lastWl = Date.now();
    }
    return _toast(m);
  };

  // Écran « Partage Align avec tes amis » : une seule fois, juste avant le premier accueil
  const _show = window.show;
  window.show = function (id) {
    document.documentElement.classList.remove("has-token");
    if (id === "screen-login" || id === "screen-align-auth") window.applyWaitlist(null);
    if (id === "screen-home" && localStorage.getItem("align_share_pending") === "1") {
      localStorage.removeItem("align_share_pending");
      id = "screen-share";
    }
    return _show(id);
  };

  document.addEventListener("DOMContentLoaded", () => {
    $("share-wa").onclick = () => Settings.shareWhatsApp();
    $("share-fb").onclick = () => Settings.shareFacebook();
    // Parcours après l'inscription : partage → installation (facultative) → confidentialité → accueil
    function isInstalled() {
      try {
        return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
      } catch (e) { return false; }
    }
    $("share-continue").onclick = () => { _show(isInstalled() ? "screen-privacy" : "screen-install"); };
    $("inst-install").onclick = () => {
      if (typeof window.installAlignPWA === "function") window.installAlignPWA();
      else toast("Installation indisponible sur ce navigateur");
    };
    $("inst-a2hs").onclick = () => {
      if (typeof window.alignInstallGuide === "function") window.alignInstallGuide();
      else if (typeof window.installAlignPWA === "function") window.installAlignPWA();
    };
    $("inst-continue").onclick = () => { _show("screen-privacy"); };
    $("privacy-continue").onclick = () => { _show("screen-home"); };

    const btn = $("btn-align");
    if (!btn) return;
    btn.onclick = () => { setMode("login"); show("screen-align-auth"); };
    $("aa-back").onclick = () => show("screen-login");
    $("aa-tab-login").onclick = () => setMode("login");
    $("aa-tab-register").onclick = () => setMode("register");
    $("aa-forgot").onclick = () => setMode("recover");
    $("aa-back-login").onclick = () => setMode("login");
    $("aa-form").addEventListener("submit", submit);
    $("aa-eye").onclick = () => {
      const p = $("aa-password");
      const show_ = p.type === "password";
      p.type = show_ ? "text" : "password";
      $("aa-confirm").type = show_ ? "text" : "password";
    };
    $("rc-copy").onclick = copyCode;
    $("rc-check").onchange = (e) => { $("rc-continue").disabled = !e.target.checked; };
    $("rc-continue").onclick = () => {
      localStorage.removeItem("align_pending_code");
      enterApp();
    };
    $("boot-retry").onclick = () => restoreSession();
    $("boot-other").onclick = () => show("screen-login");
  });
})();
