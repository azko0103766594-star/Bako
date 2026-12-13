/**
 * notifications-api.js – Centre de notifications Align (boîte de réception + préférences).
 *
 * S'appuie sur ce qui existe déjà : `sendPushToUsers` (Web Push / VAPID) et la table `push_subscriptions`.
 * Les notifications instantanées des messages privés ne passent PAS par ici : elles restent inchangées.
 *
 * Une seule fonction `notify()` pour toutes les catégories :
 *   1. retire l'auteur de l'action, les personnes qui ont désactivé la catégorie et les blocages ;
 *   2. enregistre la notification dans Neon (clé unique user_id + dedupe_key → jamais de doublon) ;
 *   3. envoie le push UNIQUEMENT aux personnes pour qui la ligne vient d'être créée.
 * Tout est en requêtes groupées (une requête par étape, quel que soit le nombre de destinataires).
 */

// Catégories (clé = colonne de notification_prefs). Les messages privés n'en font pas partie.
export const NOTIF_CATEGORIES = ["mentions", "decisions", "space_events", "status_likes", "status_new"];
const CAT_SET = new Set(NOTIF_CATEGORIES);

const KEEP_DAYS = 30;
const MAX_RECIPIENTS = 500; // garde-fou (ex. un utilisateur avec énormément d'amis)
const PAGE_MAX = 50;

