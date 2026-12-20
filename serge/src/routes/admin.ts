import { Hono } from "hono";
import { type AppEnv, exigerAdmin } from "../app";
import { jetonRobot } from "../lib/auth";
import { lireCsv, MODELE_CSV_CHANTIERS, MODELE_CSV_UTILISATEURS } from "../lib/csv";
import { depenseDuMois } from "../lib/depense";
import { affecter, chantiersOuverts, pointsATraiter, tousChantiers, utilisateurs } from "../lib/donnees";
import { scriptInstallation } from "../lib/installation";
import { ecrireReglage, journaliser, lireReglages, REGLAGES_DEFAUT } from "../lib/reglages";
import { stock } from "../lib/stock";
import { dateFr, esc, euros, nombre, normaliser, normaliserPortable } from "../lib/util";
import { options, page, ROLES, tableau } from "../pages/layout";

export const routesAdmin = new Hono<AppEnv>();

async function rendu(c: any, titre: string, corps: string) {
  const p = await pointsATraiter(c.env.DB);
  return c.html(page({ titre, user: c.get("user"), actif: "/admin", points: p.total, demo: c.env.ENVIRONNEMENT === "demo" }, corps));
}

const sousMenu = `<div class="actions">
<a class="btn sec petit" href="/admin/utilisateurs">Utilisateurs</a>
<a class="btn sec petit" href="/admin/chantiers">Chantiers</a>
<a class="btn sec petit" href="/admin/familles">Familles</a>
<a class="btn sec petit" href="/articles">Catalogue et tarifs</a>
<a class="btn sec petit" href="/admin/reglages">Réglages</a>
<a class="btn sec petit" href="/admin/depenses">Dépense</a>
<a class="btn sec petit" href="/admin/whatsapp">WhatsApp</a>
<a class="btn sec petit" href="/admin/journal">Journal</a>
</div>`;

routesAdmin.get("/admin", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const d = await depenseDuMois(c.env.DB);
  const r = await lireReglages(c.env.DB);
  const etat = r.bot_etat || "jamais connecté";
  return rendu(
    c,
    "Administration",
    `<h1>Administration</h1>${sousMenu}
<div class="grille">
<div class="carte"><h3>Dépense du mois</h3><div class="chiffre">${euros(d.total)}</div>
<p class="muet">IA ${euros(d.ia)} · serveur ${euros(d.serveur)} · ligne ${euros(d.ligne)}<br>Alerte à ${euros(d.alerte)}, coupure de l'IA à ${euros(d.plafond)}</p>
${d.iaCoupee ? `<div class="erreur">Plafond atteint : l'IA est arrêtée jusqu'au 1er du mois.</div>` : ""}</div>
<div class="carte"><h3>Serge sur WhatsApp</h3><p>État : <b>${esc(libelleEtatRobot(etat))}</b><br><span class="muet">Dernier signe de vie : ${dateFr(r.bot_vu_le, true)}</span></p>
<a class="btn petit" href="/admin/whatsapp">Rebrancher / installer</a></div>
</div>`,
  );
});

export function libelleEtatRobot(e: string): string {
  return (
    { connecte: "connecté au groupe", qr: "en attente du scan du QR code", deconnecte: "déconnecté", demarrage: "démarrage" } as Record<string, string>
  )[e] ?? e;
}

// ---------- Utilisateurs ----------

