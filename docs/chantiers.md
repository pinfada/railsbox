# Pistes de contribution

Ces notes conservent le contexte des décisions. Certaines pistes ont avancé depuis leur rédaction. Par exemple, la CI teste désormais pnpm, la construction accepte `railsbox-repo` et la documentation existe en anglais. Commencez par [le guide de contribution](../CONTRIBUTING.md) puis vérifiez ce qui reste à faire dans les [issues](https://github.com/pinfada/railsbox/issues) ou les [discussions](https://github.com/pinfada/railsbox/discussions/categories/ideas).

## Prérequis pour reproduire les essais

- **Node seul** — `npm ci` suffit, aucun artefact, aucune VM.
- **Navigateur** — plus `npx playwright install --with-deps chromium`.
- **Docker + WSL2/Linux root** — construction d'un disque applicatif, ~1 h de
  machine pour un cycle complet.

---

## 1. Un banc d'essai pour une chaîne npm réelle

**Coût** : moyen · **Prérequis** : Docker + WSL2/Linux root (ou patience : la CI
le rejoue)

### Contexte

Le panel de variantes couvre quatre chemins de construction — sqlite3/i386,
PostgreSQL, Tailwind (gem à binaire), dart-sass (gem sans aucun binaire i386).
Aucun n'a de `package.json` : les quatre entrées de
`tests/panel-variantes.test.mjs` portent `npm: false`.

Or `tools/detect/assets.mjs` sait déjà classer une chaîne npm (`npmInstallCommand`
choisit `npm ci` ou `npm install` selon le verrou), `assets-amd64.Dockerfile`
sait la faire tourner, et `KNOWN_BUILD_SCRIPTS` liste `build`, `build:css`,
`build:js`. **Tout ce code existe et n'est prouvé par aucun banc d'essai** — un
chemin non exercé est un chemin qui casse en silence, et il casse chez un
mainteneur tiers, une heure après le début de sa construction.

### Fichiers concernés

- `tools/demo-app/demo-esbuild/` (nouvelle surcouche : `Gemfile`,
  `Gemfile.lock`, `package.json`, `package-lock.json`, `app/javascript/`)
- `tools/demo-app/preparer-demo-esbuild.sh` (sur le modèle de
  `preparer-demo-tailwind.sh`)
- `tests/panel-variantes.test.mjs` (cinquième entrée du tableau `PANEL`, avec
  `npm: true` et `scripts: ["build"]`)
- `tests/integration/vm-esbuild.it.mjs` (sur le modèle de `vm-tailwind.it.mjs`)
- `.github/workflows/valider-variantes.yml` (entrée de matrice)

### Critère de réussite

`npm test` fige le manifeste attendu de la nouvelle variante, et le test
d'intégration prouve que le **bundle produit par esbuild sur l'étage amd64** est
bien servi par la VM — comme `vm-tailwind.it.mjs` prouve la présence de
`tracking-[0.35em]` dans le CSS servi. Le test doit vérifier un symbole qui
n'existe QUE si le bundler a tourné, pas la simple présence d'un fichier.

---

## 2. Développer sans construire une image de 1,4 Go

**Coût** : moyen · **Prérequis** : Node seul, puis un navigateur pour vérifier

### Contexte

Aujourd'hui, pour voir la coquille booter en local, il faut construire un
disque applicatif : Docker, WSL2, root, une heure. Rien ne permet de
**récupérer les artefacts déjà publiés**, alors que la CI le fait à chaque
construction : `tools/build-v86-image/assemble-artifact.mjs` réassemble un
artefact depuis ses morceaux zstd publiés, et `curl` suffit pour le noyau,
l'initrd et l'instantané.

Cette absence est la plus grosse marche à l'entrée du projet. Elle a un
corollaire mesurable : `tests/e2e/vm-disks.mjs` exige encore
~~`jiyufit.ext2` et `jiyufit-state.bin`, des noms de la voie monolithique~~ (corrigé : le portail lit désormais `v86-config.json` — voir `tests/e2e/vm-disks.mjs`) — anciennement des noms de la voie monolithique
héritée. Autrement dit, **même avec des artefacts découpés valides,
`tests/e2e/vm-boot.e2e.spec.mjs` s'ignore** — et un test ignoré ressemble trait
pour trait à un test réussi. (Second volet corrigé le 2026-08-17 : le portail
acceptait les chemins relatifs de la publication mais pas les chemins absolus
qu'écrit une construction locale, ce qui suffisait à faire s'ignorer toute la
suite VM chez le contributeur qui venait pourtant de tout construire.)

Deux pièges à traiter, sans quoi le script ne servira à rien :

- la configuration publiée référence le rootfs de base en **URL absolue
  cross-origin**, alors que `public/index.html` déclare `connect-src 'self'` :
  la CSP bloquera les XHR de v86 avant même le CORS.
  `tools/build-v86-image/autoriser-origine-base.mjs` fait exactement cette
  ouverture pour les sandboxes publiées ; il est réutilisable ici ;
- le rootfs réassemblé pèse 1,4 Go sur le disque. C'est le prix à payer sans
  Docker — l'annoncer clairement vaut mieux que le laisser découvrir.

### Fichiers concernés

- `tools/recuperer-artefacts.mjs` (à créer)
- `tools/build-v86-image/assemble-artifact.mjs`,
  `tools/build-v86-image/autoriser-origine-base.mjs` (réutilisés)
- `tests/e2e/vm-disks.mjs` (reconnaître les artefacts découpés en plus des noms
  hérités)
- `CONTRIBUTING.md`, `docs/developpement.md` (la procédure)

### Critère de réussite

Depuis un clone neuf, sans Docker : une seule commande peuple `public/disks/`
depuis une sandbox publiée, puis `npm start` mène aux quatre badges verts, et
`npm run test:e2e` **exécute** `vm-boot.e2e.spec.mjs` au lieu de l'ignorer. Le
script doit refuser proprement — message et code de sortie — si l'URL ne porte
pas de `disks/v86-config.json`.

---

## 3. Construire une sandbox depuis un fork

**Coût** : petit · **Prérequis** : Node seul, plus un fork pour l'essai

### Contexte

`construire-sandbox.yml` récupère le code de railsbox par un
`actions/checkout` figé sur `repository: pinfada/railsbox`. L'entrée
`railsbox-ref` ne choisit donc qu'une **référence de ce dépôt-là** : un
contributeur qui modifie la coquille ou le proxy ne peut pas construire une
sandbox avec son propre code, donc ne peut pas jouer la recette en ligne sur son
changement.

C'est un plafond dur : la recette en ligne est la seule vérification qui ait
jamais trouvé les défauts de publication (référence absolue hors du site, CSP
qui bloque l'origine de la base, préflight refusé en 405, cookie qui ne circule
plus). La rendre inaccessible aux contributeurs revient à réserver au mainteneur
la seule preuve qui compte.

Le correctif tient en une entrée `railsbox-repo` par défaut à
`pinfada/railsbox`, assainie comme les autres entrées du workflow — celles-ci
sont écrites dans le fichier d'environnement d'un job qui porte
`contents: write`, et le workflow explique en commentaire pourquoi `tr -c` y est
appliqué.

### Fichiers concernés

- `.github/workflows/construire-sandbox.yml`
- `.github/workflows/sandbox-demo.yml`
- `.github/PULL_REQUEST_TEMPLATE.md` (la réserve qui y figure disparaît)
- `docs/configuration.md`, `docs/configuration.en.md` (entrées du workflow)

### Critère de réussite

Depuis un fork, « Sandbox de démonstration » avec `railsbox-repo` pointant sur
le fork et `target-repo` laissé vide publie sur le `gh-pages` du fork une
sandbox **construite avec le code du fork**, et
`RAILSBOX_SANDBOX_URL=… npm run test:live` est vert dessus. Le défaut par défaut
reste inchangé pour tous les mainteneurs existants.

---

## 4. Classer les échecs de construction que personne n'explique

**Coût** : petit à moyen, par incréments · **Prérequis** : Node seul

### Contexte

`tools/build-v86-image/classifier-echec.mjs` transforme cinq cents lignes de
journal Docker en catégorie, code, remède et extrait probant. Il couvre onze
familles — analyse, dépendance système, image de base, bundle, assets, base de
données, tâche Rails, volumétrie, instantané, publication, infrastructure — et
une douzième, `INCONNU: "inexpliqué"`, qui est l'aveu d'échec du dispositif.

Chaque journal réel tombé dans « inexpliqué » est un chantier autonome de
quelques dizaines de lignes : un motif, un code, un remède à l'impératif, un
test. C'est le point d'entrée le plus court du dépôt, et le plus directement
utile à un mainteneur tiers — un diagnostic qui constate sans dire quoi faire
le renvoie au journal, c'est-à-dire au point de départ.

Une variante de ce chantier vaut mieux que lui : **remonter le diagnostic en
amont**, quand la détection dispose déjà de l'information. Le premier
intégrateur tiers l'a démontré sur `bundle-version-ruby` — un
`Bundler::RubyVersionMismatch` classé correctement, mais neuf minutes après le
début de la construction, alors que `tools/detect` connaissait la contrainte du
Gemfile et que la table `BASE_RUBY_VERSIONS` (`tools/detect/bases.mjs`) connaît
le Ruby de la base. Le cas est désormais refusé avant le premier `docker build`
(`ruby-version-incompatible`), et le motif du classifieur ne sert plus que de
filet pour les contraintes qu'aucune analyse statique ne voit. Quand un code
d'échec aval peut devenir un refus amont, c'est ce qu'il faut faire : un remède
lu en dix secondes vaut mieux que le même remède lu après neuf minutes.

### Fichiers concernés

- `tools/build-v86-image/classifier-echec.mjs` (`CATEGORIES`, `REMEDES`, motifs)
- `tests/classifier-echec.test.mjs`

### Critère de réussite

Un extrait de journal réel (anonymisé) qui produisait « inexpliqué » produit
désormais une catégorie et un remède **actionnable en une ou deux phrases**, et
le test porte cet extrait. Le remède doit nommer le fichier ou la commande à
changer ; « vérifiez votre configuration » n'en est pas un.

---

## 5. Firefox et WebKit : mesurer, puis décider

**Coût** : moyen · **Prérequis** : navigateur (les trois moteurs Playwright)

### Contexte

L'ADR 0004 se termine par une ligne sèche : « Reste non mesuré : les navigateurs
autres que Chromium. » Le point de vigilance n'a pas bougé. `tests/moteurs.mjs`
prévoit pourtant déjà l'élargissement (`RAILSBOX_MOTEURS=tous`), et
`verifier-sandbox.yml` sait installer les trois moteurs à la demande — mais le
passage hebdomadaire reste sur Chromium, et personne n'a écrit ce qui diverge.

Une divergence est même connue d'avance et non mesurée : le Cookie Store API
(`self.cookieStore`), que `sw-proxy.js` utilise pour relire les cookies posés en
JavaScript par l'application, n'existe ni sur Firefox ni sur WebKit. Le code
retombe alors sur le bocal seul — dégradation assumée, mais dont l'effet réel
sur une application ordinaire n'a jamais été observé.

### Fichiers concernés

- `tests/e2e/*.e2e.spec.mjs`, `tests/live/sandbox-publiee.live.spec.mjs`
- `tests/moteurs.mjs`
- `.github/workflows/ci.yml`, `.github/workflows/verifier-sandbox.yml`
- `README.md` § « Limites connues », `docs/decisions/0004-…` (point de vigilance)

### Critère de réussite

Un tableau moteur par moteur : ce qui passe, ce qui échoue, et pour chaque échec
soit un correctif, soit une limite écrite dans « Limites connues » du README —
pas un test désactivé en silence. Si les trois moteurs passent, la CI gagne une
matrice ; sinon, le README gagne une phrase honnête.

---

## 6. Mesurer sur un vrai téléphone

**Coût** : petit en code, réel en matériel · **Prérequis** : deux téléphones

### Contexte

Le README annonce un boot mobile de 21 à 26 secondes — **mesuré en émulation de
bureau**. Il le dit lui-même et en tire la bonne conclusion : « Comptez le
mobile comme praticable, pas comme garanti. » Deux inconnues restent entières :
un processeur de téléphone réel est plus lent qu'un émulateur de bureau, et la
mémoire d'un onglet mobile est arbitrée par le système, qui peut tuer l'onglet
au moment précis où l'instantané de plusieurs centaines de mégaoctets est
restauré. Le découpage de l'instantané (ADR 0003, 2026-08-17) a fait baisser ce
pic de 100 à 155 Mo sur la démonstration, mesuré dans un Chromium de bureau —
c'est autant de marge gagnée, pas une garantie : seule une mesure sur appareil
réel dira si elle suffit.

C'est le chantier le moins technique et l'un des plus utiles : il ne demande pas
de lire le code, il demande un appareil et une méthode.

### Fichiers concernés

- `tests/e2e/coquille-mobile.e2e.spec.mjs` (ce qui est déjà vérifié en émulation)
- `README.md` / `README.en.md` § « Ce que verront vos visiteurs »

### Critère de réussite

Un tableau de mesures reproductibles : appareil, système, navigateur, temps
jusqu'au badge « Serveur HTTP » vert, et comportement de l'onglet après un
passage en arrière-plan (la VM se met en veille — `public/shared/veille.js` —
mais l'onglet lui-même peut être évincé). Au moins un appareil de milieu de
gamme, pas seulement un modèle récent. La phrase « non mesuré » du README est
remplacée par des chiffres, ou confirmée avec sa raison.

---

## 7. Rendre le projet lisible sans lire le français

**Coût** : moyen · **Prérequis** : Node seul

### Contexte

Le produit s'adresse à des mainteneurs Rails du monde entier — le badge dit
« Try with railsbox », et `README.en.md` existe pour eux. Mais tout le reste du
raisonnement est en français : `CONTRIBUTING.md`, `SECURITY.md`, les quatre
ADR, les commentaires du code, les messages du classifieur d'échecs.

Ce n'est pas un oubli, c'est un choix assumé : un contributeur qui ne lit pas le
français ne peut de toute façon pas relire ce code, dont l'essentiel du
raisonnement vit dans les commentaires. Mais il y a une marche intermédiaire
entre « tout traduire » (intenable : la traduction diverge au premier correctif)
et « rien » : **ce qu'il faut pour ouvrir une PR**. Les quatre niveaux de test,
la porte de qualité, les conventions de commit.

Il y a aussi une dérive à empêcher : les deux README se suivent aujourd'hui
section par section, et rien ne le garantit.

### Fichiers concernés

- `CONTRIBUTING.en.md` (à créer, ou section en anglais de `CONTRIBUTING.md`)
- `README.en.md` (alignement)
- `tests/` (un test qui compare la structure des deux README — même suite de
  titres de niveau 2, dans le même ordre — sur le modèle des tests de contrat
  existants comme `panel-variantes.test.mjs`)

### Critère de réussite

Quelqu'un qui ne lit pas le français peut, sans aide : installer, lancer
`npm run check`, savoir quel niveau de test jouer selon ce qu'il touche, et
ouvrir une PR conforme. Et une divergence de structure entre les deux README
fait échouer `npm test` au lieu de passer inaperçue.

---

## 8. Un adaptateur de plus : mesurer d'abord, décider ensuite

**Coût** : engageant · **Prérequis** : Docker + WSL2/Linux root

### Contexte

`tools/detect/detect.mjs` reconnaît `mysql2` et `trilogy` et les **refuse
explicitement** : la construction s'arrête avec un rapport, plutôt que d'échouer
une heure plus tard sur une gem native qui ne compile pas. C'est la bonne
frontière, mais c'est aussi la limite la plus souvent rencontrée par les
applications réelles.

Le piège est architectural, pas technique. La base est **mutualisée** : son jeu
de paquets est figé à sa construction (`BASE_SYSTEM_PACKAGES` dans
`tools/build-v86-image/split-config.mjs`), et le disque applicatif ne peut rien
y ajouter. Un serveur MariaDB ajouté à la base pèse sur **toutes** les
sandboxes, y compris celles qui ne s'en servent pas — exactement le
raisonnement qui, pour PostgreSQL, a conduit à mettre les binaires dans la base
et le cluster sur le disque applicatif (ADR 0002).

Ce chantier commence donc par une mesure, pas par du code : combien coûte
l'ajout, en taille de rootfs publié, en temps de boot à froid, en taille
d'instantané ? Le chemin est déjà tracé par `publier-base.yml`, qui vérifie
l'architecture déclarée, l'absence de cluster dans le rootfs et le cycle de vie
complet de PostgreSQL.

### Fichiers concernés

- `tools/build-v86-image/base/Dockerfile`, `base/rib/` (cycle de vie du service)
- `tools/build-v86-image/split-config.mjs` (`BASE_SYSTEM_PACKAGES`)
- `tools/detect/detect.mjs` (`SUPPORTED_ADAPTERS`, `UNSUPPORTED_ADAPTERS`)
- `.github/workflows/publier-base.yml` (vérifications de la base)
- `docs/decisions/0006-…md` (à créer — 0005 est pris par l'espace de noms de
  l'application)

### Critère de réussite

Un ADR chiffré — poids publié avant/après, temps de boot, taille d'instantané —
et une recommandation argumentée, y compris si elle est « non ». Un « non »
mesuré est un livrable : il ferme une question qui revient, et il donne au refus
de `detect.mjs` une raison à citer. Si c'est un « oui », il s'accompagne d'une
variante de panel et d'un test d'intégration, comme `demo-pg`.

---

## 9. Porter la géométrie du disque applicatif à 1 Go

**Coût** : engageant · **Prérequis** : Docker + WSL2/Linux root, et la
republication d'une base

### Contexte

Le disque applicatif est figé à **512 Mo** (`APP_DISK_BYTES`,
`tools/build-v86-image/split-config.mjs`). Ce n'est pas un choix de confort :
v86 refuse de restaurer un instantané si le `hdb` attaché n'a pas la géométrie
exacte du disque vide présent à la capture (ADR 0002). La taille est donc
décidée **par la base**, une fois pour toutes, au moment où son instantané est
pris.

Le filtrage du contexte de construction a fait rentrer l'application témoin
(261 Mo d'arbre, 589 Mo de contenu) dans les 512 Mo. Mais le plafond reste
proche pour une application à gros bundle : `vendor/bundle` seul dépasse 300 Mo
dès qu'une application traîne `rails_admin`, `nokogiri`, `grpc` ou une pile de
gems natives.

La question posée est donc : **combien coûterait vraiment une géométrie de
1 Go ?** Le disque est creux et publié en morceaux zstd de 4 Mio ; l'intuition
dit que les morceaux vides ne coûtent presque rien. C'est mesuré, et l'intuition
est bonne :

| Géométrie | Morceaux | Poids publié | Morceau vide |
| --------- | -------- | ------------ | ------------ |
| 512 Mo    | 128      | 2 822 417 o  | 146 o        |
| 1 Go      | 256      | 2 847 471 o  | 146 o        |

Contenu **identique** dans les deux cas (10 Mo). Doubler la géométrie coûte
**25 054 octets publiés**, soit **+0,9 %** — dont 5,5 ko d'inventaire
`-parts.json` et 128 morceaux vides à 146 octets. Ce delta est constant : il ne
dépend pas du contenu, seulement des 512 Mo de vide ajoutés. Le visiteur, lui,
ne télécharge que les morceaux qu'il lit : un morceau vide n'est jamais lu.

Le coût réel n'est donc pas la bande passante mais la **migration** : la
géométrie est portée par l'instantané de la base, changer de géométrie impose
une nouvelle révision de base (`3.4` ou `3.3-r4`), et toute sandbox publiée
contre l'ancienne base doit être reconstruite pour en profiter — un `hdb` de
1 Go ne se restaure pas sur un instantané capturé avec un placeholder de 512 Mo.

### Ce que la mesure a établi depuis (23/08/2026)

Le budget réel n'est pas 512 Mo. Trois retenues s'appliquent, toutes mesurées :

| Retenue | Valeur | Nature |
| --- | ---: | --- |
| métadonnées ext2 (32 768 inodes) | ~9 Mo | incompressible |
| marge d'exécution exigée | 64 Mo | ce que le guest écrit au démarrage |
| **budget applicatif réel** | **~431 Mo** | |

La réserve de 5 % à root (25 Mo) a été supprimée par `mke2fs -m 0` : PostgreSQL
tourne sous `postgres`, elle lui était inaccessible, et personne ne viendra
jamais réparer un disque jeté avec l'onglet.

**Deux applications mesurées avec la même ventilation**, même base 3.3-r3 :

| Poste | zealot | woofed-crm |
| --- | ---: | ---: |
| gems (`vendor/bundle`) | 153 Mo | 205 Mo |
| `node_modules` | 0 | 1 Mo |
| assets précompilés | 8 Mo | 11 Mo |
| base pré-semée (`var/pg`) | 72 Mo | 73 Mo |
| surcouche système | 1 Mo | 3 Mo |
| reste | 6 Mo | 30 Mo |
| **total** | **240 Mo** | **323 Mo** |
| **marge sous les 431 Mo** | **191 Mo** | **108 Mo** |

Trois enseignements. Les **gems dominent** — 63 à 64 % — et c'est le poste sur
lequel railsbox n'a aucune prise. `node_modules` et la surcouche sont
**négligeables**, les redouter était une erreur de perspective. Et `var/pg`
converge à 1 Mo près sur deux applications sans rapport : c'est un plancher.

Décomposé, ce plancher vaut : **22 Mo de bases modèles** (`template0`,
`template1`, `postgres`) — structurels, tout cluster PostgreSQL les porte — et
**33 Mo de WAL**, dont la taille est un choix d'initialisation.

### Optimisation conditionnelle : `initdb --wal-segsize=1`

Mesurée, **non retenue aujourd'hui**. Segments de 1 Mo au lieu de 16 :

| Étape | 16 Mo | 1 Mo |
| --- | --- | --- |
| après `initdb` | 38 Mo · WAL 17 · 1 fichier | 27 Mo · WAL 6 · 5 fichiers |
| après 130 000 écritures | 109 Mo · WAL 49 · 3 fichiers | 93 Mo · WAL 33 · **32 fichiers** |
| après redémarrage | 109 Mo | 93 Mo |
| seed de 30 000 lignes | 136 ms | **253 ms** |
| 100 000 écritures | 316 ms | **599 ms** |
| parcours métier | 1 707 ms | 1 689 ms — identique |

Le gain de **16 Mo est durable** : il tient du seed au redémarrage. Mais il
coûte **×1,9 sur les écritures massives** et fait passer `pg_wal` de 3 à
32 fichiers, pour un réglage PostgreSQL non standard à expliquer.

**Ces 16 Mo augmentent l'espace UTILISABLE ; ils ne retranchent rien de ce qui
est PUBLIÉ.** L'ext2 garde sa géométrie fixe et son découpage complet. Un gain
réseau éventuel dépendrait des blocs réellement lus par v86, ce qui n'a pas été
mesuré.

**Condition de réexamen** : une application par ailleurs compatible refusée avec
un déficit réel inférieur ou proche de 16 Mo. Et même alors, comparer d'abord à
une géométrie configurable — modifier globalement PostgreSQL pour sauver une
application limite n'est pas forcément le meilleur choix produit.

### Fichiers concernés

- `tools/build-v86-image/split-config.mjs` (`APP_DISK_BYTES`)
- `tools/build-v86-image/build-app-disk.sh` (`APP_DISK_MB`)
- `tools/build-v86-image/base/base-build.sh` et `make-base-snapshot.mjs`
  (placeholder `hdb` de la capture)
- `docs/decisions/0002-decoupage-base-application.md` (la contrainte à amender)
- `tests/split-config.test.mjs`

### Critère de réussite

Une base publiée dont l'instantané est capturé avec un `hdb` vide de 1 Go, et un
disque applicatif de 1 Go qui **restaure** cet instantané dans
`tests/integration/`. La mesure du poids publié avant/après doit figurer dans la
PR : la décision se prend sur des octets, pas sur une intuition.

---

## Ce qui n'est pas ici

**ActionCable et les WebSockets** restent hors périmètre : le pont est
requête/réponse par construction. Le README évoque le long-polling comme piste ;
ce n'est pas un chantier de contribution, c'est un changement de modèle qui
demanderait son propre ADR et une refonte du protocole `@RIB1`. Si vous voulez
vous y attaquer, ouvrez d'abord une issue de discussion.

**Une base par patch de Ruby** non plus. `base:` désigne une série et une
révision (`3.3-r2`), jamais un patch : le Ruby exécuté dans la VM est celui
compilé dans la base (`ARG RUBY_VERSION`, `tools/build-v86-image/base/Dockerfile`),
et la clé `ruby:` de `railsbox.yml` ne pilote que l'étage amd64 de précompilation
(`assets-amd64.Dockerfile`). L'arbitrage est fait et il est négatif : une base
est un artefact **immuable** de 1,45 Go en 363 morceaux, plus noyau, initrd et
instantané ; une par patch signifierait republier tout cela quatre à six fois par
an et par série, **garder les anciennes indéfiniment** (une sandbox publiée
désigne son artefact par nom), perdre la mutualisation du cache d'artefacts — la
raison pour laquelle un visiteur ne télécharge que ~32 Mo — et multiplier la
matrice de validation. Le levier existant est le bon : assouplir la contrainte du
`Gemfile` (`~> 3.3.10` accepte le 3.3.12 de la base), ou publier une **révision**
de base (`base-build.sh --ruby <x.y.z>` → `3.3-r3`) quand un patch précis est
réellement indispensable. Ce qui manque n'est pas une entrée de workflow mais un
diagnostic : rien ne signale aujourd'hui qu'un `ruby:` demandé diffère du patch
réellement embarqué par la base — cela relève du classement des échecs
(chantier 4).

**Les micro-optimisations du chemin chaud série** non plus : `bench-serial.mjs`
mesure déjà ce coût, et les assets — ~90 % du trafic — ne passent plus par le
pont depuis qu'ils sont extraits et servis statiquement. Le gain restant est
faible, et le risque de régression sur un code sans allocation par octet ne
l'est pas.
