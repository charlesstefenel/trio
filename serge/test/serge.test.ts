import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { creerLotWhatsApp, recevoirMessage, traiterLot } from "../src/lib/pipeline";
import { definirFournisseurIA, SchemaComptage, type AppelIA, type Comptage, type Interpretation } from "../src/lib/ia";
import { quantiteEn } from "../src/lib/stock";
import { ecrireReglage } from "../src/lib/reglages";
import { texteRecapitulatif } from "../src/lib/recap";
import { executerTachesPlanifiees } from "../src/lib/cron";
import { article, baseNeuve, chantier, E, utilisateur } from "./aide";

// Faux fournisseur d'IA : on prépare à l'avance les réponses de Haiku (et de Sonnet si besoin).
let reponses: any[] = [];
let appels: AppelIA[] = [];
function preparer(...r: any[]) {
  reponses.push(...r);
}
definirFournisseurIA(async (_env, a) => {
  appels.push(a);
  const r = reponses.shift();
  if (!r) throw new Error("réponse IA non préparée");
  return { donnees: r, entree: 3000, sortie: 400 };
});

function comptage(p: Omit<Partial<Comptage>, "lignes"> & { lignes: Partial<Comptage["lignes"][number]>[] }): Comptage {
  return {
    lisible: true,
    langue: "fr",
    lieu_photo: "inconnu",
    moment: "inconnu",
    type: "inconnu",
    origine_id: null,
    destination_id: null,
    confiance_globale: 0.9,
    question: null,
    remarque: null,
    ...p,
    lignes: p.lignes.map((l) => ({
      article_id: null,
      nouveau_nom: null,
      nouvelle_variante: null,
      nouvelle_famille: null,
      nouvelle_unite: null,
      quantite: 1,
      quantite_min: l.quantite ?? 1,
      quantite_max: l.quantite ?? 1,
      etat: "bon",
      confiance: 0.9,
      ...(l as object),
    })),
  } as Comptage;
}

