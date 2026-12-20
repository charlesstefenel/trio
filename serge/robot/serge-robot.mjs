// Serge — robot WhatsApp du matériel ETB / Hestia.
//
// Ce petit programme tourne sur le serveur du robot. Il est relié au WhatsApp de Serge comme
// « appareil connecté » (comme WhatsApp Web) et ne fait que passer les messages :
//   - chaque message du groupe (texte, photo, vidéo, vocal) est envoyé au site ;
//   - les vidéos sont découpées en images (1 toutes les 2 secondes, 30 au plus), les vocaux convertis en mp3 ;
//   - quand une personne a fini d'envoyer (rafale terminée), le site traite le lot ;
//   - ce que Serge doit dire (file « outbox » du site) est publié dans le groupe.
// Tout le reste (stocks, IA, règles) est sur le site. Le robot ne garde que la session WhatsApp.
//
// Réglages (fichier /etc/serge-robot.env) : SERGE_SITE, SERGE_JETON, SERGE_SESSION.

import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  normalizeMessageContent,
  useMultiFileAuthState,
} from "baileys";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import pino from "pino";
import QRCode from "qrcode";

const SITE = (process.env.SERGE_SITE || "").replace(/\/$/, "");
const JETON = process.env.SERGE_JETON || "";
const SESSION = process.env.SERGE_SESSION || "./session";
if (!SITE || !JETON) {
  console.error("SERGE_SITE et SERGE_JETON sont obligatoires.");
  process.exit(1);
}

const RAFALE_TEXTE_MS = 10_000; // fin de rafale après 10 s sans nouveau message (texte seul)
const RAFALE_MEDIA_MS = 25_000; // 25 s s'il y a des photos ou une vidéo (elles arrivent une par une)
const OUTBOX_MS = 15_000;
const CONFIG_MS = 60_000;
const BATTEMENT_MS = 5 * 60_000;
const VIDEO_MAX_OCTETS = 40 * 1024 * 1024;

const logger = pino({ level: process.env.SERGE_LOG || "warn" });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const exec = promisify(execFile);

// ---------- Appels au site ----------

