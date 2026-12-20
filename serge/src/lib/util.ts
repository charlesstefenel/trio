// Petits outils communs.

export function maintenantIso(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export function isoDans(ms: number): string {
  return new Date(Date.now() + ms).toISOString().replace("T", " ").slice(0, 19);
}

export const JOUR = 86_400_000;

/** Date et heure à Paris : { annee, mois, jour, heure, minute, joursem (1=lundi) , ymd } */
export function heureParis(d = new Date()) {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const jours: Record<string, number> = { "lun.": 1, "mar.": 2, "mer.": 3, "jeu.": 4, "ven.": 5, "sam.": 6, "dim.": 7 };
  const annee = Number(get("year"));
  const mois = Number(get("month"));
  const jour = Number(get("day"));
  return {
    annee,
    mois,
    jour,
    heure: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    joursem: jours[get("weekday")] ?? 0,
    ymd: `${annee}-${String(mois).padStart(2, "0")}-${String(jour).padStart(2, "0")}`,
  };
}

export function debutMoisIso(d = new Date()): string {
  const p = heureParis(d);
  return `${p.annee}-${String(p.mois).padStart(2, "0")}-01 00:00:00`;
}

export function esc(s: unknown): string {
  if (s === null || s === undefined) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Minuscules, sans accents, espaces normalisés. */
export function normaliser(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, " ")
    .replace(/[^a-z0-9,.\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Numéro de portable au format international sans « + » (ex. 33612345678). */
export function normaliserPortable(p: string | null | undefined): string | null {
  if (!p) return null;
  let s = String(p).replace(/[^0-9+]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  else if (s.startsWith("00")) s = s.slice(2);
  else if (s.startsWith("0") && s.length === 10) s = "33" + s.slice(1);
  return s.length >= 8 ? s : null;
}

export function jetonAleatoire(octets = 24): string {
  const a = new Uint8Array(octets);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function nombre(n: number | null | undefined, dec = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  const v = Math.round(n * 10 ** dec) / 10 ** dec;
  return v.toLocaleString("fr-FR", { maximumFractionDigits: dec, minimumFractionDigits: 0 });
}

export function euros(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
}

export function dateFr(iso: string | null | undefined, avecHeure = false): string {
  if (!iso) return "—";
  const d = new Date(iso.includes("T") || iso.endsWith("Z") ? iso : iso.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(avecHeure ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

export function joursEntre(a: string, b: string): number {
  const ta = new Date(a.replace(" ", "T") + (a.length <= 10 ? "T00:00:00Z" : "Z")).getTime();
  const tb = new Date(b.replace(" ", "T") + (b.length <= 10 ? "T00:00:00Z" : "Z")).getTime();
  return (tb - ta) / JOUR;
}

export function versDate(iso: string): number {
  if (iso.length <= 10) return new Date(iso + "T00:00:00Z").getTime();
  return new Date(iso.replace(" ", "T") + (iso.endsWith("Z") ? "" : "Z")).getTime();
}
