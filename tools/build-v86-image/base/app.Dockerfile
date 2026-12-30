# syntax=docker/dockerfile:1.7
# Construit le DISQUE APPLICATIF (hdb) railsbox découplé (ADR 0002), à partir
# de l'image de BASE. Le résultat exporté (/app) est mkfs'é en un petit ext2 de
# géométrie FIXE (512 Mo). Contient l'arbre de l'application, son bundle
# (BUNDLE_PATH=/app/vendor/bundle — gems natives i386 vivant avec l'app), ses
# assets précompilés et sa base pré-seedée.
#
# Contexte de build attendu : un arbre FILTRÉ de l'application Rails, fabriqué
# par build-app-disk.sh (APP_EXCLUDES) — .git, vendor/bundle, node_modules et
# les répertoires d'assets régénérés n'y figurent plus. Le `COPY . .` plus bas
# ne peut donc pas les faire entrer dans les 512 Mo du disque applicatif. Un
# `.dockerignore` fourni par l'application y est conservé, et BuildKit
# l'applique par-dessus.
#   docker build --platform linux/386 -f app.Dockerfile \
#     --build-arg BASE_IMAGE=railsbox-base-3.3 --build-arg … -t <tag> <app>

ARG BASE_IMAGE=railsbox-base-3.3
FROM ${BASE_IMAGE} AS appbuild

# La base pose déjà cette personnalité et l'image en hérite ; on la redéclare
# pour que ce Dockerfile reste correct même construit sur une base ancienne.
# Sans elle, les gems natives se compilent en s'étiquetant `x86_64-linux-x32`
# — binaires bons, plateforme fantôme (voir base/Dockerfile).
SHELL ["linux32", "/bin/sh", "-c"]

# Racine PUBLIQUE de la sandbox (« /depot » sur un Pages de projet, vide à la
# racine d'un domaine). Déclarée ici parce que la précompilation des assets en
# a besoin : les URL d'assets figées dans le CSS et le JS doivent porter le
# même préfixe que celles générées à l'exécution.
ARG MOUNT_PREFIX=""
ARG BUNDLE_WITHOUT="development:test"
# Clés jetables : ce build ne sert qu'à peupler /app (bundle, assets, base). Les
# vraies clés de session vivent dans l'env.sh figé de la base. BUNDLE_PATH pointe
# dans l'arbre app pour que le bundle soit exporté avec lui.
ENV RAILS_ENV=production \
    RACK_ENV=production \
    BUNDLE_WITHOUT=${BUNDLE_WITHOUT} \
    BUNDLE_JOBS=4 \
    BUNDLE_FROZEN=false \
    BUNDLE_FORCE_RUBY_PLATFORM=true \
    BUNDLE_PATH=/app/vendor/bundle \
    BUNDLE_GEMFILE=/app/Gemfile \
    NOKOGIRI_USE_SYSTEM_LIBRARIES=true \
    RAILS_RELATIVE_URL_ROOT=${MOUNT_PREFIX}/app \
    RAILS_SERVE_STATIC_FILES=true \
    RAILS_LOG_TO_STDOUT=1 \
    SECRET_KEY_BASE=appdisk-build-throwaway \
    ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT=0000000000000000000000000000000000000000000000000000000000000000

WORKDIR /app

# ---------------------------------------------------------------------------
# Surcouche de paquets système (ADR 0006)
# ---------------------------------------------------------------------------
# Ce Dockerfile-ci tourne sur le runner de CI, AVEC le réseau — contrairement au
# guest, qui n'en a aucun. On peut donc y faire un apt-get. Ce qu'on ne peut pas
# faire, c'est le laisser écrire dans /usr : ce répertoire vit sur le rootfs de
# base, disque séparé, immuable et mutualisé entre toutes les sandboxes. Seul
# /app voyage avec l'application.
#
# D'où la manœuvre : installer normalement (les gems natives compilent alors
# contre les en-têtes, ici, dans ce conteneur), puis RELOCALISER les fichiers
# des paquets nouvellement installés sous /app/opt/systeme, et écrire le script
# qui les remet dans le chemin de recherche du guest. Les gems compilées, elles,
# vivent déjà sur le disque applicatif (BUNDLE_PATH=/app/vendor/bundle) et
# n'exigent que le SONAME à l'exécution — LD_LIBRARY_PATH suffit.
#
# Le script d'activation est sourcé par app-env.sh, sur le DISQUE APPLICATIF :
# aucune modification de la base n'est nécessaire, la surcouche fonctionne donc
# aussi sur les bases déjà publiées.
#
# SÉCURITÉ : SYSTEM_PACKAGES vient de la table gem → paquets et de la clé
# `system_packages:` de railsbox.yml, donc de code TIERS. Les noms sont validés
# en liste blanche stricte par tools/detect/paquets-systeme.mjs (grammaire
# Debian, premier caractère alphanumérique — donc aucune option apt déguisée) et
# le `--` ci-dessous ferme définitivement la porte : tout ce qui suit est un
# opérande, jamais une option.
# L'installation précède `bundle install` : c'est ce qui permet à une gem
# native de compiler contre les en-têtes fraîchement posées. La relocalisation,
# elle, vient bien plus bas — après `COPY . .`, qui écraserait sinon l'arbre
# relocalisé si l'application possédait elle-même un dossier `opt/`.
ARG SYSTEM_PACKAGES=""
RUN <<'RIB_SYSTEME_INSTALL'
set -eu
: > /tmp/rib-paquets-avant
if [ -z "${SYSTEM_PACKAGES}" ]; then
  echo "[build] aucune surcouche système : la base fournit tout"
  exit 0
