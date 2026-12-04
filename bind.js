
/* bind.js – Tous les event listeners + démarrage de l'app
   Nouvelle interface : navigation à 5 rubriques (Accueil, Amis, Créer,
   Messages, Profil). L'ancien système de codes à 6 chiffres n'est plus branché ici. */

/* ------------------------------------------------------------------ */
/* Petits utilitaires                                                  */
/* ------------------------------------------------------------------ */

function $(id) {
  return document.getElementById(id);
}

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function currentUser() {
  return (typeof state !== "undefined" && state && state.user) || {};
}

function copyText(text, btn, okMessage) {
  const value = (text || "").trim();

  if (!value || /^-+$/.test(value)) {
    toast("Rien à copier pour le moment");
    return;
  }
  if (!navigator.clipboard) {
    toast("Copie impossible sur ce navigateur");
    return;
  }

  navigator.clipboard
    .writeText(value)
    .then(() => {
      toast(okMessage || "Copié !");
      if (btn) {
        btn.classList.add("copied");
        setTimeout(() => btn.classList.remove("copied"), 1500);
      }
    })
    .catch(() => toast("Impossible de copier"));
}

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

// Copie la barre de navigation dans chaque écran marqué data-has-nav
function injectNav() {
  const tpl = $("al-nav-template");
  if (!tpl) return;

  document.querySelectorAll(".screen[data-has-nav]").forEach((screen) => {
    if (screen.querySelector(".al-nav")) return;
    screen.appendChild(tpl.content.cloneNode(true));
  });
}

