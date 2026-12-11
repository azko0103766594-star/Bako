/**
 * admin-api.js – Accès administrateur Align (SÉPARÉ des comptes utilisateurs).
 *
 * - Connexion : pseudo (officiel.align) + mot de passe (haché scrypt), table admin_accounts. Aucun lien avec users :
 *   le profil public « align_official » n'a ni mot de passe ni droits admin.
 * - Sessions admin : table admin_sessions, jeton aléatoire (haché en base), 8 h. Un jeton utilisateur
 *   ne fonctionne pas ici, et un jeton admin ne fonctionne pas sur les routes utilisateur.
 * - Le mot de passe n'est JAMAIS écrit dans le code : à la première mise en route il est lu dans la
 *   variable d'environnement ADMIN_INITIAL_PASSWORD (Render), haché, puis plus jamais relu.
 *
 * Variables (Render) :
 *   ADMIN_INITIAL_PASSWORD  12 caractères minimum, utilisé UNIQUEMENT si le compte admin n'existe pas encore
 *   ADMIN_USERNAME          pseudo de connexion admin, défaut : officiel.align
 *   ADMIN_EMAIL             e-mail du profil public officiel (users), défaut : officiel.align@gmail.com
 *   OFFICIAL_USER_ID        défaut : align_official (id du profil public officiel dans users)
 */

import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const OFFICIAL_ID = (process.env.OFFICIAL_USER_ID || "align_official").trim() || "align_official";
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "officiel.align@gmail.com").trim().toLowerCase();
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || "officiel.align").trim().toLowerCase();
const ADMIN_SESSION_SECS = 8 * 60 * 60;
const ADMIN_MAX_FAILS = 5;
const ADMIN_LOCK_SECS = 15 * 60;
const ADMIN_PASSWORD_MIN = 12;

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

