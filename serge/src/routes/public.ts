import { Hono } from "hono";
import type { AppEnv } from "../app";
import { FICHIERS_PUBLICS } from "../generated/public";

// Logo, icônes et manifeste (dossier public/, embarqués au déploiement).

const TYPES: Record<string, string> = {
  png: "image/png",
  ico: "image/x-icon",
  webmanifest: "application/manifest+json",
};
const cache = new Map<string, Uint8Array>();

export const routesPublic = new Hono<AppEnv>();

for (const nom of Object.keys(FICHIERS_PUBLICS)) {
  routesPublic.get(`/${nom}`, (c) => {
    let octets = cache.get(nom);
    if (!octets) {
      octets = Uint8Array.from(atob(FICHIERS_PUBLICS[nom]), (x) => x.charCodeAt(0));
      cache.set(nom, octets);
    }
    return c.body(octets as any, 200, {
      "content-type": TYPES[nom.split(".").pop() ?? ""] ?? "application/octet-stream",
      "cache-control": "public, max-age=86400",
    });
  });
}
