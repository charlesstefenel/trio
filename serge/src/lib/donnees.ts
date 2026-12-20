import { DEPOT_ID, type Article, type Chantier, type Utilisateur } from "../env";
import { lireReglage } from "./reglages";
import { stock } from "./stock";

export async function chantiersOuverts(db: D1Database): Promise<Chantier[]> {
  return (await db.prepare("SELECT * FROM chantiers WHERE statut='ouvert' AND type='chantier' ORDER BY nom").all<Chantier>()).results;
}

export async function tousChantiers(db: D1Database): Promise<Chantier[]> {
  return (await db.prepare("SELECT * FROM chantiers ORDER BY type DESC, statut DESC, nom").all<Chantier>()).results;
}

export async function articlesActifs(db: D1Database): Promise<(Article & { famille: string | null; famille_ordre: number })[]> {
  return (
    await db
      .prepare(
        `SELECT a.*, f.nom AS famille, COALESCE(f.ordre, 99) AS famille_ordre FROM articles a LEFT JOIN familles f ON f.id=a.famille_id
          WHERE a.actif=1 AND a.fusionne_dans IS NULL ORDER BY famille_ordre, a.nom, a.variante`,
      )
      .all<any>()
  ).results;
}

export function nomArticle(a: { nom?: string; article_nom?: string; variante?: string | null }): string {
  const n = a.article_nom ?? a.nom ?? "?";
  return a.variante ? `${n} ${a.variante}` : n;
}

export async function utilisateurs(db: D1Database): Promise<Utilisateur[]> {
  return (await db.prepare("SELECT * FROM utilisateurs ORDER BY actif DESC, role, nom").all<Utilisateur>()).results;
}

export async function chantierEnCours(db: D1Database, utilisateurId: number): Promise<Chantier | null> {
  return (
    (await db
      .prepare(
        `SELECT c.* FROM affectations a JOIN chantiers c ON c.id=a.chantier_id
          WHERE a.utilisateur_id=? AND a.jusqua IS NULL AND c.statut='ouvert' ORDER BY a.depuis DESC LIMIT 1`,
      )
      .bind(utilisateurId)
      .first<Chantier>()) ?? null
  );
}

export async function affecter(db: D1Database, utilisateurId: number, chantierId: number): Promise<void> {
  await db.prepare("UPDATE affectations SET jusqua=datetime('now') WHERE utilisateur_id=? AND jusqua IS NULL").bind(utilisateurId).run();
  await db.prepare("INSERT INTO affectations (utilisateur_id, chantier_id) VALUES (?, ?)").bind(utilisateurId, chantierId).run();
}

export interface PointsATraiter {
  doutes: any[];
  enAttente: any[];
  aRecompter: any[];
  aConfirmer: any[];
  aReparer: any[];
  demandes: any[];
  ecarts: any[];
  aRapatrier: { chantier: Chantier; lignes: { article_id: number; nom: string; quantite: number; propriete: string }[] }[];
  echeances: any[];
  decomptes: any[];
  total: number;
}

