import { DEPOT_ID, type Canal } from "../env";
import { creerMouvement, ErreurMouvement } from "./mouvements";
import { journaliser } from "./reglages";
import { quantiteEn, totauxLieu } from "./stock";

// Opérations métier partagées par le site et par Serge dans WhatsApp.

export async function creerLocation(
  db: D1Database,
  l: { loueur: string; contrat?: string | null; chantier_id: number; debut?: string | null; fin_prevue?: string | null; lignes: { article_id: number; quantite: number }[] },
  par: number | null,
  canal: Canal,
): Promise<{ location_id: number; mouvement_id: number }> {
  if (!l.lignes.length) throw new ErreurMouvement("Aucun article loué.");
  const r = await db
    .prepare("INSERT INTO locations (loueur, contrat, chantier_id, debut, fin_prevue, cree_par) VALUES (?,?,?,COALESCE(?, date('now')),?,?) RETURNING id")
    .bind(l.loueur, l.contrat ?? null, l.chantier_id, l.debut ?? null, l.fin_prevue ?? null, par)
    .first<{ id: number }>();
  const id = r!.id;
  await db.batch(l.lignes.map((x) => db.prepare("INSERT INTO locations_lignes (location_id, article_id, quantite) VALUES (?,?,?)").bind(id, x.article_id, x.quantite)));
  const mvt = await creerMouvement(db, {
    type: "location_arrivee",
    origine_id: null,
    destination_id: l.chantier_id,
    declarant_id: par,
    canal,
    location_id: id,
    lignes: l.lignes.map((x) => ({ ...x, propriete: "location", location_id: id })),
  });
  await journaliser(db, par, "location_creee", `location:${id}`, { loueur: l.loueur }, canal);
  return { location_id: id, mouvement_id: mvt };
}

/** Restitution : le matériel loué sort du stock du lieu où il se trouve (chantier ou dépôt). */
export async function restituerLocation(db: D1Database, locationId: number, par: number | null, canal: Canal): Promise<number | null> {
  const loc = await db.prepare("SELECT * FROM locations WHERE id=?").bind(locationId).first<any>();
  if (!loc) throw new ErreurMouvement("Location introuvable.");
  if (loc.statut !== "en_cours") throw new ErreurMouvement("Cette location est déjà restituée.");
  // Où se trouve le matériel de cette location ?
  const rows = (
    await db
      .prepare(
        `SELECT lieu_id, article_id, SUM(q) AS q FROM (
           SELECT m.destination_id AS lieu_id, l.article_id, l.quantite AS q FROM lignes_mouvement l JOIN mouvements m ON m.id=l.mouvement_id WHERE l.location_id=? AND m.statut='enregistre' AND m.destination_id IS NOT NULL
           UNION ALL
           SELECT m.origine_id, l.article_id, -l.quantite FROM lignes_mouvement l JOIN mouvements m ON m.id=l.mouvement_id WHERE l.location_id=? AND m.statut='enregistre' AND m.origine_id IS NOT NULL
         ) GROUP BY lieu_id, article_id HAVING SUM(q) > 0`,
      )
      .bind(locationId, locationId)
      .all<{ lieu_id: number; article_id: number; q: number }>()
  ).results;
  let dernier: number | null = null;
  const parLieu = new Map<number, { article_id: number; quantite: number }[]>();
  for (const r of rows) parLieu.set(r.lieu_id, [...(parLieu.get(r.lieu_id) ?? []), { article_id: r.article_id, quantite: r.q }]);
  for (const [lieu, lignes] of parLieu) {
    dernier = await creerMouvement(db, {
      type: "location_retour",
      origine_id: lieu,
      destination_id: null,
      declarant_id: par,
      canal,
      location_id: locationId,
      lignes: lignes.map((x) => ({ ...x, propriete: "location", location_id: locationId })),
    });
  }
  await db.prepare("UPDATE locations SET statut='restituee', restitution=date('now') WHERE id=?").bind(locationId).run();
  await journaliser(db, par, "location_restituee", `location:${locationId}`, null, canal);
  return dernier;
}

export async function creerDemande(
  db: D1Database,
  d: { chantier_id: number; date_souhaitee?: string | null; texte: string; lignes: { article_id: number | null; libelle?: string; quantite: number }[] },
  par: number | null,
  canal: Canal,
): Promise<number> {
  const r = await db
    .prepare("INSERT INTO demandes (demandeur_id, chantier_id, date_souhaitee, texte) VALUES (?,?,?,?) RETURNING id")
    .bind(par, d.chantier_id, d.date_souhaitee ?? null, d.texte)
    .first<{ id: number }>();
  if (d.lignes.length) {
    await db.batch(
      d.lignes.map((x) => db.prepare("INSERT INTO demandes_lignes (demande_id, article_id, libelle, quantite) VALUES (?,?,?,?)").bind(r!.id, x.article_id, x.libelle ?? null, x.quantite)),
    );
  }
  await journaliser(db, par, "demande_creee", `demande:${r!.id}`, { texte: d.texte }, canal);
  return r!.id;
}

