import { Hono } from "hono";
import { type AppEnv, type Ctx, exigerUser, peutEcrire } from "../app";
import { DEPOT_ID, type Chantier, type Utilisateur } from "../env";
import { articlesActifs, chantiersOuverts, nomArticle, pointsATraiter, tousChantiers, utilisateurs } from "../lib/donnees";
import { lireMedia, verifierSignature } from "../lib/media";
import { LIBELLES_TYPE, peutModifierChantier, peutModifierMouvement, chargerMouvement } from "../lib/mouvements";
import { coutLocationInterne, stock, type LigneStock } from "../lib/stock";
import { dateFr, esc, euros, nombre } from "../lib/util";
import { creerXlsx, type Feuille } from "../lib/xlsx";
import { ETATS, options, page, tableau, UNITES } from "../pages/layout";

export const routesSite = new Hono<AppEnv>();

export async function rendu(c: Ctx, titre: string, actif: string, corps: string) {
  const p = await pointsATraiter(c.env.DB);
  return c.html(page({ titre, user: c.get("user"), actif, points: p.total, demo: c.env.ENVIRONNEMENT === "demo" }, corps));
}

type ArticleInfo = Awaited<ReturnType<typeof articlesActifs>>[number];

async function indexArticles(db: D1Database): Promise<Map<number, ArticleInfo>> {
  const tous = (await db.prepare("SELECT a.*, f.nom AS famille, COALESCE(f.ordre,99) AS famille_ordre FROM articles a LEFT JOIN familles f ON f.id=a.famille_id").all<any>()).results;
  return new Map(tous.map((a) => [a.id, a]));
}

/** Tableau de stock d'un lieu, groupé par famille, en séparant propre et loué. */
function tableauStock(lignes: LigneStock[], arts: Map<number, ArticleInfo>, depuis?: Map<number, string>): string {
  const parArticle = new Map<number, { propre: number; location: number }>();
  for (const l of lignes) {
    const e = parArticle.get(l.article_id) ?? { propre: 0, location: 0 };
    e[l.propriete] += l.quantite;
    parArticle.set(l.article_id, e);
  }
  const tri = [...parArticle.entries()].sort((a, b) => {
    const A = arts.get(a[0]);
    const B = arts.get(b[0]);
    return (A?.famille_ordre ?? 99) - (B?.famille_ordre ?? 99) || nomArticle(A ?? {}).localeCompare(nomArticle(B ?? {}));
  });
  let fam = "";
  const rows: string[][] = [];
  for (const [id, q] of tri) {
    const a = arts.get(id);
    const f = a?.famille ?? "Sans famille";
    if (f !== fam) {
      rows.push([`<b>${esc(f)}</b>`, "", "", "", depuis ? "" : ""].slice(0, depuis ? 5 : 4));
      fam = f;
    }
    const alerte = (q.propre < 0 ? ' <span class="pastille rouge">négatif · à recompter</span>' : "") + (a?.a_confirmer ? ' <span class="pastille orange">fiche à confirmer</span>' : "");
    const r = [
      `<a href="/articles/${id}">${esc(nomArticle(a ?? {}))}</a>${alerte}`,
      q.propre ? nombre(q.propre, 1) : "",
      q.location ? nombre(q.location, 1) : "",
      UNITES[a?.unite ?? "piece"] ?? "",
    ];
    if (depuis) r.push(dateFr(depuis.get(id)));
    rows.push(r);
  }
  const ent: (string | [string, "n"])[] = ["Article", ["En propre", "n"], ["Loué", "n"], "Unité"];
  if (depuis) ent.push("Depuis");
  return tableau(ent, rows, "Aucun matériel enregistré ici.");
}

// ---------- Médias ----------

routesSite.get("/media/:id", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  return lireMedia(c.env, Number(c.req.param("id")));
});

// Lien signé lu par l'IA (sans session).
routesSite.get("/m/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!(await verifierSignature(c.env, id, Number(c.req.query("e")), String(c.req.query("s") ?? "")))) return c.text("Lien expiré", 403);
  return lireMedia(c.env, id);
});

// ---------- Accueil ----------

routesSite.get("/", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const [pts, arts, chantiers, tout] = await Promise.all([pointsATraiter(db), indexArticles(db), chantiersOuverts(db), stock(db)]);
  const parLieu = new Map<number, LigneStock[]>();
  for (const l of tout) parLieu.set(l.lieu_id, [...(parLieu.get(l.lieu_id) ?? []), l]);
  const cartes: string[] = [];
  for (const ch of chantiers) {
    const lignes = (parLieu.get(ch.id) ?? []).filter((l) => l.quantite > 0);
    const resume = lignes
      .sort((a, b) => b.quantite - a.quantite)
      .slice(0, 6)
      .map((l) => `${nombre(l.quantite, 1)} ${esc(nomArticle(arts.get(l.article_id) ?? {}))}${l.propriete === "location" ? " (loué)" : ""}`)
      .join(", ");
    const cout = await coutLocationInterne(db, ch.id);
    cartes.push(`<div class="carte"><h3><a href="/chantiers/${ch.id}">${esc(ch.nom)}</a> <span class="muet">${esc(ch.code)}</span></h3>
<p>${resume || '<span class="muet">rien d\'enregistré</span>'}${lignes.length > 6 ? ` <span class="muet">et ${lignes.length - 6} autre${lignes.length - 6 > 1 ? "s" : ""}</span>` : ""}</p>
<p class="muet">${ch.point_zero_fait ? "" : '<span class="pastille orange">sans point zéro</span> '}${cout > 0 ? `Coût de location interne : <b>${euros(cout)}</b>` : ""}</p></div>`);
  }
  return rendu(
    c,
    "Accueil",
    "/",
    `<div class="actions" style="justify-content:space-between;align-items:center"><h1 style="margin:0">Matériel</h1>
<span><a class="btn sec petit" href="/export/accueil.xlsx">Export Excel</a></span></div>
${pts.total ? `<a href="/points" class="alerte" style="display:block;text-decoration:none;color:inherit"><b>${pts.total} point(s) à traiter</b> : voir la liste</a>` : `<div class="ok">Aucun point à traiter.</div>`}
<h2>Dépôt d'Aucamville</h2>${tableauStock((parLieu.get(DEPOT_ID) ?? []).filter((l) => l.quantite !== 0), arts)}
<h2>Chantiers ouverts</h2><div class="grille">${cartes.join("") || '<p class="muet">Aucun chantier ouvert. Ajoutez-les dans Administration › Chantiers.</p>'}</div>`,
  );
});

