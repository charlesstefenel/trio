import { DEPOT_ID, type Chantier, type Env, type Utilisateur } from "../env";
import { creerArticlePropose, extraireLignes, trouverArticle, trouverChantier, type ArticleMin } from "./catalogue";
import { affecter, chantierEnCours, chantiersOuverts, nomArticle } from "./donnees";
import {
  appelerIA,
  contenuComptage,
  contenuInterpretation,
  iaConfiguree,
  iaDisponible,
  PlafondAtteint,
  SchemaComptage,
  SchemaInterpretation,
  systemeComptage,
  systemeInterpretation,
  traduire,
  type Comptage,
  type ContexteComptage,
  type Interpretation,
} from "./ia";
import { lireMediaBase64, stockerMedia, urlSignee } from "./media";
import {
  annulerMouvement,
  apresEnregistrement,
  confirmerMouvement,
  corrigerLigne,
  creerMouvement,
  ErreurMouvement,
  peutModifierChantier,
  peutModifierMouvement,
  verifierSens,
  type TypeMouvement,
} from "./mouvements";
import { calculerEcart, creerDemande, creerLocation, restituerLocation, retenirDecompte } from "./operations";
import { journaliser, lireReglages } from "./reglages";
import { stock } from "./stock";
import { texteDecompteComplet, texteDecompteMouvement } from "./textes";
import { esc, heureParis, normaliser, normaliserPortable } from "./util";

// Traitement d'un « lot » : les messages envoyés d'affilée par une personne (photos, texte, vocal),
// ou un envoi depuis le bouton Photo du site. Résultat publié dans le groupe WhatsApp.

// ---------- Publication dans le groupe ----------

export async function publier(env: Env, texte: string, langue?: string | null): Promise<string> {
  const t = langue && !langue.startsWith("fr") ? await traduire(env, texte, langue) : texte;
  await env.DB.prepare("INSERT INTO outbox (type, contenu) VALUES ('texte', ?)").bind(JSON.stringify({ texte: t })).run();
  await env.DB.prepare("INSERT INTO messages (type, texte, canal, de_serge, expediteur_nom) VALUES ('texte', ?, 'whatsapp', 1, 'Serge')").bind(t).run();
  return t;
}

/** « Le budget… » → « le budget… » après « Pablo, ». */
function minuscule(t: string): string {
  return /^[A-ZÀ-Ý][a-zà-ÿ]/.test(t) && !/^Je\b/.test(t) ? t[0].toLowerCase() + t.slice(1) : t.replace(/^Je\b/, "je");
}

export function prenom(u: { nom: string }): string {
  return u.nom.split(" ")[0];
}

export function mentionneSerge(texte: string): boolean {
  return /(^|[^a-z])serge([^a-z]|$)/i.test(normaliser(texte));
}

function retirerSerge(texte: string): string {
  return texte.replace(/^\s*@?serge\s*[,:!.-]?\s*/i, "").trim();
}

// ---------- Réception des messages WhatsApp ----------

export interface MediaRecu {
  donnees: ArrayBuffer | Uint8Array;
  mime: string;
  type: "photo" | "image_video" | "video" | "vocal";
}

export async function recevoirMessage(
  env: Env,
  m: { wa_id: string; expediteur: string; expediteur_nom?: string | null; type: string; texte?: string | null; date?: string | null; medias?: MediaRecu[] },
): Promise<{ message_id: number; connu: boolean; deja: boolean }> {
  const tel = normaliserPortable(m.expediteur);
  const u = tel ? await env.DB.prepare("SELECT * FROM utilisateurs WHERE portable=? AND actif=1").bind(tel).first<Utilisateur>() : null;
  const ex = await env.DB.prepare("SELECT id FROM messages WHERE wa_id=?").bind(m.wa_id).first<{ id: number }>();
  if (ex) return { message_id: ex.id, connu: !!u, deja: true };
  const r = await env.DB.prepare(
    "INSERT INTO messages (wa_id, expediteur, expediteur_nom, utilisateur_id, type, texte, canal, date) VALUES (?,?,?,?,?,?, 'whatsapp', COALESCE(?, datetime('now'))) RETURNING id",
  )
    .bind(m.wa_id, tel, m.expediteur_nom ?? null, u?.id ?? null, m.type, m.texte ?? null, m.date ?? null)
    .first<{ id: number }>();
  // Un numéro inconnu n'enregistre rien : ni photo, ni mouvement (seul le texte reste dans l'historique du groupe).
  if (u && m.medias) {
    for (const md of m.medias) await stockerMedia(env, md.donnees, md.mime, { type: md.type, message_id: r!.id });
  }
  return { message_id: r!.id, connu: !!u, deja: false };
}

/** Le robot signale la fin d'une rafale de messages d'une même personne : on crée le lot à traiter. */
export async function creerLotWhatsApp(env: Env, messageIds: number[]): Promise<{ lot_id: number | null; inconnu: boolean }> {
  if (!messageIds.length) return { lot_id: null, inconnu: false };
  const msgs = (
    await env.DB.prepare(`SELECT * FROM messages WHERE id IN (${messageIds.map(() => "?").join(",")}) AND lot_id IS NULL ORDER BY id`)
      .bind(...messageIds)
      .all<any>()
  ).results;
  if (!msgs.length) return { lot_id: null, inconnu: false };
  const uid = msgs[0].utilisateur_id;
  if (!uid) {
    // Numéro inconnu : Serge ne répond que si on lui envoie une photo ou si on l'interpelle.
    const parle = msgs.some((x) => x.type !== "texte" || mentionneSerge(x.texte ?? ""));
    if (parle) {
      const r = await lireReglages(env.DB);
      await publier(env, r.texte_inconnu);
    }
    return { lot_id: null, inconnu: true };
  }
  const lot = await env.DB.prepare("INSERT INTO lots (utilisateur_id, canal) VALUES (?, 'whatsapp') RETURNING id").bind(uid).first<{ id: number }>();
  await env.DB.batch([
    env.DB.prepare(`UPDATE messages SET lot_id=? WHERE id IN (${msgs.map(() => "?").join(",")})`).bind(lot!.id, ...msgs.map((x) => x.id)),
    env.DB.prepare(`UPDATE photos SET lot_id=? WHERE message_id IN (${msgs.map(() => "?").join(",")})`).bind(lot!.id, ...msgs.map((x) => x.id)),
  ]);
  return { lot_id: lot!.id, inconnu: false };
}

export async function creerLotSite(env: Env, u: Utilisateur, fichiers: File[], texte: string, chantierId: number | null): Promise<number> {
  const lot = await env.DB.prepare("INSERT INTO lots (utilisateur_id, canal, consigne) VALUES (?, 'site', ?) RETURNING id")
    .bind(u.id, JSON.stringify({ chantier_id: chantierId }))
    .first<{ id: number }>();
  const msg = await env.DB.prepare("INSERT INTO messages (utilisateur_id, type, texte, canal, lot_id, expediteur_nom) VALUES (?, 'photo', ?, 'site', ?, ?) RETURNING id")
    .bind(u.id, texte || null, lot!.id, u.nom)
    .first<{ id: number }>();
  for (const f of fichiers) await stockerMedia(env, await f.arrayBuffer(), f.type || "image/jpeg", { type: "photo", lot_id: lot!.id, message_id: msg!.id });
  return lot!.id;
}