export const NOTIF_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS notifications (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_user_time ON notifications (user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (user_id) WHERE read_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at)`,
  // Pas de ligne = réglages par défaut (tout activé) : aucune écriture tant que la personne ne change rien
  `CREATE TABLE IF NOT EXISTS notification_prefs (
     user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     mentions BOOLEAN NOT NULL DEFAULT TRUE,
     decisions BOOLEAN NOT NULL DEFAULT TRUE,
     space_events BOOLEAN NOT NULL DEFAULT TRUE,
     status_likes BOOLEAN NOT NULL DEFAULT TRUE,
     status_new BOOLEAN NOT NULL DEFAULT TRUE,
     updated_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
   )`,
];

export async function ensureNotificationSchema(query) {
  let ok = true;
  for (const sql of NOTIF_SCHEMA_SQL) {
    try { await query(sql); } catch (e) { ok = false; console.warn("ensureNotificationSchema:", e.message); }
  }
  if (ok) console.log("Schema notifications OK");
}

const trim = (s, n) => {
  const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/** Pseudos cités avec @ dans un texte (sans doublon, 10 maximum) */
export function extractMentions(text) {
  const out = new Set();
  const re = /(^|[\s(\[{"'«])@([\p{L}\p{N}._-]{2,30})/gu;
  let m;
  while ((m = re.exec(String(text || ""))) && out.size < 10) {
    out.add(m[2].replace(/[._-]+$/, "").toLowerCase());
  }
  out.delete("");
  return [...out];
}

export function registerNotificationRoutes(app, deps) {
  const { query, queryOne, withAuth, uid, now, sendPushToUsers } = deps;

  const nameOf = (u) => {
    const first = String((u && u.firstname) || "").trim();
    return first || String((u && u.username) || "").trim() || "Quelqu'un";
  };
  // Une icône n'est utile au push que si c'est une vraie URL (pas une image embarquée en base64)
  const iconOf = (u) => {
    const a = u && u.avatar_url;
    return typeof a === "string" && /^https?:\/\//i.test(a) && a.length < 500 ? a : undefined;
  };

  /**
   * @param {object} o
   *  to: ids destinataires · actorId: auteur · category/type · dedupe: clé stable de l'événement
   *  spaceId/statusId/decisionId: cibles pour ouvrir directement le bon écran
   *  body: texte affiché · push: { title, body, url, tag } · pushOpts: { ttl, urgency }
   * @returns {Promise<{recipients:string[], pushed:string[]}>} recipients = notifications créées
   */
  async function notify(o) {
    const none = { recipients: [], pushed: [] };
    try {
      if (!o || !CAT_SET.has(o.category) || !o.dedupe) return none;
      const actor = o.actorId ? String(o.actorId) : null;
      let ids = [...new Set((o.to || []).filter(Boolean).map(String))].filter((x) => x !== actor);
      if (!ids.length) return none;
      if (ids.length > MAX_RECIPIENTS) ids = ids.slice(0, MAX_RECIPIENTS);

      // 1) catégorie désactivée (nom de colonne issu de la liste blanche)
      const off = await query(
        `SELECT user_id FROM notification_prefs WHERE user_id = ANY($1::text[]) AND ${o.category} = FALSE`,
        [ids]
      );
      if (off.rows.length) {
        const offSet = new Set(off.rows.map((r) => r.user_id));
        ids = ids.filter((x) => !offSet.has(x));
      }
      if (!ids.length) return none;

      // 2) blocages, dans les deux sens
      if (actor) {
        const bl = await query(
          `SELECT blocker_id, blocked_id FROM user_blocks
            WHERE (blocker_id = $1 AND blocked_id = ANY($2::text[]))
               OR (blocked_id = $1 AND blocker_id = ANY($2::text[]))`,
          [actor, ids]
        );
        if (bl.rows.length) {
          const bad = new Set(bl.rows.flatMap((r) => [r.blocker_id, r.blocked_id]));
          ids = ids.filter((x) => !bad.has(x));
        }
      }
      if (!ids.length) return none;

      // 3) enregistrement : la contrainte unique (user_id, dedupe_key) écarte les doublons
      const t = now();
      const ins = await query(
        `INSERT INTO notifications (id, user_id, actor_id, category, type, space_id, status_id, decision_id, body, dedupe_key, created_at)
         SELECT x.id, x.uid, $1, $2, $3, $4, $5, $6, $7, $8, $9
           FROM unnest($10::text[], $11::text[]) AS x(id, uid)
         ON CONFLICT (user_id, dedupe_key) DO NOTHING
         RETURNING user_id`,
        [
          actor, o.category, o.type || o.category,
          o.spaceId || null, o.statusId || null, o.decisionId || null,
          o.body ? trim(o.body, 200) : null,
          String(o.dedupe), t,
          ids.map(() => uid()), ids,
        ]
      );
      const fresh = ins.rows.map((r) => r.user_id);
      if (!fresh.length) return none;

      // 4) push seulement pour les nouvelles lignes (les hors-ligne le reçoivent à la reconnexion : TTL)
      let pushed = [];
      if (o.push && typeof sendPushToUsers === "function") {
        try {
          const p = o.push;
          await sendPushToUsers(fresh, {
            title: p.title || "Align",
            body: p.body || "",
            url: p.url || "/",
            tag: p.tag || `${o.category}-${o.dedupe}`,
            icon: p.icon,
            category: o.category,
          }, o.pushOpts || { ttl: 6 * 3600, urgency: "normal" });
          pushed = fresh;
        } catch (e) {
          console.warn("notify push", e.message);
        }
      }
      return { recipients: fresh, pushed };
    } catch (e) {
      console.warn("notify", e.message);
      return none;
    }
  }

  // ----- Liste (une page à la fois, jamais tout l'historique) -----
  app.get("/api/notifications", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), PAGE_MAX);
      const before = parseInt(req.query.before, 10) || null;
      const cat = CAT_SET.has(String(req.query.category || "")) ? String(req.query.category) : null;
      const rows = (await query(
        `SELECT n.id, n.category, n.type, n.space_id, n.status_id, n.decision_id, n.body, n.created_at, n.read_at,
                a.id AS a_id, a.firstname, a.lastname, a.username, a.avatar_url, s.name AS space_name
           FROM notifications n
           LEFT JOIN users a ON a.id = n.actor_id
           LEFT JOIN spaces s ON s.id = n.space_id
          WHERE n.user_id = $1
            AND ($2::bigint IS NULL OR n.created_at < $2)
            AND ($3::text IS NULL OR n.category = $3)
          ORDER BY n.created_at DESC, n.id DESC
          LIMIT $4`,
        [me, before, cat, limit + 1]
      )).rows;
      const more = rows.length > limit;
      const page = rows.slice(0, limit);
      res.json({
        hasMore: more,
        notifications: page.map((r) => ({
          id: r.id,
          category: r.category,
          type: r.type,
          space_id: r.space_id,
          space_name: r.space_name || null,
          status_id: r.status_id,
          decision_id: r.decision_id,
          body: r.body || "",
          created_at: Number(r.created_at),
          read: r.read_at != null,
          actor: r.a_id
            ? { id: r.a_id, name: nameOf(r), username: r.username || null, avatar_url: r.avatar_url || null }
            : null,
        })),
      });
    } catch (e) {
      console.error("notifications list", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ----- Compteur léger (index partiel, plafonné) pour la pastille -----
  app.get("/api/notifications/unread-count", withAuth, async (req, res) => {
    try {
      const r = await queryOne(
        `SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM notifications WHERE user_id = $1 AND read_at IS NULL LIMIT 100) q`,
        [String(req.user.id)]
      );
      res.json({ unread: r ? r.n : 0 });
    } catch (e) {
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ----- Marquer comme lues : { ids:[...] } ou { all:true } (+ category facultative) -----
  app.post("/api/notifications/read", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const b = req.body || {};
      const t = now();
      if (Array.isArray(b.ids) && b.ids.length) {
        const ids = b.ids.slice(0, 200).map(String);
        await query(
          `UPDATE notifications SET read_at = $1 WHERE user_id = $2 AND read_at IS NULL AND id = ANY($3::text[])`,
          [t, me, ids]
        );
      } else if (b.all) {
        const cat = CAT_SET.has(String(b.category || "")) ? String(b.category) : null;
        await query(
          `UPDATE notifications SET read_at = $1 WHERE user_id = $2 AND read_at IS NULL AND ($3::text IS NULL OR category = $3)`,
          [t, me, cat]
        );
      } else {
        return res.status(400).json({ error: "ids ou all requis" });
      }
      res.json({ ok: true });
    } catch (e) {
      console.error("notifications read", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ----- Préférences par catégorie -----
  const DEFAULT_PREFS = Object.fromEntries(NOTIF_CATEGORIES.map((c) => [c, true]));
  app.get("/api/notifications/prefs", withAuth, async (req, res) => {
    try {
      const r = await queryOne(`SELECT ${NOTIF_CATEGORIES.join(", ")} FROM notification_prefs WHERE user_id = $1`, [String(req.user.id)]);
      res.json({ prefs: r ? Object.fromEntries(NOTIF_CATEGORIES.map((c) => [c, r[c] !== false])) : { ...DEFAULT_PREFS } });
    } catch (e) {
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  app.put("/api/notifications/prefs", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const body = req.body || {};
      const given = NOTIF_CATEGORIES.filter((c) => typeof body[c] === "boolean");
      if (!given.length) return res.status(400).json({ error: "Aucun réglage valide" });
      const cols = given.join(", ");
      const vals = given.map((_, i) => `$${i + 2}`).join(", ");
      const sets = given.map((c) => `${c} = EXCLUDED.${c}`).join(", ");
      await query(
        `INSERT INTO notification_prefs (user_id, ${cols}, updated_at) VALUES ($1, ${vals}, $${given.length + 2})
         ON CONFLICT (user_id) DO UPDATE SET ${sets}, updated_at = EXCLUDED.updated_at`,
        [me, ...given.map((c) => body[c]), now()]
      );
      const r = await queryOne(`SELECT ${NOTIF_CATEGORIES.join(", ")} FROM notification_prefs WHERE user_id = $1`, [me]);
      res.json({ ok: true, prefs: Object.fromEntries(NOTIF_CATEGORIES.map((c) => [c, r[c] !== false])) });
    } catch (e) {
      console.error("notifications prefs", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ----- Nettoyage : on garde 30 jours -----
  async function cleanup() {
    try {
      await query("DELETE FROM notifications WHERE created_at < $1", [now() - KEEP_DAYS * 86400]);
    } catch (e) {
      console.warn("notifications cleanup", e.message);
    }
  }

  return {
    notify,
    nameOf,
    iconOf,
    startCleanup() {
      cleanup();
      setInterval(cleanup, 6 * 60 * 60 * 1000);
    },
  };
}
