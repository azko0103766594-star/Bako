-- Align : migration ADDITIVE des statuts v2 (à coller dans Neon > SQL Editor).
-- Visibilité, J'aime et quota de vidéos. Ne supprime aucune donnée, ne touche ni aux vues
-- ni aux amis ; peut être relancée sans risque (le serveur la rejoue aussi au démarrage).
-- Pré-requis : migration-statuts.sql déjà appliquée (tables statuses et status_views).

BEGIN;

-- 1) Visibilité : 'friends' (Mes amis) ou 'public' (Tout le monde).
--    Les statuts déjà publiés prennent 'friends' : leur visibilité actuelle ne change pas.
ALTER TABLE statuses ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'friends';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'statuses_visibility_check') THEN
    ALTER TABLE statuses ADD CONSTRAINT statuses_visibility_check CHECK (visibility IN ('friends', 'public'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_statuses_public_expires ON statuses (expires_at) WHERE visibility = 'public';

-- 2) J'aime : un seul par personne et par statut (clé primaire), supprimés avec le statut.
CREATE TABLE IF NOT EXISTS status_likes (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
  PRIMARY KEY (status_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_status_likes_user ON status_likes (user_id);

-- 3) Quota : nombre de vidéos de statut publiées par utilisateur et par jour (max 2).
--    Table séparée : supprimer un statut ne rend pas la place (pas de contournement).
CREATE TABLE IF NOT EXISTS status_video_quota (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                       -- AAAA-MM-JJ (fuseau STATUS_DAY_TZ, UTC par défaut)
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (user_id, day)
);

COMMIT;

-- Vérification (facultatif) :
-- SELECT visibility, COUNT(*) FROM statuses GROUP BY visibility;
-- SELECT COUNT(*) FROM status_likes;