// ---------- Transcription des messages vocaux (Workers AI) ----------

async function transcrire(env: Env, photoId: number): Promise<{ texte: string; langue: string | null } | null> {
  if (!env.AI) return null;
  const b = await lireMediaBase64(env, photoId);
  if (!b) return null;
  try {
    const r: any = await env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio: b.data } as any);
    return { texte: String(r?.text ?? "").trim(), langue: r?.transcription_info?.language ?? null };
  } catch (e) {
    console.error("transcription", e);
    return null;
  }
}

// ---------- Traitement d'un lot ----------

export interface ResultatLot {
  statut: string;
  reponse?: string | null;
  mouvement_id?: number | null;
  decompte_id?: number | null;
}

export async function traiterLot(env: Env, lotId: number, origine: string): Promise<ResultatLot> {
  const lot = await env.DB.prepare(
    "UPDATE lots SET statut='en_cours', essais=essais+1 WHERE id=? AND (statut='a_traiter' OR (statut='erreur' AND essais<3)) RETURNING *",
  )
    .bind(lotId)
    .first<any>();
  if (!lot) {
    const l = await env.DB.prepare("SELECT statut, resultat, mouvement_id, decompte_id FROM lots WHERE id=?").bind(lotId).first<any>();
    return { statut: l?.statut ?? "inconnu", reponse: l?.resultat, mouvement_id: l?.mouvement_id, decompte_id: l?.decompte_id };
  }
  try {
    const r = await executerLot(env, lot, origine);
    await env.DB.prepare("UPDATE lots SET statut='traite', traite_le=datetime('now'), resultat=?, mouvement_id=?, decompte_id=? WHERE id=?")
      .bind(r.reponse ?? null, r.mouvement_id ?? null, r.decompte_id ?? null, lotId)
      .run();
    return r;
  } catch (e: any) {
    console.error("lot", lotId, e);
    const message = e instanceof Error ? e.message : String(e);
    await env.DB.prepare("UPDATE lots SET statut='erreur', resultat=? WHERE id=?").bind(message.slice(0, 500), lotId).run();
    await journaliser(env.DB, null, "lot_erreur", `lot:${lotId}`, message.slice(0, 500), "systeme");
    if (lot.essais >= 3) {
      await publier(env, "Je n'ai pas réussi à traiter ce dernier envoi (problème technique). Le conducteur peut saisir le mouvement sur le site.");
      await env.DB.prepare("UPDATE lots SET statut='traite' WHERE id=?").bind(lotId).run();
    }
    return { statut: "erreur", reponse: message };
  }
}

interface Contexte {
  env: Env;
  origine: string;
  lot: any;
  user: Utilisateur;
  texte: string;
  langue: string;
  chantiers: Chantier[];
  enCours: Chantier | null;
  consigneChantier: Chantier | null;
  reglages: Record<string, string>;
}

async function executerLot(env: Env, lot: any, origine: string): Promise<ResultatLot> {
  const db = env.DB;
  const user = await db.prepare("SELECT * FROM utilisateurs WHERE id=?").bind(lot.utilisateur_id).first<Utilisateur>();
  if (!user) return { statut: "ignore" };
  const msgs = (await db.prepare("SELECT * FROM messages WHERE lot_id=? ORDER BY id").bind(lot.id).all<any>()).results;
  const medias = (await db.prepare("SELECT * FROM photos WHERE lot_id=? AND supprimee=0 ORDER BY id").bind(lot.id).all<any>()).results;
  // Messages vocaux : transcription.
  let langueVocal: string | null = null;
  for (const v of medias.filter((p) => p.type === "vocal")) {
    const msg = msgs.find((m) => m.id === v.message_id);
    if (msg && !msg.transcription) {
      const t = await transcrire(env, v.id);
      if (t?.texte) {
        msg.transcription = t.texte;
        langueVocal = t.langue;
        await db.prepare("UPDATE messages SET transcription=?, langue=? WHERE id=?").bind(t.texte, t.langue, msg.id).run();
      }
    }
  }
  const texte = msgs
    .map((m) => [m.texte, m.transcription].filter(Boolean).join(" "))
    .filter(Boolean)
    .join("\n")
    .trim();
  const consigne = lot.consigne ? JSON.parse(lot.consigne) : {};
  const chantiers = await chantiersOuverts(db);
  const ctx: Contexte = {
    env,
    origine,
    lot,
    user,
    texte,
    langue: langueVocal ?? user.langue ?? "fr",
    chantiers,
    enCours: await chantierEnCours(db, user.id),
    consigneChantier: consigne.chantier_id ? chantiers.find((c) => c.id === consigne.chantier_id) ?? null : null,
    reglages: await lireReglages(db),
  };
  const images = medias.filter((p) => p.type === "photo" || p.type === "image_video");
  if (!images.length) return traiterTexte(ctx);
  const estDecompte = /d[ée]compte|inventaire|point\s*z[ée]ro/i.test(texte);
  if (!(await iaDisponible(env))) {
    // Plafond atteint (ou IA non configurée) : seules les déclarations écrites sont prises.
    if (texte && extraireLignes(texte).length) return declarationEcrite(ctx, retirerSerge(texte));
    const motif = iaConfiguree(env)
      ? minuscule(ctx.reglages.texte_plafond)
      : "je ne sais pas encore lire les photos (lecture des photos pas encore branchée sur le site). Écris-moi le mouvement, par exemple « Serge, 10 étais 3 m arrivés sur Reverso ».";
    const rep = await publier(env, `${prenom(user)}, ${motif}`, ctx.langue);
    return { statut: "plafond", reponse: rep };
  }
  if (estDecompte) return traiterDecompte(ctx, images);
  return traiterPhotos(ctx, images);
}

// ---------- Catalogue et lieux transmis à l'IA ----------

async function catalogueIA(db: D1Database) {
  return (
    await db
      .prepare(
        "SELECT a.id, a.nom, a.variante, f.nom AS famille, a.unite, a.synonymes FROM articles a LEFT JOIN familles f ON f.id=a.famille_id WHERE a.actif=1 AND a.fusionne_dans IS NULL ORDER BY a.id",
      )
      .all<any>()
  ).results;
}

