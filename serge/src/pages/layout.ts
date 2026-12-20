import type { Utilisateur } from "../env";
import { esc } from "../lib/util";

// Gabarit commun : site sobre, pensé d'abord pour le téléphone, aux couleurs d'ETB.

const CSS = `
:root{--vert:#068072;--vert-f:#04594f;--vert-c:#e3f2f0;--encre:#1f2a2e;--gris:#6b7478;--ligne:#dde3e5;--fond:#f6f8f8;--rouge:#b3261e;--orange:#b86e00}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;font-size:16px;line-height:1.45;color:var(--encre);background:var(--fond)}
h1,h2,h3{font-family:Archivo,Inter,sans-serif;line-height:1.2;margin:.2em 0 .5em}
h1{font-size:1.5rem}h2{font-size:1.2rem;margin-top:1.4em}h3{font-size:1.05rem}
a{color:var(--vert-f)}
header.barre{background:var(--vert);color:#fff;position:sticky;top:0;z-index:10}
header.barre .in{display:flex;align-items:center;gap:.6rem;padding:.55rem .9rem;max-width:1100px;margin:auto}
header.barre a{color:#fff;text-decoration:none}
header.barre .logo{display:block;background:#fff;border-radius:8px;padding:3px 9px;line-height:0}
header.barre .logo img{height:34px;width:auto;display:block}
header.barre .sous-titre{color:#d4ece8;font-size:.9rem}
@media (max-width:480px){header.barre .sous-titre{display:none}}
.logo-connexion{display:block;width:min(340px,85%);height:auto;margin:.5rem auto 1.2rem}
header.barre .esp{flex:1}
header.barre .pts{background:#fff;color:var(--vert-f);border-radius:999px;padding:.1rem .6rem;font-weight:700;font-size:.9rem}
nav.menu{background:#fff;border-bottom:1px solid var(--ligne);overflow-x:auto;white-space:nowrap}
nav.menu .in{max-width:1100px;margin:auto;padding:0 .5rem}
nav.menu a{display:inline-block;padding:.6rem .7rem;text-decoration:none;color:var(--encre);font-size:.95rem;border-bottom:3px solid transparent}
nav.menu a.actif{border-color:var(--vert);font-weight:600}
main{max-width:1100px;margin:auto;padding:1rem .9rem 5rem}
.carte{background:#fff;border:1px solid var(--ligne);border-radius:10px;padding:.9rem 1rem;margin:.7rem 0}
.grille{display:grid;gap:.7rem;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{text-align:left;padding:.45rem .5rem;border-bottom:1px solid var(--ligne);vertical-align:top}
th{font-size:.8rem;text-transform:uppercase;letter-spacing:.03em;color:var(--gris);font-weight:600}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.tab{overflow-x:auto;border:1px solid var(--ligne);border-radius:10px}
.tab table{border:0}
.muet{color:var(--gris);font-size:.9rem}
.pastille{display:inline-block;padding:.05rem .5rem;border-radius:999px;font-size:.78rem;font-weight:600;background:var(--vert-c);color:var(--vert-f)}
.pastille.rouge{background:#fbe9e7;color:var(--rouge)}
.pastille.orange{background:#fff3e0;color:var(--orange)}
.pastille.gris{background:#eceff0;color:var(--gris)}
.btn,button{display:inline-block;background:var(--vert);color:#fff;border:0;border-radius:8px;padding:.6rem 1rem;font:inherit;font-weight:600;text-decoration:none;cursor:pointer;min-height:44px}
.btn.sec,button.sec{background:#fff;color:var(--vert-f);border:1px solid var(--vert)}
.btn.danger,button.danger{background:var(--rouge)}
.btn.petit,button.petit{padding:.3rem .6rem;min-height:34px;font-size:.9rem}
.actions{display:flex;flex-wrap:wrap;gap:.5rem;margin:.6rem 0}
form.f label{display:block;font-weight:600;font-size:.92rem;margin:.7rem 0 .25rem}
input,select,textarea{font:inherit;width:100%;padding:.55rem .6rem;border:1px solid #c6cfd2;border-radius:8px;background:#fff;min-height:44px}
input[type=checkbox]{width:auto;min-height:auto}
textarea{min-height:90px}
.ligne-f{display:flex;gap:.5rem;align-items:end;flex-wrap:wrap}
.ligne-f>*{flex:1 1 140px}
.alerte{border-left:4px solid var(--orange);background:#fff8ec;padding:.6rem .8rem;border-radius:6px;margin:.6rem 0}
.ok{border-left:4px solid var(--vert);background:var(--vert-c);padding:.6rem .8rem;border-radius:6px;margin:.6rem 0}
.erreur{border-left:4px solid var(--rouge);background:#fbe9e7;padding:.6rem .8rem;border-radius:6px;margin:.6rem 0}
.chiffre{font-family:Archivo,sans-serif;font-size:1.7rem;font-weight:800;color:var(--vert-f)}
.photos{display:flex;gap:.4rem;flex-wrap:wrap}
.photos img{width:110px;height:110px;object-fit:cover;border-radius:8px;border:1px solid var(--ligne)}
.fab{position:fixed;right:1rem;bottom:1rem;z-index:20;box-shadow:0 4px 14px rgba(0,0,0,.2);border-radius:999px;padding:.85rem 1.3rem}
.demo{background:#fff3e0;color:#7a4a00;text-align:center;font-size:.85rem;padding:.3rem}
@media (max-width:600px){h1{font-size:1.3rem}.chiffre{font-size:1.4rem}th,td{padding:.4rem .35rem;font-size:.93rem}}
`;

