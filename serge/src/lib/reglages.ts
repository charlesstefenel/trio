// Réglages modifiables sur le site (Administration > Réglages), sans toucher au code.

export const REGLAGES_DEFAUT: Record<string, { valeur: string; libelle: string; groupe: string }> = {
  recap_jour: { valeur: "1", libelle: "Jour du récapitulatif dans le groupe (1 = lundi … 7 = dimanche)", groupe: "Récapitulatif" },
  recap_heure: { valeur: "14", libelle: "Heure du récapitulatif dans le groupe", groupe: "Récapitulatif" },
  mail_heure: { valeur: "7", libelle: "Heure du mail du lundi à l'administrateur", groupe: "Récapitulatif" },
  mail_expediteur: { valeur: "", libelle: "Adresse expéditrice des mails (validée dans Brevo)", groupe: "Récapitulatif" },
  mail_admin: { valeur: "", libelle: "Adresse qui reçoit le mail du lundi et les alertes (vide = administrateurs)", groupe: "Récapitulatif" },
  heure_silence_debut: { valeur: "19", libelle: "Pas de message de Serge à partir de (heure)", groupe: "Serge" },
  heure_silence_fin: { valeur: "6", libelle: "… jusqu'à (heure)", groupe: "Serge" },
  plafond_eur: { valeur: "15", libelle: "Plafond mensuel total (€) : l'IA s'arrête au-delà", groupe: "Budget" },
  alerte_eur: { valeur: "12", libelle: "Seuil d'alerte par mail (€)", groupe: "Budget" },
  cout_serveur_eur: { valeur: "5", libelle: "Coût mensuel du serveur du robot (€)", groupe: "Budget" },
  cout_ligne_eur: { valeur: "2", libelle: "Coût mensuel de la ligne de Serge (€)", groupe: "Budget" },
  taux_usd_eur: { valeur: "0.92", libelle: "Taux de change dollar → euro", groupe: "Budget" },
  modele_principal: { valeur: "claude-haiku-5-5", libelle: "Modèle IA principal", groupe: "IA" },
  modele_second_avis: { valeur: "claude-sonnet-5-5", libelle: "Modèle IA de second avis", groupe: "IA" },
  prix_principal: { valeur: "0.10/0.50", libelle: "Prix du modèle principal ($ par million de jetons, entrée/sortie)", groupe: "IA" },
  prix_second_avis: { valeur: "2/10", libelle: "Prix du modèle de second avis ($ par million de jetons, entrée/sortie)", groupe: "IA" },
  seuil_confiance: { valeur: "0.6", libelle: "Confiance en dessous de laquelle on demande un second avis (0 à 1)", groupe: "IA" },
  fenetre_rapprochement_h: { valeur: "72", libelle: "Délai pour rapprocher chargement et déchargement (heures)", groupe: "IA" },
  retention_photos_mois: { valeur: "12", libelle: "Conservation des photos (mois)", groupe: "Données" },
  retention_videos_jours: { valeur: "30", libelle: "Conservation des vidéos (jours)", groupe: "Données" },
  echeance_location_jours: { valeur: "15", libelle: "Signaler les locations qui finissent dans (jours)", groupe: "Données" },
  texte_inconnu: {
    valeur: "Je ne connais pas ce numéro, je n'ai rien enregistré. Demande à Charles de t'ajouter sur le site Serge.",
    libelle: "Réponse à un numéro inconnu",
    groupe: "Textes",
  },
  texte_plafond: {
    valeur: "Le budget IA du mois est atteint : je ne lis plus les photos jusqu'au 1er. Écris-moi le mouvement, par exemple « Serge, 10 étais 3 m arrivés sur Reverso ».",
    libelle: "Message quand le plafond est atteint",
    groupe: "Textes",
  },
  texte_illisible: {
    valeur: "Je n'arrive pas à compter sur cette photo. Tu peux en envoyer une autre, plus près ou mieux éclairée ?",
    libelle: "Message quand la photo est illisible",
    groupe: "Textes",
  },
  texte_accueil: {
    valeur:
      "Bonjour à tous, je suis Serge, je tiens le parc matériel d'ETB et d'Hestia. Envoyez simplement une photo du matériel au déchargement (et au chargement si possible) : je compte, je mets les stocks à jour et je publie le décompte ici. Pour me poser une question, commencez par « Serge, … ». Je lis et j'enregistre les messages de ce groupe.",
    libelle: "Message d'accueil (à publier à la mise en route)",
    groupe: "Textes",
  },
};

export async function lireReglages(db: D1Database): Promise<Record<string, string>> {
  const rows = await db.prepare("SELECT cle, valeur FROM reglages").all<{ cle: string; valeur: string }>();
  const r: Record<string, string> = {};
  for (const [k, v] of Object.entries(REGLAGES_DEFAUT)) r[k] = v.valeur;
  for (const row of rows.results) r[row.cle] = row.valeur;
  return r;
}

export async function lireReglage(db: D1Database, cle: string): Promise<string> {
  const r = await db.prepare("SELECT valeur FROM reglages WHERE cle=?").bind(cle).first<{ valeur: string }>();
  return r?.valeur ?? REGLAGES_DEFAUT[cle]?.valeur ?? "";
}

export async function ecrireReglage(db: D1Database, cle: string, valeur: string): Promise<void> {
  await db
    .prepare("INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur=excluded.valeur")
    .bind(cle, valeur)
    .run();
}

export async function journaliser(
  db: D1Database,
  utilisateurId: number | null,
  action: string,
  objet: string | null,
  detail: unknown,
  canal: "site" | "whatsapp" | "systeme" = "site",
): Promise<void> {
  await db
    .prepare("INSERT INTO journal (utilisateur_id, action, objet, detail, canal) VALUES (?, ?, ?, ?, ?)")
    .bind(utilisateurId, action, objet, detail === undefined || detail === null ? null : typeof detail === "string" ? detail : JSON.stringify(detail), canal)
    .run();
}