export function registerAdminRoutes(app, deps) {
  const { query, queryOne, hashSecret, verifySecret, dummyHash, ipLimited, uid, now, personalCode } = deps;

  // ---------- Tables (additives, rejouables, sans doublon) ----------
  async function ensureAdminSchema() {
    try {
      await query(`CREATE TABLE IF NOT EXISTS admin_accounts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        fail_count INTEGER NOT NULL DEFAULT 0,
        locked_until BIGINT NOT NULL DEFAULT 0,
        created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT),
        updated_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
      )`);
      await query(`CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_email_idx ON admin_accounts (lower(email))`);
      // Connexion par pseudo : colonne ajoutée, et un compte déjà créé avec l'e-mail est migré (pas de doublon)
      await query(`ALTER TABLE admin_accounts ADD COLUMN IF NOT EXISTS username TEXT`);
      await query(`UPDATE admin_accounts SET username = $1 WHERE lower(email) = $2 AND username IS NULL`, [ADMIN_USERNAME, ADMIN_EMAIL]);
      await query(`CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_username_idx ON admin_accounts (lower(username))`);
      await query(`CREATE TABLE IF NOT EXISTS admin_sessions (
        token_hash TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL
      )`);
      await query(`CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions (admin_id)`);

      // Colonne « type » sur users (déjà présente dans Neon : sans effet). Informatif : les droits
      // ne dépendent jamais de cette colonne, seulement de l'id officiel + d'une session admin.
      await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'user'`);

      // Profil public officiel : créé seulement s'il n'existe NI par id NI par e-mail (aucun doublon)
      const byId = await queryOne("SELECT id FROM users WHERE id = $1", [OFFICIAL_ID]);
      const byMail = await queryOne("SELECT id FROM users WHERE lower(email) = $1", [ADMIN_EMAIL]);
      if (!byId && byMail) {
        console.warn(`[admin] ${ADMIN_EMAIL} existe dans users avec l'id « ${byMail.id} » ≠ « ${OFFICIAL_ID} » : ` +
          `aucun profil créé. Aligne OFFICIAL_USER_ID ou l'id dans Neon.`);
      } else if (!byId) {
        for (let i = 0; i < 5; i++) {
          const r = await query(
            `INSERT INTO users (id, email, firstname, username, avatar_url, personal_code, type)
             VALUES ($1, $2, 'Align Officiel', 'align_official', '', $3, 'official') ON CONFLICT DO NOTHING`,
            [OFFICIAL_ID, ADMIN_EMAIL, personalCode()]
          );
          if (r.rowCount === 1 || (await queryOne("SELECT id FROM users WHERE id = $1", [OFFICIAL_ID]))) break;
        }
        console.log("[admin] profil officiel créé");
      }
      await query(`UPDATE users SET type = 'official' WHERE id = $1 AND type IS DISTINCT FROM 'official'`, [OFFICIAL_ID]);

      // Compte administrateur : créé une seule fois à partir de ADMIN_INITIAL_PASSWORD
      const has = await queryOne("SELECT 1 AS x FROM admin_accounts WHERE lower(username) = $1 OR lower(email) = $2", [ADMIN_USERNAME, ADMIN_EMAIL]);
      if (!has) {
        const pw = process.env.ADMIN_INITIAL_PASSWORD || "";
        if (!pw) {
          console.warn("[admin] aucun compte admin : définis ADMIN_INITIAL_PASSWORD (12 caractères min) puis redémarre.");
        } else if (pw.length < ADMIN_PASSWORD_MIN || pw.length > 128) {
          console.warn(`[admin] ADMIN_INITIAL_PASSWORD invalide (${ADMIN_PASSWORD_MIN} à 128 caractères) : compte non créé.`);
        } else {
          await query(
            `INSERT INTO admin_accounts (id, email, username, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
            [uid(), ADMIN_EMAIL, ADMIN_USERNAME, await hashSecret(pw)]
          );
          console.log(`[admin] compte admin créé (pseudo ${ADMIN_USERNAME}) (tu peux supprimer ADMIN_INITIAL_PASSWORD de Render)`);
        }
      }
      await query("DELETE FROM admin_sessions WHERE expires_at < $1", [now()]).catch(() => {});
      console.log("Schema admin OK");
    } catch (e) {
      console.warn("ensureAdminSchema:", e.message);
    }
  }

  // ---------- Middleware : session administrateur obligatoire ----------
  async function withAdmin(req, res, next) {
    try {
      const auth = req.headers.authorization || "";
      if (!auth.startsWith("Bearer ")) return res.status(401).json({ error: "Connexion administrateur requise" });
      const tokenHash = sha256(auth.slice(7));
      const s = await queryOne(
        `SELECT s.admin_id, s.expires_at, a.email, a.username
           FROM admin_sessions s JOIN admin_accounts a ON a.id = s.admin_id
          WHERE s.token_hash = $1`,
        [tokenHash]
      );
      if (!s || Number(s.expires_at) < now()) return res.status(401).json({ error: "Session administrateur expirée" });
      req.admin = { id: s.admin_id, email: s.email, username: s.username };
      req.adminTokenHash = tokenHash;
      req.asOfficial = true; // les statuts publiés avec cette session le sont au nom du compte officiel
      next();
    } catch (e) {
      console.error("withAdmin", e.message);
      res.status(500).json({ error: "Erreur serveur" });
    }
  }

  async function registerFailure(adminId) {
    await query(
      `UPDATE admin_accounts SET
         fail_count = CASE WHEN fail_count + 1 >= $2 THEN 0 ELSE fail_count + 1 END,
         locked_until = CASE WHEN fail_count + 1 >= $2 THEN $3 ELSE locked_until END
       WHERE id = $1`,
      [adminId, ADMIN_MAX_FAILS, now() + ADMIN_LOCK_SECS]
    );
  }
  const lockedMsg = (row) => `Trop d'essais. Réessaie dans ${Math.max(1, Math.ceil((Number(row.locked_until) - now()) / 60))} min.`;

  async function officialInfo() {
    const u = await queryOne("SELECT id, firstname, lastname, username, avatar_url FROM users WHERE id = $1", [OFFICIAL_ID]);
    return u
      ? { id: u.id, name: [u.firstname, u.lastname].filter(Boolean).join(" ") || u.username || "Align Officiel", username: u.username || null, avatar_url: u.avatar_url || null }
      : { id: OFFICIAL_ID, name: "Align Officiel", username: null, avatar_url: null, missing: true };
  }

  // ---------- Routes ----------
  // Page du panneau (en-têtes anti-cache / anti-iframe / anti-indexation)
  app.get("/admin", (req, res) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    });
    res.sendFile(path.join(__dirname, "admin.html"));
  });

  app.post("/api/admin/login", async (req, res) => {
    try {
      if (ipLimited(req, "admin-login", 10, 15 * 60 * 1000)) {
        return res.status(429).json({ error: "Trop de tentatives, réessaie plus tard." });
      }
      const username = String((req.body && req.body.username) || "").trim().toLowerCase();
      const password = String((req.body && req.body.password) || "");
      if (!username || username.length > 64 || !password || password.length > 128) {
        return res.status(400).json({ error: "Pseudo et mot de passe requis" });
      }
      const row = await queryOne("SELECT * FROM admin_accounts WHERE lower(username) = $1", [username]);
      if (row && Number(row.locked_until) > now()) return res.status(429).json({ error: lockedMsg(row) });

      // Même coût de calcul que le compte existe ou non
      const ok = await verifySecret(password, row ? row.password_hash : await dummyHash());
      if (!row || !ok) {
        if (row) await registerFailure(row.id);
        return res.status(401).json({ error: "Pseudo ou mot de passe incorrect" });
      }
      await query("UPDATE admin_accounts SET fail_count = 0, locked_until = 0 WHERE id = $1", [row.id]);
      await query("DELETE FROM admin_sessions WHERE expires_at < $1", [now()]).catch(() => {});
      const token = "adm_" + crypto.randomBytes(32).toString("hex");
      await query("INSERT INTO admin_sessions (token_hash, admin_id, expires_at) VALUES ($1, $2, $3)", [
        sha256(token), row.id, now() + ADMIN_SESSION_SECS,
      ]);
      res.json({ token, expires_in: ADMIN_SESSION_SECS, username: row.username, official: await officialInfo() });
    } catch (e) {
      console.error("admin login:", e.message);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  app.get("/api/admin/me", withAdmin, async (req, res) => {
    res.json({ username: req.admin.username, official: await officialInfo() });
  });

  app.post("/api/admin/logout", withAdmin, async (req, res) => {
    await query("DELETE FROM admin_sessions WHERE token_hash = $1", [req.adminTokenHash]).catch(() => {});
    res.json({ ok: true });
  });

  app.post("/api/admin/password", withAdmin, async (req, res) => {
    try {
      if (ipLimited(req, "admin-pw", 10, 15 * 60 * 1000)) {
        return res.status(429).json({ error: "Trop de tentatives, réessaie plus tard." });
      }
      const current = String((req.body && req.body.currentPassword) || "");
      const next = String((req.body && req.body.newPassword) || "");
      if (next.length < ADMIN_PASSWORD_MIN || next.length > 128) {
        return res.status(400).json({ error: `Nouveau mot de passe : ${ADMIN_PASSWORD_MIN} caractères minimum` });
      }
      const row = await queryOne("SELECT * FROM admin_accounts WHERE id = $1", [req.admin.id]);
      if (row && Number(row.locked_until) > now()) return res.status(429).json({ error: lockedMsg(row) });
      if (!row || !(await verifySecret(current, row.password_hash))) {
        if (row) await registerFailure(row.id);
        return res.status(401).json({ error: "Mot de passe actuel incorrect" });
      }
      await query("UPDATE admin_accounts SET password_hash = $1, fail_count = 0, locked_until = 0, updated_at = $2 WHERE id = $3", [
        await hashSecret(next), now(), row.id,
      ]);
      // Les autres appareils sont déconnectés ; cette session reste valide
      await query("DELETE FROM admin_sessions WHERE admin_id = $1 AND token_hash <> $2", [row.id, req.adminTokenHash]);
      res.json({ ok: true });
    } catch (e) {
      console.error("admin password:", e.message);
      res.status(500).json({ error: "Erreur serveur" });
    }
  });

  return { withAdmin, ensureAdminSchema, OFFICIAL_ID };
}
