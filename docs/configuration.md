# Configuration

Tout ce qui se déclare : le fichier `railsbox.yml` posé à la racine de votre application, et les entrées du workflow réutilisable.

*Retour au [README](../README.md).*

---

## Configuration

Tout est auto-détecté (version de Ruby, adaptateur de base, chaîne d'assets,
gems natives, services). Vous ne configurez que ce que la détection ne peut pas
deviner.

### `railsbox.yml`

Un fichier à la racine de l'application complète ou corrige l'auto-détection :

```yaml
ruby: 3.3.12 # SÉRIE seulement — voir l'encadré ci-dessous
database: sqlite3 # sinon config/database.yml, puis la gem pg du lock
database_prepare: migrate # dépannage : rejoue les migrations au lieu du schéma
seed:
  command: "bin/rails db:seed" # exécuté au BUILD, avant la capture d'instantané
  auto_login: "demo@example.com" # le visiteur arrive connecté
env:
  APP_HOST: "http://localhost:8080" # variables exigées par vos initializers
env_assume_public: [DEMO_TOKEN] # clés de env: assumées publiques — voir plus bas
browser_cookies: [timezone, locale] # noms des cookies JavaScript dont Rails a besoin
assets:
  scripts: ["build", "build:css"] # scripts npm de build à déclencher
  output: ["public/dist"] # répertoires produits à remonter dans la sandbox
system_packages: [libmagickwand-dev] # paquets Debian que vos gems exigent
exclude: [doc, db/fixtures] # chemins à ne PAS embarquer dans la sandbox
```

Dix clés sont reconnues — `ruby`, `database`, `database_prepare`, `seed`,
`env`, `assets`, `system_packages`, `exclude`, `env_assume_public`, `browser_cookies` — et toute
autre déclenche un diagnostic. Dans le bloc `assets:`, deux clés sont lues,
`scripts` et `output` : toute autre y est ignorée avec un avertissement.
`database` accepte `postgresql` ou `sqlite3`, `database_prepare` accepte
`schema` (défaut) ou `migrate`.
Les valeurs `env:` sont traitées comme des **données inertes**, jamais
évaluées au build (voir [`SECURITY.md`](SECURITY.md)).

**Migration des cookies JavaScript.** Si Rails lit un cookie posé par
JavaScript, ajoutez son nom exact à `browser_cookies`, puis reconstruisez et
republiez la sandbox. Le journal de démarrage signale qu'un cookie visible a
été ignoré. Ouvrez la sandbox par sa racine de publication (`/depot/`) pour que
les chemins de cookies soient vérifiés. Les cookies de session posés par Rails
via `Set-Cookie` passent par le bocal du proxy.

Elles sont aussi **publiées**. Le bloc `env:` est écrit tel quel dans
`/app/.railsbox/app-env.sh`, à l'intérieur du disque applicatif — celui que le
navigateur de chaque visiteur télécharge et qu'un curieux monte hors ligne. Y
déclarer un `RAILS_MASTER_KEY`, un jeton d'API ou un mot de passe réel, ce
n'est pas le configurer, c'est le publier : le `chmod 600` du fichier n'y
change rien, le visiteur est root dans sa propre VM. La détection refuse donc
la construction (`[env-secret-published]`, bloquant) dès qu'un nom annonce un
secret (`…MASTER_KEY…`, `…SECRET…`, `…PASSWORD…`, `…TOKEN…`, `…API_KEY…`,
`…PRIVATE_KEY…`, `…CREDENTIALS…`, `…ACCESS_KEY…`), qu'une valeur porte le
préfixe d'un jeton connu (`ghp_`, `sk_live_`, `AKIA…`, `xoxb-`…) ou qu'elle est
une URL au mot de passe d'un service réel (`DATABASE_URL`, `REDIS_URL`…).
**Mettez une valeur factice** : une sandbox sert à faire essayer, pas à opérer
un service.
Si la valeur est déjà factice — une démonstration porte légitimement un faux
`DEMO_TOKEN` — nommez la clé dans `env_assume_public:`, une entrée par clé.
Il n'y a pas de dérogation globale : ce qu'on assume publier, on le nomme.

**Vos fichiers `.env*` suivent le même chemin, donc la même règle.** L'arbre du
dépôt est recopié sur ce disque public : un `.env.production` qui porte un
secret refuse la construction (`[fichier-env-secret]`), en nommant les
variables, jamais leurs valeurs. Le remède tient en une ligne :

```yaml
exclude: [.env.production]
```

Le plus souvent rien ne manque ensuite, `dotenv` ne vivant que dans les groupes
`development` et `test` ; une variable dont la sandbox a besoin se déclare,
factice, dans `env:`. Trois précisions :

- un fichier que votre `.dockerignore` écarte déjà — `/.env*`, que Rails génère
  depuis 7.1 — n'est pas relu. Un `.dockerignore` en lien symbolique vers un
  fichier hors de l'application n'y change rien : BuildKit ne lit jamais ce
  fichier ;
- dans `.env.example`, `.env.development` et `.env.test`, faits pour être
  versionnés, seul un jeton réel est refusé ;
- `env_assume_public:` couvre aussi ces variables, sauf si `env:` déclare la même
  avec une autre valeur : c'est cette valeur-là que vous avez assumée.