async function contexteComptage(ctx: Contexte, images: any[], mode: "mouvement" | "decompte", chantierForce: Chantier | null): Promise<ContexteComptage> {
  const db = ctx.env.DB;
  const familles = (await db.prepare("SELECT nom FROM familles ORDER BY ordre").all<{ nom: string }>()).results.map((f) => f.nom);
  const refs = mode === "mouvement" ? (await db.prepare("SELECT id FROM photos WHERE type='ref_depot' AND supprimee=0 ORDER BY id DESC LIMIT 3").all<{ id: number }>()).results : [];
  const max = mode === "decompte" ? 30 : 10;
  return {
    mode,
    texte: ctx.texte,
    expediteur: { nom: ctx.user.nom, role: ctx.user.role, chantier_en_cours: ctx.enCours ? { id: ctx.enCours.id, nom: ctx.enCours.nom } : null },
    chantier_force: chantierForce ? { id: chantierForce.id, nom: chantierForce.nom } : null,
    catalogue: await catalogueIA(db),
    familles,
    chantiers: ctx.chantiers.map((c) => ({ id: c.id, code: c.code, nom: c.nom })),
    photos: await Promise.all(images.slice(0, max).map((p) => urlSignee(ctx.env, ctx.origine, p.id))),
    refsDepot: await Promise.all(refs.map((p) => urlSignee(ctx.env, ctx.origine, p.id))),
  };
}

async function compter(ctx: Contexte, cc: ContexteComptage, images: any[]): Promise<{ resultat: Comptage; modele: string; brut: any }> {
  const r = ctx.reglages;
  const seuil = Number(r.seuil_confiance) || 0.6;
  const secours = async () => {
    // Si l'API ne peut pas lire les liens, on envoie les images en base64.
    const blocs = contenuComptage({ ...cc, refsDepot: [], photos: [] });
    for (const p of images.slice(0, cc.mode === "decompte" ? 30 : 10)) {
      const b = await lireMediaBase64(ctx.env, p.id);
      if (b) blocs.push({ type: "image", source: { type: "base64", media_type: (b.mime as any) || "image/jpeg", data: b.data } });
    }
    return blocs;
  };
  const appel = (modele: string) =>
    appelerIA<Comptage>(ctx.env, {
      modele,
      systeme: systemeComptage(cc),
      contenu: contenuComptage(cc),
      schema: SchemaComptage,
      detail: `${cc.mode} lot ${ctx.lot.id}`,
      secours,
    });
  const principal = await appel(r.modele_principal);
  const doute = principal.confiance_globale < seuil || principal.lignes.some((l) => l.confiance < seuil) || !principal.lisible;
  if (doute && r.modele_second_avis) {
    try {
      const second = await appel(r.modele_second_avis);
      return { resultat: second, modele: r.modele_second_avis, brut: { principal, second_avis: second } };
    } catch (e) {
      if (e instanceof PlafondAtteint) throw e;
      console.error("second avis", e);
    }
  }
  return { resultat: principal, modele: r.modele_principal, brut: { principal } };
}

/** Associe les lignes de l'IA aux fiches du catalogue ; crée les fiches inconnues (à confirmer). */
async function lignesCatalogue(ctx: Contexte, res: Comptage, photoId: number | null) {
  const db = ctx.env.DB;
  const ids = new Set((await db.prepare("SELECT id FROM articles WHERE actif=1 AND fusionne_dans IS NULL").all<{ id: number }>()).results.map((a) => a.id));
  const nouveaux: string[] = [];
  const parArticle = new Map<number, { article_id: number; quantite: number; quantite_ia: number; min: number; max: number; confiance: number; etat: string }>();
  for (const l of res.lignes) {
    if (!(l.quantite > 0)) continue;
    let id = l.article_id && ids.has(l.article_id) ? l.article_id : null;
    if (!id) {
      id = await creerArticlePropose(db, { nom: l.nouveau_nom ?? "Matériel inconnu", variante: l.nouvelle_variante, famille: l.nouvelle_famille, unite: l.nouvelle_unite, photo_id: photoId }, ctx.user.id);
      ids.add(id);
      nouveaux.push([l.nouveau_nom, l.nouvelle_variante].filter(Boolean).join(" "));
    }
    const e = parArticle.get(id);
    if (e) {
      e.quantite += l.quantite;
      e.quantite_ia += l.quantite;
      e.min += l.quantite_min;
      e.max += l.quantite_max;
      e.confiance = Math.min(e.confiance, l.confiance);
    } else parArticle.set(id, { article_id: id, quantite: l.quantite, quantite_ia: l.quantite, min: l.quantite_min, max: l.quantite_max, confiance: l.confiance, etat: l.etat });
  }
  return { lignes: [...parArticle.values()], nouveaux: [...new Set(nouveaux)] };
}

// ---------- Sens du mouvement ----------

export function resoudreSens(
  ia: Pick<Comptage, "type" | "origine_id" | "destination_id" | "lieu_photo" | "moment">,
  texte: string,
  chantiers: Pick<Chantier, "id" | "nom" | "code">[],
  enCours: { id: number } | null,
  consigne: { id: number } | null,
): { type: TypeMouvement; origine: number | null; destination: number | null } | { manque: "destination" | "origine" } {
  const valides = new Set([DEPOT_ID, ...chantiers.map((c) => c.id)]);
  const v = (x: number | null | undefined) => (x !== null && x !== undefined && valides.has(x) ? x : null);
  const t = normaliser(texte);
  let type: string = ia.type;
  if (/\bcass/.test(t)) type = "casse";
  else if (/\bperdu/.test(t)) type = "perdu";
  else if (/\bvole(e|s)?\b/.test(t)) type = "vole";
  else if (/\b(retour|rentre|rentree|rentres|ramene)\b/.test(t) && type !== "transfert") type = "retour";
  const cite = trouverChantier(texte, chantiers, false);
  const ch = consigne?.id ?? cite?.id ?? enCours?.id ?? null;
  let o = v(ia.origine_id);
  let d = v(ia.destination_id);
  switch (type) {
    case "casse":
    case "perdu":
    case "vole":
      o = o ?? (ia.lieu_photo === "depot" ? DEPOT_ID : ch);
      d = null;
      break;
    case "retour":
      o = o && o !== DEPOT_ID ? o : ch;
      d = DEPOT_ID;
      break;
    case "transfert":
      o = o && o !== DEPOT_ID ? o : enCours?.id ?? null;
      d = d && d !== DEPOT_ID && d !== o ? d : cite && cite.id !== o ? cite.id : null;
      break;
    case "depart":
      d = d && d !== DEPOT_ID ? d : ch;
      o = o && o !== DEPOT_ID && o !== d ? o : DEPOT_ID;
      type = o === DEPOT_ID ? "depart" : "transfert";
      break;
    default:
      if (ia.lieu_photo === "depot" && ia.moment === "dechargement") {
        type = "retour";
        o = o && o !== DEPOT_ID ? o : ch;
        d = DEPOT_ID;
      } else {
        type = "depart";
        d = d && d !== DEPOT_ID ? d : ch;
        o = DEPOT_ID;
      }
  }
  try {
    verifierSens(type as TypeMouvement, o, d);
  } catch {
    if (type === "retour" || type === "casse" || type === "perdu" || type === "vole" || (type === "transfert" && !o)) return { manque: "origine" };
    return { manque: "destination" };
  }
  return { type: type as TypeMouvement, origine: o, destination: d };
}

