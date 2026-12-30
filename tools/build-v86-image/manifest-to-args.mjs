#!/usr/bin/env node
// Traduit le manifeste d'une application Rails (auto-détection + railsbox.yml)
// en arguments de construction du Dockerfile paramétré.
//
//   node tools/build-v86-image/manifest-to-args.mjs <dossier-application> [--json]
//
// Sortie standard : des affectations shell `CLE='valeur'` (consommables par
// `eval`), ou le manifeste et les arguments en JSON avec --json. Le rapport
// d'analyse part sur la sortie d'erreur : il informe sans polluer les données.
// Sort en 1 si un diagnostic bloquant existe, 2 en cas d'échec de l'analyse.
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ASSET_STAGE, binaryAssetGems, planAssets } from "../detect/assets.mjs";
import { mecanismeCouvert, messageMecanismeInconnu } from "../detect/authentification.mjs";
import { detectApp, readOptionalFile } from "../detect/detect.mjs";
import { sandboxSansDonneesFindings } from "../detect/donnees-demo.mjs";
import { planExclusions } from "../detect/exclusions.mjs";
import { DEROGATION_CLES, fichiersSecretsFindings } from "../detect/fichiers-secrets.mjs";
import { createFinding, SEVERITY } from "../detect/findings.mjs";

/** @typedef {import("../detect/findings.mjs").Finding} Finding */
import { EXCLUDED_GROUPS, parseGemfileGroups, parseLockSpecs } from "../detect/gems.mjs";
import { mergeManifest, parseRailsboxYml } from "../detect/manifest.mjs";
import { KEEP_FORCE_SSL_VALUE, KEEP_FORCE_SSL_VARIABLE } from "../detect/ssl.mjs";
import { validateSystemPackages } from "../detect/paquets-systeme.mjs";
import { satisfiesRubyRequirement } from "../detect/ruby-requirement.mjs";
import { randomUUID } from "node:crypto";

import { buildAutoLoginInitializer } from "./auto-login.mjs";
import {
  KEEP_VARIABLE as KEEP_ACTIVE_STORAGE_VARIABLE,
  buildActiveStorageInitializer,
} from "./active-storage.mjs";
import { buildForceSslInitializer } from "./force-ssl.mjs";
import { buildPrecompiledAssetsInitializer } from "./precompiled-assets.mjs";
import { buildRelativeRoutesInitializer } from "./relative-routes.mjs";
import { formatReport, hasBlocking } from "../detect/report.mjs";
import { requiredBaseRevision, unsupportedPackages } from "./split-config.mjs";

/** @typedef {import("../detect/manifest.mjs").Manifest} Manifest */

const EXIT_BLOCKING = 1;
const EXIT_USAGE = 2;

/**
 * Dernier niveau de correctif connu pour chaque série de Ruby. Une version
 * partielle (« 3.2 ») ne peut pas être téléchargée telle quelle : les archives
 * de cache.ruby-lang.org sont nommées par version complète.
 */
export const RUBY_PATCH_LEVELS = Object.freeze({
  4.0: "4.0.6",
  3.1: "3.1.7",
  3.2: "3.2.9",
  3.3: "3.3.12",
  3.4: "3.4.5",
});

/** Version retenue quand l'application n'en déclare aucune. */
export const DEFAULT_RUBY_VERSION = "3.3.12";

/** Version majeure de PostgreSQL de la base Debian bookworm i386. */
export const DEFAULT_PG_VERSION = "15";

/**
 * Groupes à exclure pendant le build. Si les seeds utilisent une gem rangée
 * dans un groupe normalement exclu, ce groupe doit être installé le temps de
 * construire la base de démonstration.
 * @param {string|null|undefined} gemfile source du Gemfile
 * @param {string|null|undefined} seeds sources de db/seeds.rb et db/seeds/**
 * @returns {string} liste Bundler séparée par des deux-points
 */
export function bundleWithoutForSeeds(gemfile, seeds) {
  const source = typeof seeds === "string" ? seeds : "";
  const requiredGroups = new Set();
  for (const [gem, groups] of parseGemfileGroups(gemfile)) {
    if (!groups.some((group) => EXCLUDED_GROUPS.includes(group))) continue;
    const requireName = gem.replaceAll("-", "_");
    const constant = gem
      .split(/[-_]/)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("");
    const escaped = requireName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const used =
      new RegExp(`\\brequire\\s*[('"]+${escaped}(?:[/"'])`).test(source) ||
      new RegExp(`\\b${constant}\\b`).test(source);
    if (used) groups.forEach((group) => requiredGroups.add(group));
  }
  return EXCLUDED_GROUPS.filter((group) => !requiredGroups.has(group)).join(":");
}

async function readSeedTree(appDir, mainSeed) {
  const sources = [mainSeed ?? ""];
  const pending = [join(appDir, "db", "seeds")];
  let count = 0;
  while (pending.length > 0 && count < 200) {
    const dir = pending.pop();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && entry.name.endsWith(".rb")) {
        sources.push((await readOptionalFile(path)) ?? "");
        count += 1;
      }
    }
  }
  return sources.join("\n");
}

/**
 * Répertoire de données du cluster PostgreSQL — SUR LE DISQUE APPLICATIF.
 *
 * C'est le choix structurant de la prise en charge de PostgreSQL (ADR 0002) :
 * le datadir voyage avec l'application, donc l'état déjà migré et seedé au
 * build est capturé dans l'ext2 applicatif, exactement comme le fichier
 * sqlite3. Corollaire : le cluster ne peut démarrer qu'APRÈS le montage de hdb,
 * jamais dans l'init de la base — dont l'instantané fige les processus.
 */
export const PG_DATA_DIR = "/app/var/pg";

/**
 * Emplacement du fichier sqlite3 servi dans la VM, RELATIF à la racine de
 * l'application.
 *
 * Relatif et non absolu : l'arbre est sous /app aussi bien à la construction
 * (WORKDIR de app.Dockerfile) qu'à l'exécution (start-app.sh monte hdb sur
 * /app puis `cd /app`), mais un chemin relatif reste correct même si cette
 * convention change. Rails le résout à partir de Rails.root.
 */