**Les fichiers de registre aussi, à la racine de l'application.** `.npmrc`,
`.yarnrc.yml` et `.netrc` ne servent qu'à installer des paquets : la construction
les efface du disque, et le rapport signale le jeton qu'ils portent
(`[jeton-registre-ecarte]`). `.bundle/config`, que Bundler relit dans la VM, suit
la règle des `.env*` : un identifiant de source de gems refuse la construction.
`exclude: [.bundle/config]` suffit, l'image règle déjà Bundler sans lui.

> **Vous aviez déjà publié une sandbox avec un jeton versionné ?** Les versions
> antérieures de railsbox livraient ces quatre fichiers. Tenez le jeton pour
> public : révoquez-le. Reconstruire remplace la sandbox en ligne, pas les copies
> déjà téléchargées.

`assets.output` n'accepte que des chemins **relatifs** à la racine de
l'application, sans `..`, sans chemin absolu et sans caractère qu'un shell
pourrait interpréter : ces valeurs viennent d'un dépôt tiers et finissent dans
des commandes de construction. Tout ce qui échoue à ce contrôle est refusé avec
un diagnostic nommant l'entrée fautive, jamais assaini en silence. La clé
**complète** l'auto-détection au lieu de la remplacer : `public/assets` et
`app/assets/builds` restent exportés quoi qu'il arrive.

#### Ce que le disque applicatif n'embarque pas

Le disque applicatif a une **géométrie fixe de 512 Mo** (ADR 0002). Y déverser
l'arbre du dépôt tel quel est ce qui fait déborder les applications réelles :
sur la première application tierce construite, l'arbre pesait 261 Mo **avant**
le `bundle install`, dont 143 Mo de `vendor/bundle` compilé pour un autre Ruby,
65 Mo de `public/assets` que la construction réémet, et 54 Mo de `.git`.

railsbox fabrique donc un **contexte de construction filtré** — il ne touche
jamais à votre dépôt — d'où sont écartés :

| Chemin                    | Pourquoi                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `.git`                    | la VM n'embarque pas git, et aucune requête Rails ne lit l'historique                                                          |
| `vendor/bundle`           | la construction réinstalle les gems sous `/app/vendor/bundle` **avant** la copie : un bundle versionné ne peut que s'écraser dessus — mort s'il vise un autre Ruby, **cassant** s'il vise le même (binaires x86_64 par-dessus des gems natives i386) |
| `node_modules`            | réinstallé par l'étage amd64 (`npm ci`) ; le guest i386 n'a aucun Node                                                          |
| `tmp`, `log`              | déjà effacés par la construction avant la fabrication de l'ext2                                                                |
| `coverage`                | rapports de couverture, jamais lus à l'exécution                                                                               |
| `.github`, `.idea`, `.vscode` | intégration continue et réglages d'éditeur                                                                                 |
| répertoires de sortie d'assets sous `public/` | **seulement** quand la construction les régénère (`public/assets`, `public/vite`, `public/packs`) |

Trois précautions valent d'être explicites, parce que l'inverse casserait des
applications.

- **`vendor/cache`, `vendor/javascript`, `vendor/assets` sont conservés.** Seul
  `vendor/bundle` part : c'est la sortie de `BUNDLE_PATH`, pas un mécanisme de
  fourniture de gems. Une gem introuvable sur rubygems se livre par
  `bundle package` (`vendor/cache`) ou par un chemin `path:` du Gemfile — deux
  choses que railsbox ne touche pas.
- **`app/assets/builds` n'est jamais écarté.** C'est un chemin de recherche du
  pipeline, donc une **source** : une application peut y versionner un CSS que
  rien ne reconstruit. Sous `public/`, un répertoire de sortie est un artefact ;
  sous `app/`, c'est une source.
- **`public/assets` n'est écarté que si la construction le réémet.** Si aucun
  pipeline n'est détecté, vos assets versionnés sont les **seuls** que la
  sandbox servira : ils restent intacts.

Un `.dockerignore` fourni par votre application est **conservé et appliqué**
par BuildKit, en plus de ce filtrage. S'il est un lien symbolique,
BuildKit le résout dans l'application, jamais au-dehors : il ne lit pas un fichier
de règles rangé hors du dépôt.

La clé `exclude:` **ajoute** vos propres chemins — un dossier de médias de
démonstration, un jeu de fixtures lourd. Comme `assets.output`, elle n'accepte
que des chemins **relatifs** à la racine, sans `..`, sans chemin absolu et sans
caractère qu'un shell pourrait interpréter : ces valeurs finissent dans une
commande de construction. Les chemins qui **portent l'application** (`app`,
`bin`, `config`, `db`, `lib`, `public`, `vendor`, `Gemfile`, `Gemfile.lock`,
`Rakefile`, `config.ru`) sont refusés avec un diagnostic — visez un sous-chemin
(`public/uploads` plutôt que `public`).

Le journal de construction dit ce qui a été retiré, avec le poids :

```
→ Filtrage du contenu applicatif…
    .git                              54 Mo écartés
    vendor/bundle                    143 Mo écartés
    public/assets                     65 Mo écartés
    (absents du dépôt : node_modules, tmp, coverage, .idea, .vscode)
  Arbre du dépôt 270 Mo → contexte livré au build 10 Mo (260 Mo écartés)
```

Et si la géométrie déborde quand même, le refus **nomme les coupables** au lieu
de se contenter d'un total :

```
✗ Le contenu applicatif (612 Mo) dépasse la géométrie fixe (512 Mo).

  Les plus gros répertoires du contenu livré :
       331 Mo  vendor/bundle/ruby
        94 Mo  opt/systeme/usr
        62 Mo  var/pg
```

#### `ruby:` ne choisit PAS la version de Ruby