// ---------- Points à traiter ----------

routesSite.get("/points", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const p = await pointsATraiter(c.env.DB);
  const sec = (titre: string, n: number, contenu: string) => (n ? `<h2>${titre} <span class="pastille">${n}</span></h2>${contenu}` : "");
  const lienMvt = (m: any) => `<a href="/mouvements/${m.id}">${LIBELLES_TYPE[m.type as keyof typeof LIBELLES_TYPE] ?? m.type} du ${dateFr(m.date, true)}</a>`;
  const corps = [
    sec(
      "Mouvements en attente d'une précision",
      p.enAttente.length,
      tableau(["Mouvement", "Déclarant", "Pourquoi"], p.enAttente.map((m) => [lienMvt(m), esc(m.declarant ?? ""), esc(m.motif ?? "")])),
    ),
    sec(
      "Mouvements où l'IA doutait",
      p.doutes.length,
      tableau(
        ["Mouvement", "Trajet", "Déclarant", ["Confiance", "n"]],
        p.doutes.map((m) => [lienMvt(m), `${esc(m.origine ?? "hors suivi")} → ${esc(m.destination ?? "sortie")}`, esc(m.declarant ?? ""), m.confiance_min !== null ? Math.round(m.confiance_min * 100) + " %" : ""]),
      ),
    ),
    sec(
      "Écarts entre chargement et déchargement",
      p.ecarts.length,
      tableau(["Mouvement", "Vers", "Écart"], p.ecarts.map((m) => [lienMvt(m), esc(m.destination ?? ""), esc(m.ecart ?? "")])),
    ),
    sec(
      "Décomptes à trancher",
      p.decomptes.length,
      tableau(["Chantier", "Date", ""], p.decomptes.map((d) => [esc(d.chantier), dateFr(d.cree_le, true), `<a href="/decomptes/${d.id}">Voir l'écart</a>`])),
    ),
    sec(
      "Fiches à confirmer",
      p.aConfirmer.length,
      tableau(["Article proposé par l'IA", "Créé le"], p.aConfirmer.map((a) => [`<a href="/articles/${a.id}">${esc(nomArticle(a))}</a>`, dateFr(a.cree_le)])),
    ),
    sec("Articles à recompter", p.aRecompter.length, tableau(["Article"], p.aRecompter.map((a) => [`<a href="/articles/${a.id}">${esc(nomArticle(a))}</a>`]))),
    sec(
      "Matériel à réparer",
      p.aReparer.length,
      tableau(
        ["Article", "État", ["Qté", "n"], "Où", "Signalé le", ""],
        p.aReparer.map((e) => [
          `<a href="/articles/${e.article_id}">${esc(nomArticle(e))}</a>`,
          ETATS[e.etat] ?? e.etat,
          nombre(e.quantite),
          esc(e.lieu ?? ""),
          dateFr(e.date),
          peutEcrire(u) ? `<form method="post" action="/etats/${e.id}/traite"><button class="petit sec">Traité</button></form>` : "",
        ]),
      ),
    ),
    sec(
      "Demandes de matériel en cours",
      p.demandes.length,
      tableau(["Chantier", "Pour le", "Demandé par", "Quoi"], p.demandes.map((d) => [esc(d.chantier ?? ""), dateFr(d.date_souhaitee), esc(d.demandeur ?? ""), `<a href="/demandes">${esc(d.texte ?? "")}</a>`])),
    ),
    sec(
      "Matériel à rapatrier des chantiers clos",
      p.aRapatrier.length,
      p.aRapatrier
        .map((r) => `<div class="carte"><b><a href="/chantiers/${r.chantier.id}">${esc(r.chantier.nom)}</a></b> : ${r.lignes.map((l) => `${nombre(l.quantite, 1)} ${esc(l.nom)}${l.propriete === "location" ? " (loué)" : ""}`).join(", ")}</div>`)
        .join(""),
    ),
    sec(
      "Locations qui arrivent à échéance",
      p.echeances.length,
      tableau(["Loueur", "Contrat", "Chantier", "Fin prévue"], p.echeances.map((l) => [`<a href="/locations">${esc(l.loueur)}</a>`, esc(l.contrat ?? ""), esc(l.chantier ?? ""), dateFr(l.fin_prevue)])),
    ),
  ].join("");
  return rendu(c, "Points à traiter", "/points", `<h1>Points à traiter</h1>${corps || '<div class="ok">Rien à traiter. 👍</div>'}`);
});

// ---------- Dépôt ----------

routesSite.get("/depot", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const [arts, lignes, recompter] = await Promise.all([
    indexArticles(db),
    stock(db, { lieu: DEPOT_ID }),
    db.prepare("SELECT * FROM articles WHERE a_recompter=1 AND actif=1").all<any>(),
  ]);
  const boutons =
    u.role === "admin"
      ? `<div class="actions"><a class="btn petit" href="/mouvements/nouveau?type=ajout_depot">Ajout au dépôt</a><a class="btn sec petit" href="/mouvements/nouveau?type=recomptage&lieu=${DEPOT_ID}">Recomptage</a><a class="btn sec petit" href="/mouvements/nouveau?type=casse&lieu=${DEPOT_ID}">Cassé / perdu</a></div>`
      : "";
  return rendu(
    c,
    "Dépôt",
    "/depot",
    `<h1>Dépôt d'Aucamville</h1>${boutons}${tableauStock(lignes, arts)}
${recompter.results.length ? `<h2>À recompter</h2><p>${recompter.results.map((a) => `<a href="/articles/${a.id}">${esc(nomArticle(a))}</a>`).join(", ")}</p>` : ""}
<h2>Photos de référence du dépôt</h2><p class="muet">Elles servent à l'IA pour reconnaître une photo prise au dépôt.</p>${await photosRefDepot(c, u)}`,
  );
});

