/**
 * Align API – Render (Express + PostgreSQL)
 * Auth Google + Facebook + Align (pseudo/mot de passe) + Postgres + Médias sur Cloudinary
 */

import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { fileURLToPath } from "url";
import pg from "pg";
import { v4 as uuidv4 } from "uuid";
import webpush from "web-push";
import { v2 as cloudinary } from "cloudinary";
import { registerNotificationRoutes, ensureNotificationSchema, extractMentions } from "./notifications-api.js";
import { registerStatusRoutes, ensureStatusSchema, statusFileFilter, STATUS_MAX_BYTES } from "./status-api.js";
import { registerAdminRoutes, OFFICIAL_ID } from "./admin-api.js";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// ========== WEB PUSH (VAPID) ==========
const VAPID_PUBLIC = (process.env.VAPID_PUBLIC_KEY || "").trim();
const VAPID_PRIVATE = (process.env.VAPID_PRIVATE_KEY || "").trim();
const VAPID_SUBJECT = (process.env.VAPID_SUBJECT || "mailto:admin@align.app").trim();
if (VAPID_PUBLIC && VAPID_PRIVATE) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
  console.log("Web Push VAPID configuré");
} else {
  console.warn("VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY manquants → push désactivé");
}

async function sendPushToUsers(userIds, payload, opts) {
  if (!VAPID_PUBLIC || !VAPID_PRIVATE || !userIds || !userIds.length) {
    console.warn("sendPushToUsers: VAPID ou userIds manquant");
    return { attempted: 0, delivered: 0 };
  }
  const ids = [...new Set(userIds.filter(Boolean).map(String))];
  if (!ids.length) return { attempted: 0, delivered: 0 };
  let delivered = 0;
  let attempted = 0;
  try {
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(",");
    const subs = await query(
      `SELECT * FROM push_subscriptions WHERE user_id IN (${placeholders})`,
      ids
    );
    const rows = subs.rows || [];
    attempted = rows.length;
    const body = JSON.stringify(payload);
    // Options facultatives (TTL / urgence) : sans elles, l'envoi est identique à avant (messages privés inclus)
    const sendOpts = opts ? { TTL: opts.ttl, urgency: opts.urgency } : undefined;
    await Promise.all(
      rows.map(async (s) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: s.endpoint,
              keys: { p256dh: s.p256dh, auth: s.auth },
            },
            body,
            sendOpts
          );
          delivered++;
        } catch (err) {
          const code = err && (err.statusCode || err.status);
          if (code === 404 || code === 410) {
            await query("DELETE FROM push_subscriptions WHERE endpoint = $1", [s.endpoint]).catch(() => {});
            console.warn("push expired, removed", s.endpoint.slice(0, 50));
          } else {
            console.warn("push fail", code || err.message, err.body || "");
          }
        }
      })
    );
  } catch (e) {
    console.warn("sendPushToUsers", e.message);
  }
  return { attempted, delivered };
}

// ========== DATABASE ==========
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
});

async function query(text, params = []) {
  const res = await pool.query(text, params);
  return res;
}

async function queryOne(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows[0] || null;
}

// ========== HELPERS ==========
function uid() {
  return uuidv4().replace(/-/g, "").slice(0, 16);
}

function personalCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function now() {
  return Math.floor(Date.now() / 1000);
}

// ========== MIDDLEWARE ==========
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "10mb" }));

// ========== CLOUDINARY (photos, vidéos, vocaux – privés et groupes) ==========
// Variables Render : soit CLOUDINARY_URL=cloudinary://API_KEY:API_SECRET@CLOUD_NAME
// soit CLOUDINARY_CLOUD_NAME + CLOUDINARY_API_KEY + CLOUDINARY_API_SECRET.
// Optionnel : CLOUDINARY_FOLDER (dossier racine, "align" par défaut).
const CLOUDINARY_FOLDER = (process.env.CLOUDINARY_FOLDER || "align").trim().replace(/^\/+|\/+$/g, "") || "align";
const CLOUDINARY_OK = (() => {
  if ((process.env.CLOUDINARY_URL || "").trim()) {
    cloudinary.config({ secure: true }); // le SDK lit CLOUDINARY_URL tout seul
    return true;
  }
  const cloud_name = (process.env.CLOUDINARY_CLOUD_NAME || "").trim();
  const api_key = (process.env.CLOUDINARY_API_KEY || "").trim();
  const api_secret = (process.env.CLOUDINARY_API_SECRET || "").trim();
  if (cloud_name && api_key && api_secret) {
    cloudinary.config({ cloud_name, api_key, api_secret, secure: true });
    return true;
  }
  return false;
})();
console.log(CLOUDINARY_OK ? "Cloudinary configuré" : "⚠️ Cloudinary NON configuré – les envois de médias seront refusés");

// Sous-dossiers autorisés (le client envoie "space", "private" ou "avatar")
const MEDIA_FOLDERS = { space: "groupes", private: "prives", avatar: "avatars" };
const MEDIA_MAX_BYTES = 25 * 1024 * 1024; // 25 MB

/** image/* → "image" ; audio/* et vidéo/* → "video" (Cloudinary range les vocaux dans /video/) */
function mediaResourceType(file) {
  const mime = (file.mimetype || "").toLowerCase();
  const name = (file.originalname || "").toLowerCase();
  if (mime.startsWith("image/") || /\.(jpe?g|png|gif|webp|bmp|heic)$/.test(name)) return "image";
  if (mime.startsWith("video/") || mime.startsWith("audio/") ||
      /\.(mp4|webm|mov|m4v|3gp|ogg|oga|opus|mp3|m4a|wav|aac)$/.test(name)) return "video";
  return null;
}

function uploadBufferToCloudinary(buffer, options) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
    stream.end(buffer);
  });
}

// ========== AVATARS : jamais d'image brute dans la base ==========
// Une photo de profil envoyée en "data:image/...;base64,..." pèse 100 à 400 Ko. Stockée telle quelle dans Neon, elle était
// relue à chaque requête (profil, messages, notifications…) et faisait exploser les transferts réseau. On la range sur
// Cloudinary (256×256) et on ne garde en base que l'adresse https (~100 octets). Si Cloudinary est indisponible, on garde
// l'ancienne valeur (rien n'est perdu) et la migration réessaie au prochain démarrage.
const AVATAR_DATA_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
async function normalizeAvatar(value) {
  if (typeof value !== "string" || !value.startsWith("data:")) return value;
  const m = AVATAR_DATA_RE.exec(value);
  if (!m || !CLOUDINARY_OK) return value;
  try {
    const buf = Buffer.from(m[1].replace(/\s+/g, ""), "base64");
    if (!buf.length || buf.length > 8 * 1024 * 1024) return value;
    const r = await uploadBufferToCloudinary(buf, {
      folder: `${CLOUDINARY_FOLDER}/${MEDIA_FOLDERS.avatar}`,
      resource_type: "image",
      format: "jpg",
      transformation: [{ width: 256, height: 256, crop: "fill", gravity: "auto", quality: "auto" }],
    });
    return r && r.secure_url ? r.secure_url : value;
  } catch (e) {
    console.warn("avatar → Cloudinary impossible, ancienne valeur conservée :", e.message);
    return value;
  }
}

let avatarMigrationRunning = false;
async function migrateHeavyAvatars() {
  if (avatarMigrationRunning) return { users: 0, spaces: 0, chats: 0 };
  avatarMigrationRunning = true;
  const done = { users: 0, spaces: 0, chats: 0 };
  try {
    for (const [table, key] of [["users", "id"], ["spaces", "id"]]) {
      const rows = (await query(`SELECT ${key} AS k FROM ${table} WHERE avatar_url LIKE 'data:%' LIMIT 500`)).rows;
      for (const r of rows) {
        const cur = await queryOne(`SELECT avatar_url FROM ${table} WHERE ${key} = $1`, [r.k]);
        if (!cur || !String(cur.avatar_url || "").startsWith("data:")) continue;
        const next = await normalizeAvatar(cur.avatar_url);
        if (next && !String(next).startsWith("data:")) {
          await query(`UPDATE ${table} SET avatar_url = $1 WHERE ${key} = $2 AND avatar_url = $3`, [next, r.k, cur.avatar_url]);
          done[table]++;
        }
      }
    }
    // Copie de l'avatar de l'autre personne dans private_chats : simple secours, la liste relit l'avatar actuel de l'utilisateur
    const c = await query("UPDATE private_chats SET other_avatar = NULL WHERE other_avatar LIKE 'data:%'").catch(() => null);
    done.chats = c && c.rowCount ? c.rowCount : 0;
    if (done.users || done.spaces || done.chats) console.log("[avatars] migration :", JSON.stringify(done));
  } catch (e) {
    console.warn("migration avatars :", e.message);
  } finally {
    avatarMigrationRunning = false;
  }
  return done;
}

// Les fichiers restent en mémoire le temps de l'envoi : plus rien n'est écrit sur le disque Render
const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MEDIA_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (mediaResourceType(file)) cb(null, true);
    else cb(new Error("Format non supporté (image, vidéo ou vocal uniquement)"));
  },
}).single("file");

// Anciens fichiers locaux (messages envoyés avant Cloudinary) – lecture seule, MIME correct pour Samsung
const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
app.use("/uploads", express.static(uploadsDir, {
  setHeaders: (res, filePath) => {
    const lower = (filePath || "").toLowerCase();
    // Samsung <audio> refuse souvent video/webm → on force audio/webm pour .webm
    // (les vidéos webm restent lisibles via <video> qui accepte audio/webm aussi)
    if (lower.endsWith(".webm") || lower.endsWith(".weba")) {
      res.setHeader("Content-Type", "audio/webm");
    } else if (lower.endsWith(".ogg") || lower.endsWith(".oga")) {
      res.setHeader("Content-Type", "audio/ogg");
    } else if (lower.endsWith(".mp3")) {
      res.setHeader("Content-Type", "audio/mpeg");
    } else if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) {
      res.setHeader("Content-Type", "video/mp4");
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  }
}));

// Serve frontend (static files) – everything is at root
const publicDir = __dirname;
app.use(express.static(publicDir));

// Stockage disque temporaire utilisé uniquement par les statuts (status-api.js, qui gère son propre envoi)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname) || "";
    cb(null, `${unique}${ext}`);
  },
});

// Auth middleware
const WAITLIST_ALLOWED = new Set([
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "GET /api/push/vapid-public",
  "POST /api/push/subscribe",
  "DELETE /api/push/subscribe",
  "POST /api/push/test",
  "POST /api/device",
]);
const WAITLIST_MAX = Number(process.env.WAITLIST_MAX || 5000);

// ========== PRÉSENCE (en ligne / dernière connexion) ==========
const PRESENCE_ONLINE_SECS = 70; // en ligne si activité < 70 s
const presenceCache = new Map(); // userId -> dernier enregistrement (limite les écritures)

const activityDay = new Map(); // userId -> dernier jour (UTC) enregistré dans user_activity_daily
function recordDailyActivity(userId) {
  const day = new Date().toISOString().slice(0, 10);
  if (activityDay.get(userId) === day) return;
  activityDay.set(userId, day);
  if (activityDay.size > 50000) activityDay.clear();
  query("INSERT INTO user_activity_daily (user_id, day) VALUES ($1, $2::date) ON CONFLICT DO NOTHING", [userId, day]).catch(() => { activityDay.delete(userId); });
}

function touchPresence(userId) {
  recordDailyActivity(userId);
  const t = Date.now();
  if (t - (presenceCache.get(userId) || 0) < 20000) return;
  presenceCache.set(userId, t);
  query("UPDATE users SET last_seen = $1, presence_off = 0 WHERE id = $2", [now(), userId]).catch(() => {});
}

function presenceInfo(lastSeen, off) {
  if (!lastSeen) return { online: false, lastSeenAgo: null };
  const ago = Math.max(0, now() - Number(lastSeen));
  return { online: !Number(off) && ago < PRESENCE_ONLINE_SECS, lastSeenAgo: ago };
}

/** Qui a bloqué qui entre deux utilisateurs */
async function blockState(me, other) {
  const rows = (await query(
    `SELECT blocker_id FROM user_blocks
      WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`,
    [me, other]
  )).rows;
  return {
    byMe: rows.some((r) => String(r.blocker_id) === String(me)),
    me: rows.some((r) => String(r.blocker_id) === String(other)),
  };
}

async function withAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const token = auth.slice(7);
  const tokenHash = await hashToken(token);

  const session = await queryOne(
    "SELECT user_id, expires_at FROM sessions WHERE token = $1",
    [tokenHash]
  );

  if (!session || session.expires_at < now()) {
    return res.status(401).json({ error: "Session expired" });
  }

  const user = await queryOne(
    `SELECT u.*, (w.user_id IS NOT NULL) AS waitlisted
       FROM users u LEFT JOIN waitlist w ON w.user_id = u.id
      WHERE u.id = $1`,
    [session.user_id]
  );
  if (!user) return res.status(401).json({ error: "User not found" });

  // Liste d'attente : seulement les paramètres (me, déconnexion, notifications) + 1ère création du profil
  if (user.waitlisted) {
    const path = String(req.originalUrl || "").split("?")[0];
    const key = `${req.method} ${path}`;
    const profileSetup = key === "PUT /api/profile" && !user.username;
    if (!WAITLIST_ALLOWED.has(key) && !profileSetup) {
      return res.status(403).json({
        error: "Tu es sur liste d'attente : Align ouvre bientôt dans ton pays.",
        code: "waitlist",
      });
    }
  }

  req.user = user;
  req.token = token;

  // Présence : toute requête faite app ouverte (au premier plan) = « en ligne »
  const pPath = String(req.originalUrl || "").split("?")[0];
  if (req.headers["x-align-bg"] !== "1" && pPath !== "/api/presence/offline" && pPath !== "/api/auth/logout") {
    touchPresence(user.id);
  }
  next();
}


 // ========== AUTH ==========

app.get("/api/auth/google", async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const apiUrl = process.env.API_URL;

  if (!clientId || !apiUrl) {
    console.error("Configuration Google manquante :", {
      clientIdPresent: !!clientId,
      apiUrlPresent: !!apiUrl,
    });
    return res.status(500).send("Configuration de connexion manquante.");
  }

  const redirectUri = `${apiUrl}/api/auth/callback`;

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    access_type: "online",
    prompt: "select_account",
  });

  // Jeton pays signé (fourni par Vercel via le frontend) : gardé 10 min dans un cookie
  if (typeof req.query.geo === "string" && req.query.geo.length <= 300) {
    appendCookie(res, `${GEO_COOKIE}=${encodeURIComponent(req.query.geo)}; Max-Age=600; ${cookieFlags()}`);
  }

  // Liaison Facebook → Google : uniquement si ?link=<jeton> est fourni
  const linkParam = typeof req.query.link === "string" ? req.query.link : "";
  if (linkParam) {
    try {
      const linkHash = await hashToken(linkParam);
      const lr = await queryOne(
        "SELECT 1 FROM auth_link_requests WHERE token_hash = $1 AND expires_at > $2",
        [linkHash, now()]
      );
      if (!lr) return res.redirect(`${process.env.FRONTEND_URL}?error=link_expired`);
      const state = await createOAuthState("google", { linkTokenHash: linkHash });
      setStateCookie(res, state);
      params.set("state", state);
    } catch (err) {
      console.error("Erreur liaison Google :", { message: err.message });
      return res.redirect(`${process.env.FRONTEND_URL}?error=server`);
    }
  }

  res.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
  );
});

