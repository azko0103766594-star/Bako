/* private.js – Messages privés par code + synchronisation API */

/** Synchronise les chats privés depuis le serveur (source de vérité multi-appareils) */
async function syncPrivateChatsFromServer() {
  if (typeof listPrivateChatsApi !== 'function') return;
  if (!state.user || !state.user.id) return;
  try {
    const data = await listPrivateChatsApi();
    const rows = data.chats || [];
    const next = {};

    rows.forEach((row) => {
      const code = String(row.code || '');
      if (!code) return;
      // Ignorer les anciens codes perso à 6 chiffres (bug historique)
      if (/^\d{6}$/.test(code)) return;

      const prev = state.privateChats[code] || {};
      const otherId = row.other_id || row.otherId || prev.otherId || null;
      const otherName =
        row.other_firstname ||
        row.other_username ||
        row.other_name ||
        prev.otherName ||
        'Ami';
      const otherAvatar = row.other_avatar || row.otherAvatar || prev.otherAvatar || null;
      const otherCode = row.other_personal_code || prev.otherCode || null;

      next[code] = {
        otherName,
        otherId: otherId ? String(otherId) : null,
        otherCode,
        otherAvatar,
        messages: prev.messages || [],
        unread: prev.unread || 0,
        online: !!row.online,
        lastSeenAt: row.last_seen_ago != null ? Date.now() - row.last_seen_ago * 1000 : null,
        blockedByMe: !!row.blocked_by_me,
        pinned: !!(row.pinned || prev.pinned),
        archived: !!(row.archived || prev.archived),
        updatedAt: (row.updated_at ? row.updated_at * 1000 : null) || prev.updatedAt || Date.now()
      };
    });

    // Dédupliquer côté client aussi : 1 conversation max par otherId
    const byOther = {};
    Object.keys(next).forEach((code) => {
      const c = next[code];
      const oid = c.otherId || code;
      const prev = byOther[oid];
      if (!prev || (c.updatedAt || 0) >= (prev.chat.updatedAt || 0)) {
        byOther[oid] = { code, chat: c };
      }
    });
    const deduped = {};
    Object.keys(byOther).forEach((oid) => {
      const { code, chat } = byOther[oid];
      deduped[code] = chat;
    });

    state.privateChats = deduped;
    if (typeof save === 'function') save();
    if (typeof renderPrivateList === 'function') renderPrivateList();
  } catch (err) {
    console.warn('syncPrivateChatsFromServer', err);
  }
}


// ========== PRIVATE CHAT (par code) ==========

/** Compare author_id de façon robuste (string / number / undefined) */
function isMyMessage(authorId) {
  if (!state.user) return false;
  const myId = state.user.id != null ? String(state.user.id) : '';
  if (!myId || authorId == null || authorId === '') return false;
  return String(authorId) === myId;
}