fi
# Garde-fou de dernier recours, indépendant de la validation en amont : un nom
# qui ne commence pas par une lettre ou un chiffre, ou qui contient autre chose
# que la grammaire Debian, ne peut pas devenir une option d'apt-get.
for nom in ${SYSTEM_PACKAGES}; do
  case "$nom" in
    [a-z0-9]*) ;;
    *) echo "[build] nom de paquet système refusé : ${nom}" >&2; exit 1 ;;
  esac
  case "$nom" in
    *[!a-z0-9+.-]*) echo "[build] nom de paquet système refusé : ${nom}" >&2; exit 1 ;;
  esac
done
echo "[build] surcouche système demandée : ${SYSTEM_PACKAGES}"
dpkg-query -W -f='${Package}\n' | sort > /tmp/rib-paquets-avant
apt-get update
# shellcheck disable=SC2086
apt-get install -y --no-install-recommends -- ${SYSTEM_PACKAGES}
rm -rf /var/lib/apt/lists/*
RIB_SYSTEME_INSTALL

# Bundle d'abord (couche cachée tant que le Gemfile ne bouge pas). Le lockfile
# du dépôt ne connaît souvent que x86_64-linux : on ajoute la plateforme i386
# (x86-linux) + ruby pour que les gems natives compilent avec la toolchain base.
ARG DATABASE=sqlite3
COPY Gemfile* ./
RUN --mount=type=bind,source=.,target=/rib-source,ro set -eu; \
    if [ ! -f /rib-source/config/database.yml ]; then \
      mkdir -p config; \
      printf 'production:\n  adapter: %s\n' "$DATABASE" > config/database.yml; \
    fi; \
    if grep -Eq '(^|[^#[:alnum:]_])(gemspec|load_gemspec)\b' Gemfile; then \
      for fichier in /rib-source/*.gemspec; do [ ! -f "$fichier" ] || cp "$fichier" ./; done; \
      [ ! -d /rib-source/lib ] || cp -a /rib-source/lib ./; \
    fi; \
    bundle lock --add-platform x86-linux ruby && bundle install

# Résidus de compilation des gems natives. Le disque applicatif est figé à
# 512 Mo (ADR 0002) et peuplé par un `docker export`, donc par TOUT ce qui vit
# sous /app. Une gem compilée depuis les sources — et railsbox les compile
# TOUTES, BUNDLE_FORCE_RUBY_PLATFORM oblige — y laisse ses objets
# intermédiaires, dont plus rien n'a besoin une fois le `.so` produit et
# installé.
#
# Mesuré le 21/08/2026 sur woofed-crm : 1 604 Mo d'objets .o/.a sur 1 895 Mo de
# gems, dont 1 677 Mo pour grpc seul, qui retombe à 55 Mo. L'application ne
# tenait pas dans 512 Mo à cause de cela seul.
#
# LES SOURCES AUSSI. Une gem compilée garde son arbre C/C++ : 45 Mo de plus sur
# woofed-crm, dont l'essentiel pour grpc. Ruby ne lit jamais un `.c` ni un `.h` à
# l'exécution — la compilation a eu lieu ici, au build.
#
# JAMAIS LES `.so` : ce sont eux que Ruby charge. En supprimer un ne casse rien
# à la construction — l'erreur surgit au boot de la VM, chez le visiteur.
RUN find ${BUNDLE_PATH} -type f \( -name '*.o' -o -name '*.a' -o -name '*.c' -o -name '*.cc' -o -name '*.cpp' -o -name '*.cxx' -o -name '*.h' -o -name '*.hpp' \) -delete 2>/dev/null || true

COPY . .

# Neutralise le CR ajouté aux shebangs par certains checkouts Windows, sans
# modifier le dépôt source ni normaliser aveuglément les fichiers binaires.
RUN set -eu; \
    cr="$(printf '\r')"; \
    find . -type f -exec sh -c 'cr=$1; shift; for file do first="$(head -n 1 "$file" 2>/dev/null || true)"; case "$first" in "#!"*"$cr") sed -i "1s/\r$//" "$file" ;; esac; done' sh "$cr" {} +
# COPY . . a rétabli le Gemfile.lock du dépôt : on ré-ajoute la plateforme i386,
# sinon bundle exec refuse le bundle pourtant installé.
RUN set -eu; \
    if ! bundle exec puma --version >/dev/null 2>&1; then \
      printf '\n# Ajout d exécution générique RailsBox (copie embarquée uniquement).\ngem "puma"\n' >> Gemfile; \
      bundle install; \
    fi; \
    bundle lock --add-platform x86-linux ruby; \
    bundle check; \
    find ${BUNDLE_PATH} -type f \( -name '*.o' -o -name '*.a' -o -name '*.c' -o -name '*.cc' -o -name '*.cpp' -o -name '*.cxx' -o -name '*.h' -o -name '*.hpp' \) -delete 2>/dev/null || true

# Certains replis de gems ont besoin d'un gestionnaire de paquets uniquement
# pour leur installation. Le résultat utile vit ensuite dans vendor/bundle ;
# conserver tout l'outil et ses dépendances étoufferait le disque applicatif.
ARG BUILD_ONLY_SYSTEM_PACKAGES=""
RUN <<'RIB_SYSTEME_BUILD_ONLY'
set -eu
if [ -z "${BUILD_ONLY_SYSTEM_PACKAGES}" ]; then exit 0; fi
for nom in ${BUILD_ONLY_SYSTEM_PACKAGES}; do
  case "$nom" in
    [a-z0-9]*) ;;
    *) echo "[build] nom de paquet transitoire refusé : ${nom}" >&2; exit 1 ;;
  esac
  case "$nom" in
    *[!a-z0-9+.-]*) echo "[build] nom de paquet transitoire refusé : ${nom}" >&2; exit 1 ;;
  esac
done
echo "[build] retrait des paquets de compilation : ${BUILD_ONLY_SYSTEM_PACKAGES}"
# shellcheck disable=SC2086
apt-get purge -y --auto-remove -- ${BUILD_ONLY_SYSTEM_PACKAGES}
RIB_SYSTEME_BUILD_ONLY

# Relocalisation de la surcouche (ADR 0006). Les paquets sont installés dans
# /usr, qui vit sur le rootfs de base — disque séparé, immuable, mutualisé. On
# recopie donc les fichiers des paquets NOUVELLEMENT installés sous
# /app/opt/systeme, seul arbre qui voyage avec l'application, et l'on écrit le
# script qui les remet dans le chemin de recherche du guest.
#
# Après `COPY . .` à dessein : une application possédant un dossier `opt/`
# écraserait sinon l'arbre relocalisé.
ARG APP_DISK_MB=512
RUN <<'RIB_SYSTEME_RELOC'
set -eu
RACINE=/app/opt/systeme
[ -s /tmp/rib-paquets-avant ] || { echo "[build] pas de surcouche à relocaliser"; exit 0; }

apres=$(mktemp); liste=$(mktemp)
dpkg-query -W -f='${Package}\n' | sort > "$apres"
nouveaux=$(comm -13 /tmp/rib-paquets-avant "$apres")
echo "[build] $(printf '%s\n' "$nouveaux" | grep -c .) paquets nouvellement installés"
for p in $nouveaux; do dpkg -L "$p"; done | sort -u > "$liste"

mkdir -p "$RACINE"
while IFS= read -r brut; do
  # Documentation, manuels et traductions : inutiles dans une VM sans terminal,
  # et ce sont eux qui gonflent le plus vite un disque applicatif de 512 Mo.
  case "$brut" in
    /usr/share/doc/*|/usr/share/man/*|/usr/share/lintian/*|/usr/share/locale/*) continue ;;
    # CE QUI NE SERT QU'À COMPILER ET À LIER n'a rien à faire dans la VM. Les
    # paquets `-dev` sont installés parce que les gems natives en ont besoin AU
    # BUILD ; leurs archives statiques et leurs en-têtes ne sont jamais chargés
    # à l'exécution, où seul le `.so` compte.
    #
    # Mesuré le 21/08/2026 sur woofed-crm : surcouche de 230 Mo, dont 84 Mo
    # d'archives `.a` et 21 Mo d'en-têtes. 105 Mo sur 230 — et l'application
    # passait de 633 Mo à 528 Mo pour la seule géométrie de 512 Mo. Même classe
    # de défaut que les résidus `.o` du bundle, sur l'autre arbre.
    *.a|*.la) continue ;;
    /usr/include/*) continue ;;
    /usr/lib/*/pkgconfig/*|/usr/share/pkgconfig/*|/usr/share/aclocal/*) continue ;;
    /) continue ;;
  esac
  # Debian a fusionné /usr : /lib, /bin et /sbin sont des LIENS vers /usr/…, et
  # dpkg -L rend les deux formes. Sans cette normalisation, la copie tente de
  # créer un répertoire là où un lien existe déjà.
  parent=$(readlink -f "$(dirname "$brut")" 2>/dev/null || dirname "$brut")
  chemin="$parent/$(basename "$brut")"
  if [ -d "$chemin" ] && [ ! -L "$chemin" ]; then mkdir -p "$RACINE$chemin"; continue; fi
  [ -e "$chemin" ] || [ -L "$chemin" ] || continue
  mkdir -p "$RACINE$(dirname "$chemin")"
  cp -a "$chemin" "$RACINE$chemin"
done < "$liste"

poids=$(du -sm "$RACINE" | cut -f1)
echo "[build] surcouche relocalisée : ${poids} Mo dans ${RACINE}"
# Le disque applicatif a une géométrie FIXE de 512 Mo (ADR 0002) partagée par
# l'application, son bundle, sa base seedée ET la surcouche. On tranche ici,
# avec le chiffre : mesuré, ffmpeg pèse 623 Mo à lui seul et ne tiendra jamais.
plafond=$(( APP_DISK_MB * 3 / 5 ))
if [ "$poids" -gt "$plafond" ]; then
  echo "✗ La surcouche système pèse ${poids} Mo, au-delà des ${plafond} Mo qu'un" >&2
  echo "  disque applicatif de ${APP_DISK_MB} Mo peut lui céder sans étouffer" >&2
  echo "  l'application, son bundle et sa base." >&2
  echo "  Retirez des paquets de system_packages:, ou demandez leur entrée dans la" >&2
  echo "  base mutualisée avec le gabarit « Ma stack n'est pas prise en charge »." >&2
  exit 1
fi

mkdir -p /app/.railsbox
cat > /app/.railsbox/systeme.sh <<'ACTIVATION'
# Surcouche de paquets système, relocalisée sur le disque applicatif (ADR 0006).
# Sourcée par app-env.sh, après le montage de /app par start-app.sh — donc sans
# rien exiger de la base, qui reste immuable et fonctionne telle quelle.
RIB_SYS=/app/opt/systeme
if [ -d "$RIB_SYS" ]; then
  for rep in "$RIB_SYS/usr/lib/i386-linux-gnu" "$RIB_SYS/usr/lib"; do
    [ -d "$rep" ] && LD_LIBRARY_PATH="$rep${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  done
  export LD_LIBRARY_PATH
  for rep in "$RIB_SYS/usr/bin" "$RIB_SYS/usr/sbin"; do
    [ -d "$rep" ] && PATH="$rep:$PATH"
  done
  export PATH
fi
ACTIVATION
RIB_SYSTEME_RELOC

# Auto-connexion du visiteur (contrainte produit : arriver sur une démonstration
# peuplée, session ouverte). Déposé dans l'arbre de l'application plutôt que
# dans la base : le middleware doit s'insérer DANS la pile de Rails, après la
# session et Warden, ce que seul un initialiseur permet. Vide quand le manifeste
# n'en demande pas — aucun fichier n'est alors créé.
#
# SÉCURITÉ : contenu produit par auto-login.mjs à partir de railsbox.yml, donc
# de code TIERS. Écrit VERBATIM, jamais évalué ici ; il ne s'exécute que dans le
# guest, où le code de l'application tourne déjà.
ARG AUTO_LOGIN_INITIALIZER=""
RUN <<'RIB_AUTOLOGIN'
set -eu
if [ -n "${AUTO_LOGIN_INITIALIZER}" ]; then
  mkdir -p config/initializers
  printf '%s\n' "${AUTO_LOGIN_INITIALIZER}" > config/initializers/zzz_railsbox_auto_login.rb
  ruby -c config/initializers/zzz_railsbox_auto_login.rb
  echo "[build] auto-connexion installée"
else
  echo "[build] aucune auto-connexion demandée"
fi
RIB_AUTOLOGIN

# Neutralisation de config.force_ssl DANS LE GUEST (force-ssl.mjs). La sandbox
# n'a aucune terminaison TLS : Puma écoute en clair et le pont série transporte
# des octets. Sans cet initialiseur, une application en force_ssl — le défaut
# d'un `rails new` depuis Rails 7 — répond 301 vers https en boucle et
# n'émettrait que des cookies « secure ».
#
# Déposé dans l'arbre applicatif et non dans la base : la neutralisation doit
# s'appliquer AVANT la construction de la pile de middlewares de CETTE
# application, ce que seul un initialiseur permet. Inerte hors sandbox (garde
# RAILSBOX_SANDBOX), désarmé par RAILSBOX_KEEP_FORCE_SSL=1.
ARG FORCE_SSL_INITIALIZER=""
RUN <<'RIB_FORCE_SSL'
set -eu
if [ -n "${FORCE_SSL_INITIALIZER}" ]; then
  mkdir -p config/initializers
  printf '%s\n' "${FORCE_SSL_INITIALIZER}" > config/initializers/zzz_railsbox_force_ssl.rb
  ruby -c config/initializers/zzz_railsbox_force_ssl.rb
  echo "[build] force_ssl neutralisé dans le guest"
else
  echo "[build] force_ssl conservé (RAILSBOX_KEEP_FORCE_SSL)"
fi
RIB_FORCE_SSL

# La VM n'a aucun réseau sortant. Active Storage reçoit donc un service Disk
# propre à la sandbox, injecté seulement quand la gem est présente.
ARG ACTIVE_STORAGE_INITIALIZER=""
RUN <<'RIB_ACTIVE_STORAGE'
set -eu
if [ -n "${ACTIVE_STORAGE_INITIALIZER}" ]; then
  mkdir -p config/initializers storage
  printf '%s\n' "${ACTIVE_STORAGE_INITIALIZER}" > config/initializers/zzz_railsbox_active_storage.rb
  ruby -c config/initializers/zzz_railsbox_active_storage.rb
  echo "[build] Active Storage redirigé vers le disque local de la sandbox"
fi
RIB_ACTIVE_STORAGE

# Les helpers Rails generent des URL prefixees par RAILS_RELATIVE_URL_ROOT,
# tandis que RouteSet#recognize_path attend un chemin interne. Quelques
# applications repassent directement une URL de helper a cette API. Le shim
# reproduit alors le retrait de SCRIPT_NAME effectue par le serveur web.
ARG RELATIVE_ROUTES_INITIALIZER=""
RUN <<'RIB_RELATIVE_ROUTES'
set -eu
mkdir -p config/initializers
printf '%s\n' "${RELATIVE_ROUTES_INITIALIZER}" > config/initializers/zzz_railsbox_relative_routes.rb
ruby -c config/initializers/zzz_railsbox_relative_routes.rb
RIB_RELATIVE_ROUTES

# Assets précompilés sur l'étage amd64 (tailwindcss-ruby, dartsass-ruby et les
# chaînes npm n'ont aucun binaire i386 — voir assets-amd64.Dockerfile). Le
# contexte nommé « railsbox-assets » est TOUJOURS fourni par build-app-disk.sh :
# vide quand la précompilation a lieu dans le guest, ce COPY ne crée alors que
# des répertoires. Il précède la précompilation i386, qui ne tourne que dans
# l'autre cas.
#
# Le contexte est copié D'UN BLOC parce que sa forme n'est plus fixe : outre
# `public/assets` et `app/assets/builds`, il peut porter `public/vite`,
# `public/packs` ou tout répertoire déclaré en `assets.output` — et un COPY ne
# se met pas en boucle. Ce contexte ne contient QUE ce que l'étage amd64 a
# rassemblé sous /rib-export (voir assets-amd64.Dockerfile).
COPY --from=railsbox-assets . ./

# Précompilation des assets DANS le guest (importmap/propshaft pur : tout se
# fait avec le Ruby i386 de la base). Vaut 0 dès que l'étage amd64 s'en est
# chargé — relancer ici échouerait précisément sur les binaires absents.
ARG ASSET_PRECOMPILE=1
ARG HOST_ASSETS=0
ARG PRECOMPILED_ASSETS_INITIALIZER=""
# Le bloc `env:` du railsbox.yml vaut aussi PENDANT la construction. Toute
# étape qui DÉMARRE l'application — assets:precompile, la préparation de la base,
# les seeds —
# charge ses initialiseurs, et un initialiseur qui exige une variable (clé de
# chiffrement, hôte autorisé) fait échouer la construction alors que le guest,
# lui, aurait eu la variable. L'étage amd64 le fait déjà (assets-amd64.Dockerfile) ;
# les étages i386 le faisaient pas — défaut trouvé par la première application
# privée passée à la construction.
#
# SÉCURITÉ : APP_ENV_MANIFEST vient de railsbox.yml, donc de code TIERS. Ses
# valeurs sont déjà entre apostrophes (manifest-to-args.mjs) : le `.` les charge
# sans jamais évaluer un $(commande), qui reste une chaîne littérale.
ARG APP_ENV_MANIFEST=""
RUN <<'RIB_ASSETS'
set -eu
{ printf '%s' "${APP_ENV_MANIFEST}"; echo; } > /tmp/rib-env.sh
set -a
. /tmp/rib-env.sh
set +a
rm -f /tmp/rib-env.sh
if [ "${HOST_ASSETS}" = 1 ]; then
  fichiers="$(find public/assets -type f | wc -l)"
  # Garde-fou : un étage amd64 muet laisserait une application sans CSS, panne
  # que le visiteur ne découvrirait qu'à l'affichage de la page.
  if [ "${fichiers}" -eq 0 ]; then
    echo "[build] AUCUN asset reçu de l'étage amd64 — construction interrompue" >&2
    exit 1
  fi
  mkdir -p config/initializers
  printf '%s\n' "${PRECOMPILED_ASSETS_INITIALIZER}" > config/initializers/zzz_railsbox_precompiled_assets.rb
  ruby -c config/initializers/zzz_railsbox_precompiled_assets.rb
  echo "[build] ${fichiers} assets précompilés reçus de l'étage amd64"
elif [ "${ASSET_PRECOMPILE}" = 1 ]; then
  bundle exec rails assets:precompile --trace
else
  echo "[build] aucun pipeline d'assets détecté"
fi
RIB_ASSETS

# Base préparée + seedée PENDANT le build : le premier boot n'a ni migration ni
# amorçage à faire, et l'instantané delta capture une base déjà peuplée. Redis
# de la base démarré au cas où des seeds enfileraient des jobs.
#
# PostgreSQL suit exactement la même logique que le fichier sqlite3, à ceci près
# que l'« état » est un répertoire : le cluster est initialisé dans
# PG_DATA_DIR (/app/var/pg), migré, seedé, puis ARRÊTÉ PROPREMENT — c'est cet
# arrêt qui rend le datadir cohérent sur disque avant le mkfs de l'ext2. Le
# datadir étant sous /app, il est exporté avec l'arbre applicatif et voyage avec
# lui : le visiteur reçoit une base déjà peuplée, sans migration au boot.
ARG WITH_REDIS=0
ARG WITH_POSTGRES=0
ARG PG_VERSION=15
ARG PG_DATA_DIR=""
ARG PG_DATABASE_URL=""
ARG SQLITE_DATABASE_URL=""
# La préparation ne SÈME jamais : `db:prepare` chargeait aussi db/seeds.rb
# sur une base qu'il venait d'initialiser, et railsbox rejouait ensuite
# SEED_COMMAND — les seeds tournaient deux fois. Ce défaut n'est atteint que
# si l'argument arrive vide : build-app-disk.sh le passe toujours, calculé
# par manifest-to-args.mjs. Il doit quand même dire la même chose que lui.
ARG DB_PREPARE_COMMAND="bundle exec rails db:create db:schema:load db:migrate"
ARG SEED_COMMAND=""
ARG SEED_OPTIONAL=0
# Voir le bloc « env: pendant la construction » de l'étage assets ci-dessus.
ARG APP_ENV_MANIFEST=""
RUN <<'RIB_DB'
set -eu
export RAILSBOX_SANDBOX=1
if [ "${WITH_REDIS}" = 1 ]; then
  redis-server --daemonize yes --port 6379 --save '' --appendonly no
  # Même raison qu'au boot du guest : les seeds enfilent souvent des jobs, et
  # une application repliée sur :inline échoue sur un job planifié.
  export REDIS_URL=redis://127.0.0.1:6379/0
fi
mkdir -p tmp/pids tmp/cache log storage
if [ "${WITH_POSTGRES}" = 1 ]; then
  export PGDATA="${PG_DATA_DIR}"
  export RIB_PG_VERSION="${PG_VERSION}"
  export DATABASE_URL="${PG_DATABASE_URL}"
  sh /opt/rib/postgres.sh start
elif [ -n "${SQLITE_DATABASE_URL}" ]; then
  # Ce build tourne en RAILS_ENV=production : sans DATABASE_URL, l'application
  # lit le bloc `production:` de son propre config/database.yml — souvent
  # PostgreSQL-only sur une application déployée, que la clé `database:
  # sqlite3` de railsbox.yml ne ramenait alors à rien. DATABASE_URL prime sur
  # database.yml : l'override devient réel, ici comme au démarrage du guest
  # (même valeur écrite dans app-env.sh plus bas).
  export DATABASE_URL="${SQLITE_DATABASE_URL}"
fi
# En dernier, comme dans app-env.sh : le bloc env: a le dernier mot, y compris
# sur DATABASE_URL — une application peut imposer sa propre chaîne.
{ printf '%s' "${APP_ENV_MANIFEST}"; echo; } > /tmp/rib-env.sh
set -a
. /tmp/rib-env.sh
set +a
rm -f /tmp/rib-env.sh
sh -c "${DB_PREPARE_COMMAND}"
if [ -n "${SEED_COMMAND}" ]; then
  if [ "${SEED_OPTIONAL}" = 1 ]; then
    sh -c "${SEED_COMMAND}" || echo "[build] seeds partiels — non bloquant"
  else
    sh -c "${SEED_COMMAND}"
  fi
  # Des seeds qui s'exécutent n'insèrent pas forcément quoi que ce soit.
  #
  # L'analyse amont sait dire qu'un db/seeds.rb est absent, vide ou réduit à des
  # commentaires. Elle ne peut pas savoir qu'un fichier de trente lignes bien
  # réelles n'a rien créé — un `if ENV["ADMIN_EMAIL"] … else puts "skipping"`
  # suffit, et c'est un patron courant sur les applications déployables. Mesuré
  # le 20/08/2026 sur une application tierce : seeds verts, base vide, sandbox
  # ouvrant sur un écran « créez le premier compte ».
  #
  # On compte donc pour de bon, ici, où la base existe encore. Le marqueur est
  # relu et EFFACÉ par build-app-disk.sh après l'export : il ne voyage pas dans
  # le disque livré.
  mkdir -p /app/.railsbox
  cat > /tmp/rib-compter.rb <<'RUBY'
# Défensif de bout en bout : ce contrôle est un confort de diagnostic, il ne
# doit jamais coûter une construction. Toute erreur est avalée en le disant.
begin
  connexion = ActiveRecord::Base.connection
  internes = %w[schema_migrations ar_internal_metadata]
  total = connexion.tables.reject { |table| internes.include?(table) }.sum do |table|
    connexion.select_value("SELECT COUNT(*) FROM #{connexion.quote_table_name(table)}").to_i
  end
  puts "[build] #{total} enregistrement(s) en base après les seeds"
  File.write("/app/.railsbox/base-vide", "") if total.zero?
rescue StandardError => erreur
  puts "[build] comptage des enregistrements impossible (#{erreur.class}) — contrôle ignoré"
end
RUBY
  bundle exec rails runner /tmp/rib-compter.rb || echo "[build] comptage impossible — contrôle ignoré"
  rm -f /tmp/rib-compter.rb
fi
if [ "${WITH_REDIS}" = 1 ]; then redis-cli shutdown nosave || true; fi
if [ "${WITH_POSTGRES}" = 1 ]; then
  PGDATA="${PG_DATA_DIR}" RIB_PG_VERSION="${PG_VERSION}" sh /opt/rib/postgres.sh stop
  du -sh "${PG_DATA_DIR}"
fi
# Journaux/caches de build : inutiles sur le disque livré, ils gonflent l'ext2.
rm -rf log/* tmp/* 2>/dev/null || true
RIB_DB

# Environnement propre à l'application, sourcé par start-app.sh après montage
# du disque applicatif. C'est LE canal par lequel le guest apprend quelle base
# la sandbox utilise : RAILSBOX_DATABASE commande le démarrage (ou non) du
# cluster PostgreSQL, PGDATA en désigne le datadir sur ce même disque, et
# DATABASE_URL fait pointer Rails dessus quel que soit son config/database.yml.
#
# SÉCURITÉ : APP_ENV_MANIFEST provient de railsbox.yml, donc de code TIERS. Il
# est écrit VERBATIM, jamais évalué ici : les valeurs sont déjà single-quotées
# par manifest-to-args.mjs (un `$(commande)` reste une chaîne littérale) et les
# noms de variables sont validés à l'analyse du manifeste (invalid-env-name).
#
# RAILSBOX_SANDBOX marque le contexte d'exécution : l'initialiseur
# d'auto-connexion s'en sert comme garde et reste inerte partout ailleurs. Il
# est posé ici, sur le disque applicatif, plutôt que dans l'env.sh de la base —
# celle-ci est publiée et immuable, la toucher imposerait une nouvelle version.
#
# MOUNT_PREFIX : racine PUBLIQUE de la sandbox, « /depot » sur un Pages de
# projet, vide à la racine d'un domaine. L'application est montée sur
# « <préfixe>/app » et non sur « /app » : sans cela Rails générerait ses liens
# et ses URL d'assets à la racine du domaine, hors du site — et hors de la
# portée du Service Worker, qui ne pourrait même pas les rattraper.
ARG APP_ENV_MANIFEST=""
RUN <<'RIB_APP_ENV'
set -eu
mkdir -p /app/.railsbox
{
  # EN PREMIER : la surcouche système (ADR 0006). LD_LIBRARY_PATH et PATH
  # doivent être posés avant tout le reste — le cluster PostgreSQL comme Puma
  # sont lancés par start-app.sh après ce sourcing, et une gem FFI cherche sa
  # bibliothèque au premier `require`. Le test d'existence garde le fichier
  # facultatif : sans surcouche, il n'est pas écrit.
  # `if` plutôt que `[ … ] && …` : start-app.sh tourne sous `set -e`, et un
  # test faux en fin de fichier sourcé y ferait remonter un état d'échec.
  echo 'if [ -f /app/.railsbox/systeme.sh ]; then . /app/.railsbox/systeme.sh; fi'
  echo "export RAILSBOX_SANDBOX=1"
  echo "export RAILS_RELATIVE_URL_ROOT=${MOUNT_PREFIX}/app"
  echo "export RAILSBOX_DATABASE=${DATABASE}"
  # railsbox DÉMARRE Redis (guest-init.sh) : encore faut-il le dire à
  # l'application. Sans REDIS_URL, une application qui teste la présence de
  # Redis conclut à son absence et se rabat sur un adaptateur dégradé —
  # ActiveJob :inline, qui ne sait pas planifier (`set(wait_until:)` lève
  # NotImplementedError). Fournir un service sans l'annoncer revient à ne pas
  # le fournir. Le bloc env: du railsbox.yml, écrit plus bas, garde le dernier
  # mot pour une application qui veut une autre base ou un autre hôte.
  # Et la réciproque, qui manquait : quand Redis n'est PAS démarré, il faut
  # retirer REDIS_URL, pas se contenter de ne pas l'écrire. Le rootfs de base
  # l'exporte INCONDITIONNELLEMENT (base/Dockerfile), alors que guest-init.sh
  # ne démarre Redis que sur RIB_WITH_REDIS=1 : toute sandbox annonçait donc un
  # Redis qui n'existait pas. Une application défensive — `if
  # ENV["REDIS_URL"].present?` … `else :memory_store`, le patron correct et très
  # répandu — prenait la branche Redis et ne démarrait plus du tout.
  #
  # Mesuré le 20/08/2026 sur une application tierce (Rails 8.1, cache_store
  # conditionnel, gem redis absente du Gemfile) : « Unable to load application:
  # Could not find cache store adapter for redis_cache_store ». L'application
  # était juste, la base mentait.
  #
  # La correction vit ICI et pas seulement dans la base parce que les bases
  # publiées sont figées : 3.3-r2 restera telle quelle, et le disque applicatif
  # est la seule couche qui puisse la corriger — il est sourcé après elle
  # (start-app.sh : env.sh, puis app-env.sh).
  if [ "${WITH_REDIS}" = 1 ]; then
    echo "export REDIS_URL=redis://127.0.0.1:6379/0"
  else
    echo "unset REDIS_URL"
  fi
  if [ "${WITH_POSTGRES}" = 1 ]; then
    echo "export PGDATA=${PG_DATA_DIR}"
    echo "export DATABASE_URL='${PG_DATABASE_URL}'"
  elif [ -n "${SQLITE_DATABASE_URL}" ]; then
    # Symétrique de PostgreSQL : sans DATABASE_URL, une application dont le
    # bloc `production:` pointe ailleurs ignorerait le fichier sqlite3 que la
    # construction vient pourtant de créer et de peupler.
    echo "export DATABASE_URL='${SQLITE_DATABASE_URL}'"
  fi
  # En DERNIER : le bloc `env:` du railsbox.yml a le dernier mot, y compris sur
  # DATABASE_URL — une application peut ainsi imposer sa propre chaîne.
  printf '%s\n' "${APP_ENV_MANIFEST}"
} > /app/.railsbox/app-env.sh
chmod 600 /app/.railsbox/app-env.sh
RIB_APP_ENV

# Fichiers de registre : un jeton versionné peut y vivre, et ce disque est PUBLIC.
# Ils ne servent qu'à installer des paquets, ce que l'étage amd64 a fait sur sa
# propre copie. Le guest n'a ni npm ni yarn, et rien ne les ouvre au démarrage :
# mesuré le 30/12/2026 sur la démonstration, aucun des 81 199 accès relevés par
# strace (start-app.sh, puis cinq pages) ne les vise.
#
# `.bundle/config` n'est PAS du lot : Bundler le relit à chaque démarrage. C'est
# l'analyse qui refuse la construction quand il porte un identifiant
# (tools/detect/fichiers-secrets.mjs).
#
# EN DERNIER : une étape ajoutée plus bas pourrait les remettre.
RUN rm -rf .npmrc .yarnrc.yml .netrc