// ---------- Photos d'un mouvement ----------

async function traiterPhotos(ctx: Contexte, images: any[]): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const cc = await contexteComptage(ctx, images, "mouvement", ctx.consigneChantier);
  const { resultat: res, modele, brut } = await compter(ctx, cc, images);
  if (res.langue && res.langue !== ctx.langue && ctx.texte.length > 12) {
    ctx.langue = res.langue;
    await db.prepare("UPDATE utilisateurs SET langue=? WHERE id=?").bind(res.langue, ctx.user.id).run();
  }
  if (!res.lisible || !res.lignes.some((l) => l.quantite > 0)) {
    const rep = await publier(ctx.env, `${prenom(ctx.user)}, ${minuscule(ctx.reglages.texte_illisible)}`, ctx.langue);
    return { statut: "illisible", reponse: rep };
  }
  const { lignes, nouveaux } = await lignesCatalogue(ctx, res, images[0]?.id ?? null);
  const seuil = Number(ctx.reglages.seuil_confiance) || 0.6;
  const aVerifier = res.confiance_globale < seuil || lignes.some((l) => l.confiance < seuil);
  const sens = resoudreSens(res, ctx.texte, ctx.chantiers, ctx.enCours, ctx.consigneChantier);
  const moment = res.moment === "chargement" || res.moment === "dechargement" ? res.moment : null;
  const base = {
    declarant_id: ctx.user.id,
    canal: ctx.lot.canal === "site" ? ("site" as const) : ("whatsapp" as const),
    lot_id: ctx.lot.id,
    ia_json: JSON.stringify(brut),
    modele,
    moment,
    a_verifier: aVerifier,
    lignes: lignes.map((l) => ({ article_id: l.article_id, quantite: l.quantite, quantite_ia: l.quantite_ia, confiance: l.confiance, etat: l.etat })),
  };
  if ("manque" in sens) {
    // Vrai doute : on enregistre en attente et on pose une question à réponse en un mot.
    const id = await creerMouvement(db, {
      ...base,
      type: (res.type === "retour" ? "retour" : "depart") as TypeMouvement,
      origine_id: sens.manque === "origine" ? null : DEPOT_ID,
      destination_id: sens.manque === "destination" ? null : DEPOT_ID,
      statut: "en_attente",
      motif: sens.manque === "destination" ? "chantier de destination inconnu" : "chantier d'origine inconnu",
    });
    await db.prepare("UPDATE photos SET mouvement_id=? WHERE lot_id=?").bind(id, ctx.lot.id).run();
    await db.prepare("INSERT INTO questions (utilisateur_id, type, contexte) VALUES (?, 'lieu', ?)").bind(ctx.user.id, JSON.stringify({ mouvement_id: id, champ: sens.manque })).run();
    const noms = ctx.chantiers.slice(0, 6).map((c) => c.nom.replace(/^(Résidence|Maison|Chantier)\s+/i, ""));
    const q =
      res.question ||
      (sens.manque === "destination" ? `${prenom(ctx.user)}, ce matériel va sur quel chantier ?` : `${prenom(ctx.user)}, ce matériel vient de quel chantier ?`);
    const rep = await publier(ctx.env, `${q} Réponds en un mot${noms.length ? ` (${noms.join(", ")}…)` : ""}.`, ctx.langue);
    return { statut: "question", reponse: rep, mouvement_id: id };
  }
  // Rapprochement chargement / déchargement.
  let chargement: { id: number } | null = null;
  if (moment === "dechargement" && ["depart", "transfert", "retour"].includes(sens.type)) {
    const h = Number(ctx.reglages.fenetre_rapprochement_h) || 72;
    chargement = await db
      .prepare(
        `SELECT id FROM mouvements m WHERE m.moment='chargement' AND m.statut='enregistre' AND m.type=? AND COALESCE(m.origine_id,0)=? AND COALESCE(m.destination_id,0)=?
           AND m.date >= datetime('now', ?) AND NOT EXISTS (SELECT 1 FROM mouvements x WHERE x.chargement_id=m.id AND x.statut!='annule') ORDER BY m.date DESC LIMIT 1`,
      )
      .bind(sens.type, sens.origine ?? 0, sens.destination ?? 0, `-${h} hours`)
      .first<{ id: number }>();
  }
  const id = await creerMouvement(db, {
    ...base,
    type: sens.type,
    origine_id: sens.origine,
    destination_id: sens.destination,
    statut: chargement ? "rapproche" : "enregistre",
    chargement_id: chargement?.id ?? null,
    motif: ["casse", "perdu", "vole"].includes(sens.type) ? ctx.texte || sens.type : null,
  });
  await db.prepare("UPDATE photos SET mouvement_id=?, moment=? WHERE lot_id=? AND type IN ('photo','image_video')").bind(id, moment, ctx.lot.id).run();
  let ecart: string | null = null;
  if (chargement) ecart = await rapprocher(db, chargement.id, id);
  const nomLieu = (x: number | null) => (x === null ? null : x === DEPOT_ID ? { id: DEPOT_ID, nom: "le dépôt" } : (ctx.chantiers.find((c) => c.id === x) ?? null));
  const texte = await texteDecompteMouvement(db, {
    type: sens.type,
    moment: chargement ? "dechargement" : moment,
    origine: nomLieu(sens.origine),
    destination: nomLieu(sens.destination),
    lignes: base.lignes,
    nouveaux,
    aVerifier,
    ecart,
  });
  const rep = await publier(ctx.env, texte, ctx.langue);
  return { statut: "mouvement", reponse: rep, mouvement_id: chargement?.id ?? id };
}

/** Compare chargement et déchargement ; le déchargement fait foi, l'écart remonte dans les points à traiter. */
export async function rapprocher(db: D1Database, chargementId: number, dechargementId: number): Promise<string | null> {
  const lc = (await db.prepare("SELECT * FROM lignes_mouvement WHERE mouvement_id=?").bind(chargementId).all<any>()).results;
  const ld = (await db.prepare("SELECT * FROM lignes_mouvement WHERE mouvement_id=?").bind(dechargementId).all<any>()).results;
  const somme = (ls: any[]) => {
    const m = new Map<number, number>();
    for (const l of ls) m.set(l.article_id, (m.get(l.article_id) ?? 0) + l.quantite);
    return m;
  };
  const c = somme(lc);
  const d = somme(ld);
  const ecarts: string[] = [];
  const noms = new Map((await db.prepare("SELECT id, nom, variante FROM articles").all<any>()).results.map((a) => [a.id, nomArticle(a)]));
  for (const id of new Set([...c.keys(), ...d.keys()])) {
    const qc = c.get(id) ?? 0;
    const qd = d.get(id) ?? 0;
    if (Math.abs(qc - qd) < 0.0001) continue;
    ecarts.push(`${noms.get(id)} : ${qc} chargés, ${qd} déchargés`);
    const ligne = lc.find((l) => l.article_id === id);
    if (ligne) await db.prepare("UPDATE lignes_mouvement SET quantite=? WHERE id=?").bind(qd, ligne.id).run();
    else await db.prepare("INSERT INTO lignes_mouvement (mouvement_id, article_id, propriete, quantite_ia, quantite) VALUES (?,?, 'propre', 0, ?)").bind(chargementId, id, qd).run();
  }
  const ecart = ecarts.length ? ecarts.join(" ; ") : null;
  if (ecart) {
    await db.prepare("UPDATE mouvements SET ecart=?, a_verifier=1 WHERE id IN (?, ?)").bind(ecart, chargementId, dechargementId).run();
    await apresEnregistrement(db, chargementId);
  }
  return ecart;
}