async function photosRefDepot(c: Ctx, u: Utilisateur): Promise<string> {
  const refs = (await c.env.DB.prepare("SELECT id FROM photos WHERE type='ref_depot' AND supprimee=0 ORDER BY id DESC LIMIT 12").all<{ id: number }>()).results;
  return `<div class="photos">${refs.map((r) => `<a href="/media/${r.id}"><img src="/media/${r.id}" alt="Référence dépôt" loading="lazy"></a>`).join("") || '<span class="muet">Aucune pour l\'instant.</span>'}</div>
${u.role === "admin" ? `<form class="f" method="post" action="/depot/references" enctype="multipart/form-data"><label>Ajouter des photos du dépôt</label><input type="file" name="photos" accept="image/*" multiple required><p><button class="sec">Envoyer</button></p></form>` : ""}`;
}

// ---------- Chantiers ----------

routesSite.get("/chantiers", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const liste = await tousChantiers(c.env.DB);
  const users = new Map((await utilisateurs(c.env.DB)).map((x) => [x.id, x.nom]));
  const lignes = liste
    .filter((x) => x.type === "chantier")
    .map((x) => [
      `<a href="/chantiers/${x.id}">${esc(x.nom)}</a>`,
      esc(x.code),
      esc(x.societe ?? ""),
      esc(users.get(x.conducteur_id ?? -1) ?? ""),
      x.statut === "ouvert" ? '<span class="pastille">ouvert</span>' : '<span class="pastille gris">clos</span>',
    ]);
  return rendu(c, "Chantiers", "/chantiers", `<h1>Chantiers</h1>${tableau(["Chantier", "Code", "Société", "Conducteur", "Statut"], lignes, "Aucun chantier. Les administrateurs les ajoutent dans Administration › Chantiers.")}`);
});

routesSite.get("/chantiers/:id", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  if (id === DEPOT_ID) return c.redirect("/depot");
  const ch = await db.prepare("SELECT * FROM chantiers WHERE id=?").bind(id).first<Chantier>();
  if (!ch) return c.text("Chantier introuvable", 404);
  const [arts, lignes, cond, chefs, photos, locs, dems, decs, tousChefs] = await Promise.all([
    indexArticles(db),
    stock(db, { lieu: id }),
    ch.conducteur_id ? db.prepare("SELECT nom FROM utilisateurs WHERE id=?").bind(ch.conducteur_id).first<{ nom: string }>() : null,
    db.prepare("SELECT u.id, u.nom, a.depuis FROM affectations a JOIN utilisateurs u ON u.id=a.utilisateur_id WHERE a.chantier_id=? AND a.jusqua IS NULL").bind(id).all<any>(),
    db
      .prepare(
        "SELECT p.id FROM photos p JOIN mouvements m ON m.id=p.mouvement_id WHERE (m.destination_id=? OR m.origine_id=?) AND p.supprimee=0 AND p.type IN ('photo','image_video') ORDER BY p.id DESC LIMIT 12",
      )
      .bind(id, id)
      .all<{ id: number }>(),
    db.prepare("SELECT * FROM locations WHERE chantier_id=? AND statut='en_cours' ORDER BY fin_prevue").bind(id).all<any>(),
    db.prepare("SELECT * FROM demandes WHERE chantier_id=? AND statut='en_cours'").bind(id).all<any>(),
    db.prepare("SELECT * FROM decomptes WHERE chantier_id=? ORDER BY id DESC LIMIT 5").bind(id).all<any>(),
    db.prepare("SELECT id, nom FROM utilisateurs WHERE role IN ('chef','conducteur') AND actif=1 ORDER BY nom").all<any>(),
  ]);
  // « Depuis quand » : date de la dernière arrivée de chaque article sur le chantier.
  const dep = (
    await db
      .prepare("SELECT l.article_id, MAX(m.date) AS d FROM lignes_mouvement l JOIN mouvements m ON m.id=l.mouvement_id WHERE m.destination_id=? AND m.statut='enregistre' GROUP BY l.article_id")
      .bind(id)
      .all<{ article_id: number; d: string }>()
  ).results;
  const depuis = new Map(dep.map((x) => [x.article_id, x.d]));
  const cout = await coutLocationInterne(db, id);
  const modif = peutModifierChantier(u, ch);
  const rapatrier = ch.statut === "clos" ? lignes.filter((l) => l.quantite > 0) : [];
  const boutons = modif
    ? `<div class="actions">
${ch.point_zero_fait ? "" : `<a class="btn petit" href="/mouvements/nouveau?type=point_zero&lieu=${id}">Point zéro</a>`}
<a class="btn petit" href="/mouvements/nouveau?type=depart&lieu=${id}">Départ</a>
<a class="btn petit" href="/mouvements/nouveau?type=transfert&lieu=${id}">Transfert</a>
<a class="btn petit" href="/mouvements/nouveau?type=retour&lieu=${id}">Retour</a>
<a class="btn sec petit" href="/mouvements/nouveau?type=casse&lieu=${id}">Cassé / perdu</a>
<a class="btn sec petit" href="/mouvements/nouveau?type=recomptage&lieu=${id}">Recomptage</a>
<a class="btn sec petit" href="/locations?chantier=${id}">Location</a></div>`
    : "";
  return rendu(
    c,
    ch.nom,
    "/chantiers",
    `<h1>${esc(ch.nom)}</h1>
<p class="muet">${esc(ch.code)} · ${esc(ch.societe ?? "")} · ${esc(ch.adresse ?? "")}<br>Conducteur : <b>${esc(cond?.nom ?? "non renseigné")}</b> ·
${ch.statut === "ouvert" ? '<span class="pastille">ouvert</span>' : '<span class="pastille gris">clos</span>'} ${ch.point_zero_fait ? `· point zéro le ${dateFr(ch.point_zero_le)}` : '<span class="pastille orange">sans point zéro</span>'}</p>
${rapatrier.length ? `<div class="erreur"><b>Chantier clos : matériel à rapatrier</b><br>${rapatrier.map((l) => `${nombre(l.quantite, 1)} ${esc(nomArticle(arts.get(l.article_id) ?? {}))}${l.propriete === "location" ? " (loué)" : ""}`).join(", ")}</div>` : ""}
${boutons}
<div class="grille"><div class="carte"><h3>Coût de location interne cumulé</h3><div class="chiffre">${euros(cout)}</div><p class="muet">D'après les tarifs internes du catalogue.</p></div>
<div class="carte"><h3>Chefs sur ce chantier</h3><p>${chefs.results.map((x) => esc(x.nom)).join(", ") || '<span class="muet">aucun</span>'}</p>
${modif ? `<form class="f" method="post" action="/chantiers/${id}/affecter"><div class="ligne-f"><select name="utilisateur_id">${options(tousChefs.results, null, "Affecter un chef…")}</select><button class="petit">Affecter</button></div></form>` : ""}</div></div>
<div class="actions" style="justify-content:space-between"><h2>Sur le chantier</h2><a class="btn sec petit" href="/export/chantier/${id}.xlsx">Export Excel</a></div>
${tableauStock(lignes, arts, depuis)}
${locs.results.length ? `<h2>Locations en cours</h2>${tableau(["Loueur", "Contrat", "Fin prévue"], locs.results.map((l) => [esc(l.loueur), esc(l.contrat ?? ""), dateFr(l.fin_prevue)]))}` : ""}
${dems.results.length ? `<h2>Demandes en cours</h2><ul>${dems.results.map((d) => `<li>${esc(d.texte)} ${d.date_souhaitee ? "pour le " + dateFr(d.date_souhaitee) : ""}</li>`).join("")}</ul>` : ""}
${decs.results.length ? `<h2>Décomptes</h2><ul>${decs.results.map((d) => `<li><a href="/decomptes/${d.id}">Décompte du ${dateFr(d.cree_le, true)}</a> (${esc(d.suite)})</li>`).join("")}</ul>` : ""}
<h2>Photos récentes</h2><div class="photos">${photos.results.map((p) => `<a href="/media/${p.id}"><img src="/media/${p.id}" loading="lazy" alt=""></a>`).join("") || '<span class="muet">Aucune.</span>'}</div>
<h2>Derniers mouvements</h2>${await tableauMouvements(db, { chantier: id, limite: 30 })}`,
  );
});

