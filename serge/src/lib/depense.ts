import { lireReglages } from "./reglages";
import { debutMoisIso } from "./util";

// Suivi de la dépense du mois : IA (au réel, d'après les jetons) + serveur et ligne (forfaits mensuels).

export interface Depense {
  ia: number;
  serveur: number;
  ligne: number;
  total: number;
  plafond: number;
  alerte: number;
  iaCoupee: boolean;
}

export async function depenseDuMois(db: D1Database): Promise<Depense> {
  const r = await lireReglages(db);
  const ia = await db
    .prepare("SELECT COALESCE(SUM(cout_eur),0) AS t FROM depenses WHERE poste='ia' AND date >= ?")
    .bind(debutMoisIso())
    .first<{ t: number }>();
  const serveur = Number(r.cout_serveur_eur) || 0;
  const ligne = Number(r.cout_ligne_eur) || 0;
  const total = (ia?.t ?? 0) + serveur + ligne;
  const plafond = Number(r.plafond_eur) || 15;
  return {
    ia: ia?.t ?? 0,
    serveur,
    ligne,
    total,
    plafond,
    alerte: Number(r.alerte_eur) || 12,
    iaCoupee: total >= plafond,
  };
}

/** Prix « entrée/sortie » en $ par million de jetons → coût en euros. */
export function coutAppel(prix: string, entree: number, sortie: number, taux: number): number {
  const [pe, ps] = prix.split("/").map((x) => Number(x.replace(",", ".")) || 0);
  return ((entree * pe + sortie * ps) / 1_000_000) * taux;
}

export async function enregistrerDepenseIa(
  db: D1Database,
  modele: string,
  entree: number,
  sortie: number,
  detail: string,
): Promise<number> {
  const r = await lireReglages(db);
  const prix = modele === r.modele_second_avis ? r.prix_second_avis : r.prix_principal;
  const cout = coutAppel(prix, entree, sortie, Number(r.taux_usd_eur) || 0.92);
  await db
    .prepare("INSERT INTO depenses (poste, modele, jetons_entree, jetons_sortie, cout_eur, detail) VALUES ('ia', ?, ?, ?, ?, ?)")
    .bind(modele, entree, sortie, cout, detail)
    .run();
  return cout;
}