export const SQLITE_DATABASE_PATH = "storage/production.sqlite3";

/**
 * URL de connexion posée quand la base retenue est sqlite3.
 *
 * Sans elle, la clé `database: sqlite3` était un vœu pieux : le build tourne
 * en RAILS_ENV=production et l'application lisait le bloc `production:` de son
 * propre config/database.yml — souvent PostgreSQL-only sur une application
 * déployée. DATABASE_URL, elle, a la priorité sur database.yml : l'override
 * devient réel.
 */
export const SQLITE_DATABASE_URL = `sqlite3:${SQLITE_DATABASE_PATH}`;

/** Port du cluster dans la VM : loopback interne, jamais exposé au navigateur. */
export const PG_PORT = "5432";

/** Rôle du cluster de démonstration. */
export const PG_ROLE = "postgres";

/**
 * Mot de passe du rôle de démonstration. Ce n'est PAS un secret : la VM n'a
 * aucun réseau sortant, le cluster n'écoute que sur le loopback émulé et chaque
 * visiteur a sa propre copie jetable (voir SECURITY.md). Il n'existe que pour
 * satisfaire les `config/database.yml` qui exigent un mot de passe.
 */
export const PG_PASSWORD = "postgres";

/**
 * Dérive un nom de base PostgreSQL valide du nom court de la sandbox.
 * Les identifiants non cités n'acceptent que lettres, chiffres et souligné, et
 * ne commencent pas par un chiffre : « mon-app » deviendrait sinon une syntaxe
 * invalide dans la moitié des outils qui manipulent ce nom.
 * @param {string} appName nom court de la sandbox
 * @returns {string} nom de base, suffixé par l'environnement Rails servi
 */
export function postgresDatabaseName(appName) {
  const cleaned = String(appName ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const stem = cleaned === "" || /^\d/.test(cleaned) ? `app_${cleaned}` : cleaned;
  return `${stem.replace(/_+$/, "")}_production`;
}

/**
 * Décrit le cluster PostgreSQL d'une sandbox : emplacement, nom de base et URL
 * de connexion. Centralisé ici pour que le disque applicatif, l'init du guest
 * et la documentation ne divergent jamais.
 * @param {string} appName nom court de la sandbox
 * @returns {{dataDir: string, database: string, port: string, role: string, url: string}}
 */
export function postgresSettings(appName) {
  const database = postgresDatabaseName(appName);
  return {
    dataDir: PG_DATA_DIR,
    database,
    port: PG_PORT,
    role: PG_ROLE,
    // sslmode=disable : le cluster est local à la VM, une poignée de main TLS
    // ne protégerait rien et coûterait cher sous émulation.
    url: `postgresql://${PG_ROLE}:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/${database}?sslmode=disable`,
  };
}

/**
 * Variables Rails conventionnelles pour les connexions PostgreSQL nommées.
 * DATABASE_URL couvre `primary`; chaque autre nom reçoit <NOM>_DATABASE_URL.
 * @param {string} appName nom court de la sandbox
 * @param {readonly string[]|undefined} names noms lus dans database.yml
 * @returns {Record<string, string>} environnement généré par RailsBox
 */
export function postgresNamedDatabaseEnv(appName, names) {
  const primary = postgresDatabaseName(appName);
  const generated = {};
  for (const name of names ?? []) {
    if (name === "primary") continue;
    const normalized = String(name)
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, "_");
    const databaseSuffix = String(name)
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_");
    if (!normalized || !databaseSuffix) continue;
    generated[`${normalized}_DATABASE_URL`] =
      `postgresql://${PG_ROLE}:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/${primary}_${databaseSuffix}?sslmode=disable`;
  }
  return generated;
}

/** Paquets Debian fournissant chaque bibliothèque système réclamée par une gem. */
const SYSTEM_LIB_PACKAGES = Object.freeze({
  "file-command": Object.freeze(["file"]),
  imagemagick: Object.freeze(["imagemagick"]),
  libcurl: Object.freeze(["libcurl4-openssl-dev"]),
  libclang: Object.freeze(["libclang-dev"]),
  libffi: Object.freeze(["libffi-dev"]),
  libicu: Object.freeze(["libicu-dev"]),
  // libmagic-dev : 8 Mo pour ruby-filemagic, que Marcel (Ruby pur) a remplacée
  // dans Rails. Volontairement ABSENT de la base — la nommer ici fait produire
  // un refus explicite plutôt qu'un échec de compilation.
  libmagic: Object.freeze(["libmagic-dev"]),
  // libmagickwand-dev : 80 Mo pour rmagick, marginale face à mini_magick.
  // Écartée de la base pour la même raison, et nommée pour la même raison.
  libmagickwand: Object.freeze(["libmagickwand-dev"]),
  libpq: Object.freeze(["libpq-dev"]),
  libsodium: Object.freeze(["libsodium-dev"]),
  libsqlite3: Object.freeze(["libsqlite3-dev"]),
  // libvips-dev n'a rien à faire ici : ruby-vips est une liaison FFI, elle
  // dlopen libvips.so.42 et ne compile aucun en-tête. Les 170 Mo d'en-têtes de
  // toute la pile GLib/GTK n'achèteraient rien. libvips-tools apporte `vips`,
  // qui rend la présence vérifiable — et ne coûte rien de plus.
  libvips: Object.freeze(["libvips42", "libvips-tools"]),
  // webp-ffi compile jpegdec.c, pngdec.c et tiffdec.c : elle a besoin des
  // en-têtes des TROIS formats d'entrée en plus de ceux de libwebp.
  // Découvert en trois passages successifs sur tryzealot/zealot — chaque
  // ajout révélait l'inclusion suivante. L'Aptfile de l'application ne
  // nommait que `libwebp-dev` : sur la pile Heroku, les autres sont déjà là.
  // `libjpeg62-turbo-dev` plutôt que le virtuel `libjpeg-dev` : apt refuse
  // d'installer un paquet virtuel dès qu'il a plusieurs fournisseurs.
  libwebp: Object.freeze(["libwebp-dev", "libjpeg62-turbo-dev", "libpng-dev", "libtiff-dev"]),
  libxml2: Object.freeze(["libxml2-dev"]),
  libxslt: Object.freeze(["libxslt1-dev"]),
  // Repli officiel de sass-embedded sur les architectures sans binaire Dart
  // Sass précompilé. npm installe l'hôte JavaScript pendant `bundle install` ;
  // Node reste disponible si la gem est appelée à l'exécution.
  nodejs: Object.freeze(["nodejs", "npm"]),
  // libsass : sassc compile sa copie embarquée, aucun paquet système utile.
  libsass: Object.freeze([]),
  // libmysqlclient : MySQL est bloqué en amont par la détection.
  libmysqlclient: Object.freeze([]),
});

