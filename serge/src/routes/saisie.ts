import { Hono } from "hono";
import { type AppEnv, type Ctx, exigerAdmin, exigerUser, peutEcrire } from "../app";
import { DEPOT_ID, type Chantier, type Utilisateur } from "../env";
import { affecter, articlesActifs, chantiersOuverts, nomArticle } from "../lib/donnees";
import { stockerMedia } from "../lib/media";
import {
  ajouterLigne,
  annulerMouvement,
  confirmerMouvement,
  corrigerLigne,
  creerMouvement,
  ErreurMouvement,
  LIBELLES_TYPE,
  peutModifierChantier,
  peutModifierMouvement,
  type TypeMouvement,
} from "../lib/mouvements";
import { creerDemande, creerLocation, fusionnerArticles, restituerLocation, retenirDecompte } from "../lib/operations";
import { journaliser } from "../lib/reglages";
import { esc } from "../lib/util";
import { options, UNITES } from "../pages/layout";
import { rendu } from "./site";
import { creerLotSite, pageLot, traiterLot } from "../lib/pipeline";

export const routesSaisie = new Hono<AppEnv>();

function exigerEcriture(c: Ctx): Utilisateur | Response {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  if (!peutEcrire(u)) return c.text("Accès en lecture seule.", 403);
  return u;
}

function erreur(c: Ctx, e: unknown) {
  if (e instanceof ErreurMouvement) return c.html(`<p style="font-family:sans-serif;padding:1rem">${esc(e.message)} <a href="javascript:history.back()">Retour</a></p>`, 400);
  throw e;
}

/** Script de compression des photos dans le navigateur (≈ 300 Ko, 1600 px). */
export const SCRIPT_COMPRESSION = `<script>
async function compresser(f){const img=await createImageBitmap(f);const m=1600;let w=img.width,h=img.height;if(Math.max(w,h)>m){const r=m/Math.max(w,h);w=Math.round(w*r);h=Math.round(h*r)}
const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);let q=.82,b;
do{b=await new Promise(r=>c.toBlob(r,'image/jpeg',q));q-=.1}while(b.size>320000&&q>.3);return b}
async function envoyer(form){const fd=new FormData(form);const fs=form.querySelector('input[type=file]');fd.delete(fs.name);
const btn=form.querySelector('button[type=submit]');btn.disabled=true;btn.textContent='Envoi…';
for(const f of fs.files){fd.append(fs.name,await compresser(f),f.name.replace(/\\.[^.]+$/,'')+'.jpg')}
const r=await fetch(form.action,{method:'POST',body:fd,redirect:'follow'});if(r.redirected){location.href=r.url}else{document.open();document.write(await r.text());document.close()}return false}
</script>`;

// ---------- Mouvement saisi sur le site ----------

