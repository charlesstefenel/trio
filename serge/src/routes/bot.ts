import { Hono } from "hono";
import type { AppEnv } from "../app";
import { jetonRobot } from "../lib/auth";
import { destinatairesAdmin, envoyerMail } from "../lib/mail";
import { creerLotWhatsApp, recevoirMessage, traiterLot, type MediaRecu } from "../lib/pipeline";
import { ecrireReglage, journaliser, lireReglage } from "../lib/reglages";
import { FICHIERS_ROBOT } from "../generated/robot";

// API utilisée par le robot WhatsApp. Le robot ne garde que sa session WhatsApp :
// il transmet chaque message, photo, vidéo (images extraites) et vocal ici, et publie ce que Serge répond.

export const routesBot = new Hono<AppEnv>();

routesBot.use("/api/*", async (c, next) => {
  const auth = c.req.header("authorization") ?? "";
  const jeton = await jetonRobot(c.env.DB);
  if (auth !== `Bearer ${jeton}`) return c.json({ erreur: "non autorisé" }, 401);
  await next();
});

routesBot.get("/api/robot/fichier/:nom", (c) => {
  const f = FICHIERS_ROBOT[c.req.param("nom")];
  if (!f) return c.text("Fichier inconnu", 404);
  return c.body(f, 200, { "content-type": "text/plain; charset=utf-8" });
});

routesBot.get("/api/bot/config", async (c) => {
  return c.json({
    groupe: (await lireReglage(c.env.DB, "groupe_whatsapp")) || "Matériel ETB",
    commande: await lireReglage(c.env.DB, "bot_commande"),
  });
});

routesBot.post("/api/bot/commande/fait", async (c) => {
  await ecrireReglage(c.env.DB, "bot_commande", "");
  return c.json({ ok: true });
});

/** Un message du groupe : métadonnées en JSON (champ « meta ») et pièces jointes (champs « media0 », « media1 »…). */
routesBot.post("/api/bot/messages", async (c) => {
  const b = await c.req.parseBody({ all: true });
  const meta = JSON.parse(String(b.meta ?? "{}"));
  const medias: MediaRecu[] = [];
  for (let i = 0; i < (meta.medias?.length ?? 0); i++) {
    const f = b[`media${i}`];
    if (f instanceof File) medias.push({ donnees: await f.arrayBuffer(), mime: meta.medias[i].mime || f.type, type: meta.medias[i].type });
  }
  const r = await recevoirMessage(c.env, { ...meta, medias });
  return c.json(r);
});

/** Fin d'une rafale de messages d'une personne : création du lot à traiter. */
routesBot.post("/api/bot/lots", async (c) => {
  const { message_ids } = await c.req.json<{ message_ids: number[] }>();
  return c.json(await creerLotWhatsApp(c.env, message_ids ?? []));
});

/** Traitement d'un lot (comptage par l'IA) : le robot attend la réponse en tâche de fond. */
routesBot.post("/api/bot/lots/:id/traiter", async (c) => {
  return c.json(await traiterLot(c.env, Number(c.req.param("id")), new URL(c.req.url).origin));
});

routesBot.get("/api/bot/outbox", async (c) => {
  const r = await c.env.DB.prepare("SELECT id, type, contenu FROM outbox WHERE statut='a_envoyer' ORDER BY id LIMIT 10").all<any>();
  return c.json(r.results.map((x) => ({ id: x.id, type: x.type, ...JSON.parse(x.contenu) })));
});

routesBot.post("/api/bot/outbox/:id/envoye", async (c) => {
  await c.env.DB.prepare("UPDATE outbox SET statut='envoye', envoye_le=datetime('now') WHERE id=?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

/** État de la session WhatsApp : connecté, QR code à scanner, déconnecté. */
routesBot.post("/api/bot/etat", async (c) => {
  const { etat, qr, groupe } = await c.req.json<{ etat: string; qr?: string; groupe?: string }>();
  const db = c.env.DB;
  const avant = await lireReglage(db, "bot_etat");
  await ecrireReglage(db, "bot_etat", etat);
  await ecrireReglage(db, "bot_vu_le", new Date().toISOString().replace("T", " ").slice(0, 19));
  if (qr !== undefined) await ecrireReglage(db, "bot_qr", qr ?? "");
  if (groupe) await ecrireReglage(db, "bot_groupe", groupe);
  if (avant !== etat) {
    await journaliser(db, null, "whatsapp_" + etat, null, null, "systeme");
    // Si la session tombe, Charles reçoit un mail avec le lien vers la page de rebranchement.
    if ((etat === "qr" || etat === "deconnecte") && avant === "connecte") await alerteSession(c.env, new URL(c.req.url).origin);
  }
  return c.json({ ok: true });
});

export async function alerteSession(env: AppEnv["Bindings"], origine: string) {
  await envoyerMail(env, {
    a: await destinatairesAdmin(env),
    sujet: "Serge est déconnecté de WhatsApp",
    html: `<p>La session WhatsApp de Serge est tombée. Pour le rebrancher, ouvrez cette page et scannez le QR code avec le téléphone de Serge :</p><p><a href="${origine}/admin/whatsapp">${origine}/admin/whatsapp</a></p><p>Rien n'est perdu : les stocks sont sur le site.</p>`,
  });
}