function renderPrivateList() {
  const myCodeEl = document.getElementById('my-personal-code');
  if (myCodeEl && state.user) {
    myCodeEl.textContent = state.user.personalCode || '------';
  }

  const list = document.getElementById('private-list');
  const empty = document.getElementById('empty-private');
  if (!list || !empty) return;
  list.innerHTML = '';

  const searchQ = ((document.getElementById('private-search') || {}).value || '').trim().toLowerCase();
  const filter = state.privateFilter || 'all';

  let keys = Object.keys(state.privateChats || {});

  // Filter archived / pinned
  keys = keys.filter(pCode => {
    const chat = state.privateChats[pCode];
    if (filter === 'archived') return !!chat.archived;
    if (filter === 'pinned') return !!chat.pinned && !chat.archived;
    return !chat.archived; // "all" = non-archived
  });

  // Search
  if (searchQ) {
    keys = keys.filter(pCode => {
      const chat = state.privateChats[pCode];
      const name = (chat.otherName || '').toLowerCase();
      const code = pCode.toLowerCase();
      const last = (chat.messages && chat.messages.length)
        ? (chat.messages[chat.messages.length - 1].text || '').toLowerCase()
        : '';
      return name.includes(searchQ) || code.includes(searchQ) || last.includes(searchQ);
    });
  }

  if (!keys.length) {
    empty.style.display = 'block';
    empty.innerHTML = filter === 'archived'
      ? '<p>Aucune conversation archivée.</p>'
      : filter === 'pinned'
        ? '<p>Aucune conversation épinglée.</p>'
        : '<p>Aucun message privé.</p><p>Entre le code d\'un ami pour démarrer.</p>';
    return;
  }
  empty.style.display = 'none';

  // Sort: pinned first, then by updatedAt
  keys.sort((a, b) => {
    const ca = state.privateChats[a];
    const cb = state.privateChats[b];
    if (ca.pinned && !cb.pinned) return -1;
    if (!ca.pinned && cb.pinned) return 1;
    return (cb.updatedAt || 0) - (ca.updatedAt || 0);
  });

  keys.forEach(pCode => {
    const chat = state.privateChats[pCode];
    const lastMsg = chat.messages && chat.messages.length ? chat.messages[chat.messages.length - 1] : null;
    let lastText = 'Aucun message';
    if (lastMsg) {
      if (lastMsg.type === 'image') lastText = '📷 Image';
      else if (lastMsg.type === 'video') lastText = '🎥 Vidéo';
      else if (lastMsg.type === 'audio') lastText = '🎤 Vocal';
      else lastText = escapeHtml((lastMsg.text || '').substring(0, 28));
    }
    const timeStr = lastMsg && lastMsg.time ? formatTime(lastMsg.time) : '';
    const avUrl = chat.otherAvatar ? safeUrl(chat.otherAvatar) : '';
    const avHtml = avUrl
      ? '<img src="' + avUrl + '" alt="">'
      : escapeHtml(initial(chat.otherName || 'A'));
    const onlineHtml = chat.online ? '<span class="online-indicator" title="En ligne"></span>' : '';
    const unread = chat.unread || 0;
    const badgeHtml = unread > 0 ? '<span class="unread-badge">' + (unread > 99 ? '99+' : unread) + '</span>' : '';
    const pinIcon = chat.pinned ? '<span class="pin-icon">📌</span>' : '';

    const d = document.createElement('div');
    d.className = 'private-card' + (chat.pinned ? ' pinned' : '');
    d.innerHTML =
      '<div class="space-icon">' + avHtml + onlineHtml + '</div>' +
      '<div class="info">' +
        '<h3>' + pinIcon + escapeHtml(chat.otherName || 'Ami') + (chat.online ? ' <span class="online-dot"></span>' : '') + '</h3>' +
        '<p class="last-msg">' + lastText + '</p>' +
        '<p class="meta">' + escapeHtml((timeStr ? timeStr + ' · ' : '') + (chat.otherCode ? 'Code ' + chat.otherCode : '')) + '</p>' +
      '</div>' + badgeHtml;
    d.onclick = () => openPrivateChat(pCode);
    list.appendChild(d);
  });
}

function startPrivateChat() {
  const input = document.getElementById('private-code-input');
  const friendCode = (input.value || '').trim();

  if (friendCode.length !== 6 || !/^\d{6}$/.test(friendCode)) {
    toast('Entre un code à 6 chiffres');
    return;
  }

  if (state.user && friendCode === state.user.personalCode) {
    toast('C\'est ton propre code');
    return;
  }

  // Le serveur renvoie un code UNIQUE pour la paire (pas le code perso à 6 chiffres)
  startPrivateChatApi(friendCode)
    .then(data => {
      const chatCode = (data && data.code) ? String(data.code) : '';
      if (!chatCode) {
        toast('Code de chat manquant');
        return;
      }

      if (!state.privateChats[chatCode]) {
        state.privateChats[chatCode] = {
          otherName: data.otherName || 'Ami',
          otherCode: friendCode, // code perso de l\'ami (affichage seulement)
          otherId: data.otherId || null,
          otherAvatar: data.otherAvatar || null,
          messages: [],
          unread: 0,
          online: false,
          pinned: false,
          archived: false,
          updatedAt: Date.now()
        };
      } else {
        state.privateChats[chatCode].otherName = data.otherName || state.privateChats[chatCode].otherName;
        state.privateChats[chatCode].otherAvatar = data.otherAvatar || state.privateChats[chatCode].otherAvatar;
        state.privateChats[chatCode].otherCode = friendCode;
        if (data.otherId) state.privateChats[chatCode].otherId = data.otherId;
      }
      save();

      input.value = '';
      openPrivateChat(chatCode);
    })
    .catch(err => {
      console.error(err);
      toast(err.message || 'Impossible de démarrer le chat');
    });
}

