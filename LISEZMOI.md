# Cap Comète : le jeu et les duels, en un seul service

Ce dossier contient tout : le jeu (`jeu/`) et un petit serveur (`serveur.js`) qui sert les fichiers
relie deux joueurs pendant un duel et tient les comptes et le classement (`comptes.js`). La base est un simple
fichier SQLite, rangé dans un volume : aucun autre service à installer.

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
4. Domaines : ajoute ton sous-domaine, service `cap-comete`, port `3000`, HTTPS activé.
5. **Deploy**. Si tu ajoutes ou changes le domaine après coup, redéploie.

Le HTTPS est obligatoire : sans lui, ni installation sur l'écran d'accueil, ni mode hors ligne.

Pour vérifier : `https://ton-domaine/duel/etat` doit répondre `{"ok":true,"salons":0}`.

- Il n'y a pas de `ports` dans le fichier : Traefik joint le service par le réseau de Dokploy, qui l'ajoute tout seul.
- Le site répond une dizaine de secondes après le démarrage, une fois le contrôle de santé passé.
- Garde **une seule instance** : les duels en cours vivent dans la mémoire du service.
- Les comptes et le classement sont dans le volume `donnees`, créé tout seul. Il survit aux redéploiements, mais **ne le
  supprime pas**, et pense à le sauvegarder (Dokploy > Volume Backups).

## Essayer sur ton ordinateur

```sh
docker compose build
docker compose run --rm -p 3000:3000 cap-comete
```

Puis ouvre `http://localhost:3000`.

## Installer le jeu sur un téléphone

À la première visite sur iPhone, iPad ou Android, un guide s'affiche avant le jeu, avec les étapes propres au système
et au navigateur. On le retrouve ensuite dans **Journal > Installer l'appli**. Sur ordinateur, il ne s'affiche pas.

## Jouer un duel

1. Les deux joueurs ouvrent la même adresse.
2. L'un touche **Duel à deux**, puis **Créer un duel**.
3. L'autre ouvre le lien reçu, ou tape le code à 4 lettres.

## Comptes et classement

Le compte est facultatif : un pseudo et un mot de passe, sans adresse e-mail. Il garde toute la partie (records, mondes,
robots) et la rend sur n'importe quel appareil. Les records des joueurs qui ont un compte entrent au classement.

Sans e-mail, un joueur ne peut pas récupérer seul un mot de passe perdu. Dans le terminal du service (Dokploy) :

```sh
node comptes.js mdp PSEUDO        # affiche un nouveau mot de passe à lui donner
node comptes.js supprimer PSEUDO  # efface le compte et ses scores (tricheur, pseudo déplacé…)
```

Les scores sont calculés par le téléphone du joueur : le serveur écarte les valeurs impossibles, mais un tricheur
motivé peut en inventer un crédible.

## Mettre à jour

Remplace les fichiers du dépôt par ceux de la nouvelle version, puis `git add -A`, `git commit` et `git push`.
Dokploy redéploie tout seul si l'Auto Deploy est activé, sinon touche **Deploy**.

Les joueurs voient « Nouvelle version : mettre à jour ». Les deux joueurs d'un duel doivent avoir la même version :
sinon le jeu le leur dit. Un redéploiement coupe les duels en cours.

## Réglages (onglet Environment de Dokploy, tous facultatifs)

| Nom | Rôle | Valeur par défaut |
|---|---|---|
| `PROXY` | `0` si le serveur est exposé directement, sans Traefik devant lui | `1` |
| `DONNEES` | Dossier de la base des comptes | `/donnees` (Docker), sinon `./donnees` |
| `ORIGINES` | Autres sites autorisés à ouvrir des duels, séparés par des virgules | vide |

## Crédits

Musique jouée avec les banques VSCO 2 Community Edition et VCSL de Versilian Studios (domaine public, CC0). Mélodies originales.
Three.js (MIT), polices Bowlby One et Figtree (OFL) : licences dans `jeu/lib` et `jeu/polices`.