/**
 * Paquets requis pendant la compilation d'une gem, mais pas par son exécution.
 * Ils sont installés avec la surcouche puis retirés avant sa relocalisation.
 */
const SYSTEM_LIB_BUILD_ONLY_PACKAGES = Object.freeze({
  libclang: Object.freeze(["libclang-dev"]),
  nodejs: Object.freeze(["npm"]),
});

/** Paquets Debian propres à chaque base de données supportée. */
const DATABASE_PACKAGES = Object.freeze({
  postgresql: Object.freeze(["postgresql", "postgresql-client", "libpq-dev"]),
  sqlite3: Object.freeze(["libsqlite3-dev"]),
});

// La classification du pipeline d'assets (et donc l'étage de précompilation)
// vit dans tools/detect/assets.mjs : elle sert au rapport d'analyse comme aux
// arguments de construction, et ne doit exister qu'une fois.
export { binaryAssetGems };

/**
 * INVARIANT : LA PRÉPARATION NE SÈME JAMAIS.
 *
 * `db:prepare` a longtemps tenu ce rôle. C'était une erreur : sur une base
 * qu'il vient d'initialiser, Rails y charge AUSSI `db/seeds.rb`
 * (guides.rubyonrails.org, « Preparing the Database »). Or railsbox rejoue
 * ensuite `SEED_COMMAND` — les seeds tournaient donc DEUX FOIS. Sur un jeu
 * idempotent cela ne coûtait que du temps ; ailleurs, cela duplique les
 * données, en silence.
 *
 * La préparation se limite désormais à la STRUCTURE, et le chargement des
 * données de démonstration n'a plus qu'un seul endroit : `SEED_COMMAND`.
 *
 * `db:migrate` reste nécessaire APRÈS `db:schema:load` : une migration plus
 * récente que le schéma versionné ne serait sinon jamais appliquée.
 * `db:schema:load` respecte `schema.rb` ou `structure.sql` selon
 * `config.active_record.schema_format` — railsbox n'a pas à choisir.
 */
export const DB_PREPARE_SCHEMA = "bundle exec rails db:create db:schema:load db:migrate";

/**
 * Préparation par REJEU DES MIGRATIONS : tout l'historique est rejoué depuis
 * une base vide, donc les `INSERT` portés par une migration s'exécutent.
 */
export const DB_PREPARE_MIGRATE = "bundle exec rails db:create db:migrate";

/**
 * Compose la commande de préparation de la base.
 *
 * ARBITRAGE : le défaut RESTE le chargement du schéma, même quand des
 * migrations porteuses de données ont été relevées. Basculer automatiquement
 * sur `db:migrate` réparerait la sandbox en masquant un défaut que
 * l'application porte déjà — son `db/schema.rb` ne contient pas ces données,
 * donc tout environnement recréé depuis le schéma (poste neuf, CI, review app)
 * obtient la même table vide. railsbox ne fait que révéler la panne, en partant
 * toujours d'une base vierge ; ce qui lui manquait, c'est le DIAGNOSTIC, pas un
 * rattrapage. Et le rattrapage coûterait cher : tout l'historique rejoué à
 * chaque construction, avec le risque qu'une migration ancienne ne tourne plus.
 *
 * `database_prepare: migrate` reste disponible en opt-in explicite, sans repli
 * silencieux : un choix explicite doit échouer bruyamment.
 * @param {{strategy?: string, schemaFile?: string|null, schemasManquants?: readonly string[], dataMigrations?: readonly string[]}} [input] stratégie déclarée
 *   dans railsbox.yml ; `dataMigrations` est accepté et volontairement IGNORÉ —
 *   c'est là que vit l'arbitrage, et un lecteur doit pouvoir le vérifier ici.
 * @returns {{strategy: string, command: string, findings: Finding[]}} stratégie retenue,
 *   commande shell, et le diagnostic du repli s'il a eu lieu
 */
export function dbPrepareCommand(input = {}) {
  if (input.strategy === "migrate") {
    return { strategy: "migrate", command: DB_PREPARE_MIGRATE, findings: [] };
  }
  // Sans schéma versionné, `db:schema:load` échouerait sur un fichier absent —
  // et le message de Rails ne dirait pas que railsbox a choisi cette voie. Le
  // repli est donc EXPLICITE, et il se dit.
  if (input.schemaFile === null || input.schemaFile === undefined) {
    return {
      strategy: "migrate",
      command: DB_PREPARE_MIGRATE,
      findings: [
        createFinding(
          SEVERITY.INFO,
          "prepare-sans-schema",
          "Ni db/schema.rb ni db/structure.sql : la base sera préparée en rejouant " +
            "toutes les migrations (db:create db:migrate) au lieu de charger le schéma. " +
            "Plus lent, et sensible à une migration ancienne qui ne tournerait plus.",
        ),
      ],
    };
  }
  // Bases MULTIPLES dont un schéma n'est pas versionné. `db:schema:load`
  // s'arrête sur le premier fichier absent — « db/cache_schema.rb doesn't
  // exist yet » — et ce message ne dit ni que railsbox a choisi cette voie, ni
  // que l'application, elle, est parfaitement saine : ses migrations créent ces
  // bases, et Rails conseille lui-même `db:migrate`. On le fait, et on le dit.
  if (input.schemasManquants !== undefined && input.schemasManquants.length > 0) {
    return {
      strategy: "migrate",
      command: DB_PREPARE_MIGRATE,
      findings: [
        createFinding(
          SEVERITY.INFO,
          "prepare-schemas-incomplets",
          "config/database.yml déclare plusieurs bases, et il manque un schéma versionné " +
            `(${input.schemasManquants.join(", ")}) : la base sera préparée en rejouant toutes les migrations ` +
            "(db:create db:migrate) au lieu de charger le schéma. Plus lent, et c'est la voie " +
            "que Rails conseille lui-même dans ce cas.",
        ),
      ],
    };
  }
  return { strategy: "schema", command: DB_PREPARE_SCHEMA, findings: [] };
}

