import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { article, baseNeuve, chantier, E, utilisateur } from "./aide";

const SITE = "https://serge.test";

async function req(chemin: string, o: RequestInit & { cookie?: string } = {}) {
  const h = new Headers(o.headers);
  if (o.cookie) h.set("cookie", o.cookie);
  return (exports as any).default.fetch(new Request(SITE + chemin, { ...o, headers: h, redirect: "manual" }));
}

async function connexion(email: string): Promise<string> {
  const r1 = await req("/connexion", { method: "POST", body: new URLSearchParams({ email }) });
  const html = await r1.text();
  const code = html.match(/le code est <b>(\d{6})<\/b>/)?.[1];
  expect(code, "code affiché en mode test").toBeTruthy();
  const r2 = await req("/connexion/code", { method: "POST", body: new URLSearchParams({ email, code: code! }) });
  expect(r2.status).toBe(302);
  return r2.headers.get("set-cookie")!.split(";")[0];
}

describe("site", () => {
  beforeEach(baseNeuve);

  it("redirige vers la connexion sans session", async () => {
    const r = await req("/");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toContain("/connexion");
  });

  it("l'administrateur de départ (ADMIN_EMAILS) se connecte par code mail et voit tout", async () => {
    const c = await connexion("admin@exemple.fr");
    for (const p of ["/", "/points", "/depot", "/chantiers", "/articles", "/historique", "/locations", "/demandes", "/admin", "/admin/utilisateurs", "/admin/chantiers", "/admin/reglages", "/admin/whatsapp", "/admin/depenses", "/admin/journal", "/admin/familles", "/photo", "/mouvements/nouveau?type=depart"]) {
      const r = await req(p, { cookie: c });
      expect(r.status, p).toBe(200);
      const t = await r.text();
      expect(t, p).toContain("Serge");
    }
  });

  it("un mauvais code est refusé, un chef de chantier n'a pas accès au site", async () => {
    await utilisateur("Pablo Esteve", "chef", "0611111111", "pablo@exemple.fr");
    const r = await req("/connexion", { method: "POST", body: new URLSearchParams({ email: "pablo@exemple.fr" }) });
    expect(await r.text()).not.toContain("le code est");
    await req("/connexion", { method: "POST", body: new URLSearchParams({ email: "admin@exemple.fr" }) });
    const r2 = await req("/connexion/code", { method: "POST", body: new URLSearchParams({ email: "admin@exemple.fr", code: "000000" }) });
    expect(r2.status).toBe(401);
  });

  it("import CSV des chantiers depuis PILOT", async () => {
    const c = await connexion("admin@exemple.fr");
    await utilisateur("Thomas", "conducteur", null as any, "thomas@exemple.fr");
    const csv = "code;nom;adresse;societe;conducteur;statut\n24-015;Résidence Reverso;Toulouse;ETB;thomas@exemple.fr;ouvert\n24-022;Maison Lalande;Aucamville;Hestia;Thomas;ouvert\n";
    const fd = new FormData();
    fd.append("fichier", new File([csv], "chantiers.csv", { type: "text/csv" }));
    const r = await req("/admin/chantiers/import", { method: "POST", body: fd, cookie: c });
    expect(await r.text()).toContain("2 chantier(s) importé(s)");
    const rows = (await E.DB.prepare("SELECT code, societe, conducteur_id FROM chantiers WHERE type='chantier' ORDER BY code").all<any>()).results;
    expect(rows.map((x) => x.societe)).toEqual(["ETB", "Hestia"]);
    expect(rows.every((x) => x.conducteur_id)).toBe(true);
  });

  it("un conducteur ne modifie que ses chantiers", async () => {
    const anthony = await utilisateur("Anthony", "conducteur", null as any, "anthony@exemple.fr");
    const thomas = await utilisateur("Thomas", "conducteur", null as any, "thomas@exemple.fr");
    const a = await chantier("A1", "Chantier Anthony", anthony);
    const t = await chantier("T1", "Chantier Thomas", thomas);
    const etai = await article("Étai", "3 m");
    const c = await connexion("anthony@exemple.fr");
    const ok = await req("/mouvements/nouveau", { method: "POST", cookie: c, body: new URLSearchParams({ type: "depart", origine_id: "1", destination_id: String(a), article_id: String(etai), quantite: "5" }) });
    expect(ok.status).toBe(302);
    const ko = await req("/mouvements/nouveau", { method: "POST", cookie: c, body: new URLSearchParams({ type: "depart", origine_id: "1", destination_id: String(t), article_id: String(etai), quantite: "5" }) });
    expect(ko.status).toBe(403);
  });

  it("clôture d'un chantier : liste du matériel à rapatrier", async () => {
    const c = await connexion("admin@exemple.fr");
    const ch = await chantier("R1", "Reverso");
    const etai = await article("Étai", "3 m");
    await req("/mouvements/nouveau", { method: "POST", cookie: c, body: new URLSearchParams({ type: "point_zero", destination_id: String(ch), article_id: String(etai), quantite: "12" }) });
    const r = await req("/admin/chantiers", { method: "POST", cookie: c, body: new URLSearchParams({ id: String(ch), code: "R1", nom: "Reverso", statut: "clos" }) });
    expect(r.headers.get("location")).toContain(`/chantiers/${ch}`);
    const page = await (await req(`/chantiers/${ch}`, { cookie: c })).text();
    expect(page).toContain("matériel à rapatrier");
    expect(page).toContain("12 Étai 3 m");
    const pts = await (await req("/points", { cookie: c })).text();
    expect(pts).toContain("Matériel à rapatrier des chantiers clos");
  });

  it("export Excel (.xlsx) de l'accueil, de l'historique et d'un chantier", async () => {
    const c = await connexion("admin@exemple.fr");
    const ch = await chantier("R1", "Reverso");
    for (const p of ["/export/accueil.xlsx", "/export/historique.xlsx", `/export/chantier/${ch}.xlsx`]) {
      const r = await req(p, { cookie: c });
      expect(r.status, p).toBe(200);
      expect(r.headers.get("content-type")).toContain("spreadsheetml");
      const b = new Uint8Array(await r.arrayBuffer());
      expect(b[0]).toBe(0x50); // « PK » : archive zip
      expect(b[1]).toBe(0x4b);
    }
  });

  it("logo, icônes et manifeste sont servis sans connexion", async () => {
    for (const [f, type] of [["/favicon.ico", "image/x-icon"], ["/logo.png", "image/png"], ["/apple-touch-icon.png", "image/png"], ["/manifest.webmanifest", "application/manifest+json"]]) {
      const r = await req(f);
      expect(r.status, f).toBe(200);
      expect(r.headers.get("content-type")).toBe(type);
      expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(100);
    }
    expect(await (await req("/connexion")).text()).toContain('src="/logo.png"');
  });

  it("l'API du robot exige la clé du robot", async () => {
    const r = await req("/api/bot/outbox");
    expect(r.status).toBe(401);
    const jeton = (await E.DB.prepare("SELECT valeur FROM reglages WHERE cle='jeton_robot'").first<any>())?.valeur;
    expect(jeton).toBeTruthy();
    const r2 = await req("/api/bot/outbox", { headers: { authorization: `Bearer ${jeton}` } });
    expect(r2.status).toBe(200);
  });
});