// ---------- Catalogue ----------

routesSite.get("/articles", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const arts = await articlesActifs(db);
  const tot = new Map<number, number>();
  for (const l of await stock(db)) tot.set(l.article_id, (tot.get(l.article_id) ?? 0) + l.quantite);
  const familles = (await db.prepare("SELECT id, nom FROM familles ORDER BY ordre").all<any>()).results;
  const lignes = arts.map((a) => [
    `<a href="/articles/${a.id}">${esc(nomArticle(a))}</a>${a.a_confirmer ? ' <span class="pastille orange">à confirmer</span>' : ""}${a.a_recompter ? ' <span class="pastille rouge">à recompter</span>' : ""}`,
    esc(a.famille ?? ""),
    UNITES[a.unite] ?? a.unite,
    nombre(tot.get(a.id) ?? 0, 1),
    a.tarif_interne ? `${euros(a.tarif_interne)} / ${a.tarif_unite === "semaine" ? "sem." : "jour"}` : "",
    ETATS[a.etat ?? "bon"] ?? "",
  ]);
  const ajout = peutEcrire(u)
    ? `<div class="carte"><h2>Ajouter une fiche</h2><form class="f" method="post" action="/articles" enctype="multipart/form-data">
<div class="ligne-f"><div><label>Nom</label><input name="nom" required placeholder="Étai"></div><div><label>Variante</label><input name="variante" placeholder="3 m"></div></div>
<div class="ligne-f"><div><label>Famille</label><select name="famille_id">${options(familles)}</select></div><div><label>Unité</label><select name="unite">${options(Object.entries(UNITES).map(([id, nom]) => ({ id, nom })), "piece")}</select></div></div>
<label>Synonymes du chantier (séparés par des virgules)</label><input name="synonymes" placeholder="étançon, chandelle">
<label>Photo de référence</label><input type="file" name="photo" accept="image/*">
<p><button>Ajouter</button></p></form></div>`
    : "";
  return rendu(
    c,
    "Catalogue",
    "/articles",
    `<h1>Catalogue du matériel</h1>${tableau(["Article", "Famille", "Unité", ["Total suivi", "n"], "Tarif interne", "État"], lignes, "Le catalogue est vide : il se remplit au fil des premières photos.")}${ajout}`,
  );
});

routesSite.get("/articles/:id", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  const a = await db.prepare("SELECT a.*, f.nom AS famille FROM articles a LEFT JOIN familles f ON f.id=a.famille_id WHERE a.id=?").bind(id).first<any>();
  if (!a) return c.text("Article introuvable", 404);
  if (a.fusionne_dans) return c.redirect(`/articles/${a.fusionne_dans}`);
  const [lignes, chantiers, etats, familles, autres] = await Promise.all([
    stock(db, { article: id }),
    tousChantiers(db),
    db.prepare("SELECT e.*, c.nom AS lieu FROM etats e LEFT JOIN chantiers c ON c.id=e.chantier_id WHERE article_id=? ORDER BY e.id DESC LIMIT 30").bind(id).all<any>(),
    db.prepare("SELECT id, nom FROM familles ORDER BY ordre").all<any>(),
    articlesActifs(db),
  ]);
  const noms = new Map(chantiers.map((x) => [x.id, x.nom]));
  const ou = tableau(
    ["Lieu", ["Quantité", "n"], "Propriété"],
    lignes.map((l) => [`<a href="/chantiers/${l.lieu_id}">${esc(noms.get(l.lieu_id) ?? "?")}</a>`, nombre(l.quantite, 1), l.propriete === "location" ? "loué" : "en propre"]),
    "Nulle part pour l'instant.",
  );
  const admin = u.role === "admin";
  const conf = a.a_confirmer && peutEcrire(u);
  const form =
    admin || conf
      ? `<div class="carte"><h2>${a.a_confirmer ? "Confirmer la fiche proposée par l'IA" : "Modifier la fiche"}</h2>
<form class="f" method="post" action="/articles/${id}" enctype="multipart/form-data">
<div class="ligne-f"><div><label>Nom</label><input name="nom" required value="${esc(a.nom)}"></div><div><label>Variante</label><input name="variante" value="${esc(a.variante ?? "")}"></div></div>
<div class="ligne-f"><div><label>Famille</label><select name="famille_id">${options(familles.results, a.famille_id)}</select></div>
<div><label>Unité</label><select name="unite">${options(Object.entries(UNITES).map(([k, v]) => ({ id: k, nom: v })), a.unite)}</select></div>
<div><label>État</label><select name="etat">${options(Object.entries(ETATS).map(([k, v]) => ({ id: k, nom: v })), a.etat)}</select></div></div>
<label>Synonymes du chantier</label><input name="synonymes" value="${esc(a.synonymes ?? "")}">
${
  admin
    ? `<div class="ligne-f"><div><label>Valeur à neuf (€)</label><input name="valeur_neuf" inputmode="decimal" value="${a.valeur_neuf ?? ""}"></div>
<div><label>Tarif de location interne (€)</label><input name="tarif_interne" inputmode="decimal" value="${a.tarif_interne ?? ""}"></div>
<div><label>par</label><select name="tarif_unite">${options([{ id: "jour", nom: "jour" }, { id: "semaine", nom: "semaine" }], a.tarif_unite)}</select></div></div>`
    : ""
}
<label>Nouvelle photo de référence</label><input type="file" name="photo" accept="image/*">
<p><button>${a.a_confirmer ? "Confirmer la fiche" : "Enregistrer"}</button></p></form>
${
  admin
    ? `<form class="f" method="post" action="/articles/${id}/fusionner"><label>Fusionner avec une autre fiche (doublon) : l'historique suit</label><div class="ligne-f"><select name="cible">${options(
        autres.filter((x) => x.id !== id).map((x) => ({ id: x.id, nom: nomArticle(x) })),
        null,
        "Choisir la fiche à garder…",
      )}</select><button class="sec petit">Fusionner</button></div></form>