/** Commande de seed par défaut, utilisée quand `db/seeds.rb` existe. */
const DEFAULT_SEED = "bundle exec rails db:seed";

// Certaines applications livrent un vrai jeu de démonstration, mais le
// protègent explicitement contre une exécution en production. RailsBox construit
// pourtant toujours la base avec la configuration de production : c'est celle
// que le guest utilisera. La connexion reste imposée par DATABASE_URL, mais le
// processus de seed démarre réellement dans l'environnement attendu. Modifier
// Rails.env après le boot arrive trop tard pour les initializers et l'eager load.
function nonProductionSeedCommand(gemfileSource, extraGroups = []) {
  // `staging` est le meilleur environnement de seed quand l'application le
  // déclare : contrairement à development/test, ses gems restent installées
  // dans l'image. Rails ne les charge toutefois pas lors d'un boot production,
  // d'où le Bundler.require explicite et limité à ce groupe.
  const staging =
    typeof gemfileSource === "string" &&
    /\bgroup\s*(?:\([^)]*\bstaging\b[^)]*\)|[^\n]*\bstaging\b[^\n]*\bdo\b)/.test(gemfileSource);
  const environment = staging ? "staging" : "development";
  const groups = [...new Set([...(staging ? ["staging"] : []), ...extraGroups])];
  const requireGroup = groups.length
    ? `Bundler.require(${groups.map((group) => `:${group}`).join(", ")}); `
    : "";
  return (
    `RAILS_ENV=${environment} RACK_ENV=${environment} bundle exec rails runner '` +
    `${requireGroup}Rails.application.load_tasks; Rails.application.load_seed'`
  );
}

/**
 * Détecte un db/seeds.rb qui quitte explicitement en production.
 *
 * La règle reste volontairement étroite : elle couvre les deux idiomes Ruby
 * usuels (`return if ...` et bloc `if ... return end`) sans réinterpréter une
 * condition applicative plus complexe.
 * @param {string|null|undefined} source contenu de db/seeds.rb
 * @returns {boolean}
 */
export function seedsRefuseProduction(source) {
  if (typeof source !== "string" || source.trim() === "") return false;
  const direct = /\breturn\b[^\n;]*\bif\s+Rails\.env\.production\?/;
  const block = /\bif\s+Rails\.env\.production\?[\s\S]{0,1000}?\breturn\b[\s\S]{0,300}?\bend\b/;
  return direct.test(source) || block.test(source);
}

/**
 * Résout une version de Ruby en version complète téléchargeable.
 * @param {string|null|undefined} version version détectée (`3.3.12`, `3.2`, ...)
 * @returns {{version: string, resolved: boolean}} version complète et indicateur de résolution
 * @throws {Error} si la série majeure.mineure est inconnue de la table
 */
export function resolveRubyVersion(version) {
  if (typeof version !== "string" || version.trim() === "") {
    return { version: DEFAULT_RUBY_VERSION, resolved: false };
  }
  const parts = version.trim().split(".");
  if (parts.length >= 3) return { version: parts.slice(0, 3).join("."), resolved: false };
  const series = parts.slice(0, 2).join(".");
  const patched = RUBY_PATCH_LEVELS[series];
  if (!patched) {
    throw new Error(
      `Version de Ruby « ${version} » incomplète et série inconnue : ` +
        `épinglez une version complète (ruby: X.Y.Z) dans railsbox.yml.`,
    );
  }
  return { version: patched, resolved: true };
}

/**
 * Liste les paquets Debian à installer en plus de la base commune.
 * @param {Manifest} manifest manifeste fusionné
 * @returns {string[]} noms de paquets, triés et sans doublon
 */
export function extraPackages(manifest) {
  const packages = new Set(DATABASE_PACKAGES[manifest.database] ?? []);
  for (const gem of manifest.nativeGems ?? []) {
    for (const lib of gem.systemLibs ?? []) {
      for (const name of SYSTEM_LIB_PACKAGES[lib] ?? []) packages.add(name);
    }
  }
  // Paquets déclarés dans railsbox.yml : ce que la table gem → bibliothèques ne
  // peut pas deviner (un exécutable appelé en `system()`, un greffon chargé au
  // vol). Revalidés ICI même s'ils l'ont déjà été à la lecture du manifeste :
  // extraPackages est appelable avec un manifeste de provenance quelconque, et
  // sa sortie part dans un apt-get (ADR 0006).
  for (const name of validateSystemPackages(manifest.systemPackages ?? []).packages) {
    packages.add(name);
  }
  if (manifest.services?.redis) packages.add("redis-server");
  return [...packages].sort();
}

/**
 * Liste les paquets transitoires issus de la détection des gems natives.
 * Une déclaration explicite dans railsbox.yml signifie que l'application les
 * appelle elle-même à l'exécution : elle garde donc toujours la priorité.
 * @param {Manifest} manifest manifeste fusionné
 * @returns {string[]} noms de paquets, triés et sans doublon
 */
