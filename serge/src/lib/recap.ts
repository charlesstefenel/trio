import { DEPOT_ID, type Env } from "../env";
import { depenseDuMois } from "./depense";
import { chantiersOuverts, nomArticle, pointsATraiter } from "./donnees";
import { LIBELLES_TYPE } from "./mouvements";
import { lireReglages } from "./reglages";
import { coutLocationInterne, stock } from "./stock";
import { liste } from "./textes";
import { dateFr, esc, euros, nombre } from "./util";

// Récapitulatif hebdomadaire publié dans le groupe (lundi 14 h) et mail réservé à l'administrateur (lundi 7 h).

function resumeLieu(lignes: { article_id: number; propriete: string; quantite: number }[], noms: Map<number, string>): string {
  const propre = lignes.filter((l) => l.propriete === "propre" && l.quantite !== 0).map((l) => `${nombre(l.quantite, 1)} ${noms.get(l.article_id) ?? "?"}`);
  const loue = lignes.filter((l) => l.propriete === "location" && l.quantite !== 0).map((l) => `${nombre(l.quantite, 1)} ${noms.get(l.article_id) ?? "?"}`);
  const parts: string[] = [];
  parts.push(propre.length ? `en propre : ${liste(propre)}` : "rien en propre");
  if (loue.length) parts.push(`loué : ${liste(loue)}`);
  return parts.join(" ; ");
}