routesAdmin.get("/admin/utilisateurs", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const liste = await utilisateurs(c.env.DB);
  const chantiers = await chantiersOuverts(c.env.DB);
  const affs = (
    await c.env.DB.prepare("SELECT a.utilisateur_id, c.nom FROM affectations a JOIN chantiers c ON c.id=a.chantier_id WHERE a.jusqua IS NULL").all<any>()
  ).results;
  const aff = new Map(affs.map((a) => [a.utilisateur_id, a.nom]));
  const edit = c.req.query("id") ? liste.find((x) => x.id === Number(c.req.query("id"))) : null;
  const lignes = liste.map((x) => [
    `<a href="/admin/utilisateurs?id=${x.id}">${esc(x.nom)}</a>${x.actif ? "" : ' <span class="pastille gris">inactif</span>'}`,
    ROLES[x.role] ?? x.role,
    esc(x.email ?? ""),
    esc(x.portable ? "+" + x.portable : ""),
    esc(x.societe ?? ""),
    esc(aff.get(x.id) ?? ""),
  ]);
  const f = edit ?? ({ id: 0, nom: "", email: "", portable: "", role: "chef", societe: "ETB", langue: "fr", actif: 1 } as any);
  return rendu(
    c,
    "Utilisateurs",
    `<h1>Utilisateurs</h1>${sousMenu}
${tableau(["Nom", "Rôle", "Mail", "Portable WhatsApp", "Société", "Chantier en cours"], lignes)}
<div class="carte"><h2>${edit ? "Modifier " + esc(edit.nom) : "Ajouter une personne"}</h2>
<form class="f" method="post" action="/admin/utilisateurs">
<input type="hidden" name="id" value="${f.id}">
<div class="ligne-f"><div><label>Nom</label><input name="nom" required value="${esc(f.nom)}"></div>
<div><label>Rôle</label><select name="role">${options(Object.entries(ROLES).map(([id, nom]) => ({ id, nom })), f.role)}</select></div></div>
<div class="ligne-f"><div><label>Mail pro (connexion au site)</label><input name="email" type="email" value="${esc(f.email ?? "")}"></div>
<div><label>Portable WhatsApp</label><input name="portable" inputmode="tel" placeholder="06 12 34 56 78" value="${esc(f.portable ? "+" + f.portable : "")}"></div></div>
<div class="ligne-f"><div><label>Société</label><select name="societe">${options([{ id: "ETB", nom: "ETB" }, { id: "Hestia", nom: "Hestia" }], f.societe)}</select></div>
<div><label>Langue</label><input name="langue" value="${esc(f.langue ?? "fr")}" placeholder="fr, pt, es, ar…"></div>
<div><label>Chantier en cours (chefs)</label><select name="chantier_id">${options(chantiers, null, "— inchangé —")}</select></div></div>
<label><input type="checkbox" name="actif" value="1"${f.actif ? " checked" : ""}> Actif</label>
<p><button type="submit">Enregistrer</button> ${edit ? '<a class="btn sec" href="/admin/utilisateurs">Annuler</a>' : ""}</p>
<p class="muet">Un numéro inconnu n'enregistre rien dans Serge : chaque chef de chantier doit avoir son portable ici. Les chefs de chantier n'ont pas accès au site.</p>
</form></div>
<div class="carte"><h2>Import CSV</h2>
<p class="muet">Colonnes : nom ; role (admin, conducteur, chef ou lecture) ; email ; portable ; societe (ETB ou Hestia) ; langue (fr, es, pt…) ; chantier (code ou nom, pour le chantier en cours d'un chef, facultatif). Une personne déjà connue (même mail ou même portable) est mise à jour. <a href="/admin/utilisateurs/modele.csv">Télécharger le modèle</a></p>
<form class="f" method="post" action="/admin/utilisateurs/import" enctype="multipart/form-data"><input type="file" name="fichier" accept=".csv,text/csv" required>
<p><button type="submit">Importer</button></p></form></div>`,
  );
});

routesAdmin.post("/admin/utilisateurs", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  const id = Number(b.id) || 0;
  const champs = [
    String(b.nom ?? "").trim(),
    String(b.email ?? "").trim().toLowerCase() || null,
    normaliserPortable(String(b.portable ?? "")),
    String(b.role ?? "chef"),
    String(b.societe ?? "ETB"),
    String(b.langue ?? "fr").trim().toLowerCase() || "fr",
    b.actif ? 1 : 0,
  ];
  if (!["admin", "conducteur", "chef", "lecture"].includes(champs[3] as string)) return c.text("Rôle inconnu", 400);
  try {
    let uid = id;
    if (id) {
      await c.env.DB.prepare("UPDATE utilisateurs SET nom=?, email=?, portable=?, role=?, societe=?, langue=?, actif=? WHERE id=?").bind(...champs, id).run();
    } else {
      const r = await c.env.DB.prepare("INSERT INTO utilisateurs (nom, email, portable, role, societe, langue, actif) VALUES (?,?,?,?,?,?,?) RETURNING id")
        .bind(...champs)
        .first<{ id: number }>();
      uid = r!.id;
    }
    if (b.chantier_id) await affecter(c.env.DB, uid, Number(b.chantier_id));
    await journaliser(c.env.DB, u.id, id ? "utilisateur_modifie" : "utilisateur_cree", `utilisateur:${uid}`, { nom: champs[0], role: champs[3] });
  } catch (e) {
    return c.text("Mail ou portable déjà utilisé par une autre personne.", 400);
  }
  return c.redirect("/admin/utilisateurs");
});

