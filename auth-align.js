/* auth-align.js – « Continuer avec Align » : pseudo + mot de passe + code de récupération */
(function () {
  const $ = (id) => document.getElementById(id);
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
    $("aa-f-country").hidden = !isReg;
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
    if (mode === "register" && !$("aa-country").value) return "Choisis ton pays";
    if (mode === "register" && $("aa-country").value === "XX") return "Align n'est pas encore disponible dans ton pays";
    if (mode !== "login") {
      if (p.length < 8) return "Mot de passe : 8 caractères minimum";
      if (p !== $("aa-confirm").value) return "Les deux mots de passe sont différents";
    }
    return "";
  }

  async function enterApp() {
    try {
      const me = await fetchMe();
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
      setToken(null);
      show("screen-login");
      toast("Connexion impossible, réessaie");
    }
  }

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
        const r = await post("/api/auth/local/register", { username, password, country: $("aa-country").value });
        setToken(r.token);
        clearForm();
        showRecovery(r.recoveryCode);
      } else {
        const r = await post("/api/auth/local/recover", {
          username, recoveryCode: $("aa-code").value, newPassword: password,
        });
        setToken(r.token);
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

  document.addEventListener("DOMContentLoaded", () => {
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
    document.querySelectorAll("#screen-country [data-country]").forEach((b) => {
      b.onclick = () => {
        const c = b.getAttribute("data-country");
        if (c === "XX") return toast("Align n'est pas encore disponible dans ton pays");
        window.location.href = API_BASE + "/api/auth/google?country=" + c;
      };
    });
    $("country-back").onclick = () => show("screen-login");
    $("rc-copy").onclick = copyCode;
    $("rc-check").onchange = (e) => { $("rc-continue").disabled = !e.target.checked; };
    $("rc-continue").onclick = () => enterApp();
  });
})();