export function buildOnlyPackages(manifest) {
  const declared = new Set(validateSystemPackages(manifest.systemPackages ?? []).packages);
  const packages = new Set();
  for (const gem of manifest.nativeGems ?? []) {
    for (const lib of gem.systemLibs ?? []) {
      for (const name of SYSTEM_LIB_BUILD_ONLY_PACKAGES[lib] ?? []) {
        if (!declared.has(name)) packages.add(name);
      }
    }
  }
  return [...packages].sort();
}

/**
 * Répartit les paquets réclamés entre la base mutualisée et la surcouche
 * applicative (ADR 0006).
 *
 * C'est la règle qui met fin à l'accumulation : un paquet absent de la base
 * n'est plus un refus, c'est une surcouche installée sur le disque applicatif
 * de CETTE application. La base ne grossit que pour le dénominateur commun.
 * @param {Manifest} manifest manifeste fusionné
 * @param {string} [baseRevision] révision de base épinglée (défaut : la plus récente)
 * @returns {{all: string[], base: string[], overlay: string[], buildOnly: string[], hint: string|null}} répartition et conseil d'épingle
 */
export function splitPackages(manifest, baseRevision) {
  const all = extraPackages(manifest);
  const overlay = unsupportedPackages(all, baseRevision);
  const base = all.filter((name) => !overlay.includes(name));
  const buildOnly = buildOnlyPackages(manifest).filter((name) => overlay.includes(name));
  // Une surcouche coûte au disque applicatif de CETTE sandbox ; le même paquet
  // dans une base plus récente ne coûte que les morceaux réellement lus d'un
  // rootfs mutualisé. Quand les deux sont possibles, l'épingle est meilleure —
  // on le dit plutôt que de laisser le mainteneur payer sans le savoir.
  const hint = requiredBaseRevision(overlay);
  return { all, base, overlay, buildOnly, hint };
}

/**
 * Décrit le pipeline d'assets à exécuter pendant la construction.
 *
 * `precompile` ne vaut plus que pour la précompilation DANS le guest i386 :
 * quand l'étage amd64 s'en charge, le disque applicatif ne fait que recevoir
 * `public/assets` — il ne relance rien.
 * @param {Manifest} manifest manifeste fusionné
 * @param {Map<string, string>} specs gems résolues du Gemfile.lock
 * @returns {{npm: boolean, scripts: string[], stage: string, install: string, prepare: string, manager: string, nodeSeries: string, binaryGems: string[], precompile: boolean, output: string[]}} plan d'assets
 */
export function assetsPlan(manifest, specs) {
  const { plan } = planAssets({ assets: manifest.assets, specs });
  return {
    npm: plan.npm,
    scripts: [...plan.scripts],
    stage: plan.stage,
    install: plan.install,
    prepare: plan.prepare,
    manager: plan.manager,
    nodeSeries: plan.nodeSeries,
    binaryGems: [...plan.binaryGems],
    precompile: plan.stage === ASSET_STAGE.GUEST,
    output: [...plan.output],
  };
}

/**
 * Sérialise les variables d'environnement déclarées en fragment shell.
 *
 * SÉCURITÉ : ce fragment provient de railsbox.yml, donc de code TIERS et non
 * fiable. Chaque valeur est mise entre apostrophes (apostrophes internes
 * échappées) et le fragment est destiné à être ajouté VERBATIM au fichier
 * d'environnement — jamais évalué. Une valeur telle que `$(commande)` reste
 * ainsi une chaîne littérale et n'est pas exécutée au build (cf. Dockerfile :
 * APP_ENV_MANIFEST est concaténé sans `eval`, contrairement au --env-file de
 * confiance qui, lui, peut contenir des `$(openssl rand …)` à figer).
 * @param {Record<string, string>|undefined} env variables générées ou issues de railsbox.yml
 * @returns {string} lignes `export NOM='valeur'`, vide si aucune variable
 */
export function formatEnvFragment(env) {
  if (!env) return "";
  const names = Object.keys(env).sort();
  if (names.length === 0) return "";
  return `${names.map((name) => `export ${name}=${shellQuote(env[name])}`).join("\n")}\n`;
}

/**
 * Construit la table des arguments de construction Docker.
 * @param {{manifest: Manifest, specs: Map<string, string>, hasSeeds: boolean, seedsSource?: string|null, gemfileSource?: string|null, appName: string, rubyVersion?: string|null, baseRevision?: string, mountPrefix?: string, buildIdentity?: string}} input contexte d'analyse
 * @returns {Record<string, string>} arguments prêts à passer en `--build-arg`
 * @throws {Error} si la version de Ruby ne peut pas être résolue
 */