// ---------- Décompte complet d'un chantier ----------

async function traiterDecompte(ctx: Contexte, images: any[]): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const ch = (ctx.consigneChantier ?? trouverChantier(ctx.texte, ctx.chantiers, false) ?? ctx.enCours) as Chantier | null;
  if (!ch) {
    const rep = await publier(ctx.env, `${prenom(ctx.user)}, pour quel chantier est ce décompte ? Écris par exemple « Serge, décompte Reverso ».`, ctx.langue);
    return { statut: "question", reponse: rep };
  }
  const chantier = (await db.prepare("SELECT * FROM chantiers WHERE id=?").bind(ch.id).first<Chantier>())!;
  const cc = await contexteComptage(ctx, images, "decompte", chantier);
  const { resultat: res, modele, brut } = await compter(ctx, cc, images);
  if (!res.lisible) {
    const rep = await publier(ctx.env, `${prenom(ctx.user)}, ${minuscule(ctx.reglages.texte_illisible)}`, ctx.langue);
    return { statut: "illisible", reponse: rep };
  }
  const { lignes, nouveaux } = await lignesCatalogue(ctx, res, images[0]?.id ?? null);
  const noms = new Map((await db.prepare("SELECT id, nom, variante FROM articles").all<any>()).results.map((a) => [a.id, nomArticle(a)]));
  const ecart = await calculerEcart(
    db,
    chantier.id,
    lignes.map((l) => ({ article_id: l.article_id, nom: noms.get(l.article_id) ?? "?", quantite: l.quantite, min: l.min, max: l.max })),
  );
  const pointZero = !chantier.point_zero_fait;
  const dec = await db
    .prepare("INSERT INTO decomptes (chantier_id, auteur_id, lot_id, source, ia_json, ecart_json, suite) VALUES (?,?,?,?,?,?,?) RETURNING id")
    .bind(chantier.id, ctx.user.id, ctx.lot.id, images.some((p) => p.type === "image_video") ? "video" : "photos", JSON.stringify({ modele, ...brut }), JSON.stringify(ecart), pointZero ? "point_zero" : "en_attente")
    .first<{ id: number }>();
  await db.prepare("UPDATE photos SET decompte_id=? WHERE lot_id=?").bind(dec!.id, ctx.lot.id).run();
  // Les images retenues d'une vidéo restent avec le décompte (pas de suppression à 30 jours comme la vidéo).
  let mouvementId: number | null = null;
  if (pointZero) {
    // Tant qu'un chantier n'a pas de point zéro, le premier décompte fixe directement son stock.
    mouvementId = await creerMouvement(db, {
      type: "point_zero",
      origine_id: null,
      destination_id: chantier.id,
      declarant_id: ctx.user.id,
      canal: ctx.lot.canal === "site" ? "site" : "whatsapp",
      lot_id: ctx.lot.id,
      decompte_id: dec!.id,
      ia_json: JSON.stringify(brut),
      modele,
      a_verifier: lignes.some((l) => l.min !== l.max),
      lignes: lignes.map((l) => ({ article_id: l.article_id, quantite: l.quantite, quantite_ia: l.quantite_ia, confiance: l.confiance, etat: l.etat })),
    });
    await db.prepare("UPDATE decomptes SET mouvement_id=? WHERE id=?").bind(mouvementId, dec!.id).run();
  }
  let texte = texteDecompteComplet(chantier.nom, ecart, pointZero);
  if (nouveaux.length) texte += `\nNouveau matériel, fiche à confirmer sur le site : ${nouveaux.join(", ")}.`;
  const rep = await publier(ctx.env, texte, ctx.langue);
  return { statut: "decompte", reponse: rep, decompte_id: dec!.id, mouvement_id: mouvementId };
}

// ---------- Messages texte (questions, commandes) ----------

async function traiterTexte(ctx: Contexte): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const { user, texte } = ctx;
  if (!texte) return { statut: "silence" };
  // Réponse en un mot à une question de Serge.
  const q = await db
    .prepare("SELECT * FROM questions WHERE utilisateur_id=? AND statut='ouverte' AND cree_le >= datetime('now','-1 day') ORDER BY id DESC LIMIT 1")
    .bind(user.id)
    .first<any>();
  if (q && retirerSerge(texte).split(/\s+/).length <= 4) {
    const contexte = JSON.parse(q.contexte);
    const lieu = trouverChantier(retirerSerge(texte), [{ id: DEPOT_ID, nom: "Dépôt", code: "DEPOT" }, ...ctx.chantiers]);
    if (lieu) {
      try {
        const champs = contexte.champ === "origine" ? { origine_id: lieu.id } : { destination_id: lieu.id };
        const m = await db.prepare("SELECT * FROM mouvements WHERE id=?").bind(contexte.mouvement_id).first<any>();
        let type: TypeMouvement = m.type;
        if (contexte.champ === "destination" && lieu.id === DEPOT_ID) type = "retour";
        await confirmerMouvement(db, contexte.mouvement_id, { ...champs, type }, user.id, "whatsapp");
        await db.prepare("UPDATE questions SET statut='close' WHERE id=?").bind(q.id).run();
        return publierMouvement(ctx, contexte.mouvement_id);
      } catch (e) {
        if (!(e instanceof ErreurMouvement)) throw e;
      }
    }
  }
  if (!mentionneSerge(texte)) return { statut: "silence" };
  const demande = retirerSerge(texte);
  const n = normaliser(demande);

  // Commandes simples, sans IA.
  if (/^(annule|annuler|annulation)\b/.test(n) || /\bannule (le |ce |mon )?(dernier )?(mouvement)?$/.test(n)) return commandeAnnule(ctx);
  const corr = n.match(/c\s?etait\s+(\d+(?:[.,]\d+)?)\s+(.+?)\s*,?\s+pas\s+(\d+(?:[.,]\d+)?)/);
  if (corr) return commandeCorrection(ctx, Number(corr[1].replace(",", ".")), corr[2], Number(corr[3].replace(",", ".")));
  if (/retiens?\s+(ton|le|ce)\s+d[ée]?compte|retiens?\s+le\s+decompte/.test(n)) return commandeRetenir(ctx);
  const surX = n.match(/^je suis (sur|a|au chantier|au)\s+(.+)$/);
  if (surX) {
    const ch = trouverChantier(surX[2], ctx.chantiers, false);
    if (ch) {
      await affecter(db, user.id, ch.id);
      await journaliser(db, user.id, "affectation", `chantier:${ch.id}`, null, "whatsapp");
      return { statut: "affectation", reponse: await publier(ctx.env, `C'est noté ${prenom(user)}, tu es sur ${ch.nom}.`, ctx.langue) };
    }
  }
  const dem = n.match(/^demarrage\s+(.+)$/);
  if (dem) {
    const ch = trouverChantier(dem[1], ctx.chantiers, false);
    if (ch) return commandeDemarrage(ctx, ch as Chantier);
  }

  if (!(await iaDisponible(ctx.env))) {
    if (extraireLignes(demande).length) return declarationEcrite(ctx, demande);
    return { statut: "plafond", reponse: await publier(ctx.env, `${prenom(user)}, ${minuscule(ctx.reglages.texte_plafond)}`, ctx.langue) };
  }
  const it = await interpreter(ctx, demande);
  if (it.langue && it.langue !== ctx.langue && demande.length > 12) {
    ctx.langue = it.langue;
    await db.prepare("UPDATE utilisateurs SET langue=? WHERE id=?").bind(it.langue, user.id).run();
  }
  return executerIntention(ctx, it, demande);
}

