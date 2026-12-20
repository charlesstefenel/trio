// Lecture d'un CSV (séparateur « ; » ou « , », guillemets acceptés), tel qu'exporté par Excel ou PILOT.

export function lireCsv(texte: string): Record<string, string>[] {
  const t = texte.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const premiere = t.split("\n")[0] ?? "";
  const sep = (premiere.match(/;/g)?.length ?? 0) >= (premiere.match(/,/g)?.length ?? 0) ? ";" : ",";
  const lignes: string[][] = [];
  let champ = "";
  let ligne: string[] = [];
  let guill = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (guill) {
      if (ch === '"' && t[i + 1] === '"') {
        champ += '"';
        i++;
      } else if (ch === '"') guill = false;
      else champ += ch;
    } else if (ch === '"') guill = true;
    else if (ch === sep) {
      ligne.push(champ);
      champ = "";
    } else if (ch === "\n") {
      ligne.push(champ);
      lignes.push(ligne);
      ligne = [];
      champ = "";
    } else champ += ch;
  }
  if (champ !== "" || ligne.length) {
    ligne.push(champ);
    lignes.push(ligne);
  }
  const nonVides = lignes.filter((l) => l.some((x) => x.trim() !== ""));
  if (nonVides.length < 1) return [];
  const entetes = nonVides[0].map((h) =>
    h
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase(),
  );
  return nonVides.slice(1).map((l) => Object.fromEntries(entetes.map((h, i) => [h, (l[i] ?? "").trim()])));
}

export function versCsv(entetes: string[], lignes: (string | number | null)[][]): string {
  const f = (v: string | number | null) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\uFEFF" + [entetes, ...lignes].map((l) => l.map(f).join(";")).join("\r\n");
}

export const MODELE_CSV_CHANTIERS = versCsv(
  ["code", "nom", "adresse", "societe", "conducteur", "statut"],
  [
    ["24-015", "Résidence Reverso", "12 rue de l'Exemple, 31000 Toulouse", "ETB", "conducteur@exemple.fr", "ouvert"],
    ["24-022", "Maison Lalande", "3 chemin Fictif, 31140 Aucamville", "Hestia", "conducteur@exemple.fr", "ouvert"],
  ],
);

export const MODELE_CSV_UTILISATEURS = versCsv(
  ["nom", "role", "email", "portable", "societe", "langue", "chantier"],
  [
    ["Thomas Exemple", "conducteur", "thomas@exemple.fr", "06 12 34 56 78", "ETB", "fr", ""],
    ["Pablo Exemple", "chef", "", "06 98 76 54 32", "ETB", "es", "24-015"],
  ],
);
