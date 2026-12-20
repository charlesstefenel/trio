import type { Env } from "../env";
import { lireReglage } from "./reglages";

// Envoi de mails par Brevo (offre gratuite, 300 mails par jour, sans nom de domaine).
// Sans clé (développement, démonstration), le mail est seulement écrit dans le journal.

export interface Mail {
  a: string[];
  sujet: string;
  html: string;
}

export async function envoyerMail(env: Env, mail: Mail): Promise<{ ok: boolean; erreur?: string }> {
  const expediteur = (await lireReglage(env.DB, "mail_expediteur")) || "";
  if (!env.BREVO_API_KEY || !expediteur) {
    await env.DB.prepare("INSERT INTO journal (action, objet, detail, canal) VALUES ('mail_non_envoye', ?, ?, 'systeme')")
      .bind(mail.a.join(","), JSON.stringify({ sujet: mail.sujet, raison: !env.BREVO_API_KEY ? "pas de clé Brevo" : "pas d'expéditeur" }))
      .run();
    return { ok: false, erreur: "Envoi de mail non configuré" };
  }
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: "Serge", email: expediteur },
      to: mail.a.map((email) => ({ email })),
      subject: mail.sujet,
      htmlContent: mail.html,
    }),
  });
  if (!res.ok) {
    const t = await res.text();
    await env.DB.prepare("INSERT INTO journal (action, objet, detail, canal) VALUES ('mail_erreur', ?, ?, 'systeme')")
      .bind(mail.a.join(","), t.slice(0, 500))
      .run();
    return { ok: false, erreur: `Brevo ${res.status}` };
  }
  return { ok: true };
}

/** Adresses qui reçoivent les alertes et le mail du lundi. */
export async function destinatairesAdmin(env: Env): Promise<string[]> {
  const r = (await lireReglage(env.DB, "mail_admin")).trim();
  if (r) return r.split(/[,;\s]+/).filter(Boolean);
  const rows = await env.DB.prepare("SELECT email FROM utilisateurs WHERE role='admin' AND actif=1 AND email IS NOT NULL ORDER BY id LIMIT 1").all<{ email: string }>();
  return rows.results.map((x) => x.email);
}
