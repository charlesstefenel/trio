// Prépare le compte Cloudflare avant un déploiement (utilisé par le déploiement automatique) :
// crée la base D1 « serge » et le stockage R2 « serge-photos » s'ils n'existent pas,
// puis inscrit l'identifiant de la base dans wrangler.jsonc (copie de travail, rien n'est commité).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const wrangler = (...args) => execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

let bases = JSON.parse(wrangler("d1", "list", "--json"));
let base = bases.find((b) => b.name === "serge");
if (!base) {
  console.log("Création de la base D1 « serge »…");
  wrangler("d1", "create", "serge");
  bases = JSON.parse(wrangler("d1", "list", "--json"));
  base = bases.find((b) => b.name === "serge");
}
if (!base) throw new Error("Base D1 « serge » introuvable après création.");

const r2 = wrangler("r2", "bucket", "list");
if (!/name:\s+serge-photos\b/.test(r2)) {
  console.log("Création du stockage R2 « serge-photos »…");
  wrangler("r2", "bucket", "create", "serge-photos");
}

const conf = readFileSync("wrangler.jsonc", "utf8").replace(/"database_id":\s*"[^"]*"/, `"database_id": "${base.uuid}"`);
writeFileSync("wrangler.jsonc", conf);
console.log("Cloudflare prêt : base", base.uuid);
