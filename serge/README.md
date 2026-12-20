# Serge — le suivi du matériel ETB · Hestia

Serge suit le matériel entre le dépôt d'Aucamville et les chantiers. C'est à la fois :

- **un robot dans le groupe WhatsApp « Matériel ETB »** : un chef de chantier envoie une photo du matériel déchargé, Serge compte, met les stocks à jour et publie le décompte dans le groupe ;
- **un site privé** : <https://serge-materiel.etb-hestia.workers.dev> où l'on voit les stocks du dépôt et de chaque chantier, l'historique, les locations, les demandes, les points à traiter, et où l'on corrige.

| Accueil (ordinateur) | Téléphone | Points à traiter |
| --- | --- | --- |
| ![Accueil](docs/captures/accueil.png) | ![Accueil sur téléphone](docs/captures/mobile-accueil.png) | ![Points à traiter](docs/captures/points.png) |

Toutes les captures de ce document viennent de la **démonstration**, avec des données fictives.

---

## Sommaire

1. [Comment ça marche](#1-comment-ça-marche)
2. [Ce que ça coûte](#2-ce-que-ça-coûte)
3. [Installation (une seule fois)](#3-installation-une-seule-fois)
4. [Brancher Serge sur WhatsApp](#4-brancher-serge-sur-whatsapp)
5. [**Rebrancher Serge, changer d'eSIM**](#5-rebrancher-serge-changer-desim) ← la procédure à garder sous la main
6. [Au quotidien](#6-au-quotidien)
7. [Exploitation](#7-exploitation)
8. [Pour les développeurs](#8-pour-les-développeurs)

---

## 1. Comment ça marche

```
 Groupe WhatsApp « Matériel ETB »
        │  photos, vidéos, vocaux, « Serge, … »
        ▼
 Téléphone de Serge (eSIM, au bureau)  ◄── appareil connecté ──►  Robot (petit serveur, ~5 €/mois)
                                                                     │  transmet tout au site,
                                                                     │  publie les réponses de Serge
                                                                     ▼
                                           Site Serge (Cloudflare, gratuit) : base, photos, règles de stock,
                                           comptage par IA (Claude Haiku, Claude Sonnet en second avis),
                                           récapitulatif du lundi, mails, sauvegardes
```

- **Le robot ne garde que la session WhatsApp.** Toute la base vit sur le site : si le robot ou le téléphone tombe, rien n'est perdu.
- **L'IA ne lit que les photos** (et les messages qui commencent par « Serge, … »). Les commandes simples (« Serge, annule », « Serge, c'était 10 étais, pas 12 », « Serge, retiens ton décompte », « Serge, je suis sur Reverso ») sont traitées sans IA.
- **Plafond de dépense** : 15 € par mois tout compris (serveur, ligne, IA). Mail d'alerte à 12 €. À 15 €, l'IA s'arrête jusqu'au 1er du mois ; Serge ne prend plus que les déclarations écrites (« Serge, 10 étais 3 m arrivés sur Reverso »).
- **Un numéro inconnu n'enregistre rien.** Si une personne inconnue envoie une photo ou interpelle Serge, il répond qu'il ne la connaît pas.

## 2. Ce que ça coûte

| Poste | Choix | Par mois |
| --- | --- | --- |
| Site, base, photos, transcription des vocaux | Cloudflare, offre gratuite | 0 € |
| Mails (codes de connexion, alertes, mail du lundi) | Brevo, offre gratuite (300 mails/jour) | 0 € |
| Robot WhatsApp | Petit serveur loué (1 processeur, 2 Go) | environ 4 à 5 € |
| Ligne de Serge | eSIM petit forfait | environ 2 € |
| IA | Claude Haiku (environ 0,1 centime par photo), Claude Sonnet seulement quand Haiku doute | moins de 2 € attendus |

La page **Administration › Dépense** montre la dépense du mois au centime près. Le coût du serveur et de la ligne se règle dans **Réglages** (il compte dans le plafond).

## 3. Installation (une seule fois)

Ordre conseillé : Cloudflare et GitHub → mails → clé IA → première connexion → listes → robot.

### 3.1 Cloudflare (site, base, photos)

1. Créez un compte gratuit sur [dash.cloudflare.com](https://dash.cloudflare.com).
2. Dans **R2 Object Storage**, cliquez sur **Activer R2** (gratuit jusqu'à 10 Go ; Cloudflare peut demander un moyen de paiement, rien n'est prélevé dans l'offre gratuite).
3. Notez l'**identifiant du compte** (colonne de droite de la page d'accueil, « Account ID »).
4. Créez un **jeton d'API** : *Mon profil › Jetons d'API › Créer un jeton › modèle « Modifier les Workers Cloudflare »*, puis ajoutez les droits **D1 : Modifier** et **Workers R2 Storage : Modifier**.

### 3.2 GitHub (code et déploiement automatique)

Le code est dans le dépôt privé `serge`. À chaque modification de la branche `main`, GitHub lance les tests puis déploie le site (fichier `.github/workflows/deployer.yml`). Le premier déploiement crée tout seul la base D1 « serge » et le stockage R2 « serge-photos ».

Dans le dépôt : **Settings › Secrets and variables › Actions › New repository secret**, créez :

| Nom | Valeur |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | le jeton créé en 3.1 |
| `CLOUDFLARE_ACCOUNT_ID` | l'identifiant du compte |

Puis **Actions › Tester et déployer › Run workflow**. Au bout de 2 minutes, le site répond à l'adresse `https://serge-materiel.<votre-sous-domaine>.workers.dev` (visible dans Cloudflare › Workers).

### 3.3 Secrets du site

Dans Cloudflare › **Workers › serge-materiel › Paramètres › Variables et secrets**, ajoutez en type **Secret** :

| Nom | Valeur |
| --- | --- |
| `ADMIN_EMAILS` | votre adresse mail (plusieurs adresses séparées par des virgules). Ces personnes deviennent administrateurs à leur première connexion. |
| `BREVO_API_KEY` | la clé Brevo (voir 3.4) |
| `ANTHROPIC_API_KEY` | la clé de l'API Anthropic (voir 3.5) |

Les secrets ne sont jamais dans le dépôt ni affichés par le site.

### 3.4 Mails (Brevo)

1. Compte gratuit sur [brevo.com](https://www.brevo.com).
2. **Expéditeurs › Ajouter un expéditeur** : votre adresse professionnelle ; cliquez sur le lien de confirmation reçu.
3. **SMTP et API › Clés API › Générer** : collez-la dans le secret `BREVO_API_KEY`.
4. Sur le site Serge, **Administration › Réglages › Adresse expéditrice des mails** : la même adresse.

> Sans Brevo, personne ne peut recevoir son code de connexion : c'est la première chose à brancher.

### 3.5 Clé IA (Anthropic)

Sur [console.anthropic.com](https://console.anthropic.com) : créez une clé, et posez une **limite de dépense mensuelle** (10 $ suffisent) dans *Billing › Limits*. Collez la clé dans le secret `ANTHROPIC_API_KEY`. Le plafond de 15 € du site s'applique en plus.

### 3.6 Première connexion et listes

1. Ouvrez le site, saisissez votre adresse, recopiez le code reçu par mail (valable 10 minutes).
2. **Administration › Utilisateurs** : ajoutez les conducteurs (mail + portable) et les chefs de chantier (portable ; le mail est facultatif, ils n'ont pas accès au site), une par une ou par **import CSV** (colonnes `nom;role;email;portable;societe;langue;chantier`, modèle téléchargeable sur la page). Le portable doit être celui de WhatsApp : c'est lui qui identifie la personne dans le groupe.
3. **Administration › Chantiers › Importer un CSV** : export de PILOT, colonnes `code;nom;adresse;societe;conducteur;statut` (le conducteur par son mail ou son nom). Un modèle est téléchargeable sur la page.
4. **Catalogue** : les fiches se créent aussi toutes seules quand Serge voit du matériel inconnu (« fiche à confirmer »). Saisissez les **tarifs de location interne** (€/jour ou €/semaine) pour voir le coût par chantier.
5. **Dépôt › Photos de référence** : 3 ou 4 photos du dépôt, pour que l'IA reconnaisse quand une photo est prise au dépôt.
6. **Dépôt** : faites le stock initial du dépôt (mouvement « Ajout au dépôt »), puis le **point zéro** de chaque chantier en cours (une vidéo ou des photos dans le groupe avec « Serge, décompte <chantier> », ou la saisie sur le site).

## 4. Brancher Serge sur WhatsApp

### 4.1 Le téléphone de Serge

- Un vieux smartphone compatible eSIM (iPhone XS ou plus récent), **toujours branché et connecté au wifi du bureau**.
- Une eSIM sur un numéro **qui n'a jamais servi sur WhatsApp**.
- Installez **WhatsApp** (pas WhatsApp Business) sur ce numéro, nom de profil « Serge », photo du personnage.

### 4.2 Le serveur du robot

1. Louez le plus petit serveur **Ubuntu 24.04** chez un hébergeur (par exemple Hetzner « CX22 », OVHcloud « VPS-1 » ou Scaleway « Stardust »), environ 4 à 5 € par mois.
2. Au moment de la création, cherchez le champ **« Cloud config »**, **« User data »** ou **« Script de démarrage »**.
3. Sur le site Serge, ouvrez **Administration › WhatsApp**, copiez le texte du cadre **« Installer le serveur du robot »** et collez-le dans ce champ. Ce texte contient la clé du robot : ne le partagez pas.
4. Créez le serveur. Il s'installe seul en 3 à 5 minutes (Node.js, ffmpeg, le robot), se met à jour chaque nuit et redémarre seul. Vous n'aurez jamais à vous y connecter.

### 4.3 Relier le robot au téléphone

Dès que le serveur a démarré, un QR code apparaît sur **Administration › WhatsApp**. Faites le geste du chapitre 5 (scanner le QR code). L'état passe à **« connecté au groupe »**.

### 4.4 Le groupe

1. Un administrateur du groupe **« Matériel ETB »** y ajoute le numéro de Serge (le nom du groupe se change dans les Réglages si besoin).
2. Prévenez les membres qu'un robot lit et enregistre le groupe.
3. Sur **Administration › WhatsApp**, cliquez sur **« Faire publier ce message par Serge »** : Serge se présente dans le groupe.

## 5. Rebrancher Serge, changer d'eSIM

Serge peut se retrouver déconnecté : téléphone éteint trop longtemps, WhatsApp réinstallé, ou numéro bloqué par WhatsApp (ce mode de connexion n'est pas autorisé par leurs conditions : risque accepté). **Vous recevez alors un mail « Serge est déconnecté de WhatsApp »** avec le lien vers la page de rebranchement. Rien n'est perdu : la base est sur le site.

### Cas 1 — Même numéro : deux gestes

![Page de rebranchement](docs/captures/whatsapp-qr.png)

1. Ouvrez le lien du mail (ou **Administration › WhatsApp** sur le site). Le QR code s'affiche ; la page se rafraîchit seule.
2. Sur le téléphone de Serge : **WhatsApp › Réglages › Appareils connectés › Connecter un appareil**, puis visez le QR code.

C'est tout : l'état passe à « connecté au groupe » en quelques secondes.

> Si la page n'affiche pas de QR code mais « connecté » alors que Serge ne répond plus, cliquez sur **« Forcer un nouveau QR code »**, attendez une minute, puis scannez.

### Cas 2 — Numéro bloqué : nouvelle eSIM

1. Achetez une nouvelle eSIM (numéro jamais utilisé sur WhatsApp) et installez-la sur le téléphone de Serge (*Réglages › Données cellulaires › Ajouter une eSIM*). Désactivez l'ancienne ligne.
2. Supprimez WhatsApp du téléphone, réinstallez-le, et créez le compte sur le **nouveau numéro** (nom « Serge », même photo).
3. Sur le site : **Administration › WhatsApp › Forcer un nouveau QR code**. Attendez qu'il s'affiche (une minute au plus).
4. Sur le téléphone : **WhatsApp › Réglages › Appareils connectés › Connecter un appareil**, scannez.
5. Demandez à un administrateur du groupe **« Matériel ETB »** d'y ajouter le nouveau numéro (et de retirer l'ancien s'il y est encore).
6. Sur la page WhatsApp du site, vérifiez l'état **« connecté au groupe »**, puis publiez le message d'accueil si vous le souhaitez.
7. Pensez à mettre à jour le coût de la ligne dans **Réglages** s'il change.

Pour limiter le risque de blocage, Serge écrit peu (une réponse par envoi, un récapitulatif par semaine), jamais en masse, et seulement dans ce groupe.

## 6. Au quotidien

**Chefs de chantier (WhatsApp uniquement)**

- Une photo (ou plusieurs) du matériel **au déchargement**, et si possible au chargement. Un mot suffit pour aider : « pour Reverso », « retour de Lalande », « 2 banches cassées ».
- Une **vidéo** en tournant autour du stock avec « Serge, décompte Reverso » : Serge compte et donne l'écart avec la base. Le stock ne change qu'une fois que le conducteur a dit « Serge, retiens ton décompte » (ou décidé sur le site).
- Un message **vocal** marche aussi, dans n'importe quelle langue : Serge répond dans la langue de la personne.
- Corriger : « **Serge, annule** », « **Serge, c'était 10 étais, pas 12** ».
- Demander : « Serge, combien d'étais 3 m au dépôt ? », « Serge, il me faut 20 étais sur Lalande pour jeudi », « Serge, je suis sur Reverso ».
- Locations : « Serge, location Kiloutou d'une nacelle pour Reverso jusqu'au 15 », « Serge, la nacelle Kiloutou de Reverso est rendue ».

Quand Serge a un vrai doute (chantier inconnu), il pose une question qui se répond **en un mot** (« Reverso »).

**Conducteurs et administrateurs (site)**

- **Points à traiter** : ce que Serge a fait en doutant, les écarts chargement / déchargement, les fiches à confirmer, les décomptes à trancher, le matériel à rapatrier des chantiers clos, les locations à échéance.
- Le bouton **📷 Photo** (en bas à droite) envoie des photos depuis le site, quand WhatsApp ne passe pas.
- Chaque fiche (chantier, dépôt, historique) a un **Export Excel**.
- Un conducteur ne modifie que ses chantiers ; un chef peut corriger ses propres déclarations pendant 7 jours ; le rôle « lecture » ne modifie rien.

**Automatique**

- **Lundi 7 h** : mail réservé aux administrateurs (stocks, points à traiter, dépense, état de Serge).
- **Lundi 14 h** : récapitulatif dans le groupe (stocks par chantier, coût de location interne, demandes, locations à échéance, points à vérifier). Serge n'écrit pas d'autre message programmé, et jamais le soir.
- Chaque nuit : suppression des vidéos de plus de 30 jours et des photos de plus de 12 mois (les images retenues d'un décompte restent).
- **Dimanche 2 h** : sauvegarde complète de la base dans R2, 12 semaines gardées.

## 7. Exploitation

| Situation | Que faire |
| --- | --- |
| Mail « Serge est déconnecté » | Chapitre 5. |
| Mail « la dépense du mois atteint 12 € » | Rien d'obligatoire. Voir **Administration › Dépense** pour comprendre (beaucoup de seconds avis ? baisser le seuil de confiance dans Réglages). |
| Mail « plafond atteint, IA arrêtée » | Serge ne prend plus que les déclarations écrites jusqu'au 1er. Pour relever exceptionnellement le plafond : **Réglages › Plafond mensuel total**. |
| Serge ne répond plus du tout | **Administration › WhatsApp** : regarder le « dernier signe de vie du robot ». Plus de 30 minutes : le serveur est éteint (le redémarrer depuis l'hébergeur). |
| Une photo mal comptée | Corriger sur la fiche du mouvement (site) ou « Serge, c'était… ». Toute correction est tracée dans le **Journal**. |
| Restaurer une sauvegarde | Cloudflare › R2 › `serge-photos` › dossier `sauvegardes/<date>/` : un fichier JSON par table, à réimporter (demander à un développeur). |
| Changer un texte de Serge, une heure, un tarif, un seuil | **Administration › Réglages** : tout se change sans toucher au code. |

## 8. Pour les développeurs

- **Site** : Cloudflare Workers en TypeScript (Hono), base D1 (SQLite), photos R2, Workers AI pour les vocaux. Code dans `src/`.
  - `src/lib/stock.ts`, `mouvements.ts` : règles de stock (stock = somme des mouvements enregistrés ; annulation tracée).
  - `src/lib/ia.ts`, `pipeline.ts` : comptage par IA (réponses structurées, second avis, plafond), commandes de Serge.
  - `src/lib/cron.ts`, `recap.ts` : tâches planifiées (toutes les 15 minutes, heure de Paris).
  - `src/routes/` : pages du site et API du robot (`/api/bot/*`, protégée par la clé du robot).
- **Robot** : `robot/serge-robot.mjs` (Node.js, bibliothèque libre Baileys). Toute la partie WhatsApp est dans ce seul fichier : on pourra la remplacer par l'API officielle de Meta sans toucher au site. Le site embarque le robot (`npm run deploy` exécute `scripts/paquet-robot.mjs`), et le serveur du robot le télécharge chaque nuit.
- **Tests** : `npm test` (41 tests : règles de stock, site, Serge sur WhatsApp avec une IA simulée, tâches planifiées). `npm run typecheck` pour TypeScript.
- **Démonstration** : `npx wrangler dev --var ENVIRONNEMENT:demo` (après `npx wrangler login`), puis connexion avec `demo@exemple.fr` ; le code s'affiche à l'écran. Les données fictives sont dans `src/lib/demo.ts`.
- **Déploiement manuel** : `npx wrangler login` puis `node scripts/preparer-cloudflare.mjs && npm run deploy`.
- Le journal des choix faits pendant la construction est dans [`JOURNAL.md`](JOURNAL.md).