app.get("/api/auth/callback", async (req, res) => {
  const code = req.query.code;
  const frontend = process.env.FRONTEND_URL;
  const apiUrl = process.env.API_URL;

  if (!frontend || !apiUrl) {
    console.error("FRONTEND_URL ou API_URL manquant.");
    return res.status(500).send("Configuration du serveur incomplète.");
  }

  if (req.query.error) {
    console.error("Google a refusé la connexion :", req.query.error);
    return res.redirect(
      `${frontend}?error=${encodeURIComponent(req.query.error)}`
    );
  }

  if (!code || typeof code !== "string") {
    console.error("Google n'a pas renvoyé de code de connexion.");
    return res.redirect(`${frontend}?error=no_code`);
  }

  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    console.error("GOOGLE_CLIENT_ID ou GOOGLE_CLIENT_SECRET manquant.");
    return res.redirect(`${frontend}?error=oauth_config`);
  }

  const redirectUri = `${apiUrl}/api/auth/callback`;

  try {
    // Pays (adresse IP) : utilisé uniquement si un NOUVEAU compte doit être créé
    const geoToken = readCookie(req, GEO_COOKIE);
    appendCookie(res, `${GEO_COOKIE}=; Max-Age=0; ${cookieFlags()}`);

    // Mode liaison (uniquement si Google renvoie un état) : on vérifie l'anti-CSRF
    let linkState = null;
    if (typeof req.query.state === "string" && req.query.state) {
      linkState = await consumeOAuthState(req, res, "google");
      if (!linkState || !linkState.link_token_hash) {
        return res.redirect(`${frontend}?error=invalid_state`);
      }
    }

    const tokenRes = await fetch(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          code,
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      }
    );

    const tokens = await tokenRes.json();

    if (!tokenRes.ok || !tokens.access_token) {
      // Diagnostic sans afficher le secret ni le code de connexion.
      console.error("Erreur échange Google :", {
        status: tokenRes.status,
        error: tokens.error || "unknown_error",
        description: tokens.error_description || "Aucune description",
      });

      return res.redirect(`${frontend}?error=token_failed`);
    }

    const userRes = await fetch(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
      }
    );

    if (!userRes.ok) {
      console.error("Impossible de récupérer le profil Google :", {
        status: userRes.status,
      });
      return res.redirect(`${frontend}?error=userinfo_failed`);
    }

    const gUser = await userRes.json();

    if (!gUser.email) {
      console.error("Le profil Google ne contient pas d'adresse e-mail.");
      return res.redirect(`${frontend}?error=no_email`);
    }

    let user = await queryOne(
      "SELECT * FROM users WHERE email = $1",
      [gUser.email]
    );

    // Liaison Facebook : le compte Google connecté DOIT être le compte visé.
    // Contrôle fait avant toute création de compte.
    if (linkState) {
      const lr = await queryOne(
        "SELECT * FROM auth_link_requests WHERE token_hash = $1 AND expires_at > $2",
        [linkState.link_token_hash, now()]
      );
      if (!lr || !user || lr.target_user_id !== user.id) {
        return res.redirect(`${frontend}?error=link_mismatch`);
      }
      const other = await queryOne(
        "SELECT provider_user_id FROM auth_identities WHERE provider = $1 AND user_id = $2",
        [lr.provider, user.id]
      );
      if (other && other.provider_user_id !== lr.provider_user_id) {
        return res.redirect(`${frontend}?error=facebook_other_account`);
      }
      await query(
        `INSERT INTO auth_identities (provider, provider_user_id, user_id, email)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [lr.provider, lr.provider_user_id, user.id, lr.email]
      );
      await query("DELETE FROM auth_link_requests WHERE token_hash = $1", [lr.token_hash]);
    }

    if (!user) {
      const dec = await seatDecision(geoToken);
      if (dec.gate === "geo_failed") return res.redirect(`${frontend}?error=geo_failed`);
      if (dec.gate && (await waitlistIsFull())) return res.redirect(`${frontend}?error=waitlist_full`);

      const id = uid();
      const pcode = personalCode();

      await query(
        `INSERT INTO users
          (id, email, firstname, avatar_url, personal_code)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          gUser.email,
          gUser.given_name || "",
          gUser.picture || "",
          pcode,
        ]
      );

      await placeNewUser(id, dec.country, dec.gate);
      sendWelcomeSweep(id); // message de bienvenue (sans attendre)

      user = await queryOne(
        "SELECT * FROM users WHERE id = $1",
        [id]
      );
    }

    if (!user) {
      throw new Error("Utilisateur introuvable après création.");
    }

    const sessionToken = uuidv4() + uuidv4();
    const tokenHash = await hashToken(sessionToken);
    const expires = now() + 60 * 60 * 24 * 30;

    await query(
      `INSERT INTO sessions (token, user_id, expires_at)
       VALUES ($1, $2, $3)`,
      [tokenHash, user.id, expires]
    );

    // Le jeton est transmis au frontend pour initialiser la session.
    const isNew = user.username ? "0" : "1";

    return res.redirect(
      `${frontend}?token=${encodeURIComponent(sessionToken)}&new=${isNew}`
    );
  } catch (err) {
    // Ne jamais journaliser les secrets ou les jetons.
    console.error("Erreur serveur pendant la connexion Google :", {
      message: err.message,
    });

    return res.redirect(`${frontend}?error=server`);
  }
});



// ========== PAYS AUTORISÉS + PLACES LIMITÉES ==========
// Il n'est exigé que pour CRÉER un compte : les comptes existants ne sont jamais bloqués.
// Le pays vient de Vercel (/api/geo), signé avec GEO_SECRET : impossible à falsifier depuis le navigateur.
const GEO_COOKIE = "align_geo";

function verifyGeoToken(token) {
  try {
    const secret = process.env.GEO_SECRET;
    if (!secret || typeof token !== "string" || token.length > 300) return null;
    const [country, exp, sig] = token.split(".");
    if (!/^[A-Z]{2}$/.test(country) || !/^\d+$/.test(exp) || Number(exp) < now()) return null;
    const expected = crypto.createHmac("sha256", secret).update(`${country}.${exp}`).digest("hex");
    return safeEqual(sig || "", expected) ? country : null;
  } catch {
    return null;
  }
}

// null = OK ; sinon "geo_failed" | "region_closed" | "region_full"
async function seatCheck(country) {
  if (!country) return "geo_failed";
  const lim = await queryOne("SELECT max_users FROM app_limits WHERE country = $1", [country]);
  if (!lim) return "region_closed";
  const c = await queryOne("SELECT COUNT(*)::int AS n FROM user_countries WHERE country = $1", [country]);
  return c.n >= lim.max_users ? "region_full" : null;
}

// Réserve une place de façon atomique (verrou) pour éviter de dépasser la limite
async function claimSeat(userId, country) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('align_seats'))");
    const lim = await client.query("SELECT max_users FROM app_limits WHERE country = $1", [country]);
    const cnt = await client.query("SELECT COUNT(*)::int AS n FROM user_countries WHERE country = $1", [country]);
    if (!lim.rows[0] || cnt.rows[0].n >= lim.rows[0].max_users) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query("INSERT INTO user_countries (user_id, country) VALUES ($1, $2)", [userId, country]);
    await client.query("COMMIT");
    return true;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Place un nouveau compte : actif si une place est libre dans son pays, sinon liste d'attente.
// Retourne "active" ou "waitlist".
async function placeNewUser(userId, country, gate) {
  if (!gate && (await claimSeat(userId, country))) return "active";
  await query(
    "INSERT INTO waitlist (user_id, country) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [userId, country]
  );
  return "waitlist";
}

async function waitlistIsFull() {
  const c = await queryOne("SELECT COUNT(*)::int AS n FROM waitlist");
  return c.n >= WAITLIST_MAX;
}

// Décision pour un NOUVEAU compte : jeton pays valide + pays autorisé + place disponible
async function seatDecision(token) {
  const country = verifyGeoToken(token);
  if (!country) return { gate: "geo_failed", country: null };
  return { gate: await seatCheck(country), country };
}

const GEO_MESSAGES = {
  geo_failed: "Impossible de vérifier ton pays. Réessaie.",
  region_closed: "Align n'est pas encore disponible dans ton pays.",
  region_full: "Les places sont complètes pour ton pays. Reviens bientôt !",
};

// ========== OAUTH : état anti-CSRF, liaison de comptes, Facebook ==========
const OAUTH_COOKIE = "align_oauth_state";
const FB_GRAPH = (process.env.FACEBOOK_GRAPH_VERSION || "v23.0").trim();

function randomToken() {
  return crypto.randomBytes(32).toString("hex");
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > -1 && part.slice(0, i).trim() === name) {
      return decodeURIComponent(part.slice(i + 1).trim());
    }
  }
  return null;
}

function cookieFlags() {
  return `Path=/api/auth; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}

function appendCookie(res, cookie) {
  const prev = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", [].concat(prev || [], cookie));
}

function setStateCookie(res, value) {
  appendCookie(res, `${OAUTH_COOKIE}=${value}; Max-Age=600; ${cookieFlags()}`);
}

function clearStateCookie(res) {
  appendCookie(res, `${OAUTH_COOKIE}=; Max-Age=0; ${cookieFlags()}`);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function purgeOAuthRows() {
  const t = now();
  await query("DELETE FROM oauth_states WHERE expires_at < $1", [t]).catch(() => {});
  await query("DELETE FROM auth_link_requests WHERE expires_at < $1", [t]).catch(() => {});
}

// Crée un état à usage unique (10 min). Retourne la valeur brute (jamais stockée en clair).
async function createOAuthState(provider, { linkTokenHash = null, linkUserId = null, raw = null } = {}) {
  await purgeOAuthRows();
  const state = raw || randomToken();
  await query(
    `INSERT INTO oauth_states (state_hash, provider, link_token_hash, link_user_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [await hashToken(state), provider, linkTokenHash, linkUserId, now() + 600]
  );
  return state;
}

// Vérifie état = cookie du navigateur + ligne en base valide, puis la consomme.
async function consumeOAuthState(req, res, provider) {
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const cookie = readCookie(req, OAUTH_COOKIE);
  clearStateCookie(res);
  if (!state || !cookie || !safeEqual(state, cookie)) return null;
  const h = await hashToken(state);
  const row = await queryOne(
    "DELETE FROM oauth_states WHERE state_hash = $1 AND provider = $2 AND expires_at > $3 RETURNING *",
    [h, provider, now()]
  );
  return row || null;
}

async function issueSession(userId) {
  const sessionToken = uuidv4() + uuidv4();
  await query(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)`,
    [await hashToken(sessionToken), userId, now() + 60 * 60 * 24 * 30]
  );
  return sessionToken;
}

// E-mail technique pour les comptes Facebook sans e-mail (colonne users.email NOT NULL)
function isPlaceholderEmail(email) {
  return typeof email === "string" && email.endsWith(".invalid");
}
function publicEmail(email) {
  return isPlaceholderEmail(email) ? "" : email;
}

async function fbGet(pathname, params) {
  const url = `https://graph.facebook.com/${FB_GRAPH}/${pathname}?${new URLSearchParams(params).toString()}`;
  const r = await fetch(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) {
    // Jamais de jeton / secret dans les logs
    throw new Error(`Facebook ${pathname} : ${(data.error && data.error.message) || r.status}`);
  }
  return data;
}

app.get("/api/auth/facebook", async (req, res) => {
  if (process.env.FACEBOOK_LOGIN_ENABLED !== "true") return res.status(404).send("Indisponible");
  const appId = process.env.FACEBOOK_APP_ID;
  const apiUrl = process.env.API_URL;
  const frontend = process.env.FRONTEND_URL;

  if (!appId || !process.env.FACEBOOK_APP_SECRET || !apiUrl || !frontend) {
    console.error("Configuration Facebook manquante :", {
      appIdPresent: !!appId,
      secretPresent: !!process.env.FACEBOOK_APP_SECRET,
      apiUrlPresent: !!apiUrl,
      frontendUrlPresent: !!frontend,
    });
    return res.status(500).send("Configuration de connexion manquante.");
  }

  try {
    let state;
    if (typeof req.query.link_state === "string" && req.query.link_state) {
      // Liaison depuis un compte déjà connecté : état créé par /link-start
      const row = await queryOne(
        `SELECT 1 FROM oauth_states
         WHERE state_hash = $1 AND provider = 'facebook' AND link_user_id IS NOT NULL AND expires_at > $2`,
        [await hashToken(req.query.link_state), now()]
      );
      if (!row) return res.redirect(`${frontend}?error=link_expired`);
      state = req.query.link_state;
    } else {
      state = await createOAuthState("facebook");
    }

    setStateCookie(res, state);

    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: `${apiUrl}/api/auth/facebook/callback`,
      state,
      response_type: "code",
      scope: "public_profile,email",
    });
    return res.redirect(`https://www.facebook.com/${FB_GRAPH}/dialog/oauth?${params.toString()}`);
  } catch (err) {
    console.error("Erreur démarrage Facebook :", { message: err.message });
    return res.redirect(`${frontend}?error=server`);
  }
});

