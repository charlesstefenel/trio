export interface Env {
  DB: D1Database;
  R2: R2Bucket;
  AI?: Ai;
  ENVIRONNEMENT?: string; // production | dev | test | demo
  ANTHROPIC_API_KEY?: string;
  BREVO_API_KEY?: string;
  ADMIN_EMAILS?: string; // adresses séparées par des virgules, administrateurs de départ
}

export type Role = "admin" | "conducteur" | "chef" | "lecture";

export interface Utilisateur {
  id: number;
  nom: string;
  email: string | null;
  portable: string | null;
  role: Role;
  societe: string | null;
  langue: string | null;
  actif: number;
}

export interface Chantier {
  id: number;
  code: string;
  nom: string;
  adresse: string | null;
  societe: string | null;
  conducteur_id: number | null;
  statut: "ouvert" | "clos";
  type: "chantier" | "depot";
  date_debut: string | null;
  date_fin: string | null;
  point_zero_fait: number;
  point_zero_le: string | null;
}

export interface Article {
  id: number;
  nom: string;
  famille_id: number | null;
  unite: string;
  variante: string | null;
  synonymes: string | null;
  photo_ref: string | null;
  valeur_neuf: number | null;
  tarif_interne: number | null;
  tarif_unite: string | null;
  etat: string | null;
  a_recompter: number;
  a_confirmer: number;
  fusionne_dans: number | null;
  actif: number;
}

export type Canal = "site" | "whatsapp" | "systeme";

export const DEPOT_ID = 1;