async function interpreter(ctx: Contexte, demande: string): Promise<Interpretation> {
  const db = ctx.env.DB;
  const cat = await catalogueIA(db);
  const noms = new Map(cat.map((a: any) => [a.id, a.variante ? `${a.nom} ${a.variante}` : a.nom]));
  const lieux = new Map<number, string>([[DEPOT_ID, "Dépôt d'Aucamville"], ...ctx.chantiers.map((c) => [c.id, c.nom] as [number, string])]);
  const agg = new Map<string, { lieu: string; article: string; propre: number; loue: number }>();
  for (const l of await stock(db)) {
    if (!lieux.has(l.lieu_id)) continue;
    const k = `${l.lieu_id}:${l.article_id}`;
    const e = agg.get(k) ?? { lieu: lieux.get(l.lieu_id)!, article: noms.get(l.article_id) ?? "?", propre: 0, loue: 0 };
    if (l.propriete === "location") e.loue += l.quantite;
    else e.propre += l.quantite;
    agg.set(k, e);
  }
  const demandes = (
    await db.prepare("SELECT c.nom AS chantier, d.texte, d.date_souhaitee AS pour_le FROM demandes d JOIN chantiers c ON c.id=d.chantier_id WHERE d.statut='en_cours'").all<any>()
  ).results;
  const locations = (
    await db
      .prepare(
        `SELECT l.id, l.loueur, c.nom AS chantier, l.fin_prevue, (SELECT GROUP_CONCAT(x.quantite || ' ' || a.nom, ', ') FROM locations_lignes x JOIN articles a ON a.id=x.article_id WHERE x.location_id=l.id) AS contenu
           FROM locations l LEFT JOIN chantiers c ON c.id=l.chantier_id WHERE l.statut='en_cours'`,
      )
      .all<any>()
  ).results;
  const p = heureParis();
  const jours = ["", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
  return appelerIA<Interpretation>(ctx.env, {
    modele: ctx.reglages.modele_principal,
    systeme: systemeInterpretation(),
    contenu: contenuInterpretation({
      texte: demande,
      aujourdhui: `${jours[p.joursem]} ${p.ymd}`,
      expediteur: { nom: ctx.user.nom, role: ctx.user.role, chantier_en_cours: ctx.enCours ? { id: ctx.enCours.id, nom: ctx.enCours.nom } : null },
      catalogue: cat.map((a: any) => ({ id: a.id, nom: a.nom, variante: a.variante, synonymes: a.synonymes, unite: a.unite })),
      chantiers: ctx.chantiers.map((c) => ({ id: c.id, code: c.code, nom: c.nom })),
      stock: [...agg.values()],
      demandes,
      locations,
    }),
    schema: SchemaInterpretation,
    maxTokens: 8000,
    effort: "low",
    detail: `message lot ${ctx.lot.id}`,
  });
}

async function articlesDe(ctx: Contexte, lignes: { article_id: number | null; libelle: string; quantite: number }[]) {
  const db = ctx.env.DB;
  const arts = (await db.prepare("SELECT id, nom, variante, synonymes, unite FROM articles WHERE actif=1 AND fusionne_dans IS NULL").all<ArticleMin>()).results;
  const ids = new Set(arts.map((a) => a.id));
  const res: { article_id: number; quantite: number; libelle: string }[] = [];
  const nouveaux: string[] = [];
  for (const l of lignes) {
    if (!(l.quantite > 0)) continue;
    let id = l.article_id && ids.has(l.article_id) ? l.article_id : trouverArticle(l.libelle, arts)?.id ?? null;
    if (!id) {
      const m = l.libelle.match(/^(.*?)\s+(\d+(?:[.,]\d+)?\s?(?:m|cm|mm)?)$/i);
      // « étais » → « Étai » : on met le nom au singulier (mot simple).
      const nom = (m ? m[1] : l.libelle).replace(/^([a-zà-ÿ-]{4,})s$/i, "$1").replace(/^([a-zà-ÿ-]{4,}eau)x$/i, "$1");
      id = await creerArticlePropose(db, { nom, variante: m ? m[2] : null }, ctx.user.id);
      nouveaux.push(l.libelle);
    }
    res.push({ article_id: id, quantite: l.quantite, libelle: l.libelle });
  }
  return { lignes: res, nouveaux };
}

async function executerIntention(ctx: Contexte, it: Interpretation, demande: string): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const { user } = ctx;
  const chantierId = it.chantier_id && ctx.chantiers.some((c) => c.id === it.chantier_id) ? it.chantier_id : ctx.enCours?.id ?? null;
  const chantier = ctx.chantiers.find((c) => c.id === chantierId) ?? null;
  switch (it.intention) {
    case "question":
    case "autre":
      if (!it.reponse) return { statut: "silence" };
      return { statut: "reponse", reponse: await publier(ctx.env, `${prenom(user)}, ${it.reponse}`) };
    case "affectation":
      if (!chantier) break;
      await affecter(db, user.id, chantier.id);
      return { statut: "affectation", reponse: await publier(ctx.env, `C'est noté ${prenom(user)}, tu es sur ${chantier.nom}.`, ctx.langue) };
    case "demarrage":
      if (!chantier) break;
      return commandeDemarrage(ctx, chantier);
    case "demande": {
      if (!chantier) break;
      const { lignes } = await articlesDe(ctx, it.lignes);
      const id = await creerDemande(
        db,
        { chantier_id: chantier.id, date_souhaitee: it.date, texte: it.lignes.map((l) => `${l.quantite} ${l.libelle}`).join(", ") || demande, lignes },
        user.id,
        "whatsapp",
      );
      const quand = it.date ? ` pour le ${new Date(it.date + "T12:00:00Z").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}` : "";
      return {
        statut: "demande",
        reponse: await publier(ctx.env, `Demande notée${quand} sur ${chantier.nom} : ${it.lignes.map((l) => `${l.quantite} ${l.libelle}`).join(", ")}. Elle est dans la liste des demandes à préparer au dépôt.`, ctx.langue),
        mouvement_id: null,
        demande_id: id,
      } as ResultatLot;
    }
    case "location": {
      if (!chantier || !it.loueur) break;
      const { lignes } = await articlesDe(ctx, it.lignes);
      if (!lignes.length) break;
      const r = await creerLocation(db, { loueur: it.loueur, contrat: it.contrat, chantier_id: chantier.id, fin_prevue: it.date, lignes }, user.id, "whatsapp");
      await db.prepare("UPDATE photos SET mouvement_id=? WHERE lot_id=?").bind(r.mouvement_id, ctx.lot.id).run();
      const fin = it.date ? ` jusqu'au ${new Date(it.date + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}` : "";
      return {
        statut: "location",
        reponse: await publier(ctx.env, `Location enregistrée chez ${it.loueur} pour ${chantier.nom}${fin} : ${lignes.map((l) => `${l.quantite} ${l.libelle}`).join(", ")}. Je la rappellerai dans le récapitulatif avant l'échéance.`, ctx.langue),
        mouvement_id: r.mouvement_id,
      };
    }
    case "restitution": {
      const locs = (
        await db.prepare("SELECT l.*, c.nom AS chantier FROM locations l LEFT JOIN chantiers c ON c.id=l.chantier_id WHERE l.statut='en_cours' ORDER BY l.id DESC").all<any>()
      ).results.filter((l) => (!it.loueur || normaliser(l.loueur).includes(normaliser(it.loueur))) && (!it.chantier_id || l.chantier_id === it.chantier_id));
      if (locs.length !== 1) {
        return { statut: "question", reponse: await publier(ctx.env, `${prenom(user)}, je ne sais pas quelle location est rendue : précise le loueur et le chantier, ou fais-le sur le site.`, ctx.langue) };
      }
      const mvt = await restituerLocation(db, locs[0].id, user.id, "whatsapp");
      return { statut: "restitution", reponse: await publier(ctx.env, `Location ${locs[0].loueur} (${locs[0].chantier}) notée comme rendue.`, ctx.langue), mouvement_id: mvt };
    }
    case "declaration": {
      const { lignes, nouveaux } = await articlesDe(ctx, it.lignes);
      if (!lignes.length) break;
      const sens = resoudreSens(
        { type: (it.type_mouvement ?? "inconnu") as any, origine_id: it.origine_id, destination_id: it.destination_id, lieu_photo: "inconnu", moment: "inconnu" },
        demande,
        ctx.chantiers,
        ctx.enCours,
        null,
      );
      if ("manque" in sens) break;
      return enregistrerDeclaration(ctx, sens, lignes, nouveaux);
    }
  }
  return {
    statut: "incompris",
    reponse: await publier(ctx.env, `${prenom(user)}, je n'ai pas compris. Tu peux préciser le chantier et le matériel ?`, ctx.langue),
  };
}

