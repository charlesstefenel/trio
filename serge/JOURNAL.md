# Journal de construction de Serge

Ce journal liste ce qui a été fait et **les choix faits en autonomie** quand le cahier des charges laissait plusieurs possibilités. Règle suivie : entre deux façons de faire, la plus simple et la plus fiable.

## 20 décembre 2026

### Vérifications de départ (budget et quotas)

- Budget visé : environ 8 € par mois (serveur ~5 €, ligne ~2 €, IA < 1 € avec Claude Haiku à 0,10 $ / 0,50 $ par million de jetons). Le plafond de 15 € est tenable : aucune règle du cahier des charges n'est impossible ni hors budget.
- Cloudflare gratuit : Workers, D1 (5 Go), R2 (10 Go), Workers AI (quota quotidien gratuit, largement suffisant pour quelques vocaux par jour). Vérifié.

### Étape 1 — Socle

- **Connexion par code mail « maison » au lieu de Cloudflare Access.** Access est gratuit mais demande un moyen de paiement et une configuration Zero Trust ; un code à 6 chiffres envoyé par mail (10 minutes, 5 essais, session de 30 jours) fait la même chose sans réglage. Les chefs de chantier n'ont pas accès au site (ils passent par WhatsApp).
- **Mails par Brevo** (gratuit, 300 mails/jour, fonctionne sans nom de domaine : il suffit de valider l'adresse expéditrice).
- Rôles : admin, conducteur, chef, lecture. Les administrateurs de départ viennent du secret `ADMIN_EMAILS`.
- La base se crée et se met à jour toute seule au premier appel (pas de commande de migration à lancer).
- Import CSV des chantiers : séparateur `;` ou `,`, conducteur reconnu par son mail ou son nom.

### Étape 2 — Mouvements et stocks

- **Le stock n'est jamais stocké : il est recalculé** à partir des mouvements enregistrés (destination +, origine −). Une annulation passe le mouvement en « annulé » (tracé dans le journal), elle ne supprime rien. Plus simple à vérifier, impossible à désynchroniser.
- Le dépôt est un lieu comme un autre (id 1). Une origine vide = matériel qui entre dans le suivi ; une destination vide = matériel qui sort (casse, perte, vol, location rendue).
- Un stock qui deviendrait négatif n'est pas bloqué (la réalité du terrain prime) : l'article passe « à recompter » dans les points à traiter.
- Coût de location interne = quantité × tarif × jours de présence sur le chantier, recalculé à la volée.
- Matériel loué : même mécanique, avec une « propriété » `location` pour qu'il apparaisse à part et ne se mélange jamais au matériel en propre.

### Étape 3 — Comptage par IA

- Claude Haiku pour toutes les photos, avec des **réponses structurées validées par un schéma** ; Claude Sonnet en second avis seulement si la confiance est sous le seuil (0,6, réglable).
- **Les photos sont envoyées à l'IA par lien signé et temporaire** (et non en base64) : le Worker gratuit est limité à 10 ms de calcul, encoder des images le dépasserait. Si le lien ne passe pas, envoi en base64 en secours.
- **Photos compressées dans le navigateur** (environ 300 Ko) avant l'envoi depuis le site ; celles de WhatsApp le sont déjà.
- **Pas de file d'attente Cloudflare** : c'est le robot (ou le navigateur pour le site) qui déclenche le traitement après avoir tout envoyé, et la tâche planifiée reprend les lots oubliés. Même résultat, une brique de moins.
- Plafond : la dépense est calculée au réel d'après les jetons consommés, plus les forfaits serveur et ligne. À 15 €, plus aucun appel à l'IA ; les déclarations écrites sont lues sans IA.
- Article inconnu : fiche créée « à confirmer », avec la première photo comme photo de référence (le cahier des charges parle de « photo recadrée » : le recadrage automatique a été laissé de côté, la photo entière suffit pour reconnaître la fiche).

### Étape 4 — Robot WhatsApp

- **Bibliothèque : Baileys 7** (libre, maintenue, sans navigateur à faire tourner : tient sur le plus petit serveur).
- **Installation du serveur sans ligne de commande** : le site fournit un texte « cloud-config » à coller à la création du serveur. Le robot est **téléchargé depuis le site** (pas depuis GitHub : le dépôt reste privé sans clé à poser sur le serveur), se met à jour chaque nuit, et le système redémarre seul après ses mises à jour de sécurité.
- **Regroupement des envois** : le robot attend 10 s après le dernier message texte d'une personne, 25 s s'il y a des photos (elles arrivent une par une), puis envoie le tout comme un seul lot.
- **Questions par réponse en un mot plutôt que par sondage** : plus simple pour tout le monde et sans risque d'erreur de lecture du sondage. Le cahier des charges autorise les deux.
- **Vidéos** : une image toutes les 2 secondes, 30 au plus, extraites avec ffmpeg sur le serveur. La vidéo elle-même est gardée 30 jours (si elle fait moins de 40 Mo) ; les images restent avec le décompte.
- **Vocaux** : convertis en mp3 sur le serveur, transcrits par Workers AI (Whisper), puis traités comme un texte.
- **Numéros masqués par WhatsApp** (identifiants « lid ») : le robot retrouve le vrai numéro par la table de correspondance de WhatsApp ou la liste des membres du groupe.
- **Numéro inconnu** : rien n'est enregistré (ni photo, ni mouvement). Le texte reste seulement dans l'historique du groupe. Serge ne répond que si la personne envoie une photo ou l'interpelle, pour ne pas polluer le groupe.
- **Alerte de déconnexion** : mail dès que la session tombe, et aussi si le robot ne donne plus signe de vie pendant 30 minutes (serveur éteint).

### Étape 5 — Récapitulatif, mails, sauvegardes

- Une seule tâche planifiée toutes les 15 minutes, qui regarde l'heure de Paris (gère l'heure d'été sans rien changer).
- **« Pas de message le soir »** compris comme : aucun message programmé le soir. Les réponses de Serge à un envoi restent immédiates à toute heure (un chef qui décharge à 19 h a besoin de son décompte). Le réglage « heures de silence » a donc été retiré.
- **Export Excel** : vrai fichier `.xlsx`, fabriqué sans bibliothèque (moins de code à maintenir).
- Sauvegarde : chaque dimanche, une copie JSON de chaque table dans R2, 12 semaines gardées.
- Ménage chaque nuit : vidéos après 30 jours, photos après 12 mois.

### Déploiement, tests, démonstration

- **Déploiement automatique par GitHub Actions** : tests, puis déploiement ; le premier passage crée la base D1 et le stockage R2.
- **40 tests automatiques** : règles de stock, site (connexion, droits, import CSV, clôture, Excel), Serge sur WhatsApp avec une IA simulée (départ, transfert, retour, article inconnu, numéro inconnu, annule, correction, question en un mot, second avis, décompte vidéo, location et coût interne dans le récapitulatif, coupure à 15 € avec un plafond abaissé), tâches planifiées (mail de 7 h, récapitulatif de 14 h, sauvegarde, ménage, alerte robot).
- Le robot a été démarré et testé contre le site local (configuration, page QR, envoi de messages et de photos, lots, réponses). La connexion réelle à WhatsApp ne peut se faire qu'avec le téléphone de Serge.
- **Démonstration** : `ENVIRONNEMENT=demo` remplit la base de données fictives (noms, numéros et chantiers inventés) ; les captures du README en viennent.
- Aucune donnée réelle ni aucune clé dans le dépôt.

### Mise en ligne

- Jeton Cloudflare fourni par Charles (formulaire sécurisé, jamais dans le dépôt). Base D1 « serge » et stockage R2 « serge-photos » créés, sous-domaine `etb-hestia.workers.dev` réservé, site publié : <https://serge-materiel.etb-hestia.workers.dev>.
- L'identifiant de la base D1 est maintenant dans `wrangler.jsonc` (ce n'est pas un secret : il ne donne accès à rien sans jeton).

### Logo (fourni par Charles)

- Original gardé tel quel : `docs/logo/serge-logo-original.webp`. Carré 640 × 640 du portrait pour la photo de profil WhatsApp : `docs/logo/serge-profil-whatsapp-640.png`.
- En-tête : le logo en couleur sur une pastille blanche dans le bandeau vert (plutôt qu'en blanc : en négatif, le visage du portrait devenait illisible). Connexion : le logo complet centré. Onglet : le visage seul (plus lisible en 16 et 32 px) ; écran d'accueil du téléphone : le portrait entier sur fond blanc.
- Vert du site aligné sur celui du logo : `#068072` (contraste du texte blanc conforme).
- Les images sont embarquées dans le site au déploiement (`public/` → `src/generated/public.ts`) plutôt que publiées comme « fichiers statiques » Cloudflare : une étape d'envoi en moins, et le déploiement marche de partout.

### Reste à faire côté Charles

Voir le compte rendu et le README (chapitres 3 et 4) : comptes Cloudflare et Brevo, clé Anthropic, secrets, serveur du robot, téléphone et eSIM de Serge, listes (utilisateurs, chantiers), ajout de Serge au groupe.
