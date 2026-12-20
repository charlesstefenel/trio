import { DEPOT_ID } from "../env";
import { JOUR, versDate } from "./util";

// Le stock d'un lieu est la somme des lignes des mouvements enregistrés (non annulés)
// qui y entrent, moins celles qui en sortent. On ne saisit jamais un stock à la main.

export interface LigneStock {
  lieu_id: number;
  article_id: number;
  propriete: "propre" | "location";
  quantite: number;
}

const SQL_STOCK = `
SELECT lieu_id, article_id, propriete, SUM(q) AS quantite FROM (
  SELECT m.destination_id AS lieu_id, l.article_id, l.propriete, l.quantite AS q
    FROM lignes_mouvement l JOIN mouvements m ON m.id = l.mouvement_id
    WHERE m.statut = 'enregistre' AND m.destination_id IS NOT NULL
  UNION ALL
  SELECT m.origine_id AS lieu_id, l.article_id, l.propriete, -l.quantite AS q
    FROM lignes_mouvement l JOIN mouvements m ON m.id = l.mouvement_id
    WHERE m.statut = 'enregistre' AND m.origine_id IS NOT NULL
) t
WHERE 1=1 /*FILTRE*/
GROUP BY lieu_id, article_id, propriete
HAVING ABS(SUM(q)) > 0.0001`;

export async function stock(db: D1Database, filtre: { lieu?: number; article?: number } = {}): Promise<LigneStock[]> {
  let sql = SQL_STOCK;
  const binds: number[] = [];
  const conds: string[] = [];
  if (filtre.lieu !== undefined) {
    conds.push("lieu_id = ?");
    binds.push(filtre.lieu);
  }
  if (filtre.article !== undefined) {
    conds.push("article_id = ?");
    binds.push(filtre.article);
  }
  if (conds.length) sql = sql.replace("/*FILTRE*/", "AND " + conds.join(" AND "));
  const r = await db.prepare(sql).bind(...binds).all<LigneStock>();
  return r.results;
}

/** Quantité d'un article dans un lieu (propre + loué). */
export async function quantiteEn(db: D1Database, lieu: number, article: number, propriete?: "propre" | "location"): Promise<number> {
  const rows = await stock(db, { lieu, article });
  return rows.filter((r) => !propriete || r.propriete === propriete).reduce((s, r) => s + r.quantite, 0);
}

/** Totaux par article pour un lieu : { article_id: { propre, location } } */
export async function totauxLieu(db: D1Database, lieu: number): Promise<Map<number, { propre: number; location: number }>> {
  const rows = await stock(db, { lieu });
  const m = new Map<number, { propre: number; location: number }>();
  for (const r of rows) {
    const e = m.get(r.article_id) ?? { propre: 0, location: 0 };
    e[r.propriete] += r.quantite;
    m.set(r.article_id, e);
  }
  return m;
}

export function tarifJournalier(tarif: number | null | undefined, unite: string | null | undefined): number {
  if (!tarif) return 0;
  return unite === "semaine" ? tarif / 7 : tarif;
}

interface LigneCout {
  date: string;
  sens: number; // +1 entrée, -1 sortie
  quantite: number;
  tarif_interne: number | null;
  tarif_unite: string | null;
}

/**
 * Coût de location interne d'un chantier sur une période : chaque article en propre
 * présent sur le chantier coûte son tarif journalier, au prorata du temps passé.
 * Calcul exact : somme(sens × quantité × tarif × durée de présence dans la période).
 */
export async function coutLocationInterne(db: D1Database, chantierId: number, debut?: string, fin?: string): Promise<number> {
  if (chantierId === DEPOT_ID) return 0;
  const rows = await db
    .prepare(
      `SELECT m.date, CASE WHEN m.destination_id = ?1 THEN 1 ELSE -1 END AS sens, l.quantite, a.tarif_interne, a.tarif_unite
         FROM lignes_mouvement l
         JOIN mouvements m ON m.id = l.mouvement_id
         JOIN articles a ON a.id = l.article_id
        WHERE m.statut = 'enregistre' AND l.propriete = 'propre'
          AND (m.destination_id = ?1 OR m.origine_id = ?1)
          AND a.tarif_interne > 0`,
    )
    .bind(chantierId)
    .all<LigneCout>();
  const tFin = fin ? versDate(fin) : Date.now();
  const tDebut = debut ? versDate(debut) : 0;
  return calculerCout(rows.results, tDebut, tFin);
}

export function calculerCout(lignes: LigneCout[], tDebut: number, tFin: number): number {
  let total = 0;
  for (const l of lignes) {
    const t = Math.max(versDate(l.date), tDebut);
    if (t >= tFin) continue;
    const jours = (tFin - t) / JOUR;
    total += l.sens * l.quantite * tarifJournalier(l.tarif_interne, l.tarif_unite) * jours;
  }
  return Math.max(0, Math.round(total * 100) / 100);
}
