import { creerApp } from "./app";
import type { Env } from "./env";
import { executerTachesPlanifiees } from "./lib/cron";
import { ensureSchema } from "./lib/schema";
import { routesAdmin } from "./routes/admin";
import { routesAuth } from "./routes/auth";
import { routesBot } from "./routes/bot";
import { routesSaisie } from "./routes/saisie";
import { routesSite } from "./routes/site";

const app = creerApp();
app.route("/", routesAuth);
app.route("/", routesAdmin);
app.route("/", routesSite);
app.route("/", routesSaisie);
app.route("/", routesBot);
app.notFound((c) => c.text("Page introuvable", 404));
app.onError((err, c) => {
  console.error(err);
  return c.text("Erreur : " + (err instanceof Error ? err.message : String(err)), 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_ev: ScheduledController, env: Env, ctx: ExecutionContext) {
    await ensureSchema(env.DB);
    ctx.waitUntil(executerTachesPlanifiees(env));
  },
} satisfies ExportedHandler<Env>;

export { app };