// Met en surbrillance la rubrique de l'écran affiché
function syncNav(screenId) {
  // Groupes et détails de groupe dépendent de la rubrique « Amis »
  if (["screen-groups", "screen-group-detail", "screen-group-invite"].includes(screenId)) {
    screenId = "screen-friends";
  }
  document.querySelectorAll(".al-nav-item[data-go]").forEach((item) => {
    const isActive = item.dataset.go === screenId;
    item.classList.toggle("active", isActive);
    if (isActive) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

async function syncOrRenderPrivate() {
  if (typeof syncPrivateChatsFromServer === "function") {
    await syncPrivateChatsFromServer();
  } else if (typeof renderPrivateList === "function") {
    renderPrivateList();
  }
}

// Ouvre une rubrique sans recharger la page
async function goTo(screenId) {
  switch (screenId) {
    case "screen-home":
      if (typeof renderHome === "function") renderHome();
      show(screenId);
      try {
        if (typeof refreshSpacesFromApi === "function") {
          Promise.resolve(refreshSpacesFromApi()).catch(() => {});
        }
      } catch (e) {
        /* l'affichage local reste valable */
      }
      break;

    case "screen-create": {
      const name = $("space-name");
      const desc = $("space-desc");
      if (name) name.value = "";
      if (desc) desc.value = "";
      show(screenId);
      break;
    }

    case "screen-friends":
      renderFriends();
      show(screenId);
      loadFriends();
      await syncOrRenderPrivate();
      break;

    case "screen-groups":
      renderGroups();
      show(screenId);
      break;

    case "screen-messages":
      show(screenId);
      await syncOrRenderPrivate();
      break;

    case "screen-me":
      renderMe();
      show(screenId);
      break;

    default:
      show(screenId);
  }
}

// Surveille les changements d'écran faits par les autres modules (show())
function watchScreens() {
  const onChange = () => {
    const active = document.querySelector(".screen.active");
    if (!active) return;

    syncNav(active.id);
    if (active.id === "screen-me") renderMe();
    if (active.id !== "screen-profile") resetProfileEditUi();
  };

  const observer = new MutationObserver(onChange);
  document.querySelectorAll(".screen").forEach((screen) => {
    observer.observe(screen, { attributes: true, attributeFilter: ["class"] });
  });

  onChange();
}

/* ------------------------------------------------------------------ */
/* Profil                                                              */
/* ------------------------------------------------------------------ */

let profileEditMode = false;
let profileAvatarBackup = null;

function checkProfileForm() {
  const fn = (($("input-firstname") || {}).value || "").trim();
  const un = (($("input-username") || {}).value || "").trim();
  const btn = $("btn-save-profile");

  if (btn) btn.disabled = !(fn && un.length >= 3);
}

function renderMe() {
  const u = currentUser();
  const first = u.firstname || u.firstName || "";
  const last = u.lastname || u.lastName || "";
  const fullName = (first + " " + last).trim() || u.name || "Utilisateur";

  setText("me-name", fullName);
  setText("me-handle", u.username ? "@" + u.username : "");
  setText("me-bio", u.bio || "");

  const avatar = $("me-avatar");
  if (avatar) {
    avatar.textContent = "";
    if (u.avatar) {
      const img = document.createElement("img");
      img.src = u.avatar;
      img.alt = "";
      avatar.appendChild(img);
    } else {
      avatar.textContent = (fullName.charAt(0) || "A").toUpperCase();
    }
  }
}

function startProfileEdit() {
  const u = currentUser();
  profileEditMode = true;
  profileAvatarBackup = u.avatar || null;

  const fields = {
    "input-firstname": u.firstname || u.firstName || "",
    "input-lastname": u.lastname || u.lastName || "",
    "input-username": u.username || "",
    "input-bio": u.bio || "",
  };
  Object.keys(fields).forEach((id) => {
    const el = $(id);
    if (el) el.value = fields[id];
  });

  setText("bio-count", (fields["input-bio"] || "").length);

  const preview = $("avatar-preview");
  if (preview) {
    preview.textContent = "";
    if (u.avatar) {
      const img = document.createElement("img");
      img.src = u.avatar;
      img.alt = "";
      preview.appendChild(img);
    } else {
      const plus = document.createElement("span");
      plus.textContent = "+";
      preview.appendChild(plus);
    }
  }

  const cancel = $("btn-cancel-edit-profile");
  if (cancel) cancel.hidden = false;
  setText("btn-save-profile", "Enregistrer");

  checkProfileForm();
  show("screen-profile");
}

function resetProfileEditUi() {
  if (!profileEditMode) return;
  profileEditMode = false;
  profileAvatarBackup = null;

  const cancel = $("btn-cancel-edit-profile");
  if (cancel) cancel.hidden = true;
  setText("btn-save-profile", "Continuer");
}

/* ------------------------------------------------------------------ */
/* Amis et groupes – branchés sur l'API (amis, recherche, suggestions)  */
/* ------------------------------------------------------------------ */

// Cache des personnes connues (rempli par les réponses de l'API)
let SOCIAL_DIRECTORY = [];

const social = {
  friends: [],
  received: [],
  sent: [],
  suggestions: [],
  searchResults: [],
  groups: [],
  openGroup: null,
  selected: new Set(),
};

function cachePeople(list) {
  (list || []).forEach((u) => {
    const p = {
      id: u.id,
      name: u.name || u.username || "Utilisateur",
      firstname: u.firstname || null,
      username: u.username || "",
      bio: u.bio || "",
      avatar: u.avatar_url || "",
      personal_code: u.personal_code || null,
    };
    const i = SOCIAL_DIRECTORY.findIndex((x) => x.id === p.id);
    if (i >= 0) SOCIAL_DIRECTORY[i] = p;
    else SOCIAL_DIRECTORY.push(p);
  });
}

function person(id) {
  return SOCIAL_DIRECTORY.find((p) => p.id === id) || { id, name: "Utilisateur" };
}

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function setAvatar(el, p) {
  el.textContent = "";
  if (p.avatar) {
    const img = document.createElement("img");
    img.src = p.avatar;
    img.alt = "";
    el.appendChild(img);
  } else {
    el.textContent = p.icon || (p.name || "?").charAt(0).toUpperCase();
  }
}

function mkAvatar(p, cls) {
  const a = mk("span", "al-avatar " + (cls || ""));
  setAvatar(a, p);
  return a;
}

function mkBtn(label, cls, onClick) {
  const b = mk("button", "al-btn " + cls, label);
  b.type = "button";
  if (onClick) b.onclick = onClick;
  return b;
}

function mkRow(p, sub, actions, rowCls) {
  const li = mk("li", "al-row " + (rowCls || ""));
  li.appendChild(mkAvatar(p));
  const main = mk("div", "al-row-main");
  main.appendChild(mk("div", "al-row-name", p.name));
  if (sub) main.appendChild(mk("div", "al-row-sub", sub));
  li.appendChild(main);
  if (actions && actions.length) {
    const act = mk("div", "al-row-actions");
    actions.forEach((a) => act.appendChild(a));
    li.appendChild(act);
  }
  return li;
}

function fill(id, rows) {
  const ul = $(id);
  if (!ul) return;
  ul.textContent = "";
  rows.forEach((r) => ul.appendChild(r));
}

function setCount(id, n) {
  const el = $(id);
  if (!el) return;
  el.textContent = n;
  el.hidden = !n;
}

function previewToast(msg) {
  toast("Aperçu : " + msg);
}

/* ---------- Page Amis ---------- */
async function loadFriends() {
  try {
    const d = await api("/api/friends");
    cachePeople(d.friends);
    cachePeople(d.received);
    cachePeople(d.sent);
    social.friends = (d.friends || []).map((u) => u.id);
    social.received = (d.received || []).map((u) => u.id);
    social.sent = (d.sent || []).map((u) => u.id);
  } catch (e) {
    console.warn("loadFriends", e);
  }
  renderFriends();
  loadSuggestions();
}

async function loadSuggestions() {
  try {
    const d = await api("/api/users/suggestions");
    cachePeople(d.users);
    social.suggestions = (d.users || []).map((u) => ({ id: u.id, reason: u.reason }));
  } catch (e) {
    console.warn("loadSuggestions", e);
    social.suggestions = [];
  }
  renderSuggestions();
}

async function friendAction(fn, okMsg) {
  try {
    await fn();
    if (okMsg) toast(okMsg);
  } catch (e) {
    toast(e.message || "Erreur");
  }
  await loadFriends();
  runFriendSearch();
}

function addFriend(p) {
  return friendAction(
    () => api("/api/friends/request", { method: "POST", body: JSON.stringify({ userId: p.id }) }),
    "Demande envoyée à " + p.name
  );
}

function openChatWith(p) {
  if (typeof openPrivateFromMember !== "function") return toast("Chat indisponible");
  openPrivateFromMember({
    id: p.id,
    firstname: p.firstname || p.name,
    username: p.username,
    avatar: p.avatar,
    personal_code: p.personal_code,
  });
}

function renderFriends() {
  fill("friend-requests-received", social.received.map((id) => {
    const p = person(id);
    return mkRow(p, "souhaite devenir ton ami(e)", [
      mkBtn("Accepter", "primary xs", () =>
        friendAction(() => api("/api/friends/" + encodeURIComponent(id) + "/accept", { method: "POST" }), p.name + " est maintenant ton ami(e)")),
      mkBtn("Refuser", "outline xs", () =>
        friendAction(() => api("/api/friends/" + encodeURIComponent(id) + "/decline", { method: "POST" }))),
    ], "stack");
  }));

  fill("friends-list", social.friends.map((id) => {
    const p = person(id);
    return mkRow(p, p.username ? "@" + p.username : "", [
      mkBtn("Message", "primary xs", () => openChatWith(p)),
      mkBtn("Profil", "outline xs", () => openFriendProfile(p)),
    ]);
  }));

  fill("friend-requests-sent", social.sent.map((id) => {
    const p = person(id);
    return mkRow(p, "⏳ En attente de réponse", [
      mkBtn("Annuler", "outline xs", () =>
        friendAction(() => api("/api/friends/" + encodeURIComponent(id), { method: "DELETE" }))),
    ]);
  }));

  setCount("count-received", social.received.length);
  setCount("count-friends", social.friends.length);
  $("empty-received").hidden = social.received.length > 0;
  $("empty-friends").hidden = social.friends.length > 0;
  $("empty-sent").hidden = social.sent.length > 0;
  renderFriendSearch();
  renderSuggestions();
}

function renderSuggestions() {
  const ul = $("friend-suggestions");
  if (!ul) return;
  fill("friend-suggestions", social.suggestions.map((s) => {
    const p = person(s.id);
    return mkRow(p, s.reason, [mkBtn("Ajouter", "primary xs", () => addFriend(p))]);
  }));
  const empty = $("empty-suggestions");
  if (empty) empty.hidden = social.suggestions.length > 0;
}

// Recherche (avec petit délai pour ne pas appeler l'API à chaque lettre)
let friendSearchTimer = null;
let friendSearchSeq = 0;

function onFriendSearchInput() {
  clearTimeout(friendSearchTimer);
  const input = $("friend-search");
  const q = input ? input.value.trim() : "";
  if (q.replace(/^@/, "").length < 2) {
    friendSearchSeq++;
    social.searchResults = [];
    renderFriendSearch();
    return;
  }
  friendSearchTimer = setTimeout(runFriendSearch, 300);
}

async function runFriendSearch() {
  const input = $("friend-search");
  const q = input ? input.value.trim() : "";
  if (q.replace(/^@/, "").length < 2) return;
  const seq = ++friendSearchSeq;
  try {
    const d = await api("/api/users/search?q=" + encodeURIComponent(q));
    if (seq !== friendSearchSeq) return; // réponse périmée
    cachePeople(d.users);
    social.searchResults = (d.users || []).map((u) => ({ id: u.id, relation: u.relation }));
  } catch (e) {
    if (seq !== friendSearchSeq) return;
    console.warn("search", e);
    social.searchResults = [];
  }
  renderFriendSearch();
}

function renderFriendSearch() {
  const box = $("friend-search-results");
  const input = $("friend-search");
  if (!box || !input) return;

  const q = input.value.trim().replace(/^@/, "");
  box.hidden = q.length < 2;
  if (q.length < 2) return;

  if (!social.searchResults.length) {
    fill("friend-search-results", [mk("li", "al-row", "Aucun utilisateur trouvé")]);
    return;
  }

  fill("friend-search-results", social.searchResults.map((r) => {
    const p = person(r.id);
    let b;
    if (r.relation === "friend") {
      b = mkBtn("Ami", "state-friend xs");
      b.disabled = true;
    } else if (r.relation === "sent") {
      b = mkBtn("Demande envoyée", "state-sent xs");
      b.disabled = true;
    } else if (r.relation === "received") {
      b = mkBtn("Accepter", "primary xs", () =>
        friendAction(() => api("/api/friends/" + encodeURIComponent(r.id) + "/accept", { method: "POST" }), p.name + " est maintenant ton ami(e)"));
    } else {
      b = mkBtn("Ajouter", "primary xs", () => addFriend(p));
    }
    return mkRow(p, p.username ? "@" + p.username : "", [b]);
  }));
}

function openFriendProfile(p) {
  setAvatar($("fp-avatar"), p);
  setText("fp-name", p.name);
  setText("fp-handle", p.username ? "@" + p.username : "");
  setText("fp-bio", p.bio || "");
  $("modal-friend-profile").classList.add("show");
}

/* ---------- Page Groupes ---------- */
// Utilise les vrais espaces s'il y en a (state.spaces), sinon les groupes d'exemple
function realSpaces() {
  let s = typeof state !== "undefined" && state ? state.spaces : null;
  if (s && !Array.isArray(s) && typeof s === "object") s = Object.values(s);
  return Array.isArray(s) ? s : [];
}

function groupList() {
  const real = realSpaces();
  if (!real.length) return social.groups.map((g) => ({ ...g, count: g.members.length + 1 }));

  return real.map((s) => ({
    id: s.id || s._id,
    name: s.name || s.title || "Groupe",
    avatar: s.avatar || s.image || s.photo || "",
    icon: "",
    members: Array.isArray(s.members) ? s.members : [],
    count: Array.isArray(s.members) ? s.members.length : s.membersCount || s.memberCount || 0,
    real: true,
  }));
}

function membersLabel(n) {
  return n + (n > 1 ? " membres" : " membre");
}

function renderGroups() {
  const list = $("groups-list");
  if (!list) return;
  list.textContent = "";

  const groups = groupList();
  $("groups-empty").hidden = groups.length > 0;

  groups.forEach((g) => {
    const card = mk("div", "al-card static wrap");
    card.appendChild(mkAvatar({ avatar: g.avatar, icon: g.icon, name: g.name }, "group lg"));
    const main = mk("div", "al-card-main");
    main.appendChild(mk("div", "al-card-title", g.name));
    main.appendChild(mk("div", "al-card-sub", membersLabel(g.count)));
    card.appendChild(main);
    card.appendChild(mkBtn("Ouvrir le groupe", "soft", () => openGroupDetail(g)));
    list.appendChild(card);
  });
}

function openGroupDetail(g) {
  social.openGroup = g;
  social.selected.clear();

  setAvatar($("gd-avatar"), { avatar: g.avatar, icon: g.icon, name: g.name });
  setText("gd-name", g.name);
  setText("gd-meta", membersLabel(g.count));

  const me = currentUser();
  const meName = (me.firstname || me.firstName || me.name || "Moi") + " (moi)";
  const rows = [mkRow({ name: meName, avatar: me.avatar }, "", [mk("span", "al-tag", "Admin")])];

  g.members.forEach((m) => {
    const p = typeof m === "string" ? person(m) : { name: m.name || m.firstname || m.username || "Membre", avatar: m.avatar };
    rows.push(mkRow(p, "", []));
  });
  fill("gd-members", rows);
  show("screen-group-detail");
}

function renderInviteList() {
  const q = (($("invite-search") || {}).value || "").trim().toLowerCase();
  const g = social.openGroup;
  const members = (g && g.members ? g.members : []).filter((m) => typeof m === "string");
  const friends = social.friends.map(person).filter((p) => !q || p.name.toLowerCase().includes(q));

  fill("invite-friends-list", friends.map((p) => {
    const already = members.includes(p.id);
    const li = mkRow(p, already ? "Déjà dans le groupe" : (p.username ? "@" + p.username : ""), [], "al-select-row" + (already ? " disabled" : ""));
    li.appendChild(mk("span", "al-check", "✓"));
    if (social.selected.has(p.id)) li.classList.add("selected");
    if (!already) {
      li.onclick = () => {
        if (social.selected.has(p.id)) social.selected.delete(p.id);
        else social.selected.add(p.id);
        li.classList.toggle("selected");
        updateInviteButton();
      };
    }
    return li;
  }));

  $("empty-invite").hidden = friends.length > 0;
  updateInviteButton();
}

function updateInviteButton() {
  const n = social.selected.size;
  const b = $("btn-send-invites");
  if (!b) return;
  b.disabled = n === 0;
  b.textContent = n ? "Envoyer les invitations (" + n + ")" : "Envoyer les invitations";
}

function bindSocial() {
  const search = $("friend-search");
  if (search) search.oninput = onFriendSearchInput;

  const inviteSearch = $("invite-search");
  if (inviteSearch) inviteSearch.oninput = renderInviteList;

  const openInvite = $("btn-open-invite");
  if (openInvite) {
    openInvite.onclick = () => {
      social.selected.clear();
      if (inviteSearch) inviteSearch.value = "";
      renderInviteList();
      show("screen-group-invite");
    };
  }

  const backDetail = $("btn-back-group-detail");
  if (backDetail) backDetail.onclick = () => goTo("screen-groups");

  const backInvite = $("btn-back-group-invite");
  if (backInvite) backInvite.onclick = () => show("screen-group-detail");

  const send = $("btn-send-invites");
  if (send) {
    send.onclick = () => {
      const n = social.selected.size;
      if (!n) return;
      social.selected.clear();
      previewToast(n + (n > 1 ? " invitations préparées" : " invitation préparée") + " (non envoyée" + (n > 1 ? "s" : "") + " au serveur)");
      show("screen-group-detail");
    };
  }

  const fpClose = $("fp-close");
  const fpModal = $("modal-friend-profile");
  if (fpClose && fpModal) {
    fpClose.onclick = () => fpModal.classList.remove("show");
    fpModal.onclick = (e) => {
      if (e.target === fpModal) fpModal.classList.remove("show");
    };
  }

  renderFriends();
  renderGroups();
}

/* ------------------------------------------------------------------ */
/* Branchement des événements                                          */
/* ------------------------------------------------------------------ */

function bind() {
  injectNav();

  // Navigation (barre du bas, tuiles, bannière…)
  document.addEventListener("click", (e) => {
    const goBtn = e.target.closest("[data-go]");
    if (goBtn) {
      e.preventDefault();
      goTo(goBtn.dataset.go).catch(() => toast("Erreur"));
      return;
    }
  });

  // LOGIN – Google OAuth via le backend Render
  const btnGmail = $("btn-gmail");

  if (btnGmail) {
    btnGmail.onclick = function () {
      loginWithGoogle();
    };
  } else {
    console.error("[Align] btn-gmail introuvable");
  }

  // LOGIN – Facebook OAuth via le backend Render
  const btnFacebook = $("btn-facebook");
  if (btnFacebook) {
    btnFacebook.onclick = function () {
      loginWithFacebook();
    };
  }

  // PROFILE – Avatar
  const avatarUpload = $("avatar-upload");
  if (avatarUpload) {
    avatarUpload.onclick = function () {
      const input = $("avatar-input");
      if (input) input.click();
    };
  }

  const avatarInput = $("avatar-input");
  if (avatarInput) {
    avatarInput.onchange = function (e) {
      const f = e.target.files && e.target.files[0];
      if (!f) return;

      const r = new FileReader();
      r.onload = function (ev) {
        if (state.user) state.user.avatar = ev.target.result;

        const preview = $("avatar-preview");
        if (preview) {
          preview.innerHTML = "<img src='" + ev.target.result + "'>";
        }
      };
      r.readAsDataURL(f);
    };
  }

  // BIO
  const inputBio = $("input-bio");
  if (inputBio) {
    inputBio.oninput = function (e) {
      const count = $("bio-count");
      if (count) count.textContent = e.target.value.length;
    };
  }

  // Validation du profil
  const inputFirst = $("input-firstname");
  const inputUser = $("input-username");

  if (inputFirst) inputFirst.oninput = checkProfileForm;
  if (inputUser) inputUser.oninput = checkProfileForm;

  // Enregistrer le profil (création au premier lancement ou modification)
  const btnSaveProfile = $("btn-save-profile");

  if (btnSaveProfile) {
    btnSaveProfile.onclick = async function () {
      const wasEditing = profileEditMode;

      const firstInput = $("input-firstname");
      const userInput = $("input-username");
      const bioInput = $("input-bio");

      const fn = (firstInput?.value || "").trim();
      const un = (userInput?.value || "")
        .trim()
        .replace(/[^a-zA-Z0-9._]/g, "");
      const bio = (bioInput?.value || "").trim();

      if (!fn || un.length < 3) {
        toast("Prénom et username (min 3) obligatoires");
        return;
      }

      try {
        btnSaveProfile.disabled = true;

        const updated = await updateProfileApi({
          firstname: fn,
          username: un,
          bio: bio,
          avatar:
            state.user && state.user.avatar
              ? state.user.avatar
              : null,
        });

        setUser(updated);
        save();
        renderHome();

        if (wasEditing) {
          renderMe();
          show("screen-me");
          toast("Profil mis à jour");
        } else {
          show("screen-home");
          toast("Profil créé !");
        }
      } catch (e) {
        toast(e.message || "Erreur");
      } finally {
        btnSaveProfile.disabled = false;
      }
    };
  }

  // Profil : modifier, annuler, déconnexion
  const editProfileBtn = $("btn-edit-profile");
  if (editProfileBtn) editProfileBtn.onclick = startProfileEdit;

  const cancelEditProfile = $("btn-cancel-edit-profile");
  if (cancelEditProfile) {
    cancelEditProfile.onclick = () => {
      // Annule aussi un changement de photo non enregistré
      if (state.user) state.user.avatar = profileAvatarBackup;
      renderMe();
      show("screen-me");
    };
  }

  const logoutMe = $("btn-logout-me");
  if (logoutMe) {
    logoutMe.onclick = () => {
      const settingsLogout = $("btn-logout");
      if (settingsLogout) settingsLogout.click();
      else toast("Déconnexion indisponible");
    };
  }

  // Espaces : retours
  const backCreate = $("btn-back-create");
  if (backCreate) backCreate.onclick = () => goTo("screen-home");

  const backSpace = $("btn-back-space");
  if (backSpace) {
    backSpace.onclick = () => {
      state.currentSpaceId = null;
      renderHome();
      show("screen-home");
    };
  }

  const backPrivate = $("btn-back-private-chat");
  if (backPrivate) {
    backPrivate.onclick = async () => {
      state.currentPrivateCode = null;
      show("screen-messages");
      await syncOrRenderPrivate();
    };
  }

  const confirmCreate = $("btn-confirm-create");
  if (confirmCreate) {
    confirmCreate.onclick = () => {
      try {
        createSpace();
      } catch (e) {
        toast("Erreur");
      }
    };
  }

  // Onglets de l'espace
  document.querySelectorAll(".tab").forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll(".tab").forEach((x) =>
        x.classList.remove("active")
      );

      t.classList.add("active");

      document.querySelectorAll(".tab-panel").forEach((p) =>
        p.classList.remove("active")
      );

      const panel = $("tab-" + t.dataset.tab);
      if (panel) panel.classList.add("active");

      if (t.dataset.tab === "plans") {
        if (typeof loadDecisions === "function") loadDecisions(state.currentSpaceId);
        else renderDecisions();
      }
      if (t.dataset.tab === "infos") renderInfos();
    };
  });

  // Fils de discussion
  document.querySelectorAll(".chip").forEach((c) => {
    c.onclick = () => {
      document.querySelectorAll(".chip").forEach((x) =>
        x.classList.remove("active")
      );

      c.classList.add("active");
      state.currentThread = c.dataset.thread || "general";
      renderMessages();
    };
  });

  const sendMsgBtn = $("btn-send-msg");
  if (sendMsgBtn) sendMsgBtn.onclick = sendMsg;

  const messageInput = $("message-input");
  if (messageInput) {
    messageInput.onkeypress = (e) => {
      if (e.key === "Enter") sendMsg();
    };
  }

  const sendPrivateBtn = $("btn-send-private");
  if (sendPrivateBtn) sendPrivateBtn.onclick = sendPrivateMsg;

  const privateInput = $("private-message-input");
  if (privateInput) {
    privateInput.onkeypress = (e) => {
      if (e.key === "Enter") sendPrivateMsg();
    };
  }

  // Décisions
  const newDecision = $("btn-new-decision");
  if (newDecision) {
    newDecision.onclick = () => {
      $("decision-question").value = "";
      $("decision-options").value = "";
      $("modal-decision").classList.add("show");
    };
  }

  const cancelDecision = $("btn-cancel-decision");
  if (cancelDecision) {
    cancelDecision.onclick = () => {
      $("modal-decision").classList.remove("show");
    };
  }

  const confirmDecision = $("btn-confirm-decision");
  if (confirmDecision) confirmDecision.onclick = createDecision;

  // Lien d'invitation : copier / partager sur WhatsApp
  const copyLink = $("btn-copy-link");
  if (copyLink) {
    copyLink.onclick = () => {
      const input = $("invite-link");
      if (input) copyText(input.value, copyLink, "Lien copié !");
    };
  }

  const shareLinkWa = $("btn-share-link-wa");
  if (shareLinkWa) {
    shareLinkWa.onclick = () => {
      const input = $("invite-link");
      const link = input ? input.value.trim() : "";

      if (!link) {
        toast("Aucun lien à partager pour le moment");
        return;
      }

      const text = "Rejoins-moi sur Align : " + link;
      window.open(
        "https://wa.me/?text=" + encodeURIComponent(text),
        "_blank",
        "noopener"
      );
    };
  }

  // Pièces jointes
  const attachSpace = $("btn-attach-space");
  if (attachSpace) {
    attachSpace.onclick = () => $("file-space").click();
  }

  const attachPrivate = $("btn-attach-private");
  if (attachPrivate) {
    attachPrivate.onclick = () => $("file-private").click();
  }

  const fileSpace = $("file-space");
  if (fileSpace) {
    fileSpace.onchange = (e) => handleMediaFile(e, "space");
  }

  const filePrivate = $("file-private");
  if (filePrivate) {
    filePrivate.onchange = (e) => handleMediaFile(e, "private");
  }

  // Messages vocaux
  const micSpace = $("btn-mic-space");
  if (micSpace) micSpace.onclick = () => toggleRecord("space");

  const micPrivate = $("btn-mic-private");
  if (micPrivate) micPrivate.onclick = () => toggleRecord("private");

  const stopSpace = $("btn-stop-space");
  if (stopSpace) stopSpace.onclick = () => stopRecord("space");

  const stopPrivate = $("btn-stop-private");
  if (stopPrivate) stopPrivate.onclick = () => stopRecord("private");

  // Appels audio / vidéo
  const audioSpace = $("btn-call-audio-space");
  if (audioSpace) audioSpace.onclick = () => startCallUI("space", "audio");

  const videoSpace = $("btn-call-video-space");
  if (videoSpace) videoSpace.onclick = () => startCallUI("space", "video");

  const audioPrivate = $("btn-call-audio-private");
  if (audioPrivate) audioPrivate.onclick = () => startCallUI("private", "audio");

  const videoPrivate = $("btn-call-video-private");
  if (videoPrivate) videoPrivate.onclick = () => startCallUI("private", "video");

  const hangup = $("btn-call-hangup");
  if (hangup) hangup.onclick = endCallUI;

  const mute = $("btn-call-mute");
  if (mute) mute.onclick = toggleMuteUI;

  const cam = $("btn-call-cam");
  if (cam) cam.onclick = toggleCamUI;

  const acceptBtn = $("btn-call-accept");
  if (acceptBtn) acceptBtn.onclick = acceptIncomingCall;

  const rejectBtn = $("btn-call-reject");
  if (rejectBtn) rejectBtn.onclick = rejectIncomingCall;

  // Gestion des conversations privées
  const privateMenu = $("btn-private-menu");
  if (privateMenu) privateMenu.onclick = openPrivateEditModal;

  const privateHeader = $("private-header-clickable");
  if (privateHeader) privateHeader.onclick = openPrivateEditModal;

  const savePrivate = $("btn-save-private");
  if (savePrivate) savePrivate.onclick = savePrivateContact;

  const deletePrivate = $("btn-delete-private");
  if (deletePrivate) deletePrivate.onclick = deletePrivateChat;

  const pinPrivate = $("btn-pin-private");
  if (pinPrivate) pinPrivate.onclick = togglePinConversation;

  const archivePrivate = $("btn-archive-private");
  if (archivePrivate) archivePrivate.onclick = toggleArchiveConversation;

  const privateAvatarUpload = $("private-avatar-upload");
  if (privateAvatarUpload) {
    privateAvatarUpload.onclick = () => $("private-avatar-input").click();
  }

  const privateAvatarInput = $("private-avatar-input");
  if (privateAvatarInput) {
    privateAvatarInput.onchange = (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;

      const r = new FileReader();
      r.onload = (ev) => {
        const preview = $("private-avatar-preview");
        if (preview) {
          preview.innerHTML = "<img src='" + ev.target.result + "'>";
          preview.dataset.src = ev.target.result;
        }
      };
      r.readAsDataURL(f);
    };
  }

  // Recherche des conversations
  const searchInput = $("private-search");
  if (searchInput) searchInput.oninput = () => renderPrivateList();

  document.querySelectorAll(".private-tab").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll(".private-tab").forEach((t) =>
        t.classList.remove("active")
      );

      tab.classList.add("active");
      state.privateFilter = tab.dataset.filter || "all";
      renderPrivateList();
    };
  });

  // Actions sur les messages
  const deleteMe = $("btn-msg-delete-me");
  if (deleteMe) deleteMe.onclick = () => deleteMessage(false);

  const deleteAll = $("btn-msg-delete-all");
  if (deleteAll) deleteAll.onclick = () => deleteMessage(true);

  const pinMsg = $("btn-msg-pin");
  if (pinMsg) pinMsg.onclick = pinMessage;

  const cancelMsg = $("btn-msg-cancel");
  if (cancelMsg) {
    cancelMsg.onclick = () => {
      $("modal-msg-actions").classList.remove("show");
    };
  }

  // Amis et Groupes (interface visuelle)
  bindSocial();

  // Doit rester en dernier : suit les changements d'écran
  watchScreens();
}