routesSaisie.get("/mouvements/nouveau", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const type = (c.req.query("type") || "depart") as TypeMouvement;
  const lieu = Number(c.req.query("lieu")) || null;
  const [chantiers, arts] = await Promise.all([chantiersOuverts(db), articlesActifs(db)]);
  const lieux = [{ id: DEPOT_ID, nom: "Dépôt d'Aucamville" }, ...chantiers];
  const defOrig: Record<string, number | null> = { depart: DEPOT_ID, retour: lieu, transfert: lieu, casse: lieu, perdu: lieu, vole: lieu, point_zero: null, ajout_depot: null, recomptage: null };
  const defDest: Record<string, number | null> = { depart: lieu, retour: DEPOT_ID, transfert: null, point_zero: lieu, ajout_depot: DEPOT_ID, recomptage: lieu, casse: null, perdu: null, vole: null };
  const optArts = options(arts.map((a) => ({ id: a.id, nom: `${nomArticle(a)} (${UNITES[a.unite] ?? a.unite})` })), null, "Article…");
  const ligneHtml = `<div class="ligne-f l-art"><div style="flex:3 1 200px"><select name="article_id">${optArts}</select></div><div style="flex:1 1 90px"><input name="quantite" inputmode="decimal" placeholder="Qté"></div></div>`;
  return rendu(
    c,
    "Nouveau mouvement",
    "/historique",
    `<h1>Nouveau mouvement</h1>${SCRIPT_COMPRESSION}
<form class="f carte" method="post" action="/mouvements/nouveau" enctype="multipart/form-data" onsubmit="return envoyer(this)">
<div class="ligne-f"><div><label>Type</label><select name="type">${options(
      Object.entries(LIBELLES_TYPE)
        .filter(([k]) => !k.startsWith("location_"))
        .map(([k, v]) => ({ id: k, nom: v })),
      type,
    )}</select></div>
<div><label>De</label><select name="origine_id">${options(lieux, defOrig[type] ?? null, "Hors suivi")}</select></div>
<div><label>Vers</label><select name="destination_id">${options(lieux, defDest[type] ?? null, "Sortie du stock")}</select></div></div>
${type === "recomptage" ? '<p class="muet">Recomptage : indiquez l\'écart à appliquer (+3 s\'il y en a 3 de plus que prévu, −2 s\'il en manque 2).</p>' : ""}
<label>Matériel</label><div id="lignes">${ligneHtml.repeat(3)}</div>
<p><button type="button" class="sec petit" onclick="document.getElementById('lignes').insertAdjacentHTML('beforeend', ${esc(JSON.stringify(ligneHtml))})">+ une ligne</button></p>
<label>Motif / commentaire</label><input name="motif" placeholder="facultatif (obligatoire pour cassé, perdu, volé)">
<label>Photos (facultatif)</label><input type="file" name="photos" accept="image/*" multiple>
<p><button type="submit">Enregistrer</button></p></form>`,
  );
});

routesSaisie.post("/mouvements/nouveau", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const b = await c.req.parseBody({ all: true });
  const tab = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
  const type = String(b.type) as TypeMouvement;
  const origine = Number(b.origine_id) || null;
  const destination = Number(b.destination_id) || null;
  const arts = tab(b.article_id).map(Number);
  const qtes = tab(b.quantite).map((x) => Number(String(x).replace(",", ".")));
  const lignes = arts.map((a, i) => ({ article_id: a, quantite: qtes[i] })).filter((l) => l.article_id && Number.isFinite(l.quantite) && l.quantite !== 0);
  const motif = String(b.motif ?? "").trim() || null;
  // Droits : administrateur partout ; conducteur sur ses chantiers seulement.
  if (u.role !== "admin") {
    if (type === "ajout_depot") return c.text("L'ajout au dépôt est réservé aux administrateurs.", 403);
    const concernes = [origine, destination].filter((x): x is number => x !== null && x !== DEPOT_ID);
    const resp = type === "transfert" ? [origine] : concernes;
    const mes = (await db.prepare("SELECT id FROM chantiers WHERE conducteur_id=?").bind(u.id).all<{ id: number }>()).results.map((x) => x.id);
    if (!resp.length || !resp.every((x) => x !== null && mes.includes(x))) return c.text("Vous ne pouvez saisir que les mouvements de vos chantiers.", 403);
  }
  if (["casse", "perdu", "vole"].includes(type) && !motif) return erreur(c, new ErreurMouvement("Le motif est obligatoire pour du matériel cassé, perdu ou volé."));
  try {
    const id = await creerMouvement(db, { type, origine_id: origine, destination_id: destination, declarant_id: u.id, canal: "site", lignes, motif });
    for (const f of tab(b.photos)) {
      if (f instanceof File && f.size > 0) await stockerMedia(c.env, await f.arrayBuffer(), f.type || "image/jpeg", { type: "photo", mouvement_id: id });
    }
    return c.redirect(`/mouvements/${id}`);
  } catch (e) {
    return erreur(c, e);
  }
});