describe("import des utilisateurs", () => {
  beforeEach(baseNeuve);
  it("crée et met à jour par mail ou portable, affecte les chefs", async () => {
    const c = await connexion("admin@exemple.fr");
    const ch = await chantier("24-015", "Résidence Reverso");
    const envoyer = async (csv: string) => {
      const fd = new FormData();
      fd.append("fichier", new File([csv], "u.csv", { type: "text/csv" }));
      return (await req("/admin/utilisateurs/import", { method: "POST", body: fd, cookie: c })).text();
    };
    const t = await envoyer("Nom;Rôle;Email;Portable;Société;Langue;Chantier\nThomas Martin;Conducteur de travaux;thomas@exemple.fr;06 12 34 56 78;ETB;fr;\nPablo Esteve;chef de chantier;;+34 612 345 678;Hestia;es;24-015\nSans Numéro;chef;;;;;\n");
    expect(t).toContain("3 personne(s)");
    expect(t).toContain("Sans Numéro : pas de portable");
    const p = await E.DB.prepare("SELECT * FROM utilisateurs WHERE nom='Pablo Esteve'").first<any>();
    expect(p.portable).toBe("34612345678");
    expect(p.role).toBe("chef");
    expect(p.societe).toBe("Hestia");
    const a = await E.DB.prepare("SELECT chantier_id FROM affectations WHERE utilisateur_id=? AND jusqua IS NULL").bind(p.id).first<any>();
    expect(a.chantier_id).toBe(ch);
    await envoyer("nom;role;email;portable\nThomas M.;conducteur;THOMAS@exemple.fr;\n");
    const th = (await E.DB.prepare("SELECT nom, portable FROM utilisateurs WHERE email='thomas@exemple.fr'").all<any>()).results;
    expect(th).toEqual([{ nom: "Thomas M.", portable: "33612345678" }]);
  });
});