function openPrivateChat(pCode) {
  state.currentPrivateCode = pCode;

  if (!state.privateChats[pCode]) {
    state.privateChats[pCode] = {
      otherName: 'Ami',
      otherCode: pCode,
      otherAvatar: null,
      messages: [],
      unread: 0,
      online: false,
      pinned: false,
      archived: false,
      updatedAt: Date.now()
    };
  }

  // Mark as read
  state.privateChats[pCode].unread = 0;
  save();

  const chat = state.privateChats[pCode];
  document.getElementById('private-chat-name').textContent = chat.otherName || 'Chat privé';
  const displayCode = chat.otherCode || pCode;
  document.getElementById('private-chat-code').textContent =
    (/^\d{6}$/.test(String(displayCode)) ? 'Code ami : ' : 'Chat : ') + displayCode;

  updatePrivateHeader(chat);
  updatePrivateBlockUi(chat);

  // Charger les messages depuis le serveur + démarrer le polling
  loadPrivateMessages(pCode);
  startPrivatePolling(pCode);

  renderPrivateMessages(true);
  show('screen-private-chat');
}

function renderPrivateMessages(forceBottom) {
  const area = document.getElementById('private-messages-area');
  if (!area) return;
  // On ne ramène en bas que si on y était déjà (ou à l'ouverture / à l'envoi) : permet de relire l'historique
  const wasNearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 150;
  area.innerHTML = '';

  const chat = state.privateChats[state.currentPrivateCode];
  if (!chat || !chat.messages || !chat.messages.length) {
    area.innerHTML = '<div class="empty"><p>Aucun message.<br>Dis bonjour !</p></div>';
    return;
  }

  // Show only non-deleted-for-me messages
  const visible = chat.messages.filter(m => !m.deletedForMe);

  if (!visible.length) {
    area.innerHTML = '<div class="empty"><p>Aucun message.<br>Dis bonjour !</p></div>';
    return;
  }

  visible.forEach(m => {
    const row = document.createElement('div');
    row.className = 'msg-row ' + (m.mine ? 'mine' : 'other');
    row.dataset.msgId = m.id;

    const avSrc = m.mine
      ? (state.user && state.user.avatar ? state.user.avatar : defaultAvatar(state.user ? state.user.firstname : 'U'))
      : (chat.otherAvatar || defaultAvatar(chat.otherName || 'A'));

    const av = document.createElement('img');
    av.className = 'msg-avatar';
    av.src = avSrc;
    av.alt = '';
    av.style.cursor = 'pointer';
    av.onclick = (e) => { e.stopPropagation(); openLightbox(avSrc); };

    const bubble = document.createElement('div');
    bubble.className = 'msg ' + (m.mine ? 'mine' : 'other');
    let pinBadge = m.pinned ? '<div class="msg-pinned-badge">📌 Épinglé</div>' : '';
    bubble.innerHTML = pinBadge + buildMsgHtml(m, { privateTicks: true });

    bubble.querySelectorAll('img.media-img').forEach(img => {
      img.style.cursor = 'pointer';
      img.onclick = (e) => { e.stopPropagation(); openLightbox(img.src); };
    });

    row.appendChild(av);
    row.appendChild(bubble);

    // Long press / click to open actions
    let pressTimer = null;
    row.addEventListener('touchstart', e => {
      pressTimer = setTimeout(() => openMsgActions(m.id), 500);
    }, { passive: true });
    row.addEventListener('touchend', () => clearTimeout(pressTimer));
    row.addEventListener('touchmove', () => clearTimeout(pressTimer));
    row.addEventListener('contextmenu', e => {
      e.preventDefault();
      openMsgActions(m.id);
    });
    row.addEventListener('dblclick', () => openMsgActions(m.id));

    area.appendChild(row);
  });

  bindMediaSources(area, visible);
  if (typeof bindMediaDownload === 'function') bindMediaDownload(area);
  if (forceBottom || wasNearBottom) area.scrollTop = area.scrollHeight;
}