function interpretation(p: Partial<Interpretation>): Interpretation {
  return { intention: "autre", langue: "fr", reponse: null, chantier_id: null, date: null, loueur: null, contrat: null, type_mouvement: null, origine_id: null, destination_id: null, lignes: [], ...p };
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
let n = 0;

/** Simule le robot : un message WhatsApp (avec ou sans photo), fin de rafale, traitement. */
async function whatsapp(tel: string, texte: string | null, photos = 0, type: "photo" | "image_video" = "photo") {
  const ids: number[] = [];
  const r = await recevoirMessage(E, {
    wa_id: `wa${++n}`,
    expediteur: tel,
    type: photos ? (type === "image_video" ? "video" : "photo") : "texte",
    texte,
    medias: Array.from({ length: photos }, () => ({ donnees: JPEG, mime: "image/jpeg", type })),
  });
  ids.push(r.message_id);
  const lot = await creerLotWhatsApp(E, ids);
  const res = lot.lot_id ? await traiterLot(E, lot.lot_id, "https://serge.test") : null;
  const sortie = (await E.DB.prepare("SELECT contenu FROM outbox ORDER BY id DESC LIMIT 1").first<{ contenu: string }>())?.contenu;
  return { ...lot, res, dernier: sortie ? JSON.parse(sortie).texte as string : null };
}

const stockDe = (lieu: number, art: number) => quantiteEn(E.DB, lieu, art);

describe("Serge sur WhatsApp", () => {
  let pablo: number, thomas: number, reverso: number, lalande: number, etai: number, banche: number;
  beforeEach(async () => {
    await baseNeuve();
    reponses = [];
    appels = [];
    thomas = await utilisateur("Thomas Martin", "conducteur", "0612345678");
    pablo = await utilisateur("Pablo Esteve", "chef", "+33 6 11 11 11 11");
    reverso = await chantier("24-015", "Résidence Reverso", thomas);
    lalande = await chantier("24-022", "Maison Lalande", thomas);
    etai = await article("Étai", "3 m", 0.2, "etais");
    banche = await article("Banche", "2,70 m", 1.5);
    await E.DB.prepare("INSERT INTO mouvements (type, destination_id, statut, declarant_id, canal) VALUES ('point_zero', 1, 'enregistre', ?, 'site')").bind(thomas).run();
    const m = await E.DB.prepare("SELECT id FROM mouvements").first<{ id: number }>();
    await E.DB.prepare("INSERT INTO lignes_mouvement (mouvement_id, article_id, quantite, quantite_ia) VALUES (?,?,100,0), (?,?,20,0)").bind(m!.id, etai, m!.id, banche).run();
  });
  afterEach(() => expect(reponses, "toutes les réponses préparées ont servi").toEqual([]));

  it("départ par photo : dépôt → chantier, Serge répond avec le décompte", async () => {
    preparer(comptage({ type: "depart", destination_id: reverso, lieu_photo: "depot", moment: "chargement", lignes: [{ article_id: etai, quantite: 12 }] }));
    const r = await whatsapp("0611111111", "pour Reverso", 1);
    expect(r.res?.statut).toBe("mouvement");
    expect(await stockDe(reverso, etai)).toBe(12);
    expect(await stockDe(1, etai)).toBe(88);
    expect(r.dernier).toContain("12 Étai 3 m");
    expect(appels[0].modele).toBe("claude-haiku-5-5");
  });

  it("transfert entre chantiers puis retour au dépôt", async () => {
    preparer(comptage({ type: "depart", destination_id: reverso, lignes: [{ article_id: etai, quantite: 10 }] }));
    await whatsapp("0611111111", "Reverso", 1);
    preparer(comptage({ type: "transfert", origine_id: reverso, destination_id: lalande, lignes: [{ article_id: etai, quantite: 4 }] }));
    await whatsapp("0611111111", "de Reverso vers Lalande", 1);
    expect(await stockDe(reverso, etai)).toBe(6);
    expect(await stockDe(lalande, etai)).toBe(4);
    preparer(comptage({ type: "retour", origine_id: lalande, destination_id: 1, lieu_photo: "depot", moment: "dechargement", lignes: [{ article_id: etai, quantite: 4 }] }));
    await whatsapp("0611111111", "retour de Lalande", 1);
    expect(await stockDe(lalande, etai)).toBe(0);
    expect(await stockDe(1, etai)).toBe(94);
  });

  it("article inconnu : fiche créée « à confirmer » et signalée", async () => {
    preparer(comptage({ type: "depart", destination_id: reverso, lignes: [{ nouveau_nom: "Garde-corps", nouvelle_variante: "2 m", nouvelle_famille: "Sécurité", quantite: 6 }] }));
    const r = await whatsapp("0611111111", "Reverso", 1);
    const a = await E.DB.prepare("SELECT * FROM articles WHERE nom='Garde-corps'").first<any>();
    expect(a.a_confirmer).toBe(1);
    expect(await stockDe(reverso, a.id)).toBe(6);
    expect(r.dernier).toMatch(/à confirmer/);
  });

  it("numéro inconnu : rien n'est enregistré, Serge répond poliment s'il reçoit une photo", async () => {
    const r = await whatsapp("0699999999", null, 1);
    expect(r.inconnu).toBe(true);
    expect(r.lot_id).toBeNull();
    expect((await E.DB.prepare("SELECT COUNT(*) AS n FROM photos").first<any>()).n).toBe(0);
    expect((await E.DB.prepare("SELECT COUNT(*) AS n FROM mouvements").first<any>()).n).toBe(1);
    expect(r.dernier).toContain("Je ne connais pas ce numéro");
    // Un simple message sans photo ni « Serge » : pas de réponse.
    const avant = (await E.DB.prepare("SELECT COUNT(*) AS n FROM outbox").first<any>()).n;
    await whatsapp("0699999999", "bonjour à tous", 0);
    expect((await E.DB.prepare("SELECT COUNT(*) AS n FROM outbox").first<any>()).n).toBe(avant);
  });

  it("« Serge, annule » et « c'était 10 étais, pas 12 »", async () => {
    preparer(comptage({ type: "depart", destination_id: reverso, lignes: [{ article_id: etai, quantite: 12 }] }));
    await whatsapp("0611111111", "Reverso", 1);
    const c = await whatsapp("0611111111", "Serge, c'était 10 étais, pas 12");
    expect(c.res?.statut).toBe("mouvement");
    expect(await stockDe(reverso, etai)).toBe(10);
    const a = await whatsapp("0611111111", "Serge, annule");
    expect(a.res?.statut).toBe("annule");
    expect(await stockDe(reverso, etai)).toBe(0);
    expect(await stockDe(1, etai)).toBe(100);
    const m = await E.DB.prepare("SELECT statut FROM mouvements WHERE id=?").bind(a.res!.mouvement_id).first<any>();
    expect(m.statut).toBe("annule"); // tracé, pas supprimé
  });

  it("doute sur le chantier : question à réponse en un mot, puis enregistrement", async () => {
    preparer(comptage({ type: "depart", lignes: [{ article_id: banche, quantite: 3 }] }));
    const r = await whatsapp("0611111111", null, 1);
    expect(r.res?.statut).toBe("question");
    expect(await stockDe(1, banche)).toBe(20);
    const rep = await whatsapp("0611111111", "Lalande");
    expect(rep.res?.statut).toBe("mouvement");
    expect(await stockDe(lalande, banche)).toBe(3);
  });

  it("second avis : Sonnet est appelé quand Haiku doute", async () => {
    preparer(
      comptage({ type: "depart", destination_id: reverso, confiance_globale: 0.3, lignes: [{ article_id: etai, quantite: 7, confiance: 0.3 }] }),
      comptage({ type: "depart", destination_id: reverso, confiance_globale: 0.8, lignes: [{ article_id: etai, quantite: 8 }] }),
    );
    await whatsapp("0611111111", "Reverso", 1);
    expect(appels.map((a) => a.modele)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(await stockDe(reverso, etai)).toBe(8);
  });

  it("décompte vidéo : aucun changement de stock tant que le conducteur n'a pas retenu", async () => {
    preparer(comptage({ type: "depart", destination_id: reverso, lignes: [{ article_id: etai, quantite: 12 }] }));
    await whatsapp("0611111111", "Reverso", 1); // point zéro de Reverso fait automatiquement au premier mouvement ? sinon on le force
    await E.DB.prepare("UPDATE chantiers SET point_zero_fait=1 WHERE id=?").bind(reverso).run();
    preparer(comptage({ type: "decompte", lignes: [{ article_id: etai, quantite: 9, quantite_min: 8, quantite_max: 10 }] }));
    const d = await whatsapp("0611111111", "Serge, décompte Reverso", 5, "image_video");
    expect(d.res?.statut).toBe("decompte");
    expect(await stockDe(reverso, etai)).toBe(12);
    const dec = await E.DB.prepare("SELECT * FROM decomptes WHERE id=?").bind(d.res!.decompte_id).first<any>();
    expect(dec.source).toBe("video");
    expect(dec.suite).toBe("en_attente");
    // Le chef ne peut pas trancher, le conducteur oui.
    const refus = await whatsapp("0611111111", "Serge, retiens ton décompte");
    expect(refus.res?.statut).toBe("refus");
    const ok = await whatsapp("0612345678", "Serge, retiens ton décompte");
    expect(ok.res?.statut).toBe("retenu");
    expect(await stockDe(reverso, etai)).toBe(9);
  });

  it("location : stock séparé, dans le récapitulatif ; coût de location interne", async () => {
    preparer(interpretation({ intention: "location", chantier_id: reverso, loueur: "Kiloutou", date: "2027-01-03", lignes: [{ article_id: null, libelle: "Nacelle", quantite: 1 }] }));
    const r = await whatsapp("0612345678", "Serge, location Kiloutou d'une nacelle pour Reverso jusqu'au 3 janvier");
    expect(r.res?.statut).toBe("location");
    const nacelle = (await E.DB.prepare("SELECT id FROM articles WHERE nom='Nacelle'").first<any>()).id;
    expect(await quantiteEn(E.DB, reverso, nacelle, "location")).toBe(1);
    expect(await quantiteEn(E.DB, reverso, nacelle, "propre")).toBe(0);
    preparer(comptage({ type: "depart", destination_id: reverso, lignes: [{ article_id: banche, quantite: 2 }] }));
    await whatsapp("0611111111", "Reverso", 1);
    await E.DB.prepare("UPDATE mouvements SET date=datetime('now','-10 days') WHERE type='depart'").run();
    const recap = await texteRecapitulatif(E);
    expect(recap).toContain("loué : 1 Nacelle");
    expect(recap).toContain("Kiloutou");
    expect(recap).toMatch(/Coût de location interne : 21,00\s€ cette semaine, 30,00\s€ au total/); // 2 banches × 1,50 € × 10 jours
  });

  it("plafond atteint (abaissé pour le test) : plus d'IA, seules les déclarations écrites passent", async () => {
    await ecrireReglage(E.DB, "plafond_eur", "7");
    const p = await whatsapp("0611111111", null, 1);
    expect(p.res?.statut).toBe("plafond");
    expect(appels.length).toBe(0);
    const d = await whatsapp("0611111111", "Serge, 10 étais 3 m arrivés sur Reverso");
    expect(d.res?.statut).toBe("mouvement");
    expect(await stockDe(reverso, etai)).toBe(10);
    expect(appels.length).toBe(0);
  });

  it("alertes de dépense : mail à 12 €, coupure à 15 € (tâche planifiée)", async () => {
    await ecrireReglage(E.DB, "alerte_eur", "7");
    const t = await executerTachesPlanifiees(E, new Date("2026-12-22T10:00:00Z"));
    expect(t.join(" ")).toMatch(/alerte/i);
  });

  it("vocal ou texte en espagnol : réponse traduite", async () => {
    preparer(interpretation({ intention: "question", langue: "es", reponse: "Hay 100 puntales en el depósito." }));
    const r = await whatsapp("0611111111", "Serge, ¿cuántos puntales hay en el depósito?");
    expect(r.dernier).toContain("puntales");
  });
});