export async function texteRecapitulatif(env: Env): Promise<string> {
  const db = env.DB;
  const r = await lireReglages(db);
  const [chantiers, tout, pts] = await Promise.all([chantiersOuverts(db), stock(db), pointsATraiter(db)]);
  const noms = new Map((await db.prepare("SELECT id, nom, variante FROM articles").all<any>()).results.map((a) => [a.id, nomArticle(a)]));
  const parLieu = new Map<number, any[]>();
  for (const l of tout) parLieu.set(l.lieu_id, [...(parLieu.get(l.lieu_id) ?? []), l]);
  const il7 = new Date(Date.now() - 7 * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
  const out: string[] = ["📋 Récapitulatif matériel de la semaine", ""];
  out.push(`Dépôt : ${resumeLieu(parLieu.get(DEPOT_ID) ?? [], noms)}.`, "");
  for (const ch of chantiers) {
    const cout = await coutLocationInterne(db, ch.id);
    const semaine = await coutLocationInterne(db, ch.id, il7);
    out.push(`${ch.nom} : ${resumeLieu(parLieu.get(ch.id) ?? [], noms)}.${cout > 0 ? ` Coût de location interne : ${euros(semaine)} cette semaine, ${euros(cout)} au total.` : ""}${ch.point_zero_fait ? "" : " (pas encore de point zéro)"}`);
  }
  const mvts = (
    await db
      .prepare(
        `SELECT m.type, COUNT(*) AS n FROM mouvements m WHERE m.statut IN ('enregistre','rapproche') AND m.date >= ? GROUP BY m.type ORDER BY n DESC`,
      )
      .bind(il7)
      .all<{ type: string; n: number }>()
  ).results;
  out.push("", `Mouvements de la semaine : ${mvts.length ? liste(mvts.map((m) => `${m.n} ${(LIBELLES_TYPE as any)[m.type]?.toLowerCase() ?? m.type}`)) : "aucun"}.`);
  if (pts.demandes.length) out.push(`Demandes en cours : ${pts.demandes.map((d) => `${d.chantier} (${d.texte}${d.date_souhaitee ? `, pour le ${dateFr(d.date_souhaitee)}` : ""})`).join(" ; ")}.`);
  if (pts.echeances.length) out.push(`Locations à échéance dans les ${r.echeance_location_jours} jours : ${pts.echeances.map((l) => `${l.loueur} sur ${l.chantier ?? "?"} le ${dateFr(l.fin_prevue)}`).join(" ; ")}.`);
  const aVerif: string[] = [];
  if (pts.doutes.length) aVerif.push(`${pts.doutes.length} mouvement(s) où j'ai douté`);
  if (pts.ecarts.length) aVerif.push(`${pts.ecarts.length} écart(s) chargement / déchargement`);
  if (pts.enAttente.length) aVerif.push(`${pts.enAttente.length} mouvement(s) en attente`);
  if (pts.aRecompter.length) aVerif.push(`à recompter : ${pts.aRecompter.map((a) => nomArticle(a)).join(", ")}`);
  if (pts.aConfirmer.length) aVerif.push(`${pts.aConfirmer.length} fiche(s) à confirmer`);
  if (pts.aReparer.length) aVerif.push(`${pts.aReparer.length} matériel(s) à réparer`);
  if (pts.decomptes.length) aVerif.push(`${pts.decomptes.length} décompte(s) à trancher`);
  for (const r2 of pts.aRapatrier) aVerif.push(`à rapatrier de ${r2.chantier.nom} (clos)`);
  if (aVerif.length) out.push(`Points à vérifier : ${aVerif.join(" ; ")}.`);
  out.push("", "Conducteurs : vérifiez vos chantiers et corrigez en m'écrivant « Serge, … » ou sur le site.");
  return out.join("\n");
}

export async function mailDuLundi(env: Env, origine: string): Promise<{ sujet: string; html: string }> {
  const db = env.DB;
  const [d, pts, r] = await Promise.all([depenseDuMois(db), pointsATraiter(db), lireReglages(db)]);
  const etatsBot: Record<string, string> = { connecte: "connecté au groupe", qr: "en attente du scan du QR code", deconnecte: "déconnecté" };
  const etatSerge = `<p>Serge sur WhatsApp : <b>${esc(etatsBot[r.bot_etat ?? ""] ?? "jamais connecté")}</b>${r.bot_vu_le ? ` (dernier signe de vie le ${dateFr(r.bot_vu_le, true)})` : ""}${r.bot_etat === "connecte" ? "" : ` — <a href="${origine}/admin/whatsapp">rebrancher</a>`}.</p>`;
  const sec = (t: string, items: string[]) => (items.length ? `<h3>${t}</h3><ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul>` : "");
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2a2e">
<h2 style="color:#068072">Serge : le point du lundi</h2>
<p><b>Dépense du mois : ${euros(d.total)}</b> (IA ${euros(d.ia)}, serveur ${euros(d.serveur)}, ligne ${euros(d.ligne)}) sur un plafond de ${euros(d.plafond)}.</p>
${etatSerge}
<p>${pts.total} point(s) à traiter : <a href="${origine}/points">ouvrir la liste</a>.</p>
${sec("Écarts", [...pts.ecarts.map((m) => `${esc(m.destination ?? "")} : ${esc(m.ecart)}`), ...pts.decomptes.map((x) => `Décompte ${esc(x.chantier)} à trancher`)])}
${sec("Matériel à réparer", pts.aReparer.map((e) => `${esc(nomArticle(e))} (${esc(e.lieu ?? "")}) : ${e.etat === "hors_service" ? "hors service" : "à réparer"}`))}
${sec("À recompter", pts.aRecompter.map((a) => esc(nomArticle(a))))}
${sec("Fiches à confirmer", pts.aConfirmer.map((a) => esc(nomArticle(a))))}
${sec("Mouvements à vérifier", [...pts.doutes, ...pts.enAttente].map((m) => `<a href="${origine}/mouvements/${m.id}">${dateFr(m.date, true)}</a> ${esc(m.declarant ?? "")}`))}
${sec("Locations à échéance", pts.echeances.map((l) => `${esc(l.loueur)} sur ${esc(l.chantier ?? "")} le ${dateFr(l.fin_prevue)}`))}
${sec("À rapatrier des chantiers clos", pts.aRapatrier.map((r) => esc(r.chantier.nom)))}
</div>`;
  return { sujet: `Serge : le point du lundi (${euros(d.total)} dépensés ce mois)`, html };
}