// Utilisateur déjà connecté : prépare le rattachement de Facebook à SON compte
app.post("/api/auth/facebook/link-start", withAuth, async (req, res) => {
  try {
    const apiUrl = process.env.API_URL;
    if (!apiUrl) return res.status(500).json({ error: "Configuration manquante" });
    const state = await createOAuthState("facebook", { linkUserId: req.user.id });
    res.json({ url: `${apiUrl}/api/auth/facebook?link_state=${encodeURIComponent(state)}` });
  } catch (err) {
    console.error("link-start :", { message: err.message });
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.get("/api/auth/facebook/callback", async (req, res) => {
  if (process.env.FACEBOOK_LOGIN_ENABLED !== "true") return res.status(404).send("Indisponible");
  const frontend = process.env.FRONTEND_URL;
  const apiUrl = process.env.API_URL;
  const appId = process.env.FACEBOOK_APP_ID;
  const appSecret = process.env.FACEBOOK_APP_SECRET;

  if (!frontend || !apiUrl || !appId || !appSecret) {
    return res.status(500).send("Configuration du serveur incomplète.");
  }

  try {
    // 1. Anti-CSRF : l'état doit correspondre au cookie du navigateur
    const st = await consumeOAuthState(req, res, "facebook");
    if (!st) return res.redirect(`${frontend}?error=invalid_state`);

    if (req.query.error) {
      return res.redirect(`${frontend}?error=${encodeURIComponent(String(req.query.error))}`);
    }
    const code = req.query.code;
    if (!code || typeof code !== "string") return res.redirect(`${frontend}?error=no_code`);

    // 2. Échange du code contre un jeton (côté serveur, avec le secret)
    const tok = await fbGet("oauth/access_token", {
      client_id: appId,
      client_secret: appSecret,
      redirect_uri: `${apiUrl}/api/auth/facebook/callback`,
      code,
    });
    const accessToken = tok.access_token;
    if (!accessToken) return res.redirect(`${frontend}?error=token_failed`);

    // 3. Vérification du jeton auprès de Facebook : valide + émis pour NOTRE application
    const dbg = await fbGet("debug_token", {
      input_token: accessToken,
      access_token: `${appId}|${appSecret}`,
    });
    if (!dbg.data || !dbg.data.is_valid || String(dbg.data.app_id) !== String(appId)) {
      console.error("Jeton Facebook refusé (invalide ou autre application).");
      return res.redirect(`${frontend}?error=token_failed`);
    }

    // 4. Profil minimal (appsecret_proof = preuve que l'appel vient de notre serveur)
    const proof = crypto.createHmac("sha256", appSecret).update(accessToken).digest("hex");
    const fb = await fbGet("me", {
      fields: "id,name,first_name,last_name,email,picture.width(200).height(200)",
      access_token: accessToken,
      appsecret_proof: proof,
    });
    const fbId = String(fb.id || "");
    if (!/^\d+$/.test(fbId) || String(dbg.data.user_id) !== fbId) {
      return res.redirect(`${frontend}?error=userinfo_failed`);
    }

    const email = typeof fb.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fb.email)
      ? fb.email.trim().toLowerCase()
      : null;
    const firstname = (fb.first_name || (fb.name || "").split(" ")[0] || "").slice(0, 80);
    const lastname = (fb.last_name || "").slice(0, 80);
    const pic = fb.picture && fb.picture.data && !fb.picture.data.is_silhouette ? fb.picture.data.url || "" : "";

    // 5a. Rattachement depuis un compte déjà connecté
    if (st.link_user_id) {
      const owner = await queryOne(
        "SELECT user_id FROM auth_identities WHERE provider = 'facebook' AND provider_user_id = $1",
        [fbId]
      );
      if (owner && owner.user_id !== st.link_user_id) {
        return res.redirect(`${frontend}?error=facebook_already_linked`);
      }
      const mine = await queryOne(
        "SELECT provider_user_id FROM auth_identities WHERE provider = 'facebook' AND user_id = $1",
        [st.link_user_id]
      );
      if (mine && mine.provider_user_id !== fbId) {
        return res.redirect(`${frontend}?error=facebook_other_account`);
      }
      await query(
        `INSERT INTO auth_identities (provider, provider_user_id, user_id, email)
         VALUES ('facebook', $1, $2, $3) ON CONFLICT DO NOTHING`,
        [fbId, st.link_user_id, email]
      );
      return res.redirect(`${frontend}?linked=facebook`);
    }

    // 5b. Utilisateur Facebook déjà connu
    const known = await queryOne(
      `SELECT u.* FROM auth_identities i JOIN users u ON u.id = i.user_id
       WHERE i.provider = 'facebook' AND i.provider_user_id = $1`,
      [fbId]
    );
    if (known) {
      const sessionToken = await issueSession(known.id);
      return res.redirect(
        `${frontend}?token=${encodeURIComponent(sessionToken)}&new=${known.username ? "0" : "1"}`
      );
    }

    // 5c. Même e-mail qu'un compte existant : pas de fusion automatique.
    //     On demande de prouver la propriété du compte existant (connexion Google).
    if (email) {
      const existing = await queryOne("SELECT id FROM users WHERE lower(email) = $1", [email]);
      if (existing) {
        await purgeOAuthRows();
        const linkToken = randomToken();
        await query(
          `INSERT INTO auth_link_requests
             (token_hash, provider, provider_user_id, email, target_user_id, expires_at)
           VALUES ($1, 'facebook', $2, $3, $4, $5)`,
          [await hashToken(linkToken), fbId, email, existing.id, now() + 600]
        );
        return res.redirect(`${frontend}?link=${encodeURIComponent(linkToken)}&provider=facebook`);
      }
    }

    // 5d. Nouveau compte (e-mail technique si Facebook n'en donne pas)
    const userEmail = email || `fb_${fbId}@facebook.invalid`;
    const id = uid();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let inserted = false;
      for (let i = 0; i < 5 && !inserted; i++) {
        try {
          await client.query("SAVEPOINT p");
          await client.query(
            `INSERT INTO users (id, email, firstname, lastname, avatar_url, personal_code)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [id, userEmail, firstname, lastname, pic, personalCode()]
          );
          inserted = true;
        } catch (e) {
          await client.query("ROLLBACK TO SAVEPOINT p");
          if (!(e.code === "23505" && /personal_code/.test(e.constraint || e.detail || ""))) throw e;
        }
      }
      if (!inserted) throw new Error("Code personnel indisponible");
      await client.query(
        `INSERT INTO auth_identities (provider, provider_user_id, user_id, email)
         VALUES ('facebook', $1, $2, $3)`,
        [fbId, id, email]
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    sendWelcomeSweep(id); // message de bienvenue (sans attendre)
    const sessionToken = await issueSession(id);
    return res.redirect(`${frontend}?token=${encodeURIComponent(sessionToken)}&new=1`);
  } catch (err) {
    console.error("Erreur serveur pendant la connexion Facebook :", { message: err.message });
    return res.redirect(`${frontend}?error=server`);
  }
});

app.get("/api/auth/me", withAuth, async (req, res) => {
  const u = req.user;

  let waitlist = null;
  if (u.waitlisted) {
    waitlist = await queryOne(
      `SELECT w.country,
              (SELECT COUNT(*)::int FROM waitlist x
                WHERE x.country = w.country
                  AND (x.created_at < w.created_at OR (x.created_at = w.created_at AND x.user_id <= w.user_id))) AS position,
              (SELECT COUNT(*)::int FROM waitlist x WHERE x.country = w.country) AS total
         FROM waitlist w WHERE w.user_id = $1`,
      [u.id]
    );
  }

  res.json({
    waitlist,
    id: u.id,
    email: publicEmail(u.email),
    firstname: u.firstname,
    lastname: u.lastname,
    username: u.username,
    bio: u.bio,
    avatar: u.avatar_url,
    personalCode: u.personal_code,
    ok: !!u.username,
  });
});

app.post("/api/auth/logout", withAuth, async (req, res) => {
  const tokenHash = await hashToken(req.token);

  await query(
    "DELETE FROM sessions WHERE token = $1",
    [tokenHash]
  );
  presenceCache.delete(req.user.id);
  await query("UPDATE users SET presence_off = 1 WHERE id = $1", [req.user.id]).catch(() => {});

  res.json({ ok: true });
});



// ========== AUTH ALIGN : pseudo + mot de passe + code de récupération ==========
// Aucun e-mail, aucun SMS, aucune dépendance : crypto.scrypt natif de Node.
const LOCAL_MAX_FAILS = 5;
const LOCAL_LOCK_SECONDS = 15 * 60;
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sans 0/O/1/I

function scryptKey(secret, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) =>
      e ? reject(e) : resolve(k)
    );
  });
}

async function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const key = await scryptKey(secret, salt);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

async function verifySecret(secret, stored) {
  try {
    const [, saltHex, keyHex] = String(stored).split("$");
    const expected = Buffer.from(keyHex, "hex");
    const key = await scryptKey(secret, Buffer.from(saltHex, "hex"));
    return expected.length === key.length && crypto.timingSafeEqual(expected, key);
  } catch {
    return false;
  }
}

let dummyHashPromise = null;
function dummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashSecret("align-dummy-secret");
  return dummyHashPromise;
}

function makeRecoveryCode() {
  let raw = "";
  for (let i = 0; i < 12; i++) raw += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
  return raw.match(/.{4}/g).join("-");
}

function normalizeRecoveryCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function clientIp(req) {
  return (String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "?";
}

// Limiteur par IP en mémoire (suffisant pour une instance ; aucun coût)
const ipHits = new Map();
function ipLimited(req, bucket, max, windowMs) {
  const key = `${bucket}:${clientIp(req)}`;
  const t = Date.now();
  const arr = (ipHits.get(key) || []).filter((x) => t - x < windowMs);
  arr.push(t);
  ipHits.set(key, arr);
  if (ipHits.size > 5000) {
    for (const [k, v] of ipHits) if (!v.length || t - v[v.length - 1] > windowMs) ipHits.delete(k);
  }
  return arr.length > max;
}

function validUsername(u) {
  return /^[A-Za-z0-9_.]{3,20}$/.test(u);
}

// Pseudos réservés au compte officiel (évite l'usurpation). Ne touche pas aux comptes déjà inscrits.
function isReservedUsername(u) {
  return /^(align|align[._]?(official|officiel|support|team|admin)|officiel[._]?align)$/i.test(String(u || "").trim());
}

async function findLocalAccount(username) {
  return queryOne(
    `SELECT u.id, l.password_hash, l.recovery_hash, l.fail_count, l.locked_until
     FROM users u JOIN auth_local l ON l.user_id = u.id
     WHERE lower(u.username) = lower($1)`,
    [username]
  );
}

async function registerLocalFailure(userId) {
  await query(
    `UPDATE auth_local SET
       fail_count = CASE WHEN fail_count + 1 >= $2 THEN 0 ELSE fail_count + 1 END,
       locked_until = CASE WHEN fail_count + 1 >= $2 THEN $3 ELSE locked_until END
     WHERE user_id = $1`,
    [userId, LOCAL_MAX_FAILS, now() + LOCAL_LOCK_SECONDS]
  );
}

function lockedMessage(row) {
  const min = Math.max(1, Math.ceil((row.locked_until - now()) / 60));
  return `Trop d'essais. Réessaie dans ${min} min.`;
}

app.post("/api/auth/local/register", async (req, res) => {
  try {
    if (ipLimited(req, "register", 10, 60 * 60 * 1000)) {
      return res.status(429).json({ error: "Trop de tentatives, réessaie plus tard." });
    }
    const username = String((req.body && req.body.username) || "").trim();
    const password = String((req.body && req.body.password) || "");

    if (!validUsername(username)) {
      return res.status(400).json({ error: "Pseudo : 3 à 20 caractères (lettres, chiffres, _ et .)" });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: "Mot de passe : 8 caractères minimum" });
    }
    if (await queryOne("SELECT 1 FROM users WHERE lower(username) = lower($1)", [username])) {
      return res.status(409).json({ error: "Ce pseudo est déjà pris" });
    }
    if (isReservedUsername(username)) {
      return res.status(400).json({ error: "Ce pseudo est réservé" });
    }

    // Pays autorisé + place disponible (avant tout calcul coûteux)
    const { gate, country } = await seatDecision(req.body && req.body.geoToken);
    if (gate === "geo_failed") {
      return res.status(403).json({ error: GEO_MESSAGES.geo_failed, code: gate });
    }
    // Pays non ouvert ou complet : le compte est créé mais mis en liste d'attente
    if (gate && (await waitlistIsFull())) {
      return res.status(403).json({ error: "La liste d'attente est complète pour le moment.", code: "waitlist_full" });
    }

    const id = uid();
    const recoveryCode = makeRecoveryCode();
    const passwordHash = await hashSecret(password);
    const recoveryHash = await hashSecret(normalizeRecoveryCode(recoveryCode));

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let inserted = false;
      for (let i = 0; i < 5 && !inserted; i++) {
        try {
          await client.query("SAVEPOINT p");
          await client.query(
            `INSERT INTO users (id, email, firstname, username, avatar_url, personal_code)
             VALUES ($1, $2, $3, $4, '', $5)`,
            [id, `${id}@align.invalid`, username, username, personalCode()]
          );
          inserted = true;
        } catch (e) {
          await client.query("ROLLBACK TO SAVEPOINT p");
          if (!(e.code === "23505" && /personal_code/.test(e.constraint || e.detail || ""))) throw e;
        }
      }
      if (!inserted) throw new Error("Code personnel indisponible");
      await client.query(
        `INSERT INTO auth_local (user_id, password_hash, recovery_hash) VALUES ($1, $2, $3)`,
        [id, passwordHash, recoveryHash]
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      if (e.code === "23505") return res.status(409).json({ error: "Ce pseudo est déjà pris" });
      throw e;
    } finally {
      client.release();
    }

    const placement = await placeNewUser(id, country, gate);
    sendWelcomeSweep(id); // message de bienvenue (sans attendre)

    const token = await issueSession(id);
    // Le code est renvoyé UNE SEULE FOIS ; seul son hachage est conservé.
    res.json({ token, recoveryCode, waitlist: placement === "waitlist" });
  } catch (err) {
    console.error("Erreur inscription Align :", { message: err.message });
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.post("/api/auth/local/login", async (req, res) => {
  try {
    if (ipLimited(req, "login", 30, 10 * 60 * 1000)) {
      return res.status(429).json({ error: "Trop de tentatives, réessaie plus tard." });
    }
    const username = String((req.body && req.body.username) || "").trim();
    const password = String((req.body && req.body.password) || "");
    if (!username || !password || password.length > 128) {
      return res.status(400).json({ error: "Pseudo et mot de passe requis" });
    }

    const row = await findLocalAccount(username);
    if (row && row.locked_until > now()) {
      return res.status(429).json({ error: lockedMessage(row) });
    }

    // Même coût de calcul que le compte existe ou non (pas de fuite par le temps de réponse)
    const ok = await verifySecret(password, row ? row.password_hash : await dummyHash());
    if (!row || !ok) {
      if (row) await registerLocalFailure(row.id);
      return res.status(401).json({ error: "Pseudo ou mot de passe incorrect" });
    }

    await query("UPDATE auth_local SET fail_count = 0, locked_until = 0 WHERE user_id = $1", [row.id]);
    res.json({ token: await issueSession(row.id) });
  } catch (err) {
    console.error("Erreur connexion Align :", { message: err.message });
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.post("/api/auth/local/recover", async (req, res) => {
  try {
    if (ipLimited(req, "recover", 15, 60 * 60 * 1000)) {
      return res.status(429).json({ error: "Trop de tentatives, réessaie plus tard." });
    }
    const username = String((req.body && req.body.username) || "").trim();
    const code = normalizeRecoveryCode(req.body && req.body.recoveryCode);
    const newPassword = String((req.body && req.body.newPassword) || "");

    if (!username || code.length !== 12) {
      return res.status(400).json({ error: "Pseudo et code de récupération requis" });
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: "Mot de passe : 8 caractères minimum" });
    }

    const row = await findLocalAccount(username);
    if (row && row.locked_until > now()) {
      return res.status(429).json({ error: lockedMessage(row) });
    }

    const ok = await verifySecret(code, row ? row.recovery_hash : await dummyHash());
    if (!row || !ok) {
      if (row) await registerLocalFailure(row.id);
      return res.status(401).json({ error: "Pseudo ou code de récupération incorrect" });
    }

    // Nouveau mot de passe + NOUVEAU code (l'ancien est invalidé) + déconnexion des autres appareils
    const newCode = makeRecoveryCode();
    const newPasswordHash = await hashSecret(newPassword);
    const newRecoveryHash = await hashSecret(normalizeRecoveryCode(newCode));
    await query(
      `UPDATE auth_local SET password_hash = $1, recovery_hash = $2, fail_count = 0, locked_until = 0
       WHERE user_id = $3`,
      [newPasswordHash, newRecoveryHash, row.id]
    );
    await query("DELETE FROM sessions WHERE user_id = $1", [row.id]);

    res.json({ token: await issueSession(row.id), recoveryCode: newCode });
  } catch (err) {
    console.error("Erreur récupération Align :", { message: err.message });
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// ========== PROFILE ==========
app.put("/api/profile", withAuth, async (req, res) => {
  const { firstname, lastname, username, bio, avatar } = req.body;

  if (!firstname || !username || username.length < 3) {
    return res.status(400).json({ error: "Prénom et username (min 3) obligatoires" });
  }

  const existing = await queryOne(
    "SELECT id FROM users WHERE username = $1 AND id != $2",
    [username, req.user.id]
  );
  if (existing) {
    return res.status(400).json({ error: "Ce username est déjà pris" });
  }
  if (
    isReservedUsername(username) &&
    String(req.user.id) !== OFFICIAL_ID &&
    String(username).toLowerCase() !== String(req.user.username || "").toLowerCase()
  ) {
    return res.status(400).json({ error: "Ce username est réservé" });
  }

  const avatarStored = await normalizeAvatar(avatar);
  await query(
    `UPDATE users SET firstname=$1, lastname=$2, username=$3, bio=$4, avatar_url=$5, updated_at=$6
     WHERE id=$7`,
    [
      firstname,
      lastname || "",
      username,
      bio || "",
      avatarStored || req.user.avatar_url,
      now(),
      req.user.id,
    ]
  );

  const user = await queryOne("SELECT * FROM users WHERE id = $1", [req.user.id]);
  res.json({
    id: user.id,
    email: publicEmail(user.email),
    firstname: user.firstname,
    lastname: user.lastname,
    username: user.username,
    bio: user.bio,
    avatar: user.avatar_url,
    personalCode: user.personal_code,
    ok: true,
  });
});

// ========== SPACES ==========
app.get("/api/spaces", withAuth, async (req, res) => {
  const result = await query(
    `SELECT s.* FROM spaces s
     JOIN space_members m ON m.space_id = s.id
     WHERE m.user_id = $1
     ORDER BY s.created_at DESC`,
    [req.user.id]
  );
  res.json({ spaces: result.rows });
});

// Limite : chaque personne ne peut créer qu'un seul espace
const MAX_SPACES_PER_USER = 1;
const SPACE_LIMIT_MSG = "Tu as déjà créé ton espace. Chaque personne peut en créer un seul.";
async function reachedSpaceLimit(userId) {
  const r = await query("SELECT COUNT(*)::int AS n FROM spaces WHERE owner_id = $1", [userId]);
  return r.rows[0].n >= MAX_SPACES_PER_USER;
}

app.post("/api/spaces", withAuth, async (req, res) => {
  try {
    const name = (req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Nom obligatoire" });
    if (await reachedSpaceLimit(req.user.id)) return res.status(403).json({ error: SPACE_LIMIT_MSG });

    const id = uid();
    const code = personalCode();
    const avatar = await normalizeAvatar(req.body.avatar || req.body.avatar_url || null);

    try {
      await query(
        "INSERT INTO spaces (id, name, description, code, owner_id, avatar_url) VALUES ($1, $2, $3, $4, $5, $6)",
        [id, name, req.body.description || "", code, req.user.id, avatar]
      );
    } catch (colErr) {
      // colonne avatar_url absente → insert sans
      await query(
        "INSERT INTO spaces (id, name, description, code, owner_id) VALUES ($1, $2, $3, $4, $5)",
        [id, name, req.body.description || "", code, req.user.id]
      );
    }
    await query(
      "INSERT INTO space_members (space_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [id, req.user.id]
    );

    res.json({ id, name, code, description: req.body.description || "", avatar_url: avatar });
  } catch (e) {
    console.error("create space", e);
    res.status(500).json({ error: e.message || "Erreur création espace" });
  }
});

app.post("/api/spaces/join", withAuth, async (req, res) => {
  const code = (req.body.code || "").trim();
  const space = await queryOne("SELECT * FROM spaces WHERE code = $1", [code]);
  if (!space) return res.status(404).json({ error: "Code invalide" });

  const member = await queryOne(
    "SELECT 1 FROM space_members WHERE space_id = $1 AND user_id = $2",
    [space.id, req.user.id]
  );
  if (!member) {
    await query(
      "INSERT INTO space_members (space_id, user_id) VALUES ($1, $2)",
      [space.id, req.user.id]
    );
    // Événement de groupe : le créateur de l'espace est prévenu d'une nouvelle arrivée (une seule fois par personne)
    notifs.notify({
      to: [space.owner_id], actorId: req.user.id, category: "space_events", type: "member_joined",
      spaceId: space.id, body: space.name, dedupe: "join:" + space.id + ":" + req.user.id,
      push: {
        title: notifs.nameOf(req.user) + " a rejoint " + space.name,
        body: "Nouveau membre dans ton espace",
        url: "/?open=space&id=" + encodeURIComponent(space.id),
        tag: "join-" + space.id, icon: notifs.iconOf(req.user),
      },
      pushOpts: { ttl: 6 * 3600, urgency: "low" },
    }).catch(() => {});
  }

  res.json({ space });
});

app.get("/api/spaces/:id", withAuth, async (req, res) => {
  const space = await queryOne("SELECT * FROM spaces WHERE id = $1", [req.params.id]);
  if (!space) return res.status(404).json({ error: "Espace introuvable" });

  const members = await query(
    `SELECT u.id, u.firstname, u.username, u.avatar_url, u.personal_code
     FROM space_members m JOIN users u ON u.id = m.user_id
     WHERE m.space_id = $1`,
    [req.params.id]
  );

  res.json({ ...space, members: members.rows });
});

// ========== MESSAGES (SPACE) ==========
app.post("/api/spaces/:id/typing", withAuth, async (req, res) => {
  try {
    const mem = await queryOne("SELECT 1 AS ok FROM space_members WHERE space_id = $1 AND user_id = $2", [req.params.id, req.user.id]);
    if (!mem) return res.status(403).json({ ok: false });
    typingMark("s:" + req.params.id, req.user.id, req.user.firstname);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false });
  }
});

app.get("/api/spaces/:id/messages", withAuth, async (req, res) => {
  try {
    const thread = (req.query.thread || "").trim(); // optionnel
    const pg = pageParams(req.query);
    // Les plus récents d'abord puis remise dans l'ordre ; « before/beforeId » charge les plus anciens à la demande
    const result = await query(
      `SELECT m.*, u.firstname as author_name, u.avatar_url as author_avatar
         FROM messages m JOIN users u ON u.id = m.author_id
        WHERE m.space_id = $1
          AND COALESCE(m.deleted_for_all, 0) = 0
          AND ($2::text = '' OR COALESCE(m.thread, 'general') = $2)
          AND ($3::bigint IS NULL OR (COALESCE(m.created_at, 0), m.id) < ($3::bigint, $4::text))
        ORDER BY COALESCE(m.created_at, 0) DESC, m.id DESC LIMIT $5`,
      [req.params.id, thread, pg.before, pg.beforeId, pg.limit + 1]
    );
    const hasMore = result.rows.length > pg.limit;
    let typing = [];
    const names = typingWho("s:" + req.params.id, req.user.id);
    if (names.length) {
      // On ne dévoile qui écrit qu'aux membres (une requête seulement quand quelqu'un écrit vraiment)
      const mem = await queryOne("SELECT 1 AS ok FROM space_members WHERE space_id = $1 AND user_id = $2", [req.params.id, req.user.id]);
      if (mem) typing = names.slice(0, 3);
    }
    res.json({ messages: result.rows.slice(0, pg.limit).reverse(), hasMore, typing });
  } catch (e) {
    console.error("GET space messages", e);
    res.status(500).json({ error: e.message || "Erreur", messages: [] });
  }
});

app.post("/api/spaces/:id/messages", withAuth, async (req, res) => {
  try {
    typingClear("s:" + req.params.id, req.user.id);
    const cid = cleanClientId(req.body.id);
    const id = cid || uid();
    // Envoi refait après une coupure : déjà enregistré → on répond « ok » sans doublon ni nouvelle notification
    if (cid) {
      const dup = await queryOne("SELECT author_id, space_id FROM messages WHERE id = $1", [cid]);
      if (dup) {
        if (String(dup.author_id) === String(req.user.id) && dup.space_id === req.params.id) return res.json({ id: cid, ok: true, duplicate: true });
        return res.status(409).json({ error: "Identifiant de message déjà utilisé" });
      }
    }
    const thread = (req.body.thread || "general").trim();
    const allowed = ["general", "organisation", "blabla"];
    const safeThread = allowed.includes(thread) ? thread : "general";

    try {
      await query(
        `INSERT INTO messages (id, space_id, author_id, content, type, media_url, duration, thread)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          req.params.id,
          req.user.id,
          req.body.text || "",
          req.body.type || "text",
          req.body.media || null,
          req.body.duration || null,
          safeThread,
        ]
      );
    } catch (e1) {
      // Fallback si colonne thread absente (ancien schéma)
      console.warn("insert with thread failed, retry without", e1.message);
      await query(
        `INSERT INTO messages (id, space_id, author_id, content, type, media_url, duration)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          req.params.id,
          req.user.id,
          req.body.text || "",
          req.body.type || "text",
          req.body.media || null,
          req.body.duration || null,
        ]
      );
    }
    // @mentions : notification dédiée (boîte de réception + push) ; ces personnes ne reçoivent pas en plus le push générique
    let mentionedPushed = new Set();
    try {
      const handles = (req.body.type || "text") === "text" ? extractMentions(req.body.text) : [];
      if (handles.length) {
        const hit = await query(
          `SELECT u.id FROM space_members m JOIN users u ON u.id = m.user_id
            WHERE m.space_id = $1 AND u.id <> $2 AND lower(u.username) = ANY($3::text[])`,
          [req.params.id, req.user.id, handles]
        );
        if (hit.rows.length) {
          const sp = await queryOne("SELECT name FROM spaces WHERE id = $1", [req.params.id]);
          const who = notifs.nameOf(req.user);
          const preview = String(req.body.text || "").replace(/\s+/g, " ").trim().slice(0, 140);
          const r = await notifs.notify({
            to: hit.rows.map((x) => x.id), actorId: req.user.id, category: "mentions", type: "mention",
            spaceId: req.params.id, body: preview, dedupe: "mention:" + id,
            push: {
              title: who + " t'a mentionné" + (sp ? " dans " + sp.name : ""),
              body: preview, url: "/?open=space&id=" + encodeURIComponent(req.params.id),
              tag: "mention-" + id, icon: notifs.iconOf(req.user),
            },
            pushOpts: { ttl: 6 * 3600, urgency: "high" },
          });
          mentionedPushed = new Set(r.pushed);
        }
      }
    } catch (me) {
      console.warn("mention notify", me.message);
    }

    // Push aux membres de l'espace (sauf l'auteur)
    try {
      const members = await query(
        "SELECT user_id FROM space_members WHERE space_id = $1 AND user_id <> $2",
        [req.params.id, req.user.id]
      );
      const author = req.user.firstname || req.user.username || "Quelqu'un";
      const t = req.body.type || "text";
      let body = req.body.text || "";
      if (t === "image") body = "📷 Image";
      else if (t === "video") body = "🎥 Vidéo";
      else if (t === "audio") body = "🎤 Vocal";
      else if (!body) body = "Nouveau message";
      const ids = (members.rows || []).map((r) => r.user_id).filter((x) => !mentionedPushed.has(x));
      const result = await sendPushToUsers(ids, {
        title: author,
        body,
        url: "/",
        tag: "space-" + req.params.id, // conversation concernée (l'app s'en sert pour ne pas notifier le chat déjà ouvert)
        msgId: id,                      // identifiant unique du message : une notification par message, jamais deux
        kind: "message",
      }, { ttl: 86400, urgency: "high" });
      console.log("push space", { to: ids.length, ...result });
    } catch (pe) {
      console.warn("push space", pe.message);
    }

    res.json({ id, ok: true, thread: safeThread });
  } catch (e) {
    console.error("POST space message", e);
    res.status(500).json({ error: e.message || "Erreur envoi message" });
  }
});


/** Vérifie que l'utilisateur fait partie du chat privé (strictement 2 personnes) */
async function assertPrivateParticipant(code, userId) {
  const chat = await queryOne(
    "SELECT * FROM private_chats WHERE code = $1",
    [code]
  );
  if (!chat) return null;
  if (String(chat.user_a) !== String(userId) && String(chat.user_b) !== String(userId)) {
    return null;
  }
  return chat;
}

// ========== PRIVATE ==========
// ========== MESSAGES : envoi fiable (identifiant du client) + pagination ==========
// Le téléphone fabrique l'identifiant AVANT l'envoi : si la requête est refaite après une coupure,
// le serveur reconnaît le message et ne l'enregistre (et ne le notifie) qu'une seule fois.
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{12,48}$/;
const REQUEST_PENDING_LIMIT = 5; // messages max tant qu'une demande n'est pas acceptée
function cleanClientId(v) {
  return typeof v === "string" && CLIENT_ID_RE.test(v) ? v : null;
}
/** limit (1..100, 60 par défaut) + curseur « before » (created_at) / « beforeId » pour remonter l'historique */
function pageParams(q) {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 60, 1), 100);
  const b = parseInt(q.before, 10);
  const before = Number.isFinite(b) ? b : null;
  return { limit, before, beforeId: before == null ? null : String(q.beforeId || "\uffff").slice(0, 64) };
}
function httpErr(status, message, code) {
  const e = new Error(message);
  e.status = status;
  if (code) e.code = code;
  return e;
}

/**
 * Enregistre un message privé (et prévient l'autre personne).
 * Gère : blocage, demande de message en attente / refusée, doublons (même id), aperçu d'une réponse à un statut.
 * @returns {{id:string, duplicate?:boolean, hidden:boolean}}
 */
// ===== « En train d'écrire… » : uniquement en mémoire (aucune écriture dans Neon) =====
const TYPING_TTL_MS = 6000;
const typingMap = new Map(); // "p:<code>" ou "s:<id>" → Map(userId → { name, t })
function typingMark(key, userId, name) {
  let m = typingMap.get(key);
  if (!m) { m = new Map(); typingMap.set(key, m); }
  m.set(String(userId), { name: name || "", t: Date.now() });
}
function typingClear(key, userId) {
  const m = typingMap.get(key);
  if (m) { m.delete(String(userId)); if (!m.size) typingMap.delete(key); }
}
/** Noms des AUTRES personnes qui écrivent en ce moment */
function typingWho(key, exceptUserId) {
  const m = typingMap.get(key);
  if (!m) return [];
  const out = [];
  const limit = Date.now() - TYPING_TTL_MS;
  for (const [uid2, v] of m) {
    if (v.t < limit) { m.delete(uid2); continue; }
    if (uid2 !== String(exceptUserId)) out.push(v.name || "Quelqu'un");
  }
  if (!m.size) typingMap.delete(key);
  return out;
}
{ const tm = setInterval(() => { for (const k of [...typingMap.keys()]) typingWho(k, ""); }, 60000); if (tm.unref) tm.unref(); }

async function deliverPrivateMessage(chat, user, m) {
  typingClear("p:" + chat.code, user.id); // le message est parti : plus « en train d'écrire »
  const me = String(user.id);
  const otherId = String(chat.user_a) === me ? chat.user_b : chat.user_a;
  const blk = await blockState(me, otherId);
  if (blk.byMe) throw httpErr(403, "Tu as bloqué ce contact. Débloque-le pour lui écrire.");

  const id = m.id || uid();
  // Message déjà enregistré (envoi refait après une coupure) : on répond « ok » sans rien refaire
  if (m.id) {
    const dup = await queryOne("SELECT author_id, private_code FROM messages WHERE id = $1", [id]);
    if (dup) {
      if (String(dup.author_id) === me && dup.private_code === chat.code) return { id, duplicate: true, hidden: false };
      throw httpErr(409, "Identifiant de message déjà utilisé");
    }
  }

  const state = chat.request_state || "accepted";
  const iAmRequester = !!chat.requester_id && String(chat.requester_id) === me;
  let hidden = blk.me; // l'autre m'a bloqué : le message reste chez moi, jamais montré à l'autre
  if (state === "pending") {
    if (!iAmRequester) throw httpErr(403, "Accepte d'abord la demande de message pour répondre.", "request_needs_accept");
    const c = await queryOne("SELECT COUNT(*)::int AS n FROM messages WHERE private_code = $1 AND author_id = $2", [chat.code, me]);
    if (c && c.n >= REQUEST_PENDING_LIMIT) {
      throw httpErr(403, "Ta demande est en attente : tu pourras écrire à nouveau quand elle sera acceptée.", "request_pending");
    }
  } else if (state === "declined") {
    if (iAmRequester) hidden = true; // refusé : jamais montré au destinataire, sans le lui dire
    else await query("UPDATE private_chats SET request_state = 'accepted' WHERE code = $1", [chat.code]); // il écrit lui-même : on rouvre
  }

  const ins = await query(
    `INSERT INTO messages (id, private_code, author_id, content, type, media_url, duration, blocked_hidden, reply_status_id, reply_preview)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (id) DO NOTHING`,
    [id, chat.code, me, m.text || "", m.type || "text", m.media || null, m.duration || null, hidden ? 1 : 0, m.replyStatusId || null, m.replyPreview || null]
  );
  if (!ins.rowCount) return { id, duplicate: true, hidden }; // deux envois simultanés du même message
  if (hidden) return { id, hidden: true };

  await query("UPDATE private_chats SET updated_at = $1 WHERE code = $2", [now(), chat.code]);

  // Push à l'autre participant (inchangé pour les conversations normales)
  try {
    const author = user.firstname || user.username || "Quelqu'un";
    const t = m.type || "text";
    let body = m.text || "";
    if (t === "image") body = "📷 Image";
    else if (t === "video") body = "🎥 Vidéo";
    else if (t === "audio") body = "🎤 Vocal";
    else if (!body) body = "Nouveau message";
    if (m.replyStatusId) body = "↩ Réponse à ton statut : " + body;
    const isRequest = state === "pending" || (state === "accepted" && m.newRequest);
    const result = await sendPushToUsers([otherId], {
      title: isRequest ? "Demande de message" : author,
      body: isRequest ? author + " : " + body : body,
      url: "/",
      tag: "private-" + chat.code,
      msgId: id,
      kind: "message",
    }, { ttl: 86400, urgency: "high" });
    console.log("push private", { to: otherId, ...result });
  } catch (pe) {
    console.warn("push private", pe.message);
  }
  return { id, hidden: false };
}

/**
 * Réponse à un statut : la réponse arrive dans la conversation privée avec l'auteur du statut.
 * Ami → conversation normale. Inconnu sans conversation → DEMANDE de message en attente.
 */
async function deliverStatusReply(user, owner, st, m) {
  const me = String(user.id);
  const pairSql = `SELECT * FROM private_chats WHERE (user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1)`;
  let chat = await queryOne(pairSql, [me, owner.id]);
  let newRequest = false;
  if (!chat) {
    const fr = await queryOne(
      `SELECT 1 AS ok FROM friendships WHERE status = 'accepted'
         AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))`,
      [me, owner.id]
    );
    chat = await ensurePrivateChat(me, owner);
    if (!chat) throw httpErr(500, "Conversation impossible");
    if (!fr) {
      await query(
        "UPDATE private_chats SET request_state = 'pending', requester_id = $1 WHERE code = $2 AND COALESCE(request_state, 'accepted') = 'accepted'",
        [me, chat.code]
      );
      chat = await queryOne("SELECT * FROM private_chats WHERE code = $1", [chat.code]);
      newRequest = true;
    }
  }
  const r = await deliverPrivateMessage(chat, user, Object.assign({}, m, { newRequest }));
  const state = chat.request_state || "accepted";
  return { id: r.id, duplicate: r.duplicate, request: state === "pending" };
}

app.get("/api/private", withAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT c.code, c.user_a, c.user_b, c.pinned, c.archived, c.updated_at,
              COALESCE(c.request_state, 'accepted') AS request_state, c.requester_id,
              CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END AS other_id,
              CASE WHEN c.user_a = $1 THEN ub.firstname ELSE ua.firstname END AS other_firstname,
              CASE WHEN c.user_a = $1 THEN ub.username ELSE ua.username END AS other_username,
              CASE WHEN c.user_a = $1 THEN ub.avatar_url ELSE ua.avatar_url END AS other_avatar,
              CASE WHEN c.user_a = $1 THEN ub.personal_code ELSE ua.personal_code END AS other_personal_code,
              CASE WHEN c.user_a = $1 THEN ub.last_seen ELSE ua.last_seen END AS other_last_seen,
              CASE WHEN c.user_a = $1 THEN ub.presence_off ELSE ua.presence_off END AS other_presence_off,
              EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = $1
                        AND b.blocked_id = (CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END)) AS blocked_by_me,
              EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocked_id = $1
                        AND b.blocker_id = (CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END)) AS blocked_me
       FROM private_chats c
       JOIN users ua ON ua.id = c.user_a
       JOIN users ub ON ub.id = c.user_b
       WHERE (c.user_a = $1 OR c.user_b = $1)
         -- demande refusée : disparaît pour celui qui a refusé (l'expéditeur n'est jamais prévenu)
         AND NOT (COALESCE(c.request_state, 'accepted') = 'declined' AND c.requester_id IS DISTINCT FROM $1)
       ORDER BY COALESCE(c.updated_at, 0) DESC`,
      [req.user.id]
    );
    // Dédupliquer par other_id (garde le plus récent)
    const seen = new Set();
    const chats = [];
    for (const row of result.rows || []) {
      const oid = String(row.other_id);
      if (seen.has(oid)) continue;
      seen.add(oid);
      // Présence : masquée dès qu'il y a un blocage (dans un sens ou dans l'autre)
      const hidden = row.blocked_by_me || row.blocked_me;
      const pr = hidden ? { online: false, lastSeenAgo: null } : presenceInfo(row.other_last_seen, row.other_presence_off);
      row.online = pr.online;
      row.last_seen_ago = pr.lastSeenAgo;
      delete row.other_last_seen;
      delete row.other_presence_off;
      delete row.blocked_me; // on ne dit jamais à quelqu'un qu'il est bloqué
      chats.push(row);
    }
    res.json({ chats });
  } catch (e) {
    console.error("GET private", e);
    res.status(500).json({ error: e.message || "Erreur", chats: [] });
  }
});

/** Code stable unique pour une paire d'utilisateurs (jamais le personal_code) */
function pairChatCode(idA, idB) {
  // Code stable et unique pour une paire (ordre trié → même code dans les 2 sens)
  const ids = [String(idA).replace(/-/g, ""), String(idB).replace(/-/g, "")].sort();
  return ("p" + ids[0].slice(0, 8) + ids[1].slice(0, 7)).slice(0, 16);
}

async function ensurePrivateChat(userId, other) {
  // Chat déjà existant entre ces 2 users ?
  let chat = await queryOne(
    `SELECT * FROM private_chats
     WHERE (user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1)`,
    [userId, other.id]
  );
  if (chat) return chat;

  const code = pairChatCode(userId, other.id);
  const name = other.firstname || other.username || "Ami";
  const avatar = other.avatar_url || null;

  // INSERT minimal d'abord (compatible anciennes tables)
  try {
    await query(
      `INSERT INTO private_chats (code, user_a, user_b, other_name, other_avatar)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (code) DO NOTHING`,
      [code, userId, other.id, name, avatar]
    );
  } catch (e1) {
    // Fallback si colonnes other_name / other_avatar absentes
    console.warn("private_chats insert full failed, try minimal", e1.message);
    await query(
      `INSERT INTO private_chats (code, user_a, user_b)
       VALUES ($1, $2, $3)
       ON CONFLICT (code) DO NOTHING`,
      [code, userId, other.id]
    );
  }

  chat = await queryOne(
    `SELECT * FROM private_chats
     WHERE (user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1)`,
    [userId, other.id]
  );
  // Si toujours rien (conflit rare), forcer un code unique
  if (!chat) {
    const fallback = pairChatCode(userId, other.id) + "x";
    await query(
      `INSERT INTO private_chats (code, user_a, user_b)
       VALUES ($1, $2, $3)
       ON CONFLICT (code) DO NOTHING`,
      [fallback, userId, other.id]
    );
    chat = await queryOne(
      `SELECT * FROM private_chats
       WHERE (user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1)`,
      [userId, other.id]
    );
  }
  return chat;
}

// ========== MESSAGE DE BIENVENUE (conversation privée avec « Align Officiel ») ==========
// Chaque NOUVEL utilisateur actif reçoit une seule fois le message du modèle « welcome » (table message_templates).
// - Détection : users créés depuis message_templates.active_since, absents de welcome_log et de waitlist.
//   Une personne en liste d'attente le reçoit quand elle est admise (balayage toutes les 10 min).
// - Aucun doublon : welcome_log (clé = user_id) est réservé AVANT l'envoi, de façon atomique.
// - Réutilise private_chats + messages (ensurePrivateChat) ; l'auteur du message est le compte officiel.
const WELCOME_KEY = "welcome";
const WELCOME_DEFAULT = `👋 Bienvenue sur Align !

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

L'équipe Align 💙`;

let welcomeRunning = false;
let welcomeAgain = false;
const welcomeHints = new Set(); // inscriptions à traiter tout de suite (sinon : balayage périodique)

async function sendWelcomeTo(userId, official, text) {
  const claim = await query("INSERT INTO welcome_log (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
  if (claim.rowCount !== 1) return false; // déjà envoyé (ou en cours de traitement ailleurs)
  try {
    const chat = await ensurePrivateChat(userId, official);
    if (!chat || !chat.code) throw new Error("conversation introuvable");
    const msgId = uid();
    const t = now();
    await query(
      `INSERT INTO messages (id, private_code, author_id, content, type, created_at)
       VALUES ($1, $2, $3, $4, 'text', $5)`,
      [msgId, chat.code, official.id, text, t]
    );
    await query("UPDATE private_chats SET updated_at = $1 WHERE code = $2", [t, chat.code]);
    await query("UPDATE welcome_log SET chat_code = $1, message_id = $2, sent_at = $3 WHERE user_id = $4", [
      chat.code, msgId, t, userId,
    ]);
    try {
      await sendPushToUsers([userId], {
        title: official.firstname || "Align Officiel",
        body: "Bienvenue sur Align ! 👋",
        url: "/",
        tag: "private-" + chat.code,
      });
    } catch {}
    return true;
  } catch (e) {
    // Échec : on libère la réservation, le prochain balayage réessaiera
    await query("DELETE FROM welcome_log WHERE user_id = $1", [userId]).catch(() => {});
    console.warn("[welcome] échec pour", userId, e.message);
    return false;
  }
}

/** Envoie les messages de bienvenue en attente. userId (facultatif) = inscription à traiter immédiatement. */
async function sendWelcomeSweep(userId) {
  if (userId) welcomeHints.add(String(userId));
  if (welcomeRunning) { welcomeAgain = true; return; }
  welcomeRunning = true;
  try {
    do {
      welcomeAgain = false;
      const hints = [...welcomeHints];
      hints.forEach((h) => welcomeHints.delete(h));
      const tpl = await queryOne(
        "SELECT content, active_since FROM message_templates WHERE key = $1 AND enabled = TRUE",
        [WELCOME_KEY]
      );
      const text = tpl ? String(tpl.content || "").trim() : "";
      if (!text) break; // modèle absent ou désactivé
      const official = await queryOne("SELECT * FROM users WHERE id = $1", [OFFICIAL_ID]);
      if (!official) { console.warn("[welcome] profil officiel introuvable"); break; }
      const rows = (await query(
        `SELECT u.id FROM users u
          WHERE u.id <> $1
            AND u.created_at >= $2
            AND (u.created_at <= $3 OR u.id = ANY($4::text[]))
            AND NOT EXISTS (SELECT 1 FROM welcome_log w WHERE w.user_id = u.id)
            AND NOT EXISTS (SELECT 1 FROM waitlist wl WHERE wl.user_id = u.id)
          ORDER BY u.created_at
          LIMIT 50`,
        [OFFICIAL_ID, Number(tpl.active_since), now() - 60, hints]
      )).rows;
      for (const r of rows) await sendWelcomeTo(r.id, official, text);
      if (rows.length === 50) welcomeAgain = true; // il en reste peut-être
    } while (welcomeAgain);
  } catch (e) {
    console.warn("[welcome]", e.message);
  } finally {
    welcomeRunning = false;
  }
}

app.post("/api/private/start", withAuth, async (req, res) => {
  try {
    let other = null;
    const codeIn = (req.body.code || "").trim();
    const userId = String(req.body.userId || "").trim();

    // Accepte code personnel OU userId (clic membre groupe)
    if (userId) {
      other = await queryOne("SELECT * FROM users WHERE id = $1", [userId]);
      if (!other) return res.status(404).json({ error: "Utilisateur introuvable" });
    } else if (codeIn) {
      other = await queryOne("SELECT * FROM users WHERE personal_code = $1", [codeIn]);
      if (!other) return res.status(404).json({ error: "Code introuvable" });
    } else {
      return res.status(400).json({ error: "code ou userId requis" });
    }

    if (String(other.id) === String(req.user.id)) {
      return res.status(400).json({ error: "C'est ton propre compte" });
    }

    // Backfill personal_code si manquant (anciens comptes)
    if (!other.personal_code) {
      try {
        const pcode = personalCode();
        await query(
          "UPDATE users SET personal_code = $1 WHERE id = $2 AND (personal_code IS NULL OR personal_code = '')",
          [pcode, other.id]
        );
        other.personal_code = pcode;
      } catch (e) {
        console.warn("backfill personal_code", e.message);
      }
    }

    const chat = await ensurePrivateChat(req.user.id, other);
    if (!chat || !chat.code) {
      return res.status(500).json({ error: "Impossible de créer le chat" });
    }

    res.json({
      code: chat.code,
      otherName: other.firstname || other.username || chat.other_name || "Ami",
      otherAvatar: other.avatar_url || chat.other_avatar || null,
      otherId: other.id,
    });
  } catch (e) {
    console.error("private/start", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Démarrer un chat privé via userId (membre d'espace) — AVANT les routes :code
app.post("/api/private/start-user", withAuth, async (req, res) => {
  try {
    const userId = String(req.body.userId || "").trim();
    if (!userId) return res.status(400).json({ error: "userId requis" });
    if (userId === String(req.user.id)) {
      return res.status(400).json({ error: "C'est ton propre compte" });
    }
    const other = await queryOne("SELECT * FROM users WHERE id = $1", [userId]);
    if (!other) return res.status(404).json({ error: "Utilisateur introuvable" });

    if (!other.personal_code) {
      try {
        const pcode = personalCode();
        await query(
          "UPDATE users SET personal_code = $1 WHERE id = $2 AND (personal_code IS NULL OR personal_code = '')",
          [pcode, other.id]
        );
        other.personal_code = pcode;
      } catch (e) {
        console.warn("backfill personal_code", e.message);
      }
    }

    const chat = await ensurePrivateChat(req.user.id, other);
    if (!chat || !chat.code) {
      return res.status(500).json({ error: "Impossible de créer le chat" });
    }

    res.json({
      code: chat.code,
      otherName: other.firstname || other.username || chat.other_name || "Ami",
      otherAvatar: other.avatar_url || chat.other_avatar || null,
      otherId: other.id,
    });
  } catch (e) {
    console.error("start-user", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

app.get("/api/private/:code/messages", withAuth, async (req, res) => {
  try {
    const chat = await assertPrivateParticipant(req.params.code, req.user.id);
    if (!chat) {
      return res.status(403).json({ error: "Chat privé introuvable ou accès refusé", messages: [] });
    }
    // Messages envoyés par quelqu'un que j'ai bloqué : jamais affichés pour moi
    // Pagination : les plus RÉCENTS d'abord (limit, 60 par défaut), puis « before/beforeId » pour remonter dans l'historique
    const pg = pageParams(req.query);
    const result = await query(
      `SELECT m.*, u.firstname as author_name, u.avatar_url as author_avatar
       FROM messages m JOIN users u ON u.id = m.author_id
       WHERE m.private_code = $1 AND COALESCE(m.deleted_for_all, 0) = 0
         AND (m.author_id = $2 OR COALESCE(m.blocked_hidden, 0) = 0)
         AND ($3::bigint IS NULL OR (COALESCE(m.created_at, 0), m.id) < ($3::bigint, $4::text))
       ORDER BY COALESCE(m.created_at, 0) DESC, m.id DESC LIMIT $5`,
      [req.params.code, req.user.id, pg.before, pg.beforeId, pg.limit + 1]
    );
    const hasMore = result.rows.length > pg.limit;
    result.rows = result.rows.slice(0, pg.limit).reverse();
    // Statut de l'autre personne (en ligne / dernière connexion) + blocage
    const otherId = String(chat.user_a) === String(req.user.id) ? chat.user_b : chat.user_a;
    const blk = await blockState(req.user.id, otherId);
    let other = { online: false, lastSeenAgo: null, blockedByMe: blk.byMe };
    if (!blk.byMe && !blk.me) {
      const ou = await queryOne("SELECT last_seen, presence_off FROM users WHERE id = $1", [otherId]);
      if (ou) other = Object.assign(other, presenceInfo(ou.last_seen, ou.presence_off));
    }
    const reqState = chat.request_state || "accepted";
    const typing = !blk.byMe && !blk.me && typingWho("p:" + req.params.code, req.user.id).length > 0;
    res.json({
      messages: result.rows, other, hasMore, typing,
      request: reqState === "accepted" ? null : { state: reqState, requester_id: chat.requester_id || null, iAmRequester: String(chat.requester_id || "") === String(req.user.id) },
    });
  } catch (e) {
    console.error("GET private messages", e);
    res.status(500).json({ error: e.message || "Erreur", messages: [] });
  }
});

app.post("/api/private/:code/typing", withAuth, async (req, res) => {
  try {
    const chat = await assertPrivateParticipant(req.params.code, req.user.id);
    if (!chat) return res.status(404).json({ ok: false });
    const otherId = String(chat.user_a) === String(req.user.id) ? chat.user_b : chat.user_a;
    const blk = await blockState(req.user.id, otherId);
    if (!blk.byMe && !blk.me) typingMark("p:" + req.params.code, req.user.id, req.user.firstname);
    res.json({ ok: true });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false });
  }
});

app.post("/api/private/:code/messages", withAuth, async (req, res) => {
  try {
    const chat = await assertPrivateParticipant(req.params.code, req.user.id);
    if (!chat) {
      return res.status(403).json({ error: "Chat privé introuvable ou accès refusé" });
    }
    const r = await deliverPrivateMessage(chat, req.user, {
      id: cleanClientId(req.body.id),
      text: req.body.text || "",
      type: req.body.type || "text",
      media: req.body.media || null,
      duration: req.body.duration || null,
    });
    res.json({ id: r.id, ok: true, duplicate: r.duplicate || undefined });
  } catch (e) {
    if (e && e.status) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("POST private message", e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// ========== DEMANDES DE MESSAGE (comme Messenger) ==========
// Un inconnu qui répond à un statut crée une conversation « en attente » : on peut lire son message,
// mais on ne peut pas lui répondre avant d'avoir accepté. Refuser ne le prévient pas.
app.post("/api/private/:code/request/accept", withAuth, async (req, res) => {
  try {
    const chat = await assertPrivateParticipant(req.params.code, req.user.id);
    if (!chat) return res.status(404).json({ error: "Conversation introuvable" });
    const st = chat.request_state || "accepted";
    if (st === "accepted") return res.json({ ok: true, state: "accepted" });
    if (String(chat.requester_id || "") === String(req.user.id)) return res.status(403).json({ error: "Seul le destinataire peut accepter" });
    await query("UPDATE private_chats SET request_state = 'accepted', updated_at = $1 WHERE code = $2", [now(), chat.code]);
    sendPushToUsers([chat.requester_id], {
      title: req.user.firstname || req.user.username || "Align",
      body: "a accepté ta demande de message",
      url: "/",
      tag: "private-" + chat.code,
    }).catch(() => {});
    res.json({ ok: true, state: "accepted" });
  } catch (e) {
    console.error("request accept", e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.post("/api/private/:code/request/decline", withAuth, async (req, res) => {
  try {
    const chat = await assertPrivateParticipant(req.params.code, req.user.id);
    if (!chat) return res.status(404).json({ error: "Conversation introuvable" });
    const st = chat.request_state || "accepted";
    if (st === "accepted") return res.status(400).json({ error: "Cette conversation est déjà acceptée" });
    if (String(chat.requester_id || "") === String(req.user.id)) return res.status(403).json({ error: "Seul le destinataire peut refuser" });
    await query("UPDATE private_chats SET request_state = 'declined' WHERE code = $1", [chat.code]);
    res.json({ ok: true, state: "declined" });
  } catch (e) {
    console.error("request decline", e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// ========== CONFIDENTIALITÉ : qui peut répondre à mes statuts ==========
const STATUS_REPLY_POLICIES = ["everyone", "friends", "nobody"];
app.get("/api/privacy", withAuth, async (req, res) => {
  const r = await queryOne("SELECT status_reply_policy FROM users WHERE id = $1", [req.user.id]).catch(() => null);
  res.json({ status_reply: STATUS_REPLY_POLICIES.includes(r && r.status_reply_policy) ? r.status_reply_policy : "everyone" });
});
app.put("/api/privacy", withAuth, async (req, res) => {
  try {
    const v = req.body && req.body.status_reply;
    if (!STATUS_REPLY_POLICIES.includes(v)) return res.status(400).json({ error: "Valeur invalide" });
    await query("UPDATE users SET status_reply_policy = $1 WHERE id = $2", [v, req.user.id]);
    res.json({ ok: true, status_reply: v });
  } catch (e) {
    console.error("privacy", e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// Marquer les messages privés comme lus (l'autre a ouvert le chat)
app.post("/api/private/:code/read", withAuth, async (req, res) => {
  try {
    await query(
      `UPDATE messages
       SET read_at = $1
       WHERE private_code = $2
         AND author_id <> $3
         AND COALESCE(blocked_hidden, 0) = 0
         AND (read_at IS NULL OR read_at = 0)`,
      [now(), req.params.code, req.user.id]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message || "Erreur" });
  }
});


// ========== PRÉSENCE + BLOCAGE ==========
// Battement de cœur : le simple passage dans withAuth marque « en ligne »
app.post("/api/presence", withAuth, (req, res) => res.json({ ok: true }));

// L'app passe en arrière-plan / se ferme : hors ligne tout de suite
app.post("/api/presence/offline", withAuth, async (req, res) => {
  presenceCache.delete(req.user.id);
  await query("UPDATE users SET last_seen = $1, presence_off = 1 WHERE id = $2", [now(), req.user.id]).catch(() => {});
  res.json({ ok: true });
});

app.post("/api/blocks/:userId", withAuth, async (req, res) => {
  try {
    const target = String(req.params.userId);
    if (target === String(req.user.id)) return res.status(400).json({ error: "Tu ne peux pas te bloquer toi-même" });
    const u = await queryOne("SELECT id FROM users WHERE id = $1", [target]);
    if (!u) return res.status(404).json({ error: "Utilisateur introuvable" });
    await query(
      "INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [req.user.id, target]
    );
    res.json({ ok: true, blocked: true });
  } catch (e) {
    console.error("block", e);
    res.status(500).json({ error: e.message || "Erreur" });
  }
});

app.delete("/api/blocks/:userId", withAuth, async (req, res) => {
  try {
    await query("DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2", [req.user.id, String(req.params.userId)]);
    res.json({ ok: true, blocked: false });
  } catch (e) {
    console.error("unblock", e);
    res.status(500).json({ error: e.message || "Erreur" });
  }
});

// ========== DELETE MESSAGE ==========
app.delete("/api/messages/:id", withAuth, async (req, res) => {
  try {
    const msgId = req.params.id;
    const forEveryone = !!(req.body && req.body.forEveryone);

    const msg = await queryOne("SELECT * FROM messages WHERE id = $1", [msgId]);
    if (!msg) return res.status(404).json({ error: "Message introuvable" });

    if (forEveryone) {
      // Seul l'auteur peut supprimer pour tout le monde
      if (String(msg.author_id) !== String(req.user.id)) {
        return res.status(403).json({ error: "Seul l'auteur peut supprimer pour tout le monde" });
      }
      await query(
        "UPDATE messages SET deleted_for_all = 1, content = '', media_url = NULL WHERE id = $1",
        [msgId]
      );
    } else {
      // Soft delete côté client seulement — on marque juste côté serveur si besoin
      // (la suppression "pour moi" reste locale)
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message || "Erreur" });
  }
});

// ========== PUSH SUBSCRIPTIONS ==========
app.get("/api/push/vapid-public", (req, res) => {
  res.json({ publicKey: VAPID_PUBLIC || "" });
});

// ===== Installations : un appareil = un identifiant tiré au hasard par le téléphone (pas de donnée personnelle) =====
// Envoyé au plus une fois par jour quand Align tourne en application installée (ou à l'événement « appinstalled »).
app.post("/api/device", withAuth, async (req, res) => {
  try {
    const id = String((req.body && req.body.deviceId) || "");
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return res.status(400).json({ error: "Identifiant invalide" });
    const source = req.body.source === "installed" ? "installed" : "standalone";
    const ua = String(req.get("user-agent") || "");
    const platform = /android/i.test(ua) ? "android" : /iphone|ipad|ipod/i.test(ua) ? "ios" : /windows|macintosh|linux|cros/i.test(ua) ? "desktop" : "other";
    const t = now();
    await query(
      `INSERT INTO app_installs (device_id, user_id, first_seen, last_seen, source, platform)
       VALUES ($1, $2, $3, $3, $4, $5)
       ON CONFLICT (device_id) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen = EXCLUDED.last_seen, platform = EXCLUDED.platform`,
      [id, req.user.id, t, source, platform]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.post("/api/push/subscribe", withAuth, async (req, res) => {
  try {
    const sub = req.body || {};
    if (!sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return res.status(400).json({ error: "Subscription invalide" });
    }
    const id = uid();
    await query(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         user_agent = EXCLUDED.user_agent`,
      [
        id,
        req.user.id,
        sub.endpoint,
        sub.keys.p256dh,
        sub.keys.auth,
        req.headers["user-agent"] || "",
      ]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error("push subscribe", e);
    res.status(500).json({ error: e.message || "Erreur" });
  }
});

app.delete("/api/push/subscribe", withAuth, async (req, res) => {
  try {
    const endpoint = req.body && req.body.endpoint;
    if (endpoint) {
      await query(
        "DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2",
        [req.user.id, endpoint]
      );
    } else {
      await query("DELETE FROM push_subscriptions WHERE user_id = $1", [req.user.id]);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message || "Erreur" });
  }
});

// Test push pour l'utilisateur connecté
app.post("/api/push/test", withAuth, async (req, res) => {
  try {
    if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
      return res.status(500).json({
        ok: false,
        sent: false,
        error: "VAPID non configuré sur le serveur (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY)",
      });
    }
    const subs = await query(
      "SELECT endpoint FROM push_subscriptions WHERE user_id = $1",
      [req.user.id]
    );
    const count = (subs.rows || []).length;
    if (!count) {
      return res.json({
        ok: false,
        sent: false,
        error: "Aucun abonnement enregistré. Réactive les notifications.",
      });
    }
    const result = await sendPushToUsers([req.user.id], {
      title: "Align",
      body: "Test de notification – ça marche !",
      url: "/",
      tag: "align-test",
    });
    res.json({
      ok: true,
      sent: true,
      subscriptions: count,
      delivered: result.delivered,
      attempted: result.attempted,
      vapid: !!VAPID_PUBLIC,
    });
  } catch (e) {
    console.error("push test", e);
    res.status(500).json({ error: e.message || "Erreur" });
  }
});

// ========== MEDIA ==========
// Photos, vidéos et vocaux (chats privés, groupes, photo de groupe) → Cloudinary
app.post("/api/media/upload", withAuth, (req, res, next) => {
  if (!CLOUDINARY_OK) {
    return res.status(503).json({ error: "Cloudinary non configuré sur le serveur", code: "cloudinary_not_configured" });
  }
  mediaUpload(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "Fichier trop lourd (max " + Math.round(MEDIA_MAX_BYTES / 1024 / 1024) + " Mo)" });
    }
    return res.status(400).json({ error: err.message || "Upload refusé" });
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });
  try {
    const resourceType = mediaResourceType(req.file);
    const sub = MEDIA_FOLDERS[String(req.body.context || "")] || "medias";
    const result = await uploadBufferToCloudinary(req.file.buffer, {
      resource_type: resourceType,
      folder: CLOUDINARY_FOLDER + "/" + sub,
      unique_filename: true,
      overwrite: false,
      // Images : on limite la taille stockée (le client compresse déjà)
      ...(resourceType === "image"
        ? { transformation: [{ width: 1600, height: 1600, crop: "limit", quality: "auto:good" }] }
        : {}),
    });
    res.json({
      url: result.secure_url,
      key: result.public_id,
      publicId: result.public_id,
      resourceType: result.resource_type,
      format: result.format,
      bytes: result.bytes,
      duration: result.duration || null,
    });
  } catch (e) {
    console.error("cloudinary upload", e);
    res.status(502).json({ error: (e && e.message) || "Échec de l'envoi vers Cloudinary" });
  }
});

// ========== DECISIONS ==========
app.get("/api/spaces/:id/decisions", withAuth, async (req, res) => {
  try {
    const decisionsRes = await query(
      "SELECT * FROM decisions WHERE space_id = $1 ORDER BY created_at DESC",
      [req.params.id]
    );

    const decisions = decisionsRes.rows;
    for (const d of decisions) {
      const options = await query(
        "SELECT * FROM decision_options WHERE decision_id = $1 ORDER BY id",
        [d.id]
      );
      // Recount votes from decision_votes (source of truth)
      for (const opt of options.rows) {
        const cnt = await queryOne(
          "SELECT COUNT(*)::int AS c FROM decision_votes WHERE option_id = $1",
          [opt.id]
        );
        opt.votes = (cnt && cnt.c) || 0;
      }
      d.options = options.rows;

      const myVote = await queryOne(
        "SELECT option_id FROM decision_votes WHERE decision_id = $1 AND user_id = $2",
        [d.id, req.user.id]
      );
      d.myOptionId = myVote ? myVote.option_id : null;
    }

    res.json({ decisions });
  } catch (e) {
    console.error("GET decisions", e);
    res.status(500).json({ error: e.message || "Erreur serveur", decisions: [] });
  }
});

app.post("/api/spaces/:id/decisions", withAuth, async (req, res) => {
  try {
    const id = uid();
    const question = (req.body.question || "").trim();
    const options = Array.isArray(req.body.options) ? req.body.options : [];
    if (!question) return res.status(400).json({ error: "Question requise" });
    if (options.length < 2) return res.status(400).json({ error: "Min 2 options" });

    await query(
      "INSERT INTO decisions (id, space_id, question, created_by) VALUES ($1, $2, $3, $4)",
      [id, req.params.id, question, req.user.id]
    );

    const createdOptions = [];
    for (const opt of options) {
      const text = typeof opt === "string" ? opt : (opt && opt.text) || "";
      if (!text.trim()) continue;
      const oid = uid();
      await query(
        "INSERT INTO decision_options (id, decision_id, text, votes) VALUES ($1, $2, $3, 0)",
        [oid, id, text.trim()]
      );
      createdOptions.push({ id: oid, text: text.trim(), votes: 0 });
    }

    res.json({
      id,
      ok: true,
      question,
      options: createdOptions,
    });

    // Les autres membres sont invités à voter (hors réponse : n'alourdit pas la création)
    (async () => {
      const sp = await queryOne("SELECT name FROM spaces WHERE id = $1", [req.params.id]);
      const mem = await query("SELECT user_id FROM space_members WHERE space_id = $1 AND user_id <> $2", [req.params.id, req.user.id]);
      await notifs.notify({
        to: mem.rows.map((r) => r.user_id), actorId: req.user.id, category: "decisions", type: "decision_new",
        spaceId: req.params.id, decisionId: id, body: question, dedupe: "decision:" + id,
        push: {
          title: notifs.nameOf(req.user) + " attend ton vote" + (sp ? " · " + sp.name : ""),
          body: question.slice(0, 140),
          url: "/?open=space&id=" + encodeURIComponent(req.params.id) + "&tab=plans",
          tag: "decision-" + id, icon: notifs.iconOf(req.user),
        },
      });
    })().catch((e) => console.warn("decision notify", e.message));
  } catch (e) {
    console.error("POST decision", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

app.post("/api/decisions/:id/vote", withAuth, async (req, res) => {
  try {
    const decisionId = req.params.id;
    const optionId = req.body.optionId;
    if (!optionId) return res.status(400).json({ error: "optionId requis" });

    // Vérifier que l'option appartient à cette décision
    const opt = await queryOne(
      "SELECT id FROM decision_options WHERE id = $1 AND decision_id = $2",
      [optionId, decisionId]
    );
    if (!opt) return res.status(404).json({ error: "Option introuvable" });

    await query(
      "DELETE FROM decision_votes WHERE decision_id = $1 AND user_id = $2",
      [decisionId, req.user.id]
    );
    await query(
      "INSERT INTO decision_votes (decision_id, option_id, user_id) VALUES ($1, $2, $3)",
      [decisionId, optionId, req.user.id]
    );

    // Recalculer les votes de TOUTES les options de la décision
    const allOpts = await query(
      "SELECT id FROM decision_options WHERE decision_id = $1",
      [decisionId]
    );
    for (const o of allOpts.rows) {
      await query(
        `UPDATE decision_options
         SET votes = (SELECT COUNT(*) FROM decision_votes WHERE option_id = $1)
         WHERE id = $1`,
        [o.id]
      );
    }

    const updated = await query(
      "SELECT id, text, votes FROM decision_options WHERE decision_id = $1",
      [decisionId]
    );
    res.json({ ok: true, options: updated.rows, myOptionId: optionId });
  } catch (e) {
    console.error("vote", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// ========== SPACES ==========

// Afficher les espaces dont l'utilisateur est membre
app.get("/api/spaces", withAuth, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT s.*
       FROM spaces s
       INNER JOIN space_members m ON m.space_id = s.id
       WHERE m.user_id = $1
       ORDER BY s.created_at DESC`,
      [req.user.id]
    );

    res.json({ spaces: result.rows });
  } catch (error) {
    next(error);
  }
});

// Générer un code d'espace unique à 6 chiffres
async function generateSpaceCode() {
  for (let i = 0; i < 20; i++) {
    const code = personalCode();

    const existing = await queryOne(
      "SELECT id FROM spaces WHERE code = $1",
      [code]
    );

    if (!existing) return code;
  }

  throw new Error("Impossible de générer un code unique.");
}

// Créer un espace
app.post("/api/spaces", withAuth, async (req, res, next) => {
  try {
    const name =
      typeof req.body.name === "string" ? req.body.name.trim() : "";

    const description =
      typeof req.body.description === "string"
        ? req.body.description.trim()
        : "";

    if (!name) {
      return res.status(400).json({
        error: "Le nom de l'espace est obligatoire."
      });
    }

    if (await reachedSpaceLimit(req.user.id)) {
      return res.status(403).json({ error: SPACE_LIMIT_MSG });
    }

    const id = uid();
    const code = await generateSpaceCode();

    await query(
      `INSERT INTO spaces
       (id, name, description, code, owner_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, name, description, code, req.user.id]
    );

    await query(
      `INSERT INTO space_members (space_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [id, req.user.id]
    );

    res.status(201).json({
      id,
      name,
      description,
      code
    });
  } catch (error) {
    next(error);
  }
});

// Rejoindre un espace avec son code
app.post("/api/spaces/join", withAuth, async (req, res, next) => {
  try {
    const code =
      typeof req.body.code === "string"
        ? req.body.code.trim()
        : "";

    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({
        error: "Le code doit contenir exactement 6 chiffres."
      });
    }

    const space = await queryOne(
      "SELECT * FROM spaces WHERE code = $1",
      [code]
    );

    if (!space) {
      return res.status(404).json({
        error: "Code invalide. Vérifie le code envoyé par le créateur."
      });
    }

    await query(
      `INSERT INTO space_members (space_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [space.id, req.user.id]
    );

    res.json({
      ok: true,
      space
    });
  } catch (error) {
    next(error);
  }
});

// Récupérer les détails d'un espace
app.get("/api/spaces/:id", withAuth, async (req, res, next) => {
  try {
    const space = await queryOne(
      "SELECT * FROM spaces WHERE id = $1",
      [req.params.id]
    );

    if (!space) {
      return res.status(404).json({
        error: "Espace introuvable."
      });
    }

    const member = await queryOne(
      `SELECT 1 FROM space_members
       WHERE space_id = $1 AND user_id = $2`,
      [space.id, req.user.id]
    );

    if (!member) {
      return res.status(403).json({
        error: "Tu n'es pas membre de cet espace."
      });
    }

    const members = await query(
      `SELECT u.id, u.firstname, u.username, u.avatar_url, u.personal_code
       FROM space_members m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.space_id = $1`,
      [space.id]
    );

    res.json({
      ...space,
      members: members.rows
    });
  } catch (error) {
    next(error);
  }
});

// ========== CALLS (WebRTC signaling) ==========

/** Résout le callee pour un appel privé (via personal_code) ou espace (premier autre membre). */
async function resolveCallee(context, privateCode, spaceId, callerId) {
  if (context === "private") {
    if (!privateCode) return null;
    // 1) Code de chat de paire (p...) → l'autre participant
    const chat = await queryOne(
      "SELECT user_a, user_b FROM private_chats WHERE code = $1",
      [privateCode]
    );
    if (chat) {
      // Seuls les deux participants du chat peuvent s'appeler (le code du chat ne suffit pas)
      if (String(chat.user_a) !== String(callerId) && String(chat.user_b) !== String(callerId)) return null;
      const otherId =
        String(chat.user_a) === String(callerId) ? chat.user_b : chat.user_a;
      if (String(otherId) === String(callerId)) return null;
      return await queryOne(
        "SELECT id, firstname, avatar_url FROM users WHERE id = $1",
        [otherId]
      );
    }
    // 2) Fallback: ancien code perso à 6 chiffres
    const other = await queryOne(
      "SELECT id, firstname, avatar_url FROM users WHERE personal_code = $1",
      [privateCode]
    );
    if (!other || String(other.id) === String(callerId)) return null;
    return other;
  }
  if (context === "space") {
    if (!spaceId) return null;
    // Pour un appel 1:1 dans un espace, on prend le premier autre membre
    // (extension multi-partie possible plus tard)
    // L'appelant doit lui-même être membre de l'espace
    const isMember = await queryOne("SELECT 1 AS ok FROM space_members WHERE space_id = $1 AND user_id = $2", [spaceId, callerId]);
    if (!isMember) return null;
    const row = await queryOne(
      `SELECT u.id, u.firstname, u.avatar_url
       FROM space_members m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.space_id = $1 AND m.user_id <> $2
       LIMIT 1`,
      [spaceId, callerId]
    );
    return row;
  }
  return null;
}

// Démarrer un appel sortant
// ===== Appels : notifications Push (appel entrant / annulé / manqué) =====
const CALL_RING_SECONDS = 45;

function pushIncomingCall({ id, type, caller, calleeId }) {
  const name = caller.firstname || caller.username || "Quelqu'un";
  const avatar = caller.avatar_url && /^https:\/\//.test(caller.avatar_url) ? caller.avatar_url : undefined;
  // TTL court : un appel qui sonne depuis plus de 45 s n'a plus de sens (pas d'appel fantôme à l'arrivée tardive)
  sendPushToUsers([calleeId], {
    kind: "call",
    callId: id,
    callType: type,
    title: name,
    body: type === "video" ? "Appel vidéo entrant" : "Appel audio entrant",
    icon: avatar,
    tag: "call-" + id,
    url: "/?open=call&id=" + encodeURIComponent(id),
  }, { ttl: CALL_RING_SECONDS, urgency: "high" }).catch((e) => console.warn("push call", e.message));
}

/** « close » : l'appel est traité (répondu / refusé) → on retire la notification ; « missed » : appel manqué */
function pushCallUpdate(call, mode) {
  sendPushToUsers([call.callee_id], {
    kind: "call-" + mode,
    callId: call.id,
    callType: call.type,
    title: mode === "missed" ? "Appel manqué" : "Appel terminé",
    body: mode === "missed" ? (call.type === "video" ? "Appel vidéo manqué" : "Appel audio manqué") : "",
    tag: "call-" + call.id,
    url: "/",
  }, { ttl: 120, urgency: "high" }).catch((e) => console.warn("push call update", e.message));
}

/** Personne n'a répondu au bout de 45 s : l'appel est clos (plus d'appel fantôme) et le destinataire reçoit « Appel manqué » */
function scheduleCallTimeout(callId) {
  const t = setTimeout(async () => {
    try {
      const r = await query(
        "UPDATE calls SET status = 'ended', updated_at = $1 WHERE id = $2 AND status = 'ringing' RETURNING *",
        [now(), callId]
      );
      if (r.rows && r.rows[0]) pushCallUpdate(r.rows[0], "missed");
    } catch (e) {
      console.warn("call timeout", e.message);
    }
  }, CALL_RING_SECONDS * 1000);
  if (t.unref) t.unref();
}

app.post("/api/calls/start", withAuth, async (req, res, next) => {
  try {
    const type = req.body.type === "video" ? "video" : "audio";
    const context = req.body.context === "space" ? "space" : "private";
    const privateCode = req.body.privateCode || null;
    const spaceId = req.body.spaceId || null;

    const callee = await resolveCallee(context, privateCode, spaceId, req.user.id);
    if (!callee) {
      return res.status(400).json({
        error: context === "private"
          ? "Destinataire introuvable (code invalide)."
          : "Aucun autre membre dans cet espace.",
      });
    }

    if (context === "private") {
      const blk = await blockState(req.user.id, callee.id);
      if (blk.byMe || blk.me) {
        return res.status(403).json({ error: "Appel impossible avec ce contact." });
      }
    }

    const id = uid();
    await query(
      `INSERT INTO calls (id, type, context, private_code, space_id, caller_id, callee_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ringing')`,
      [id, type, context, privateCode, spaceId, req.user.id, callee.id]
    );

    res.json({
      callId: id,
      calleeId: callee.id,
      calleeName: callee.firstname,
      calleeAvatar: callee.avatar_url || null,
    });

    // Notification Push d'appel entrant (après la réponse : ne ralentit pas l'appel). Jamais envoyée à l'appelant.
    if (String(callee.id) !== String(req.user.id)) {
      pushIncomingCall({ id, type, caller: req.user, calleeId: callee.id });
      scheduleCallTimeout(id);
    }
  } catch (e) {
    next(e);
  }
});

// Répondre à un appel
app.post("/api/calls/:id/answer", withAuth, async (req, res, next) => {
  try {
    const call = await queryOne("SELECT * FROM calls WHERE id = $1", [req.params.id]);
    if (!call) return res.status(404).json({ error: "Appel introuvable" });
    if (call.callee_id !== req.user.id) {
      return res.status(403).json({ error: "Pas destinataire de cet appel" });
    }
    if (call.status !== "ringing") {
      return res.status(400).json({ error: "Appel déjà traité" });
    }
    await query(
      "UPDATE calls SET status = 'active', updated_at = $1 WHERE id = $2",
      [now(), call.id]
    );
    res.json({ ok: true, callId: call.id });
    pushCallUpdate(call, "close"); // les autres appareils du destinataire arrêtent d'alerter
  } catch (e) {
    next(e);
  }
});

// Refuser un appel
app.post("/api/calls/:id/reject", withAuth, async (req, res, next) => {
  try {
    const call = await queryOne("SELECT * FROM calls WHERE id = $1", [req.params.id]);
    if (!call) return res.status(404).json({ error: "Appel introuvable" });
    if (call.callee_id !== req.user.id && call.caller_id !== req.user.id) {
      return res.status(403).json({ error: "Non autorisé" });
    }
    const wasRinging = call.status === "ringing";
    await query(
      "UPDATE calls SET status = 'rejected', updated_at = $1 WHERE id = $2 AND status IN ('ringing','active')",
      [now(), call.id]
    );
    res.json({ ok: true });
    if (wasRinging) pushCallUpdate(call, "close");
  } catch (e) {
    next(e);
  }
});

// Terminer un appel
app.post("/api/calls/:id/end", withAuth, async (req, res, next) => {
  try {
    const call = await queryOne("SELECT * FROM calls WHERE id = $1", [req.params.id]);
    if (!call) return res.status(404).json({ error: "Appel introuvable" });
    if (call.callee_id !== req.user.id && call.caller_id !== req.user.id) {
      return res.status(403).json({ error: "Non autorisé" });
    }
    const wasRinging = call.status === "ringing";
    await query(
      "UPDATE calls SET status = 'ended', updated_at = $1 WHERE id = $2 AND status IN ('ringing','active')",
      [now(), call.id]
    );
    res.json({ ok: true });
    // L'appelant raccroche pendant que ça sonne : la sonnerie s'arrête et le destinataire voit « Appel manqué »
    if (wasRinging) pushCallUpdate(call, String(call.caller_id) === String(req.user.id) ? "missed" : "close");
  } catch (e) {
    next(e);
  }
});

// Envoyer un signal WebRTC (offer / answer / ice)
app.post("/api/calls/:id/signal", withAuth, async (req, res, next) => {
  try {
    const call = await queryOne("SELECT * FROM calls WHERE id = $1", [req.params.id]);
    if (!call) return res.status(404).json({ error: "Appel introuvable" });
    if (call.callee_id !== req.user.id && call.caller_id !== req.user.id) {
      return res.status(403).json({ error: "Non autorisé" });
    }

    const toUser = req.body.toUser;
    const kind = req.body.kind; // offer | answer | ice
    const payload = req.body.payload;

    if (!toUser || !kind || payload === undefined) {
      return res.status(400).json({ error: "toUser, kind et payload requis" });
    }

    const payloadStr =
      typeof payload === "string" ? payload : JSON.stringify(payload);

    await query(
      `INSERT INTO call_signals (call_id, from_user, to_user, kind, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [call.id, req.user.id, toUser, kind, payloadStr]
    );

    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

// Poll : signaux + appels entrants + mes appels
app.get("/api/calls/poll", withAuth, async (req, res, next) => {
  try {
    const afterId = parseInt(req.query.after || "0", 10) || 0;
    const uid = req.user.id;

    // Signaux destinés à moi (après afterId)
    const signalsRes = await query(
      `SELECT id, call_id, from_user, kind, payload, created_at
       FROM call_signals
       WHERE to_user = $1 AND id > $2
       ORDER BY id ASC
       LIMIT 50`,
      [uid, afterId]
    );

    // Appels entrants en sonnerie
    const incomingRes = await query(
      `SELECT c.id, c.type, c.context, c.private_code, c.space_id,
              c.caller_id, c.status, c.created_at,
              u.firstname AS caller_name, u.avatar_url AS caller_avatar
       FROM calls c
       INNER JOIN users u ON u.id = c.caller_id
       WHERE c.callee_id = $1 AND c.status = 'ringing'
         AND c.created_at > $2
       ORDER BY c.created_at DESC
       LIMIT 5`,
      [uid, now() - 60] // ignore appels > 60s
    );

    // Mes appels récents (caller ou callee) pour statut
    const myCallsRes = await query(
      `SELECT id, type, context, caller_id, callee_id, status, created_at, updated_at
       FROM calls
       WHERE (caller_id = $1 OR callee_id = $1)
         AND created_at > $2
       ORDER BY created_at DESC
       LIMIT 10`,
      [uid, now() - 120]
    );

    res.json({
      signals: signalsRes.rows.map((s) => ({
        id: s.id,
        call_id: s.call_id,
        from_user: s.from_user,
        kind: s.kind,
        payload: s.payload,
        created_at: s.created_at,
      })),
      incoming: incomingRes.rows.map((c) => ({
        id: c.id,
        type: c.type,
        context: c.context,
        private_code: c.private_code,
        space_id: c.space_id,
        caller_id: c.caller_id,
        caller_name: c.caller_name,
        caller_avatar: c.caller_avatar,
        status: c.status,
        created_at: c.created_at,
      })),
      myCalls: myCallsRes.rows,
    });
  } catch (e) {
    next(e);
  }
});

// ========== AMIS (demandes, recherche, suggestions) ==========
function publicUser(u) {
  const first = (u.firstname || "").trim();
  const last = (u.lastname || "").trim();
  return {
    id: u.id,
    name: [first, last].filter(Boolean).join(" ") || u.username || "Utilisateur",
    firstname: u.firstname || null,
    username: u.username || null,
    bio: u.bio || "",
    avatar_url: u.avatar_url || null,
    personal_code: u.personal_code || null,
  };
}

const USER_COLS = "u.id, u.firstname, u.lastname, u.username, u.bio, u.avatar_url, u.personal_code";

// Liste : amis, demandes reçues, demandes envoyées
app.get("/api/friends", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const rows = (await query(
      `SELECT f.status, f.requester_id, f.addressee_id, ${USER_COLS}
         FROM friendships f
         JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
        WHERE f.requester_id = $1 OR f.addressee_id = $1
        ORDER BY f.updated_at DESC`,
      [me]
    )).rows;

    const friends = [], received = [], sent = [];
    for (const r of rows) {
      const u = publicUser(r);
      if (r.status === "accepted") friends.push(u);
      else if (r.addressee_id === me) received.push(u);
      else sent.push(u);
    }
    res.json({ friends, received, sent });
  } catch (e) {
    console.error("friends list", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Recherche par nom ou pseudo
app.get("/api/users/search", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const q = String(req.query.q || "").trim().replace(/^@/, "");
    if (q.length < 2) return res.json({ users: [] });
    const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";

    const rows = (await query(
      `SELECT ${USER_COLS}, f.status AS fstatus, f.requester_id AS freq
         FROM users u
         LEFT JOIN friendships f
           ON (f.requester_id = u.id AND f.addressee_id = $1)
           OR (f.addressee_id = u.id AND f.requester_id = $1)
        WHERE u.id <> $1
          AND NOT EXISTS (SELECT 1 FROM waitlist wl WHERE wl.user_id = u.id)
          AND (u.firstname ILIKE $2 OR u.lastname ILIKE $2 OR u.username ILIKE $2
               OR (COALESCE(u.firstname,'') || ' ' || COALESCE(u.lastname,'')) ILIKE $2)
        ORDER BY u.firstname NULLS LAST
        LIMIT 20`,
      [me, like]
    )).rows;

    res.json({
      users: rows.map((r) => ({
        ...publicUser(r),
        relation: !r.fstatus ? "none" : r.fstatus === "accepted" ? "friend" : r.freq === me ? "sent" : "received",
      })),
    });
  } catch (e) {
    console.error("users search", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Suggestions : espaces en commun (x3) + amis en commun (x2) + derniers inscrits
app.get("/api/users/suggestions", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const rows = (await query(
      `WITH my_spaces AS (
         SELECT space_id FROM space_members WHERE user_id = $1
       ),
       my_friends AS (
         SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS fid
           FROM friendships
          WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)
       ),
       related AS (
         SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS oid
           FROM friendships
          WHERE requester_id = $1 OR addressee_id = $1
       ),
       scored AS (
         SELECT ${USER_COLS}, u.created_at,
           (SELECT COUNT(*) FROM space_members sm
             WHERE sm.user_id = u.id AND sm.space_id IN (SELECT space_id FROM my_spaces))::int AS common_spaces,
           (SELECT COUNT(*) FROM friendships f
             WHERE f.status = 'accepted'
               AND ((f.requester_id = u.id AND f.addressee_id IN (SELECT fid FROM my_friends))
                 OR (f.addressee_id = u.id AND f.requester_id IN (SELECT fid FROM my_friends))))::int AS common_friends
           FROM users u
          WHERE u.id <> $1 AND u.id NOT IN (SELECT oid FROM related)
          AND NOT EXISTS (SELECT 1 FROM waitlist wl WHERE wl.user_id = u.id)
       )
       SELECT * FROM scored
        ORDER BY (3 * common_spaces + 2 * common_friends) DESC, created_at DESC NULLS LAST
        LIMIT 10`,
      [me]
    )).rows;

    res.json({
      users: rows.map((r) => ({
        ...publicUser(r),
        reason: r.common_spaces > 0
          ? "Dans le même espace que toi"
          : r.common_friends > 0
            ? r.common_friends + (r.common_friends > 1 ? " amis en commun" : " ami en commun")
            : "Nouveau sur Align",
      })),
    });
  } catch (e) {
    console.error("users suggestions", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Envoyer une demande (si l'autre nous avait déjà demandé → on devient amis)
app.post("/api/friends/request", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const other = String(req.body.userId || "").trim();
    if (!other) return res.status(400).json({ error: "userId requis" });
    if (other === me) return res.status(400).json({ error: "Tu ne peux pas t'ajouter toi-même" });

    const target = await queryOne(
      "SELECT id FROM users u WHERE u.id = $1 AND NOT EXISTS (SELECT 1 FROM waitlist wl WHERE wl.user_id = u.id)",
      [other]
    );
    if (!target) return res.status(404).json({ error: "Utilisateur introuvable" });

    const existing = await queryOne(
      `SELECT * FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
      [me, other]
    );

    if (existing) {
      if (existing.status === "accepted") return res.json({ status: "accepted" });
      if (existing.requester_id === me) return res.json({ status: "pending" });
      await query(
        "UPDATE friendships SET status = 'accepted', updated_at = EXTRACT(EPOCH FROM NOW())::BIGINT WHERE id = $1",
        [existing.id]
      );
      return res.json({ status: "accepted" });
    }

    await query(
      "INSERT INTO friendships (id, requester_id, addressee_id, status) VALUES ($1, $2, $3, 'pending') ON CONFLICT DO NOTHING",
      [uid(), me, other]
    );

    const myName = req.user.firstname || req.user.username || "Quelqu'un";
    sendPushToUsers([other], {
      title: "Nouvelle demande d'ami",
      body: myName + " souhaite devenir ton ami(e)",
    }).catch(() => {});

    res.json({ status: "pending" });
  } catch (e) {
    console.error("friend request", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Accepter une demande reçue
app.post("/api/friends/:userId/accept", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const other = String(req.params.userId);
    const r = await query(
      `UPDATE friendships SET status = 'accepted', updated_at = EXTRACT(EPOCH FROM NOW())::BIGINT
        WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'`,
      [other, me]
    );
    if (!r.rowCount) return res.status(404).json({ error: "Demande introuvable" });
    res.json({ ok: true });
  } catch (e) {
    console.error("friend accept", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Refuser une demande reçue
app.post("/api/friends/:userId/decline", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const other = String(req.params.userId);
    await query(
      "DELETE FROM friendships WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'",
      [other, me]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error("friend decline", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// Annuler une demande envoyée, ou retirer un ami
app.delete("/api/friends/:userId", withAuth, async (req, res) => {
  try {
    const me = String(req.user.id);
    const other = String(req.params.userId);
    await query(
      `DELETE FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
      [me, other]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error("friend delete", e);
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

// ========== STATUTS (24 h) – voir status-api.js ==========
const statusUpload = multer({ storage, limits: { fileSize: STATUS_MAX_BYTES, files: 1 }, fileFilter: statusFileFilter }).single("file");
// Accès administrateur (e-mail + mot de passe, tables admin_*), séparé des comptes utilisateurs – voir admin-api.js
const admin = registerAdminRoutes(app, { query, queryOne, hashSecret, verifySecret, dummyHash, ipLimited, uid, now, personalCode });
// Centre de notifications (groupes, statuts) : boîte de réception + préférences, pousse via sendPushToUsers
const notifs = registerNotificationRoutes(app, { query, queryOne, withAuth, uid, now, sendPushToUsers });
const statusApi = registerStatusRoutes(app, {
  query, queryOne, withAuth, uid, now, publicUser, statusUpload, notify: notifs.notify, notifIcon: notifs.iconOf,
  withAdmin: admin.withAdmin, officialId: OFFICIAL_ID,
  deliverStatusReply, cleanClientId,
});

// ========== SCHEMA SAFE (colonnes manquantes) ==========
async function ensureSchema() {
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS private_chats (
        code TEXT PRIMARY KEY,
        user_a TEXT NOT NULL,
        user_b TEXT NOT NULL,
        other_name TEXT,
        other_avatar TEXT,
        pinned INTEGER DEFAULT 0,
        archived INTEGER DEFAULT 0,
        updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    // Ajouter colonnes si table existait sans elles
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS other_name TEXT`).catch(() => {});
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS other_avatar TEXT`).catch(() => {});
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS pinned INTEGER DEFAULT 0`).catch(() => {});
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS archived INTEGER DEFAULT 0`).catch(() => {});
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS updated_at BIGINT`).catch(() => {});
    // Présence (en ligne) + blocage
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen BIGINT`).catch(() => {});
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS presence_off INTEGER DEFAULT 0`).catch(() => {});
    await query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS blocked_hidden INTEGER DEFAULT 0`).catch(() => {});
    // Réponses aux statuts + demandes de message + confidentialité + pagination (ajouts uniquement)
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS request_state TEXT NOT NULL DEFAULT 'accepted'`).catch((e) => console.warn("request_state", e.message));
    await query(`ALTER TABLE private_chats ADD COLUMN IF NOT EXISTS requester_id TEXT`).catch(() => {});
    await query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_status_id TEXT`).catch(() => {});
    await query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_preview TEXT`).catch(() => {});
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS status_reply_policy TEXT NOT NULL DEFAULT 'everyone'`).catch(() => {});
    await query(`CREATE INDEX IF NOT EXISTS idx_messages_private_time ON messages (private_code, created_at DESC, id DESC) WHERE private_code IS NOT NULL`).catch(() => {});
    await query(`CREATE INDEX IF NOT EXISTS idx_messages_space_time ON messages (space_id, created_at DESC, id DESC) WHERE space_id IS NOT NULL`).catch(() => {});
    await query(`
      CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
        PRIMARY KEY (blocker_id, blocked_id)
      )
    `).catch((e) => console.warn("user_blocks:", e.message));
    await query(`CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks (blocked_id)`).catch(() => {});
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS personal_code TEXT`).catch(() => {});
    await query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS thread TEXT DEFAULT 'general'`).catch(() => {});
    await query(`UPDATE messages SET thread = 'general' WHERE thread IS NULL`).catch(() => {});

    // Tables décisions / votes
    await query(`
      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        question TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS decision_options (
        id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL,
        text TEXT NOT NULL,
        votes INTEGER DEFAULT 0
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS decision_votes (
        decision_id TEXT NOT NULL,
        option_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (decision_id, user_id)
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS friendships (
        id TEXT PRIMARY KEY,
        requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
        updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
        CHECK (requester_id <> addressee_id)
      )
    `);
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair_idx ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id))`);
    await query(`CREATE INDEX IF NOT EXISTS friendships_addressee_idx ON friendships (addressee_id, status)`);
    // Identités externes (Facebook) + états OAuth + demandes de liaison (tables NOUVELLES, users inchangée)
    await query(`
      CREATE TABLE IF NOT EXISTS auth_identities (
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT,
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
        PRIMARY KEY (provider, provider_user_id),
        UNIQUE (user_id, provider)
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS oauth_states (
        state_hash TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        link_token_hash TEXT,
        link_user_id TEXT,
        expires_at BIGINT NOT NULL
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS auth_link_requests (
        token_hash TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        email TEXT,
        target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS auth_local (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        password_hash TEXT NOT NULL,
        recovery_hash TEXT NOT NULL,
        fail_count INTEGER NOT NULL DEFAULT 0,
        locked_until BIGINT NOT NULL DEFAULT 0,
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS app_limits (
        country TEXT PRIMARY KEY,
        max_users INTEGER NOT NULL
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS user_countries (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        country TEXT NOT NULL,
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS waitlist (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        country TEXT NOT NULL,
        created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    await query(`CREATE INDEX IF NOT EXISTS idx_waitlist_country ON waitlist (country, created_at)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_user_countries_country ON user_countries (country)`);
    await query(`INSERT INTO app_limits (country, max_users) VALUES ('CI', 150), ('ML', 50), ('TG', 50), ('US', 50) ON CONFLICT DO NOTHING`);
    await query(`CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users (lower(username))`).catch(() => {});
    await query(`CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email))`).catch(() => {});
    await ensureStatusSchema(query); // tables statuses + status_views (additif)
    await ensureNotificationSchema(query); // tables notifications + notification_prefs (additif, rejouable)
    await admin.ensureAdminSchema(); // tables admin_* + profil officiel (sans doublon) + compte admin (1re fois)
    // Message de bienvenue : modèle + journal anti-doublon (identique au script SQL pour Neon, rejouable)
    await query(`
      CREATE TABLE IF NOT EXISTS message_templates (
        key TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        active_since BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
        updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS welcome_log (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        chat_code TEXT,
        message_id TEXT,
        sent_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )
    `);
    await query(`INSERT INTO message_templates (key, content) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`, [WELCOME_KEY, WELCOME_DEFAULT]);
    console.log("Schema private_chats + decisions OK");
  } catch (e) {
    console.warn("ensureSchema:", e.message);
  }
}

// Error handler
app.use((err, req, res, next) => {
  console.error("Unhandled:", err);
  res.status(500).json({ error: err.message || "Erreur serveur" });
});

// ========== ENTRÉE AUTOMATIQUE DEPUIS LA LISTE D'ATTENTE ==========
// Toutes les 10 min : s'il y a des places libres dans un pays ouvert (app_limits),
// les premiers de la file (ordre d'arrivée) deviennent actifs. Même verrou que claimSeat().
const PROMOTE_EVERY_MS = 10 * 60 * 1000;

async function promoteWaitlist() {
  try {
    // Rien en attente : aucune connexion dédiée, aucun coût
    if (!(await queryOne("SELECT 1 AS x FROM waitlist LIMIT 1"))) return;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('align_seats'))");
      const limits = (await client.query("SELECT country, max_users FROM app_limits")).rows;
      let admitted = 0;
      for (const l of limits) {
        const used = (
          await client.query("SELECT COUNT(*)::int AS n FROM user_countries WHERE country = $1", [l.country])
        ).rows[0].n;
        const free = l.max_users - used;
        if (free <= 0) continue;
        const r = await client.query(
          `WITH next AS (
             SELECT user_id FROM waitlist WHERE country = $1::text
             ORDER BY created_at, user_id LIMIT $2::int
           ), ins AS (
             INSERT INTO user_countries (user_id, country)
             SELECT user_id, $1::text FROM next
             ON CONFLICT DO NOTHING RETURNING user_id
           )
           DELETE FROM waitlist WHERE user_id IN (SELECT user_id FROM ins)`,
          [l.country, free]
        );
        admitted += r.rowCount;
      }
      await client.query("COMMIT");
      if (admitted) console.log(`[waitlist] ${admitted} personne(s) admise(s)`);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (e) {
    console.error("promoteWaitlist :", { message: e.message });
  }
}

function startWaitlistPromotion() {
  const cycle = async () => { await promoteWaitlist(); await sendWelcomeSweep(); };
  cycle();
  setInterval(cycle, PROMOTE_EVERY_MS);
}

ensureSchema().then(() => {
  app.listen(PORT, () => {
    console.log("Align API on port", PORT);
  });
  startWaitlistPromotion();
  setTimeout(() => { migrateHeavyAvatars(); }, 8000); // avatars en base64 → Cloudinary (une fois, en arrière-plan)
  notifs.startCleanup(); // notifications de plus de 30 jours
  statusApi.startCleanup(); // supprime les statuts expirés (+ médias Cloudinary) toutes les 10 min
}).catch((e) => {
  console.error("Boot failed", e);
  app.listen(PORT, () => {
    console.log("Align API on port", PORT, "(schema skip)");
  });
});