L'interpréteur est **compilé dans l'image de base mutualisée** (ADR 0004), qui
est immuable : le disque applicatif ne peut pas en changer. La base `3.3-r2`
fournit **Ruby 3.3.12**, et c'est ce que votre application exécutera quoi que
vous écriviez ici. La clé `ruby:` — comme `.ruby-version` ou la directive
`ruby` du Gemfile — ne pilote que deux choses : la **série**, donc quelle base
est retenue, et l'image `ruby:X.Y.Z-slim` de l'étage amd64 de précompilation
des assets. Pour changer le Ruby du guest, il faut changer de base (entrée
`base:` du workflow).

Corollaire, et c'est le refus le plus utile de la détection : un Gemfile qui
épingle une **égalité stricte** incompatible est refusé **avant** la
construction, pas au milieu du `bundle install` neuf minutes plus tard.

```
- [ruby-version-incompatible] Le Gemfile exige Ruby « 3.3.10 » (source : Gemfile) ;
  la base 3.3-r2 fournit 3.3.12.
  Remède : Relâchez la contrainte du Gemfile (ruby "~> 3.3.10" plutôt que
  ruby "3.3.10"), ou épinglez une base qui fournit la version exigée.
```

Seul ce qui est **réellement** incompatible est refusé : `ruby "~> 3.3.10"`,
`ruby "~> 3.3"`, `ruby ">= 3.1", "< 3.5"` et un `.ruby-version` **seul**
(que Bundler ne fait pas respecter) passent tous. `ruby file: ".ruby-version"`,
lui, est bien une égalité stricte et suit la même règle que l'écriture
littérale.

#### `config.force_ssl` est neutralisé dans le guest

La sandbox n'a **aucune terminaison TLS** : Puma écoute en clair et le pont
série transporte des octets. Une application en `config.force_ssl` — le défaut
d'un `rails new` depuis Rails 7 — répondrait 301 vers https en boucle et
n'émettrait que des cookies `secure`. railsbox dépose donc dans votre arbre
applicatif un initialiseur (`config/initializers/zzz_railsbox_force_ssl.rb`,
généré, gardé par `RAILSBOX_SANDBOX`) qui remet `config.force_ssl` à faux —
comme il le fait déjà pour l'auto-connexion. **Vous n'avez rien à modifier.**

Le rapport d'analyse le mentionne en `[force-ssl-enabled]` (info, pas
avertissement : railsbox s'en charge). Pour observer le comportement d'origine,
désarmez la parade :

```yaml
env:
  RAILSBOX_KEEP_FORCE_SSL: "1"
```

#### Vos credentials sont remplacés par une paire **jetable**

Votre dépôt versionne `config/credentials.yml.enc` et **pas**
`config/master.key` — c'est ce que fait tout `rails new`, et c'est la bonne
pratique. railsbox ne reçoit donc que la moitié chiffrée d'une paire. Tant que
rien ne lit les credentials, l'absence de clé passe inaperçue ; avec
`config.require_master_key = true` dans votre `production.rb`, elle est fatale :
Rails refuse de démarrer et `assets:precompile` meurt sur *« Missing encryption
key to decrypt file with »*, au milieu du build.

railsbox substitue donc, **dans le contexte de construction seulement et jamais
dans votre dépôt**, une paire NEUVE tirée au hasard : une clé jetable et le
`credentials.yml.enc` qu'elle déchiffre, portant un `secret_key_base` et des
clés `active_record_encryption` inventées pour cette construction.
**Vous n'avez rien à modifier**, et vous ne devez surtout **pas** nous confier
votre vraie clé : le disque applicatif est public (voir
[`SECURITY.md`](../SECURITY.md)), la détection refuse d'ailleurs tout
`…MASTER_KEY…` dans le bloc `env:`.

La contrepartie est explicite : un credential **métier**
(`Rails.application.credentials.stripe.secret`) vaudra `nil` dans la sandbox.
C'est déjà le cas aujourd'hui — le fichier y est indéchiffrable — et c'est le
modèle : une sandbox sert à faire essayer, pas à opérer un service. Une valeur
factice se déclare dans le bloc `env:`.

**Une clé versionnée n'y change rien.** Si votre dépôt porte `config/master.key`
ou des `config/credentials/*.key`, railsbox les retire du contexte, y met la
paire jetable, et le dit dans le rapport (`[credentials-cle-ecartee]`) : les
laisser sur un disque public publierait tous vos credentials d'un coup.

> **Vous aviez déjà publié une sandbox avec une clé versionnée ?** Les versions
> antérieures de railsbox la conservaient. Tenez la clé pour publique : changez-la,
> ainsi que chaque secret qu'elle déchiffre. Reconstruire remplace la sandbox en
> ligne, pas les copies déjà téléchargées.

Un seul cas où railsbox ne touche à rien : vous assumez de publier la clé, parce
qu'elle n'ouvre que des valeurs de démonstration. Nommez-la, comme n'importe
quelle autre — la dérogation vaut pour vos fichiers de clé comme pour un
`RAILS_MASTER_KEY` déclaré dans `env:` :

```yaml
env_assume_public: [RAILS_MASTER_KEY]
```

C'est la seule dérogation. Une variable du bloc `env:` n'atteint que votre
application, pas l'outil qui fabrique la paire jetable :
`RAILSBOX_KEEP_CREDENTIALS`, que cette page y proposait, y est sans effet.

