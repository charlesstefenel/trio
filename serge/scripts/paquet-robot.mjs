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
