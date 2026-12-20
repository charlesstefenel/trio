import { DEPOT_ID, type Chantier } from "../env";
import { journaliser } from "./reglages";
import { normaliser } from "./util";

// Reconnaissance des articles et des chantiers dans un texte (sans IA),
// et création des fiches proposées par l'IA (à confirmer sur le site).

export interface ArticleMin {
  id: number;
  nom: string;
  variante: string | null;
  synonymes: string | null;
  unite: string;
}

function variantesDe(a: ArticleMin): string[] {
  const noms = [a.nom, ...(a.synonymes ?? "").split(",")].map((s) => s.trim()).filter(Boolean);
  const res: string[] = [];
  for (const n of noms) {
    res.push(normaliser(n));
    // pluriel simple : « étai » → « étais », « banche » → « banches »
    const nn = normaliser(n);
    if (!nn.endsWith("s") && !nn.endsWith("x")) res.push(nn + "s");
    if (nn.endsWith("al")) res.push(nn.slice(0, -2) + "aux");
  }
  return res;
}

function normVariante(v: string): string {
  return normaliser(v).replace(/\s+/g, "").replace(",", ".").replace(/m$/, "");
}

/** Score de correspondance entre un libellé (« étais 3 m ») et un article. */
export function scoreArticle(libelle: string, a: ArticleMin): number {
  const t = " " + normaliser(libelle) + " ";
  let score = 0;
  for (const n of variantesDe(a)) {
    if (n && t.includes(" " + n + " ")) score = Math.max(score, 10 + n.length);
    else if (n && t.includes(n)) score = Math.max(score, 5 + n.length / 2);
  }
  if (score === 0) return 0;
  if (a.variante) {
    const v = normVariante(a.variante);
    const nombres = t.match(/\d+(?:[.,]\d+)?/g)?.map((x) => x.replace(",", ".")) ?? [];
    if (v && (t.replace(/\s+/g, "").includes(v) || nombres.includes(v) || nombres.some((x) => Number(x) === Number(v)))) score += 8;
    else if (nombres.length) score -= 6;
  }
  return score;
}

export function trouverArticle(libelle: string, articles: ArticleMin[]): ArticleMin | null {
  let meilleur: ArticleMin | null = null;
  let best = 0;
  for (const a of articles) {
    const s = scoreArticle(libelle, a);
    if (s > best) {
      best = s;
      meilleur = a;
    }
  }
  return best > 0 ? meilleur : null;
}

/** Trouve un chantier cité dans un texte (nom, code PILOT) ; « dépôt » renvoie le dépôt. */
export function trouverChantier(texte: string, chantiers: Pick<Chantier, "id" | "nom" | "code">[], avecDepot = true): Pick<Chantier, "id" | "nom" | "code"> | null {
  const t = " " + normaliser(texte) + " ";
  if (avecDepot && /\b(depot|aucamville)\b/.test(t)) {
    const d = chantiers.find((c) => c.id === DEPOT_ID);
    return d ?? { id: DEPOT_ID, nom: "Dépôt d'Aucamville", code: "DEPOT" };
  }
  let meilleur: Pick<Chantier, "id" | "nom" | "code"> | null = null;
  let best = 0;
  for (const c of chantiers) {
    if (c.id === DEPOT_ID) continue;
    const cands = [normaliser(c.code), normaliser(c.nom)];
    // mots significatifs du nom (« Résidence Reverso » → « reverso »)
    for (const mot of normaliser(c.nom).split(" ")) if (mot.length >= 4 && !MOTS_VIDES.has(mot)) cands.push(mot);
    for (const cand of cands) {
      if (cand.length >= 3 && t.includes(" " + cand + " ") && cand.length > best) {
        best = cand.length;
        meilleur = c;
      }
    }
  }
  return meilleur;
}

const MOTS_VIDES = new Set(["residence", "maison", "chantier", "immeuble", "batiment", "villa", "lotissement", "route", "avenue", "chemin", "boulevard", "place", "ecole", "college", "lycee", "logements"]);