> **Si votre `.dockerignore` exclut la clé, conservez cette ligne.** Rails en
> génère une depuis 7.1 (`/config/master.key`), railsbox conserve le
> `.dockerignore` de votre application, et la paire jetable qu'il écrit y serait
> écartée : les négations nécessaires sont donc ajoutées à la **copie** du
> fichier, jamais à la vôtre.

#### `database: sqlite3` pose une vraie `DATABASE_URL`

La construction tourne en `RAILS_ENV=production`. Sans `DATABASE_URL`, une
application dont le bloc `production:` de `config/database.yml` est
PostgreSQL-only lirait ce fichier et ignorerait la clé `database: sqlite3`.
railsbox pose donc `DATABASE_URL=sqlite3:storage/production.sqlite3` — au build
comme au démarrage du guest — ce qui prime sur `database.yml` : l'override est
réel.

Reste une condition que la clé ne peut pas créer : la gem `sqlite3` doit être
**dans le bundle de production**. Le bundle de la VM est installé avec
`BUNDLE_WITHOUT="development:test"` ; une gem rangée dans `group :development`
— cas très courant d'une application déployée sur PostgreSQL — n'y sera pas, et
la détection refuse plutôt que de laisser l'application échouer sur un
`LoadError` dans le navigateur.

`ruby:` choisit une **série**, pas un patch : le patch exécuté dans la VM est
celui de la base. Ce que cela implique pour une contrainte stricte de
`Gemfile` : « [Épingler une version de
Ruby](#épingler-une-version-de-ruby--ce-que-base-permet-et-ce-quil-ne-permet-pas) ».

#### Les données amorcées par une **migration** n'arriveront pas

railsbox prépare la base en CHARGEANT SON SCHÉMA (`db:create db:schema:load
db:migrate`), puis sème dans un **second processus**. Sur une base **vierge** — le
cas de toute construction — cette tâche charge `db/schema.rb`, c'est-à-dire la
**structure**, puis marque toutes les migrations comme appliquées **sans en
jouer une seule**. Une migration qui insère des données de référence (devises,
rôles, catégories, pays, réglages) ne s'exécute donc jamais, la table reste
vide, et la panne n'éclate que bien plus loin — dans les seeds, sous la forme
d'une validation incompréhensible :

```
Validation failed: Currency XAF non supporté (attendu : )   ← la liste est VIDE
```

L'analyse le dit maintenant **avant** la construction, en nommant les
fichiers :

```
- [data-bearing-migration] 1 migration écrit des données (execute d'un INSERT SQL) :
  db/migrate/20260514210000_create_currencies.rb. railsbox prépare la base avec
  le chargement du schéma versionné, qui sur une base VIERGE pose db/schema.rb — la structure,
  pas les données — […]
  Remède : Déplacez l'amorçage de ces données dans db/seeds.rb […]
```

**Ce n'est pas une limite de railsbox, c'est un défaut de l'application**, et
c'est pour cela que railsbox ne le corrige pas tout seul : `db/schema.rb` ne
porte pas ces lignes, donc **tout** environnement recréé depuis le schéma
obtient la même table vide — un `rails db:setup` sur un poste neuf, une base de
CI, une review app. railsbox part toujours d'une base vierge : il ne crée pas la
panne, il la **révèle**. La correction durable tient en un déplacement : les
données de référence vont dans `db/seeds.rb`, pas dans une migration.

Reste le cas du mainteneur qui veut publier sa démonstration **maintenant**,
sans toucher à son application. Une clé, en opt-in explicite :

```yaml
database_prepare: migrate # au lieu du chargement du schéma : db:create db:migrate
```

Elle rejoue **tout** l'historique des migrations à chaque construction. Ce que
cela coûte, et que l'analyse répète en avertissement : c'est plus lent, cela
peut échouer sur une vieille migration qui ne tourne plus sous Rails récent
(sans repli — un choix explicite doit échouer bruyamment), et cela ne répare
**que la sandbox** : l'application reste cassée partout ailleurs.

Une précision qui compte : dès que la préparation **rejoue** les migrations —
par cette clé, ou par l'un des deux replis automatiques — ce diagnostic
s'INVERSE. Il devient `data-bearing-migration-rejouee`, informatif, et dit
l'inverse : ces lignes **seront** insérées dans la sandbox, et le défaut ne
reste entier qu'ailleurs. Son remède change avec lui : conseiller
`database_prepare: migrate` à qui l'obtient déjà n'aurait aucun sens.

#### Plusieurs bases déclarées : le repli est **automatique**

Une application peut déclarer plusieurs bases sous une même clé
d'environnement. C'est la forme que produisent `solid_cache` et `solid_cable`,
donc celle de beaucoup d'applications Rails 8 :

```yaml
production:
  primary: &primary_production
    <<: *default
  cache:
    <<: *primary_production
  cable:
    <<: *primary_production
```

`db:schema:load` réclame alors un fichier de schéma **par base** :
`db/schema.rb` pour `primary`, puis `db/cache_schema.rb` et
`db/cable_schema.rb`. Or ces schémas-là ne sont presque jamais versionnés —
ce sont les migrations qui créent ces tables. La construction s'arrêtait donc
sur un message de Rails qui ne nomme pas railsbox, et qui laisse croire à un
défaut de l'application :

```
/app/db/cache_schema.rb doesn't exist yet. Run `bin/rails db:migrate` to create it, then try again.
```

railsbox relève désormais ces schémas manquants et prend d'office la voie que
Rails conseille lui-même, en la nommant :

```
- [prepare-schemas-incomplets] config/database.yml déclare plusieurs bases, et il
  manque un schéma versionné (db/cache_schema.rb, db/cable_schema.rb) : la base
  sera préparée en rejouant toutes les migrations (db:create db:migrate) au lieu
  de charger le schéma. […]
```

RailsBox génère aussi les variables de connexion conventionnelles de Rails
(`CACHE_DATABASE_URL`, `CABLE_DATABASE_URL`, ou tout autre nom détecté) vers
des bases isolées du même cluster et avec le rôle jetable de la sandbox. Une
valeur explicitement déclarée dans `railsbox.yml` conserve la priorité.

Rien à écrire dans `railsbox.yml`. Une base portant `schema_dump: false` n'est
pas comptée — Rails n'en attend aucun fichier. Et si tous les schémas
secondaires sont bien versionnés, le chargement du schéma reste la voie
normale : ce repli ne coûte du temps de construction qu'à qui en a besoin.

### Bibliothèques système

La base est mutualisée : son jeu de paquets est figé à sa construction, et
chaque paquet ajouté pèse sur **toutes** les sandboxes. Elle ne porte donc que
le dénominateur commun de Rails — dont `libvips`, processeur de variantes par
défaut de Rails 7+, et ImageMagick, depuis la révision `3.3-r3`.

Tout le reste passe par une **surcouche applicative** : les paquets sont
installés à la construction du disque applicatif (sur le runner, qui a le
réseau), relocalisés sous `/app/opt/systeme`, et remis dans le chemin de
recherche du guest au démarrage. Ils ne coûtent qu'à l'application qui les
demande, et n'exigent aucune nouvelle révision de la base.

La liste se remplit toute seule à partir des gems natives détectées ;
`system_packages:` sert à ce qu'aucune gem ne trahit — un exécutable appelé en
`system()`, un greffon chargé au vol. Ces noms partent dans un `apt-get` : ils
sont validés en liste blanche stricte (grammaire Debian), et une option, un
chemin ou une injection sont refusés avec un diagnostic. La politique complète,
les coûts mesurés et ce qui reste refusé sont dans
[l'ADR 0006](docs/decisions/0006-bibliotheques-systeme.md).

### Données de démonstration et auto-connexion

`seed.command` tourne **à la construction**, avant la capture de l'instantané :
le visiteur trouve donc la base déjà peuplée, sans attendre.

Quand la commande n'est pas déclarée et que `db/seeds.rb` quitte explicitement
en production (`return if Rails.env.production?`, ou le bloc `if` équivalent),
RailsBox conserve le boot, la configuration et les connexions en production,
mais charge ce fichier avec un `Rails.env` non-production. Si le Gemfile déclare
un groupe `staging`, il est préféré et chargé explicitement — ce qui rend
disponibles les dépendances de démonstration comme Faker ou FactoryBot. La
détection reste volontairement étroite et une `seed.command` déclarée garde
toujours la priorité.

Après les seeds, RailsBox compte réellement les lignes des tables métier. Une
commande verte qui n'a rien inséré produit donc un avertissement de base vide au
lieu d'une sandbox silencieusement inutilisable.

`seed.auto_login` accepte un identifiant — une **adresse e-mail** ou un **id
numérique**, cherché dans le modèle **`User`**, résolu strictement et sans
repli silencieux — ou `true` pour le premier utilisateur (`User.first`). Si
votre modèle ne s'appelle pas `User`, ou si l'identifiant n'est ni un e-mail ni
un id, passez par `seed.auto_login_code` : un fragment Ruby (scalaire en bloc
`|`) avec `env` dans sa portée. L'auto-connexion s'exécute **chez le visiteur**,
au premier chargement : elle dépend de sa session, qu'aucun instantané ne peut
contenir.

> **`auto_login` ouvre une session Warden — et rien d'autre.** Il pose
> l'utilisateur dans Warden et dans la session Rack, ce qui couvre Devise et les
> pages Rails classiques. Il **ne couvre pas l'authentification par jeton** :
> une interface qui lit un JWT dans `localStorage` (devise-jwt, Knock, JWT
> maison) démarre **déconnectée**, session Rails ouverte ou non — elle ne
> regarde pas le cookie. La promesse « le visiteur arrive connecté » vaut pour
> les sessions ; pour les jetons, il faut émettre le jeton et le donner à la
> page. C'est ce que fait la recette ci-dessous.

#### Les trois mécanismes que l'auto-connexion sait ouvrir

`auto_login` ne devine pas : il écrit la session là où l'application ira la
lire, et il ne connaît que trois endroits.

| Mécanisme | Reconnu à | Ce que railsbox écrit |
| --- | --- | --- |
| **Warden (Devise)** | la gem `devise` ou `warden` | `warden.set_user`, dans la bonne portée |
| **Session en base + cookie signé** | un modèle `Session` **et** une lecture de `cookies.signed[:session_id]` | un enregistrement `Session`, puis le cookie signé |
| **Session Rack** | une écriture `session[:user_id]` dans les contrôleurs | `env["rack.session"][:user_id]` |

Le deuxième est celui de `bin/rails generate authentication`, l'authentification
**intégrée de Rails 8** — donc celle de la plupart des applications neuves. Il
est reconnu à la **lecture du cookie**, jamais au seul nom du modèle : `Session`
est un nom métier courant (une séance, un cours), et créer un enregistrement
parasite dans la base d'une démonstration serait pire que ne rien faire.

**En dehors de ces trois cas, l'analyse vous prévient** — diagnostic
`[auto-login-mecanisme-inconnu]`, non bloquant. C'est le point important :
sans lui, l'auto-connexion s'exécutait, trouvait l'utilisateur, écrivait une
session que l'application ne lisait pas, et le visiteur arrivait déconnecté
**sans qu'aucune erreur ne soit levée** — ni construction rouge, ni ligne dans
le journal. Ce silence coûtait bien plus cher que le mécanisme manquant.

Le rapport d'analyse affiche désormais le mécanisme retenu dès qu'une
auto-connexion est demandée :

```
Auto-login        : demo@example.com
Authentification  : session en base + cookie signé (générateur Rails 8)
```

Pour tout le reste — jetons, Rodauth, une pile maison —, `auto_login_code`
reste la sortie : le fragment reçoit `env` et fait ce que votre application
attend. Le déclarer fait taire le diagnostic, puisque vous savez alors mieux
que railsbox où la session se range.

> **Si vous itérez en local, videz le pot à cookies entre deux essais.**
> L'auto-connexion n'est tentée **qu'une fois par visiteur** — sans quoi elle
> reconnecterait quiconque vient de se déconnecter, et la démonstration ne
> pourrait jamais montrer son propre écran de connexion. Le marqueur est un
> cookie, et le proxy le conserve dans une base IndexedDB `railsbox-cookies`
> propre à l'origine. Reconstruire la sandbox ne l'efface pas : votre nouvelle
> configuration semblera sans effet alors qu'elle n'a simplement pas été
> essayée. Depuis la console du navigateur :
>
> ```js
> indexedDB.deleteDatabase("railsbox-cookies");
> ```
>
> Une distribution privée n'écrit pas cette base : l'auto-connexion y est tentée
> à chaque ouverture de la page.
>
> Un visiteur qui découvre une sandbox publiée n'est jamais concerné : il
> arrive sans marqueur. Le piège est réservé à qui teste plusieurs
> constructions sur la même adresse.

#### Recette : auto-connexion d'un SPA qui s'authentifie par JWT (devise-jwt)

Trois pièces. **Une** : le fragment émet le jeton et le dépose dans la session.

```yaml
# railsbox.yml
seed:
  command: "bin/rails db:seed"
  auto_login_code: |
    utilisateur = ::User.find_by(email: 'demo@example.com')
    return avertir("aucun utilisateur de démonstration") if utilisateur.nil?
    # Session Warden : couvre les pages Rails servies par des vues.
    connecter(env, utilisateur)
    # Jeton : c'est LUI que l'interface lira. UserEncoder#call(user, scope, aud)
    # renvoie [jeton, charge_utile] ; `aud` reste nil parce que le SPA n'envoie
    # que l'en-tête Authorization, jamais d'en-tête d'audience.
    jeton, _charge = ::Warden::JWTAuth::UserEncoder.new.call(utilisateur, :user, nil)
    # La session est le seul canal disponible : ce fragment s'exécute AVANT
    # l'application, il ne peut pas écrire dans la réponse.
    env['rack.session'][:railsbox_jwt] = jeton
```

**Deux** : la page hôte lit la session et transmet le jeton, une seule fois.

```erb
<%# app/views/pages/react_app.html.erb %>
<script>
  window.railsData = {
    basePath: '<%= spa_url_root.presence || "/" %>',
    jwt: <%= raw(session.delete(:railsbox_jwt).to_json) %>
  };
</script>
```

**Trois** : l'interface range le jeton là où elle le cherche déjà, avant de
monter.

```js
// src/main.jsx, avant createRoot(...)
const jeton = window.railsData?.jwt
if (jeton) localStorage.setItem('auth_token', jeton) // la clé que VOTRE code lit
```

Ce qu'il faut savoir pour l'adapter :

- **Les aides de la convention ne sont pas là.** Avec `auto_login_code`, le
  résolveur d'identifiant (`resoudre`) n'est pas généré : cherchez l'utilisateur
  vous-même en ActiveRecord. En revanche `connecter(env, utilisateur)` et
  `avertir(message)` restent disponibles, et `return` est légal — le fragment est
  recopié dans le corps d'une méthode.
- **Le fragment tourne dans un middleware, en fin de pile**, une seule fois par
  visiteur, avant l'appel à l'application : `env['rack.session']` est déjà en
  place, et toute exception est rattrapée et journalisée sans casser la page.
- **Stratégies de révocation.** Le jeton produit est accepté tel quel par
  `Denylist` (le `jti` n'est dans aucune table tant qu'il n'est pas révoqué) et
  par `JTIMatcher` (le `jti` émis est celui de l'enregistrement). Aucun crochet
  de dispatch supplémentaire n'est nécessaire.
- **`connecter` reste utile** même pour un SPA pur : les pages Devise, un
  ActiveAdmin ou un `/rails/info` embarqués continuent de fonctionner.
- **Autre brique d'authentification ?** Le principe ne change pas : émettez le
  jeton avec l'API de votre gem, déposez-le dans `env['rack.session']`, rendez-le
  dans la page, rangez-le côté client. Seule la première ligne change.

### Entrées du workflow

| Entrée | Défaut | Rôle |
| --- | --- | --- |
| `app-path` | `.` | chemin de l'application Rails dans le dépôt appelant |
| `name` | nom du dépôt ; celui de `target-repo` si le dépôt appelant est privé | nom court de la sandbox (assaini dans tous les cas) — **publié avec elle** |
| `base` | `3.3-r2` | version de la base railsbox (convient à SQLite comme à PostgreSQL) — **c'est elle qui fixe le Ruby du guest** : `3.3-r2` fournit 3.3.12 |
| `seed` | (détectée) | commande de seed, si vous voulez la forcer |
| `publish` | `true` | publier sur `gh-pages`, ou construire seulement |
| `target-repo` | (le dépôt appelant) | publier ailleurs — exige alors le secret `publish-key` |
| `assets-url` | automatique | racine du dépôt d'artefacts |
| `base-image` | `ghcr.io/pinfada/railsbox-base` | image de construction (doit correspondre à `base`) |
| `railsbox-ref` | `main` | version de railsbox utilisée pour construire |
| `railsbox-repo` | `pinfada/railsbox` | dépôt railsbox à utiliser — **mettez-y votre fork** pour vérifier de bout en bout un changement de la coquille ou du proxy |

Secret `publish-key` : clé de déploiement en écriture, **obligatoire** dès que
`target-repo` est renseigné — le jeton du workflow ne vaut que pour le dépôt
courant.

#### Amorcer une vitrine en une commande

Le workflow **ne crée rien** : il pousse. Son jeton n'a de droits que sur le
dépôt courant, il ne peut donc ni créer le dépôt vitrine, ni y poser une clé,
ni s'écrire un secret. Ces gestes vous reviennent — et deux d'entre eux
échouent **en silence** :

- un dépôt vitrine créé **avec** un README garde `main` comme branche par
  défaut, et la page du dépôt restera vide aux yeux des visiteurs : c'est le
  README de la branche par défaut qu'elle affiche, jamais celui de `gh-pages` ;
- GitHub Pages configuré sur `main` (vide) sert un **404 sans aucun message**,
  ni dans Actions, ni dans les réglages.

Un script les enchaîne, depuis votre machine, avec votre authentification
`gh` — aucun jeton supplémentaire à créer, et la clé privée générée est
effacée en fin d'exécution. Il n'exige pas d'avoir cloné railsbox :

```sh
curl -fsSL -o amorcer-vitrine.sh https://raw.githubusercontent.com/pinfada/railsbox/main/tools/amorcer-vitrine.sh
sh amorcer-vitrine.sh <proprietaire/depot-source> <proprietaire/depot-vitrine>
```

(Depuis un clone du dépôt, `sh tools/amorcer-vitrine.sh …` fait exactement la
même chose.) Pas de `curl … | sh` en revanche : le script lit une confirmation
sur l'entrée standard, que le tube occupe déjà — et exécuter un script distant
sans l'avoir sous les yeux serait un mauvais réflexe à installer ici.

Il crée la vitrine vide, génère une paire de clés dédiée, pose la publique en
clé de déploiement écriture, la privée en secret `PUBLISH_KEY`, pousse une
branche `gh-pages` d'attente et **active GitHub Pages dessus** — il n'y a donc
rien à activer après la première construction — puis imprime le workflow à
coller. Il **refuse plutôt que de deviner**, et il refuse **avant** de créer
quoi que ce soit : `gh` non authentifié, dépôt source inaccessible ou dont vous
n'êtes pas administrateur, vitrine visée chez un autre compte personnel,
organisation qui interdit les dépôts publics, vitrine existante que vous
n'administrez pas ou qui n'est pas publique. Une vitrine **déjà amorcée**, elle,
ne l'arrête pas : il reprend là où il faut, et laisse intacte une branche
`gh-pages` existante — y pousser la page d'attente effacerait une démonstration
en ligne.

Un amorçage déjà fait se contrôle sans rien modifier, avec le mode
`--verifier <depot-source> <depot-vitrine>` : il relit la clé de déploiement, le
secret, la branche par défaut et l'état de Pages, et signale ce qui manque.

Les artefacts publiés par la construction — disque applicatif et instantané —
portent l'**empreinte de leur contenu** dans leur nom
(`disks/mon-app-a1b2c3d4e5f6.ext2.zst`,
[ADR 0007](docs/decisions/0007-versionnement-des-artefacts-par-empreinte.md)).
Une URL ne désigne donc jamais deux contenus, et aucun cache — navigateur, CDN,
Service Worker — ne peut resservir le morceau d'une autre construction. Le
rootfs de base, lui, reste nommé par sa révision : il est mutualisé entre toutes
les sandboxes, et l'empreinte casserait ce partage.

Trois garde-fous refusent explicitement plutôt que de publier une démonstration
qui échouerait au chargement : l'absence d'un **inventaire de morceaux**
(`-parts.json`) pour le disque applicatif ou l'instantané, signe qu'une étape de
découpage a été sautée ; un fichier au-delà de la limite de **95 Mo par fichier**
de GitHub Pages ; et une application dont l'étage amd64 ne produit **aucun**
asset (une application sans CSS est une panne que le visiteur découvrirait à
l'affichage).

Le second ne peut plus concerner un artefact de la VM : rootfs, disque
applicatif **et instantané mémoire** sont découpés en morceaux de 4 Mio
([ADR 0003](docs/decisions/0003-artefacts-en-fichiers-parties.md)). Un fichier
encore trop gros vient donc de l'application, et le message le dit — il n'y a
rien à découper, il y a quelque chose à alléger.

Ce troisième découpage est récent, et il a une histoire. L'instantané était
publié d'un seul tenant parce que rien n'obligeait à faire autrement : gzippé,
celui de la démonstration pèse 76 Mo. La limite de l'hébergeur était donc
devenue, sans que rien ne le dise, **un plafond de mémoire utilisable** — une
application plus lourde (PostgreSQL, Rails 7.1, un back-office) produit 118 Mo
d'instantané et la construction échouait à la dernière minute des vingt.

### Épingler une version de Ruby : ce que `base:` permet, et ce qu'il ne permet pas

Choisissez une base publiée par son identifiant exact. Gardez les guillemets pour que YAML lise une chaîne de caractères. La valeur par défaut reste `3.3-r2`.

| Entrée du workflow | Ruby dans la VM |
| --- | --- |
| `base: "3.3-r2"` | 3.3.12 |
| `base: "3.3-r3"` | 3.3.12 + pgvector |
| `base: "3.4"` | 3.4.3 |
| `base: "4.0"` | 4.0.3 |
| `base: "4.0.10"` | 4.0.10 |

La clé `ruby:` de `railsbox.yml` choisit la version pour la précompilation des assets sur amd64. Seule `base:` fixe le Ruby de la VM. Si le Gemfile exige exactement 4.0.10, sélectionnez `"4.0.10"`. Le diagnostic vérifie la contrainte complète avant de télécharger la VM.

Laissez `assets-url` vide pour sélectionner automatiquement la source correspondante. Les images 3.3 restent sur Pages. Chaque nouvelle base utilise sa propre révision du dépôt railsbox-assets. Une URL explicite reste prioritaire.

### PostgreSQL

Rien à déclarer : la base par défaut (`3.3-r2`) embarque le serveur, et la
détection reconnaît un `adapter: postgresql` — à défaut, la seule présence de la
gem `pg` dans le `Gemfile.lock`, le cas des applications dont le `database.yml`
n'est qu'un `url: <%= ENV["DATABASE_URL"] %>`. Si vous épinglez une base
antérieure (`base: "3.3"`), la construction s'arrête avec un message qui vous
renvoie vers `3.3-r2`.

Ce que fait railsbox, et pourquoi c'est fait comme ça :

| Élément | Choix | Raison |
| --- | --- | --- |
| Serveur | dans le rootfs de base, **sans aucun cluster** | mutualisé entre sandboxes ; un datadir dans la base pèserait sur tous les visiteurs, y compris ceux en sqlite3 |
| Répertoire de données | `/app/var/pg`, sur le **disque applicatif** | il voyage avec l'application : l'état migré et seedé à la construction est livré tel quel, sans migration au premier boot |
| Démarrage du cluster | dans `start-app.sh`, **après** le montage du disque | l'instantané de base fige les processus ; un postmaster démarré à l'init y serait gelé sur un datadir encore inexistant |
| Connexion | `DATABASE_URL` posée sur le disque applicatif | surcharge hôte, rôle et base sans toucher au `config/database.yml` de l'application |
| Durabilité | `fsync = off`, WAL minimal | la base est reconstruite à chaque build et la copie du visiteur est jetable ; sous émulation, `fsync` domine le coût des migrations |

Le mot de passe du rôle (`postgres`) n'est pas un secret : la VM n'a aucun
réseau sortant et le cluster n'écoute que le loopback émulé (voir
[`SECURITY.md`](SECURITY.md)). N'embarquez jamais de vraies données.

Une variante PostgreSQL de l'application de démonstration sert de banc d'essai.
Elle n'est pas une seconde application mais une surcouche de quatre fichiers :

```bash
APP="$(bash tools/demo-app/preparer-demo-pg.sh)"
wsl -u root -e bash tools/build-v86-image/build-app-disk.sh "$APP"   --name demo-pg --base ghcr.io/pinfada/railsbox-base:3.3-r2
node tools/build-v86-image/make-delta-snapshot.mjs --name demo-pg --base base-3.3-r2
```

### Réparer une configuration incomplète

Une application Rails sérieuse refuse de démarrer si une clé manque. Le panneau
**Environnement** (en haut à droite de la sandbox) détecte ces variables dans les
journaux de boot, génère les secrets internes au bon format en un clic, offre un
champ pour les identifiants de services tiers, puis **injecte le tout dans la VM
et relance l'application à chaud** — sans reconstruire l'image.

Sur un diagnostic bloquant (base MySQL, contrainte de Ruby incompatible avec la
base, gem `sqlite3` absente du bundle de production, dossier qui n'est pas une
application Rails), la construction s'arrête et affiche un **rapport
d'incompatibilité avec un remède par point**, directement dans le résumé du
workflow.

---

### Quand la construction échoue

Un refus **amont** (avant construction) est déjà lisible : code, message et
remède dans le résumé du job. Un échec **aval** — `bundle install`, assets,
migration, capture d'instantané, publication — l'est désormais aussi. Le
workflow capture le journal de l'étape faillible et publie dans le résumé un
bloc **« Pourquoi la construction a échoué »** : catégorie, code stable,
extrait du journal qui prouve le diagnostic, et remède actionnable. Le journal
complet reste dans les traces du runner pour qui veut creuser.

La taxonomie vit dans
[`tools/build-v86-image/classifier-echec.mjs`](tools/build-v86-image/classifier-echec.mjs)
(module pur, testé). Elle nomme ce que le journal ne dit pas : le **paquet
Debian** à ajouter à la base derrière un `libpq-fe.h` introuvable, l'étage
amd64 derrière un « Exec format error », l'erreur ActiveRecord exacte derrière
une migration qui plante. Faute de motif connu, elle livre honnêtement les
trente dernières lignes utiles, débarrassées du bruit de progression Docker.
L'extrait est **caviardé** avant publication : le journal capturé n'a pas
traversé le masquage des secrets du runner.
