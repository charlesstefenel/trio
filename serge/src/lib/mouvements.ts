import { DEPOT_ID, type Canal, type Chantier, type Utilisateur } from "../env";
import { journaliser } from "./reglages";
import { quantiteEn } from "./stock";
import { maintenantIso } from "./util";

export type TypeMouvement =
  | "depart"
  | "transfert"
  | "retour"
  | "point_zero"
  | "casse"
  | "perdu"
  | "vole"
  | "ajout_depot"
  | "recomptage"
  | "location_arrivee"
  | "location_retour";

export const LIBELLES_TYPE: Record<TypeMouvement, string> = {
  depart: "Départ",
  transfert: "Transfert",
  retour: "Retour",
  point_zero: "Point zéro",
  casse: "Cassé",
  perdu: "Perdu",
  vole: "Volé",
  ajout_depot: "Ajout au dépôt",
  recomptage: "Recomptage",
  location_arrivee: "Arrivée de location",
  location_retour: "Restitution de location",
};

export interface LigneSaisie {
  article_id: number;
  quantite: number;
  quantite_ia?: number | null;
  confiance?: number | null;
  propriete?: "propre" | "location";
  location_id?: number | null;
  etat?: string | null;
}

export interface MouvementSaisie {
  type: TypeMouvement;
  origine_id: number | null;
  destination_id: number | null;
  declarant_id: number | null;
  canal: Canal;
  lignes: LigneSaisie[];
  statut?: "enregistre" | "en_attente" | "rapproche";
  moment?: string | null;
  chargement_id?: number | null;
  lot_id?: number | null;
  location_id?: number | null;
  decompte_id?: number | null;
  ia_json?: string | null;
  modele?: string | null;
  a_verifier?: boolean;
  motif?: string | null;
  date?: string | null;
}

export class ErreurMouvement extends Error {}

/** Vérifie la cohérence origine / destination selon le type (tableau du cahier des charges). */
export function verifierSens(type: TypeMouvement, origine: number | null, destination: number | null): void {
  const estChantier = (id: number | null) => id !== null && id !== DEPOT_ID;
  const ok = (() => {
    switch (type) {
      case "depart":
        return origine === DEPOT_ID && estChantier(destination);
      case "transfert":
        return estChantier(origine) && estChantier(destination) && origine !== destination;
      case "retour":
        return estChantier(origine) && destination === DEPOT_ID;
      case "point_zero":
        return origine === null && estChantier(destination);
      case "casse":
      case "perdu":
      case "vole":
        return origine !== null && destination === null;
      case "ajout_depot":
        return origine === null && destination === DEPOT_ID;
      case "recomptage":
        return origine === null && destination !== null;
      case "location_arrivee":
        return origine === null && destination !== null;
      case "location_retour":
        return origine !== null && destination === null;
    }
  })();
  if (!ok) throw new ErreurMouvement(`Origine ou destination incohérente pour un mouvement « ${LIBELLES_TYPE[type] ?? type} ».`);
}

export async function creerMouvement(db: D1Database, m: MouvementSaisie): Promise<number> {
  if (m.statut !== "en_attente") verifierSens(m.type, m.origine_id, m.destination_id);
  const lignes = m.lignes.filter((l) => l.article_id && (m.type === "recomptage" ? l.quantite !== 0 : l.quantite > 0));
  if (lignes.length === 0 && m.type !== "recomptage") throw new ErreurMouvement("Aucun article dans le mouvement.");
  const statut = m.statut ?? "enregistre";
  const confs = lignes.map((l) => l.confiance).filter((c): c is number => typeof c === "number");
  const r = await db
    .prepare(
      `INSERT INTO mouvements (type, origine_id, destination_id, declarant_id, canal, statut, moment, chargement_id, lot_id,
         location_id, decompte_id, ia_json, modele, confiance_min, a_verifier, motif, date)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, COALESCE(?, datetime('now'))) RETURNING id`,
    )
    .bind(
      m.type,
      m.origine_id,
      m.destination_id,
      m.declarant_id,
      m.canal,
      statut,
      m.moment ?? null,
      m.chargement_id ?? null,
      m.lot_id ?? null,
      m.location_id ?? null,
      m.decompte_id ?? null,
      m.ia_json ?? null,
      m.modele ?? null,
      confs.length ? Math.min(...confs) : null,
      m.a_verifier ? 1 : 0,
      m.motif ?? null,
      m.date ?? null,
    )
    .first<{ id: number }>();
  const id = r!.id;
  const propDefaut = m.type.startsWith("location_") ? "location" : "propre";
  if (lignes.length) {
    await db.batch(
      lignes.map((l) =>
        db
          .prepare(
            "INSERT INTO lignes_mouvement (mouvement_id, article_id, propriete, location_id, quantite_ia, quantite, confiance, etat) VALUES (?,?,?,?,?,?,?,?)",
          )
          .bind(id, l.article_id, l.propriete ?? propDefaut, l.location_id ?? m.location_id ?? null, l.quantite_ia ?? null, l.quantite, l.confiance ?? null, l.etat ?? null),
      ),
    );
  }
  // État visible du matériel : historique par article.
  const etats = lignes.filter((l) => l.etat && l.etat !== "bon");
  if (etats.length) {
    await db.batch(
      etats.map((l) =>
        db
          .prepare("INSERT INTO etats (article_id, etat, quantite, chantier_id, mouvement_id) VALUES (?,?,?,?,?)")
          .bind(l.article_id, l.etat, l.quantite, m.destination_id ?? m.origine_id, id),
      ),
    );
    for (const l of etats) {
      await db.prepare("UPDATE articles SET etat=? WHERE id=?").bind(l.etat, l.article_id).run();
    }
  }
  if (statut === "enregistre") await apresEnregistrement(db, id);
  await journaliser(db, m.declarant_id, "mouvement_cree", `mouvement:${id}`, { type: m.type, statut }, m.canal);
  return id;
}