routesAdmin.get("/admin/utilisateurs/modele.csv", (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  return new Response(MODELE_CSV_UTILISATEURS, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="utilisateurs-modele.csv"' } });
});

routesAdmin.post("/admin/utilisateurs/import", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  const fichier = b.fichier;
  if (!(fichier instanceof File)) return c.text("Fichier manquant", 400);
  const db = c.env.DB;
  const chantiers = await chantiersOuverts(db);
  const erreurs: string[] = [];
  let n = 0;
  for (const l of lireCsv(await fichier.text())) {
    const nom = (l.nom ?? "").trim();
    const r = normaliser(l.role ?? l.fonction ?? "chef");
    const role = /admin/.test(r) ? "admin" : /conduc/.test(r) ? "conducteur" : /lecture|bureau/.test(r) ? "lecture" : "chef";
    const email = (l.email ?? l.mail ?? "").trim().toLowerCase() || null;
    const portable = normaliserPortable(l.portable ?? l.telephone ?? l.tel ?? "");
    if (!nom) {
      erreurs.push(`Ligne sans nom : ${esc(JSON.stringify(l))}`);
      continue;
    }
    if (role === "chef" && !portable) erreurs.push(`${esc(nom)} : pas de portable, Serge ne le reconnaîtra pas sur WhatsApp`);
    if (role !== "chef" && !email) erreurs.push(`${esc(nom)} : pas de mail, il ne pourra pas se connecter au site`);
    const societe = /hestia/i.test(l.societe ?? "") ? "Hestia" : "ETB";
    const langue = (l.langue ?? "").trim().toLowerCase() || "fr";
    try {
      const ex = await db
        .prepare("SELECT id FROM utilisateurs WHERE (email IS NOT NULL AND lower(email)=?) OR (portable IS NOT NULL AND portable=?)")
        .bind(email ?? "", portable ?? "")
        .first<{ id: number }>();
      let uid: number;
      if (ex) {
        uid = ex.id;
        await db.prepare("UPDATE utilisateurs SET nom=?, email=COALESCE(?, email), portable=COALESCE(?, portable), role=?, societe=?, langue=?, actif=1 WHERE id=?")
          .bind(nom, email, portable, role, societe, langue, uid).run();
      } else {
        uid = (await db.prepare("INSERT INTO utilisateurs (nom, email, portable, role, societe, langue) VALUES (?,?,?,?,?,?) RETURNING id")
          .bind(nom, email, portable, role, societe, langue).first<{ id: number }>())!.id;
      }
      const ch = (l.chantier ?? "").trim();
      if (ch) {
        const trouve = chantiers.find((x) => x.code.toLowerCase() === ch.toLowerCase()) ?? chantiers.find((x) => normaliser(x.nom) === normaliser(ch));
        if (trouve) await affecter(db, uid, trouve.id);
        else erreurs.push(`${esc(nom)} : chantier « ${esc(ch)} » inconnu (importer les chantiers d'abord)`);
      }
      n++;
    } catch {
      erreurs.push(`${esc(nom)} : mail ou portable déjà utilisé par une autre personne`);
    }
  }
  await journaliser(db, u.id, "utilisateurs_importes", null, { n });
  return rendu(
    c,
    "Import",
    `<h1>Import des utilisateurs</h1><div class="ok">${n} personne(s) importée(s) ou mise(s) à jour.</div>${erreurs.map((e) => `<div class="alerte">${e}</div>`).join("")}<p><a class="btn" href="/admin/utilisateurs">Retour</a></p>`,
  );
});