export function buildArgs({
  manifest,
  specs,
  hasSeeds,
  seedsSource,
  gemfileSource,
  appName,
  rubyVersion,
  baseRevision,
  mountPrefix = "",
  buildIdentity = "",
}) {
  const ruby = resolveRubyVersion(rubyVersion ?? manifest.ruby);
  const assets = assetsPlan(manifest, specs);
  const bundleWithout = bundleWithoutForSeeds(gemfileSource, seedsSource);
  const includedSeedGroups = EXCLUDED_GROUPS.filter(
    (group) => !bundleWithout.split(":").includes(group),
  );
  const seedCommand =
    manifest.seed?.command ??
    (hasSeeds
      ? seedsRefuseProduction(seedsSource) || includedSeedGroups.length > 0
        ? nonProductionSeedCommand(gemfileSource, includedSeedGroups)
        : DEFAULT_SEED
      : "");
  const withPostgres = manifest.database === "postgresql";
  const postgres = postgresSettings(appName);
  const generatedDatabaseEnv = withPostgres
    ? postgresNamedDatabaseEnv(appName, manifest.databaseNames)
    : {};
  const keepForceSsl = manifest.env?.[KEEP_FORCE_SSL_VARIABLE] === KEEP_FORCE_SSL_VALUE;
  const keepActiveStorage = manifest.env?.[KEEP_ACTIVE_STORAGE_VARIABLE] === "1";
  const paquets = splitPackages(manifest, baseRevision);
  const dbPrepare = dbPrepareCommand({
    strategy: manifest.databasePrepare,
    schemaFile: manifest.schemaFile,
    schemasManquants: manifest.schemasManquants,
  });
  // Ce qui n'entrera PAS dans le contexte de construction. Calculé ici parce
  // que la décision dépend du plan d'assets : un répertoire de sortie n'est
  // écarté que si la construction le régénère (voir detect/exclusions.mjs).
  const exclusions = planExclusions({
    declared: manifest.excludePaths ?? [],
    assetStage: assets.stage,
    assetOutputDirs: assets.output,
  });
  return {
    APP_NAME: appName,
    RUBY_VERSION: ruby.version,
    // Ruby réellement fourni par la base : ne sert à AUCUN étage de
    // construction, seulement au journal — c'est la valeur que le rapport
    // oppose à la contrainte du Gemfile, et la voir dans le plan évite de
    // croire que RUBY_VERSION la pilote.
    BASE_RUBY_VERSION: manifest.baseRuby ?? "",
    DATABASE: manifest.database ?? "sqlite3",
    // Override réel de config/database.yml pour une sandbox sqlite3. Vide dès
    // que PostgreSQL est retenu : PG_DATABASE_URL prend alors le relais.
    SQLITE_DATABASE_URL: withPostgres ? "" : SQLITE_DATABASE_URL,
    WITH_POSTGRES: withPostgres ? "1" : "0",
    // Version majeure de PostgreSQL fournie par la base Debian bookworm i386.
    // Centralisée ici pour que build.sh et le Dockerfile ne divergent pas.
    PG_VERSION: DEFAULT_PG_VERSION,
    // Cluster de la sandbox — vide pour une application sqlite3, afin qu'un
    // disque applicatif ne porte jamais de réglage PostgreSQL inutile.
    PG_DATA_DIR: withPostgres ? postgres.dataDir : "",
    PG_DATABASE: withPostgres ? postgres.database : "",
    PG_DATABASE_URL: withPostgres ? postgres.url : "",
    WITH_REDIS: manifest.services?.redis ? "1" : "0",
    NPM_ASSETS: assets.npm ? "1" : "0",
    NODE_SERIES: assets.nodeSeries,
    BUN_ASSETS: assets.manager === "bun" ? "1" : "0",
    ASSET_SCRIPTS: assets.scripts.join(" "),
    // Génération de sources exigée par une gem connue (par exemple les helpers
    // TypeScript de js_from_routes). Cette commande vient d'une table fermée
    // de railsbox, jamais du manifeste tiers.
    ASSET_PREPARE_COMMAND: assets.prepare,
    // Précompilation dans le guest i386 : seulement quand aucun outil n'exige
    // l'étage amd64 (importmap/propshaft pur).
    ASSET_PRECOMPILE: assets.precompile ? "1" : "0",
    // Étage de précompilation retenu (« aucun », « i386 » ou « amd64 ») : le
    // script de construction s'en sert pour déclencher — ou non — le build
    // amd64, et HOST_ASSETS sélectionne l'étage côté Dockerfile.
    ASSETS_STAGE: assets.stage,
    HOST_ASSETS: assets.stage === ASSET_STAGE.HOST ? "1" : "0",
    PRECOMPILED_ASSETS_INITIALIZER: buildPrecompiledAssetsInitializer({
      enabled: assets.stage === ASSET_STAGE.HOST,
    }),
    RELATIVE_ROUTES_INITIALIZER: buildRelativeRoutesInitializer(),
    NPM_INSTALL_COMMAND: assets.install,
    // Gestionnaire de paquets front, sous forme d'IDENTIFIANT SEUL. La version
    // déclarée par l'application n'entre jamais ici : elle
    // vient d'un package.json tiers, et c'est Corepack qui la lit lui-même
    // dans le projet. Ce qui traverse est donc une valeur d'une liste fermée,
    // jamais une chaîne d'origine tierce.
    PACKAGE_MANAGER: assets.manager,
    // Répertoires que l'étage amd64 remonte vers le disque applicatif. Les
    // deux premiers sont structurels ; les suivants viennent de la détection
    // (vite_rails, Shakapacker) ou de `assets.output` du railsbox.yml, et sont
    // validés à l'analyse : chemin relatif, sans « .. », sans métacaractère.
    ASSET_OUTPUT_DIRS: assets.output.join(" "),
    // Outils d'assets à binaire précompilé : aucun n'existe pour i386, ils
    // tournent donc sur l'étage amd64. Conservé pour le journal de build.
    BINARY_ASSET_GEMS: assets.binaryGems.join(" "),
    // Chemins écartés du contexte de construction. Le disque applicatif a une
    // géométrie FIXE de 512 Mo (ADR 0002) : l'historique git, un bundle
    // vendorisé et les assets que la construction réémet n'y ont aucune place.
    // Consommé par build-app-disk.sh, qui fabrique un contexte filtré plutôt
    // que d'écrire un .dockerignore dans le dépôt du mainteneur.
    APP_EXCLUDES: exclusions.paths.join(" "),
    // Les clés de credentials de l'application sont retirées du contexte, le
    // disque étant public. Seul le mainteneur qui NOMME la sienne la publie.
    PUBLISH_CREDENTIALS_KEY: manifest.envAssumePublic?.includes(DEROGATION_CLES) ? "1" : "0",
    BROWSER_COOKIES_JSON: JSON.stringify(manifest.browserCookies ?? []),
    EXTRA_PACKAGES: paquets.all.join(" "),
    // Surcouche système (ADR 0006) : ce que la base épinglée ne fournit PAS.
    // Installé au build du disque applicatif, relocalisé sur celui-ci, et
    // activé dans le guest — la base mutualisée n'a pas à grossir pour une
    // application. Vide dans le cas courant, où la base suffit.
    SYSTEM_PACKAGES: paquets.overlay.join(" "),
    // Outils nécessaires au seul bundle install. Ils sont purgés, avec leurs
    // dépendances devenues orphelines, avant de relocaliser la surcouche.
    BUILD_ONLY_SYSTEM_PACKAGES: paquets.buildOnly.join(" "),
    // Révision de base qui absorberait tout ou partie de la surcouche. Le
    // rootfs mutualisé est téléchargé par morceaux, à la demande ; la surcouche,
    // elle, occupe le disque applicatif de cette sandbox et le sien seulement.
    // Quand l'épingle suffit, elle est préférable — d'où ce conseil.
    SYSTEM_PACKAGES_HINT: paquets.hint ?? "",
    // Préparation de la base : chargement de db/schema.rb par défaut, rejeu des
    // migrations si — et seulement si — railsbox.yml le demande explicitement
    // (voir detect/migrations.mjs pour ce que cela répare et ce que non).
    DB_PREPARE_COMMAND: dbPrepare.command,
    // Stratégie retenue, pour le journal de construction : sans elle, une
    // préparation bien plus lente n'aurait aucune explication visible.
    DB_PREPARE_STRATEGY: dbPrepare.strategy,
    SEED_COMMAND: seedCommand,
    BUNDLE_WITHOUT: bundleWithout,
    // Fragment inerte : valeurs RailsBox sûres, puis railsbox.yml tiers non
    // fiable. Il est ajouté verbatim et jamais évalué.
    // Les valeurs générées précèdent celles du manifeste : une déclaration
    // explicite garde donc le dernier mot, comme DATABASE_URL historiquement.
    APP_ENV_MANIFEST: formatEnvFragment({ ...generatedDatabaseEnv, ...manifest.env }),
    // Initialiseur d'auto-connexion, vide si le manifeste n'en demande pas.
    // Même discipline : déposé tel quel dans l'arbre applicatif, exécuté par
    // le seul guest, jamais évalué à la construction.
    AUTO_LOGIN_INITIALIZER: buildAutoLoginInitializer({
      autoLogin: manifest.seed?.autoLogin ?? null,
      autoLoginCode: manifest.seed?.autoLoginCode ?? null,
      // Le marqueur d'auto-connexion est isolé par CHEMIN et par CONSTRUCTION
      // (voir auto-login.mjs) : sans quoi une démonstration déjà visitée sur la
      // même origine empêche la suivante de connecter le visiteur.
      mountPath: `${mountPrefix}/app`,
      buildIdentity,
    }),
    // Neutralisation de config.force_ssl dans le guest. Émise sans condition
    // sur ce que la détection a lu : le réglage peut venir de application.rb,
    // d'un concern ou d'une gem, et le critère du projet est qu'une
    // application NON MODIFIÉE fonctionne.
    FORCE_SSL_INITIALIZER: buildForceSslInitializer({ enabled: !keepForceSsl }),
    ACTIVE_STORAGE_INITIALIZER: buildActiveStorageInitializer({
      enabled: specs.has("activestorage") && !keepActiveStorage,
    }),
  };
}

