import type { Env, Utilisateur } from "../env";
import { envoyerMail } from "./mail";
import { journaliser } from "./reglages";
import { isoDans, jetonAleatoire, sha256Hex } from "./util";

// Connexion au site par un code à 6 chiffres reçu sur l'adresse mail pro, sans mot de passe.

export const COOKIE = "serge_session";
const DUREE_SESSION = 30 * 86_400_000;
const DUREE_CODE = 10 * 60_000;

export function estModeTest(env: Env): boolean {
  return env.ENVIRONNEMENT === "dev" || env.ENVIRONNEMENT === "test" || env.ENVIRONNEMENT === "demo";
}

/** Crée les administrateurs de départ listés dans le secret ADMIN_EMAILS. */
export async function amorcerAdmins(env: Env): Promise<void> {
  const emails = (env.ADMIN_EMAILS ?? "")
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));
  for (const e of emails) {
    await env.DB.prepare("INSERT OR IGNORE INTO utilisateurs (nom, email, role) VALUES (?, ?, 'admin')").bind(e.split("@")[0], e).run();
  }
}

export async function demanderCode(env: Env, emailBrut: string): Promise<{ ok: boolean; message: string; codeTest?: string; echecEnvoi?: boolean }> {
  const email = emailBrut.trim().toLowerCase();
  await amorcerAdmins(env);
  const u = await env.DB.prepare("SELECT * FROM utilisateurs WHERE lower(email)=? AND actif=1").bind(email).first<Utilisateur>();
  // Réponse identique que l'adresse existe ou non (on ne révèle pas qui a un compte).
  const neutre = "Si cette adresse a accès à Serge, un code vient d'y être envoyé. Il est valable 10 minutes.";
  if (!u || u.role === "chef") return { ok: true, message: neutre };
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await env.DB.prepare(
    "INSERT INTO codes (email, code_hash, expire, essais) VALUES (?, ?, ?, 0) ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expire=excluded.expire, essais=0",
  )
    .bind(email, await sha256Hex(email + ":" + code), isoDans(DUREE_CODE))
    .run();
  const r = await envoyerMail(env, {
    a: [email],
    sujet: `Serge : votre code de connexion ${code}`,
    html: `<p>Bonjour ${u.nom},</p><p>Votre code de connexion à Serge : <b style="font-size:22px;letter-spacing:3px">${code}</b></p><p>Il est valable 10 minutes. Si vous n'avez rien demandé, ignorez ce message.</p>`,
  });
  if (!r.ok && estModeTest(env)) return { ok: true, message: neutre, codeTest: code };
  if (!r.ok) return { ok: true, message: neutre, echecEnvoi: true };
  return { ok: true, message: neutre };
}

export async function verifierCode(env: Env, emailBrut: string, code: string): Promise<{ token?: string; erreur?: string }> {
  const email = emailBrut.trim().toLowerCase();
  const c = await env.DB.prepare("SELECT * FROM codes WHERE email=?").bind(email).first<{ code_hash: string; expire: string; essais: number }>();
  if (!c) return { erreur: "Code expiré : redemandez un code." };
  if (c.expire < isoDans(0)) return { erreur: "Code expiré : redemandez un code." };
  if (c.essais >= 5) return { erreur: "Trop d'essais : redemandez un code." };
  if ((await sha256Hex(email + ":" + code.trim())) !== c.code_hash) {
    await env.DB.prepare("UPDATE codes SET essais=essais+1 WHERE email=?").bind(email).run();
    return { erreur: "Code incorrect." };
  }
  await env.DB.prepare("DELETE FROM codes WHERE email=?").bind(email).run();
  const u = await env.DB.prepare("SELECT * FROM utilisateurs WHERE lower(email)=? AND actif=1").bind(email).first<Utilisateur>();
  if (!u || u.role === "chef") return { erreur: "Accès non autorisé." };
  const token = jetonAleatoire();
  await env.DB.prepare("INSERT INTO sessions (token, utilisateur_id, expire) VALUES (?, ?, ?)").bind(await sha256Hex(token), u.id, isoDans(DUREE_SESSION)).run();
  await journaliser(env.DB, u.id, "connexion", null, null, "site");
  return { token };
}

export async function utilisateurDeSession(env: Env, token: string | undefined): Promise<Utilisateur | null> {
  if (!token) return null;
  const u = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN utilisateurs u ON u.id=s.utilisateur_id WHERE s.token=? AND s.expire > ? AND u.actif=1 AND u.role != 'chef'`,
  )
    .bind(await sha256Hex(token), isoDans(0))
    .first<Utilisateur>();
  return u ?? null;
}

export async function fermerSession(env: Env, token: string | undefined): Promise<void> {
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token=?").bind(await sha256Hex(token)).run();
}

/** Jeton partagé entre le robot WhatsApp et le site (créé au premier démarrage, affiché dans l'administration). */
export async function jetonRobot(db: D1Database): Promise<string> {
  const r = await db.prepare("SELECT valeur FROM reglages WHERE cle='jeton_robot'").first<{ valeur: string }>();
  if (r?.valeur) return r.valeur;
  const j = jetonAleatoire(32);
  await db.prepare("INSERT OR IGNORE INTO reglages (cle, valeur) VALUES ('jeton_robot', ?)").bind(j).run();
  const r2 = await db.prepare("SELECT valeur FROM reglages WHERE cle='jeton_robot'").first<{ valeur: string }>();
  return r2!.valeur;
}

/** Secret pour signer les liens de photos envoyés à l'IA (dérivé du jeton robot). */
export async function secretMedia(db: D1Database): Promise<string> {
  return "media:" + (await jetonRobot(db));
}