// ---------- Chantiers ----------

routesAdmin.get("/admin/chantiers", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const liste = await tousChantiers(c.env.DB);
  const conducteurs = (await utilisateurs(c.env.DB)).filter((x) => x.role === "conducteur" || x.role === "admin");
  const noms = new Map(conducteurs.map((x) => [x.id, x.nom]));
  const edit = c.req.query("id") ? liste.find((x) => x.id === Number(c.req.query("id"))) : null;
  const f = edit ?? ({ id: 0, code: "", nom: "", adresse: "", societe: "ETB", conducteur_id: null, statut: "ouvert", type: "chantier" } as any);
  const lignes = liste.map((x) => [
    esc(x.code),
    `<a href="/chantiers/${x.id}">${esc(x.nom)}</a>`,
    esc(x.societe ?? ""),
    esc(noms.get(x.conducteur_id ?? -1) ?? ""),
    x.type === "depot" ? '<span class="pastille">dépôt</span>' : x.statut === "ouvert" ? '<span class="pastille">ouvert</span>' : '<span class="pastille gris">clos</span>',
    x.type === "depot" ? "" : `<a href="/admin/chantiers?id=${x.id}">Modifier</a>`,
  ]);
  return rendu(
    c,
    "Chantiers",
    `<h1>Chantiers</h1>${sousMenu}
${tableau(["Code PILOT", "Nom", "Société", "Conducteur", "Statut", ""], lignes)}
<div class="carte"><h2>${edit ? "Modifier " + esc(edit.nom) : "Ajouter un chantier"}</h2>
<form class="f" method="post" action="/admin/chantiers"><input type="hidden" name="id" value="${f.id}">
<div class="ligne-f"><div><label>Code PILOT</label><input name="code" required value="${esc(f.code)}"></div><div><label>Nom</label><input name="nom" required value="${esc(f.nom)}"></div></div>
<label>Adresse</label><input name="adresse" value="${esc(f.adresse ?? "")}">
<div class="ligne-f"><div><label>Société</label><select name="societe">${options([{ id: "ETB", nom: "ETB" }, { id: "Hestia", nom: "Hestia" }], f.societe)}</select></div>
<div><label>Conducteur responsable</label><select name="conducteur_id">${options(conducteurs, f.conducteur_id, "—")}</select></div>
<div><label>Statut</label><select name="statut">${options([{ id: "ouvert", nom: "Ouvert" }, { id: "clos", nom: "Clos" }], f.statut)}</select></div></div>
<p><button type="submit">Enregistrer</button></p></form></div>
<div class="carte"><h2>Import CSV depuis PILOT</h2>
<p class="muet">Colonnes : code ; nom ; adresse ; societe (ETB ou Hestia) ; conducteur (mail ou nom) ; statut (ouvert ou clos). Un code déjà connu met le chantier à jour. <a href="/admin/chantiers/modele.csv">Télécharger le modèle</a></p>
<form class="f" method="post" action="/admin/chantiers/import" enctype="multipart/form-data"><input type="file" name="fichier" accept=".csv,text/csv" required>
<p><button type="submit">Importer</button></p></form></div>`,
  );
});

