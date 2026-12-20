import type { Env } from "../env";
import { secretMedia } from "./auth";
import { lireReglages } from "./reglages";
import { hmacHex, isoDans, jetonAleatoire, JOUR } from "./util";

// Photos, images de vidéos, vidéos et vocaux stockés dans R2.
// Photos gardées 12 mois, vidéos 30 jours (réglables) ; les images retenues d'une vidéo restent avec le décompte.

export type TypeMedia = "photo" | "image_video" | "video" | "vocal" | "ref_depot" | "ref_article";

export async function stockerMedia(
  env: Env,
  donnees: ArrayBuffer | Uint8Array,
  mime: string,
  o: { type: TypeMedia; lot_id?: number | null; message_id?: number | null; mouvement_id?: number | null },
): Promise<{ id: number; cle: string }> {
  const r = await lireReglages(env.DB);
  const ext = mime.includes("png") ? "png" : mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : mime.includes("mp4") ? "mp4" : mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : "bin";
  const d = new Date();
  const cle = `${o.type}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${jetonAleatoire(12)}.${ext}`;
  await env.R2.put(cle, donnees, { httpMetadata: { contentType: mime } });
  let suppression: string | null = null;
  if (o.type === "video") suppression = isoDans((Number(r.retention_videos_jours) || 30) * JOUR);
  else if (o.type === "vocal") suppression = isoDans((Number(r.retention_videos_jours) || 30) * JOUR);
  else if (o.type === "photo" || o.type === "image_video") suppression = isoDans((Number(r.retention_photos_mois) || 12) * 30.5 * JOUR);
  const taille = donnees instanceof ArrayBuffer ? donnees.byteLength : donnees.byteLength;
  const row = await env.DB.prepare(
    "INSERT INTO photos (message_id, lot_id, mouvement_id, r2_key, type, mime, taille, suppression_prevue) VALUES (?,?,?,?,?,?,?,?) RETURNING id",
  )
    .bind(o.message_id ?? null, o.lot_id ?? null, o.mouvement_id ?? null, cle, o.type, mime, taille, suppression)
    .first<{ id: number }>();
  return { id: row!.id, cle };
}

/** Lien signé, valable 1 h, que l'API Anthropic peut lire (évite d'encoder les images dans le Worker). */
export async function urlSignee(env: Env, origine: string, photoId: number): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = (await hmacHex(await secretMedia(env.DB), `${photoId}.${exp}`)).slice(0, 32);
  return `${origine}/m/${photoId}?e=${exp}&s=${sig}`;
}

export async function verifierSignature(env: Env, photoId: number, exp: number, sig: string): Promise<boolean> {
  if (!exp || exp < Date.now() / 1000) return false;
  const attendu = (await hmacHex(await secretMedia(env.DB), `${photoId}.${exp}`)).slice(0, 32);
  return attendu === sig;
}

export async function lireMedia(env: Env, photoId: number): Promise<Response> {
  const p = await env.DB.prepare("SELECT r2_key, mime, supprimee FROM photos WHERE id=?").bind(photoId).first<{ r2_key: string; mime: string; supprimee: number }>();
  if (!p || p.supprimee) return new Response("Photo supprimée ou introuvable", { status: 404 });
  const o = await env.R2.get(p.r2_key);
  if (!o) return new Response("Photo introuvable", { status: 404 });
  return new Response(o.body, { headers: { "content-type": p.mime || "image/jpeg", "cache-control": "private, max-age=86400" } });
}

/** Base64 d'un média (pour les petits fichiers : vocaux, ou si l'IA ne peut pas lire le lien). */
export async function lireMediaBase64(env: Env, photoId: number): Promise<{ data: string; mime: string } | null> {
  const p = await env.DB.prepare("SELECT r2_key, mime FROM photos WHERE id=?").bind(photoId).first<{ r2_key: string; mime: string }>();
  if (!p) return null;
  const o = await env.R2.get(p.r2_key);
  if (!o) return null;
  const buf = new Uint8Array(await o.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { data: btoa(bin), mime: p.mime };
}

/** Suppression des médias arrivés à échéance (par paquets, pour rester léger). */
export async function purgerMedias(env: Env, limite = 200): Promise<number> {
  const rows = (
    await env.DB.prepare("SELECT id, r2_key FROM photos WHERE supprimee=0 AND suppression_prevue IS NOT NULL AND suppression_prevue < datetime('now') LIMIT ?")
      .bind(limite)
      .all<{ id: number; r2_key: string }>()
  ).results;
  if (!rows.length) return 0;
  await env.R2.delete(rows.map((r) => r.r2_key));
  await env.DB.batch(rows.map((r) => env.DB.prepare("UPDATE photos SET supprimee=1 WHERE id=?").bind(r.id)));
  return rows.length;
}