/**
 * Met les arguments en forme d'affectations shell consommables par `eval`.
 * @param {Record<string, string>} args arguments de construction
 * @returns {string} lignes `CLE='valeur'`
 */
export function formatAssignments(args) {
  return Object.entries(args)
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join("\n");
}

/**
 * Protège une valeur pour une insertion littérale dans du shell POSIX.
 * @param {string} value valeur brute
 * @returns {string} valeur entre apostrophes, apostrophes internes échappées
 */
function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

/**
 * Analyse une application et en déduit manifeste, diagnostics et arguments.
 * @param {string} appDir racine de l'application Rails
 * @param {string} [appName] nom court de l'image (défaut : nom du dossier)
 * @param {{base?: string, mountPrefix?: string, buildIdentity?: string}} [options] base visée : fixe le Ruby du guest ET la
 *   frontière entre ce que la base fournit et ce que la surcouche installe (ADR 0006)
 * @returns {Promise<{manifest: Manifest, findings: readonly any[], args: Record<string, string>, report: string}>} analyse complète
 */
export async function analyzeApp(appDir, appName, options = {}) {
  const detected = await detectApp(appDir, { base: options.base });
  const findings = [...detected.findings];
  let manifest = detected.manifest;
  let rubyDeclaredByRailsbox = false;

  const declaredText = await readOptionalFile(join(appDir, "railsbox.yml"));
  if (declaredText !== null) {
    const declared = parseRailsboxYml(declaredText);
    rubyDeclaredByRailsbox = typeof declared.manifest.ruby === "string";
    findings.push(...declared.findings);
    const merged = mergeManifest(manifest, declared.manifest);
    manifest = merged.manifest;
    findings.push(...merged.findings);
  }

  const [gemfile, lock, seeds] = await Promise.all([
    readOptionalFile(join(appDir, "Gemfile")),
    readOptionalFile(join(appDir, "Gemfile.lock")),
    readOptionalFile(join(appDir, "db", "seeds.rb")),
  ]);
  const seedSources = await readSeedTree(appDir, seeds);
  const specs = parseLockSpecs(lock);

  // Le repli de préparation, quand aucun schéma versionné n'est disponible :
  // la commande change, et le taire laisserait le mainteneur devant un temps
  // de construction inexpliqué. Recalculé ici plutôt que porté depuis
  // buildArgs — la décision est pure, donc rejouable, et l'assemblage du
  // rapport reste le seul endroit où les diagnostics se rassemblent.
  findings.push(
    ...dbPrepareCommand({
      strategy: manifest.databasePrepare,
      schemaFile: manifest.schemaFile,
      schemasManquants: manifest.schemasManquants,
    }).findings,
  );

  // Une sandbox sans données démarre parfaitement et ne montre rien : le
  // contrôle a lieu après la fusion, une commande de seed déclarée le faisant
  // taire (voir detect/donnees-demo.mjs).
  findings.push(
    ...sandboxSansDonneesFindings({
      seedsFile: manifest.seedsFile,
      seedCommand: manifest.seed?.command,
    }),
  );

  // Les secrets que l'application porte dans ses propres fichiers. Après la
  // fusion : exclude: et env_assume_public: décident de ce qui sera publié.
  findings.push(...(await fichiersSecretsFindings(appDir, manifest)));

  // Auto-connexion promise mais mécanisme non reconnu : le contrôle a lieu ici
  // parce qu'il croise une donnée DÉTECTÉE (le mécanisme) et une donnée
  // DÉCLARÉE (auto_login), qui n'existe qu'après la fusion. `auto_login_code`
  // le fait taire : le mainteneur qui écrit son propre fragment sait mieux que
  // nous où l'application range sa session.
  if (manifest.seed?.autoLogin && !manifest.seed?.autoLoginCode) {
    const mecanisme = manifest.authMecanisme;
    if (!mecanismeCouvert(mecanisme)) {
      findings.push(
        createFinding(
          SEVERITY.WARNING,
          "auto-login-mecanisme-inconnu",
          messageMecanismeInconnu(mecanisme),
          { mecanisme },
        ),
      );
    }
  }

  // Une série de Ruby irrésoluble est un diagnostic BLOQUANT, pas une
  // exception : ainsi le rapport structuré (avec son remède) est présenté à
  // l'utilisateur comme pour MySQL ou un dossier qui n'est pas une app Rails,
  // au lieu de n'afficher qu'un message d'erreur nu.
  try {
    resolveRubyVersion(manifest.ruby);
  } catch {
    findings.push(
      createFinding(
        SEVERITY.BLOCKING,
        "unresolvable-ruby-series",
        `Version de Ruby « ${manifest.ruby} » incomplète et série inconnue.`,
        { ruby: manifest.ruby },
      ),
    );
  }

  const report = formatReport({ manifest, findings });
  if (hasBlocking(findings)) {
    return { manifest, findings, args: {}, report };
  }
  const args = buildArgs({
    manifest,
    specs,
    hasSeeds: seeds !== null && seeds.trim() !== "",
    seedsSource: seedSources,
    gemfileSource: gemfile,
    appName: appName ?? defaultAppName(appDir),
    // Une borne minimale n'est pas une version exacte. Sans épingle explicite,
    // réutiliser le Ruby de la base demandée — ou celui de la base par défaut —
    // dès qu'il satisfait toute la plage évite de construire une base par
    // borne basse (`>= 3.2` ne signifie pas « exige 3.2 »).
    rubyVersion: rubyDeclaredByRailsbox
      ? manifest.ruby
      : satisfiesRubyRequirement(
            manifest.baseRuby ?? DEFAULT_RUBY_VERSION,
            manifest.rubyRequirement?.requirements,
          ) === true
        ? (manifest.baseRuby ?? DEFAULT_RUBY_VERSION)
        : manifest.ruby,
    // La base épinglée décide de la frontière base / surcouche (ADR 0006) ;
    // c'est la même valeur qui fixe le Ruby du guest, d'où une seule option.
    baseRevision: options.base,
    // Chemin PUBLIC de la sandbox et identité de CETTE construction : les deux
    // isolent le marqueur d'auto-connexion (voir auto-login.mjs). L'identité
    // par défaut est tirée au hasard — une republication au même chemin doit
    // retenter la connexion d'un visiteur déjà venu. Cela n'ôte aucune
    // reproductibilité : le disque embarque une base PostgreSQL scellée, donc
    // horodatée, et n'a jamais été identique au bit près d'un build à l'autre.
    mountPrefix: options.mountPrefix ?? "",
    buildIdentity: options.buildIdentity ?? randomUUID(),
  });
  return { manifest, findings, args, report };
}