routesAdmin.get("/admin/chantiers/modele.csv", (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  return new Response(MODELE_CSV_CHANTIERS, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="chantiers-modele.csv"' } });
});

export async function enregistrerChantier(
  db: D1Database,
  f: { id?: number; code: string; nom: string; adresse?: string | null; societe?: string | null; conducteur_id?: number | null; statut?: string },
  par: number,
): Promise<{ id: number; aRapatrier: number }> {
  const statut = f.statut === "clos" ? "clos" : "ouvert";
  let id = f.id ?? 0;
  const avant = id ? await db.prepare("SELECT statut FROM chantiers WHERE id=?").bind(id).first<{ statut: string }>() : null;
  if (!id) {
    const ex = await db.prepare("SELECT id, statut FROM chantiers WHERE code=?").bind(f.code).first<{ id: number; statut: string }>();
    if (ex) id = ex.id;
  }
  if (id) {
    await db
      .prepare("UPDATE chantiers SET code=?, nom=?, adresse=?, societe=?, conducteur_id=?, statut=?, date_fin=CASE WHEN ?='clos' AND statut!='clos' THEN date('now') WHEN ?='ouvert' THEN NULL ELSE date_fin END WHERE id=? AND type='chantier'")
      .bind(f.code, f.nom, f.adresse ?? null, f.societe ?? "ETB", f.conducteur_id ?? null, statut, statut, statut, id)
      .run();
  } else {
    const r = await db
      .prepare("INSERT INTO chantiers (code, nom, adresse, societe, conducteur_id, statut, date_debut) VALUES (?,?,?,?,?,?, date('now')) RETURNING id")
      .bind(f.code, f.nom, f.adresse ?? null, f.societe ?? "ETB", f.conducteur_id ?? null, statut)
      .first<{ id: number }>();
    id = r!.id;
  }
  let aRapatrier = 0;
  if (statut === "clos") {
    aRapatrier = (await stock(db, { lieu: id })).filter((l) => l.quantite > 0).length;
    // Les chefs affectés à un chantier clos n'ont plus de chantier en cours.
    await db.prepare("UPDATE affectations SET jusqua=datetime('now') WHERE chantier_id=? AND jusqua IS NULL").bind(id).run();
  }
  if (!avant || avant.statut !== statut) await journaliser(db, par, statut === "clos" ? "chantier_clos" : "chantier_enregistre", `chantier:${id}`, { code: f.code });
  return { id, aRapatrier };
}

routesAdmin.post("/admin/chantiers", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  try {
    const r = await enregistrerChantier(
      c.env.DB,
      {
        id: Number(b.id) || 0,
        code: String(b.code).trim(),
        nom: String(b.nom).trim(),
        adresse: String(b.adresse ?? "").trim() || null,
        societe: String(b.societe ?? "ETB"),
        conducteur_id: Number(b.conducteur_id) || null,
        statut: String(b.statut ?? "ouvert"),
      },
      u.id,
    );
    if (r.aRapatrier) return c.redirect(`/chantiers/${r.id}?clos=1`);
  } catch {
    return c.text("Ce code de chantier existe déjà.", 400);
  }
  return c.redirect("/admin/chantiers");
});

routesAdmin.post("/admin/chantiers/import", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  const fichier = b.fichier;
  if (!(fichier instanceof File)) return c.text("Fichier manquant", 400);
  const lignes = lireCsv(await fichier.text());
  const conducteurs = (await utilisateurs(c.env.DB)).filter((x) => x.role === "conducteur" || x.role === "admin");
  let n = 0;
  const erreurs: string[] = [];
  for (const l of lignes) {
    const code = l.code ?? l["code pilot"] ?? "";
    const nom = l.nom ?? l.chantier ?? "";
    if (!code || !nom) {
      erreurs.push(`Ligne sans code ou sans nom : ${esc(JSON.stringify(l))}`);
      continue;
    }
    const cond = (l.conducteur ?? "").toLowerCase();
    const condId = cond ? conducteurs.find((x) => (x.email ?? "").toLowerCase() === cond || x.nom.toLowerCase() === cond)?.id ?? null : null;
    if (cond && !condId) erreurs.push(`${esc(code)} : conducteur « ${esc(cond)} » inconnu (à créer dans Utilisateurs)`);
    await enregistrerChantier(
      c.env.DB,
      {
        code,
        nom,
        adresse: l.adresse || null,
        societe: /hestia/i.test(l.societe ?? "") ? "Hestia" : "ETB",
        conducteur_id: condId,
        statut: /clos|ferm|termin/i.test(l.statut ?? "") ? "clos" : "ouvert",
      },
      u.id,
    );
    n++;
  }
  return rendu(
    c,
    "Import",
    `<h1>Import des chantiers</h1><div class="ok">${n} chantier(s) importé(s) ou mis à jour.</div>${erreurs.map((e) => `<div class="alerte">${e}</div>`).join("")}<p><a class="btn" href="/admin/chantiers">Retour</a></p>`,
  );
});

// ---------- Familles ----------