<form method="post" action="/articles/${id}/recompte"><button class="sec petit">${a.a_recompter ? "Marquer comme recompté" : "Marquer à recompter"}</button></form>`
    : ""
}</div>`
      : "";
  return rendu(
    c,
    nomArticle(a),
    "/articles",
    `<h1>${esc(nomArticle(a))}</h1>
<div class="grille"><div class="carte">${a.photo_ref ? `<img src="/media/${esc(a.photo_ref)}" style="max-width:100%;border-radius:8px" alt="">` : '<p class="muet">Pas de photo de référence.</p>'}</div>
<div class="carte"><p>Famille : <b>${esc(a.famille ?? "—")}</b><br>Unité : ${UNITES[a.unite] ?? a.unite}<br>État : ${ETATS[a.etat ?? "bon"]}<br>
Synonymes : ${esc(a.synonymes ?? "—")}<br>Valeur à neuf : ${a.valeur_neuf ? euros(a.valeur_neuf) : "—"}<br>Tarif interne : ${a.tarif_interne ? `${euros(a.tarif_interne)} / ${a.tarif_unite}` : "—"}</p>
${a.a_confirmer ? '<span class="pastille orange">fiche créée par l\'IA, à confirmer</span>' : ""} ${a.a_recompter ? '<span class="pastille rouge">à recompter</span>' : ""}</div></div>
<h2>Où il se trouve</h2>${ou}
<h2>Historique de son état</h2>${tableau(["Date", "État", ["Qté", "n"], "Lieu"], etats.results.map((e) => [dateFr(e.date), ETATS[e.etat] ?? e.etat, nombre(e.quantite), esc(e.lieu ?? "")]))}
<h2>Mouvements</h2>${await tableauMouvements(db, { article: id, limite: 50 })}
${form}`,
  );
});

// ---------- Mouvement ----------

routesSite.get("/mouvements/:id{[0-9]+}", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  const m = await chargerMouvement(db, id);
  if (!m) return c.text("Mouvement introuvable", 404);
  const [noms, photos, decl, arts, chantiers] = await Promise.all([
    tousChantiers(db).then((l) => new Map(l.map((x) => [x.id, x.nom]))),
    db.prepare("SELECT id, type FROM photos WHERE (mouvement_id=? OR (lot_id IS NOT NULL AND lot_id=?)) AND supprimee=0 AND type IN ('photo','image_video') ORDER BY id").bind(id, m.lot_id ?? -1).all<any>(),
    m.declarant_id ? db.prepare("SELECT nom FROM utilisateurs WHERE id=?").bind(m.declarant_id).first<{ nom: string }>() : null,
    articlesActifs(db),
    chantiersOuverts(db),
  ]);
  const modif = (await peutModifierMouvement(db, u, id)) && m.statut !== "annule";
  const ia = m.ia_json ? safeJson(m.ia_json) : null;
  const lignes = m.lignes.map((l: any) => [
    `<a href="/articles/${l.article_id}">${esc(nomArticle(l))}</a>${l.propriete === "location" ? ' <span class="pastille gris">loué</span>' : ""}`,
    l.quantite_ia !== null && l.quantite_ia !== undefined ? nombre(l.quantite_ia, 1) : "—",
    modif
      ? `<form method="post" action="/lignes/${l.id}/corriger" class="ligne-f" style="gap:.3rem;flex-wrap:nowrap"><input name="quantite" inputmode="decimal" value="${l.quantite}" style="width:5.5rem;min-height:36px"><button class="petit sec">OK</button></form>`
      : nombre(l.quantite, 1),
    l.confiance !== null && l.confiance !== undefined ? Math.round(l.confiance * 100) + " %" : "",
    ETATS[l.etat] ?? "",
  ]);
  const statut =
    m.statut === "annule"
      ? `<div class="erreur">Annulé le ${dateFr(m.annule_le, true)} : ${esc(m.annule_motif ?? "")}</div>`
      : m.statut === "en_attente"
        ? `<div class="alerte">En attente d'une précision : ${esc(m.motif ?? "")}</div>`
        : m.statut === "rapproche"
          ? `<div class="ok">Photo de déchargement rapprochée du <a href="/mouvements/${m.chargement_id}">chargement</a> ; elle ne compte pas deux fois.</div>`
          : "";
  const confirmer =
    m.statut === "en_attente" && peutEcrire(u)
      ? `<div class="carte"><h3>Préciser et enregistrer</h3><form class="f" method="post" action="/mouvements/${id}/confirmer">
<div class="ligne-f"><div><label>Type</label><select name="type">${options(Object.entries(LIBELLES_TYPE).map(([k, v]) => ({ id: k, nom: v })), m.type)}</select></div>
<div><label>De</label><select name="origine_id">${options([{ id: DEPOT_ID, nom: "Dépôt" }, ...chantiers], m.origine_id, "hors suivi")}</select></div>
<div><label>Vers</label><select name="destination_id">${options([{ id: DEPOT_ID, nom: "Dépôt" }, ...chantiers], m.destination_id, "sortie du stock")}</select></div></div>
<p><button>Enregistrer le mouvement</button></p></form></div>`
      : "";
  return rendu(
    c,
    "Mouvement",
    "/historique",
    `<h1>${LIBELLES_TYPE[m.type as keyof typeof LIBELLES_TYPE] ?? m.type} du ${dateFr(m.date, true)}</h1>
<p>${esc(noms.get(m.origine_id) ?? "Hors suivi")} → ${esc(noms.get(m.destination_id) ?? "Sortie du stock")}<br>
<span class="muet">Déclaré par ${esc(decl?.nom ?? "—")} via ${esc(m.canal)}${m.modele ? ` · compté par ${esc(m.modele)}` : ""}${m.moment ? ` · photo au ${esc(m.moment)}` : ""}${m.corrige_le ? ` · corrigé le ${dateFr(m.corrige_le, true)}` : ""}</span></p>
${statut}${m.ecart ? `<div class="alerte">Écart chargement / déchargement : ${esc(m.ecart)}</div>` : ""}${m.a_verifier && m.statut === "enregistre" ? '<div class="alerte">L\'IA doutait : à vérifier.</div>' : ""}
${tableau(["Article", ["Proposé par l'IA", "n"], ["Retenu", "n"], ["Confiance", "n"], "État visible"], lignes)}
${
  modif
    ? `<form class="f" method="post" action="/mouvements/${id}/ligne"><div class="ligne-f"><div><label>Ajouter un article oublié</label><select name="article_id">${options(arts.map((a) => ({ id: a.id, nom: nomArticle(a) })), null, "Article…")}</select></div><div><label>Quantité</label><input name="quantite" inputmode="decimal"></div><div><button class="sec">Ajouter</button></div></div></form>
<div class="actions">${m.a_verifier ? `<form method="post" action="/mouvements/${id}/verifie"><button class="sec petit">Vérifié, c'est juste</button></form>` : ""}
<form method="post" action="/mouvements/${id}/annuler" onsubmit="return confirm('Annuler ce mouvement ?')"><input type="hidden" name="motif" value="Annulé sur le site"><button class="danger petit">Annuler le mouvement</button></form></div>`
    : ""
}
${confirmer}
<h2>Photos</h2><div class="photos">${photos.results.map((p) => `<a href="/media/${p.id}"><img src="/media/${p.id}" alt="" loading="lazy"></a>`).join("") || '<span class="muet">Aucune photo.</span>'}</div>
${ia ? `<details><summary>Réponse brute de l'IA</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(ia, null, 2))}</pre></details>` : ""}`,
  );
});

