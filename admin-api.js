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
      await ensureStatsSchema();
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

  // ---------- Statistiques : activité quotidienne (1 ligne par utilisateur et par jour, jour UTC) ----------
  async function ensureStatsSchema() {
    try {
      await query(`CREATE TABLE IF NOT EXISTS user_activity_daily (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        day DATE NOT NULL,
        PRIMARY KEY (user_id, day)
      )`);
      await query(`CREATE INDEX IF NOT EXISTS idx_user_activity_day ON user_activity_daily (day)`);
      await query(`CREATE TABLE IF NOT EXISTS app_installs (
        device_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        first_seen BIGINT NOT NULL,
        last_seen BIGINT NOT NULL,
        source TEXT NOT NULL DEFAULT 'standalone',
        platform TEXT NOT NULL DEFAULT 'other'
      )`);
      await query(`CREATE INDEX IF NOT EXISTS idx_app_installs_first ON app_installs (first_seen)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_messages_created ON messages (created_at)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_statuses_created ON statuses (created_at)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_users_created ON users (created_at)`);
      // Reprise de l'historique, une seule fois (table vide) : jour d'inscription + jours où l'utilisateur
      // a envoyé un message ou publié un statut. Avant cette date, « actif » = a écrit ou publié.
      const has = await queryOne("SELECT 1 AS x FROM user_activity_daily LIMIT 1");
      if (!has) {
        await query(`INSERT INTO user_activity_daily (user_id, day)
          SELECT id, (to_timestamp(created_at) AT TIME ZONE 'UTC')::date FROM users WHERE created_at IS NOT NULL
          ON CONFLICT DO NOTHING`);
        await query(`INSERT INTO user_activity_daily (user_id, day)
          SELECT DISTINCT m.author_id, (to_timestamp(m.created_at) AT TIME ZONE 'UTC')::date
            FROM messages m JOIN users u ON u.id = m.author_id WHERE m.created_at IS NOT NULL
          ON CONFLICT DO NOTHING`);
        await query(`INSERT INTO user_activity_daily (user_id, day)
          SELECT DISTINCT user_id, (to_timestamp(created_at) AT TIME ZONE 'UTC')::date FROM statuses
          ON CONFLICT DO NOTHING`);
        console.log("[stats] historique d'activité repris");
      }
    } catch (e) {
      console.warn("ensureStatsSchema:", e.message);
    }
  }

  const DAY = 86400;
  const iso = (d) => new Date(d * 1000).toISOString().slice(0, 10);
  let statsCache = { at: 0, data: null };

  async function computeStats() {
    const t = now();
    const today0 = Math.floor(t / DAY) * DAY;           // minuit UTC
    const d = (n) => today0 - n * DAY;
    const O = OFFICIAL_ID;
    const dayOf = "(to_timestamp($1) AT TIME ZONE 'UTC')::date";
    const num = (v) => Number(v || 0);

    // Inscriptions (le compte officiel n'est pas compté)
    const su = await queryOne(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE created_at >= $2) AS today,
              count(*) FILTER (WHERE created_at >= $3) AS d7,
              count(*) FILTER (WHERE created_at >= $4) AS d30,
              count(*) FILTER (WHERE created_at >= $5 AND created_at < $3) AS prev7
         FROM users WHERE id <> $1`,
      [O, d(0), d(6), d(29), d(13)]
    );
    // Série quotidienne des inscriptions (30 j), hebdo (8 sem.), mensuelle (6 mois) – jours UTC
    const suDays = await query(
      `SELECT to_char((to_timestamp(created_at) AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS k, count(*) AS n
         FROM users WHERE id <> $1 AND created_at >= $2 GROUP BY 1`, [O, d(190)]
    );
    const bySignupDay = {}; suDays.rows.forEach((r) => { bySignupDay[r.k] = num(r.n); });

    // Actifs
    const act = await queryOne(
      `SELECT count(DISTINCT user_id) FILTER (WHERE day = ${dayOf.replace("$1", "$2")}) AS dau,
              count(DISTINCT user_id) FILTER (WHERE day = ${dayOf.replace("$1", "$3")}) AS dau_prev,
              count(DISTINCT user_id) FILTER (WHERE day >= ${dayOf.replace("$1", "$4")}) AS wau,
              count(DISTINCT user_id) AS mau
         FROM user_activity_daily WHERE user_id <> $1 AND day >= ${dayOf.replace("$1", "$5")}`,
      [O, t, d(1), d(6), d(29)]
    );
    const actDays = await query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS k, count(*) AS n FROM user_activity_daily
        WHERE user_id <> $1 AND day >= ${dayOf.replace("$1", "$2")} GROUP BY 1`, [O, d(29)]
    );
    const byActiveDay = {}; actDays.rows.forEach((r) => { byActiveDay[r.k] = num(r.n); });

    // Rétention : part des inscrits qui reviennent EXACTEMENT 7 (ou 30) jours après leur jour d'inscription
    const ret = async (n, from, to) => {
      const r = await queryOne(
        `SELECT count(*) AS cohort, count(a.user_id) AS kept
           FROM users u
           LEFT JOIN user_activity_daily a ON a.user_id = u.id
                AND a.day = (to_timestamp(u.created_at) AT TIME ZONE 'UTC')::date + ${n}
          WHERE u.id <> $1 AND u.created_at >= $2 AND u.created_at < $3`,
        [O, from, to]
      );
      const cohort = num(r.cohort), kept = num(r.kept);
      return { cohort, kept, rate: cohort ? Math.round((kept / cohort) * 1000) / 10 : null };
    };
    const r7 = await ret(7, d(36), d(6));     // inscrits il y a 7 à 36 jours
    const r30 = await ret(30, d(59), d(29));  // inscrits il y a 30 à 59 jours

    // Messages (hors compte officiel)
    const ms = await queryOne(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE created_at >= $2) AS today,
              count(*) FILTER (WHERE created_at >= $3) AS d7,
              count(*) FILTER (WHERE created_at >= $4) AS d30,
              count(*) FILTER (WHERE space_id IS NOT NULL AND created_at >= $4) AS groups30,
              count(*) FILTER (WHERE private_code IS NOT NULL AND created_at >= $4) AS private30
         FROM messages WHERE author_id <> $1`,
      [O, d(0), d(6), d(29)]
    );
    const msDays = await query(
      `SELECT to_char((to_timestamp(created_at) AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS k, count(*) AS n
         FROM messages WHERE author_id <> $1 AND created_at >= $2 GROUP BY 1`, [O, d(29)]
    );
    const byMsgDay = {}; msDays.rows.forEach((r) => { byMsgDay[r.k] = num(r.n); });

    // Groupes
    const gr = await queryOne(
      `SELECT (SELECT count(*) FROM spaces) AS total,
              count(DISTINCT space_id) FILTER (WHERE created_at >= $2) AS a24,
              count(DISTINCT space_id) FILTER (WHERE created_at >= $3) AS a7,
              count(DISTINCT space_id) FILTER (WHERE created_at >= $4) AS a30
         FROM messages WHERE space_id IS NOT NULL AND author_id <> $1 AND created_at >= $4`,
      [O, t - DAY, d(6), d(29)]
    );

    // Statuts (hors compte officiel)
    const stt = await queryOne(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE created_at >= $2) AS today,
              count(*) FILTER (WHERE created_at >= $3) AS d7,
              count(*) FILTER (WHERE created_at >= $4) AS d30
         FROM statuses WHERE user_id <> $1`,
      [O, d(0), d(6), d(29)]
    );
    const stDays = await query(
      `SELECT to_char((to_timestamp(created_at) AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS k, count(*) AS n
         FROM statuses WHERE user_id <> $1 AND created_at >= $2 GROUP BY 1`, [O, d(29)]
    );
    const byStDay = {}; stDays.rows.forEach((r) => { byStDay[r.k] = num(r.n); });

    // Inscriptions par pays (places prises / places max, liste d'attente). Tables absentes → liste vide.
    let countries = [], unknown = 0;
    try {
      const cu = await query(
        `SELECT uc.country, count(*) AS n, count(*) FILTER (WHERE u.created_at >= $2) AS d7
           FROM user_countries uc JOIN users u ON u.id = uc.user_id WHERE u.id <> $1 GROUP BY uc.country`, [O, d(6)]);
      const lim = await query("SELECT country, max_users FROM app_limits");
      const wl = await query(
        `SELECT w.country, count(*) AS n FROM waitlist w JOIN users u ON u.id = w.user_id WHERE u.id <> $1 GROUP BY w.country`, [O]);
      const map = {};
      const ent = (c) => (map[c] = map[c] || { country: c, count: 0, d7: 0, max: null, waitlist: 0 });
      cu.rows.forEach((r) => { const e = ent(r.country); e.count = num(r.n); e.d7 = num(r.d7); });
      lim.rows.forEach((r) => { ent(r.country).max = num(r.max_users); });
      wl.rows.forEach((r) => { ent(r.country).waitlist = num(r.n); });
      countries = Object.values(map).sort((a, b) => b.count - a.count || b.waitlist - a.waitlist || a.country.localeCompare(b.country));
      const inCountry = countries.reduce((a, c) => a + c.count + c.waitlist, 0);
      unknown = Math.max(0, num(su.total) - inCountry);
    } catch (e) { console.warn("stats pays:", e.message); }

    // Installations de l'appli (appareils distincts ayant ouvert Align installé, ou déclenché « appinstalled »)
    let inst = { total: 0, today: 0, d7: 0, users: 0, android: 0, ios: 0, desktop: 0 };
    try {
      const r = await queryOne(
        `SELECT count(*) AS total,
                count(*) FILTER (WHERE first_seen >= $2) AS today,
                count(*) FILTER (WHERE first_seen >= $3) AS d7,
                count(DISTINCT user_id) AS users,
                count(*) FILTER (WHERE platform = 'android') AS android,
                count(*) FILTER (WHERE platform = 'ios') AS ios,
                count(*) FILTER (WHERE platform = 'desktop') AS desktop
           FROM app_installs WHERE user_id <> $1`, [O, d(0), d(6)]);
      inst = { total: num(r.total), today: num(r.today), d7: num(r.d7), users: num(r.users), android: num(r.android), ios: num(r.ios), desktop: num(r.desktop) };
    } catch (e) { console.warn("stats installations:", e.message); }
    inst.usersPct = num(su.total) ? Math.round((inst.users / num(su.total)) * 1000) / 10 : null;

    // Séries
    const days30 = []; for (let i = 29; i >= 0; i--) days30.push(iso(d(i)));
    const series = (m) => days30.map((k) => ({ label: k, value: m[k] || 0 }));
    const weeks = []; // 8 dernières semaines (lundi→dimanche UTC, la dernière en cours)
    const dow = (new Date(today0 * 1000).getUTCDay() + 6) % 7; // 0 = lundi
    for (let w = 7; w >= 0; w--) {
      const start = today0 - dow * DAY - w * 7 * DAY; let n = 0;
      for (let i = 0; i < 7; i++) n += bySignupDay[iso(start + i * DAY)] || 0;
      weeks.push({ label: iso(start), value: n });
    }
    const months = []; const nowD = new Date(today0 * 1000);
    for (let m = 5; m >= 0; m--) {
      const first = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth() - m, 1));
      const key = first.toISOString().slice(0, 7); let n = 0;
      Object.keys(bySignupDay).forEach((k) => { if (k.slice(0, 7) === key) n += bySignupDay[k]; });
      months.push({ label: key, value: n });
    }
    const dau = num(act.dau), mau = num(act.mau);
    const prev7 = num(su.prev7), d7 = num(su.d7);
    return {
      generatedAt: t,
      timezone: "UTC",
      signups: {
        total: num(su.total), today: num(su.today), d7, d30: num(su.d30), prev7,
        growth7Pct: prev7 ? Math.round(((d7 - prev7) / prev7) * 1000) / 10 : null,
        perDay: series(bySignupDay), perWeek: weeks, perMonth: months,
      },
      active: {
        dau, dauYesterday: num(act.dau_prev), wau: num(act.wau), mau,
        stickinessPct: mau ? Math.round((dau / mau) * 1000) / 10 : null,
        perDay: series(byActiveDay),
      },
      retention: { d7: r7, d30: r30 },
      countries: { list: countries, unknown },
      installs: inst,
      groups: { total: num(gr.total), active24h: num(gr.a24), active7d: num(gr.a7), active30d: num(gr.a30) },
      messages: {
        total: num(ms.total), today: num(ms.today), d7: num(ms.d7), d30: num(ms.d30),
        groups30d: num(ms.groups30), private30d: num(ms.private30), perDay: series(byMsgDay),
      },
      statuses: { total: num(stt.total), today: num(stt.today), d7: num(stt.d7), d30: num(stt.d30), perDay: series(byStDay) },
    };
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

  // Statistiques (lecture seule, mises en cache 60 s pour ne pas charger la base)
  app.get("/api/admin/stats", withAdmin, async (req, res) => {
    try {
      const fresh = req.query && req.query.refresh === "1";
      if (!fresh && statsCache.data && Date.now() - statsCache.at < 60000) return res.json(statsCache.data);
      const data = await computeStats();
      statsCache = { at: Date.now(), data };
      res.set("Cache-Control", "no-store");
      res.json(data);
    } catch (e) {
      console.error("admin stats:", e.message);
      res.status(500).json({ error: "Calcul des statistiques impossible" });
    }
  });

  return { withAdmin, ensureAdminSchema, OFFICIAL_ID };
}