routesSaisie.post("/lignes/:id/corriger", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const l = await c.env.DB.prepare("SELECT mouvement_id FROM lignes_mouvement WHERE id=?").bind(Number(c.req.param("id"))).first<{ mouvement_id: number }>();
  if (!l || !(await peutModifierMouvement(c.env.DB, u, l.mouvement_id))) return c.text("Modification non autorisée.", 403);
  const b = await c.req.parseBody();
  try {
    await corrigerLigne(c.env.DB, Number(c.req.param("id")), Number(String(b.quantite).replace(",", ".")), u.id, "site");
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect(`/mouvements/${l.mouvement_id}`);
});

routesSaisie.post("/mouvements/:id/ligne", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  if (!(await peutModifierMouvement(c.env.DB, u, id))) return c.text("Modification non autorisée.", 403);
  const b = await c.req.parseBody();
  const q = Number(String(b.quantite).replace(",", "."));
  if (Number(b.article_id) && q) await ajouterLigne(c.env.DB, id, Number(b.article_id), q, u.id, "site");
  return c.redirect(`/mouvements/${id}`);
});

routesSaisie.post("/mouvements/:id/annuler", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  if (!(await peutModifierMouvement(c.env.DB, u, id))) return c.text("Modification non autorisée.", 403);
  const b = await c.req.parseBody();
  try {
    await annulerMouvement(c.env.DB, id, u.id, String(b.motif ?? "Annulé sur le site"), "site");
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect(`/mouvements/${id}`);
});

routesSaisie.post("/mouvements/:id/verifie", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  if (!(await peutModifierMouvement(c.env.DB, u, id))) return c.text("Modification non autorisée.", 403);
  await c.env.DB.prepare("UPDATE mouvements SET a_verifier=0 WHERE id=?").bind(id).run();
  await journaliser(c.env.DB, u.id, "mouvement_verifie", `mouvement:${id}`, null);
  return c.redirect(`/mouvements/${id}`);
});

routesSaisie.post("/mouvements/:id/confirmer", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  const b = await c.req.parseBody();
  try {
    await confirmerMouvement(c.env.DB, id, { type: String(b.type) as TypeMouvement, origine_id: Number(b.origine_id) || null, destination_id: Number(b.destination_id) || null }, u.id, "site");
    await c.env.DB.prepare("UPDATE questions SET statut='close' WHERE statut='ouverte' AND json_extract(contexte,'$.mouvement_id')=?").bind(id).run();
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect(`/mouvements/${id}`);
});

// ---------- Chantier : affectation des chefs ----------

routesSaisie.post("/chantiers/:id/affecter", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  const ch = await c.env.DB.prepare("SELECT * FROM chantiers WHERE id=?").bind(id).first<Chantier>();
  if (!ch || !peutModifierChantier(u, ch)) return c.text("Modification non autorisée.", 403);
  const b = await c.req.parseBody();
  if (Number(b.utilisateur_id)) {
    await affecter(c.env.DB, Number(b.utilisateur_id), id);
    await journaliser(c.env.DB, u.id, "chef_affecte", `chantier:${id}`, { utilisateur: Number(b.utilisateur_id) });
  }
  return c.redirect(`/chantiers/${id}`);
});

// ---------- Dépôt : photos de référence ----------

routesSaisie.post("/depot/references", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody({ all: true });
  const fichiers = Array.isArray(b.photos) ? b.photos : [b.photos];
  for (const f of fichiers) if (f instanceof File && f.size > 0) await stockerMedia(c.env, await f.arrayBuffer(), f.type || "image/jpeg", { type: "ref_depot" });
  return c.redirect("/depot");
});

// ---------- Catalogue ----------

async function lireFicheArticle(c: Ctx, admin: boolean) {
  const b = await c.req.parseBody();
  const num = (v: unknown) => {
    const n = Number(String(v ?? "").replace(",", "."));
    return String(v ?? "").trim() === "" || !Number.isFinite(n) ? null : n;
  };
  let photo: string | null = null;
  if (b.photo instanceof File && b.photo.size > 0) {
    photo = String((await stockerMedia(c.env, await b.photo.arrayBuffer(), b.photo.type || "image/jpeg", { type: "ref_article" })).id);
  }
  return {
    nom: String(b.nom ?? "").trim(),
    variante: String(b.variante ?? "").trim() || null,
    famille_id: Number(b.famille_id) || null,
    unite: String(b.unite ?? "piece"),
    synonymes: String(b.synonymes ?? "").trim() || null,
    etat: String(b.etat ?? "bon"),
    valeur_neuf: admin ? num(b.valeur_neuf) : undefined,
    tarif_interne: admin ? num(b.tarif_interne) : undefined,
    tarif_unite: admin ? String(b.tarif_unite ?? "jour") : undefined,
    photo,
  };
}

