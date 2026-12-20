import type { Env } from "../env";
import { alerteSession } from "../routes/bot";
import { depenseDuMois } from "./depense";
import { destinatairesAdmin, envoyerMail } from "./mail";
import { purgerMedias } from "./media";
import { traiterLot, publier } from "./pipeline";
import { mailDuLundi, texteRecapitulatif } from "./recap";
import { ecrireReglage, journaliser, lireReglages } from "./reglages";
import { heureParis } from "./util";

// Tâches planifiées (toutes les 15 minutes). Chaque tâche note sa dernière exécution pour ne jamais tourner deux fois.

const TABLES_SAUVEGARDE = [
  "utilisateurs", "chantiers", "affectations", "familles", "articles", "etats", "lots", "messages", "photos", "mouvements",
  "lignes_mouvement", "locations", "locations_lignes", "decomptes", "demandes", "demandes_lignes", "depenses", "reglages", "journal",
];

export async function executerTachesPlanifiees(env: Env, maintenant = new Date(), origine?: string): Promise<string[]> {
  const db = env.DB;
  const r = await lireReglages(db);
  const site = origine ?? r.url_site ?? "";
  const p = heureParis(maintenant);
  const faites: string[] = [];
  const semaine = `${p.annee}-S${semaineIso(maintenant)}`;

  // Récapitulatif dans le groupe : lundi 14 h (réglable).
  if (p.joursem === Number(r.recap_jour || 1) && p.heure >= Number(r.recap_heure || 14) && r.dernier_recap !== semaine) {
    await ecrireReglage(db, "dernier_recap", semaine);
    await publier(env, await texteRecapitulatif(env));
    await journaliser(db, null, "recap_publie", null, semaine, "systeme");
    faites.push("recap");
  }
  // Mail réservé à l'administrateur : lundi 7 h.
  if (p.joursem === 1 && p.heure >= Number(r.mail_heure || 7) && r.dernier_mail_lundi !== semaine) {
    await ecrireReglage(db, "dernier_mail_lundi", semaine);
    const m = await mailDuLundi(env, site);
    await envoyerMail(env, { a: await destinatairesAdmin(env), ...m });
    faites.push("mail_lundi");
  }
  // Alerte de dépense à 12 € puis coupure à 15 € (une fois par mois).
  const mois = `${p.annee}-${p.mois}`;
  const d = await depenseDuMois(db);
  if (d.total >= d.alerte && r.alerte_depense_mois !== mois) {
    await ecrireReglage(db, "alerte_depense_mois", mois);
    await envoyerMail(env, {
      a: await destinatairesAdmin(env),
      sujet: `Serge : la dépense du mois atteint ${d.total.toFixed(2)} €`,
      html: `<p>La dépense du mois de Serge atteint <b>${d.total.toFixed(2)} €</b> (alerte à ${d.alerte} €). À ${d.plafond} €, l'IA s'arrête jusqu'au 1er du mois suivant et Serge ne prend plus que des déclarations écrites.</p>`,
    });
    faites.push("alerte_depense");
  }
  if (d.iaCoupee && r.coupure_mois !== mois) {
    await ecrireReglage(db, "coupure_mois", mois);
    await journaliser(db, null, "ia_coupee", null, d.total, "systeme");
    await envoyerMail(env, { a: await destinatairesAdmin(env), sujet: "Serge : plafond atteint, IA arrêtée", html: `<p>Le plafond de ${d.plafond} € est atteint. L'IA reprendra le 1er du mois.</p>` });
    faites.push("coupure");
  }
  // Robot muet depuis plus de 30 minutes : alerte (une fois).
  if (r.bot_vu_le) {
    const muet = maintenant.getTime() - new Date(r.bot_vu_le.replace(" ", "T") + "Z").getTime() > 30 * 60_000;
    if (muet && r.alerte_robot !== r.bot_vu_le) {
      await ecrireReglage(db, "alerte_robot", r.bot_vu_le);
      await ecrireReglage(db, "bot_etat", "deconnecte");
      if (site) await alerteSession(env, site);
      faites.push("alerte_robot");
    }
  }
  // Lots oubliés (navigateur fermé, coupure) : on les reprend.
  const oublies = (
    await db
      .prepare("SELECT id FROM lots WHERE (statut='a_traiter' AND cree_le < datetime('now','-3 minutes')) OR (statut='erreur' AND essais<3) OR (statut='en_cours' AND cree_le < datetime('now','-20 minutes') AND essais<3) LIMIT 3")
      .all<{ id: number }>()
  ).results;
  for (const l of oublies) {
    await db.prepare("UPDATE lots SET statut='a_traiter' WHERE id=? AND statut='en_cours'").bind(l.id).run();
    if (site) await traiterLot(env, l.id, site);
    faites.push(`lot:${l.id}`);
  }
  // Nettoyage quotidien (vers 3 h) : photos de plus de 12 mois, vidéos de plus de 30 jours, sessions expirées.
  if (p.heure === 3 && r.dernier_menage !== p.ymd) {
    await ecrireReglage(db, "dernier_menage", p.ymd);
    const n = await purgerMedias(env);
    await db.prepare("DELETE FROM sessions WHERE expire < datetime('now')").run();
    await db.prepare("DELETE FROM codes WHERE expire < datetime('now')").run();
    await journaliser(db, null, "menage", null, { medias: n }, "systeme");
    faites.push("menage");
  }
  // Sauvegarde hebdomadaire de la base vers R2 (dimanche 2 h), 12 semaines gardées.
  if (p.joursem === 7 && p.heure >= 2 && r.derniere_sauvegarde !== semaine) {
    await ecrireReglage(db, "derniere_sauvegarde", semaine);
    await sauvegarder(env, p.ymd);
    faites.push("sauvegarde");
  }
  return faites;
}

export async function sauvegarder(env: Env, jour: string): Promise<void> {
  for (const t of TABLES_SAUVEGARDE) {
    const rows = await env.DB.prepare(`SELECT * FROM ${t}`).all();
    await env.R2.put(`sauvegardes/${jour}/${t}.json`, JSON.stringify(rows.results), { httpMetadata: { contentType: "application/json" } });
  }
  // On ne garde que les 12 dernières semaines.
  const liste = await env.R2.list({ prefix: "sauvegardes/", delimiter: "/" });
  const jours = (liste.delimitedPrefixes ?? []).sort();
  for (const ancien of jours.slice(0, Math.max(0, jours.length - 12))) {
    const objets = await env.R2.list({ prefix: ancien });
    if (objets.objects.length) await env.R2.delete(objets.objects.map((o) => o.key));
  }
  await journaliser(env.DB, null, "sauvegarde", null, jour, "systeme");
}

function semaineIso(d: Date): number {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const jour = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - jour);
  const debut = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - debut.getTime()) / 86_400_000 + 1) / 7);
}
