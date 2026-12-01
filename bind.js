
/* bind.js – Tous les event listeners + démarrage de l'app
   Nouvelle interface : navigation à 5 rubriques (Accueil, Amis, Créer,
   Messages, Profil). L'ancien système « rejoindre avec un code à 6 chiffres »
   n'est plus branché ici. */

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

    case "screen-friends": {
      show(screenId);
      await syncOrRenderPrivate();
      // Le code personnel vient du serveur ; repli sur le profil local
      const codeEl = $("my-personal-code");
      const code = currentUser().personalCode;
      if (codeEl && code && /^-+$/.test(codeEl.textContent.trim())) {
        codeEl.textContent = code;
      }
      break;
    }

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
  setText("me-code", u.personalCode || "------");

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
/* Branchement des événements                                          */
/* ------------------------------------------------------------------ */

function bind() {
  injectNav();

  // Navigation (barre du bas, tuiles, bannière…) + boutons « copier »
  document.addEventListener("click", (e) => {
    const goBtn = e.target.closest("[data-go]");
    if (goBtn) {
      e.preventDefault();
      goTo(goBtn.dataset.go).catch(() => toast("Erreur"));
      return;
    }

    const copyBtn = e.target.closest("[data-copy]");
    if (copyBtn) {
      const src = $(copyBtn.dataset.copy);
      copyText(src ? src.textContent : "", copyBtn, "Code copié !");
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
          toast("Profil créé ! Ton code : " + (updated.personalCode || ""));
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

  // Amis : démarrer une conversation avec le code personnel d'un ami
  const startChat = $("btn-start-chat");
  if (startChat) startChat.onclick = startPrivateChat;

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

  // Nettoyer l'URL sans perdre le token avant de l'enregistrer
  if (tokenFromUrl || authError) {
    window.history.replaceState(
      {},
      document.title,
      window.location.pathname
    );
  }

  // Afficher une erreur OAuth explicite
  if (authError) {
    console.error("[Align] Erreur Google OAuth :", authError);
    setToken(null);
    show("screen-login");

    if (typeof toast === "function") {
      toast("Connexion Google impossible : " + authError);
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
