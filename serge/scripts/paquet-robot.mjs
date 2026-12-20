// Copie le code du robot dans le site (src/generated/robot.ts) : le serveur du robot
// le télécharge depuis le site pour s'installer et se mettre à jour, sans accès à GitHub.
import { readFileSync, writeFileSync } from "node:fs";
const fichiers = ["package.json", "serge-robot.mjs"];
const contenu = Object.fromEntries(fichiers.map((f) => [f, readFileSync(new URL(`../robot/${f}`, import.meta.url), "utf8")]));
writeFileSync(
  new URL("../src/generated/robot.ts", import.meta.url),
  `// Fichier généré par scripts/paquet-robot.mjs : ne pas modifier à la main.\nexport const FICHIERS_ROBOT: Record<string, string> = ${JSON.stringify(contenu, null, 0)};\n`,
);
console.log("Robot empaqueté :", fichiers.join(", "));

// Logo, icônes et manifeste (dossier public/) : embarqués dans le site, servis par src/routes/public.ts.
import { readdirSync } from "node:fs";
const publics = Object.fromEntries(
  readdirSync(new URL("../public/", import.meta.url)).map((f) => [f, readFileSync(new URL(`../public/${f}`, import.meta.url)).toString("base64")]),
);
writeFileSync(
  new URL("../src/generated/public.ts", import.meta.url),
  `// Fichier généré par scripts/paquet-robot.mjs : ne pas modifier à la main.\nexport const FICHIERS_PUBLICS: Record<string, string> = ${JSON.stringify(publics)};\n`,
);
console.log("Fichiers publics :", Object.keys(publics).join(", "));
