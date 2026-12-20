import { DEPOT_ID, type Env } from "../env";
import { calculerEcart, creerDemande, creerLocation } from "./operations";
import { creerMouvement, type TypeMouvement } from "./mouvements";
import { lireReglage, ecrireReglage } from "./reglages";

// Données entièrement fictives pour la page de démonstration (ENVIRONNEMENT = demo).
// Noms, numéros et chantiers sont inventés.

const il = (jours: number, heure = 9) => {
  const d = new Date(Date.now() - jours * 86_400_000);
  d.setUTCHours(heure, 0, 0, 0);
  return d.toISOString().replace("T", " ").slice(0, 19);
};

export async function remplirDemo(env: Env): Promise<void> {
  const db = env.DB;
  if (await lireReglage(db, "demo_remplie")) return;
  await ecrireReglage(db, "demo_remplie", "1");

  const u = async (nom: string, role: string, email: string | null, portable: string | null, langue = "fr", societe = "ETB") =>
    (await db.prepare("INSERT INTO utilisateurs (nom, email, portable, role, langue, societe) VALUES (?,?,?,?,?,?) RETURNING id").bind(nom, email, portable, role, langue, societe).first<{ id: number }>())!.id;
  await u("Admin Démo", "admin", "demo@exemple.fr", "33600000001");
  const thomas = await u("Thomas Martin", "conducteur", "thomas@exemple.fr", "33600000002");
  const sophie = await u("Sophie Garnier", "conducteur", "sophie@exemple.fr", "33600000003", "fr", "Hestia");
  const pablo = await u("Pablo Esteve", "chef", null, "33600000004", "es");
  const karim = await u("Karim Benali", "chef", null, "33600000005");
  await u("Bureau d'études", "lecture", "lecture@exemple.fr", null);

  const ch = async (code: string, nom: string, adresse: string, societe: string, cond: number, statut = "ouvert") =>
    (await db
      .prepare("INSERT INTO chantiers (code, nom, adresse, societe, conducteur_id, statut, point_zero_fait, point_zero_le, date_debut) VALUES (?,?,?,?,?,?,1,?,?) RETURNING id")
      .bind(code, nom, adresse, societe, cond, statut, il(60), il(60).slice(0, 10))
      .first<{ id: number }>())!.id;
  const platanes = await ch("D-101", "Résidence Les Platanes", "12 allée des Platanes, Toulouse", "ETB", thomas);
  const ferrand = await ch("D-102", "Maison Ferrand", "3 chemin du Moulin, Launaguet", "Hestia", sophie);
  const tilleuls = await ch("D-103", "École des Tilleuls", "Rue des Écoles, Blagnac", "ETB", thomas);
  const carnot = await ch("D-099", "Immeuble Carnot", "8 boulevard Carnot, Toulouse", "ETB", thomas, "clos");
  await db.prepare("INSERT INTO affectations (utilisateur_id, chantier_id, depuis) VALUES (?,?,?), (?,?,?)").bind(pablo, platanes, il(40), karim, tilleuls, il(20)).run();

  const fam = async (nom: string) => (await db.prepare("SELECT id FROM familles WHERE nom=?").bind(nom).first<{ id: number }>())?.id ?? null;
  const a = async (nom: string, variante: string | null, famille: string, tarif: number | null, valeur: number | null, synonymes: string | null = null, unite = "piece") =>
    (await db
      .prepare("INSERT INTO articles (nom, variante, famille_id, tarif_interne, valeur_neuf, synonymes, unite) VALUES (?,?,?,?,?,?,?) RETURNING id")
      .bind(nom, variante, await fam(famille), tarif, valeur, synonymes, unite)
      .first<{ id: number }>())!.id;
  const etai3 = await a("Étai", "3 m", "Étaiement", 0.15, 45, "étais, chandelle, puntal");
  const etai4 = await a("Étai", "4 m", "Étaiement", 0.2, 60, "étais, puntal");
  const banche = await a("Banche", "2,70 m", "Banches et coffrage", 2.5, 900);
  const plateau = await a("Plateau d'échafaudage", null, "Échafaudage", 0.3, 80, "plateaux, planchers");
  const gc = await a("Garde-corps", "2 m", "Échafaudage", 0.2, 50);
  const elingue = await a("Élingue", "2 brins", "Levage et élingues", 0.5, 120, "élingues, chaîne");
  const perfo = await a("Perforateur", null, "Électroportatif", 3, 450, "perfo, marteau perforateur");
  const meuleuse = await a("Meuleuse", "230 mm", "Électroportatif", 1.5, 180, "disqueuse");
  const sj = await a("Serre-joint", null, "Petit outillage", 0.05, 25, "serre-joints, sergent");
  const barriere = await a("Barrière Héras", null, "Sécurité et clôtures", 0.1, 40, "héras, clôture");
  const nacelle = await a("Nacelle", "12 m", "Levage et élingues", null, null);

  const mvt = async (type: TypeMouvement, o: number | null, d: number | null, par: number, jours: number, lignes: [number, number][], extra: Record<string, any> = {}) => {
    const id = await creerMouvement(db, {
      type,
      origine_id: o,
      destination_id: d,
      declarant_id: par,
      canal: extra.canal ?? "whatsapp",
      lignes: lignes.map(([article_id, quantite]) => ({ article_id, quantite, quantite_ia: quantite, confiance: extra.confiance ?? 0.9 })),
      modele: extra.canal === "site" ? null : "claude-haiku-5-5",
      a_verifier: extra.a_verifier,
      moment: extra.moment ?? null,
      motif: extra.motif ?? null,
      date: il(jours, extra.heure ?? 9),
    });
    return id;
  };
  // Stock initial du dépôt et point zéro des chantiers.
  await mvt("ajout_depot", null, DEPOT_ID, thomas, 60, [[etai3, 220], [etai4, 140], [banche, 36], [plateau, 80], [gc, 60], [elingue, 14], [perfo, 6], [meuleuse, 8], [sj, 120], [barriere, 90]], { canal: "site" });
  await mvt("point_zero", null, carnot, thomas, 60, [[etai3, 30], [banche, 6], [barriere, 20]], { canal: "site" });
  // Vie des chantiers.
  await mvt("depart", DEPOT_ID, platanes, pablo, 38, [[etai3, 60], [banche, 12], [sj, 30]], { moment: "dechargement" });
  await mvt("depart", DEPOT_ID, platanes, pablo, 30, [[plateau, 24], [gc, 18]], { moment: "dechargement" });
  await mvt("depart", DEPOT_ID, ferrand, karim, 25, [[etai4, 40], [perfo, 2], [meuleuse, 1]], { moment: "dechargement" });
  await mvt("depart", DEPOT_ID, tilleuls, karim, 18, [[barriere, 40], [etai3, 50], [elingue, 4]], { moment: "dechargement" });
  await mvt("transfert", platanes, tilleuls, pablo, 9, [[etai3, 20]], { moment: "dechargement" });
  await mvt("retour", ferrand, DEPOT_ID, karim, 6, [[etai4, 12]], { moment: "dechargement", confiance: 0.55, a_verifier: true });
  await mvt("casse", platanes, null, pablo, 4, [[banche, 1]], { motif: "Serge, une banche cassée sur les Platanes (charnière arrachée)" });
  await mvt("depart", DEPOT_ID, tilleuls, karim, 2, [[sj, 20], [plateau, 16]], { moment: "dechargement" });
  await mvt("depart", DEPOT_ID, platanes, pablo, 1, [[etai4, 10]], { moment: "chargement" });

  // Location en cours (stock séparé) et demande à préparer.
  await creerLocation(db, { loueur: "Loueur Démo", contrat: "C-2026-118", chantier_id: tilleuls, debut: il(10).slice(0, 10), fin_prevue: il(-8).slice(0, 10), lignes: [{ article_id: nacelle, quantite: 1 }] }, thomas, "whatsapp");
  await creerDemande(db, { chantier_id: ferrand, date_souhaitee: il(-3).slice(0, 10), texte: "30 étais 3 m et 2 meuleuses", lignes: [{ article_id: etai3, quantite: 30 }, { article_id: meuleuse, quantite: 2 }] }, sophie, "whatsapp");

  // Fiche proposée par Serge, à confirmer.
  const pompe = (await db.prepare("INSERT INTO articles (nom, famille_id, a_confirmer, cree_par) VALUES ('Pompe de relevage', ?, 1, ?) RETURNING id").bind(await fam("Petit outillage"), karim).first<{ id: number }>())!.id;
  await mvt("depart", DEPOT_ID, tilleuls, karim, 3, [[pompe, 1]]);

  // Décompte vidéo en attente : 38 étais vus au lieu de 40 sur les Platanes.
  const ecart = await calculerEcart(db, platanes, [{ article_id: etai3, nom: "Étai 3 m", quantite: 38, min: 37, max: 40 }, { article_id: banche, nom: "Banche 2,70 m", quantite: 11, min: 11, max: 11 }]);
  await db.prepare("INSERT INTO decomptes (chantier_id, auteur_id, source, ecart_json, suite, cree_le) VALUES (?,?,?,?, 'en_attente', ?)").bind(platanes, pablo, "video", JSON.stringify(ecart), il(1, 15)).run();

  // Conversation du groupe (historique).
  const msgs: [number | null, string, string, number][] = [
    [pablo, "Pablo Esteve", "📷 photo du déchargement", 38],
    [null, "Serge", "Arrivés sur Résidence Les Platanes : 60 Étais 3 m, 12 Banches 2,70 m et 30 Serre-joints.", 38],
    [karim, "Karim Benali", "Serge, une pompe de relevage partie aux Tilleuls", 3],
    [null, "Serge", "Arrivée sur École des Tilleuls : 1 Pompe de relevage.\nNouveau matériel, fiche à confirmer sur le site : Pompe de relevage.", 3],
    [sophie, "Sophie Garnier", "Serge, il me faut 30 étais 3 m et 2 meuleuses sur Ferrand pour jeudi", 1],
    [null, "Serge", "Demande notée sur Maison Ferrand : 30 Étai 3 m, 2 Meuleuse. Elle est dans la liste des demandes à préparer au dépôt.", 1],
  ];
  for (const [uid, nom, texte, j] of msgs)
    await db.prepare("INSERT INTO messages (utilisateur_id, expediteur_nom, type, texte, canal, de_serge, date) VALUES (?,?, 'texte', ?, 'whatsapp', ?, ?)").bind(uid, nom, texte, uid ? 0 : 1, il(j, 10)).run();

  // Dépense IA fictive du mois.
  await db.prepare("INSERT INTO depenses (poste, modele, jetons_entree, jetons_sortie, cout_eur, detail) VALUES ('ia', 'claude-haiku-5-5', 1250000, 160000, 0.19, 'démonstration')").run();
  await ecrireReglage(db, "bot_etat", "connecte");
  await ecrireReglage(db, "bot_vu_le", new Date().toISOString().replace("T", " ").slice(0, 19));
  await ecrireReglage(db, "bot_groupe", "Matériel ETB");
}