// Démarrage de l'application et restauration de session
document.addEventListener("DOMContentLoaded", async () => {
  load();
  bind();

  const params = new URLSearchParams(window.location.search);
  const tokenFromUrl = params.get("token");
  const authError = params.get("error");
  const linkToken = params.get("link");
  const linkedProvider = params.get("linked");

  // Nettoyer l'URL sans perdre le token avant de l'enregistrer
  if (tokenFromUrl || authError || linkToken || linkedProvider) {
    window.history.replaceState(
      {},
      document.title,
      window.location.pathname
    );
  }

  // Facebook a renvoyé un e-mail déjà utilisé par un compte Align :
  // pas de fusion automatique, on demande de prouver la propriété via Google.
  if (linkToken) {
    setToken(null);
    show("screen-login");
    const ok = window.confirm(
      "Un compte Align existe déjà avec cette adresse e-mail.\n\n" +
      "Pour lier ton Facebook à ce compte, connecte-toi une fois avec Google (même adresse). " +
      "Tu garderas tous tes groupes et tes conversations.\n\nContinuer ?"
    );
    if (ok) {
      window.location.href = API_BASE + "/api/auth/google?link=" + encodeURIComponent(linkToken);
    }
    return;
  }

  // Nouveau compte Google : le pays n'a pas pu être déterminé -> on le demande
  if (authError === "country_needed") {
    setToken(null);
    show("screen-country");
    return;
  }

  // Afficher une erreur OAuth explicite
  if (authError) {
    console.error("[Align] Erreur OAuth :", authError);
    setToken(null);
    show("screen-login");

    const messages = {
      access_denied: "Connexion annulée",
      link_expired: "La liaison a expiré, recommence la connexion",
      link_mismatch: "Utilise le compte Google ayant la même adresse e-mail",
      facebook_already_linked: "Ce Facebook est déjà lié à un autre compte Align",
      facebook_other_account: "Un autre compte Facebook est déjà lié à ton compte",
      invalid_state: "Connexion expirée, réessaie",
      region_closed: "Align n'est pas encore disponible dans ton pays",
      region_full: "Les places sont complètes pour ton pays. Reviens bientôt !",
      geo_failed: "Impossible de vérifier ton pays, réessaie",
    };
    if (typeof toast === "function") {
      toast(messages[authError] || "Connexion impossible : " + authError);
    }
    return;
  }

  // Enregistrer le token renvoyé par le backend
  if (tokenFromUrl) {
    setToken(tokenFromUrl);
  }

  // Restaurer la session
  const token = getToken();

  if (token) {
    try {
      const me = await fetchMe();
      setUser(me);

      if (me.ok) {
        renderHome();
        show("screen-home");
        if (typeof refreshSpacesFromApi === "function") refreshSpacesFromApi();
        // Chats privés = source serveur (même liste sur tous les appareils)
        if (typeof syncPrivateChatsFromServer === "function") {
          syncPrivateChatsFromServer().catch(() => {});
        }
        // Activer push en douceur (sans forcer si déjà refusé)
        if (typeof initAlignNotifications === "function" && Notification.permission !== "denied") {
          setTimeout(() => initAlignNotifications().catch(() => {}), 1500);
        }
      } else {
        show("screen-profile");
      }
      return;
    } catch (e) {
      console.error("[Align] Session invalide :", e);
      setToken(null);

      if (typeof toast === "function") {
        toast("Session invalide. Reconnecte-toi.");
      }
    }
  }

  show("screen-login");
});
