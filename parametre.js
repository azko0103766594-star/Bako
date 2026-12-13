/* parametre.js – Settings: language, theme, share */

const I18N = {
  fr: {
    app_name: 'Align',
    tagline: 'Organise tes groupes et tes plans<br>sans le bordel.',
    btn_gmail: 'Continuer avec Gmail',
    btn_facebook: 'Continuer avec Facebook',
    login_note: 'Connexion sécurisée via Google et Facebook',
    profile_title: 'Crée ton profil',
    profile_sub: 'Quelques infos pour commencer',
    home_spaces: 'Mes espaces',
    nav_create: 'Créer',
    nav_join: 'Rejoindre',
    nav_messages: 'Messages',
    nav_settings: 'Paramètres',
    settings_title: 'Paramètres',
    settings_lang: 'Langue',
    settings_theme: 'Apparence',
    theme_dark: 'Sombre',
    theme_light: 'Clair',
    settings_share: 'Partager Align', settings_contact: 'Me contacter',
    share_hint: "Partage le lien de l'app avec tes amis",
    settings_about: 'À propos',
    settings_about_desc: 'Organise tes groupes et tes plans sans le bordel.',
    settings_account: 'Compte',
    settings_logout: 'Déconnexion',
    settings_download_apk: "Télécharger l'APK",
    toast_logout: 'Déconnecté',
    toast_apk: "Téléchargement de l'APK…",
    // dynamic / toasts
    toast_lang: 'Langue changée',
    toast_theme_dark: 'Thème sombre activé',
    toast_theme_light: 'Thème clair activé',
    toast_share_copied: 'Lien copié !',
    empty_spaces: "Tu n'as encore aucun espace.",
    empty_spaces2: "Crée-en un ou rejoins-en un.",
    create_space: 'Créer un espace',
    join_space: 'Rejoindre un espace',
    private_messages: 'Messages privés',
    my_code: 'Mon code personnel',
    give_code: "Donne ce code à tes amis pour qu'ils te contactent",
    friend_code: 'Code de ton ami (6 chiffres)',
    search_conv: 'Rechercher une conversation...',
    tab_all: 'Tous',
    tab_pinned: 'Épinglés',
    tab_archived: 'Archivés',
    continue_btn: 'Continuer',
    save: 'Enregistrer',
    cancel: 'Annuler',
    discussion: 'Discussion',
    plans: 'Plans',
    infos: 'Infos'
  },
  en: {
    app_name: 'Align',
    tagline: 'Organize your groups and plans<br>without the mess.',
    btn_gmail: 'Continue with Gmail',
    btn_facebook: 'Continue with Facebook',
    login_note: 'Secure login via Google and Facebook',
    profile_title: 'Create your profile',
    profile_sub: 'A few details to get started',
    home_spaces: 'My spaces',
    nav_create: 'Create',
    nav_join: 'Join',
    nav_messages: 'Messages',
    nav_settings: 'Settings',
    settings_title: 'Settings',
    settings_lang: 'Language',
    settings_theme: 'Appearance',
    theme_dark: 'Dark',
    theme_light: 'Light',
    settings_share: 'Share Align', settings_contact: 'Contact me',
    share_hint: 'Share the app link with your friends',
    settings_about: 'About',
    settings_about_desc: 'Organize your groups and plans without the mess.',
    settings_account: 'Account',
    settings_logout: 'Log out',
    settings_download_apk: 'Download APK',
    toast_logout: 'Logged out',
    toast_apk: 'Downloading APK…',
    toast_lang: 'Language changed',
    toast_theme_dark: 'Dark theme enabled',
    toast_theme_light: 'Light theme enabled',
    toast_share_copied: 'Link copied!',
    empty_spaces: "You don't have any spaces yet.",
    empty_spaces2: 'Create one or join one.',
    create_space: 'Create a space',
    join_space: 'Join a space',
    private_messages: 'Private messages',
    my_code: 'My personal code',
    give_code: 'Give this code to your friends so they can contact you',
    friend_code: "Friend's code (6 digits)",
    search_conv: 'Search a conversation...',
    tab_all: 'All',
    tab_pinned: 'Pinned',
    tab_archived: 'Archived',
    continue_btn: 'Continue',
    save: 'Save',
    cancel: 'Cancel',
    discussion: 'Discussion',
    plans: 'Plans',
    infos: 'Info'
  },
  es: {
    app_name: 'Align',
    tagline: 'Organiza tus grupos y planes<br>sin el desorden.',
    btn_gmail: 'Continuar con Gmail',
    btn_facebook: 'Continuar con Facebook',
    login_note: 'Inicio de sesión seguro con Google y Facebook',
    profile_title: 'Crea tu perfil',
    profile_sub: 'Algunos datos para empezar',
    home_spaces: 'Mis espacios',
    nav_create: 'Crear',
    nav_join: 'Unirse',
    nav_messages: 'Mensajes',
    nav_settings: 'Ajustes',
    settings_title: 'Ajustes',
    settings_lang: 'Idioma',
    settings_theme: 'Apariencia',
    theme_dark: 'Oscuro',
    theme_light: 'Claro',
    settings_share: 'Compartir Align', settings_contact: 'Contáctame',
    share_hint: 'Comparte el enlace de la app con tus amigos',
    settings_about: 'Acerca de',
    settings_about_desc: 'Organiza tus grupos y planes sin el desorden.',
    settings_account: 'Cuenta',
    settings_logout: 'Cerrar sesión',
    settings_download_apk: 'Descargar APK',
    toast_logout: 'Sesión cerrada',
    toast_apk: 'Descargando APK…',
    toast_lang: 'Idioma cambiado',
    toast_theme_dark: 'Tema oscuro activado',
    toast_theme_light: 'Tema claro activado',
    toast_share_copied: '¡Enlace copiado!',
    empty_spaces: 'Aún no tienes ningún espacio.',
    empty_spaces2: 'Crea uno o únete a uno.',
    create_space: 'Crear un espacio',
    join_space: 'Unirse a un espacio',
    private_messages: 'Mensajes privados',
    my_code: 'Mi código personal',
    give_code: 'Da este código a tus amigos para que te contacten',
    friend_code: 'Código de tu amigo (6 dígitos)',
    search_conv: 'Buscar una conversación...',
    tab_all: 'Todos',
    tab_pinned: 'Fijados',
    tab_archived: 'Archivados',
    continue_btn: 'Continuar',
    save: 'Guardar',
    cancel: 'Cancelar',
    discussion: 'Discusión',
    plans: 'Planes',
    infos: 'Info'
  },
  de: {
    app_name: 'Align',
    tagline: 'Organisiere deine Gruppen und Pläne<br>ohne Chaos.',
    btn_gmail: 'Weiter mit Gmail',
    btn_facebook: 'Weiter mit Facebook',
    login_note: 'Sichere Anmeldung über Google und Facebook',
    profile_title: 'Erstelle dein Profil',
    profile_sub: 'Ein paar Infos zum Start',
    home_spaces: 'Meine Räume',
    nav_create: 'Erstellen',
    nav_join: 'Beitreten',
    nav_messages: 'Nachrichten',
    nav_settings: 'Einstellungen',
    settings_title: 'Einstellungen',
    settings_lang: 'Sprache',
    settings_theme: 'Erscheinungsbild',
    theme_dark: 'Dunkel',
    theme_light: 'Hell',
    settings_share: 'Align teilen', settings_contact: 'Kontakt',
    share_hint: 'Teile den App-Link mit deinen Freunden',
    settings_about: 'Über',
    settings_about_desc: 'Organisiere deine Gruppen und Pläne ohne Chaos.',
    settings_account: 'Konto',
    settings_logout: 'Abmelden',
    settings_download_apk: 'APK herunterladen',
    toast_logout: 'Abgemeldet',
    toast_apk: 'APK wird heruntergeladen…',
    toast_lang: 'Sprache geändert',
    toast_theme_dark: 'Dunkles Design aktiviert',
    toast_theme_light: 'Helles Design aktiviert',
    toast_share_copied: 'Link kopiert!',
    empty_spaces: 'Du hast noch keine Räume.',
    empty_spaces2: 'Erstelle einen oder tritt einem bei.',
    create_space: 'Raum erstellen',
    join_space: 'Raum beitreten',
    private_messages: 'Private Nachrichten',
    my_code: 'Mein persönlicher Code',
    give_code: 'Gib diesen Code an deine Freunde weiter',
    friend_code: 'Code deines Freundes (6 Ziffern)',
    search_conv: 'Unterhaltung suchen...',
    tab_all: 'Alle',
    tab_pinned: 'Angeheftet',
    tab_archived: 'Archiviert',
    continue_btn: 'Weiter',
    save: 'Speichern',
    cancel: 'Abbrechen',
    discussion: 'Diskussion',
    plans: 'Pläne',
    infos: 'Info'
  }
};

