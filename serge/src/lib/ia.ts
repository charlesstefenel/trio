import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Env } from "../env";
import { depenseDuMois, enregistrerDepenseIa } from "./depense";
import { lireReglages } from "./reglages";

// Appels à l'IA d'Anthropic : Claude Haiku pour tout, Claude Sonnet en second avis si Haiku doute.
// Réponses structurées (JSON) validées par un schéma.

// ---------- Schémas des réponses ----------

export const SchemaComptage = z.object({
  lisible: z.boolean().describe("false si la photo ne permet pas de compter (floue, trop sombre, matériel invisible)"),
  langue: z.string().describe("code ISO 639-1 de la langue du texte de l'expéditeur, 'fr' s'il n'y a pas de texte"),
  lieu_photo: z.enum(["depot", "chantier", "camion", "inconnu"]),
  moment: z.enum(["chargement", "dechargement", "sur_place", "inconnu"]),
  type: z.enum(["depart", "retour", "transfert", "casse", "perdu", "vole", "decompte", "inconnu"]),
  origine_id: z.number().nullable().describe("id du lieu d'origine (dépôt = 1), null si inconnu"),
  destination_id: z.number().nullable().describe("id du lieu de destination (dépôt = 1), null si inconnu"),
  lignes: z.array(
    z.object({
      article_id: z.number().nullable().describe("id de l'article du catalogue, null si l'article n'existe pas au catalogue"),
      nouveau_nom: z.string().nullable().describe("si article_id est null : nom court de l'article, sans la variante"),
      nouvelle_variante: z.string().nullable().describe("si article_id est null : variante utile (longueur, hauteur), sinon null"),
      nouvelle_famille: z.string().nullable().describe("si article_id est null : une des familles proposées"),
      nouvelle_unite: z.enum(["piece", "lot", "palette", "metre"]).nullable(),
      quantite: z.number().describe("meilleure estimation"),
      quantite_min: z.number(),
      quantite_max: z.number(),
      etat: z.enum(["bon", "use", "a_reparer", "hors_service"]),
      confiance: z.number().describe("de 0 à 1"),
    }),
  ),
  confiance_globale: z.number().describe("de 0 à 1 : confiance dans le comptage et dans le sens du mouvement"),
  question: z.string().nullable().describe("question courte à poser seulement en cas de vrai doute, sinon null"),
  remarque: z.string().nullable(),
});
export type Comptage = z.infer<typeof SchemaComptage>;

export const SchemaInterpretation = z.object({
  intention: z.enum(["question", "demande", "location", "restitution", "declaration", "affectation", "demarrage", "autre"]),
  langue: z.string().describe("code ISO 639-1 de la langue du message"),
  reponse: z.string().nullable().describe("pour une question ou 'autre' : la réponse de Serge, courte, dans la langue du message"),
  chantier_id: z.number().nullable(),
  date: z.string().nullable().describe("date au format AAAA-MM-JJ (date souhaitée d'une demande, fin prévue d'une location)"),
  loueur: z.string().nullable(),
  contrat: z.string().nullable(),
  type_mouvement: z.enum(["depart", "retour", "transfert", "casse", "perdu", "vole"]).nullable(),
  origine_id: z.number().nullable(),
  destination_id: z.number().nullable(),
  lignes: z.array(z.object({ article_id: z.number().nullable(), libelle: z.string(), quantite: z.number() })),
});
export type Interpretation = z.infer<typeof SchemaInterpretation>;

// ---------- Fournisseur (remplaçable dans les tests) ----------

export interface AppelIA {
  modele: string;
  systeme: string;
  contenu: Anthropic.ContentBlockParam[];
  schema: z.ZodTypeAny;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
}
export interface ResultatIA<T> {
  donnees: T;
  entree: number;
  sortie: number;
}
export type FournisseurIA = (env: Env, a: AppelIA) => Promise<ResultatIA<any>>;

