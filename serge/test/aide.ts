import { env } from "cloudflare:workers";
import { ensureSchema, resetSchemaCache } from "../src/lib/schema";
import type { Env } from "../src/env";
import { normaliserPortable } from "../src/lib/util";

export const E = env as unknown as Env;

export async function baseNeuve() {
  const t = await E.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").all<{ name: string }>();
  if (t.results.length) await E.DB.batch([E.DB.prepare("PRAGMA defer_foreign_keys = true"), ...t.results.map((x) => E.DB.prepare(`DROP TABLE IF EXISTS "${x.name}"`))]);
  resetSchemaCache();
  await ensureSchema(E.DB);
}

export async function utilisateur(nom: string, role: string, portable?: string, email?: string): Promise<number> {
  const r = await E.DB.prepare("INSERT INTO utilisateurs (nom, email, portable, role) VALUES (?,?,?,?) RETURNING id")
    .bind(nom, email ?? `${nom.toLowerCase().replace(/\s/g, "")}@exemple.fr`, normaliserPortable(portable), role)
    .first<{ id: number }>();
  return r!.id;
}

export async function chantier(code: string, nom: string, conducteur: number | null = null): Promise<number> {
  const r = await E.DB.prepare("INSERT INTO chantiers (code, nom, conducteur_id) VALUES (?,?,?) RETURNING id").bind(code, nom, conducteur).first<{ id: number }>();
  return r!.id;
}

export async function article(nom: string, variante: string | null = null, tarif: number | null = null, synonymes: string | null = null): Promise<number> {
  const r = await E.DB.prepare("INSERT INTO articles (nom, variante, famille_id, tarif_interne, synonymes) VALUES (?,?,1,?,?) RETURNING id")
    .bind(nom, variante, tarif, synonymes)
    .first<{ id: number }>();
  return r!.id;
}