/** Effets de bord d'un mouvement enregistré : dépôt négatif → à recompter, point zéro, demandes soldées. */
export async function apresEnregistrement(db: D1Database, mouvementId: number): Promise<void> {
  const m = await db.prepare("SELECT * FROM mouvements WHERE id=?").bind(mouvementId).first<any>();
  if (!m) return;
  const lignes = await db.prepare("SELECT * FROM lignes_mouvement WHERE mouvement_id=?").bind(mouvementId).all<any>();
  // Sortie d'un matériel jamais compté : stock négatif accepté, l'article passe « à recompter ».
  for (const lieu of [m.origine_id, m.destination_id]) {
    if (lieu === null) continue;
    for (const l of lignes.results) {
      const q = await quantiteEn(db, lieu, l.article_id, l.propriete);
      if (q < -0.0001) await db.prepare("UPDATE articles SET a_recompter=1 WHERE id=?").bind(l.article_id).run();
    }
  }
  if (m.type === "point_zero" && m.destination_id) {
    await db.prepare("UPDATE chantiers SET point_zero_fait=1, point_zero_le=COALESCE(point_zero_le, datetime('now')) WHERE id=?").bind(m.destination_id).run();
  }
  // Une demande en cours est soldée par le déchargement correspondant.
  if ((m.type === "depart" || m.type === "transfert") && m.destination_id) {
    const dem = await db
      .prepare("SELECT id FROM demandes WHERE chantier_id=? AND statut='en_cours' ORDER BY cree_le LIMIT 1")
      .bind(m.destination_id)
      .first<{ id: number }>();
    if (dem) {
      const dl = await db.prepare("SELECT article_id, quantite FROM demandes_lignes WHERE demande_id=?").bind(dem.id).all<{ article_id: number | null; quantite: number }>();
      const recu = new Map<number, number>();
      for (const l of lignes.results) recu.set(l.article_id, (recu.get(l.article_id) ?? 0) + l.quantite);
      const couverte = dl.results.length > 0 && dl.results.every((x) => x.article_id === null || (recu.get(x.article_id) ?? 0) > 0);
      if (couverte) {
        await db.prepare("UPDATE demandes SET statut='soldee', mouvement_id=? WHERE id=?").bind(mouvementId, dem.id).run();
        await db.prepare("UPDATE mouvements SET demande_id=? WHERE id=?").bind(dem.id, mouvementId).run();
      }
    }
  }
}

export async function chargerMouvement(db: D1Database, id: number) {
  const m = await db.prepare("SELECT * FROM mouvements WHERE id=?").bind(id).first<any>();
  if (!m) return null;
  const lignes = await db
    .prepare(
      `SELECT l.*, a.nom AS article_nom, a.variante, a.unite FROM lignes_mouvement l JOIN articles a ON a.id=l.article_id WHERE l.mouvement_id=? ORDER BY l.id`,
    )
    .bind(id)
    .all<any>();
  return { ...m, lignes: lignes.results };
}

/** Un conducteur ne modifie que ses chantiers ; un administrateur modifie tout. */
export async function peutModifierMouvement(db: D1Database, u: Utilisateur, mouvementId: number): Promise<boolean> {
  if (u.role === "admin") return true;
  const m = await db.prepare("SELECT origine_id, destination_id, declarant_id, date FROM mouvements WHERE id=?").bind(mouvementId).first<any>();
  if (!m) return false;
  if (u.role === "conducteur") {
    const ids = [m.origine_id, m.destination_id].filter((x: number | null) => x !== null && x !== DEPOT_ID);
    if (ids.length === 0) return false;
    const r = await db
      .prepare(`SELECT COUNT(*) AS n FROM chantiers WHERE conducteur_id=? AND id IN (${ids.map(() => "?").join(",")})`)
      .bind(u.id, ...ids)
      .first<{ n: number }>();
    return (r?.n ?? 0) > 0;
  }
  // Chef de chantier : uniquement ses propres déclarations (« Serge, annule »), dans les 7 jours.
  if (u.role === "chef") {
    return m.declarant_id === u.id && Date.now() - new Date(m.date.replace(" ", "T") + "Z").getTime() < 7 * 86_400_000;
  }
  return false;
}