routesAdmin.get("/admin/familles", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const f = (await c.env.DB.prepare("SELECT f.*, (SELECT COUNT(*) FROM articles a WHERE a.famille_id=f.id) AS n FROM familles f ORDER BY ordre").all<any>()).results;
  return rendu(
    c,
    "Familles",
    `<h1>Familles</h1>${sousMenu}
${tableau(["Ordre", "Nom", ["Articles", "n"]], f.map((x) => [String(x.ordre), esc(x.nom), String(x.n)]))}
<div class="carte"><form class="f" method="post" action="/admin/familles"><div class="ligne-f"><div><label>Nouvelle famille</label><input name="nom" required></div><div><label>Ordre d'affichage</label><input name="ordre" type="number" value="${f.length + 1}"></div></div><p><button>Ajouter</button></p></form></div>`,
  );
});

routesAdmin.post("/admin/familles", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  await c.env.DB.prepare("INSERT OR IGNORE INTO familles (nom, ordre) VALUES (?, ?)").bind(String(b.nom).trim(), Number(b.ordre) || 99).run();
  await journaliser(c.env.DB, u.id, "famille_ajoutee", null, String(b.nom));
  return c.redirect("/admin/familles");
});

// ---------- Réglages ----------

routesAdmin.get("/admin/reglages", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const r = await lireReglages(c.env.DB);
  const groupes = new Map<string, string[]>();
  for (const [cle, def] of Object.entries(REGLAGES_DEFAUT)) {
    const long = r[cle].length > 60;
    const champ = long
      ? `<textarea name="${cle}">${esc(r[cle])}</textarea>`
      : `<input name="${cle}" value="${esc(r[cle])}">`;
    const g = groupes.get(def.groupe) ?? [];
    g.push(`<label>${esc(def.libelle)}</label>${champ}`);
    groupes.set(def.groupe, g);
  }
  return rendu(
    c,
    "Réglages",
    `<h1>Réglages de Serge</h1>${sousMenu}<form class="f" method="post" action="/admin/reglages">
${[...groupes].map(([g, champs]) => `<div class="carte"><h2>${esc(g)}</h2>${champs.join("")}</div>`).join("")}
<p><button type="submit">Enregistrer les réglages</button></p></form>`,
  );
});

routesAdmin.post("/admin/reglages", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const b = await c.req.parseBody();
  for (const cle of Object.keys(REGLAGES_DEFAUT)) {
    if (typeof b[cle] === "string") await ecrireReglage(c.env.DB, cle, String(b[cle]).trim());
  }
  await journaliser(c.env.DB, u.id, "reglages_modifies", null, null);
  return c.redirect("/admin/reglages");
});

// ---------- Dépense ----------

routesAdmin.get("/admin/depenses", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const d = await depenseDuMois(c.env.DB);
  const mois = (
    await c.env.DB.prepare(
      "SELECT substr(date,1,7) AS mois, modele, COUNT(*) AS appels, SUM(jetons_entree) AS e, SUM(jetons_sortie) AS s, SUM(cout_eur) AS cout FROM depenses WHERE poste='ia' GROUP BY mois, modele ORDER BY mois DESC LIMIT 24",
    ).all<any>()
  ).results;
  return rendu(
    c,
    "Dépense",
    `<h1>Dépense</h1>${sousMenu}<div class="carte"><div class="chiffre">${euros(d.total)}</div><p class="muet">ce mois-ci, dont IA ${euros(d.ia)} · plafond ${euros(d.plafond)}</p></div>
${tableau(["Mois", "Modèle", ["Appels", "n"], ["Jetons lus", "n"], ["Jetons écrits", "n"], ["Coût", "n"]], mois.map((m) => [m.mois, esc(m.modele), String(m.appels), nombre(m.e), nombre(m.s), euros(m.cout)]))}
<p class="muet">Une limite de dépense est aussi réglée dans la console Anthropic, par sécurité.</p>`,
  );
});

// ---------- Journal ----------