let fournisseurTest: FournisseurIA | null = null;
export function definirFournisseurIA(f: FournisseurIA | null) {
  fournisseurTest = f;
}

export class PlafondAtteint extends Error {}
export class IAIndisponible extends Error {}

const fournisseurAnthropic: FournisseurIA = async (env, a) => {
  if (!env.ANTHROPIC_API_KEY) throw new IAIndisponible("Clé Anthropic absente");
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2 });
  const appeler = (contenu: Anthropic.ContentBlockParam[]) =>
    client.messages.parse({
      model: a.modele,
      max_tokens: a.maxTokens ?? 16000,
      system: a.systeme,
      messages: [{ role: "user", content: contenu }],
      output_config: { format: zodOutputFormat(a.schema as any), effort: a.effort ?? "medium" },
    } as any);
  let r: any;
  try {
    r = await appeler(a.contenu);
  } catch (e: any) {
    // Si l'API n'a pas pu lire un lien d'image, on renvoie les images en base64 (contenu fourni par l'appelant).
    if (e?.status === 400 && /image|url/i.test(String(e?.message)) && (a as any).secours) {
      r = await appeler(await (a as any).secours());
    } else throw e;
  }
  if (r.stop_reason === "refusal") throw new IAIndisponible("Réponse refusée par l'IA");
  if (!r.parsed_output) throw new IAIndisponible("Réponse de l'IA illisible");
  const u = r.usage ?? {};
  return {
    donnees: r.parsed_output,
    entree: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    sortie: u.output_tokens ?? 0,
  };
};

/** Appel avec contrôle du plafond mensuel et enregistrement de la dépense. */
export async function appelerIA<T>(env: Env, a: AppelIA & { detail: string; secours?: () => Promise<Anthropic.ContentBlockParam[]> }): Promise<T> {
  const d = await depenseDuMois(env.DB);
  if (d.iaCoupee) throw new PlafondAtteint();
  const f = fournisseurTest ?? fournisseurAnthropic;
  const r = await f(env, a);
  await enregistrerDepenseIa(env.DB, a.modele, r.entree, r.sortie, a.detail);
  return r.donnees as T;
}

/** Clé Anthropic posée (ou fournisseur de test). */
export function iaConfiguree(env: Env): boolean {
  return !!fournisseurTest || !!env.ANTHROPIC_API_KEY;
}

export async function iaDisponible(env: Env): Promise<boolean> {
  if (!fournisseurTest && !env.ANTHROPIC_API_KEY) return false;
  return !(await depenseDuMois(env.DB)).iaCoupee;
}

// ---------- Prompts ----------

export interface ContexteComptage {
  mode: "mouvement" | "decompte";
  texte: string;
  expediteur: { nom: string; role: string; chantier_en_cours: { id: number; nom: string } | null };
  chantier_force?: { id: number; nom: string } | null;
  catalogue: { id: number; nom: string; variante: string | null; famille: string | null; unite: string; synonymes: string | null }[];
  familles: string[];
  chantiers: { id: number; code: string; nom: string }[];
  photos: string[]; // liens signés
  refsDepot: string[]; // liens signés
}

export function systemeComptage(ctx: ContexteComptage): string {
  return `Tu es Serge, responsable du parc matériel des entreprises de BTP ETB et Hestia (Toulouse). Tu comptes le matériel de chantier sur des photos.

${
  ctx.mode === "decompte"
    ? `MODE DÉCOMPTE COMPLET : les images sont une visite d'un chantier (photos successives ou images extraites d'une vidéo, dans l'ordre). Compte TOUT le matériel visible sur le chantier, en évitant de compter deux fois le même élément vu sur plusieurs images (raisonne sur la position des tas et des éléments). Mets type = "decompte". Quand tu doutes, donne une fourchette honnête dans quantite_min / quantite_max et une confiance faible.`
    : `MODE MOUVEMENT : les photos montrent du matériel qui part ou arrive (chargement ou déchargement d'un camion, matériel posé). Compte ce qui est déplacé.`
}