export async function pointsATraiter(db: D1Database): Promise<PointsATraiter> {
  const delai = Number(await lireReglage(db, "echeance_location_jours")) || 15;
  const [doutes, enAttente, aRecompter, aConfirmer, aReparer, demandes, ecarts, echeances, decomptes, clos] = await Promise.all([
    db
      .prepare(
        `SELECT m.*, o.nom AS origine, d.nom AS destination, u.nom AS declarant FROM mouvements m
           LEFT JOIN chantiers o ON o.id=m.origine_id LEFT JOIN chantiers d ON d.id=m.destination_id LEFT JOIN utilisateurs u ON u.id=m.declarant_id
          WHERE m.a_verifier=1 AND m.statut='enregistre' ORDER BY m.date DESC LIMIT 100`,
      )
      .all<any>(),
    db
      .prepare(
        `SELECT m.*, u.nom AS declarant FROM mouvements m LEFT JOIN utilisateurs u ON u.id=m.declarant_id WHERE m.statut='en_attente' ORDER BY m.date DESC LIMIT 100`,
      )
      .all<any>(),
    db.prepare("SELECT * FROM articles WHERE a_recompter=1 AND actif=1 ORDER BY nom").all<any>(),
    db.prepare("SELECT * FROM articles WHERE a_confirmer=1 AND actif=1 AND fusionne_dans IS NULL ORDER BY cree_le DESC").all<any>(),
    db
      .prepare(
        `SELECT e.*, a.nom, a.variante, c.nom AS lieu FROM etats e JOIN articles a ON a.id=e.article_id LEFT JOIN chantiers c ON c.id=e.chantier_id
          WHERE e.traite=0 AND e.etat IN ('a_reparer','hors_service') ORDER BY e.date DESC LIMIT 100`,
      )
      .all<any>(),
    db
      .prepare(
        `SELECT d.*, c.nom AS chantier, u.nom AS demandeur FROM demandes d LEFT JOIN chantiers c ON c.id=d.chantier_id LEFT JOIN utilisateurs u ON u.id=d.demandeur_id
          WHERE d.statut='en_cours' ORDER BY COALESCE(d.date_souhaitee, d.cree_le)`,
      )
      .all<any>(),
    db
      .prepare(
        `SELECT m.*, d.nom AS destination FROM mouvements m LEFT JOIN chantiers d ON d.id=m.destination_id
          WHERE m.ecart IS NOT NULL AND m.statut != 'annule' AND m.a_verifier=1 ORDER BY m.date DESC LIMIT 50`,
      )
      .all<any>(),
    db
      .prepare(
        `SELECT l.*, c.nom AS chantier FROM locations l LEFT JOIN chantiers c ON c.id=l.chantier_id
          WHERE l.statut='en_cours' AND l.fin_prevue IS NOT NULL AND l.fin_prevue <= date('now', '+' || ? || ' days') ORDER BY l.fin_prevue`,
      )
      .bind(delai)
      .all<any>(),
    db
      .prepare(
        `SELECT d.*, c.nom AS chantier FROM decomptes d JOIN chantiers c ON c.id=d.chantier_id WHERE d.suite='en_attente' ORDER BY d.cree_le DESC LIMIT 30`,
      )
      .all<any>(),
    db.prepare("SELECT * FROM chantiers WHERE statut='clos' AND type='chantier' ORDER BY nom").all<Chantier>(),
  ]);
  const aRapatrier: PointsATraiter["aRapatrier"] = [];
  if (clos.results.length) {
    const noms = new Map((await db.prepare("SELECT id, nom, variante FROM articles").all<any>()).results.map((a) => [a.id, nomArticle(a)]));
    for (const ch of clos.results) {
      const lignes = (await stock(db, { lieu: ch.id })).filter((l) => l.quantite > 0);
      if (lignes.length) aRapatrier.push({ chantier: ch, lignes: lignes.map((l) => ({ ...l, nom: noms.get(l.article_id) ?? "?" })) });
    }
  }
  const p: PointsATraiter = {
    doutes: doutes.results.filter((m) => !m.ecart),
    enAttente: enAttente.results,
    aRecompter: aRecompter.results,
    aConfirmer: aConfirmer.results,
    aReparer: aReparer.results,
    demandes: demandes.results,
    ecarts: ecarts.results,
    aRapatrier,
    echeances: echeances.results,
    decomptes: decomptes.results,
    total: 0,
  };
  p.total =
    p.doutes.length + p.enAttente.length + p.aRecompter.length + p.aConfirmer.length + p.aReparer.length + p.demandes.length + p.ecarts.length + p.aRapatrier.length + p.echeances.length + p.decomptes.length;
  return p;
}

export async function nombrePoints(db: D1Database): Promise<number> {
  return (await pointsATraiter(db)).total;
}

export { DEPOT_ID };
