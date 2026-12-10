/**
 * status-api.js – Statuts Align (24 h) : routes API, tables Neon, Cloudinary, nettoyage.
 *
 * Branché depuis index.js avec les outils déjà présents (query, withAuth, uid, now, publicUser, multer).
 * Aucune nouvelle dépendance : Cloudinary est appelé en HTTPS avec fetch + signature SHA-1.
 *
 * Variables Cloudinary lues (au choix) :
 *   CLOUDINARY_URL=cloudinary://API_KEY:API_SECRET@CLOUD_NAME
 *   ou CLOUDINARY_CLOUD_NAME + CLOUDINARY_API_KEY + CLOUDINARY_API_SECRET
 */

import crypto from "crypto";
import fs from "fs";

// ---------- Réglages ----------
export const STATUS_TTL_SECS = 24 * 60 * 60; // expire exactement 24 h après la publication
export const STATUS_MAX_BYTES = 40 * 1024 * 1024; // vidéo ; les photos sont limitées à 10 Mo plus bas
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const VIDEO_MAX_SECS = 60;
const TEXT_MAX = 700;
const CAPTION_MAX = 200;
const MAX_ACTIVE_PER_USER = 30;
const CLOUD_FOLDER = "align/statuses";
const CLEANUP_EVERY_MS = 10 * 60 * 1000;

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime", "video/3gpp"]);

/** Filtre multer : refuse tout ce qui n'est pas photo/vidéo avant même l'écriture sur disque */
export function statusFileFilter(req, file, cb) {
  const m = String(file.mimetype || "").toLowerCase();
  if (IMAGE_MIMES.has(m) || VIDEO_MIMES.has(m)) return cb(null, true);
  cb(new Error("Format non supporté (photo JPG/PNG/WebP/GIF ou vidéo MP4/WebM/MOV)"));
}

