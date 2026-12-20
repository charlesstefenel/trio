import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { type AppEnv, estDemo, exigerUser } from "../app";
import { COOKIE, demanderCode, estModeTest, fermerSession, verifierCode } from "../lib/auth";
import { esc } from "../lib/util";
import { page, ROLES } from "../pages/layout";

export const routesAuth = new Hono<AppEnv>();

function formulaireEmail(message = "", email = "") {
  return `<div class="carte" style="max-width:420px;margin:2rem auto">
<img class="logo-connexion" src="/logo.png" alt="Serge by Groupe STB" width="900" height="347">
<h1>Connexion</h1><p class="muet">Saisissez votre adresse mail professionnelle : vous recevrez un code à 6 chiffres.</p>
${message}
<form class="f" method="post" action="/connexion"><label for="email">Adresse mail</label>
<input id="email" name="email" type="email" autocomplete="email" required value="${esc(email)}">
<p><button type="submit">Recevoir un code</button></p></form></div>`;
}

routesAuth.get("/connexion", (c) =>
  c.html(
    page(
      { titre: "Connexion", demo: estDemo(c.env) },
      formulaireEmail(estDemo(c.env) ? `<div class="alerte">Démonstration : utilisez <b>demo@exemple.fr</b>, le code s'affiche à l'écran.</div>` : "", estDemo(c.env) ? "demo@exemple.fr" : ""),
    ),
  ),
);

routesAuth.post("/connexion", async (c) => {
  const b = await c.req.parseBody();
  const email = String(b.email ?? "");
  const r = await demanderCode(c.env, email);
  const echec = r.echecEnvoi && !r.codeTest
    ? `<div class="erreur">Le mail n'a pas pu partir (problème de configuration des mails). Prévenez l'administrateur : le détail est dans le journal de Serge.</div>`
    : "";
  const aide = echec + (r.codeTest && estModeTest(c.env) ? `<div class="alerte">Mode ${esc(c.env.ENVIRONNEMENT)} : le code est <b>${r.codeTest}</b>.</div>` : "");
  return c.html(
    page(
      { titre: "Code", demo: estDemo(c.env) },
      `<div class="carte" style="max-width:420px;margin:2rem auto"><img class="logo-connexion" src="/logo.png" alt="Serge by Groupe STB" width="900" height="347"><h1>Code de connexion</h1>
<div class="ok">${esc(r.message)}</div>${aide}
<form class="f" method="post" action="/connexion/code"><input type="hidden" name="email" value="${esc(email)}">
<label for="code">Code reçu</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus>
<p><button type="submit">Se connecter</button></p></form><p><a href="/connexion">Changer d'adresse</a></p></div>`,
    ),
  );
});

routesAuth.post("/connexion/code", async (c) => {
  const b = await c.req.parseBody();
  const email = String(b.email ?? "");
  const r = await verifierCode(c.env, email, String(b.code ?? ""));
  if (r.erreur || !r.token) {
    return c.html(page({ titre: "Connexion", demo: estDemo(c.env) }, formulaireEmail(`<div class="erreur">${esc(r.erreur)}</div>`, email)), 401);
  }
  setCookie(c, COOKIE, r.token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: 30 * 86400,
  });
  return c.redirect("/");
});

routesAuth.post("/deconnexion", async (c) => {
  await fermerSession(c.env, getCookie(c, COOKIE));
  deleteCookie(c, COOKIE, { path: "/" });
  return c.redirect("/connexion");
});

routesAuth.get("/compte", (c) => {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  return c.html(
    page(
      { titre: "Mon compte", user: u },
      `<h1>Mon compte</h1><div class="carte"><p><b>${esc(u.nom)}</b><br>${esc(u.email)}<br>${ROLES[u.role]}</p>
<form method="post" action="/deconnexion"><button class="sec" type="submit">Se déconnecter</button></form></div>`,
    ),
  );
});