async function api(chemin, options = {}) {
  for (let essai = 1; ; essai++) {
    try {
      const r = await fetch(SITE + chemin, {
        ...options,
        headers: { authorization: `Bearer ${JETON}`, ...(options.json ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
        body: options.json ? JSON.stringify(options.json) : options.body,
        signal: AbortSignal.timeout(options.delai || 60_000),
      });
      if (r.status >= 500 && essai < 4) throw new Error(`HTTP ${r.status}`);
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} sur ${chemin}`), { definitif: true });
      return await r.json();
    } catch (e) {
      if (e.definitif || essai >= 4) throw e;
      await pause(2000 * essai);
    }
  }
}

let etatCourant = "demarrage";
async function signalerEtat(etat, extra = {}) {
  etatCourant = etat;
  try {
    await api("/api/bot/etat", { method: "POST", json: { etat, ...extra } });
  } catch (e) {
    console.error("état non transmis :", e.message);
  }
}

// ---------- Session WhatsApp ----------

let sock = null;
let groupeJid = null;
let nomGroupe = "Matériel ETB";
let connecte = false;

const normaliser = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

async function trouverGroupe() {
  const groupes = await sock.groupFetchAllParticipating();
  const g = Object.values(groupes).find((x) => normaliser(x.subject) === normaliser(nomGroupe));
  groupeJid = g?.id ?? null;
  if (!groupeJid) console.error(`Groupe « ${nomGroupe} » introuvable : ajoutez Serge dans le groupe.`);
  return g;
}

async function demarrer() {
  try {
    const conf = await api("/api/bot/config");
    if (conf.groupe) nomGroupe = conf.groupe;
  } catch (e) {
    console.error("configuration indisponible :", e.message);
  }
  const { state, saveCreds } = await useMultiFileAuthState(SESSION);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  sock = makeWASocket({
    auth: state,
    version,
    logger,
    browser: Browsers.ubuntu("Serge"),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async (u) => {
    if (u.qr) {
      // Nouveau QR code : il s'affiche sur la page « WhatsApp » du site, à scanner avec le téléphone de Serge.
      connecte = false;
      await signalerEtat("qr", { qr: await QRCode.toDataURL(u.qr, { margin: 1, width: 300 }) });
    }
    if (u.connection === "open") {
      connecte = true;
      const g = await trouverGroupe().catch(() => null);
      await signalerEtat("connecte", { qr: "", groupe: g?.subject || "" });
      console.log("Connecté à WhatsApp", g ? `— groupe « ${g.subject} »` : "");
    }
    if (u.connection === "close") {
      connecte = false;
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // Session supprimée (téléphone déconnecté, eSIM changée…) : on repart de zéro, un QR code va s'afficher.
        await signalerEtat("deconnecte", { qr: "" });
        await rm(SESSION, { recursive: true, force: true });
      }
      setTimeout(() => demarrer().catch((e) => console.error(e)), code === DisconnectReason.loggedOut ? 2000 : 5000);
    }
  });
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const m of messages) recevoir(m).catch((e) => console.error("message non transmis :", e.message));
  });
  sock.ev.on("groups.update", () => trouverGroupe().catch(() => {}));
}

// ---------- Réception des messages du groupe ----------

/** Numéro de téléphone de l'expéditeur (WhatsApp peut masquer les numéros derrière un identifiant « lid »). */
async function numeroExpediteur(m) {
  const candidats = [m.key.participantAlt, m.key.participant, m.participant].filter(Boolean);
  for (const c of candidats) if (c.endsWith("@s.whatsapp.net")) return c.split("@")[0].split(":")[0];
  for (const c of candidats) {
    if (c.endsWith("@lid")) {
      const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(c).catch(() => null);
      if (pn) return pn.split("@")[0].split(":")[0];
      const meta = await sock.groupMetadata(groupeJid).catch(() => null);
      const p = meta?.participants?.find((x) => x.id === c || x.lid === c);
      if (p?.phoneNumber) return p.phoneNumber.split("@")[0];
      if (p?.jid?.endsWith("@s.whatsapp.net")) return p.jid.split("@")[0];
    }
  }
  return candidats[0]?.split("@")[0] ?? "";
}

/** Images extraites d'une vidéo : une toutes les 2 secondes, 30 au plus, réduites à 1280 px. */
async function imagesVideo(video) {
  const dir = await mkdtemp(join(tmpdir(), "serge-"));
  try {
    await writeFile(join(dir, "v.mp4"), video);
    await exec("ffmpeg", ["-loglevel", "error", "-i", join(dir, "v.mp4"), "-vf", "fps=1/2,scale='min(1280,iw)':-2", "-frames:v", "30", "-q:v", "4", join(dir, "i%02d.jpg")]);
    const noms = (await readdir(dir)).filter((f) => f.endsWith(".jpg")).sort();
    return Promise.all(noms.map((f) => readFile(join(dir, f))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function versMp3(audio) {
  const dir = await mkdtemp(join(tmpdir(), "serge-"));
  try {
    await writeFile(join(dir, "a.ogg"), audio);
    await exec("ffmpeg", ["-loglevel", "error", "-i", join(dir, "a.ogg"), "-ac", "1", "-ar", "16000", "-b:a", "48k", join(dir, "a.mp3")]);
    return await readFile(join(dir, "a.mp3"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const rafales = new Map(); // expéditeur → { ids, media, minuteur, file }

async function recevoir(m) {
  if (!groupeJid || m.key.remoteJid !== groupeJid || m.key.fromMe) return;
  const contenu = normalizeMessageContent(m.message);
  if (!contenu) return;
  const genre = getContentType(contenu);
  const texte =
    contenu.conversation || contenu.extendedTextMessage?.text || contenu.imageMessage?.caption || contenu.videoMessage?.caption || null;
  const expediteur = await numeroExpediteur(m);
  const meta = {
    wa_id: m.key.id,
    expediteur,
    expediteur_nom: m.pushName || null,
    type: "texte",
    texte,
    date: new Date(Number(m.messageTimestamp || Date.now() / 1000) * 1000).toISOString().replace("T", " ").slice(0, 19),
    medias: [],
  };
  const fichiers = [];
  const telecharger = () => downloadMediaMessage(m, "buffer", {}, { logger, reuploadRequest: sock.updateMediaMessage });
  if (genre === "imageMessage") {
    meta.type = "photo";
    fichiers.push({ donnees: await telecharger(), mime: contenu.imageMessage.mimetype || "image/jpeg", type: "photo" });
  } else if (genre === "videoMessage") {
    meta.type = "video";
    const video = await telecharger();
    for (const img of await imagesVideo(video)) fichiers.push({ donnees: img, mime: "image/jpeg", type: "image_video" });
    if (video.length <= VIDEO_MAX_OCTETS) fichiers.push({ donnees: video, mime: contenu.videoMessage.mimetype || "video/mp4", type: "video" });
  } else if (genre === "audioMessage") {
    meta.type = "vocal";
    fichiers.push({ donnees: await versMp3(await telecharger()), mime: "audio/mpeg", type: "vocal" });
  } else if (genre === "documentMessage" && /^image\//.test(contenu.documentMessage?.mimetype || "")) {
    meta.type = "photo";
    fichiers.push({ donnees: await telecharger(), mime: contenu.documentMessage.mimetype, type: "photo" });
  } else if (!texte) return; // réactions, autocollants, sondages… ignorés

  // Les envois d'une même personne sont transmis dans l'ordre, puis regroupés en un seul lot.
  const r = rafales.get(expediteur) ?? { ids: [], media: false, minuteur: null, file: Promise.resolve() };
  rafales.set(expediteur, r);
  clearTimeout(r.minuteur);
  if (fichiers.length) r.media = true;
  r.file = r.file.then(async () => {
    const form = new FormData();
    meta.medias = fichiers.map((f) => ({ mime: f.mime, type: f.type }));
    form.append("meta", JSON.stringify(meta));
    fichiers.forEach((f, i) => form.append(`media${i}`, new Blob([f.donnees], { type: f.mime }), `media${i}`));
    const res = await api("/api/bot/messages", { method: "POST", body: form, delai: 180_000 });
    if (!res.deja) r.ids.push(res.message_id);
  });
  r.minuteur = setTimeout(() => finRafale(expediteur), r.media ? RAFALE_MEDIA_MS : RAFALE_TEXTE_MS);
}

async function finRafale(expediteur) {
  const r = rafales.get(expediteur);
  if (!r) return;
  rafales.delete(expediteur);
  await r.file.catch((e) => console.error("envoi :", e.message));
  if (!r.ids.length) return;
  try {
    const lot = await api("/api/bot/lots", { method: "POST", json: { message_ids: r.ids } });
    if (lot.lot_id) await api(`/api/bot/lots/${lot.lot_id}/traiter`, { method: "POST", json: {}, delai: 300_000 }).catch((e) => console.error("traitement :", e.message));
  } catch (e) {
    console.error("lot :", e.message);
  }
  publierOutbox();
}

// ---------- Publication des réponses de Serge ----------

let publication = false;
async function publierOutbox() {
  if (publication || !connecte || !groupeJid) return;
  publication = true;
  try {
    const liste = await api("/api/bot/outbox");
    for (const x of liste) {
      if (x.texte) await sock.sendMessage(groupeJid, { text: x.texte });
      await api(`/api/bot/outbox/${x.id}/envoye`, { method: "POST", json: {} });
      await pause(1500);
    }
  } catch (e) {
    console.error("publication :", e.message);
  } finally {
    publication = false;
  }
}

// ---------- Commandes venant du site (rebranchement) ----------

async function lireCommandes() {
  try {
    const conf = await api("/api/bot/config");
    if (conf.groupe && conf.groupe !== nomGroupe) {
      nomGroupe = conf.groupe;
      if (connecte) await trouverGroupe();
    }
    if (conf.commande === "relier") {
      // Changement de téléphone ou d'eSIM : on efface la session pour afficher un nouveau QR code.
      await api("/api/bot/commande/fait", { method: "POST", json: {} });
      console.log("Rebranchement demandé depuis le site.");
      try {
        await sock?.logout();
      } catch {
        await rm(SESSION, { recursive: true, force: true });
        sock?.end?.(undefined);
      }
    }
  } catch (e) {
    console.error("commandes :", e.message);
  }
}

setInterval(publierOutbox, OUTBOX_MS);
setInterval(lireCommandes, CONFIG_MS);
// Battement de cœur : si le site n'a plus de nouvelles du robot pendant 30 minutes, Charles reçoit un mail.
setInterval(() => signalerEtat(etatCourant), BATTEMENT_MS);

demarrer().catch((e) => {
  console.error(e);
  process.exit(1);
});