function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

// ---------- Historique ----------

interface FiltreHisto {
  chantier?: number;
  conducteur?: number;
  article?: number;
  du?: string;
  au?: string;
  type?: string;
  limite?: number;
}

export async function requeteMouvements(db: D1Database, f: FiltreHisto) {
  const conds: string[] = ["1=1"];
  const b: (string | number)[] = [];
  if (f.chantier) {
    conds.push("(m.origine_id=? OR m.destination_id=?)");
    b.push(f.chantier, f.chantier);
  }
  if (f.conducteur) {
    conds.push("(o.conducteur_id=? OR d.conducteur_id=?)");
    b.push(f.conducteur, f.conducteur);
  }
  if (f.article) {
    conds.push("EXISTS (SELECT 1 FROM lignes_mouvement x WHERE x.mouvement_id=m.id AND x.article_id=?)");
    b.push(f.article);
  }
  if (f.du) {
    conds.push("m.date >= ?");
    b.push(f.du);
  }
  if (f.au) {
    conds.push("m.date < date(?, '+1 day')");
    b.push(f.au);
  }
  if (f.type) {
    conds.push("m.type = ?");
    b.push(f.type);
  }
  const rows = (
    await db
      .prepare(
        `SELECT m.*, o.nom AS origine, d.nom AS destination, u.nom AS declarant,
           (SELECT GROUP_CONCAT(printf('%g', l.quantite) || ' ' || a.nom || COALESCE(' ' || a.variante, '') || CASE WHEN l.propriete='location' THEN ' (loué)' ELSE '' END, ', ')
              FROM lignes_mouvement l JOIN articles a ON a.id=l.article_id WHERE l.mouvement_id=m.id) AS contenu
           FROM mouvements m LEFT JOIN chantiers o ON o.id=m.origine_id LEFT JOIN chantiers d ON d.id=m.destination_id LEFT JOIN utilisateurs u ON u.id=m.declarant_id
          WHERE ${conds.join(" AND ")} ORDER BY m.date DESC, m.id DESC LIMIT ?`,
      )
      .bind(...b, f.limite ?? 300)
      .all<any>()
  ).results;
  return rows;
}

async function tableauMouvements(db: D1Database, f: FiltreHisto): Promise<string> {
  const rows = await requeteMouvements(db, f);
  return tableau(
    ["Date", "Type", "Trajet", "Contenu", "Par", "Statut"],
    rows.map((m) => [
      `<a href="/mouvements/${m.id}">${dateFr(m.date, true)}</a>`,
      LIBELLES_TYPE[m.type as keyof typeof LIBELLES_TYPE] ?? m.type,
      `${esc(m.origine ?? "hors suivi")} → ${esc(m.destination ?? "sortie")}`,
      esc(m.contenu ?? ""),
      `${esc(m.declarant ?? "")} <span class="muet">${m.canal === "whatsapp" ? "WhatsApp" : m.canal}</span>`,
      m.statut === "annule"
        ? '<span class="pastille gris">annulé</span>'
        : m.statut === "en_attente"
          ? '<span class="pastille orange">en attente</span>'
          : m.statut === "rapproche"
            ? '<span class="pastille gris">rapproché</span>'
            : m.a_verifier
              ? '<span class="pastille orange">à vérifier</span>'
              : '<span class="pastille">enregistré</span>',
    ]),
    "Aucun mouvement.",
  );
}

function lireFiltre(c: Ctx): FiltreHisto {
  const q = (k: string) => c.req.query(k) || undefined;
  return {
    chantier: Number(q("chantier")) || undefined,
    conducteur: Number(q("conducteur")) || undefined,
    article: Number(q("article")) || undefined,
    du: q("du"),
    au: q("au"),
    type: q("type"),
  };
}

