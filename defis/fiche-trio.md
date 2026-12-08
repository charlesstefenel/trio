# Fiche Trio — état au 8 décembre 2026

## Ce que c'est
Trio est une application web où Charles Stefenel (Groupe STB, BTP, Toulouse) dirige un échange entre Claude (Anthropic) et ChatGPT (OpenAI). Il joue le rôle de chef d'orchestre : il fixe un défi (sujet, objectif, format, domaine confié à chaque IA), donne des consignes et retient les meilleures idées. Les deux IA se challengent pour produire un livrable. Il l'utilise surtout sur iPhone, et aussi sur ordinateur.

## Architecture et contraintes
- Une seule page HTML statique, hébergée sur GitHub Pages. Aucun serveur, aucun abonnement.
- Appels directs du navigateur vers les API Anthropic et OpenAI, avec les clés API de Charles, facturées à l'usage. Les clés restent dans le navigateur de chaque appareil.
- Synchronisation iPhone ↔ ordinateur par un dépôt GitHub privé (défis, pièces jointes, mémoire), avec un jeton personnel.
- Charte graphique Groupe STB : Vert ETB, anthracite, Montserrat, angles droits.
- Contrainte forte : toute amélioration doit rester sans serveur et sans coût fixe. Seul le coût des appels API est accepté, et il doit rester maîtrisé.

## Fonctions actuelles
- Défis : titre, objectif, format (défi croisé, débat contradictoire, co-construction, revue critique, brainstorm), domaine de chaque IA, duos de rôles prêts à l'emploi, longueur des réponses (court, normal, long).
- Pupitre :
  - consignes rapides : libre, proposer, challenger, contre-argumenter, approfondir, livrable, synthétiser ;
  - envoi à Claude, à ChatGPT ou aux deux ;
  - débat automatique sur N allers-retours ;
  - arrêt automatique après X échanges ou X dollars ;
  - « Partition complète » : les deux IA répondent à l'aveugle, puis ChatGPT critique, Claude fusionne et une conclusion termine ;
  - intervention du chef dans le fil.
- Messages : réponses en direct (streaming), mise en forme (titres, listes, tableaux), étoile « retenir », copier, retirer, relancer en cas d'erreur.
- Partition : une portée à 3 lignes qui montre qui a parlé quand. Chaque note est cliquable.
- Pièces jointes : images, PDF, Word, Excel, textes, et liens web résumés par Claude. Chaque pièce peut être activée ou désactivée.
- Mémoire : une mémoire commune et une mémoire propre à chaque IA, envoyées à chaque appel. Le bouton « Mémoriser ce défi » fait proposer par Claude les points à retenir.
- Coûts : compteur estimé par message, par défi et au total. Les prix sont réglables.
- Réglages : modèle et niveau de réflexion de chaque IA, test des connexions.
- Écran maintenu allumé pendant un débat, nouvelles tentatives automatiques en cas de coupure réseau, installation sur l'écran d'accueil de l'iPhone.
- Export et import JSON, compte rendu copiable.
- Mode Terrain anti-perte : texte enregistré pendant l'écriture, bouton « Reprendre » qui complète une réponse coupée sans la repayer, renvoi automatique au retour du réseau, suite du débat conservée.
- Coûts maîtrisés : cache des pièces jointes d'une heure, résumé automatique du débat au-delà de 8 messages (modifiable), alerte avant un envoi de plus de 0,50 $, mode Éco (Claude Sonnet + GPT-5 mini, réponses courtes).
- Express chantier : CR de visite, mail de retard, point sécurité, fiche aléa. Fiches chantier mémorisées. Claude rédige, ChatGPT relit, Claude finalise. Plafond de 1 $. Lien direct `#express=cr&chantier=Nom`.
- Livrable : messages ★ assemblés et réordonnés, export Word ou PDF sur le papier en-tête Groupe STB ou ETB (au choix à chaque export), partage iPhone, copie du texte.
- Synchronisation iPhone ↔ ordinateur par un dépôt GitHub privé, chiffrée (AES-256, phrase secrète), fusion message par message.

## Limites connues
- Si l'iPhone se verrouille, la réponse en cours s'arrête ; elle se reprend ensuite d'un bouton.
- Le compteur de coût est une estimation.
- Les IA n'ont pas de recherche web libre : Claude lit seulement les liens fournis.
- Une seule personne utilise l'outil : pas de partage avec des collègues.
- Pas de recherche dans les anciens défis.