// ---------- Tables (migration additive, rejouable) ----------
export const STATUS_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS statuses (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_statuses_user_expires ON statuses (user_id, expires_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_statuses_expires ON statuses (expires_at)`,
  `CREATE TABLE IF NOT EXISTS status_views (
     id TEXT PRIMARY KEY,
     status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
     viewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     viewed_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
     CONSTRAINT status_views_unique UNIQUE (status_id, viewer_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_status_views_viewer ON status_views (viewer_id)`,
];

export async function ensureStatusSchema(query) {
  try {
    for (const sql of STATUS_SCHEMA_SQL) await query(sql);
    console.log("Schema statuts OK");
  } catch (e) {
    console.warn("ensureStatusSchema:", e.message);
  }
}

// ---------- Cloudinary (REST signé, sans SDK) ----------
function cloudinaryConfig() {
  let cloud = (process.env.CLOUDINARY_CLOUD_NAME || "").trim();
  let key = (process.env.CLOUDINARY_API_KEY || "").trim();
  let secret = (process.env.CLOUDINARY_API_SECRET || "").trim();
  if ((!cloud || !key || !secret) && process.env.CLOUDINARY_URL) {
    const m = /^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/.exec(process.env.CLOUDINARY_URL.trim());
    if (m) { key = m[1]; secret = m[2]; cloud = m[3]; }
  }
  return cloud && key && secret ? { cloud, key, secret } : null;
}

function sign(params, secret) {
  const base = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
  return crypto.createHash("sha1").update(base + secret).digest("hex");
}

async function cloudinaryUpload(cfg, filePath, mime, resourceType) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign({ folder: CLOUD_FOLDER, timestamp }, cfg.secret);
  const form = new FormData();
  form.append("file", new Blob([await fs.promises.readFile(filePath)], { type: mime }), "statut");
  form.append("api_key", cfg.key);
  form.append("timestamp", timestamp);
  form.append("folder", CLOUD_FOLDER);
  form.append("signature", signature);
  const r = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloud}/${resourceType}/upload`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.secure_url || !j.public_id) {
    throw new Error((j.error && j.error.message) || "Envoi du média impossible");
  }
  return { url: j.secure_url, publicId: j.public_id, duration: Number(j.duration) || 0 };
}

/** true = supprimé (ou déjà absent) */
async function cloudinaryDestroy(cfg, publicId, resourceType) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { invalidate: "true", public_id: publicId, timestamp };
  const form = new URLSearchParams({ ...params, api_key: cfg.key, signature: sign(params, cfg.secret) });
  const r = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloud}/${resourceType}/destroy`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json().catch(() => ({}));
  return r.ok && (j.result === "ok" || j.result === "not found");
}

// ---------- Vérification du vrai contenu du fichier (pas seulement l'extension) ----------
async function sniffKind(filePath) {
  const fh = await fs.promises.open(filePath, "r");
  try {
    const b = Buffer.alloc(16);
    await fh.read(b, 0, 16, 0);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image";
    if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image";
    if (b.slice(0, 4).toString() === "GIF8") return "image";
    if (b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP") return "image";
    if (b.slice(4, 8).toString() === "ftyp") return "video"; // mp4 / mov / 3gp
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video"; // webm
    return null;
  } finally {
    await fh.close();
  }
}

// ---------- Fonctions de données ----------
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const clean = (v) => String(v == null ? "" : v).replace(/\u0000/g, "").trim();

export function registerStatusRoutes(app, deps) {
  const { query, queryOne, withAuth, uid, now, publicUser, statusUpload } = deps;

  const FRIEND_IDS_SQL = `
    SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END
      FROM friendships
     WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)`;

  const NOT_BLOCKED_SQL = `
    NOT EXISTS (SELECT 1 FROM user_blocks b
                 WHERE (b.blocker_id = $1 AND b.blocked_id = s.user_id)
                    OR (b.blocker_id = s.user_id AND b.blocked_id = $1))`;

  function out(r, me, viewCount) {
    const mine = String(r.user_id) === String(me);
    const o = {
      id: r.id,
      user_id: r.user_id,
      type: r.type,
      media_url: r.media_url || null,
      content: r.content || "",
      background_color: r.background_color || null,
      text_color: r.text_color || null,
      created_at: Number(r.created_at),
      expires_at: Number(r.expires_at),
      viewed: mine ? true : !!r.viewed,
      mine,
    };
    if (mine) o.view_count = viewCount || 0;
    return o;
  }

  /** Auteur d'une ligne « statut + utilisateur » (r.id est l'id du statut, pas de l'utilisateur) */
  const ownerOf = (r) => publicUser({ ...r, id: r.user_id });

  /** Statut encore actif, ou null */
  async function getActive(id) {
    return queryOne(
      `SELECT s.*, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code
         FROM statuses s JOIN users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.expires_at > $2`,
      [String(id), now()]
    );
  }

  /** Propriétaire, ou ami accepté non bloqué. Vérifié à chaque requête. */
  async function canSee(me, row) {
    if (String(row.user_id) === String(me)) return true;
    const ok = await queryOne(
      `SELECT 1 AS ok
         FROM friendships f
        WHERE f.status = 'accepted'
          AND ((f.requester_id = $1 AND f.addressee_id = $2) OR (f.requester_id = $2 AND f.addressee_id = $1))
          AND NOT EXISTS (SELECT 1 FROM user_blocks b
                           WHERE (b.blocker_id = $1 AND b.blocked_id = $2) OR (b.blocker_id = $2 AND b.blocked_id = $1))`,
      [String(me), String(row.user_id)]
    );
    return !!ok;
  }

  // ----- Supprimer un média Cloudinary seulement s'il est à nous et plus utilisé ailleurs -----
  async function removeMedia(row) {
    const pid = row.media_public_id;
    if (!pid) return true;
    if (!pid.startsWith(CLOUD_FOLDER + "/")) return true; // jamais toucher un fichier hors dossier statuts
    try {
      const used = await queryOne(
        `SELECT 1 AS x WHERE
            EXISTS (SELECT 1 FROM statuses WHERE media_public_id = $1 AND id <> $2)
         OR EXISTS (SELECT 1 FROM messages WHERE media_url = $3)
         OR EXISTS (SELECT 1 FROM users WHERE avatar_url = $3)
         OR EXISTS (SELECT 1 FROM spaces WHERE avatar_url = $3)`,
        [pid, row.id, row.media_url || ""]
      );
      if (used) return true; // encore référencé : on garde le fichier, on libère juste la ligne
    } catch (e) {
      console.warn("status media check:", e.message);
      return false; // doute = on ne supprime pas, nouvel essai plus tard
    }
    const cfg = cloudinaryConfig();
    if (!cfg) return false;
    try {
      return await cloudinaryDestroy(cfg, pid, row.type === "video" ? "video" : "image");
    } catch (e) {
      console.warn("cloudinary destroy:", e.message);
      return false;
    }
  }

  async function purgeRow(row) {
    if (!(await removeMedia(row))) return false;
    await query("DELETE FROM statuses WHERE id = $1", [row.id]); // status_views suit en cascade
    return true;
  }

  let cleaning = false;
  async function cleanupExpired() {
    if (cleaning) return 0;
    cleaning = true;
    let n = 0;
    try {
      const rows = (await query(
        `SELECT id, type, media_url, media_public_id FROM statuses WHERE expires_at <= $1 ORDER BY expires_at LIMIT 200`,
        [now()]
      )).rows;
      for (const r of rows) if (await purgeRow(r)) n++;
      if (rows.length) console.log(`[statuts] ${n}/${rows.length} statut(s) expiré(s) nettoyé(s)`);
    } catch (e) {
      console.error("cleanup statuts:", e.message);
    } finally {
      cleaning = false;
    }
    return n;
  }

  // ===== GET /api/statuses : mes statuts + ceux de mes amis acceptés =====
  app.get("/api/statuses", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const rows = (await query(
        `SELECT s.*, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code,
                (v.id IS NOT NULL) AS viewed
           FROM statuses s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN status_views v ON v.status_id = s.id AND v.viewer_id = $1
          WHERE s.expires_at > $2
            AND (s.user_id = $1 OR (s.user_id IN (${FRIEND_IDS_SQL}) AND ${NOT_BLOCKED_SQL}))
          ORDER BY s.created_at ASC`,
        [me, now()]
      )).rows;

      const mineIds = rows.filter((r) => String(r.user_id) === me).map((r) => r.id);
      const counts = {};
      if (mineIds.length) {
        (await query(
          `SELECT status_id, COUNT(*)::int AS n FROM status_views WHERE status_id = ANY($1::text[]) GROUP BY status_id`,
          [mineIds]
        )).rows.forEach((c) => { counts[c.status_id] = c.n; });
      }

      const mine = [];
      const byUser = new Map();
      for (const r of rows) {
        if (String(r.user_id) === me) { mine.push(out(r, me, counts[r.id])); continue; }
        if (!byUser.has(r.user_id)) byUser.set(r.user_id, { user: ownerOf(r), statuses: [] });
        byUser.get(r.user_id).statuses.push(out(r, me));
      }
      const friends = [...byUser.values()].map((g) => ({
        user: g.user,
        count: g.statuses.length,
        all_viewed: g.statuses.every((s) => s.viewed),
        latest_at: g.statuses[g.statuses.length - 1].created_at,
        statuses: g.statuses,
      }));
      // Non vus d'abord, puis du plus récent au plus ancien
      friends.sort((a, b) => (a.all_viewed - b.all_viewed) || (b.latest_at - a.latest_at));

      res.json({ now: now(), me: { count: mine.length, statuses: mine }, friends });
    } catch (e) {
      console.error("statuses list", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ===== GET /api/statuses/:id =====
  app.get("/api/statuses/:id", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      const viewed = await queryOne("SELECT 1 AS x FROM status_views WHERE status_id = $1 AND viewer_id = $2", [s.id, me]);
      s.viewed = !!viewed;
      let n = 0;
      if (String(s.user_id) === me) {
        n = (await queryOne("SELECT COUNT(*)::int AS n FROM status_views WHERE status_id = $1", [s.id])).n;
      }
      res.json({ status: out(s, me, n), user: ownerOf(s) });
    } catch (e) {
      console.error("status get", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ===== POST /api/statuses : publier (multipart ou JSON pour le texte) =====
  function runUpload(req, res, next) {
    statusUpload(req, res, (err) => {
      if (!err) return next();
      const msg = err.code === "LIMIT_FILE_SIZE"
        ? "Fichier trop lourd (40 Mo maximum)"
        : err.code && String(err.code).startsWith("LIMIT_") ? "Envoi invalide" : (err.message || "Fichier invalide");
      res.status(400).json({ error: msg });
    });
  }

  app.post("/api/statuses", withAuth, runUpload, async (req, res) => {
    const file = req.file || null;
    let uploaded = null;
    let cfg = null;
    try {
      const me = String(req.user.id); // identité = jeton, jamais le corps de la requête
      const body = req.body || {};
      const content = clean(body.content);

      let type;
      if (file) {
        const kind = await sniffKind(file.path);
        const mime = String(file.mimetype || "").toLowerCase();
        const declared = IMAGE_MIMES.has(mime) ? "image" : VIDEO_MIMES.has(mime) ? "video" : null;
        if (!kind || kind !== declared) return res.status(400).json({ error: "Fichier invalide ou corrompu" });
        type = kind;
        if (body.type && body.type !== type) return res.status(400).json({ error: "Type de statut incohérent" });
        if (type === "image" && file.size > IMAGE_MAX_BYTES) return res.status(400).json({ error: "Photo trop lourde (10 Mo maximum)" });
        if (content.length > CAPTION_MAX) return res.status(400).json({ error: `Légende trop longue (${CAPTION_MAX} caractères maximum)` });
      } else {
        type = "text";
        if (body.type && body.type !== "text") return res.status(400).json({ error: "Fichier manquant" });
        if (!content) return res.status(400).json({ error: "Écris un texte pour ton statut" });
        if (content.length > TEXT_MAX) return res.status(400).json({ error: `Texte trop long (${TEXT_MAX} caractères maximum)` });
      }

      const active = await queryOne("SELECT COUNT(*)::int AS n FROM statuses WHERE user_id = $1 AND expires_at > $2", [me, now()]);
      if (active.n >= MAX_ACTIVE_PER_USER) {
        return res.status(429).json({ error: `Limite de ${MAX_ACTIVE_PER_USER} statuts actifs atteinte` });
      }

      if (file) {
        cfg = cloudinaryConfig();
        if (!cfg) return res.status(503).json({ error: "Stockage des médias non configuré (Cloudinary)" });
        try {
          uploaded = await cloudinaryUpload(cfg, file.path, file.mimetype, type);
        } catch (e) {
          console.error("status upload", e.message);
          return res.status(502).json({ error: "Envoi du média impossible, réessaie" });
        }
        if (type === "video" && uploaded.duration > VIDEO_MAX_SECS + 1) {
          await cloudinaryDestroy(cfg, uploaded.publicId, "video").catch(() => {});
          uploaded = null;
          return res.status(400).json({ error: `Vidéo trop longue (${VIDEO_MAX_SECS} secondes maximum)` });
        }
      }

      const id = uid();
      const created = now();
      const bg = COLOR_RE.test(body.background_color || "") ? body.background_color : "#5B3CF0";
      const fg = COLOR_RE.test(body.text_color || "") ? body.text_color : "#FFFFFF";
      await query(
        `INSERT INTO statuses (id, user_id, type, media_url, media_public_id, content, background_color, text_color, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          id, me, type,
          uploaded ? uploaded.url : null,
          uploaded ? uploaded.publicId : null,
          content || null,
          type === "text" ? bg : null,
          type === "text" ? fg : null,
          created, created + STATUS_TTL_SECS,
        ]
      );
      uploaded = null; // enregistré : ne plus le supprimer
      const row = await queryOne("SELECT * FROM statuses WHERE id = $1", [id]);
      res.status(201).json({ status: out(row, me, 0) });
    } catch (e) {
      console.error("status create", e);
      res.status(500).json({ error: "Erreur serveur" });
    } finally {
      // Média envoyé mais ligne non créée : on le retire de Cloudinary
      if (uploaded && cfg) cloudinaryDestroy(cfg, uploaded.publicId, req.file && /^video/.test(req.file.mimetype) ? "video" : "image").catch(() => {});
      if (file) fs.promises.unlink(file.path).catch(() => {});
    }
  });

  // ===== POST /api/statuses/:id/view : une seule vue par personne =====
  app.post("/api/statuses/:id/view", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      if (String(s.user_id) === me) return res.json({ ok: true, counted: false }); // le propriétaire ne compte pas
      const r = await query(
        `INSERT INTO status_views (id, status_id, viewer_id, viewed_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (status_id, viewer_id) DO NOTHING`,
        [uid(), s.id, me, now()]
      );
      res.json({ ok: true, counted: r.rowCount === 1 });
    } catch (e) {
      console.error("status view", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ===== GET /api/statuses/:id/views : propriétaire uniquement =====
  app.get("/api/statuses/:id/views", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      if (String(s.user_id) !== me) return res.status(403).json({ error: "Accès refusé" });
      const rows = (await query(
        `SELECT v.viewed_at, u.id, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code
           FROM status_views v JOIN users u ON u.id = v.viewer_id
          WHERE v.status_id = $1
          ORDER BY v.viewed_at DESC`,
        [s.id]
      )).rows;
      res.json({
        count: rows.length,
        viewers: rows.map((r) => ({ user: publicUser(r), viewed_at: Number(r.viewed_at) })),
      });
    } catch (e) {
      console.error("status views", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ===== DELETE /api/statuses/:id : son propre statut seulement =====
  app.delete("/api/statuses/:id", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await queryOne("SELECT * FROM statuses WHERE id = $1", [String(req.params.id)]);
      if (!s || String(s.user_id) !== me) return res.status(404).json({ error: "Statut introuvable" });
      // Invisible tout de suite ; si Cloudinary échoue, le nettoyage périodique réessaiera
      await query("UPDATE statuses SET expires_at = $1 WHERE id = $2", [now() - 1, s.id]);
      await purgeRow(s).catch((e) => console.warn("status purge:", e.message));
      res.json({ ok: true });
    } catch (e) {
      console.error("status delete", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  return {
    cleanupExpired,
    startCleanup() {
      cleanupExpired();
      setInterval(cleanupExpired, CLEANUP_EVERY_MS);
    },
  };
}
