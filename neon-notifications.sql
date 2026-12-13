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
