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
// Fichier reçu (avant recompression Cloudinary). L'appli compresse déjà : vidéo ≈ 3 Mo, photo 100–300 Ko.
export const STATUS_MAX_BYTES = 20 * 1024 * 1024; // vidéo brute max reçue
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;          // photo brute max reçue
const VIDEO_MAX_SECS = 30;                         // durée max (coupée à 30 s par Cloudinary + vérifiée)
const VIDEO_STORED_MAX_BYTES = 4 * 1024 * 1024;   // plafond dur après compression (objectif 3 Mo)
const IMAGE_STORED_TARGET_BYTES = 300 * 1024;     // objectif photo stockée (100–300 Ko)
const MAX_VIDEOS_PER_DAY = 2;                      // vidéos de statut par utilisateur et par jour
// Jour de référence du quota (fuseau IANA). Ex. STATUS_DAY_TZ=Europe/Paris ; par défaut UTC.
const STATUS_DAY_TZ = (process.env.STATUS_DAY_TZ || "UTC").trim() || "UTC";
const VISIBILITIES = new Set(["friends", "public"]);
const PUBLIC_FEED_LIMIT = 600; // garde-fou sur le nombre de statuts renvoyés par la liste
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
  // --- v2 : visibilité (les statuts existants restent « amis »), J'aime, quota vidéo ---
  `ALTER TABLE statuses ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'friends'`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'statuses_visibility_check') THEN
       ALTER TABLE statuses ADD CONSTRAINT statuses_visibility_check CHECK (visibility IN ('friends', 'public'));
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS idx_statuses_public_expires ON statuses (expires_at) WHERE visibility = 'public'`,
  `CREATE TABLE IF NOT EXISTS status_likes (
     status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
     PRIMARY KEY (status_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_status_likes_user ON status_likes (user_id)`,
  `CREATE TABLE IF NOT EXISTS status_video_quota (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     day TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
     PRIMARY KEY (user_id, day)
   )`,
];

export async function ensureStatusSchema(query) {
  let ok = true;
  for (const sql of STATUS_SCHEMA_SQL) {
    try { await query(sql); } catch (e) { ok = false; console.warn("ensureStatusSchema:", e.message); }
  }
  if (ok) console.log("Schema statuts OK");
}

/** Jour du quota (AAAA-MM-JJ) dans le fuseau STATUS_DAY_TZ */
function quotaDay(date = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: STATUS_DAY_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch (e) {
    return date.toISOString().slice(0, 10);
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

/**
 * Compression appliquée par Cloudinary AVANT stockage (l'original n'est pas gardé) :
 * - vidéo : coupée à 30 s, 720 px max, H.264 ~600 kb/s → ≈ 3 Mo pour 30 s, convertie en MP4
 * - photo : 1280 px max, qualité « eco » → ≈ 100–300 Ko, convertie en JPG (sauf GIF)
 */
function incomingParams(resourceType, mime) {
  if (resourceType === "video") {
    return { transformation: `du_${VIDEO_MAX_SECS},c_limit,w_720,h_720,vc_h264,br_600k`, format: "mp4" };
  }
  const p = { transformation: "c_limit,w_1280,h_1280,q_auto:eco" };
  if (String(mime).toLowerCase() !== "image/gif") p.format = "jpg";
  return p;
}

async function cloudinaryUpload(cfg, filePath, mime, resourceType) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const extra = incomingParams(resourceType, mime);
  const signature = sign({ folder: CLOUD_FOLDER, timestamp, ...extra }, cfg.secret);
  const form = new FormData();
  form.append("file", new Blob([await fs.promises.readFile(filePath)], { type: mime }), "statut");
  form.append("api_key", cfg.key);
  form.append("timestamp", timestamp);
  form.append("folder", CLOUD_FOLDER);
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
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
  return { url: j.secure_url, publicId: j.public_id, duration: Number(j.duration) || 0, bytes: Number(j.bytes) || 0 };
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
  const { query, queryOne, withAuth, uid, now, publicUser, statusUpload, withAdmin } = deps;
  const notify = typeof deps.notify === "function" ? deps.notify : null; // centre de notifications (facultatif)
  const notifIcon = typeof deps.notifIcon === "function" ? deps.notifIcon : () => undefined;
  // Compte officiel Align : ses statuts sont visibles par TOUS les utilisateurs (sans être amis) et ne
  // peuvent être publiés que depuis le panneau d'administration (session admin), jamais par une session utilisateur.
  const OFFICIAL = String(deps.officialId || "align_official");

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
      visibility: r.visibility === "public" ? "public" : "friends",
      official: String(r.user_id) === OFFICIAL,
      like_count: Number(r.like_count) || 0,
      liked: !!r.liked,
    };
    if (mine) o.view_count = viewCount || 0;
    return o;
  }

  /** Auteur d'une ligne « statut + utilisateur » (r.id est l'id du statut, pas de l'utilisateur) */
  const ownerOf = (r) => publicUser({ ...r, id: r.user_id });

  const LIKES_COLS = (meParam) => `
    (SELECT COUNT(*)::int FROM status_likes l WHERE l.status_id = s.id) AS like_count,
    EXISTS (SELECT 1 FROM status_likes l WHERE l.status_id = s.id AND l.user_id = ${meParam}) AS liked`;

  /** Statut encore actif, ou null (avec J'aime vus par « me ») */
  async function getActive(id, me = "") {
    return queryOne(
      `SELECT s.*, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code,
              ${LIKES_COLS("$3")}
         FROM statuses s JOIN users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.expires_at > $2`,
      [String(id), now(), String(me)]
    );
  }

  /**
   * Vérifié à chaque requête :
   * - propriétaire : toujours ;
   * - blocage dans un sens ou l'autre : jamais ;
   * - « public » : tout utilisateur connecté ;
   * - « friends » : amis acceptés uniquement.
   */
  async function canSee(me, row) {
    if (String(row.user_id) === String(me)) return true;
    if (String(row.user_id) === OFFICIAL) {
      // Statut officiel : visible par tous, sauf pour quelqu'un qui a lui-même bloqué le compte officiel
      const blocked = await queryOne("SELECT 1 AS x FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2", [String(me), OFFICIAL]);
      return !blocked;
    }
    const ok = await queryOne(
      `SELECT 1 AS ok
        WHERE NOT EXISTS (SELECT 1 FROM user_blocks b
                           WHERE (b.blocker_id = $1 AND b.blocked_id = $2) OR (b.blocker_id = $2 AND b.blocked_id = $1))
          AND ($3::text = 'public' OR EXISTS (
                SELECT 1 FROM friendships f
                 WHERE f.status = 'accepted'
                   AND ((f.requester_id = $1 AND f.addressee_id = $2) OR (f.requester_id = $2 AND f.addressee_id = $1))))`,
      [String(me), String(row.user_id), row.visibility === "public" ? "public" : "friends"]
    );
    return !!ok;
  }

  // ----- Quota vidéo : réservation atomique (2 par jour), rendue si la publication échoue -----
  /**
   * Crée la ligne du jour si elle n'existe pas, en comptant les vidéos DÉJÀ publiées aujourd'hui
   * (y compris celles publiées avant la mise à jour). Sans effet si la ligne existe déjà.
   */
  async function seedVideoQuota(me, day) {
    try {
      await query(
        `INSERT INTO status_video_quota (user_id, day, count)
         SELECT $1, $2, COUNT(*)::int FROM statuses
          WHERE user_id = $1 AND type = 'video'
            AND created_at >= EXTRACT(EPOCH FROM (date_trunc('day', now() AT TIME ZONE $3::text) AT TIME ZONE $3::text))::bigint
         ON CONFLICT (user_id, day) DO NOTHING`,
        [me, day, STATUS_DAY_TZ]
      );
    } catch (e) {
      console.warn("quota seed:", e.message);
    }
  }

  async function reserveVideoSlot(me) {
    await seedVideoQuota(me, quotaDay());
    const r = await query(
      `INSERT INTO status_video_quota (user_id, day, count) VALUES ($1, $2, 1)
       ON CONFLICT (user_id, day) DO UPDATE SET count = status_video_quota.count + 1
         WHERE status_video_quota.count < $3
       RETURNING count`,
      [me, quotaDay(), MAX_VIDEOS_PER_DAY]
    );
    return r.rowCount === 1 ? { day: quotaDay() } : null;
  }
  async function releaseVideoSlot(me, slot) {
    if (!slot) return;
    await query(
      `UPDATE status_video_quota SET count = count - 1 WHERE user_id = $1 AND day = $2 AND count > 0`,
      [me, slot.day]
    ).catch((e) => console.warn("quota release:", e.message));
  }
  async function videoQuota(me) {
    await seedVideoQuota(me, quotaDay());
    const q = await queryOne(`SELECT count FROM status_video_quota WHERE user_id = $1 AND day = $2`, [me, quotaDay()]);
    const used = q ? Number(q.count) || 0 : 0;
    return { max: MAX_VIDEOS_PER_DAY, used, remaining: Math.max(0, MAX_VIDEOS_PER_DAY - used), max_secs: VIDEO_MAX_SECS };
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
      // Quotas vidéo des jours passés (on garde 2 jours de marge)
      const old = quotaDay(new Date(Date.now() - 2 * 86400 * 1000));
      await query("DELETE FROM status_video_quota WHERE day < $1", [old]).catch(() => {});
      if (rows.length) console.log(`[statuts] ${n}/${rows.length} statut(s) expiré(s) nettoyé(s)`);
    } catch (e) {
      console.error("cleanup statuts:", e.message);
    } finally {
      cleaning = false;
    }
    return n;
  }

  // ===== GET /api/status-version : diagnostic (sans connexion) – vérifie le déploiement et la migration =====
  app.get("/api/status-version", async (req, res) => {
    const check = async (sql) => { try { return !!(await queryOne(sql)); } catch (e) { return false; } };
    res.json({
      status_api: 2,
      visibility_column: await check(`SELECT 1 AS x FROM information_schema.columns WHERE table_name = 'statuses' AND column_name = 'visibility'`),
      likes_table: await check(`SELECT 1 AS x FROM information_schema.tables WHERE table_name = 'status_likes'`),
      quota_table: await check(`SELECT 1 AS x FROM information_schema.tables WHERE table_name = 'status_video_quota'`),
      max_videos_per_day: MAX_VIDEOS_PER_DAY,
      quota_timezone: STATUS_DAY_TZ,
    });
  });

  // ===== GET /api/statuses : mes statuts + amis acceptés + statuts publics (non bloqués) =====
  app.get("/api/statuses", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const rows = (await query(
        `SELECT s.*, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code,
                (v.id IS NOT NULL) AS viewed,
                (s.user_id IN (${FRIEND_IDS_SQL})) AS is_friend,
                ${LIKES_COLS("$1")}
           FROM statuses s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN status_views v ON v.status_id = s.id AND v.viewer_id = $1
          WHERE s.expires_at > $2
            AND (s.user_id = $1
                 OR (s.user_id = $3::text
                     AND NOT EXISTS (SELECT 1 FROM user_blocks ob WHERE ob.blocker_id = $1 AND ob.blocked_id = s.user_id))
                 OR (${NOT_BLOCKED_SQL}
                     AND (s.visibility = 'public' OR s.user_id IN (${FRIEND_IDS_SQL}))))
          ORDER BY (s.user_id = $3::text) DESC, s.created_at DESC
          LIMIT ${PUBLIC_FEED_LIMIT}`,
        [me, now(), OFFICIAL]
      )).rows.reverse(); // du plus ancien au plus récent, comme avant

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
        if (!byUser.has(r.user_id)) byUser.set(r.user_id, { user: ownerOf(r), is_friend: !!r.is_friend, official: String(r.user_id) === OFFICIAL, statuses: [] });
        byUser.get(r.user_id).statuses.push(out(r, me));
      }
      const friends = [...byUser.values()].map((g) => ({
        user: g.user,
        official: g.official, // compte officiel Align : toujours affiché en premier
        is_friend: g.is_friend, // false = statut « Tout le monde » d'une personne qui n'est pas ton amie
        count: g.statuses.length,
        all_viewed: g.statuses.every((s) => s.viewed),
        latest_at: g.statuses[g.statuses.length - 1].created_at,
        statuses: g.statuses,
      }));
      // Officiel d'abord, puis amis, puis non vus, puis du plus récent au plus ancien
      friends.sort((a, b) => (b.official - a.official) || (b.is_friend - a.is_friend) || (a.all_viewed - b.all_viewed) || (b.latest_at - a.latest_at));

      const video_quota = await videoQuota(me);
      res.json({ now: now(), me: { count: mine.length, statuses: mine, video_quota }, friends });
    } catch (e) {
      console.error("statuses list", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ===== GET /api/statuses/:id =====
  app.get("/api/statuses/:id", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id, me);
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
        ? `Fichier trop lourd (${Math.round(STATUS_MAX_BYTES / 1024 / 1024)} Mo maximum)`
        : err.code && String(err.code).startsWith("LIMIT_") ? "Envoi invalide" : (err.message || "Fichier invalide");
      res.status(400).json({ error: msg });
    });
  }

  async function publishStatus(req, res) {
    const file = req.file || null;
    let uploaded = null;
    let cfg = null;
    let slot = null;       // place réservée dans le quota vidéo du jour
    let slotUsed = false;  // true une fois le statut enregistré
    // Identité = jeton, jamais le corps de la requête. Route admin (req.asOfficial posé par withAdmin) = compte officiel.
    const asOfficial = req.asOfficial === true;
    const me = asOfficial ? OFFICIAL : String(req.user.id);
    try {
      if (!asOfficial && me === OFFICIAL) {
        return res.status(403).json({ error: "Les statuts officiels se publient depuis le panneau d'administration" });
      }
      const body = req.body || {};
      const content = clean(body.content);
      // Statut officiel : toujours « public » (visible par tout le monde), quoi que dise la requête
      const visibility = asOfficial ? "public" : (body.visibility == null || body.visibility === "" ? "friends" : String(body.visibility));
      if (!VISIBILITIES.has(visibility)) return res.status(400).json({ error: "Visibilité invalide (friends ou public)" });

      let type;
      if (file) {
        const kind = await sniffKind(file.path);
        const mime = String(file.mimetype || "").toLowerCase();
        const declared = IMAGE_MIMES.has(mime) ? "image" : VIDEO_MIMES.has(mime) ? "video" : null;
        if (!kind || kind !== declared) return res.status(400).json({ error: "Fichier invalide ou corrompu" });
        type = kind;
        if (body.type && body.type !== type) return res.status(400).json({ error: "Type de statut incohérent" });
        if (type === "image" && file.size > IMAGE_MAX_BYTES) {
          return res.status(400).json({ error: `Photo trop lourde (${Math.round(IMAGE_MAX_BYTES / 1024 / 1024)} Mo maximum)` });
        }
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

        // Quota vérifié par le serveur AVANT l'envoi à Cloudinary (réservation atomique)
        if (type === "video") {
          slot = await reserveVideoSlot(me);
          if (!slot) {
            return res.status(429).json({
              error: `Limite atteinte : ${MAX_VIDEOS_PER_DAY} vidéos de statut par jour`,
              code: "video_quota",
            });
          }
        }

        try {
          uploaded = await cloudinaryUpload(cfg, file.path, file.mimetype, type);
        } catch (e) {
          console.error("status upload", e.message);
          return res.status(502).json({ error: "Envoi du média impossible, réessaie" });
        }
        if (type === "video" && uploaded.duration > VIDEO_MAX_SECS + 1) {
          return res.status(400).json({ error: `Vidéo trop longue (${VIDEO_MAX_SECS} secondes maximum)` });
        }
        if (type === "video" && uploaded.bytes > VIDEO_STORED_MAX_BYTES) {
          return res.status(400).json({ error: "Vidéo trop lourde même après compression, essaie une vidéo plus courte" });
        }
        if (type === "image" && uploaded.bytes > IMAGE_STORED_TARGET_BYTES) {
          console.warn(`[statuts] photo stockée à ${Math.round(uploaded.bytes / 1024)} Ko (objectif ${IMAGE_STORED_TARGET_BYTES / 1024} Ko)`);
        }
      }

      const id = uid();
      const created = now();
      const bg = COLOR_RE.test(body.background_color || "") ? body.background_color : "#5B3CF0";
      const fg = COLOR_RE.test(body.text_color || "") ? body.text_color : "#FFFFFF";
      await query(
        `INSERT INTO statuses (id, user_id, type, media_url, media_public_id, content, background_color, text_color, created_at, expires_at, visibility)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id, me, type,
          uploaded ? uploaded.url : null,
          uploaded ? uploaded.publicId : null,
          content || null,
          type === "text" ? bg : null,
          type === "text" ? fg : null,
          created, created + STATUS_TTL_SECS,
          visibility,
        ]
      );
      uploaded = null; // enregistré : ne plus le supprimer
      slotUsed = true; // la vidéo compte dans le quota (même si elle est supprimée ensuite)
      const row = await queryOne("SELECT * FROM statuses WHERE id = $1", [id]);
      res.status(201).json({ status: out(row, me, 0) });
      // Prévenir les amis (hors compte officiel) – sans bloquer la réponse, jamais d'erreur pour l'auteur
      if (notify && me !== OFFICIAL) {
        (async () => {
          const friends = (await query(`${FRIEND_IDS_SQL} LIMIT 500`, [me])).rows.map((r) => Object.values(r)[0]);
          if (!friends.length) return;
          const who = String(req.user.firstname || req.user.username || "Un ami").trim();
          await notify({
            to: friends, actorId: me, category: "status_new", type: "status_new", statusId: id,
            body: type === "text" ? content : (content || (type === "video" ? "Vidéo" : "Photo")),
            // Une seule notification par ami et par jour et par auteur, même s'il publie plusieurs statuts
            dedupe: "status_new:" + me + ":" + quotaDay(),
            push: { title: who + " a publié un statut", body: "Touche pour le voir", url: "/?open=status&id=" + encodeURIComponent(id), tag: "status-new-" + me, icon: notifIcon(req.user) },
            pushOpts: { ttl: 3 * 3600, urgency: "low" },
          });
        })().catch((e) => console.warn("status notify:", e.message));
      }
    } catch (e) {
      console.error("status create", e);
      res.status(500).json({ error: "Erreur serveur" });
    } finally {
      // Média envoyé mais ligne non créée : on le retire de Cloudinary
      if (uploaded && cfg) cloudinaryDestroy(cfg, uploaded.publicId, req.file && /^video/.test(req.file.mimetype) ? "video" : "image").catch(() => {});
      // Publication ratée : la place du quota est rendue
      if (slot && !slotUsed) releaseVideoSlot(me, slot);
      if (file) fs.promises.unlink(file.path).catch(() => {});
    }
  }
  app.post("/api/statuses", withAuth, runUpload, publishStatus);

  // ===== Panneau d'administration : statuts officiels (session admin obligatoire) =====
  if (withAdmin) {
    app.post("/api/admin/statuses", withAdmin, runUpload, publishStatus);

    app.get("/api/admin/statuses", withAdmin, async (req, res) => {
      try {
        const rows = (await query(
          `SELECT s.*, ${LIKES_COLS("$1")},
                  (SELECT COUNT(*)::int FROM status_views v WHERE v.status_id = s.id) AS view_count
             FROM statuses s
            WHERE s.user_id = $1 AND s.expires_at > $2
            ORDER BY s.created_at DESC`,
          [OFFICIAL, now()]
        )).rows;
        res.json({ statuses: rows.map((r) => out(r, OFFICIAL, r.view_count)) });
      } catch (e) {
        console.error("admin statuses list", e);
        res.status(500).json({ error: "Erreur serveur" });
      }
    });

    app.delete("/api/admin/statuses/:id", withAdmin, async (req, res) => {
      try {
        const s = await queryOne("SELECT * FROM statuses WHERE id = $1 AND user_id = $2", [String(req.params.id), OFFICIAL]);
        if (!s) return res.status(404).json({ error: "Statut introuvable" });
        await query("UPDATE statuses SET expires_at = $1 WHERE id = $2", [now() - 1, s.id]);
        await purgeRow(s).catch((e) => console.warn("status purge:", e.message));
        res.json({ ok: true });
      } catch (e) {
        console.error("admin status delete", e);
        res.status(500).json({ error: "Erreur serveur" });
      }
    });
  }

  // ===== POST /api/statuses/:id/view : une seule vue par personne =====
  app.post("/api/statuses/:id/view", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id, me);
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
      const s = await getActive(req.params.id, me);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      if (String(s.user_id) !== me) return res.status(403).json({ error: "Accès refusé" });
      const rows = (await query(
        `SELECT v.viewed_at, u.id, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code,
                EXISTS (SELECT 1 FROM status_likes l WHERE l.status_id = v.status_id AND l.user_id = v.viewer_id) AS liked
           FROM status_views v JOIN users u ON u.id = v.viewer_id
          WHERE v.status_id = $1
          ORDER BY v.viewed_at DESC`,
        [s.id]
      )).rows;
      res.json({
        count: rows.length,
        like_count: Number(s.like_count) || 0,
        viewers: rows.map((r) => ({ user: publicUser(r), viewed_at: Number(r.viewed_at), liked: !!r.liked })),
      });
    } catch (e) {
      console.error("status views", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  // ===== J'aime : POST = aimer, DELETE = retirer (un seul J'aime par personne et par statut) =====
  async function likeCount(statusId) {
    const r = await queryOne("SELECT COUNT(*)::int AS n FROM status_likes WHERE status_id = $1", [statusId]);
    return r ? r.n : 0;
  }

  // ----- Répondre à un statut : la réponse arrive dans la messagerie de l'auteur -----
  // Ami → conversation normale ; inconnu (statut public) → « demande de message » à accepter ou refuser.
  const replyTimes = new Map(); // anti-spam : 10 réponses / minute / personne
  const REPLY_MAX_LEN = 1000;
  app.post("/api/statuses/:id/reply", withAuth, async (req, res) => {
    try {
      if (typeof deps.deliverStatusReply !== "function") return res.status(501).json({ error: "Indisponible" });
      const me = String(req.user.id);
      const text = String((req.body && req.body.text) || "").trim();
      if (!text) return res.status(400).json({ error: "Écris un message" });
      if (text.length > REPLY_MAX_LEN) return res.status(400).json({ error: "Message trop long (" + REPLY_MAX_LEN + " caractères maximum)" });

      const s = await getActive(req.params.id, me);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      if (String(s.user_id) === me) return res.status(400).json({ error: "Tu ne peux pas répondre à ton propre statut" });
      if (String(s.user_id) === OFFICIAL) return res.status(403).json({ error: "Ce compte ne reçoit pas de réponses" });

      const t = Date.now();
      const recent = (replyTimes.get(me) || []).filter((x) => t - x < 60000);
      if (recent.length >= 10) return res.status(429).json({ error: "Trop de réponses, réessaie dans une minute" });

      const owner = await queryOne("SELECT id, firstname, username, avatar_url, status_reply_policy FROM users WHERE id = $1", [s.user_id]);
      if (!owner) return res.status(404).json({ error: "Statut introuvable" });
      const policy = owner.status_reply_policy || "everyone";
      if (policy === "nobody") return res.status(403).json({ error: "Cette personne n'accepte pas les réponses à ses statuts", code: "replies_off" });
      if (policy === "friends") {
        const fr = await queryOne(
          `SELECT 1 AS ok FROM friendships WHERE status = 'accepted'
             AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))`,
          [me, owner.id]
        );
        if (!fr) return res.status(403).json({ error: "Seuls les amis de cette personne peuvent répondre à ses statuts", code: "replies_friends" });
      }

      const kind = s.type === "video" ? "🎥 Vidéo" : s.type === "image" ? "📷 Photo" : "";
      const cap = String(s.content || "").replace(/\s+/g, " ").trim().slice(0, 90);
      const preview = s.type === "text" ? cap : (kind + (cap ? " · " + cap : ""));

      const r = await deps.deliverStatusReply(req.user, owner, s, {
        id: typeof deps.cleanClientId === "function" ? deps.cleanClientId(req.body.id) : null,
        text, type: "text", replyStatusId: s.id, replyPreview: preview,
      });
      if (!r.duplicate) { recent.push(t); replyTimes.set(me, recent); }
      res.json({ ok: true, id: r.id, request: !!r.request, duplicate: r.duplicate || undefined });
    } catch (e) {
      if (e && e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("status reply", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  app.post("/api/statuses/:id/like", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id, me);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      if (String(s.user_id) === me) return res.status(400).json({ error: "Tu ne peux pas aimer ton propre statut" });
      // Clé primaire (status_id, user_id) : un second J'aime est ignoré
      const ins = await query(
        `INSERT INTO status_likes (status_id, user_id, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (status_id, user_id) DO NOTHING`,
        [s.id, me, now()]
      );
      res.json({ ok: true, liked: true, like_count: await likeCount(s.id) });
      // Seulement au premier J'aime (pas de doublon si on aime / retire / aime à nouveau) ; jamais pour soi-même
      if (notify && ins.rowCount === 1 && String(s.user_id) !== me && String(s.user_id) !== OFFICIAL) {
        const who = String(req.user.firstname || req.user.username || "Quelqu'un").trim();
        notify({
          to: [String(s.user_id)], actorId: me, category: "status_likes", type: "status_like", statusId: s.id,
          dedupe: "like:" + s.id + ":" + me,
          push: { title: who, body: "a aimé ton statut ❤️", url: "/?open=status&id=" + encodeURIComponent(s.id), tag: "status-like-" + s.id, icon: notifIcon(req.user) },
          pushOpts: { ttl: 6 * 3600, urgency: "low" },
        }).catch(() => {});
      }
    } catch (e) {
      console.error("status like", e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  app.delete("/api/statuses/:id/like", withAuth, async (req, res) => {
    try {
      const me = String(req.user.id);
      const s = await getActive(req.params.id, me);
      if (!s || !(await canSee(me, s))) return res.status(404).json({ error: "Statut introuvable" });
      await query("DELETE FROM status_likes WHERE status_id = $1 AND user_id = $2", [s.id, me]);
      res.json({ ok: true, liked: false, like_count: await likeCount(s.id) });
    } catch (e) {
      console.error("status unlike", e);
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
