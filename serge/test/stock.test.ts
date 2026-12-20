import { beforeEach, describe, expect, it } from "vitest";
import { DEPOT_ID } from "../src/env";
import { annulerMouvement, corrigerLigne, creerMouvement, ErreurMouvement, verifierSens } from "../src/lib/mouvements";
import { calculerEcart, creerLocation, restituerLocation, retenirDecompte } from "../src/lib/operations";
import { calculerCout, coutLocationInterne, quantiteEn, stock } from "../src/lib/stock";
import { article, baseNeuve, chantier, E, utilisateur } from "./aide";

describe("règles de stock", () => {
  let cond: number, reverso: number, lalande: number, etai: number, banche: number;
  beforeEach(async () => {
    await baseNeuve();
    cond = await utilisateur("Anthony", "conducteur");
    reverso = await chantier("24-015", "Reverso", cond);
    lalande = await chantier("24-022", "Lalande", cond);
    etai = await article("Étai", "3 m");
    banche = await article("Banche", "2,70 m");
  });

  it("le stock est la somme des mouvements : ajout, départ, transfert, retour", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "ajout_depot", origine_id: null, destination_id: DEPOT_ID, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 100 }] });
    await creerMouvement(db, { type: "depart", origine_id: DEPOT_ID, destination_id: reverso, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 12 }] });
    await creerMouvement(db, { type: "transfert", origine_id: reverso, destination_id: lalande, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 5 }] });
    await creerMouvement(db, { type: "retour", origine_id: lalande, destination_id: DEPOT_ID, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 2 }] });
    expect(await quantiteEn(db, DEPOT_ID, etai)).toBe(90);
    expect(await quantiteEn(db, reverso, etai)).toBe(7);
    expect(await quantiteEn(db, lalande, etai)).toBe(3);
  });

  it("refuse un sens incohérent", () => {
    expect(() => verifierSens("depart", reverso, lalande)).toThrow(ErreurMouvement);
    expect(() => verifierSens("retour", DEPOT_ID, reverso)).toThrow(ErreurMouvement);
    expect(() => verifierSens("transfert", reverso, reverso)).toThrow(ErreurMouvement);
    expect(() => verifierSens("casse", reverso, null)).not.toThrow();
  });

  it("sortie d'un matériel jamais compté : stock négatif accepté, article à recompter", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "depart", origine_id: DEPOT_ID, destination_id: reverso, declarant_id: cond, canal: "whatsapp", lignes: [{ article_id: banche, quantite: 6 }] });
    expect(await quantiteEn(db, DEPOT_ID, banche)).toBe(-6);
    const a = await db.prepare("SELECT a_recompter FROM articles WHERE id=?").bind(banche).first<{ a_recompter: number }>();
    expect(a!.a_recompter).toBe(1);
  });

  it("annulation : le mouvement reste tracé mais ne compte plus", async () => {
    const db = E.DB;
    const id = await creerMouvement(db, { type: "depart", origine_id: DEPOT_ID, destination_id: reverso, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 12 }] });
    await annulerMouvement(db, id, cond, "test", "site");
    expect(await quantiteEn(db, reverso, etai)).toBe(0);
    const m = await db.prepare("SELECT statut, annule_motif FROM mouvements WHERE id=?").bind(id).first<any>();
    expect(m.statut).toBe("annule");
    await expect(annulerMouvement(db, id, cond, "re", "site")).rejects.toThrow();
  });

  it("correction : la proposition de l'IA est gardée, la quantité retenue change", async () => {
    const db = E.DB;
    const id = await creerMouvement(db, { type: "depart", origine_id: DEPOT_ID, destination_id: reverso, declarant_id: cond, canal: "whatsapp", lignes: [{ article_id: etai, quantite: 12, quantite_ia: 12 }] });
    const l = await db.prepare("SELECT id FROM lignes_mouvement WHERE mouvement_id=?").bind(id).first<{ id: number }>();
    await corrigerLigne(db, l!.id, 10, cond, "whatsapp");
    const l2 = await db.prepare("SELECT quantite, quantite_ia FROM lignes_mouvement WHERE id=?").bind(l!.id).first<any>();
    expect(l2).toEqual({ quantite: 10, quantite_ia: 12 });
    expect(await quantiteEn(db, reverso, etai)).toBe(10);
  });

  it("point zéro : fixe le stock et marque le chantier", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "point_zero", origine_id: null, destination_id: reverso, declarant_id: cond, canal: "whatsapp", lignes: [{ article_id: etai, quantite: 40 }] });
    expect(await quantiteEn(db, reverso, etai)).toBe(40);
    expect(await quantiteEn(db, DEPOT_ID, etai)).toBe(0);
    const c = await db.prepare("SELECT point_zero_fait FROM chantiers WHERE id=?").bind(reverso).first<any>();
    expect(c.point_zero_fait).toBe(1);
  });

  it("matériel cassé : sort du stock tout de suite, annulable", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "point_zero", origine_id: null, destination_id: reverso, declarant_id: cond, canal: "whatsapp", lignes: [{ article_id: etai, quantite: 40 }] });
    const id = await creerMouvement(db, { type: "casse", origine_id: reverso, destination_id: null, declarant_id: cond, canal: "whatsapp", motif: "cassé", lignes: [{ article_id: etai, quantite: 1, etat: "hors_service" }] });
    expect(await quantiteEn(db, reverso, etai)).toBe(39);
    const e = await db.prepare("SELECT etat FROM etats WHERE article_id=?").bind(etai).first<any>();
    expect(e.etat).toBe("hors_service");
    await annulerMouvement(db, id, cond, "Serge, annule", "whatsapp");
    expect(await quantiteEn(db, reverso, etai)).toBe(40);
  });

  it("décompte : écart calculé, stock inchangé tant qu'il n'est pas retenu, puis recalé", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "point_zero", origine_id: null, destination_id: reverso, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 40 }, { article_id: banche, quantite: 14 }] });
    const ecart = await calculerEcart(db, reverso, [{ article_id: etai, nom: "Étai 3 m", quantite: 38 }, { article_id: banche, nom: "Banche", quantite: 14 }]);
    expect(ecart.find((e) => e.article_id === etai)!.ecart).toBe(-2);
    expect(ecart.find((e) => e.article_id === banche)!.ecart).toBe(0);
    const d = await db.prepare("INSERT INTO decomptes (chantier_id, ecart_json) VALUES (?, ?) RETURNING id").bind(reverso, JSON.stringify(ecart)).first<{ id: number }>();
    expect(await quantiteEn(db, reverso, etai)).toBe(40);
    await retenirDecompte(db, d!.id, cond, "whatsapp");
    expect(await quantiteEn(db, reverso, etai)).toBe(38);
    expect(await quantiteEn(db, reverso, banche)).toBe(14);
  });

  it("location : comptée à part (loué) puis restituée", async () => {
    const db = E.DB;
    const ech = await article("Échafaudage roulant");
    const { location_id } = await creerLocation(db, { loueur: "Kiloutou", chantier_id: reverso, fin_prevue: "2027-02-15", lignes: [{ article_id: ech, quantite: 2 }] }, cond, "whatsapp");
    expect(await quantiteEn(db, reverso, ech, "location")).toBe(2);
    expect(await quantiteEn(db, reverso, ech, "propre")).toBe(0);
    await restituerLocation(db, location_id, cond, "site");
    expect(await quantiteEn(db, reverso, ech)).toBe(0);
    const l = await db.prepare("SELECT statut FROM locations WHERE id=?").bind(location_id).first<any>();
    expect(l.statut).toBe("restituee");
  });

  it("coût de location interne : tarif × quantité × jours de présence", async () => {
    const j = 86_400_000;
    // 10 pièces à 1 €/jour présentes 5 jours, dont 4 parties au bout de 2 jours
    const lignes = [
      { date: "2027-01-01 00:00:00", sens: 1, quantite: 10, tarif_interne: 1, tarif_unite: "jour" },
      { date: "2027-01-03 00:00:00", sens: -1, quantite: 4, tarif_interne: 1, tarif_unite: "jour" },
    ];
    const debut = Date.UTC(2027, 0, 1);
    expect(calculerCout(lignes, debut, debut + 5 * j)).toBe(10 * 2 + 6 * 3);
    // tarif à la semaine : 7 €/semaine = 1 €/jour
    expect(calculerCout([{ ...lignes[0], tarif_interne: 7, tarif_unite: "semaine" }], debut, debut + 2 * j)).toBe(20);
    // période partielle (du jour 4 au jour 5) : 6 pièces × 1 jour
    expect(calculerCout(lignes, debut + 4 * j, debut + 5 * j)).toBe(6);
  });

  it("coût de location interne affiché dès qu'un tarif est saisi", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "depart", origine_id: DEPOT_ID, destination_id: reverso, declarant_id: cond, canal: "site", date: "2026-01-01 00:00:00", lignes: [{ article_id: etai, quantite: 10 }] });
    expect(await coutLocationInterne(db, reverso)).toBe(0);
    await db.prepare("UPDATE articles SET tarif_interne=0.5, tarif_unite='jour' WHERE id=?").bind(etai).run();
    expect(await coutLocationInterne(db, reverso)).toBeGreaterThan(0);
  });

  it("une demande est soldée par le déchargement correspondant", async () => {
    const db = E.DB;
    const d = await db.prepare("INSERT INTO demandes (chantier_id, texte) VALUES (?, '20 étais') RETURNING id").bind(reverso).first<{ id: number }>();
    await db.prepare("INSERT INTO demandes_lignes (demande_id, article_id, quantite) VALUES (?,?,20)").bind(d!.id, etai).run();
    await creerMouvement(db, { type: "depart", origine_id: DEPOT_ID, destination_id: reverso, declarant_id: cond, canal: "whatsapp", lignes: [{ article_id: etai, quantite: 20 }] });
    const d2 = await db.prepare("SELECT statut FROM demandes WHERE id=?").bind(d!.id).first<any>();
    expect(d2.statut).toBe("soldee");
  });

  it("vue du stock : propre et loué séparés", async () => {
    const db = E.DB;
    await creerMouvement(db, { type: "point_zero", origine_id: null, destination_id: reverso, declarant_id: cond, canal: "site", lignes: [{ article_id: etai, quantite: 40 }] });
    await creerLocation(db, { loueur: "Loxam", chantier_id: reverso, lignes: [{ article_id: etai, quantite: 4 }] }, cond, "site");
    const s = await stock(db, { lieu: reverso });
    expect(s.find((x) => x.propriete === "propre")!.quantite).toBe(40);
    expect(s.find((x) => x.propriete === "location")!.quantite).toBe(4);
  });
});
