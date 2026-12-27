# railsbox

*English version → [README.en.md](README.en.md)*

[![Try with railsbox](https://pinfada.github.io/railsbox-demo/badge.svg)](https://pinfada.github.io/railsbox-demo/)

**Transformez votre application Rails en démo partageable par URL.** Chaque visiteur dispose de sa propre instance temporaire dans son navigateur. GitHub Actions prépare l’application et GitHub Pages sert les fichiers. Vous n’avez aucun serveur Rails à maintenir.

**[Essayer Railsbox](https://pinfada.github.io/railsbox-demo/)** · **[Découvrir 4 applications Rails en fonctionnement](docs/galerie.md)** · [Vérifier mon projet](#démarrer-en-5-minutes)

Dans la démo, cliquez sur **Créer un billet**, saisissez un titre et un texte, puis choisissez **Enregistrer**. Le premier démarrage peut prendre plusieurs dizaines de secondes.

**À savoir avant de commencer** — SQLite et PostgreSQL sont pris en charge. La démo fonctionne sans réseau sortant ni WebSockets. Les visiteurs peuvent consulter les fichiers embarqués. [Vérifier les limites](docs/compatibilite.md).

---

## Je veux…

| Je veux…                                       | Aller vers                                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Essayer railsbox                               | **[la démonstration](https://pinfada.github.io/railsbox-demo/)**                                                        |
| Publier mon application open source            | **[Démarrer en 5 minutes](#démarrer-en-5-minutes)** ci-dessous                                                          |
| Publier depuis un dépôt privé                  | **[Guide dépôt privé](docs/depot-prive.md)**                                                                            |
| Vérifier si mon application est compatible     | **[Compatibilité](docs/compatibilite.md)**                                                                              |
| Configurer PostgreSQL, les seeds ou les assets | **[Configuration](docs/configuration.md)**                                                                              |
| Comprendre les limites et la sécurité          | **[Modèle de menace](SECURITY.md)**                                                                                     |
| Savoir ce que coûte le chargement              | **[Performances](docs/performances.md)**                                                                                |
| Poser une question                             | **[Discussions · Q&A](https://github.com/pinfada/railsbox/discussions/categories/q-a)**                                 |
| Montrer ma sandbox                             | **[Discussions · Show and tell](https://github.com/pinfada/railsbox/discussions/categories/show-and-tell)**             |
| Contribuer                                     | **[Guide de contribution](CONTRIBUTING.md)**                                                                            |

---

## Démarrer en 5 minutes

### 1. Lancer le diagnostic

Le modèle convient à un dépôt GitHub avec `Gemfile` et `Gemfile.lock` à la racine. Il faut pouvoir ajouter un workflow sur la branche par défaut et lancer GitHub Actions. Pour une application en sous-dossier, indiquez le même `app-path` dans les trois appels Railsbox du [modèle](docs/sandbox.yml).

1. Dans votre dépôt Rails, ouvrez **Add file → Create new file** et nommez le fichier `.github/workflows/sandbox.yml`.
2. Copiez le [modèle complet](docs/sandbox.yml) et intégrez-le à la branche par défaut. Si un fichier existe déjà, comparez les deux avant toute modification.
3. Dans **Actions → Railsbox → Run workflow**, laissez les deux cases décochées. Ce premier essai lit les fichiers sans installer de dépendances ni publier.
4. Lisez **Prochaine étape** dans le résumé. Pour une exigence Ruby `3.4.3`, choisissez le tag `3.4` et relancez le diagnostic. Gardez cette base lors des étapes suivantes. Si aucune base ne convient, consultez la [compatibilité](docs/compatibilite.md) avant de modifier le Gemfile.

<details>
<summary>Installer depuis un terminal avec Git et Node.js 22 ou plus récent</summary>

Depuis le dossier parent du projet, remplacez `mon-app` par son nom. La première commande Node ne modifie rien. La seconde crée le workflow si le diagnostic passe et si le fichier est absent.

```sh
git clone --depth 1 https://github.com/pinfada/railsbox.git
node railsbox/tools/demarrer.mjs ./mon-app
node railsbox/tools/demarrer.mjs ./mon-app --installer
```

Si le diagnostic propose une autre base, ajoutez par exemple `--base 3.4` aux deux commandes Node. Relisez le fichier créé, intégrez-le à la branche par défaut puis reprenez au point 3. L’outil local suppose une application à la racine du dépôt.

</details>

### 2. Construire puis publier

| Dans Run workflow | Résultat attendu |
| --- | --- |
| Aucune case | Diagnostic en lecture seule. Dépliez le rapport pour les avertissements. |
| **Construire sans publier** uniquement | Construction complète sans écriture sur `gh-pages`. En cas d’échec, appliquez le remède du résumé avant de relancer. |
| **Publier** uniquement | Nouvelle construction, remplacement de `gh-pages` et vérification de la version servie. |

Comptez environ neuf minutes par construction, hors file d’attente. La taille et le coût dépendent du projet et de votre forfait Actions. Le test de construction est facultatif. Cocher les deux cases interrompt le lancement.

> **Avant de publier**, vérifiez que chacun peut lire vos sources Rails, les données initiales et la mémoire embarquée. Retirez les secrets, utilisez des clés jetables et des données fictives. Chaque publication remplace entièrement `gh-pages`. Si cette branche héberge déjà un site ou si le dépôt est privé, choisissez une [vitrine séparée](docs/depot-prive.md). Consultez le [modèle de menace](SECURITY.md).

### 3. Vérifier et partager

| Ce que vous voyez | Action suivante |
| --- | --- |
| **Railsbox** est absent de l’onglet Actions | Vérifiez le chemin du fichier, la branche par défaut et l’autorisation des workflows réutilisables. |
| **Construction réussie** | Si vous avez choisi de publier, attendez le résultat du job `pages`. |
| **Publication en attente** ou 404 | Dans **Settings → Pages**, choisissez **Deploy from a branch → gh-pages → / (root) → Save**. Attendez la fin du déploiement puis cliquez sur **Re-run failed jobs**. |
| 403 ou autorisation refusée | Vérifiez les règles Actions du dépôt, `contents: write` pour la publication et `pages: write` pour le job Pages. |
| Ancienne version ou domaine personnalisé | Vérifiez la source et l’adresse indiquées dans Settings → Pages. Le contrôle automatique vise l’adresse GitHub Pages standard. |
| **Fichiers de la démo vérifiés** | Ouvrez l’URL en navigation privée, attendez le premier écran interactif et essayez une action. Copiez ensuite le lien et le badge Markdown du résumé. |

Le modèle demande une [construction Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) après le push, sans changer les réglages de votre site. Il compare la page, la configuration et le badge aux fichiers construits. Vous validez le démarrage de Rails dans le navigateur.

**Aperçu facultatif.** Placez `railsbox-preview.jpg` à la racine de l’application avant la construction (JPEG de 200 Kio maximum, sans données sensibles ni métadonnées).

Les références `@main` évoluent. Pour figer votre intégration, utilisez une même révision contenant les trois workflows réutilisables et alignez `railsbox-ref` sur celle-ci dans les quatre appels du modèle, vérification Pages comprise. [Configuration avancée](docs/configuration.md).

---

## Compatibilité, en un coup d'œil

|                          |                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| **Ruby** | 3.3.12 (`3.3-r2`, `3.3-r3`), 3.4.3 (`3.4`), 4.0.3 (`4.0`), 4.0.10 (`4.0.10`) |
| **Bases de données**     | SQLite et PostgreSQL ; MySQL/MariaDB refusé avec un rapport explicite                                  |
| **Gestionnaires front**  | npm, pnpm et yarn via Corepack ; Bun 1.4 depuis `bun.lock` ou `bun.lockb`                               |
| **Assets**               | importmap, Propshaft, Sprockets, Tailwind, dart-sass, chaînes npm (esbuild, cssbundling, jsbundling)   |
| **Non pris en charge**   | réseau sortant, ActionCable et WebSockets                                                              |

Le détail, les révisions de base et ce qui demande une adaptation de votre code :
« [Compatibilité](docs/compatibilite.md) ».

---

## Limites essentielles

- **Tout l'artefact est public.** L'image disque et l'instantané mémoire sont
  téléchargeables par n'importe qui, et le visiteur est root dans sa VM.
  N'embarquez jamais de vrais secrets ni de vraies données
  ([`SECURITY.md`](SECURITY.md)).
- **Le temps de démarrage varie.** Environ 20–25 s pour la démonstration de
  référence. Une grosse application Rails 8/PostgreSQL a demandé 266 s au
  premier boot émulé, puis 22 s depuis son instantané pré-calculé. C'est la
  restauration publiée qu'utilise le visiteur ; un boot à froid reste un outil
  de diagnostic.
- **Aucun réseau sortant.** Une gem qui appelle un service distant au démarrage
  échouera ; l'analyse le signale avant la construction.
- **Aucune persistance partagée.** Chaque visiteur écrit dans sa copie, qui
  disparaît avec l'onglet. `F5` remet tout à zéro.
- **Ce n'est pas un hébergement de production.** railsbox sert à _montrer et
  faire essayer_, jamais à _opérer_.

---

## Documentation et communauté

| Page                                                                          | Ce qu'on y trouve                                                                  |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **[Configuration](docs/configuration.md)**                                     | `railsbox.yml`, entrées du workflow, PostgreSQL, seeds, auto-connexion, paquets     |
| **[Compatibilité](docs/compatibilite.md)**                                     | ce qui passe, ce qui est refusé, les limites du modèle                              |
| **[Performances](docs/performances.md)**                                       | ce que le visiteur télécharge, mesures par moteur et sous processeur bridé          |
| **[Dépôt privé](docs/depot-prive.md)**                                         | dépôt vitrine, clé de déploiement, coût des minutes Actions                         |
| **[Pour qui c'est fait](docs/usages.md)**                                      | les profils visés, et ce que railsbox n'est pas                                     |
| **[Applications à SPA](docs/spa.md)**                                          | React/Vue/Vite sous un préfixe d'URL, auto-connexion par jeton                       |
| **[Assets](docs/assets.md)**                                                   | Tailwind, dart-sass, chaînes npm : pourquoi un étage amd64                          |
| **[Fonctionnement](docs/fonctionnement.md)**                                   | modèle d'exécution, trajet d'une requête, cache des artefacts                       |
| **[Architecture du code](docs/architecture.md)**                               | par où commencer à lire les 17 000 lignes                                            |
| **[Développement](docs/developpement.md)**                                     | tester en local, republier la base, construire à la main                            |
| **[Retour d'expérience](docs/retour-experience.md)**                           | les défis résolus — la mémoire du projet                                             |
| **[Décisions (ADR)](docs/decisions/)**                                         | pourquoi les choix structurants ont été faits                                        |
| **[Modèle de menace](SECURITY.md)**                                            | ce qui est protégé, ce qui ne l'est pas                                              |
| **[Adoption](docs/adoption.md)** · **[Utilisateurs](docs/utilisateurs.md)**     | sandboxes détectées, et la liste tenue à la main                                     |
| **[Contribuer](CONTRIBUTING.md)** · **[Premières contributions](docs/premieres-contributions.md)** | comment aider
| **[Code de conduite](CODE_OF_CONDUCT.md)** | ce qu'on attend de chacun dans les espaces du projet                                                                        |

**[Q&A](https://github.com/pinfada/railsbox/discussions/categories/q-a)** pour
une question,
**[Show and tell](https://github.com/pinfada/railsbox/discussions/categories/show-and-tell)**
pour montrer une sandbox. Une faille se signale en privé (onglet Security),
jamais par une issue publique — voir [`SECURITY.md`](SECURITY.md).

---

## Licences tierces

railsbox est sous licence MIT ([`LICENSE`](LICENSE)). Il vendorise l'émulateur
[v86](https://github.com/copy/v86) (BSD 2-Clause,
[`public/vendor/v86/LICENSE`](public/vendor/v86/LICENSE)) et les firmwares qu'il
embarque : SeaBIOS (`seabios.bin`, LGPLv3) et le VGABIOS de Bochs
(`vgabios.bin`, LGPL). Les rootfs publiés dans `railsbox-assets` contiennent des
logiciels libres (Linux, Ruby, Rails…) sous leurs licences respectives.