/** Lignes « 10 étais 3 m, 6 banches 2,70 arrivés sur Reverso » → [{quantite, libelle}] */
export function extraireLignes(texte: string): { quantite: number; libelle: string }[] {
  const t = texte.replace(/(\d),(\d)/g, "$1.$2").replace(/^\s*serge\s*[,:]?\s*/i, "");
  const res: { quantite: number; libelle: string }[] = [];
  const coupe = /\s+(?:arriv|parti|livr|rentr|retour|revenu|cass|perdu|vol[ée]|pour\b|sur\b|au\b|[àa](?=\s)|depuis\b|vers\b|chez\b|lou[ée]|jusqu|de\s+moins|de\s+plus|pas\b|c[' ]?[ée]tait).*$/i;
  for (const seg of t.split(/[;,\n]|\s+et\s+|\s+plus\s+/i)) {
    const m = seg.trim().match(/^(?:.*?\s)??(\d+(?:\.\d+)?)\s+(.+)$/);
    if (!m) continue;
    const q = Number(m[1]);
    const lib = m[2].replace(coupe, "").trim();
    if (q > 0 && lib.length >= 3 && !/^(h|heures?|jours?|semaines?|mois|ans?)\b/i.test(lib)) res.push({ quantite: q, libelle: lib });
  }
  return res;
}

const FAMILLES_PAR_MOTS: [RegExp, string][] = [
  [/etai|etancon|chandelle/, "Étaiement"],
  [/banche|coffrage|peau|panneau/, "Banches et coffrage"],
  [/echafaud|plateau|garde.?corps|plinthe/, "Échafaudage"],
  [/elingue|manille|palonnier|crochet|sangle/, "Levage et élingues"],
  [/perceuse|meuleuse|perfo|scie|visseuse|disqueuse|marteau.piqueur|aiguille|vibreur/, "Électroportatif"],
  [/serre.?joint|pelle|pioche|brouette|niveau|masse|cle|outil/, "Petit outillage"],
  [/barriere|cloture|harris|filet|casque|signal/, "Sécurité et clôtures"],
];

/** Crée une fiche proposée par l'IA, marquée « à confirmer » ; réutilise une fiche identique déjà proposée. */
export async function creerArticlePropose(
  db: D1Database,
  p: { nom: string; variante?: string | null; famille?: string | null; unite?: string | null; photo_id?: number | null },
  par: number | null,
): Promise<number> {
  const nom = (p.nom || "Matériel inconnu").trim().replace(/^./, (x) => x.toUpperCase());
  const variante = p.variante?.trim() || null;
  const ex = await db
    .prepare("SELECT id FROM articles WHERE lower(nom)=lower(?) AND COALESCE(lower(variante),'')=COALESCE(lower(?),'') AND actif=1 AND fusionne_dans IS NULL")
    .bind(nom, variante)
    .first<{ id: number }>();
  if (ex) return ex.id;
  let familleId: number | null = null;
  const familles = (await db.prepare("SELECT id, nom FROM familles").all<{ id: number; nom: string }>()).results;
  if (p.famille) familleId = familles.find((f) => normaliser(f.nom) === normaliser(p.famille!))?.id ?? null;
  if (!familleId) {
    const n = normaliser(nom);
    const f = FAMILLES_PAR_MOTS.find(([re]) => re.test(n));
    familleId = familles.find((x) => x.nom === (f ? f[1] : "Divers"))?.id ?? null;
  }
  const unite = ["piece", "lot", "palette", "metre"].includes(p.unite ?? "") ? p.unite! : "piece";
  const r = await db
    .prepare("INSERT INTO articles (nom, variante, famille_id, unite, photo_ref, a_confirmer, cree_par) VALUES (?,?,?,?,?,1,?) RETURNING id")
    .bind(nom, variante, familleId, unite, p.photo_id ? String(p.photo_id) : null, par)
    .first<{ id: number }>();
  await journaliser(db, par, "article_propose_ia", `article:${r!.id}`, { nom, variante }, "systeme");
  return r!.id;
}
