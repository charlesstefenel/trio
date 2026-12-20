import { DEPOT_ID } from "../env";
import { nomArticle } from "./donnees";
import { totauxLieu } from "./stock";
import { nombre } from "./util";

// Rédaction des messages de Serge (en français ; traduits ensuite si besoin).

export function liste(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join(", ") + " et " + items[items.length - 1];
}

function qte(q: number, nom: string): string {
  return `${nombre(q, 1)} ${nom}`;
}

/** « 40 étais 3 m (dont 4 loués) » pour une liste d'articles dans un lieu. */
export async function etatLieu(db: D1Database, lieu: number, articleIds: number[], noms: Map<number, string>): Promise<string> {
  const t = await totauxLieu(db, lieu);
  const parts: string[] = [];
  for (const id of articleIds) {
    const e = t.get(id) ?? { propre: 0, location: 0 };
    const tot = e.propre + e.location;
    parts.push(qte(tot, noms.get(id) ?? "?") + (e.location ? ` (dont ${nombre(e.location, 1)} loué${e.location > 1 ? "s" : ""})` : ""));
  }
  return liste(parts);
}

export interface InfosDecompte {
  type: string;
  moment?: string | null;
  origine: { id: number; nom: string } | null;
  destination: { id: number; nom: string } | null;
  lignes: { article_id: number; quantite: number; propriete?: string; etat?: string | null }[];
  nouveaux: string[];
  aVerifier: boolean;
  ecart?: string | null;
}

export async function texteDecompteMouvement(db: D1Database, m: InfosDecompte): Promise<string> {
  const arts = (await db.prepare(`SELECT id, nom, variante FROM articles WHERE id IN (${m.lignes.map(() => "?").join(",") || "0"})`).bind(...m.lignes.map((l) => l.article_id)).all<any>()).results;
  const noms = new Map(arts.map((a) => [a.id, nomArticle(a)]));
  const ids = [...new Set(m.lignes.map((l) => l.article_id))];
  const contenu = liste(m.lignes.map((l) => qte(l.quantite, noms.get(l.article_id) ?? "?") + (l.propriete === "location" ? " (loué)" : "")));
  const lignes: string[] = [];
  const dest = m.destination?.nom ?? "";
  const orig = m.origine?.nom ?? "";
  switch (m.type) {
    case "depart":
    case "transfert":
      lignes.push(m.moment === "chargement" ? `Partis pour ${dest}${m.type === "transfert" ? ` depuis ${orig}` : ""} : ${contenu}.` : `Arrivés sur ${dest}${m.type === "transfert" ? ` depuis ${orig}` : ""} : ${contenu}.`);
      break;
    case "retour":
      lignes.push(m.moment === "chargement" ? `Chargés sur ${orig} pour le dépôt : ${contenu}.` : `Rentrés au dépôt depuis ${orig} : ${contenu}.`);
      break;
    case "casse":
      lignes.push(`Sortis du stock (cassé) sur ${orig} : ${contenu}. Pour annuler : « Serge, annule ».`);
      break;
    case "perdu":
      lignes.push(`Sortis du stock (perdu) sur ${orig} : ${contenu}. Pour annuler : « Serge, annule ».`);
      break;
    case "vole":
      lignes.push(`Sortis du stock (volé) sur ${orig} : ${contenu}. Pour annuler : « Serge, annule ».`);
      break;
    case "point_zero":
      lignes.push(`Point zéro de ${dest} : ${contenu}.`);
      break;
    case "location_arrivee":
      lignes.push(`Location enregistrée sur ${dest} : ${contenu}.`);
      break;
    default:
      lignes.push(`${contenu}.`);
  }
  const chantier = m.type === "retour" || m.type.startsWith("casse") || m.type === "perdu" || m.type === "vole" ? m.origine : m.destination;
  if (chantier && chantier.id !== DEPOT_ID) lignes.push(`Sur ${chantier.nom} maintenant : ${await etatLieu(db, chantier.id, ids, noms)}.`);
  if (m.type === "transfert" && m.origine) lignes.push(`Sur ${m.origine.nom} maintenant : ${await etatLieu(db, m.origine.id, ids, noms)}.`);
  lignes.push(`Au dépôt : ${await etatLieu(db, DEPOT_ID, ids, noms)}.`);
  const etats = m.lignes.filter((l) => l.etat === "a_reparer" || l.etat === "hors_service");
  if (etats.length) lignes.push(`À réparer : ${liste(etats.map((l) => noms.get(l.article_id) ?? "?"))}.`);
  if (m.ecart) lignes.push(`Écart avec le chargement : ${m.ecart}.`);
  if (m.nouveaux.length) lignes.push(`Nouveau matériel, fiche à confirmer sur le site : ${liste(m.nouveaux)}.`);
  if (m.aVerifier) lignes.push(`(Je ne suis pas sûr de mon comptage : le conducteur vérifiera.)`);
  return lignes.join("\n");
}

export function texteDecompteComplet(
  chantier: string,
  ecart: { nom: string; compte: number; compte_min: number; compte_max: number; base: number; ecart: number }[],
  pointZero: boolean,
): string {
  if (pointZero) {
    const l = ecart.filter((e) => e.compte > 0).map((e) => (e.compte_min !== e.compte_max ? `entre ${nombre(e.compte_min)} et ${nombre(e.compte_max)} ${e.nom}` : qte(e.compte, e.nom)));
    return `Point zéro de ${chantier} : ${liste(l) || "rien compté"}. C'est maintenant le stock de départ du chantier.`;
  }
  const phrases: string[] = [];
  let doute = false;
  for (const e of ecart) {
    const compte = e.compte_min !== e.compte_max ? `entre ${nombre(e.compte_min)} et ${nombre(e.compte_max)}` : nombre(e.compte);
    if (e.compte_min !== e.compte_max) doute = true;
    if (Math.abs(e.ecart) < 0.0001) phrases.push(`${e.nom} : ${compte}, conforme.`);
    else phrases.push(`J'ai compté ${compte} ${e.nom} sur ${chantier}, la base en prévoit ${nombre(e.base)} : écart de ${nombre(Math.abs(e.ecart))}.`);
  }
  if (doute) phrases.push("Pour les fourchettes, envoie-moi une photo du tas concerné.");
  if (ecart.some((e) => Math.abs(e.ecart) > 0.0001)) phrases.push("Le stock ne change pas tant que le conducteur ne dit pas « Serge, retiens ton décompte ».");
  return phrases.join("\n") || `Rien compté sur ${chantier}.`;
}