/** Déclaration écrite analysée sans IA (utilisée quand le plafond est atteint). */
async function declarationEcrite(ctx: Contexte, demande: string): Promise<ResultatLot> {
  const lignesTexte = extraireLignes(demande);
  const { lignes, nouveaux } = await articlesDe(
    ctx,
    lignesTexte.map((l) => ({ article_id: null, libelle: l.libelle, quantite: l.quantite })),
  );
  const t = normaliser(demande);
  const type = /cass/.test(t) ? "casse" : /perdu/.test(t) ? "perdu" : /\bvol/.test(t) ? "vole" : /(rentr|retour|ramen|revenu)/.test(t) ? "retour" : "depart";
  const sens = resoudreSens({ type: type as any, origine_id: null, destination_id: null, lieu_photo: "inconnu", moment: "inconnu" }, demande, ctx.chantiers, ctx.enCours, null);
  if (!lignes.length || "manque" in sens) {
    return {
      statut: "incompris",
      reponse: await publier(ctx.env, `${prenom(ctx.user)}, je n'ai pas compris. Écris par exemple « Serge, 10 étais 3 m arrivés sur Reverso ».`, ctx.langue),
    };
  }
  return enregistrerDeclaration(ctx, sens, lignes, nouveaux);
}

async function enregistrerDeclaration(
  ctx: Contexte,
  sens: { type: TypeMouvement; origine: number | null; destination: number | null },
  lignes: { article_id: number; quantite: number }[],
  nouveaux: string[],
): Promise<ResultatLot> {
  const id = await creerMouvement(ctx.env.DB, {
    type: sens.type,
    origine_id: sens.origine,
    destination_id: sens.destination,
    declarant_id: ctx.user.id,
    canal: ctx.lot.canal === "site" ? "site" : "whatsapp",
    lot_id: ctx.lot.id,
    lignes,
    motif: ["casse", "perdu", "vole"].includes(sens.type) ? ctx.texte : null,
  });
  const r = await publierMouvement(ctx, id, nouveaux);
  return r;
}

async function publierMouvement(ctx: Contexte, id: number, nouveaux: string[] = []): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const m = await db.prepare("SELECT * FROM mouvements WHERE id=?").bind(id).first<any>();
  const lignes = (await db.prepare("SELECT * FROM lignes_mouvement WHERE mouvement_id=?").bind(id).all<any>()).results;
  const nomLieu = async (x: number | null) =>
    x === null ? null : x === DEPOT_ID ? { id: DEPOT_ID, nom: "le dépôt" } : await db.prepare("SELECT id, nom FROM chantiers WHERE id=?").bind(x).first<{ id: number; nom: string }>();
  const texte = await texteDecompteMouvement(db, {
    type: m.type,
    moment: m.moment,
    origine: await nomLieu(m.origine_id),
    destination: await nomLieu(m.destination_id),
    lignes,
    nouveaux,
    aVerifier: !!m.a_verifier,
    ecart: m.ecart,
  });
  return { statut: "mouvement", reponse: await publier(ctx.env, texte, ctx.langue), mouvement_id: id };
}

/** Dernier mouvement que cette personne peut corriger (le sien d'abord, puis ceux de ses chantiers). */
async function dernierMouvement(ctx: Contexte): Promise<number | null> {
  const db = ctx.env.DB;
  const sien = await db
    .prepare("SELECT id FROM mouvements WHERE declarant_id=? AND statut IN ('enregistre','en_attente') AND date >= datetime('now','-7 days') ORDER BY id DESC LIMIT 1")
    .bind(ctx.user.id)
    .first<{ id: number }>();
  if (sien) return sien.id;
  if (ctx.user.role === "conducteur" || ctx.user.role === "admin") {
    const r = await db
      .prepare(
        `SELECT m.id FROM mouvements m LEFT JOIN chantiers o ON o.id=m.origine_id LEFT JOIN chantiers d ON d.id=m.destination_id
          WHERE m.statut IN ('enregistre','en_attente') AND m.date >= datetime('now','-7 days') AND (? = 'admin' OR o.conducteur_id=? OR d.conducteur_id=?) ORDER BY m.id DESC LIMIT 1`,
      )
      .bind(ctx.user.role, ctx.user.id, ctx.user.id)
      .first<{ id: number }>();
    return r?.id ?? null;
  }
  return null;
}