routesSite.get("/historique", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const f = lireFiltre(c);
  const [chantiers, conducteurs, arts] = await Promise.all([tousChantiers(db), utilisateurs(db), articlesActifs(db)]);
  const qs = new URL(c.req.url).search;
  return rendu(
    c,
    "Historique",
    "/historique",
    `<h1>Historique</h1>
<form class="f carte" method="get" action="/historique"><div class="ligne-f">
<div><label>Chantier</label><select name="chantier">${options(chantiers, f.chantier, "Tous")}</select></div>
<div><label>Conducteur</label><select name="conducteur">${options(conducteurs.filter((x) => x.role === "conducteur" || x.role === "admin"), f.conducteur, "Tous")}</select></div>
<div><label>Article</label><select name="article">${options(arts.map((a) => ({ id: a.id, nom: nomArticle(a) })), f.article, "Tous")}</select></div>
<div><label>Type</label><select name="type">${options(Object.entries(LIBELLES_TYPE).map(([k, v]) => ({ id: k, nom: v })), f.type, "Tous")}</select></div>
<div><label>Du</label><input type="date" name="du" value="${esc(f.du ?? "")}"></div><div><label>Au</label><input type="date" name="au" value="${esc(f.au ?? "")}"></div>
</div><div class="actions"><button>Filtrer</button><a class="btn sec" href="/export/historique.xlsx${esc(qs)}">Export Excel</a></div></form>
${await tableauMouvements(db, { ...f, limite: 300 })}`,
  );
});

// ---------- Décompte ----------

routesSite.get("/decomptes/:id", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const d = await db.prepare("SELECT d.*, c.nom AS chantier, c.conducteur_id, c.type FROM decomptes d JOIN chantiers c ON c.id=d.chantier_id WHERE d.id=?").bind(Number(c.req.param("id"))).first<any>();
  if (!d) return c.text("Décompte introuvable", 404);
  const ecart = safeJson(d.ecart_json ?? "[]") as any[];
  const photos = (await db.prepare("SELECT id FROM photos WHERE lot_id=? AND type IN ('photo','image_video') AND supprimee=0").bind(d.lot_id ?? -1).all<any>()).results;
  const modif = peutModifierChantier(u, { conducteur_id: d.conducteur_id, type: d.type });
  return rendu(
    c,
    "Décompte",
    "/chantiers",
    `<h1>Décompte de ${esc(d.chantier)}</h1><p class="muet">${dateFr(d.cree_le, true)} · suite : ${esc(d.suite)}</p>
${tableau(
  ["Article", ["Compté", "n"], ["Dans la base", "n"], ["Écart", "n"]],
  (Array.isArray(ecart) ? ecart : []).map((e) => [esc(e.nom), e.compte_min !== e.compte_max ? `${e.compte_min} à ${e.compte_max}` : nombre(e.compte), nombre(e.base), e.ecart ? `<b>${e.ecart > 0 ? "+" : ""}${nombre(e.ecart)}</b>` : "="]),
)}
${
  modif && d.suite === "en_attente"
    ? `<div class="actions"><form method="post" action="/decomptes/${d.id}/retenir"><button>Retenir le décompte (recaler le stock)</button></form><form method="post" action="/decomptes/${d.id}/ignorer"><button class="sec">Ignorer</button></form></div>`
    : ""
}
<h2>Images</h2><div class="photos">${photos.map((p) => `<a href="/media/${p.id}"><img src="/media/${p.id}" alt="" loading="lazy"></a>`).join("")}</div>`,
  );
});

// ---------- Locations ----------

routesSite.get("/locations", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const [locs, chantiers, arts] = await Promise.all([
    db
      .prepare(
        `SELECT l.*, c.nom AS chantier, (SELECT GROUP_CONCAT(printf('%g', x.quantite) || ' ' || a.nom || COALESCE(' ' || a.variante,''), ', ') FROM locations_lignes x JOIN articles a ON a.id=x.article_id WHERE x.location_id=l.id) AS contenu
           FROM locations l LEFT JOIN chantiers c ON c.id=l.chantier_id ORDER BY l.statut='en_cours' DESC, COALESCE(l.fin_prevue,'9999'), l.id DESC LIMIT 200`,
      )
      .all<any>(),
    chantiersOuverts(db),
    articlesActifs(db),
  ]);
  const enCours = locs.results.filter((l) => l.statut === "en_cours");
  const finies = locs.results.filter((l) => l.statut !== "en_cours");
  const aujourdHui = new Date().toISOString().slice(0, 10);
  const ligne = (l: any) => [
    esc(l.loueur),
    esc(l.contrat ?? ""),
    `<a href="/chantiers/${l.chantier_id}">${esc(l.chantier ?? "")}</a>`,
    esc(l.contenu ?? ""),
    dateFr(l.debut),
    l.fin_prevue ? (l.fin_prevue < aujourdHui && l.statut === "en_cours" ? `<span class="pastille rouge">${dateFr(l.fin_prevue)}</span>` : dateFr(l.fin_prevue)) : "—",
    l.statut === "en_cours"
      ? peutEcrire(u)
        ? `<form method="post" action="/locations/${l.id}/restituer"><button class="petit sec">Restituée</button></form>`
        : ""
      : `rendue le ${dateFr(l.restitution)}`,
  ];
  const form = peutEcrire(u)
    ? `<div class="carte"><h2>Déclarer une location</h2><form class="f" method="post" action="/locations">
<div class="ligne-f"><div><label>Loueur</label><input name="loueur" required placeholder="Kiloutou"></div><div><label>N° de contrat</label><input name="contrat"></div>
<div><label>Chantier</label><select name="chantier_id" required>${options(chantiers, Number(c.req.query("chantier")) || null, "Choisir…")}</select></div></div>
<div class="ligne-f"><div><label>Article</label><select name="article_id" required>${options(arts.map((a) => ({ id: a.id, nom: nomArticle(a) })), null, "Choisir…")}</select></div><div><label>Quantité</label><input name="quantite" inputmode="decimal" required></div></div>
<div class="ligne-f"><div><label>Début</label><input type="date" name="debut" value="${aujourdHui}"></div><div><label>Fin prévue</label><input type="date" name="fin_prevue"></div></div>
<p><button>Enregistrer la location</button></p></form></div>`
    : "";
  return rendu(
    c,
    "Locations",
    "/locations",
    `<h1>Locations</h1><h2>En cours</h2>${tableau(["Loueur", "Contrat", "Chantier", "Matériel", "Début", "Fin prévue", ""], enCours.map(ligne), "Aucune location en cours.")}
${form}<h2>Restituées</h2>${tableau(["Loueur", "Contrat", "Chantier", "Matériel", "Début", "Fin prévue", "Restitution"], finies.map(ligne), "—")}`,
  );
});

