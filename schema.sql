-- Align Database Schema (PostgreSQL for Render)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  firstname TEXT,
  lastname TEXT,
  username TEXT UNIQUE,
  bio TEXT,
  avatar_url TEXT,
  personal_code TEXT UNIQUE,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  code TEXT UNIQUE NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  avatar_url TEXT,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE TABLE IF NOT EXISTS space_members (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  PRIMARY KEY (space_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  space_id TEXT,
  private_code TEXT,
  author_id TEXT NOT NULL REFERENCES users(id),
  content TEXT,
  type TEXT DEFAULT 'text',
  media_url TEXT,
  duration REAL,
  pinned INTEGER DEFAULT 0,
  deleted_for_all INTEGER DEFAULT 0,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  read_at BIGINT
);

CREATE TABLE IF NOT EXISTS private_chats (
  code TEXT PRIMARY KEY,
  user_a TEXT NOT NULL REFERENCES users(id),
  user_b TEXT NOT NULL REFERENCES users(id),
  other_name TEXT,
  other_avatar TEXT,
  pinned INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE TABLE IF NOT EXISTS decision_options (
  id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  votes INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS decision_votes (
  decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  option_id TEXT NOT NULL REFERENCES decision_options(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (decision_id, user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_messages_space ON messages(space_id);
CREATE INDEX IF NOT EXISTS idx_messages_private ON messages(private_code);
CREATE INDEX IF NOT EXISTS idx_space_members_user ON space_members(user_id);
CREATE INDEX IF NOT EXISTS idx_users_personal_code ON users(personal_code);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ========== CALLS (WebRTC signaling) ==========
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,              -- 'audio' | 'video'
  context TEXT NOT NULL,           -- 'private' | 'space'
  private_code TEXT,
  space_id TEXT,
  caller_id TEXT NOT NULL REFERENCES users(id),
  callee_id TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'ringing', -- ringing | active | ended | rejected
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE TABLE IF NOT EXISTS call_signals (
  id SERIAL PRIMARY KEY,
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  from_user TEXT NOT NULL REFERENCES users(id),
  to_user TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,              -- offer | answer | ice
  payload TEXT NOT NULL,           -- JSON string
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE INDEX IF NOT EXISTS idx_calls_callee ON calls(callee_id, status);
CREATE INDEX IF NOT EXISTS idx_calls_caller ON calls(caller_id, status);
CREATE INDEX IF NOT EXISTS idx_call_signals_to ON call_signals(to_user, id);
CREATE INDEX IF NOT EXISTS idx_call_signals_call ON call_signals(call_id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);


-- Amis : demandes et amitiés
-- status : 'pending' (en attente) ou 'accepted' (amis).
-- Refuser / annuler = suppression de la ligne.
CREATE TABLE IF NOT EXISTS friendships (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair_idx
  ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));
CREATE INDEX IF NOT EXISTS friendships_addressee_idx ON friendships (addressee_id, status);

-- Connexion Facebook : identités externes, états OAuth, demandes de liaison
CREATE TABLE IF NOT EXISTS auth_identities (
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  PRIMARY KEY (provider, provider_user_id),
  UNIQUE (user_id, provider)
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  link_token_hash TEXT,
  link_user_id TEXT,
  expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_link_requests (
  token_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email TEXT,
  target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));

-- Continuer avec Align : pseudo + mot de passe + code de récupération (hachés, jamais en clair)
CREATE TABLE IF NOT EXISTS auth_local (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  fail_count INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users (lower(username));

-- Pays autorisés et nombre maximum de NOUVEAUX comptes par pays
CREATE TABLE IF NOT EXISTS app_limits (
  country TEXT PRIMARY KEY,
  max_users INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_countries (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country TEXT NOT NULL,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE INDEX IF NOT EXISTS idx_user_countries_country ON user_countries (country);

INSERT INTO app_limits (country, max_users) VALUES ('CI', 150), ('ML', 50), ('TG', 50), ('US', 50) ON CONFLICT DO NOTHING;

-- Liste d'attente (pays non ouverts ou complets) : compte créé, fonctionnalités bloquées
CREATE TABLE IF NOT EXISTS waitlist (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country TEXT NOT NULL,
  created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

CREATE INDEX IF NOT EXISTS idx_waitlist_country ON waitlist (country, created_at);


-- ========== STATUTS (24 h) ==========
-- Médias (photos/vidéos) dans Cloudinary ; ici seulement l'URL et l'identifiant public.
-- Dates en secondes (même convention que le reste du schéma). Expire 24 h après la publication.
CREATE TABLE IF NOT EXISTS statuses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('image', 'video', 'text')),
  media_url TEXT,
  media_public_id TEXT,
  content TEXT CHECK (content IS NULL OR char_length(content) <= 1000),
  background_color TEXT,
  text_color TEXT,
  created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  expires_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT + 86400),
  CONSTRAINT statuses_media_required CHECK (type = 'text' OR media_url IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_statuses_user_expires ON statuses (user_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_statuses_expires ON statuses (expires_at);

-- Une seule vue par personne et par statut (contrainte unique)
CREATE TABLE IF NOT EXISTS status_views (
  id TEXT PRIMARY KEY,
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  viewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  CONSTRAINT status_views_unique UNIQUE (status_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS idx_status_views_viewer ON status_views (viewer_id);

-- ========== STATUTS v2 : visibilité, J'aime, quota vidéo ==========
-- (identique à migration-statuts-v2.sql, pour une base neuve)
ALTER TABLE statuses ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'friends';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'statuses_visibility_check') THEN
    ALTER TABLE statuses ADD CONSTRAINT statuses_visibility_check CHECK (visibility IN ('friends', 'public'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_statuses_public_expires ON statuses (expires_at) WHERE visibility = 'public';

CREATE TABLE IF NOT EXISTS status_likes (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  PRIMARY KEY (status_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_status_likes_user ON status_likes (user_id);

CREATE TABLE IF NOT EXISTS status_video_quota (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (user_id, day)
);

-- ========== COMPTE OFFICIEL + ADMINISTRATION ==========
-- Type de compte (informatif) ; le profil public officiel est l'utilisateur d'id « align_official ».
-- Sans effet si la colonne existe déjà (Neon). Aucun doublon : le profil n'est jamais réinséré s'il existe.
ALTER TABLE users ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'user';
UPDATE users SET type = 'official' WHERE id = 'align_official' AND type IS DISTINCT FROM 'official';

-- Accès administrateur : SÉPARÉ de users (aucun droit admin sur le profil public).
-- Le compte (pseudo officiel.align) est créé par le serveur au démarrage à partir de
-- ADMIN_INITIAL_PASSWORD (Render) ; le mot de passe n'est jamais stocké en clair.
CREATE TABLE IF NOT EXISTS admin_accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  fail_count INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_email_idx ON admin_accounts (lower(email));
-- Connexion admin par pseudo (officiel.align) ; un compte créé avant avec l'e-mail est migré par le serveur
ALTER TABLE admin_accounts ADD COLUMN IF NOT EXISTS username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_username_idx ON admin_accounts (lower(username));

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions (admin_id);

-- Align : message de bienvenue automatique (à exécuter dans Neon > SQL Editor)
-- Rejouable sans risque : rien n'est écrasé ni dupliqué.

-- 1) Modèles de messages (le message de bienvenue y est stocké et modifiable)
CREATE TABLE IF NOT EXISTS message_templates (
  key TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  active_since BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

-- 2) Journal anti-doublon : 1 ligne par utilisateur déjà accueilli
CREATE TABLE IF NOT EXISTS welcome_log (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  chat_code TEXT,
  message_id TEXT,
  sent_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);

-- 3) Le message de bienvenue (sans effet s'il existe déjà)
INSERT INTO message_templates (key, content) VALUES ('welcome', $welcome$👋 Bienvenue sur Align !

Nous sommes heureux de t'accueillir dans notre communauté. ❤️

Align est une plateforme conçue pour rapprocher les personnes, faciliter les échanges et permettre à chacun de créer et d'organiser ses groupes.

🚀 Avec Align, tu peux :

- Créer et rejoindre des groupes.
- Échanger en messages privés.
- Partager des moments avec tes proches.
- Passer des appels audio et vidéo.
- Rester connecté avec ta communauté.

Nous te remercions d'avoir choisi Align et de participer à la construction de cette belle aventure.

Ensemble, construisons une nouvelle façon de communiquer.

L'équipe Align 💙$welcome$)
ON CONFLICT (key) DO NOTHING;

-- ===== Notifications : boîte de réception + réglages par catégorie (additif, rejouable) =====
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  type TEXT NOT NULL,
  space_id TEXT,
  status_id TEXT,
  decision_id TEXT,
  body TEXT,
  dedupe_key TEXT NOT NULL,
  created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  read_at BIGINT,
  CONSTRAINT notifications_dedupe UNIQUE (user_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_time ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (user_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at);

-- Pas de ligne = réglages par défaut (tout activé)
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mentions BOOLEAN NOT NULL DEFAULT TRUE,
  decisions BOOLEAN NOT NULL DEFAULT TRUE,
  space_events BOOLEAN NOT NULL DEFAULT TRUE,
  status_likes BOOLEAN NOT NULL DEFAULT TRUE,
  status_new BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
);
-- ===== Messagerie : réponses aux statuts, demandes de message, confidentialité, chargement progressif =====
-- Ajouts uniquement : aucune table ni donnée existante n'est supprimée ou modifiée.
-- Toutes les conversations et tous les utilisateurs existants gardent le comportement actuel
-- (request_state = 'accepted', status_reply_policy = 'everyone').

-- Demandes de message (type Messenger) : 'accepted' (normal) | 'pending' (en attente) | 'declined' (refusée)
ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS request_state TEXT NOT NULL DEFAULT 'accepted';
ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS requester_id TEXT;

-- Réponse à un statut : identifiant du statut cité + petit aperçu
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_status_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_preview TEXT;

-- Confidentialité : qui peut répondre à mes statuts ('everyone' | 'friends' | 'nobody')
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_reply_policy TEXT NOT NULL DEFAULT 'everyone';

-- Chargement progressif des conversations (derniers messages d'abord, puis l'historique à la demande)
CREATE INDEX IF NOT EXISTS idx_messages_private_time ON messages (private_code, created_at DESC, id DESC) WHERE private_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_space_time ON messages (space_id, created_at DESC, id DESC) WHERE space_id IS NOT NULL;

-- Statistiques admin : 1 ligne par utilisateur et par jour d'activité (jour UTC)
CREATE TABLE IF NOT EXISTS user_activity_daily (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_user_activity_day ON user_activity_daily (day);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages (created_at);
CREATE INDEX IF NOT EXISTS idx_statuses_created ON statuses (created_at);
CREATE INDEX IF NOT EXISTS idx_users_created ON users (created_at);

-- Installations de l'appli (statistiques admin) : un appareil = un identifiant aléatoire
CREATE TABLE IF NOT EXISTS app_installs (
  device_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  source TEXT NOT NULL DEFAULT 'standalone',
  platform TEXT NOT NULL DEFAULT 'other'
);
CREATE INDEX IF NOT EXISTS idx_app_installs_first ON app_installs (first_seen);