const Settings = {
  lang: localStorage.getItem('align_lang') || 'fr',
  theme: localStorage.getItem('align_theme') || 'dark',

  t(key) {
    return (I18N[this.lang] && I18N[this.lang][key]) || I18N.fr[key] || key;
  },

  applyLanguage() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.getAttribute('data-i18n');
      const val = this.t(key);
      if (val) el.innerHTML = val;
    });

    // Extra dynamic texts that don't have data-i18n yet
    const map = {
      'empty-spaces': ['empty_spaces', 'empty_spaces2'],
      'btn-save-profile': 'continue_btn'
    };

    // Update tab labels if present
    document.querySelectorAll('.private-tab').forEach(tab => {
      const f = tab.dataset.filter;
      if (f === 'all') tab.textContent = this.t('tab_all');
      if (f === 'pinned') tab.textContent = this.t('tab_pinned');
      if (f === 'archived') tab.textContent = this.t('tab_archived');
    });

    // Space tabs
    document.querySelectorAll('.tab').forEach(tab => {
      const t = tab.dataset.tab;
      if (t === 'discussion') tab.textContent = this.t('discussion');
      if (t === 'plans') tab.textContent = this.t('plans');
      if (t === 'infos') tab.textContent = this.t('infos');
    });

    // Placeholders
    const search = document.getElementById('private-search');
    if (search) search.placeholder = this.t('search_conv');

    document.documentElement.lang = this.lang;
  },

  setLanguage(lang) {
    if (!I18N[lang]) return;
    this.lang = lang;
    localStorage.setItem('align_lang', lang);
    this.applyLanguage();

    document.querySelectorAll('.lang-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.lang === lang);
    });

    if (typeof toast === 'function') toast(this.t('toast_lang'));
  },

  applyTheme() {
    document.body.classList.toggle('theme-light', this.theme === 'light');
    document.querySelectorAll('.theme-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.theme === this.theme);
    });
  },

  setTheme(theme) {
    this.theme = theme;
    localStorage.setItem('align_theme', theme);
    this.applyTheme();
    if (typeof toast === 'function') {
      toast(theme === 'light' ? this.t('toast_theme_light') : this.t('toast_theme_dark'));
    }
  },

  getShareUrl() {
    return window.location.origin + window.location.pathname;
  },

  getShareText() {
    const texts = {
      fr: 'Rejoins-moi sur Align ! Organise tes groupes sans le bordel 🚀',
      en: 'Join me on Align! Organize your groups without the mess 🚀',
      es: '¡Únete a mí en Align! Organiza tus grupos sin el desorden 🚀',
      de: 'Komm zu Align! Organisiere deine Gruppen ohne Chaos 🚀'
    };
    return texts[this.lang] || texts.fr;
  },

  shareWhatsApp() {
    const url = encodeURIComponent(this.getShareUrl());
    const text = encodeURIComponent(this.getShareText());
    window.open(`https://wa.me/?text=${text}%20${url}`, '_blank');
  },

  shareFacebook() {
    const url = encodeURIComponent(this.getShareUrl());
    window.open(`https://www.facebook.com/sharer/sharer.php?u=${url}`, '_blank');
  },

  shareInstagram() {
    // Instagram doesn't support direct web share of links easily → copy link
    const url = this.getShareUrl();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(() => {
        if (typeof toast === 'function') toast(this.t('toast_share_copied') + ' (Instagram)');
      });
    } else {
      prompt('Copie ce lien pour Instagram :', url);
    }
  },

  init() {
    this.applyLanguage();
    this.applyTheme();

    // Language buttons
    document.querySelectorAll('.lang-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.lang === this.lang);
      btn.onclick = () => this.setLanguage(btn.dataset.lang);
    });

    // Theme buttons
    document.querySelectorAll('.theme-btn').forEach(btn => {
      btn.onclick = () => this.setTheme(btn.dataset.theme);
    });

    // Share buttons
    const wa = document.getElementById('btn-share-whatsapp');
    const fb = document.getElementById('btn-share-facebook');
    const ig = document.getElementById('btn-share-instagram');
    if (wa) wa.onclick = () => this.shareWhatsApp();
    if (fb) fb.onclick = () => this.shareFacebook();
    if (ig) ig.onclick = () => this.shareInstagram();

    // Settings navigation
    const btnSettings = document.getElementById('btn-settings');
    const btnBack = document.getElementById('btn-back-settings');
    if (btnSettings) {
      btnSettings.onclick = () => {
        if (typeof show === 'function') show('screen-settings');
      };
    }
    if (btnBack) {
      btnBack.onclick = () => {
        if (typeof show === 'function') show('screen-home');
      };
    }

    // Déconnexion
    const btnLogout = document.getElementById('btn-logout');
    if (btnLogout) {
      btnLogout.onclick = async () => {
        try {
          if (typeof logoutApi === 'function') await logoutApi();
          else if (typeof setToken === 'function') setToken(null);
        } catch (e) {}
        if (typeof toast === 'function') toast(this.t('toast_logout'));
        if (typeof show === 'function') show('screen-login');
      };
    }

    // APK si configuré, sinon guide installation PWA
    const btnApk = document.getElementById('btn-download-apk');
    if (btnApk) {
      btnApk.onclick = () => {
        const url = window.ALIGN_APK_URL || '';
        if (url) {
          if (typeof toast === 'function') toast(this.t('toast_apk'));
          window.open(url, '_blank');
          return;
        }
        if (typeof installAlignPWA === 'function') {
          installAlignPWA();
        } else if (typeof toast === 'function') {
          toast('Utilise le bouton « Installer Align » plus haut');
        }
      };
    }

    // Notifications push
    const btnNotifs = document.getElementById('btn-enable-notifs');
    if (btnNotifs) {
      btnNotifs.onclick = async () => {
        if (typeof initAlignNotifications === 'function') {
          await initAlignNotifications();
        } else if (typeof toast === 'function') {
          toast('Module notifications non chargé');
        }
      };
    }

    // Test notification (locale + serveur)
    const btnTestNotifs = document.getElementById('btn-test-notifs');
    if (btnTestNotifs) {
      btnTestNotifs.onclick = async () => {
        if (typeof testAlignNotification === 'function') {
          await testAlignNotification();
        } else if (typeof toast === 'function') {
          toast('Module notifications non chargé');
        }
      };
    }

    // Installer PWA
    const btnPwa = document.getElementById('btn-install-pwa');
    if (btnPwa) {
      btnPwa.onclick = async () => {
        if (typeof installAlignPWA === 'function') {
          await installAlignPWA();
        }
      };
    }
  }
};

