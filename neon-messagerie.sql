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