routesSaisie.post("/articles", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const f = await lireFicheArticle(c, u.role === "admin");
  if (!f.nom) return c.text("Nom obligatoire", 400);
  const r = await c.env.DB.prepare("INSERT INTO articles (nom, variante, famille_id, unite, synonymes, photo_ref, cree_par) VALUES (?,?,?,?,?,?,?) RETURNING id")
    .bind(f.nom, f.variante, f.famille_id, f.unite, f.synonymes, f.photo, u.id)
    .first<{ id: number }>();
  await journaliser(c.env.DB, u.id, "article_cree", `article:${r!.id}`, { nom: f.nom });
  return c.redirect(`/articles/${r!.id}`);
});

routesSaisie.post("/articles/:id{[0-9]+}", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  const a = await c.env.DB.prepare("SELECT * FROM articles WHERE id=?").bind(id).first<any>();
  if (!a) return c.text("Article introuvable", 404);
  if (u.role !== "admin" && !a.a_confirmer) return c.text("Seuls les administrateurs modifient le catalogue.", 403);
  const f = await lireFicheArticle(c, u.role === "admin");
  await c.env.DB.prepare(
    `UPDATE articles SET nom=?, variante=?, famille_id=?, unite=?, synonymes=?, etat=?, a_confirmer=0, photo_ref=COALESCE(?, photo_ref),
       valeur_neuf=COALESCE(?, CASE WHEN ? THEN NULL ELSE valeur_neuf END), tarif_interne=COALESCE(?, CASE WHEN ? THEN NULL ELSE tarif_interne END), tarif_unite=COALESCE(?, tarif_unite) WHERE id=?`,
  )
    .bind(
      f.nom || a.nom,
      f.variante,
      f.famille_id,
      f.unite,
      f.synonymes,
      f.etat,
      f.photo,
      f.valeur_neuf ?? null,
      u.role === "admin" ? 1 : 0,
      f.tarif_interne ?? null,
      u.role === "admin" ? 1 : 0,
      f.tarif_unite ?? null,
      id,
    )
    .run();
  await journaliser(c.env.DB, u.id, a.a_confirmer ? "article_confirme" : "article_modifie", `article:${id}`, { nom: f.nom, tarif: f.tarif_interne });
  return c.redirect(`/articles/${id}`);
});

routesSaisie.post("/articles/:id/fusionner", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  try {
    await fusionnerArticles(c.env.DB, Number(c.req.param("id")), Number(b.cible), u.id);
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect(`/articles/${Number(b.cible)}`);
});

routesSaisie.post("/articles/:id/recompte", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  await c.env.DB.prepare("UPDATE articles SET a_recompter = 1 - a_recompter WHERE id=?").bind(id).run();
  await journaliser(c.env.DB, u.id, "article_recompte", `article:${id}`, null);
  return c.redirect(`/articles/${id}`);
});

routesSaisie.post("/etats/:id/traite", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  await c.env.DB.prepare("UPDATE etats SET traite=1 WHERE id=?").bind(Number(c.req.param("id"))).run();
  await journaliser(c.env.DB, u.id, "etat_traite", `etat:${c.req.param("id")}`, null);
  return c.redirect("/points");
});

// ---------- Locations ----------

routesSaisie.post("/locations", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  try {
    await creerLocation(
      c.env.DB,
      {
        loueur: String(b.loueur).trim(),
        contrat: String(b.contrat ?? "").trim() || null,
        chantier_id: Number(b.chantier_id),
        debut: String(b.debut ?? "") || null,
        fin_prevue: String(b.fin_prevue ?? "") || null,
        lignes: [{ article_id: Number(b.article_id), quantite: Number(String(b.quantite).replace(",", ".")) }],
      },
      u.id,
      "site",
    );
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect("/locations");
});

