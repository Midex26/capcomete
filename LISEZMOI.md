# Cap Comète : le jeu, les duels, les comptes et le classement

Ce dossier contient tout : le jeu (`jeu/`), un petit serveur (`serveur.js`) qui sert les fichiers et relie deux joueurs
pendant un duel, et les comptes avec le classement (`comptes.js`), rangés dans une base Postgres.

## Mettre en ligne avec Dokploy (Docker Compose)

Dans Dokploy, un service Compose se déploie depuis un dépôt Git : le zip n'est accepté que pour les Applications.

1. Crée un dépôt GitHub vide et privé, puis envoie ce dossier dedans :

   ```sh
   cd cap-comete
   git init -b main && git add . && git commit -m "Cap Comète"
   git remote add origin git@github.com:TON-COMPTE/cap-comete.git
   git push -u origin main
   ```

2. Dans Dokploy : **Create Service > Compose**, type **Docker Compose** (pas Stack).
3. Source : ton dépôt, branche `main`, Compose Path `./docker-compose.yml`.
4. Onglet **Environment** : ajoute `MDP_BASE=` suivi d'un long mot de passe, en lettres et chiffres. Sans lui, le
   déploiement s'arrête. Garde-le : Postgres le retient au premier démarrage, le changer ici ensuite ne suffit pas.
5. Domaines : ajoute ton sous-domaine, service `cap-comete`, port `3000`, HTTPS activé.
6. **Deploy**. Si tu ajoutes ou changes le domaine après coup, redéploie.

Le HTTPS est obligatoire : sans lui, ni installation sur l'écran d'accueil, ni mode hors ligne.

Pour vérifier : `https://ton-domaine/duel/etat` doit répondre `{"ok":true,"salons":0}`.

- Il n'y a pas de `ports` dans le fichier : Traefik joint le service par le réseau de Dokploy, qui l'ajoute tout seul.
- Le site répond une dizaine de secondes après le démarrage, une fois le contrôle de santé passé.
- Garde **une seule instance** : les duels en cours vivent dans la mémoire du service.
- Les comptes, les parties et le classement sont dans le volume `base`, sur ton serveur. Il reste en place à chaque
  redéploiement, mais **ne le supprime pas** : rien d'autre ne garde ces données.
- Si la base est en panne, le jeu et les duels marchent quand même.

## La boutique

Le joueur gagne un éclat tous les 25 points de lumière rapportés, et les dépense contre des chapeaux, des lunettes et des
accessoires de dos. Il n'y a pas d'argent réel. Le solde n'est écrit nulle part : il se déduit des points gagnés et des
achats, donc réunir la partie de deux appareils ne fait rien perdre. Les prix sont dans `PRIX`, dans `jeu/index.html` ;
un nouvel accessoire s'ajoute toujours à la fin de son rayon (`ACC`), avec `LOOK` et `PRIX` augmentés d'autant.

## Essayer sur ton ordinateur

```sh
export MDP_BASE=essai
docker compose build
docker compose run --rm -p 3000:3000 cap-comete
```

Puis ouvre `http://localhost:3000`.

## Installer le jeu sur un téléphone

À la première visite sur iPhone, iPad ou Android, un guide s'affiche avant le jeu, avec les étapes propres au système
et au navigateur. On le retrouve ensuite dans **Plus > Installer l'appli**. Sur ordinateur, il ne s'affiche pas.

## Jouer un duel

1. Les deux joueurs ouvrent la même adresse.
2. L'un touche **Duel**, puis **Créer un duel**.
3. L'autre ouvre le lien reçu, ou tape le code à 4 lettres.

## Personnaliser son robot

Le bouton **Robot** ouvre l'atelier : couleurs, yeux, chapeau, visage, dos et formes, avec un tirage au hasard. L'allure
suit le joueur en course, en duel, au classement et dans son compte.

## Comptes et classement

Le jeu propose un compte au lancement, une fois par jour, à qui n'en a pas. Il reste facultatif : un pseudo et un mot de passe, sans adresse e-mail. Il garde toute la partie (records, mondes,
robots) et la rend sur n'importe quel appareil. Les records des joueurs qui ont un compte entrent au classement.

Sans e-mail, un joueur ne peut pas récupérer seul un mot de passe perdu. Dans le terminal du service `cap-comete` (Dokploy) :

```sh
node comptes.js mdp PSEUDO        # affiche un nouveau mot de passe à lui donner
node comptes.js supprimer PSEUDO  # efface le compte et ses scores (tricheur, pseudo déplacé…)
```

Les scores sont calculés par le téléphone du joueur : le serveur écarte les valeurs impossibles, mais un tricheur
motivé peut en inventer un crédible.

## Mettre à jour

Remplace les fichiers du dépôt par ceux de la nouvelle version, puis `git add -A`, `git commit` et `git push`.
Dokploy redéploie tout seul si l'Auto Deploy est activé, sinon touche **Deploy**.

Le jeu se met à jour tout seul chez les joueurs, dès qu'ils sont à l'accueil (jamais en pleine course ni en duel). Les deux joueurs d'un duel doivent avoir la même version :
sinon le jeu le leur dit. Un redéploiement coupe les duels en cours.

## Réglages (onglet Environment de Dokploy, facultatifs sauf `MDP_BASE`)

| Nom | Rôle | Valeur par défaut |
|---|---|---|
| `PROXY` | `0` si le serveur est exposé directement, sans Traefik devant lui | `1` |
| `MDP_BASE` | Mot de passe de la base (**obligatoire**) | aucune |
| `ORIGINES` | Autres sites autorisés à ouvrir des duels, séparés par des virgules | vide |

## Crédits

Musique jouée avec les banques VSCO 2 Community Edition et VCSL de Versilian Studios (domaine public, CC0). Mélodies originales.
Three.js (MIT), polices Bowlby One et Figtree (OFL) : licences dans `jeu/lib` et `jeu/polices`.