/**
 * Déduit un nom d'image du chemin de l'application.
 * @param {string} appDir chemin, éventuellement terminé par un séparateur
 * @returns {string} nom en minuscules, caractères exotiques remplacés
 */
export function defaultAppName(appDir) {
  const segments = String(appDir)
    .split(/[\\/]+/)
    .filter(Boolean);
  const last = segments[segments.length - 1] ?? "app";
  return last.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
}

async function main() {
  const args = process.argv.slice(2);
  const wantsJson = args.includes("--json");
  // La base épinglée sert deux fois : elle fixe le Ruby du guest (refus amont
  // d'une contrainte incompatible) et la frontière base / surcouche (ADR 0006).
  const baseIndex = args.indexOf("--base");
  const base = baseIndex === -1 ? undefined : args[baseIndex + 1];
  // La VALEUR d'une option ne commence pas par « -- » : sans l'exclure ici,
  // elle serait prise pour le nom de l'application.
  const prefixValueIndex = args.indexOf("--mount-prefix") + 1;
  const positional = args.filter(
    (value, index) =>
      !value.startsWith("--") &&
      !(baseIndex !== -1 && index === baseIndex + 1) &&
      !(prefixValueIndex > 0 && index === prefixValueIndex),
  );
  const appDir = positional[0];
  const appName = positional[1];
  if (!appDir) {
    process.stderr.write(
      "Usage : node tools/build-v86-image/manifest-to-args.mjs <dossier-application> " +
        "[nom] [--base <version>] [--json]\n",
    );
    return EXIT_USAGE;
  }
  const prefixIndex = args.indexOf("--mount-prefix");
  const mountPrefix = prefixIndex === -1 ? "" : (args[prefixIndex + 1] ?? "");
  const analysis = await analyzeApp(appDir, appName, { base, mountPrefix });
  process.stderr.write(`${analysis.report}\n`);
  if (hasBlocking(analysis.findings)) return EXIT_BLOCKING;
  process.stdout.write(
    wantsJson
      ? `${JSON.stringify({ manifest: analysis.manifest, args: analysis.args }, null, 2)}\n`
      : `${formatAssignments(analysis.args)}\n`,
  );
  return 0;
}

// Exécution directe seulement : le module est aussi importé par les tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`Échec de l'analyse : ${error.message}\n`);
      process.exitCode = EXIT_USAGE;
    },
  );
}
