import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Env, Utilisateur } from "./env";
import { COOKIE, utilisateurDeSession } from "./lib/auth";
import { ensureSchema } from "./lib/schema";
import { ecrireReglage } from "./lib/reglages";
import { remplirDemo } from "./lib/demo";

let urlConnue = false;
let demoPrete = false;

export type AppEnv = { Bindings: Env; Variables: { user: Utilisateur | null } };
export type Ctx = Context<AppEnv>;

export function creerApp() {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    await ensureSchema(c.env.DB);
    if (!demoPrete && c.env.ENVIRONNEMENT === "demo") {
      await remplirDemo(c.env);
      demoPrete = true;
    }
    if (!urlConnue) {
      // Adresse du site, utile aux tâches planifiées (liens dans les mails, liens d'images pour l'IA).
      const o = new URL(c.req.url).origin;
      if (o.startsWith("https://")) await ecrireReglage(c.env.DB, "url_site", o);
      urlConnue = true;
    }
    c.set("user", await utilisateurDeSession(c.env, getCookie(c, COOKIE)));
    await next();
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "same-origin");
  });
  return app;
}

/** Redirige vers la connexion si personne n'est connecté. */
export function exigerUser(c: Ctx): Utilisateur | Response {
  const u = c.get("user");
  if (!u) return c.redirect("/connexion?retour=" + encodeURIComponent(new URL(c.req.url).pathname));
  return u;
}

export function exigerAdmin(c: Ctx): Utilisateur | Response {
  const u = exigerUser(c);
  if (u instanceof Response) return u;
  if (u.role !== "admin") return c.text("Réservé aux administrateurs.", 403);
  return u;
}

export function peutEcrire(u: Utilisateur): boolean {
  return u.role === "admin" || u.role === "conducteur";
}

export function estDemo(env: Env): boolean {
  return env.ENVIRONNEMENT === "demo";
}