routesAdmin.get("/admin/journal", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const j = (
    await c.env.DB.prepare("SELECT j.*, u.nom FROM journal j LEFT JOIN utilisateurs u ON u.id=j.utilisateur_id ORDER BY j.id DESC LIMIT 300").all<any>()
  ).results;
  return rendu(
    c,
    "Journal",
    `<h1>Journal des actions</h1>${sousMenu}${tableau(
      ["Quand", "Qui", "Canal", "Action", "Objet", "Détail"],
      j.map((x) => [dateFr(x.date, true), esc(x.nom ?? (x.canal === "systeme" ? "Serge" : "")), esc(x.canal), esc(x.action), esc(x.objet ?? ""), `<span class="muet">${esc((x.detail ?? "").slice(0, 160))}</span>`]),
    )}`,
  );
});

// ---------- WhatsApp : rebranchement par QR code ----------

routesAdmin.get("/admin/whatsapp", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const r = await lireReglages(c.env.DB);
  const jeton = await jetonRobot(c.env.DB);
  const url = new URL(c.req.url).origin;
  const etat = r.bot_etat || "jamais connecté";
  const qr = r.bot_etat === "qr" && r.bot_qr ? `<img alt="QR code WhatsApp" src="${esc(r.bot_qr)}" style="width:280px;max-width:100%;image-rendering:pixelated;background:#fff;padding:8px;border-radius:8px">` : "";
  return rendu(
    c,
    "WhatsApp",
    `<h1>Serge sur WhatsApp</h1>${sousMenu}
<div class="carte"><h2>État : ${esc(libelleEtatRobot(etat))}</h2><p class="muet">Dernier signe de vie du robot : ${dateFr(r.bot_vu_le, true)}${r.bot_groupe ? ` · groupe : ${esc(r.bot_groupe)}` : ""}</p>
${
  qr
    ? `<div class="alerte"><b>Rebrancher Serge en deux gestes :</b><br>1. Sur le téléphone de Serge, ouvrez WhatsApp › Réglages › Appareils connectés › Connecter un appareil.<br>2. Scannez ce QR code (il change toutes les 20 secondes : la page se rafraîchit seule).</div>${qr}<script>setTimeout(()=>location.reload(),8000)</script>`
    : etat === "connecte"
      ? `<div class="ok">Serge est branché. Rien à faire.</div>`
      : `<p>Le QR code s'affiche ici dès que le robot le demande. Si rien n'apparaît, vérifiez que le petit serveur est allumé.</p><script>setTimeout(()=>location.reload(),10000)</script>`
}
<form method="post" action="/admin/whatsapp/relier" class="actions"><button class="sec" type="submit">Forcer un nouveau QR code (changement d'eSIM)</button></form>
</div>
<div class="carte"><h2>Installer le serveur du robot</h2>
<p>À la création du petit serveur (Ubuntu 24.04), collez ce texte dans le champ « Cloud config » ou « User data ». Le serveur s'installe seul, se met à jour et redémarre seul.</p>
<textarea readonly style="min-height:220px;font-family:monospace;font-size:12px" onclick="this.select()">${esc(scriptInstallation(url, c.env.ENVIRONNEMENT === "demo" ? "(clé masquée en démonstration)" : jeton))}</textarea>
<p class="muet">Ce texte contient la clé du robot : ne le partagez pas.</p></div>
<div class="carte"><h2>Message d'accueil du groupe</h2><p>${esc(r.texte_accueil)}</p>
<form method="post" action="/admin/whatsapp/accueil"><button class="sec" type="submit">Faire publier ce message par Serge</button></form></div>`,
  );
});

routesAdmin.post("/admin/whatsapp/relier", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  await ecrireReglage(c.env.DB, "bot_commande", "relier");
  await journaliser(c.env.DB, u.id, "whatsapp_relier", null, null);
  return c.redirect("/admin/whatsapp");
});

routesAdmin.post("/admin/whatsapp/accueil", async (c) => {
  const u = exigerAdmin(c);
  if (u instanceof Response) return u;
  const r = await lireReglages(c.env.DB);
  await c.env.DB.prepare("INSERT INTO outbox (type, contenu) VALUES ('texte', ?)").bind(JSON.stringify({ texte: r.texte_accueil })).run();
  return c.redirect("/admin/whatsapp");
});
