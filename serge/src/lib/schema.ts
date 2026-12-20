// Schéma de la base D1. Les migrations sont appliquées automatiquement
// au premier appel (aucune commande à lancer à la main).

export const MIGRATIONS: string[] = [
  // v1 : socle
  `
CREATE TABLE IF NOT EXISTS reglages (cle TEXT PRIMARY KEY, valeur TEXT);

CREATE TABLE IF NOT EXISTS utilisateurs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nom TEXT NOT NULL,
  email TEXT UNIQUE,
  portable TEXT UNIQUE,
  role TEXT NOT NULL DEFAULT 'chef',          -- admin | conducteur | chef | lecture
  societe TEXT DEFAULT 'ETB',
  langue TEXT DEFAULT 'fr',
  actif INTEGER NOT NULL DEFAULT 1,
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chantiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  nom TEXT NOT NULL,
  adresse TEXT,
  societe TEXT DEFAULT 'ETB',
  conducteur_id INTEGER REFERENCES utilisateurs(id),
  statut TEXT NOT NULL DEFAULT 'ouvert',       -- ouvert | clos
  type TEXT NOT NULL DEFAULT 'chantier',       -- chantier | depot
  date_debut TEXT,
  date_fin TEXT,
  point_zero_fait INTEGER NOT NULL DEFAULT 0,
  point_zero_le TEXT,
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS affectations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  utilisateur_id INTEGER NOT NULL REFERENCES utilisateurs(id),
  chantier_id INTEGER NOT NULL REFERENCES chantiers(id),
  depuis TEXT NOT NULL DEFAULT (datetime('now')),
  jusqua TEXT
);
CREATE INDEX IF NOT EXISTS idx_aff_user ON affectations(utilisateur_id, jusqua);

CREATE TABLE IF NOT EXISTS familles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nom TEXT UNIQUE NOT NULL,
  ordre INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nom TEXT NOT NULL,
  famille_id INTEGER REFERENCES familles(id),
  unite TEXT NOT NULL DEFAULT 'piece',         -- piece | lot | palette | metre
  variante TEXT,
  synonymes TEXT,
  photo_ref TEXT,
  valeur_neuf REAL,
  tarif_interne REAL,
  tarif_unite TEXT DEFAULT 'jour',             -- jour | semaine
  etat TEXT DEFAULT 'bon',                     -- bon | use | a_reparer | hors_service
  a_recompter INTEGER NOT NULL DEFAULT 0,
  a_confirmer INTEGER NOT NULL DEFAULT 0,
  fusionne_dans INTEGER REFERENCES articles(id),
  actif INTEGER NOT NULL DEFAULT 1,
  cree_par INTEGER REFERENCES utilisateurs(id),
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS etats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id),
  etat TEXT NOT NULL,
  quantite REAL,
  chantier_id INTEGER REFERENCES chantiers(id),
  mouvement_id INTEGER,
  photo_id INTEGER,
  commentaire TEXT,
  traite INTEGER NOT NULL DEFAULT 0,
  date TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  utilisateur_id INTEGER REFERENCES utilisateurs(id),
  canal TEXT NOT NULL DEFAULT 'whatsapp',      -- whatsapp | site
  statut TEXT NOT NULL DEFAULT 'a_traiter',    -- a_traiter | en_cours | traite | erreur
  essais INTEGER NOT NULL DEFAULT 0,
  consigne TEXT,                               -- données du formulaire du site (JSON)
  resultat TEXT,
  mouvement_id INTEGER,
  decompte_id INTEGER,
  cree_le TEXT NOT NULL DEFAULT (datetime('now')),
  traite_le TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wa_id TEXT UNIQUE,
  expediteur TEXT,
  expediteur_nom TEXT,
  utilisateur_id INTEGER REFERENCES utilisateurs(id),
  type TEXT NOT NULL DEFAULT 'texte',          -- texte | photo | video | vocal | autre
  texte TEXT,
  transcription TEXT,
  langue TEXT,
  canal TEXT NOT NULL DEFAULT 'whatsapp',
  lot_id INTEGER REFERENCES lots(id),
  de_serge INTEGER NOT NULL DEFAULT 0,
  date TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_msg_date ON messages(date);
CREATE INDEX IF NOT EXISTS idx_msg_lot ON messages(lot_id);

CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER REFERENCES messages(id),
  lot_id INTEGER REFERENCES lots(id),
  mouvement_id INTEGER,
  decompte_id INTEGER,
  r2_key TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'photo',          -- photo | image_video | video | vocal | ref_depot | ref_article
  mime TEXT,
  taille INTEGER,
  moment TEXT,                                 -- chargement | dechargement
  suppression_prevue TEXT,
  supprimee INTEGER NOT NULL DEFAULT 0,
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_photos_lot ON photos(lot_id);
CREATE INDEX IF NOT EXISTS idx_photos_mvt ON photos(mouvement_id);
CREATE INDEX IF NOT EXISTS idx_photos_suppr ON photos(supprimee, suppression_prevue);

CREATE TABLE IF NOT EXISTS mouvements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,          -- depart | transfert | retour | point_zero | casse | perdu | vole | ajout_depot | recomptage | location_arrivee | location_retour
  origine_id INTEGER REFERENCES chantiers(id),       -- NULL = hors suivi
  destination_id INTEGER REFERENCES chantiers(id),   -- NULL = sortie du stock
  declarant_id INTEGER REFERENCES utilisateurs(id),
  canal TEXT NOT NULL DEFAULT 'site',
  statut TEXT NOT NULL DEFAULT 'enregistre',         -- enregistre | annule | en_attente | rapproche
  moment TEXT,                                       -- chargement | dechargement
  chargement_id INTEGER REFERENCES mouvements(id),
  lot_id INTEGER REFERENCES lots(id),
  location_id INTEGER,
  demande_id INTEGER,
  decompte_id INTEGER,
  ia_json TEXT,
  modele TEXT,
  confiance_min REAL,
  a_verifier INTEGER NOT NULL DEFAULT 0,
  ecart TEXT,
  motif TEXT,
  date TEXT NOT NULL DEFAULT (datetime('now')),
  corrige_le TEXT,
  corrige_par INTEGER,
  annule_le TEXT,
  annule_par INTEGER,
  annule_motif TEXT
);
CREATE INDEX IF NOT EXISTS idx_mvt_date ON mouvements(date);
CREATE INDEX IF NOT EXISTS idx_mvt_dest ON mouvements(destination_id, statut);
CREATE INDEX IF NOT EXISTS idx_mvt_orig ON mouvements(origine_id, statut);

CREATE TABLE IF NOT EXISTS lignes_mouvement (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mouvement_id INTEGER NOT NULL REFERENCES mouvements(id),
  article_id INTEGER NOT NULL REFERENCES articles(id),
  propriete TEXT NOT NULL DEFAULT 'propre',          -- propre | location
  location_id INTEGER,
  quantite_ia REAL,
  quantite REAL NOT NULL,
  confiance REAL,
  etat TEXT
);
CREATE INDEX IF NOT EXISTS idx_lignes_mvt ON lignes_mouvement(mouvement_id);
CREATE INDEX IF NOT EXISTS idx_lignes_art ON lignes_mouvement(article_id);

CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  loueur TEXT NOT NULL,
  contrat TEXT,
  chantier_id INTEGER REFERENCES chantiers(id),
  debut TEXT,
  fin_prevue TEXT,
  restitution TEXT,
  statut TEXT NOT NULL DEFAULT 'en_cours',           -- en_cours | restituee | annulee
  cree_par INTEGER REFERENCES utilisateurs(id),
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS locations_lignes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL REFERENCES locations(id),
  article_id INTEGER NOT NULL REFERENCES articles(id),
  quantite REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS decomptes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chantier_id INTEGER NOT NULL REFERENCES chantiers(id),
  auteur_id INTEGER REFERENCES utilisateurs(id),
  lot_id INTEGER REFERENCES lots(id),
  source TEXT,                                        -- video | photos
  ia_json TEXT,
  ecart_json TEXT,
  suite TEXT NOT NULL DEFAULT 'en_attente',           -- point_zero | en_attente | retenu | ignore
  mouvement_id INTEGER,
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS demandes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  demandeur_id INTEGER REFERENCES utilisateurs(id),
  chantier_id INTEGER REFERENCES chantiers(id),
  date_souhaitee TEXT,
  statut TEXT NOT NULL DEFAULT 'en_cours',            -- en_cours | soldee | annulee
  mouvement_id INTEGER,
  texte TEXT,
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS demandes_lignes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  article_id INTEGER REFERENCES articles(id),
  libelle TEXT,
  quantite REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS depenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL DEFAULT (datetime('now')),
  poste TEXT NOT NULL,                                -- ia | serveur | ligne
  modele TEXT,
  jetons_entree INTEGER,
  jetons_sortie INTEGER,
  cout_eur REAL NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_dep_date ON depenses(date);

CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  utilisateur_id INTEGER,
  action TEXT NOT NULL,
  objet TEXT,
  detail TEXT,
  canal TEXT NOT NULL DEFAULT 'site',                 -- site | whatsapp | systeme
  date TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_journal_date ON journal(date);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  utilisateur_id INTEGER NOT NULL,
  expire TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expire TEXT NOT NULL,
  essais INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL DEFAULT 'texte',                 -- texte | sondage
  contenu TEXT NOT NULL,
  statut TEXT NOT NULL DEFAULT 'a_envoyer',           -- a_envoyer | envoye
  cree_le TEXT NOT NULL DEFAULT (datetime('now')),
  envoye_le TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox ON outbox(statut, id);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  utilisateur_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  contexte TEXT,
  statut TEXT NOT NULL DEFAULT 'ouverte',             -- ouverte | close
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO chantiers (id, code, nom, adresse, type, statut, point_zero_fait)
  VALUES (1, 'DEPOT', 'Dépôt d''Aucamville', 'Aucamville', 'depot', 'ouvert', 1);

INSERT OR IGNORE INTO familles (nom, ordre) VALUES
  ('Étaiement', 1), ('Banches et coffrage', 2), ('Échafaudage', 3), ('Levage et élingues', 4),
  ('Électroportatif', 5), ('Petit outillage', 6), ('Sécurité et clôtures', 7), ('Divers', 8);
`,
];

let schemaOk = false;

export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaOk) return;
  let version = 0;
  try {
    const r = await db.prepare("SELECT valeur FROM reglages WHERE cle='schema_version'").first<{ valeur: string }>();
    version = r ? Number(r.valeur) : 0;
  } catch {
    version = 0;
  }
  for (let i = version; i < MIGRATIONS.length; i++) {
    const statements = splitSql(MIGRATIONS[i]);
    await db.batch(statements.map((s) => db.prepare(s)));
    await db
      .prepare("INSERT INTO reglages (cle, valeur) VALUES ('schema_version', ?) ON CONFLICT(cle) DO UPDATE SET valeur=excluded.valeur")
      .bind(String(i + 1))
      .run();
  }
  schemaOk = true;
}

export function resetSchemaCache() {
  schemaOk = false;
}

function splitSql(sql: string): string[] {
  // Découpe sur les « ; » de fin de ligne (pas de « ; » dans nos chaînes).
  return sql
    .split(/;\s*\n/)
    .map((s) => s.replace(/--[^\n']*$/gm, "").trim())
    .filter((s) => s.length > 0);
}
