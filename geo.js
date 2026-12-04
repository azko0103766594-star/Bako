// Vercel Function : /api/geo
// Lit le pays détecté par Vercel et le signe (valable 10 min) avec GEO_SECRET.
// Le backend Render vérifie la signature : le pays ne peut pas être falsifié par le navigateur.
import crypto from "crypto";

export default function handler(req, res) {
  // Le site Align est servi depuis un autre domaine (Render) : autoriser l'appel
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();

  const secret = process.env.GEO_SECRET;
  if (!secret) return res.status(500).json({ error: "GEO_SECRET manquant" });

  const country = String(req.headers["x-vercel-ip-country"] || "").toUpperCase().slice(0, 2);
  if (!/^[A-Z]{2}$/.test(country)) return res.status(200).json({ country: null, token: null });

  const exp = Math.floor(Date.now() / 1000) + 600;
  const sig = crypto.createHmac("sha256", secret).update(`${country}.${exp}`).digest("hex");

  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ country, token: `${country}.${exp}.${sig}` });
}
