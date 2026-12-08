/* Align – aide à l'installation (PWA)
 * Fichier AJOUTÉ : ne modifie aucun autre script.
 * - Capte l'invite d'installation du navigateur quand elle existe
 * - Détecte les navigateurs qui ne peuvent pas installer (Instagram, TikTok, Snapchat, Facebook…)
 * - Affiche un guide adapté (Android / iPhone / Samsung / Firefox / ordinateur)
 * - Remplace window.installAlignPWA (appelée par le bouton « Installer Align » des Paramètres)
 */
(function () {
  'use strict';
  if (window.__alignInstallLoaded) return;
  window.__alignInstallLoaded = true;

  var KEY = 'align_install_state';
  var SNOOZE_MS = 7 * 24 * 3600 * 1000;
  var ua = navigator.userAgent || '';

  var isIOS = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isAndroid = /Android/i.test(ua);
  var inApp = /FBAN|FBAV|FB_IAB|Instagram|Snapchat|musical_ly|BytedanceWebview|TikTok|Line\/|LinkedInApp|Twitter|MicroMessenger|Messenger|GSA\//i.test(ua) ||
    (isAndroid && /; wv\)/.test(ua));
  var isSamsung = /SamsungBrowser/i.test(ua);
  var isFirefox = /Firefox|FxiOS/i.test(ua);
  var isIOSSafari = isIOS && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua) && !inApp;

  function standalone() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true;
    } catch (e) { return false; }
  }

  try { if (standalone()) document.documentElement.classList.add('al-standalone'); } catch (e) {}

  function say(msg) {
    if (typeof window.toast === 'function') window.toast(msg);
  }

  /* ---------- Invite native d'installation (Chrome / Edge / Android) ---------- */
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    window.alignInstallPrompt = e;
    var cbEl = document.getElementById('al-cb');
    if (cbEl && cbEl.parentNode) cbEl.parentNode.removeChild(cbEl);
  });
  window.addEventListener('appinstalled', function () {
    deferred = null;
    window.alignInstallPrompt = null;
    try { localStorage.setItem(KEY, JSON.stringify({ installed: true })); } catch (e) {}
    removeBanner();
    closeGuide();
    say('Align installé ✅');
    gateDone();
  });

  /* ---------- Enregistrement du service worker (filet de sécurité) ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.getRegistration('/').then(function (reg) {
        if (!reg) return navigator.serviceWorker.register('/sw.js', { scope: '/' });
      }).catch(function () {});
    });
  }

  /* ---------- Styles ---------- */
  var css = document.createElement('style');
  css.textContent =
    '#al-ib,#al-cb{position:fixed;left:10px;right:10px;top:calc(env(safe-area-inset-top,0px) + 10px);z-index:99998;' +
    'display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:16px;background:#1b1b22;color:#fff;' +
    'border:1px solid rgba(124,92,252,.55);box-shadow:0 8px 28px rgba(0,0,0,.45);font-family:Inter,system-ui,sans-serif}' +
    '#al-ib .al-ib-ico,#al-cb .al-ib-ico{font-size:1.5rem}' +
    '#al-ib .al-ib-txt,#al-cb .al-ib-txt{flex:1;min-width:0;line-height:1.25}' +
    '#al-ib .al-ib-txt b,#al-cb .al-ib-txt b{display:block;font-size:.92rem}' +
    '#al-ib .al-ib-txt small,#al-cb .al-ib-txt small{display:block;color:#a1a1aa;font-size:.74rem}' +
    '#al-ib button,#al-cb button{font:inherit;border:0;cursor:pointer}' +
    '#al-ib .al-ib-go,#al-cb .al-ib-go{background:#7C5CFC;color:#fff;font-weight:600;font-size:.82rem;padding:9px 13px;border-radius:12px}' +
    '#al-ib .al-ib-x,#al-cb .al-ib-x{background:transparent;color:#a1a1aa;font-size:1.05rem;padding:6px}' +
    '#al-ig{position:fixed;top:0;left:0;right:0;bottom:0;z-index:99999;background:rgba(0,0,0,.62);display:flex;align-items:flex-end;justify-content:center;' +
    'font-family:Inter,system-ui,sans-serif}' +
    '#al-ig .al-ig-card{width:100%;max-width:460px;max-height:86vh;overflow:auto;background:#17171d;color:#fff;' +
    'border-radius:20px 20px 0 0;padding:20px 18px calc(env(safe-area-inset-bottom,0px) + 18px);border-top:1px solid rgba(124,92,252,.5)}' +
    '#al-ig h3{margin:0 0 12px;font-size:1.05rem}' +
    '#al-ig ol{margin:0 0 12px;padding-left:20px;font-size:.9rem;line-height:1.5;color:#e4e4e7}' +
    '#al-ig li{margin-bottom:6px}' +
    '#al-ig p{margin:0 0 12px;font-size:.78rem;color:#a1a1aa;line-height:1.45}' +
    '#al-ig .al-ig-row{display:flex;gap:8px;flex-wrap:wrap}' +
    '#al-ig button{font:inherit;border:0;cursor:pointer;border-radius:12px;padding:11px 14px;font-weight:600;font-size:.86rem}' +
    '#al-ig .al-ig-main{background:#7C5CFC;color:#fff;flex:1}' +
    '#al-ig .al-ig-sec{background:#27272f;color:#fff}' +
    '#al-gt{position:fixed;top:0;left:0;right:0;bottom:0;z-index:99990;background:#0f0f12;color:#fff;display:flex;align-items:center;justify-content:center;' +
    'padding:24px;font-family:Inter,system-ui,sans-serif;overflow:auto}' +
    '#al-gt .al-gt-card{width:100%;max-width:420px;text-align:center}' +
    '#al-gt img{width:84px;height:84px;border-radius:20px;margin:0 auto 14px;display:block}' +
    '#al-gt h2{margin:0 0 8px;font-size:1.25rem}' +
    '#al-gt p{margin:0 0 14px;color:#a1a1aa;font-size:.88rem;line-height:1.5}' +
    '#al-gt ol{text-align:left;margin:0 0 14px;padding-left:22px;font-size:.9rem;line-height:1.55;color:#e4e4e7}' +
    '#al-gt button{font:inherit;border:0;cursor:pointer;width:100%;border-radius:14px;padding:14px;font-weight:600;font-size:.95rem;margin-bottom:10px}' +
    '#al-gt .al-gt-main{background:#7C5CFC;color:#fff}' +
    '#al-gt .al-gt-sec{background:#27272f;color:#fff}' +
    '#al-gt .al-gt-skip{background:transparent;color:#a1a1aa;font-weight:500;font-size:.8rem}' +
    'html.al-standalone #btn-install-pwa{display:none!important}';
  document.head.appendChild(css);

  /* ---------- Copier le lien ---------- */
  function copyLink() {
    var url = location.origin + '/';
    function ok() { say('Lien copié ✅ Colle-le dans ton navigateur'); }
    function fallback() {
      try {
        var t = document.createElement('textarea');
        t.value = url; t.style.position = 'fixed'; t.style.opacity = '0';
        document.body.appendChild(t); t.select();
        document.execCommand('copy'); document.body.removeChild(t); ok();
      } catch (e) { say('Copie ce lien : ' + url); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(ok).catch(fallback);
    } else { fallback(); }
  }

  /* ---------- Ouvrir dans Chrome (Android) : lance Chrome, ou le Play Store s'il manque ---------- */
  var isChromeAndroid = isAndroid && !inApp && /Chrome\//.test(ua) &&
    !/SamsungBrowser|EdgA|OPR|OPT|Brave|UCBrowser|MiuiBrowser|Vivaldi|DuckDuckGo|Firefox/i.test(ua);

  function openInChrome() {
    var fallback = encodeURIComponent('https://play.google.com/store/apps/details?id=com.android.chrome');
    var u = 'intent://' + location.host + '/#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=' +
      fallback + ';end';
    try { window.location.href = u; } catch (e) { copyLink(); }
  }

  function chromeButton(cls) {
    if (!isAndroid || isChromeAndroid) return null;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = '🌐 Ouvrir dans Chrome';
    b.onclick = openInChrome;
    return b;
  }

  /* ---------- Contenu du guide selon l'environnement ---------- */
  function guide() {
    if (inApp) {
      return {
        title: 'Ouvre Align dans ton navigateur',
        steps: [
          'Appuie sur le menu ⋯ ou ⋮ (en haut ou en bas de l’écran)',
          'Choisis « Ouvrir dans le navigateur » (Chrome sur Android, Safari sur iPhone)',
          'Reviens sur Align : l’installation sera alors possible'
        ],
        note: 'Les navigateurs intégrés à Instagram, TikTok, Snapchat, Facebook… ne permettent pas d’installer une application.',
        copy: true
      };
    }
    if (isIOS) {
      if (!isIOSSafari) {
        return {
          title: 'Installer Align sur iPhone',
          steps: [
            'Copie le lien avec le bouton ci-dessous',
            'Ouvre Safari et colle le lien',
            'Appuie sur Partager (carré avec une flèche) → « Sur l’écran d’accueil » → Ajouter'
          ],
          note: 'Sur iPhone, l’installation se fait depuis Safari.',
          copy: true
        };
      }
      return {
        title: 'Installer Align sur iPhone',
        steps: [
          'Appuie sur Partager (carré avec une flèche) en bas de Safari',
          'Fais défiler et choisis « Sur l’écran d’accueil »',
          'Appuie sur Ajouter'
        ],
        note: 'Ouvre ensuite Align depuis son icône pour recevoir les notifications.',
        copy: false
      };
    }
    if (isSamsung) {
      return {
        title: 'Installer Align (Samsung Internet)',
        steps: [
          'Appuie sur le menu ≡ en bas à droite',
          'Choisis « Ajouter la page à » → « Écran d’accueil »',
          'Valide'
        ],
        note: 'Tu peux aussi essayer avec Chrome si cette option n’apparaît pas.',
        copy: true
      };
    }
    if (isAndroid && isFirefox) {
      return {
        title: 'Installer Align (Firefox)',
        steps: ['Appuie sur le menu ⋮', 'Choisis « Installer »', 'Valide'],
        note: 'Si l’option manque, ouvre le lien dans Chrome.',
        copy: true
      };
    }
    if (isAndroid) {
      return {
        title: 'Installer Align sur Android',
        steps: [
          'Ouvre le site dans Chrome (pas en navigation privée)',
          'Appuie sur le menu ⋮ en haut à droite',
          'Choisis « Installer l’application » ou « Ajouter à l’écran d’accueil »'
        ],
        note: 'Si tu ne vois pas l’option : recharge la page (tire vers le bas), attends quelques secondes et réessaie.',
        copy: true
      };
    }
    return {
      title: 'Installer Align',
      steps: [
        'Clique sur l’icône d’installation ⊕ à droite de la barre d’adresse',
        'ou menu ⋮ → « Installer Align »'
      ],
      note: 'Firefox sur ordinateur ne propose pas l’installation : utilise Chrome ou Edge.',
      copy: false
    };
  }

  function closeGuide() {
    var g = document.getElementById('al-ig');
    if (g && g.parentNode) g.parentNode.removeChild(g);
  }

  function showGuide() {
    closeGuide();
    var g = guide();
    var wrap = document.createElement('div');
    wrap.id = 'al-ig';
    var card = document.createElement('div');
    card.className = 'al-ig-card';

    var h = document.createElement('h3');
    h.textContent = '📲 ' + g.title;
    card.appendChild(h);

    var ol = document.createElement('ol');
    g.steps.forEach(function (s) {
      var li = document.createElement('li');
      li.textContent = s;
      ol.appendChild(li);
    });
    card.appendChild(ol);

    if (g.note) {
      var p = document.createElement('p');
      p.textContent = g.note;
      card.appendChild(p);
    }

    var row = document.createElement('div');
    row.className = 'al-ig-row';
    var cb = chromeButton('al-ig-main');
    if (cb) row.appendChild(cb);
    if (g.copy) {
      var bc = document.createElement('button');
      bc.type = 'button';
      bc.className = 'al-ig-main';
      bc.textContent = '🔗 Copier le lien';
      bc.onclick = copyLink;
      row.appendChild(bc);
    }
    var bx = document.createElement('button');
    bx.type = 'button';
    bx.className = g.copy ? 'al-ig-sec' : 'al-ig-main';
    bx.textContent = 'Fermer';
    bx.onclick = closeGuide;
    row.appendChild(bx);
    card.appendChild(row);

    wrap.appendChild(card);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeGuide(); });
    document.body.appendChild(wrap);
  }

  /* ---------- Installation ---------- */
  function install() {
    if (standalone()) { say('Align est déjà installé ✅'); return Promise.resolve(true); }
    var p = deferred || window.alignInstallPrompt;
    if (p && typeof p.prompt === 'function') {
      try {
        p.prompt();
        return Promise.resolve(p.userChoice).then(function (choice) {
          deferred = null;
          window.alignInstallPrompt = null;
          if (choice && choice.outcome === 'accepted') { say('Align installé !'); return true; }
          say('Installation annulée');
          return false;
        }, function () {
          deferred = null;
          window.alignInstallPrompt = null;
          showGuide();
          return false;
        });
      } catch (e) {
        deferred = null;
        window.alignInstallPrompt = null;
      }
    }
    showGuide();
    return Promise.resolve(false);
  }
  window.installAlignPWA = install;
  window.alignInstallGuide = showGuide;

  /* ---------- Étape « installation obligatoire » (après l'inscription) ---------- */
  var REQ_KEY = 'align_install_required';
  var isMobile = isIOS || isAndroid;
  var gateNext = null;
  var gateSkipTimer = null;

  function clearReq() { try { localStorage.removeItem(REQ_KEY); } catch (e) {} }

  /* L'installation n'est plus obligatoire : elle est proposée (facultative) sur l'écran de partage */
  function gateNeeded() {
    clearReq();
    return false;
  }

  function closeGate() {
    clearTimeout(gateSkipTimer);
    var g = document.getElementById('al-gt');
    if (g && g.parentNode) g.parentNode.removeChild(g);
  }

  function gateDone() {
    var wasOpen = !!document.getElementById('al-gt');
    clearReq();
    closeGate();
    var n = gateNext;
    gateNext = null;
    if (wasOpen && n) n();
  }

  function openGate(next) {
    gateNext = next || null;
    if (!gateNeeded()) {
      var n0 = gateNext;
      gateNext = null;
      if (n0) n0();
      return;
    }
    closeGate();
    removeBanner();
    removeChromeBar();

    var wrap = document.createElement('div');
    wrap.id = 'al-gt';
    var card = document.createElement('div');
    card.className = 'al-gt-card';

    var img = document.createElement('img');
    img.src = '/icon-192.png';
    img.alt = '';
    card.appendChild(img);

    var h = document.createElement('h2');
    var p = document.createElement('p');
    if (isIOS) {
      h.textContent = 'Ajoute Align à ton écran d’accueil';
      p.textContent = 'Pour utiliser Align, ajoute-le à ton écran d’accueil. Ça prend 10 secondes.';
    } else {
      h.textContent = 'Installe Align pour continuer';
      p.textContent = 'Installe l’application pour accéder à Align et recevoir les notifications.';
    }
    card.appendChild(h);
    card.appendChild(p);

    if (isIOS || inApp) {
      var g = guide();
      var ol = document.createElement('ol');
      g.steps.forEach(function (st) {
        var li = document.createElement('li');
        li.textContent = st;
        ol.appendChild(li);
      });
      card.appendChild(ol);
      var note = document.createElement('p');
      note.textContent = isIOS
        ? 'Ensuite, ouvre Align depuis son icône et reconnecte-toi avec ton pseudo et ton mot de passe.'
        : g.note;
      card.appendChild(note);
      var cb1 = chromeButton('al-gt-main');
      if (cb1) card.appendChild(cb1);
      if (g.copy) {
        var bc = document.createElement('button');
        bc.type = 'button';
        bc.className = 'al-gt-main';
        bc.textContent = '🔗 Copier le lien';
        bc.onclick = copyLink;
        card.appendChild(bc);
      }
    } else {
      var cb2 = chromeButton('al-gt-main');
      if (cb2) card.appendChild(cb2);
      var bi = document.createElement('button');
      bi.type = 'button';
      bi.className = cb2 ? 'al-gt-sec' : 'al-gt-main';
      bi.textContent = '📲 Installer Align';
      bi.onclick = function () {
        install().then(function (ok) { if (ok) gateDone(); });
      };
      card.appendChild(bi);
    }

    /* Échappatoire : seulement sur Android si le navigateur ne propose vraiment pas l'installation */
    if (isAndroid) {
      var sk = document.createElement('button');
      sk.type = 'button';
      sk.className = 'al-gt-skip';
      sk.textContent = 'Continuer sans installer';
      sk.hidden = true;
      sk.onclick = function () { gateDone(); };
      card.appendChild(sk);
      gateSkipTimer = setTimeout(function () {
        if (!(deferred || window.alignInstallPrompt)) sk.hidden = false;
      }, 8000);
    }

    wrap.appendChild(card);
    document.body.appendChild(wrap);
  }
  window.alignInstallGate = openGate;

  /* ---------- Bannière (affichée une fois connecté, relancée au bout de 7 jours) ---------- */
  function removeBanner() {
    var b = document.getElementById('al-ib');
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  function snoozed() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!s) return false;
      if (s.installed) return true;
      return s.until && Date.now() < s.until;
    } catch (e) { return false; }
  }

  function showBanner() {
    if (document.getElementById('al-ib')) return;
    var b = document.createElement('div');
    b.id = 'al-ib';
    b.setAttribute('role', 'dialog');

    var ico = document.createElement('span');
    ico.className = 'al-ib-ico';
    ico.textContent = '📲';

    var txt = document.createElement('div');
    txt.className = 'al-ib-txt';
    var t1 = document.createElement('b');
    t1.textContent = 'Installer Align';
    var t2 = document.createElement('small');
    t2.textContent = inApp ? 'Ouvre le lien dans ton navigateur pour l’installer'
      : (isIOS ? 'Ajoute Align à ton écran d’accueil en un clic'
        : 'Accès rapide depuis l’écran d’accueil + notifications');
    txt.appendChild(t1); txt.appendChild(t2);

    var go = document.createElement('button');
    go.type = 'button';
    go.className = 'al-ib-go';
    go.textContent = inApp ? 'Comment ?' : (isIOS ? 'Ajouter' : 'Installer');
    go.onclick = function () { install(); };

    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'al-ib-x';
    x.setAttribute('aria-label', 'Fermer');
    x.textContent = '✕';
    x.onclick = function () {
      removeBanner();
      try { localStorage.setItem(KEY, JSON.stringify({ until: Date.now() + SNOOZE_MS })); } catch (e) {}
    };

    b.appendChild(ico); b.appendChild(txt); b.appendChild(go); b.appendChild(x);
    document.body.appendChild(b);
  }

  /* ---------- Barre « Ouvre dans Chrome » dès l'ouverture du lien (Android, autre navigateur) ---------- */
  var CB_KEY = 'align_chrome_bar_until';

  function removeChromeBar() {
    var b = document.getElementById('al-cb');
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  function showChromeBar() {
    if (!isAndroid || isChromeAndroid || standalone()) return;
    if (deferred || window.alignInstallPrompt) return;           /* ce navigateur sait déjà installer */
    if (document.getElementById('al-cb') || document.getElementById('al-gt')) return;
    if (onSignupScreen()) return;
    try { if (Date.now() < Number(localStorage.getItem(CB_KEY) || 0)) return; } catch (e) {}

    var b = document.createElement('div');
    b.id = 'al-cb';
    b.setAttribute('role', 'dialog');

    var ico = document.createElement('span');
    ico.className = 'al-ib-ico';
    ico.textContent = '🌐';

    var txt = document.createElement('div');
    txt.className = 'al-ib-txt';
    var t1 = document.createElement('b');
    t1.textContent = 'Ouvre Align dans Chrome';
    var t2 = document.createElement('small');
    t2.textContent = 'Pour pouvoir installer l’application sur ton téléphone';
    txt.appendChild(t1); txt.appendChild(t2);

    var go = document.createElement('button');
    go.type = 'button';
    go.className = 'al-ib-go';
    go.textContent = 'Ouvrir';
    go.onclick = openInChrome;

    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'al-ib-x';
    x.setAttribute('aria-label', 'Fermer');
    x.textContent = '✕';
    x.onclick = function () {
      removeChromeBar();
      try { localStorage.setItem(CB_KEY, String(Date.now() + 24 * 3600 * 1000)); } catch (e) {}
    };

    b.appendChild(ico); b.appendChild(txt); b.appendChild(go); b.appendChild(x);
    document.body.appendChild(b);
  }

  /* Écrans de fin d'inscription (partage / installation / confidentialité) : pas de bannière par-dessus */
  function onSignupScreen() {
    var ids = ['screen-share', 'screen-install', 'screen-privacy'];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && /(^|\s)active(\s|$)/.test(el.className)) return true;
    }
    return false;
  }

  /* Retourne true quand il n'y a plus rien à surveiller */
  function check() {
    if (standalone() || snoozed()) return true;
    if (document.getElementById('al-gt') || document.getElementById('al-cb')) return false;
    if (onSignupScreen()) return false;
    var logged = false;
    try { logged = !!localStorage.getItem('align_token'); } catch (e) {}
    if (!logged) return false;
    showBanner();
    return true;
  }

  function start() {
    var pb = document.getElementById('btn-install-pwa');
    if (pb && isIOS) {
      var spans = pb.getElementsByTagName('span');
      if (spans[1]) spans[1].textContent = 'Ajouter à l’écran d’accueil';
    }
    /* Si la page est rechargée avant d'avoir installé : on remet l'étape obligatoire */
    setTimeout(function () {
      var logged = false, pend = false, sharing = false;
      try {
        logged = !!localStorage.getItem('align_token');
        pend = !!localStorage.getItem('align_pending_code');
        sharing = localStorage.getItem('align_share_pending') === '1';
      } catch (e) {}
      if (logged && !pend && !sharing && gateNeeded() && !document.getElementById('al-gt')) openGate(null);
    }, 1500);
    setTimeout(showChromeBar, 3000);
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (check() || tries > 100) clearInterval(iv);
    }, 3000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
