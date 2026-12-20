import { beforeEach, describe, expect, it } from "vitest";
import { executerTachesPlanifiees } from "../src/lib/cron";
import { mailDuLundi } from "../src/lib/recap";
import { stockerMedia } from "../src/lib/media";
import { extraireLignes, trouverChantier } from "../src/lib/catalogue";
import { baseNeuve, chantier, E } from "./aide";

describe("tâches planifiées", () => {
  beforeEach(baseNeuve);

  it("lundi 7 h : mail à l'administrateur ; lundi 14 h : récapitulatif dans le groupe (une seule fois)", async () => {
    await chantier("24-015", "Résidence Reverso");
    // Lundi 21 décembre 2026, 7 h 05 à Paris = 6 h 05 UTC.
    expect(await executerTachesPlanifiees(E, new Date("2026-12-21T06:05:00Z"), "https://serge.test")).toContain("mail_lundi");
    expect(await executerTachesPlanifiees(E, new Date("2026-12-21T06:20:00Z"), "https://serge.test")).not.toContain("mail_lundi");
    expect((await E.DB.prepare("SELECT COUNT(*) AS n FROM outbox").first<any>()).n).toBe(0);
    const t = await executerTachesPlanifiees(E, new Date("2026-12-21T13:05:00Z"), "https://serge.test");
    expect(t).toContain("recap");
    const o = await E.DB.prepare("SELECT contenu FROM outbox").first<any>();
    expect(JSON.parse(o.contenu).texte).toContain("Récapitulatif matériel");
    expect(await executerTachesPlanifiees(E, new Date("2026-12-21T13:20:00Z"))).not.toContain("recap");
    // Pas de message le soir ni les autres jours.
    expect(await executerTachesPlanifiees(E, new Date("2026-12-22T19:00:00Z"))).not.toContain("recap");
  });

  it("le mail du lundi liste les points à traiter et la dépense", async () => {
    const m = await mailDuLundi(E, "https://serge.test");
    expect(m.sujet).toContain("Serge");
    expect(m.html).toMatch(/dépense/i);
  });

  it("sauvegarde du dimanche dans R2, 12 semaines gardées", async () => {
    for (let i = 0; i < 13; i++) await E.R2.put(`sauvegardes/2026-0${1 + Math.floor(i / 4)}-1${i % 4}/chantiers.json`, "[]");
    const t = await executerTachesPlanifiees(E, new Date("2026-12-27T01:30:00Z"));
    expect(t).toContain("sauvegarde");
    const l = await E.R2.list({ prefix: "sauvegardes/", delimiter: "/" });
    expect(l.delimitedPrefixes.length).toBe(12);
    expect(l.delimitedPrefixes).toContain("sauvegardes/2026-12-27/");
    expect(await E.R2.get("sauvegardes/2026-12-27/mouvements.json")).not.toBeNull();
  });

  it("ménage de 3 h : vidéos de plus de 30 jours supprimées, photos gardées", async () => {
    const v = (await stockerMedia(E, new Uint8Array([1, 2, 3]), "video/mp4", { type: "video" })).id;
    const p = (await stockerMedia(E, new Uint8Array([4, 5, 6]), "image/jpeg", { type: "photo" })).id;
    await E.DB.prepare("UPDATE photos SET suppression_prevue=datetime('now','-1 day') WHERE id=?").bind(v).run();
    const t = await executerTachesPlanifiees(E, new Date("2026-12-22T02:10:00Z"));
    expect(t).toContain("menage");
    const rows = (await E.DB.prepare("SELECT id, supprimee FROM photos ORDER BY id").all<any>()).results;
    expect(rows).toEqual([
      { id: v, supprimee: 1 },
      { id: p, supprimee: 0 },
    ]);
    const prevue = await E.DB.prepare("SELECT suppression_prevue FROM photos WHERE id=?").bind(p).first<any>();
    expect(prevue.suppression_prevue > "2027-12").toBe(true);
  });

  it("robot muet depuis plus de 30 minutes : alerte une seule fois", async () => {
    await E.DB.prepare("INSERT OR REPLACE INTO reglages (cle, valeur) VALUES ('bot_vu_le', '2026-12-22 09:00:00')").run();
    expect(await executerTachesPlanifiees(E, new Date("2026-12-22T09:45:00Z"), "https://serge.test")).toContain("alerte_robot");
    expect(await executerTachesPlanifiees(E, new Date("2026-12-22T10:00:00Z"), "https://serge.test")).not.toContain("alerte_robot");
  });
});

describe("lecture des messages écrits", () => {
  it("extrait quantités et matériel", () => {
    expect(extraireLignes("Serge, 10 étais 3 m arrivés sur Reverso")).toEqual([{ quantite: 10, libelle: "étais 3 m" }]);
    expect(extraireLignes("il y a 12 banches 2,70 m et 3 serre-joints")).toEqual([
      { quantite: 12, libelle: "banches 2.70 m" },
      { quantite: 3, libelle: "serre-joints" },
    ]);
    expect(extraireLignes("rendez-vous à 8 heures")).toEqual([]);
  });
  it("reconnaît un chantier par un mot de son nom ou son code", () => {
    const ch = [
      { id: 2, nom: "Résidence Reverso", code: "24-015" },
      { id: 3, nom: "Maison Lalande", code: "24-022" },
    ];
    expect(trouverChantier("pour reverso", ch)?.id).toBe(2);
    expect(trouverChantier("Lalande", ch)?.id).toBe(3);
    expect(trouverChantier("24-022", ch)?.id).toBe(3);
  });
});