async function commandeAnnule(ctx: Contexte): Promise<ResultatLot> {
  const id = await dernierMouvement(ctx);
  if (!id || !(await peutModifierMouvement(ctx.env.DB, ctx.user, id))) {
    return { statut: "refus", reponse: await publier(ctx.env, `${prenom(ctx.user)}, je ne trouve pas de mouvement récent que tu puisses annuler.`, ctx.langue) };
  }
  const lignes = (await ctx.env.DB.prepare("SELECT l.quantite, a.nom, a.variante FROM lignes_mouvement l JOIN articles a ON a.id=l.article_id WHERE l.mouvement_id=?").bind(id).all<any>()).results;
  await annulerMouvement(ctx.env.DB, id, ctx.user.id, "« Serge, annule » sur WhatsApp", "whatsapp");
  return {
    statut: "annule",
    reponse: await publier(ctx.env, `C'est annulé : ${lignes.map((l) => `${l.quantite} ${nomArticle(l)}`).join(", ")}. Les stocks sont revenus comme avant.`, ctx.langue),
    mouvement_id: id,
  };
}

async function commandeCorrection(ctx: Contexte, nouvelle: number, libelle: string, ancienne: number): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const id = await dernierMouvement(ctx);
  if (!id || !(await peutModifierMouvement(db, ctx.user, id))) {
    return { statut: "refus", reponse: await publier(ctx.env, `${prenom(ctx.user)}, je ne trouve pas de mouvement récent que tu puisses corriger.`, ctx.langue) };
  }
  const lignes = (await db.prepare("SELECT l.*, a.nom, a.variante, a.synonymes, a.unite FROM lignes_mouvement l JOIN articles a ON a.id=l.article_id WHERE l.mouvement_id=?").bind(id).all<any>()).results;
  const cible =
    lignes.find((l) => trouverArticle(libelle, [{ id: l.article_id, nom: l.nom, variante: l.variante, synonymes: l.synonymes, unite: l.unite }]) && Math.abs(l.quantite - ancienne) < 0.0001) ??
    lignes.find((l) => trouverArticle(libelle, [{ id: l.article_id, nom: l.nom, variante: l.variante, synonymes: l.synonymes, unite: l.unite }])) ??
    (lignes.length === 1 ? lignes[0] : null);
  if (!cible) {
    return { statut: "incompris", reponse: await publier(ctx.env, `${prenom(ctx.user)}, je ne trouve pas « ${libelle} » dans le dernier mouvement.`, ctx.langue) };
  }
  await corrigerLigne(db, cible.id, nouvelle, ctx.user.id, "whatsapp");
  const m = await db.prepare("SELECT statut FROM mouvements WHERE id=?").bind(id).first<{ statut: string }>();
  if (m?.statut === "en_attente") return { statut: "corrige", reponse: await publier(ctx.env, `Corrigé : ${nouvelle} ${nomArticle(cible)}.`, ctx.langue) };
  return publierMouvement(ctx, id);
}

async function commandeRetenir(ctx: Contexte): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const d = await db
    .prepare("SELECT d.id, c.* FROM decomptes d JOIN chantiers c ON c.id=d.chantier_id WHERE d.suite='en_attente' AND (c.conducteur_id=? OR ?='admin') ORDER BY d.id DESC LIMIT 1")
    .bind(ctx.user.id, ctx.user.role)
    .first<any>();
  if (!d || !peutModifierChantier(ctx.user, d)) {
    return { statut: "refus", reponse: await publier(ctx.env, `${prenom(ctx.user)}, seul le conducteur du chantier peut faire retenir un décompte, et je n'en ai pas en attente pour toi.`, ctx.langue) };
  }
  const decId = (await db.prepare("SELECT id FROM decomptes WHERE suite='en_attente' AND chantier_id=? ORDER BY id DESC LIMIT 1").bind(d.id).first<{ id: number }>())!.id;
  const mvt = await retenirDecompte(db, decId, ctx.user.id, "whatsapp");
  return { statut: "retenu", reponse: await publier(ctx.env, `Décompte retenu : le stock de ${d.nom} est recalé.`, ctx.langue), mouvement_id: mvt, decompte_id: decId };
}

async function commandeDemarrage(ctx: Contexte, ch: Pick<Chantier, "id" | "nom">): Promise<ResultatLot> {
  const db = ctx.env.DB;
  const c = await db.prepare("SELECT * FROM chantiers WHERE id=?").bind(ch.id).first<Chantier>();
  if (!c) return { statut: "silence" };
  if (ctx.user.role === "chef") await affecter(db, ctx.user.id, c.id);
  if (!c.point_zero_fait) {
    await db.prepare("UPDATE chantiers SET point_zero_fait=1, point_zero_le=datetime('now') WHERE id=?").bind(c.id).run();
    await journaliser(db, ctx.user.id, "demarrage", `chantier:${c.id}`, null, "whatsapp");
  }
  return {
    statut: "demarrage",
    reponse: await publier(ctx.env, `Démarrage de ${c.nom} noté : le chantier part de zéro. Envoyez les photos de ce qui arrive.`, ctx.langue),
  };
}

// ---------- Page d'attente du site ----------

export async function pageLot(env: Env, lotId: number): Promise<string> {
  const l = await env.DB.prepare("SELECT * FROM lots WHERE id=?").bind(lotId).first<any>();
  if (!l) return "<p>Envoi introuvable.</p>";
  if (l.statut === "a_traiter" || l.statut === "en_cours" || (l.statut === "erreur" && l.essais < 3)) {
    return `<h1>Serge compte…</h1><p class="muet">Cela prend en général 10 à 30 secondes.</p>
<script>fetch('/lots/${lotId}/traiter',{method:'POST'}).then(()=>location.reload()).catch(()=>setTimeout(()=>location.reload(),5000))</script>`;
  }
  return `<h1>Résultat</h1><div class="carte" style="white-space:pre-line">${esc(l.resultat ?? "Traité.")}</div>
<div class="actions">${l.mouvement_id ? `<a class="btn" href="/mouvements/${l.mouvement_id}">Voir et corriger le mouvement</a>` : ""}${l.decompte_id ? `<a class="btn sec" href="/decomptes/${l.decompte_id}">Voir le décompte</a>` : ""}<a class="btn sec" href="/photo">Autre photo</a></div>
<p class="muet">Ce décompte a aussi été publié dans le groupe WhatsApp.</p>`;
}