routesSaisie.post("/locations/:id/restituer", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  try {
    await restituerLocation(c.env.DB, Number(c.req.param("id")), u.id, "site");
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect("/locations");
});

// ---------- Demandes ----------

routesSaisie.post("/demandes", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  await creerDemande(c.env.DB, { chantier_id: Number(b.chantier_id), date_souhaitee: String(b.date_souhaitee ?? "") || null, texte: String(b.texte).trim(), lignes: [] }, u.id, "site");
  return c.redirect("/demandes");
});

routesSaisie.post("/demandes/:id/solder", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  await c.env.DB.prepare("UPDATE demandes SET statut='soldee' WHERE id=?").bind(Number(c.req.param("id"))).run();
  await journaliser(c.env.DB, u.id, "demande_soldee", `demande:${c.req.param("id")}`, null);
  return c.redirect("/demandes");
});

// ---------- Décomptes ----------

routesSaisie.post("/decomptes/:id/retenir", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  const d = await c.env.DB.prepare("SELECT c.* FROM decomptes d JOIN chantiers c ON c.id=d.chantier_id WHERE d.id=?").bind(id).first<Chantier>();
  if (!d || !peutModifierChantier(u, d)) return c.text("Modification non autorisée.", 403);
  try {
    await retenirDecompte(c.env.DB, id, u.id, "site");
  } catch (e) {
    return erreur(c, e);
  }
  return c.redirect(`/decomptes/${id}`);
});

routesSaisie.post("/decomptes/:id/ignorer", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("id"));
  await c.env.DB.prepare("UPDATE decomptes SET suite='ignore' WHERE id=? AND suite='en_attente'").bind(id).run();
  await journaliser(c.env.DB, u.id, "decompte_ignore", `decompte:${id}`, null);
  return c.redirect(`/decomptes/${id}`);
});

// ---------- Canal de secours : bouton « Photo », même parcours que WhatsApp ----------

routesSaisie.get("/photo", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const chantiers = await chantiersOuverts(c.env.DB);
  return rendu(
    c,
    "Photo",
    "/",
    `<h1>Envoyer une photo</h1><p class="muet">Même parcours que dans WhatsApp : Serge compte, met les stocks à jour et publie le décompte dans le groupe.</p>${SCRIPT_COMPRESSION}
<form class="f carte" method="post" action="/photo" enctype="multipart/form-data" onsubmit="return envoyer(this)">
<label>Photos</label><input type="file" name="photos" accept="image/*" capture="environment" multiple required>
<label>Chantier concerné (facultatif, Serge devine sinon)</label><select name="chantier_id">${options(chantiers, null, "Laisser Serge deviner")}</select>
<label>Précision (facultatif)</label><input name="texte" placeholder="ex. : retour au dépôt, cassé, décompte Reverso…">
<p><button type="submit">Envoyer à Serge</button></p></form>`,
  );
});

routesSaisie.post("/photo", async (c) => {
  const u = exigerEcriture(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody({ all: true });
  const fichiers = (Array.isArray(b.photos) ? b.photos : [b.photos]).filter((f): f is File => f instanceof File && f.size > 0);
  if (!fichiers.length) return c.text("Aucune photo reçue", 400);
  const lot = await creerLotSite(c.env, u, fichiers, String(b.texte ?? ""), Number(b.chantier_id) || null);
  return c.redirect(`/lots/${lot}`);
});

routesSaisie.get("/lots/:id", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  return rendu(c, "Traitement", "/", await pageLot(c.env, Number(c.req.param("id"))));
});

// Le navigateur déclenche le comptage et attend la réponse (le cron reprend les lots oubliés).
routesSaisie.post("/lots/:id/traiter", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const r = await traiterLot(c.env, Number(c.req.param("id")), new URL(c.req.url).origin);
  return c.json(r);
});