async function sendPrivateMsg() {
  const input = document.getElementById('private-message-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text || !state.currentPrivateCode) return;

  const pCode = state.currentPrivateCode;

  if (!state.privateChats[pCode]) {
    state.privateChats[pCode] = {
      otherName: 'Ami',
      messages: [],
      unread: 0,
      online: false,
      updatedAt: Date.now()
    };
  }

  const chat = state.privateChats[pCode];

  if (chat.blockedByMe) {
    toast('Tu as bloqué ce contact. Débloque-le pour lui écrire.');
    return;
  }

  // Optimistic UI (affiche tout de suite)
  const tempMsg = {
    id: uid(),
    author: state.user.firstname,
    text,
    mine: true,
    type: 'text',
    time: Date.now(),
    avatar: state.user.avatar || ''
  };
  chat.messages.push(tempMsg);
  chat.updatedAt = Date.now();
  save();
  clearChatInput(input);
  renderPrivateMessages(true);

  // Envoi réel au serveur
  try {
    await sendPrivateMessageApi(pCode, {
      text,
      type: 'text'
    });
  } catch (err) {
    console.error(err);
    toast(err.message || 'Erreur d\'envoi du message');
  }
}

// ========== SYNCHRONISATION API + POLLING ==========

async function loadPrivateMessages(pCode) {
  try {
    const data = await getPrivateMessagesApi(pCode);

    if (!state.privateChats[pCode]) {
      state.privateChats[pCode] = {
        otherName: 'Ami',
        otherCode: pCode,
        otherAvatar: null,
        messages: [],
        unread: 0,
        online: false,
        pinned: false,
        archived: false,
        updatedAt: Date.now()
      };
    }

    const chat = state.privateChats[pCode];
    const prevIds = new Set((chat.messages || []).map(m => String(m.id)));

    // Conversion format API → format local
    const prevLen = (chat.messages || []).length;
    const prevLastId = prevLen ? String(chat.messages[prevLen - 1].id) : '';
    // Flags locaux (supprimé pour moi, épinglé) : à conserver, le serveur ne les renvoie pas
    const localFlags = new Map((chat.messages || []).map(m => [String(m.id), m]));
    const prevReadCount = (chat.messages || []).filter(m => m.mine && m.readAt).length;

    chat.messages = (data.messages || []).map(m => ({
      deletedForMe: !!(localFlags.get(String(m.id)) || {}).deletedForMe,
      pinned: !!(localFlags.get(String(m.id)) || {}).pinned,
      id: m.id,
      author: m.author_name || '',
      authorId: m.author_id || null,
      text: m.content || '',
      mine: isMyMessage(m.author_id),
      type: m.type || 'text',
      media: m.media_url || null,
      duration: m.duration || 0,
      time: (m.created_at || Date.now() / 1000) * 1000,
      avatar: m.author_avatar || '',
      readAt: m.read_at || null
    }));

    // Statut de l'autre (en ligne / dernière connexion) + blocage
    if (data.other) {
      chat.online = !!data.other.online;
      chat.lastSeenAt = data.other.lastSeenAgo != null ? Date.now() - data.other.lastSeenAgo * 1000 : null;
      chat.blockedByMe = !!data.other.blockedByMe;
      if (state.currentPrivateCode === pCode) {
        updatePrivateHeader(chat);
        updatePrivateBlockUi(chat);
      }
    }

    // L'autre a ouvert la conversation (app visible) → ses messages passent à « vu » pour l'expéditeur
    if (state.currentPrivateCode === pCode && !document.hidden &&
        chat.messages.some(m => !m.mine && !m.readAt) && typeof markPrivateReadApi === 'function') {
      markPrivateReadApi(pCode).catch(() => {});
    }

    // Notif si app en fond OU conversation pas ouverte
    const shouldNotify =
      prevIds.size &&
      typeof showAlignNotification === 'function' &&
      (document.hidden || state.currentPrivateCode !== pCode);
    if (shouldNotify) {
      chat.messages.forEach(m => {
        if (!m.mine && !prevIds.has(String(m.id))) {
          let body = m.text || '';
          if (m.type === 'image') body = '📷 Image';
          else if (m.type === 'video') body = '🎥 Vidéo';
          else if (m.type === 'audio') body = '🎤 Vocal';
          showAlignNotification(m.author || chat.otherName || 'Message', body || 'Nouveau message');
        }
      });
    }

    const newLen = chat.messages.length;
    const newLastId = newLen ? String(chat.messages[newLen - 1].id) : '';
    const newReadCount = chat.messages.filter(m => m.mine && m.readAt).length;
    const changed = newLen !== prevLen || newLastId !== prevLastId || newReadCount !== prevReadCount;

    chat.updatedAt = Date.now();
    save();

    // On ne redessine la conversation que s'il y a du nouveau
    if (changed && state.currentPrivateCode === pCode) {
      renderPrivateMessages();
    }
    return changed;
  } catch (err) {
    console.error('loadPrivateMessages', err);
    return false;
  }
}

let privatePollTimer = null;
let privatePollDelay = 2500;

function startPrivatePolling(pCode) {
  stopPrivatePolling();
  privatePollDelay = 2500;

  const tick = async () => {
    privatePollTimer = null;
    const screen = document.getElementById('screen-private-chat');
    // Chat quitté (peu importe comment) : on arrête, plus aucune requête
    if (state.currentPrivateCode !== pCode || !screen || !screen.classList.contains('active')) return;

    const changed = await loadPrivateMessages(pCode);
    // Rapide quand ça bouge (2,5 s), de plus en plus lent quand c'est calme (jusqu'à 8 s) : moins de requêtes
    privatePollDelay = changed ? 2500 : Math.min(Math.round(privatePollDelay * 1.4), 8000);
    if (state.currentPrivateCode === pCode) privatePollTimer = setTimeout(tick, privatePollDelay);
  };

  privatePollTimer = setTimeout(tick, privatePollDelay);
}

function stopPrivatePolling() {
  if (privatePollTimer) {
    clearTimeout(privatePollTimer);
    privatePollTimer = null;
  }
}

// À appeler quand on quitte le chat privé
function closePrivateChat() {
  stopPrivatePolling();
  state.currentPrivateCode = null;
  show('screen-private'); // adapte le nom de ton écran liste si besoin
}


// ========== STATUT EN LIGNE + BLOCAGE (affichage) ==========

/** « il y a 8 min » : on compte les minutes, puis les heures, puis les jours */
function formatAgoFr(ms) {
  const min = Math.max(1, Math.floor(ms / 60000));
  if (min < 60) return 'il y a ' + min + ' min';
  const h = Math.floor(min / 60);
  if (h < 24) return 'il y a ' + h + ' h';
  return 'il y a ' + Math.floor(h / 24) + ' j';
}

function privateStatusText(chat) {
  if (!chat || chat.blockedByMe) return '';
  if (chat.online) return 'En ligne';
  if (!chat.lastSeenAt) return '';
  return 'En ligne ' + formatAgoFr(Date.now() - chat.lastSeenAt);
}

/** En-tête du chat : point vert (comme Facebook) + texte */
function updatePrivateHeader(chat) {
  if (!chat) return;
  const dot = document.getElementById('private-online-dot');
  if (dot) dot.style.display = (chat.online && !chat.blockedByMe) ? 'inline-block' : 'none';
  const st = document.getElementById('private-status');
  if (st) {
    st.textContent = privateStatusText(chat);
    st.classList.toggle('online', !!chat.online && !chat.blockedByMe);
  }
}

/** Contact bloqué : plus de zone d'écriture ni d'appels, bandeau « Débloquer » */
function updatePrivateBlockUi(chat) {
  const blocked = !!(chat && chat.blockedByMe);
  const banner = document.getElementById('private-block-banner');
  const row = document.getElementById('private-input-row');
  const rec = document.getElementById('record-bar-private');
  if (banner) banner.style.display = blocked ? 'flex' : 'none';
  if (row) row.style.display = blocked ? 'none' : '';
  if (blocked && rec) rec.style.display = 'none';
  ['btn-call-audio-private', 'btn-call-video-private'].forEach((id) => {
    const b = document.getElementById(id);
    if (b) b.style.display = blocked ? 'none' : '';
  });
}

// Les minutes se recomptent toutes seules (sans appeler le serveur)
setInterval(() => {
  const code = state.currentPrivateCode;
  if (code && state.privateChats[code]) updatePrivateHeader(state.privateChats[code]);
}, 15000);

// ========== PRÉSENCE : « en ligne » tant que l'app est ouverte et visible ==========
function presenceTick() {
  if (!state.user || !getToken() || document.hidden) return;
  const list = document.getElementById('screen-messages');
  if (list && list.classList.contains('active')) {
    syncPrivateChatsFromServer(); // rafraîchit aussi les points verts de la liste
  } else if (typeof presenceHeartbeatApi === 'function') {
    presenceHeartbeatApi().catch(() => {});
  }
}
setInterval(presenceTick, 30000);

document.addEventListener('visibilitychange', () => {
  if (!state.user || !getToken()) return;
  if (document.hidden) {
    if (typeof presenceOfflineApi === 'function') presenceOfflineApi(); // app en arrière-plan = hors ligne
  } else {
    presenceTick();
    if (state.currentPrivateCode) loadPrivateMessages(state.currentPrivateCode); // et marque les messages comme vus
  }
});
window.addEventListener('pagehide', () => {
  if (state.user && typeof presenceOfflineApi === 'function') presenceOfflineApi();
});