// Init when DOM ready (app.js also listens to DOMContentLoaded)
document.addEventListener('DOMContentLoaded', () => {
  Settings.init();
});


// ========== PARAMÈTRES : confidentialité, connexion et messages, barre « messages en attente » ==========
(function () {
  function $(id) { return document.getElementById(id); }
  function say(t) { if (typeof toast === 'function') toast(t); }

  // --- Confidentialité : qui peut répondre à mes statuts
  async function loadPrivacy() {
    if (typeof getPrivacyApi !== 'function' || !state.user || !getToken()) return;
    try {
      const d = await getPrivacyApi();
      const v = d && d.status_reply;
      const r = document.querySelector('#privacy-reply input[value="' + v + '"]');
      if (r) r.checked = true;
    } catch (e) { /* hors ligne : on garde l'affichage actuel */ }
  }
  function bindPrivacy() {
    const box = $('privacy-reply');
    if (!box || box._bound) return;
    box._bound = true;
    box.addEventListener('change', async (e) => {
      const v = e.target && e.target.value;
      if (!v) return;
      try {
        await setPrivacyApi({ status_reply: v });
        const ok = $('privacy-saved');
        if (ok) { ok.hidden = false; setTimeout(() => { ok.hidden = true; }, 2000); }
      } catch (err) {
        say('Connexion instable : réglage non enregistré, réessaie');
        loadPrivacy();
      }
    });
  }

  // --- Connexion et messages
  function renderConn() {
    const c = AlignOutbox.counts();
    const online = navigator.onLine !== false;
    if ($('conn-status')) $('conn-status').textContent = online ? '🟢 En ligne' : '🔴 Hors connexion';
    if ($('conn-pending')) $('conn-pending').textContent = String(c.pending);
    if ($('conn-failed')) $('conn-failed').textContent = String(c.failed);
    const clr = $('btn-conn-clearfailed');
    if (clr) clr.hidden = c.failed === 0;
    // Barre en haut des conversations
    let bar = $('al-outbox-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'al-outbox-bar';
      bar.innerHTML = '<span id="al-outbox-txt"></span><button type="button" id="al-outbox-retry">Réessayer</button>';
      document.body.appendChild(bar);
      $('al-outbox-retry').onclick = () => AlignOutbox.retryAllNow();
    }
    const chatOpen = ['screen-private-chat', 'screen-space'].some(id => {
      const el = $(id); return el && el.classList.contains('active');
    });
    if (c.pending > 0 && chatOpen) {
      $('al-outbox-txt').textContent = (online ? 'Envoi en cours' : 'Connexion instable') + ' — ' + c.pending + ' message' + (c.pending > 1 ? 's' : '') + ' en attente';
      bar.classList.add('show');
    } else {
      bar.classList.remove('show');
    }
  }
  function bindConn() {
    const r = $('btn-conn-retry');
    if (r) r.onclick = () => { AlignOutbox.retryAllNow(); say('Nouvelle tentative…'); setTimeout(renderConn, 800); };
    const c = $('btn-conn-clearfailed');
    if (c) c.onclick = () => { AlignOutbox.clearFailed(); renderConn(); say('Messages non envoyés supprimés'); };
  }

  // --- Boutons Accepter / Refuser / Bloquer d'une demande de message
  function bindRequestButtons() {
    const a = $('btn-req-accept'), d = $('btn-req-decline'), b = $('btn-req-block');
    if (a) a.onclick = () => answerPrivateRequest(true);
    if (d) d.onclick = () => answerPrivateRequest(false);
    if (b) b.onclick = async () => {
      if (typeof toggleBlockConversation === 'function') {
        await toggleBlockConversation();
        const chat = state.privateChats[state.currentPrivateCode];
        if (chat && chat.blockedByMe) { delete state.privateChats[state.currentPrivateCode]; save(); closePrivateChat(); show('screen-messages'); renderPrivateList(); }
      }
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindPrivacy(); bindConn(); bindRequestButtons();
    AlignOutbox.onChange(renderConn);
    window.addEventListener('online', renderConn);
    window.addEventListener('offline', renderConn);
    setInterval(renderConn, 3000);
    renderConn();
    // Ouverture de l'écran Paramètres : on recharge le réglage depuis le serveur
    const back = $('screen-settings');
    if (back && window.MutationObserver) {
      new MutationObserver(() => { if (back.classList.contains('active')) { loadPrivacy(); renderConn(); } })
        .observe(back, { attributes: true, attributeFilter: ['class'] });
    }
  });
})();