/** Écart entre un décompte (comptage de l'IA) et le stock connu du chantier. */
export async function calculerEcart(
  db: D1Database,
  chantierId: number,
  compte: { article_id: number; nom: string; quantite: number; min?: number; max?: number }[],
): Promise<{ article_id: number; nom: string; compte: number; compte_min: number; compte_max: number; base: number; ecart: number }[]> {
  const base = await totauxLieu(db, chantierId);
  const vus = new Set<number>();
  const res = [];
  for (const c of compte) {
    vus.add(c.article_id);
    const b = base.get(c.article_id)?.propre ?? 0;
    res.push({ article_id: c.article_id, nom: c.nom, compte: c.quantite, compte_min: c.min ?? c.quantite, compte_max: c.max ?? c.quantite, base: b, ecart: c.quantite - b });
  }
  const noms = new Map((await db.prepare("SELECT id, nom, variante FROM articles").all<any>()).results.map((a) => [a.id, a.variante ? `${a.nom} ${a.variante}` : a.nom]));
  for (const [id, q] of base) {
    if (!vus.has(id) && q.propre > 0) res.push({ article_id: id, nom: noms.get(id) ?? "?", compte: 0, compte_min: 0, compte_max: 0, base: q.propre, ecart: -q.propre });
  }
  return res;
}

/** « Serge, retiens ton décompte » : le stock est recalé par un recomptage tracé. */
export async function retenirDecompte(db: D1Database, decompteId: number, par: number | null, canal: Canal): Promise<number | null> {
  const d = await db.prepare("SELECT * FROM decomptes WHERE id=?").bind(decompteId).first<any>();
  if (!d) throw new ErreurMouvement("Décompte introuvable.");
  if (d.suite !== "en_attente") throw new ErreurMouvement("Ce décompte a déjà été traité.");
  const ecart: { article_id: number; ecart: number; compte: number }[] = JSON.parse(d.ecart_json ?? "[]");
  // Recalcul de l'écart au moment de retenir (des mouvements ont pu arriver entre-temps).
  const lignes = [];
  for (const e of ecart) {
    const actuel = await quantiteEn(db, d.chantier_id, e.article_id, "propre");
    const delta = e.compte - actuel;
    if (Math.abs(delta) > 0.0001) lignes.push({ article_id: e.article_id, quantite: delta, propriete: "propre" as const });
  }
  let mvt: number | null = null;
  if (lignes.length) {
    mvt = await creerMouvement(db, { type: "recomptage", origine_id: null, destination_id: d.chantier_id, declarant_id: par, canal, decompte_id: decompteId, lignes, motif: "Décompte retenu" });
  }
  await db.prepare("UPDATE decomptes SET suite='retenu', mouvement_id=? WHERE id=?").bind(mvt, decompteId).run();
  await journaliser(db, par, "decompte_retenu", `decompte:${decompteId}`, { mouvement: mvt }, canal);
  return mvt;
}

/** Fusion de deux fiches : l'historique suit vers la fiche gardée. */
export async function fusionnerArticles(db: D1Database, source: number, cible: number, par: number): Promise<void> {
  if (source === cible) throw new ErreurMouvement("Impossible de fusionner une fiche avec elle-même.");
  await db.batch([
    db.prepare("UPDATE lignes_mouvement SET article_id=? WHERE article_id=?").bind(cible, source),
    db.prepare("UPDATE etats SET article_id=? WHERE article_id=?").bind(cible, source),
    db.prepare("UPDATE locations_lignes SET article_id=? WHERE article_id=?").bind(cible, source),
    db.prepare("UPDATE demandes_lignes SET article_id=? WHERE article_id=?").bind(cible, source),
    db.prepare("UPDATE articles SET fusionne_dans=?, actif=0 WHERE id=?").bind(cible, source),
    db.prepare(
      "UPDATE articles SET synonymes = trim(COALESCE(synonymes,'') || ', ' || (SELECT nom || COALESCE(' ' || variante,'') || COALESCE(', ' || synonymes,'') FROM articles WHERE id=?), ', ') WHERE id=?",
    ).bind(source, cible),
  ]);
  await journaliser(db, par, "articles_fusionnes", `article:${cible}`, { source }, "site");
}

export { DEPOT_ID };