export interface OptionsPage {
  titre: string;
  user?: Utilisateur | null;
  actif?: string;
  points?: number;
  demo?: boolean;
  sansMenu?: boolean;
}

const MENU: [string, string, string[]][] = [
  ["/", "Accueil", []],
  ["/points", "Points à traiter", []],
  ["/depot", "Dépôt", []],
  ["/chantiers", "Chantiers", []],
  ["/articles", "Catalogue", []],
  ["/historique", "Historique", []],
  ["/locations", "Locations", []],
  ["/demandes", "Demandes", []],
  ["/admin", "Administration", ["admin"]],
];

export function page(o: OptionsPage, corps: string): string {
  const menu =
    o.user && !o.sansMenu
      ? `<nav class="menu"><div class="in">${MENU.filter(([, , roles]) => roles.length === 0 || roles.includes(o.user!.role))
          .map(([href, lib]) => `<a href="${href}" class="${o.actif === href ? "actif" : ""}">${lib}</a>`)
          .join("")}</div></nav>`
      : "";
  const photo =
    o.user && (o.user.role === "admin" || o.user.role === "conducteur") ? `<a class="btn fab" href="/photo">📷 Photo</a>` : "";
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#068072">
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="Serge">
<title>${esc(o.titre)} · Serge</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@600;800&family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body>
${o.demo ? `<div class="demo">Démonstration : données fictives</div>` : ""}
<header class="barre"><div class="in"><a class="logo" href="/" title="Accueil"><img src="/logo-bandeau.png" alt="Serge by Groupe STB" width="88" height="34"></a><span class="sous-titre">matériel ETB · Hestia</span><span class="esp"></span>
${o.user ? `${o.points ? `<a class="pts" href="/points" title="Points à traiter">${o.points}</a>` : ""}<a href="/compte" title="Mon compte">${esc(o.user.nom.split(" ")[0])}</a>` : ""}
</div></header>${menu}<main>${corps}</main>${photo}</body></html>`;
}

export function tableau(entetes: (string | [string, "n"])[], lignes: string[][], vide = "Rien pour l'instant."): string {
  if (lignes.length === 0) return `<p class="muet">${vide}</p>`;
  const th = entetes.map((e) => (Array.isArray(e) ? `<th class="n">${e[0]}</th>` : `<th>${e}</th>`)).join("");
  const nums = entetes.map((e) => Array.isArray(e));
  const tr = lignes.map((l) => `<tr>${l.map((c, i) => `<td${nums[i] ? ' class="n"' : ""}>${c}</td>`).join("")}</tr>`).join("");
  return `<div class="tab"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`;
}

export function options(liste: { id: number | string; nom: string }[], choisi?: number | string | null, vide?: string): string {
  return (
    (vide !== undefined ? `<option value="">${esc(vide)}</option>` : "") +
    liste.map((x) => `<option value="${esc(x.id)}"${String(x.id) === String(choisi ?? "") ? " selected" : ""}>${esc(x.nom)}</option>`).join("")
  );
}

export const ROLES: Record<string, string> = { admin: "Administrateur", conducteur: "Conducteur", chef: "Chef de chantier", lecture: "Lecture" };
export const ETATS: Record<string, string> = { bon: "Bon", use: "Usé", a_reparer: "À réparer", hors_service: "Hors service" };
export const UNITES: Record<string, string> = { piece: "pièce", lot: "lot", palette: "palette", metre: "mètre" };
