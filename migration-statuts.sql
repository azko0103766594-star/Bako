-- Align : migration ADDITIVE des statuts (à coller dans Neon > SQL Editor).
-- Ne supprime rien, ne modifie aucune table existante ; peut être relancée sans risque.
-- Pré-requis : la table users existe avec une colonne id de type TEXT (c'est le cas dans schema.sql).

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