export function peutModifierChantier(u: Utilisateur, c: Pick<Chantier, "conducteur_id" | "type">): boolean {
  if (u.role === "admin") return true;
  if (u.role === "conducteur") return c.type !== "depot" && c.conducteur_id === u.id;
  return false;
}

/** Annulation : le mouvement ne s'efface pas, il est marqué annulé (tracé), ce qui revient au mouvement inverse. */
export async function annulerMouvement(db: D1Database, id: number, par: number | null, motif: string, canal: Canal): Promise<void> {
  const m = await db.prepare("SELECT statut FROM mouvements WHERE id=?").bind(id).first<{ statut: string }>();
  if (!m) throw new ErreurMouvement("Mouvement introuvable.");
  if (m.statut === "annule") throw new ErreurMouvement("Ce mouvement est déjà annulé.");
  await db.prepare("UPDATE mouvements SET statut='annule', annule_le=datetime('now'), annule_par=?, annule_motif=? WHERE id=?").bind(par, motif, id).run();
  // Un déchargement rapproché redevient autonome si son chargement est annulé.
  await db.prepare("UPDATE mouvements SET statut='enregistre', chargement_id=NULL WHERE chargement_id=? AND statut='rapproche'").bind(id).run();
  await db.prepare("UPDATE demandes SET statut='en_cours', mouvement_id=NULL WHERE mouvement_id=?").bind(id).run();
  await journaliser(db, par, "mouvement_annule", `mouvement:${id}`, { motif }, canal);
}

/** Correction d'une quantité : la proposition de l'IA est conservée, la quantité retenue change. */
export async function corrigerLigne(db: D1Database, ligneId: number, quantite: number, par: number | null, canal: Canal): Promise<void> {
  const l = await db.prepare("SELECT * FROM lignes_mouvement WHERE id=?").bind(ligneId).first<any>();
  if (!l) throw new ErreurMouvement("Ligne introuvable.");
  if (quantite < 0) throw new ErreurMouvement("Quantité négative impossible.");
  await db.prepare("UPDATE lignes_mouvement SET quantite=?, quantite_ia=COALESCE(quantite_ia, ?) WHERE id=?").bind(quantite, l.quantite, ligneId).run();
  await db.prepare("UPDATE mouvements SET corrige_le=datetime('now'), corrige_par=?, a_verifier=0 WHERE id=?").bind(par, l.mouvement_id).run();
  await journaliser(db, par, "ligne_corrigee", `mouvement:${l.mouvement_id}`, { ligne: ligneId, avant: l.quantite, apres: quantite }, canal);
  await apresEnregistrement(db, l.mouvement_id);
}

export async function ajouterLigne(db: D1Database, mouvementId: number, articleId: number, quantite: number, par: number | null, canal: Canal): Promise<void> {
  const m = await db.prepare("SELECT type FROM mouvements WHERE id=?").bind(mouvementId).first<{ type: string }>();
  if (!m) throw new ErreurMouvement("Mouvement introuvable.");
  await db
    .prepare("INSERT INTO lignes_mouvement (mouvement_id, article_id, propriete, quantite_ia, quantite) VALUES (?,?,?,0,?)")
    .bind(mouvementId, articleId, m.type.startsWith("location_") ? "location" : "propre", quantite)
    .run();
  await db.prepare("UPDATE mouvements SET corrige_le=datetime('now'), corrige_par=? WHERE id=?").bind(par, mouvementId).run();
  await journaliser(db, par, "ligne_ajoutee", `mouvement:${mouvementId}`, { article: articleId, quantite }, canal);
  await apresEnregistrement(db, mouvementId);
}

/** Fait passer un mouvement en attente (question posée) à enregistré, avec destination/origine précisées. */
export async function confirmerMouvement(
  db: D1Database,
  id: number,
  champs: { type?: TypeMouvement; origine_id?: number | null; destination_id?: number | null },
  par: number | null,
  canal: Canal,
): Promise<void> {
  const m = await db.prepare("SELECT * FROM mouvements WHERE id=?").bind(id).first<any>();
  if (!m) throw new ErreurMouvement("Mouvement introuvable.");
  const type = champs.type ?? m.type;
  const origine = champs.origine_id !== undefined ? champs.origine_id : m.origine_id;
  const dest = champs.destination_id !== undefined ? champs.destination_id : m.destination_id;
  verifierSens(type, origine, dest);
  await db.prepare("UPDATE mouvements SET type=?, origine_id=?, destination_id=?, statut='enregistre', corrige_le=? WHERE id=?").bind(type, origine, dest, maintenantIso(), id).run();
  await journaliser(db, par, "mouvement_confirme", `mouvement:${id}`, { type, origine, dest }, canal);
  await apresEnregistrement(db, id);
}