Règles de comptage :
- À l'unité le matériel identifiable (étais, banches, tréteaux, panneaux, garde-corps…).
- En lot ou en palette le vrac (serre-joints, élingues, petit outillage) : unité « lot » ou « palette ».
- Associe chaque élément à un article du catalogue (article_id) quand c'est le même matériel, variante comprise (longueur d'étai, hauteur de banche). Les synonymes du langage de chantier sont donnés.
- Si le matériel n'existe pas au catalogue, mets article_id = null et propose nouveau_nom, nouvelle_variante, nouvelle_famille (parmi : ${ctx.familles.join(", ")}) et nouvelle_unite.
- Note l'état visible : bon, use (usé), a_reparer, hors_service.
- confiance : 0,9 et plus si tu es sûr ; moins de 0,6 si la photo est ambiguë.
- lisible = false seulement si on ne peut vraiment rien compter.

Sens du mouvement (le dépôt d'Aucamville a l'id 1) :
- Devine le lieu de la photo : dépôt (comparer avec les photos de référence du dépôt, si fournies), chantier ou camion.
- Par défaut, une photo de déchargement sur un chantier = départ du dépôt vers ce chantier ; une photo de déchargement au dépôt = retour du chantier de l'expéditeur.
- Un transfert est un mouvement direct d'un chantier à un autre : seulement si le texte ou le contexte l'indique.
- Si le texte dit « cassé », « perdu » ou « volé » : type casse, perdu ou vole, origine = lieu où se trouve le matériel, destination = null.
- Le chantier en cours de l'expéditeur est le plus probable s'il n'est pas précisé.
- Ne pose une question (champ question) que si tu ne peux vraiment pas deviner : par exemple aucun chantier connu.

Réponds uniquement par l'objet JSON demandé.`;
}

export function contenuComptage(ctx: ContexteComptage): Anthropic.ContentBlockParam[] {
  const blocs: Anthropic.ContentBlockParam[] = [];
  if (ctx.refsDepot.length && ctx.mode === "mouvement") {
    blocs.push({ type: "text", text: "Photos de référence du dépôt d'Aucamville (pour le reconnaître) :" });
    for (const u of ctx.refsDepot) blocs.push({ type: "image", source: { type: "url", url: u } });
  }
  blocs.push({
    type: "text",
    text: `Catalogue (JSON) : ${JSON.stringify(ctx.catalogue)}

Lieux : ${JSON.stringify([{ id: 1, code: "DEPOT", nom: "Dépôt d'Aucamville" }, ...ctx.chantiers])}

Expéditeur : ${ctx.expediteur.nom} (${ctx.expediteur.role}), chantier en cours : ${ctx.expediteur.chantier_en_cours ? `${ctx.expediteur.chantier_en_cours.nom} (id ${ctx.expediteur.chantier_en_cours.id})` : "inconnu"}.
${ctx.chantier_force ? `Chantier concerné indiqué : ${ctx.chantier_force.nom} (id ${ctx.chantier_force.id}).` : ""}
Texte ou message vocal de l'expéditeur : ${ctx.texte ? `« ${ctx.texte} »` : "(aucun)"}

${ctx.mode === "decompte" ? "Images de la visite, dans l'ordre :" : "Photos du mouvement :"}`,
  });
  for (const u of ctx.photos) blocs.push({ type: "image", source: { type: "url", url: u } });
  return blocs;
}

export interface ContexteInterpretation {
  texte: string;
  aujourdhui: string;
  expediteur: { nom: string; role: string; chantier_en_cours: { id: number; nom: string } | null };
  catalogue: { id: number; nom: string; variante: string | null; synonymes: string | null; unite: string }[];
  chantiers: { id: number; code: string; nom: string }[];
  stock: { lieu: string; article: string; propre: number; loue: number }[];
  demandes: { chantier: string; texte: string; pour_le: string | null }[];
  locations: { id: number; loueur: string; chantier: string; contenu: string; fin_prevue: string | null }[];
}