// ---------- Demandes ----------

routesSite.get("/demandes", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const [dems, chantiers] = await Promise.all([
    db
      .prepare(
        `SELECT d.*, c.nom AS chantier, u.nom AS demandeur FROM demandes d LEFT JOIN chantiers c ON c.id=d.chantier_id LEFT JOIN utilisateurs u ON u.id=d.demandeur_id
          ORDER BY d.statut='en_cours' DESC, COALESCE(d.date_souhaitee, d.cree_le) LIMIT 200`,
      )
      .all<any>(),
    chantiersOuverts(db),
  ]);
  const l = (d: any) => [
    `<a href="/chantiers/${d.chantier_id}">${esc(d.chantier ?? "")}</a>`,
    esc(d.texte ?? ""),
    dateFr(d.date_souhaitee),
    esc(d.demandeur ?? ""),
    d.statut === "en_cours"
      ? peutEcrire(u)
        ? `<form method="post" action="/demandes/${d.id}/solder"><button class="petit sec">Préparée / livrée</button></form>`
        : "en cours"
      : d.mouvement_id
        ? `<a href="/mouvements/${d.mouvement_id}">${esc(d.statut)}</a>`
        : esc(d.statut),
  ];
  const form = peutEcrire(u)
    ? `<div class="carte"><h2>Nouvelle demande</h2><form class="f" method="post" action="/demandes"><div class="ligne-f">
<div><label>Chantier</label><select name="chantier_id" required>${options(chantiers, null, "Choisir…")}</select></div><div><label>Pour le</label><input type="date" name="date_souhaitee"></div></div>
<label>Matériel demandé</label><input name="texte" required placeholder="20 étais 3 m, 6 banches 2,70"><p><button>Enregistrer</button></p></form></div>`
    : "";
  return rendu(
    c,
    "Demandes",
    "/demandes",
    `<h1>Demandes de matériel</h1><p class="muet">À préparer au dépôt. Une demande est soldée quand la photo de déchargement correspondante arrive.</p>
${tableau(["Chantier", "Matériel", "Pour le", "Demandé par", "Statut"], dems.results.filter((d) => d.statut === "en_cours").map(l), "Aucune demande en cours.")}
${form}<h2>Soldées</h2>${tableau(["Chantier", "Matériel", "Pour le", "Demandé par", "Statut"], dems.results.filter((d) => d.statut !== "en_cours").slice(0, 50).map(l), "—")}`,
  );
});

// ---------- Exports Excel ----------

function reponseXlsx(feuilles: Feuille[], nom: string): Response {
  return new Response(creerXlsx(feuilles), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${nom}"`,
    },
  });
}

async function feuilleStock(db: D1Database, nomFeuille: string, lieu?: number): Promise<Feuille> {
  const [arts, chantiers, lignes] = await Promise.all([indexArticles(db), tousChantiers(db), stock(db, lieu ? { lieu } : {})]);
  const noms = new Map(chantiers.map((x) => [x.id, x.nom]));
  return {
    nom: nomFeuille,
    lignes: [
      ["Lieu", "Famille", "Article", "Propriété", "Quantité", "Unité"],
      ...lignes
        .sort((a, b) => (noms.get(a.lieu_id) ?? "").localeCompare(noms.get(b.lieu_id) ?? "") || a.article_id - b.article_id)
        .map((l) => {
          const a = arts.get(l.article_id);
          return [noms.get(l.lieu_id) ?? "?", a?.famille ?? "", nomArticle(a ?? {}), l.propriete === "location" ? "loué" : "en propre", l.quantite, UNITES[a?.unite ?? "piece"]];
        }),
    ],
  };
}

function feuilleMouvements(rows: any[]): Feuille {
  return {
    nom: "Mouvements",
    lignes: [
      ["Date", "Type", "De", "Vers", "Contenu", "Déclarant", "Canal", "Statut"],
      ...rows.map((m) => [m.date, LIBELLES_TYPE[m.type as keyof typeof LIBELLES_TYPE] ?? m.type, m.origine ?? "hors suivi", m.destination ?? "sortie", m.contenu ?? "", m.declarant ?? "", m.canal, m.statut]),
    ],
  };
}

routesSite.get("/export/accueil.xlsx", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const db = c.env.DB;
  const chantiers = await chantiersOuverts(db);
  const couts: Feuille = { nom: "Coût location interne", lignes: [["Chantier", "Code", "Coût cumulé (€)"]] };
  for (const ch of chantiers) couts.lignes.push([ch.nom, ch.code, await coutLocationInterne(db, ch.id)]);
  return reponseXlsx([await feuilleStock(db, "Stock par lieu"), couts], `serge-stock-${new Date().toISOString().slice(0, 10)}.xlsx`);
});

routesSite.get("/export/historique.xlsx", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const rows = await requeteMouvements(c.env.DB, { ...lireFiltre(c), limite: 5000 });
  return reponseXlsx([feuilleMouvements(rows)], `serge-historique-${new Date().toISOString().slice(0, 10)}.xlsx`);
});

routesSite.get("/export/chantier/:fichier", async (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  const id = Number(c.req.param("fichier").replace(/\.xlsx$/, ""));
  const ch = await c.env.DB.prepare("SELECT * FROM chantiers WHERE id=?").bind(id).first<Chantier>();
  if (!ch) return c.text("Chantier introuvable", 404);
  const rows = await requeteMouvements(c.env.DB, { chantier: id, limite: 5000 });
  const cout: Feuille = { nom: "Coût", lignes: [["Chantier", "Coût de location interne cumulé (€)"], [ch.nom, await coutLocationInterne(c.env.DB, id)]] };
  return reponseXlsx([await feuilleStock(c.env.DB, "Stock", id), feuilleMouvements(rows), cout], `serge-${ch.code}.xlsx`.replace(/[^\w.-]/g, "_"));
});
