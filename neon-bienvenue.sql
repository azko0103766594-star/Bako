-- =====================================================================
-- Align : message de bienvenue automatique (à exécuter dans Neon > SQL Editor)
-- Rejouable sans risque : rien n'est écrasé ni dupliqué.
-- =====================================================================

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