export function systemeInterpretation(): string {
  return `Tu es Serge, responsable du parc matériel d'ETB et d'Hestia, membre d'un groupe WhatsApp de chantier. On t'interpelle par ton nom. Tu reçois le message, l'état des stocks et le catalogue.

Classe le message (intention) :
- question : on te demande où est du matériel, ce qu'il y a sur un chantier ou au dépôt, etc. Réponds dans « reponse » à partir des données fournies, en une à trois phrases, sans inventer. Sépare toujours le matériel en propre et le matériel loué.
- demande : une demande de matériel pour un chantier (« 20 étais pour lundi sur Reverso ») : chantier_id, date (AAAA-MM-JJ), lignes.
- location : du matériel loué chez un loueur (« 2 échafaudages loués chez Kiloutou pour Reverso jusqu'au 15 février ») : loueur, contrat si cité, chantier_id, date = fin prévue, lignes.
- restitution : du matériel loué rendu au loueur : loueur, chantier_id si cité.
- declaration : un mouvement écrit (« 10 étais 3 m arrivés sur Reverso », « 4 banches rentrées au dépôt ») : type_mouvement, origine_id, destination_id (dépôt = 1), lignes.
- affectation : l'expéditeur dit sur quel chantier il travaille (« je suis sur Reverso ») : chantier_id.
- demarrage : démarrage d'un nouveau chantier (« démarrage Reverso ») : chantier_id.
- autre : tout le reste ; « reponse » courte et utile, ou null s'il n'y a rien à dire.

Pour les lignes, utilise l'article_id du catalogue quand il correspond (variante comprise), sinon null avec un libellé. Les dates relatives (« lundi », « le 15 février ») se calculent à partir d'aujourd'hui. Le chantier par défaut est le chantier en cours de l'expéditeur.
Réponds dans la langue du message. Réponds uniquement par l'objet JSON demandé.`;
}

export function contenuInterpretation(ctx: ContexteInterpretation): Anthropic.ContentBlockParam[] {
  return [
    {
      type: "text",
      text: `Aujourd'hui : ${ctx.aujourdhui}
Expéditeur : ${ctx.expediteur.nom} (${ctx.expediteur.role}), chantier en cours : ${ctx.expediteur.chantier_en_cours ? `${ctx.expediteur.chantier_en_cours.nom} (id ${ctx.expediteur.chantier_en_cours.id})` : "inconnu"}
Lieux : ${JSON.stringify([{ id: 1, code: "DEPOT", nom: "Dépôt d'Aucamville" }, ...ctx.chantiers])}
Catalogue : ${JSON.stringify(ctx.catalogue)}
Stocks (quantités non nulles) : ${JSON.stringify(ctx.stock)}
Demandes en cours : ${JSON.stringify(ctx.demandes)}
Locations en cours : ${JSON.stringify(ctx.locations)}

Message : « ${ctx.texte} »`,
    },
  ];
}

/** Traduction d'un message de Serge dans la langue de l'expéditeur. */
export async function traduire(env: Env, texte: string, langue: string): Promise<string> {
  if (!langue || langue.toLowerCase().startsWith("fr")) return texte;
  try {
    const r = await lireReglages(env.DB);
    const res = await appelerIA<{ traduction: string }>(env, {
      modele: r.modele_principal,
      systeme: "Tu traduis les messages d'un responsable de parc matériel de chantier. Garde les nombres, les noms de chantiers et les noms propres. Ton direct et simple.",
      contenu: [{ type: "text", text: `Traduis en langue « ${langue} » :\n\n${texte}` }],
      schema: z.object({ traduction: z.string() }),
      maxTokens: 4000,
      effort: "low",
      detail: "traduction",
    });
    return res.traduction || texte;
  } catch {
    return texte;
  }
}
