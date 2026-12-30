// L'arbre du dépôt est recopié sur le disque applicatif, qui est PUBLIC. Le
// bloc `env:` de railsbox.yml était relu ; les fichiers que l'application
// porte elle-même ne l'étaient pas. Une `config/master.key` versionnée dans un
// dépôt privé, un `.env.production` et son mot de passe de base, partaient dans
// un artefact que chaque visiteur télécharge, et le rapport disait « aucun
// blocage détecté ».
//
// Deux erreurs à tenir en même temps : laisser passer un vrai secret, et
// refuser une application ordinaire à cause d'un `.env.example`.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { analyzeApp } from "../tools/build-v86-image/manifest-to-args.mjs";
import {
  clesDeCredentials,
  fichiersSecretsFindings,
  variablesSuspectes,
} from "../tools/detect/fichiers-secrets.mjs";
import { REMEDIES } from "../tools/detect/report.mjs";

const dossiers = [];

after(async () => {
  for (const dossier of dossiers) await rm(dossier, { recursive: true, force: true });
});

/**
 * Crée une application factice.
 * @param {Record<string, string>} fichiers chemins relatifs vers contenus
 * @returns {Promise<string>} racine du dossier créé
 */
async function application(fichiers = {}) {
  const racine = await mkdtemp(join(tmpdir(), "railsbox-fichiers-secrets-"));
  dossiers.push(racine);
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    await mkdir(dirname(join(racine, chemin)), { recursive: true });
    await writeFile(join(racine, chemin), contenu);
  }
  return racine;
}

/** Le strict nécessaire pour que l'analyse reconnaisse une application Rails. */
const RAILS = Object.freeze({
  Gemfile: 'source "https://rubygems.org"\ngem "rails"\ngem "sqlite3"\n',
  "Gemfile.lock": "GEM\n  specs:\n    rails (8.0.2)\n    sqlite3 (2.6.0)\n",
  "config/database.yml": "production:\n  adapter: sqlite3\n",
  "db/seeds.rb": 'Post.create!(title: "Bonjour")\n',
});

const CLE = "0123456789abcdef0123456789abcdef";
const URL_REELLE = "postgres://app:n0t-a-real-one@db.fixture.io/app";

/**
 * Raccourci : les codes émis, avec leur sévérité.
 * @param {readonly import("../tools/detect/findings.mjs").Finding[]} findings
 * @returns {string[]}
 */
function codes(findings) {
  return findings.map((finding) => `${finding.severity} ${finding.code}`);
}

// --- Clés de credentials ---------------------------------------------------

test("toutes les clés de credentials de l'arbre sont relevées", async () => {
  const racine = await application({
    "config/master.key": CLE,
    "config/credentials/production.key": CLE,
    "config/credentials/staging.key": CLE,
    "config/credentials/production.yml.enc": "chiffré",
    "config/puma.key": "ce n'est pas une clé de credentials",
  });
  assert.deepEqual(clesDeCredentials(racine), [
    "config/master.key",
    "config/credentials/production.key",
    "config/credentials/staging.key",
  ]);
  assert.deepEqual(clesDeCredentials(await application()), []);
});

test("un lien n'est suivi que s'il reste dans l'arbre", async () => {
  // Le constructeur SUPPRIME ce que cette liste rend. Suivre un lien vers
  // l'extérieur ferait disparaître la clé du mainteneur, sur son propre disque.
  const ailleurs = await application({ "production.key": CLE });
  const dehors = await application({ "config/application.rb": "" });
  await symlink(ailleurs, join(dehors, "config/credentials"));
  assert.deepEqual(clesDeCredentials(dehors), []);

  // Vers l'intérieur, la clé est bel et bien recopiée dans le contexte.
  const dedans = await application({
    "config/application.rb": "",
    "partage/credentials/production.key": CLE,
  });
  await symlink("../partage/credentials", join(dedans, "config/credentials"));
  assert.deepEqual(clesDeCredentials(dedans), ["config/credentials/production.key"]);
});

test("une clé présente est annoncée écartée, sans bloquer", async () => {
  const racine = await application({ "config/master.key": CLE });
  const [finding, ...reste] = await fichiersSecretsFindings(racine, {}, { ci: false });
  assert.equal(reste.length, 0);
  assert.equal(finding.code, "credentials-cle-ecartee");
  assert.match(finding.message, /config\/master\.key/);
  assert.match(finding.message, /jetable/);
  assert.doesNotMatch(finding.message, new RegExp(CLE));
  assert.ok(REMEDIES[finding.code], "un constat sans remède n'aide personne");
  assert.match(REMEDIES[finding.code], /env_assume_public/);
});

test("en CI, une clé présente est une clé versionnée : c'est un avertissement", async () => {
  // Un poste de développement a TOUJOURS sa master.key, ignorée par git : en
  // faire un avertissement y noierait les vrais. Un checkout de CI ne contient
  // que des fichiers versionnés, donc déjà publiés par les sandboxes passées.
  const racine = await application({ "config/master.key": CLE });
  assert.deepEqual(codes(await fichiersSecretsFindings(racine, {}, { ci: false })), [
    "info credentials-cle-ecartee",
  ]);
  assert.deepEqual(codes(await fichiersSecretsFindings(racine, {}, { ci: true })), [
    "warning credentials-cle-ecartee",
  ]);
});

test("une clé assumée publique, exclue ou ignorée de Docker ne se signale pas", async () => {
  const racine = await application({ "config/master.key": CLE });
  for (const manifest of [
    { envAssumePublic: ["RAILS_MASTER_KEY"] },
    { excludePaths: ["config/master.key"] },
  ]) {
    assert.deepEqual(await fichiersSecretsFindings(racine, manifest), []);
  }
  await writeFile(join(racine, ".dockerignore"), "/config/master.key\n");
  assert.deepEqual(await fichiersSecretsFindings(racine, {}), []);
});

// --- Fichiers .env ---------------------------------------------------------

test("un .env porteur d'un secret refuse la construction", async () => {
  const racine = await application({
    ".env.production": `DATABASE_URL=${URL_REELLE}\nAPP_HOST=demo.fixture.io\n`,
    ".env": "export STRIPE_SECRET_KEY='n0t-a-real-one'\n",
  });
  const [finding, ...reste] = await fichiersSecretsFindings(racine, { excludePaths: ["doc"] });
  assert.equal(reste.length, 0, "un seul refus, quel que soit le nombre de fichiers");
  assert.equal(finding.severity, "blocking");
  assert.equal(finding.code, "fichier-env-secret");
  assert.match(finding.message, /\.env\.production : DATABASE_URL/);
  assert.match(finding.message, /STRIPE_SECRET_KEY/);
  assert.doesNotMatch(finding.message, /APP_HOST/);
  // Le rapport part dans des journaux publics : ni valeur, ni hôte.
  assert.doesNotMatch(finding.message, /n0t-a-real-one|fixture/);
  // La ligne à coller est complète : elle reprend ce que exclude: porte déjà.
  assert.match(finding.message, /exclude: \[doc, \.env, \.env\.production\]/);
  assert.ok(REMEDIES[finding.code]);
});

test("ce que la construction n'embarque pas n'est pas reproché", async () => {
  const racine = await application({ ".env": "API_TOKEN=n0t-a-real-one\n" });
  assert.equal((await fichiersSecretsFindings(racine, {})).length, 1);
  assert.deepEqual(await fichiersSecretsFindings(racine, { excludePaths: [".env"] }), []);
  await writeFile(join(racine, ".dockerignore"), "/.env*\n");
  assert.deepEqual(await fichiersSecretsFindings(racine, {}), []);
  // Un .dockerignore lui-même exclu du contexte ne filtre plus rien.
  assert.equal(
    (await fichiersSecretsFindings(racine, { excludePaths: [".dockerignore"] })).length,
    1,
  );
});

// Ce que BuildKit applique d'un `.dockerignore` en lien symbolique, relevé avec de
// vrais `docker build` : il résout le lien DANS le contexte, une copie de
// l'application. Le chemin réel sur cette machine ne dit donc rien.
for (const [cas, cible, manifest, applique] of /** @type {const} */ ([
  ["relatif vers l'extérieur", "../partage/regles", {}, false],
  ["absolu vers l'extérieur", "@/partage/regles", {}, false],
  ["absolu, par son chemin sur cette machine", "@/app/docker/regles", {}, false],
  ["qui sort de l'application et y revient", "../app/docker/regles", {}, false],
  ["vers un lien qui sort", "docker/lien", {}, false],
  ["à travers un dossier qui sort", "dehors/regles", {}, false],
  ["vers un fichier absent", "docker/absent", {}, false],
  ["vers un dossier", "docker", {}, false],
  ["à travers un fichier ordinaire", "regles/docker", {}, false],
  ["qui tourne en rond", ".dockerignore", {}, false],
  ["vers un fichier exclu du contexte", "docker/regles", { excludePaths: ["docker"] }, false],
  ["vers une clé que la construction retire", "config/credentials/staging.key", {}, false],
  ["vers un fichier que la construction réécrit", "config/credentials.yml.enc", {}, false],
  // Ces trois-là, BuildKit les applique parfois : dans le doute, le .env est livré.
  ["qui remonte depuis un dossier en lien", "alias/../regles", {}, false],
  ["qui remonte par un dossier en lien jusqu'aux règles", "alias/../docker/regles", {}, false],
  ["qui remonte depuis un fichier jusqu'aux règles", "regles/../docker/regles", {}, false],
  ["qui finit en remontant", "docker/regles/x/..", {}, false],
  ["qui finit en remontant, point compris", "docker/regles/x/.././", {}, false],
  ["qui finit par une barre", "docker/regles/", {}, true],
  ["qui remonte depuis un dossier absent", "absent/x/../../docker/regles", {}, true],
  ["dont la cible porte un antislash", "docker\\regles", {}, false],
  ["vers un nom à crochet", "[regles]", {}, false],
  ["vers un nom qui commence par « ! »", "!regles", {}, false],
  ["vers un nom qui finit par une espace", "regles ", {}, false],
  ["vers un nom à espace et astérisque", "mes regles*", {}, true],
  ["au bout de 255 liens", "relais/254", {}, true],
  ["au-delà de ce que BuildKit suit", "relais/255", {}, false],
  ["qui reste dans l'application", "docker/regles", {}, true],
  ["vers un lien qui reste dans l'application", "docker/relais", {}, true],
  ["à travers un dossier en lien", "alias/regles", {}, true],
  ["absolu, depuis la racine du contexte", "/docker/regles", {}, true],
  ["qui bute sur la racine du contexte", "../docker/regles", {}, true],
  [
    "qui ne fait que nommer un dossier exclu",
    "autre/../docker/regles",
    { excludePaths: ["autre"] },
    true,
  ],
])) {
  test(`un .dockerignore en lien ${cas} ${applique ? "écarte" : "n'écarte pas"} le .env`, async () => {
    const parent = await application({
      "partage/regles": "/.env*\n",
      "app/regles": "# rien\n",
      "app/autre/rien": "",
      "app/config/credentials/staging.key": "/.env*\n",
      "app/config/credentials.yml.enc": "/.env*\n",
      "app/docker\\regles": "/.env*\n",
      "app/[regles]": "/.env*\n",
      "app/!regles": "/.env*\n",
      "app/regles ": "/.env*\n",
      "app/mes regles*": "/.env*\n",
      "app/relais/0": "/.env*\n",
      "app/docker/regles": "/.env*\n",
      "app/docker/sous/regles": "/.env*\n",
      "app/.env": "API_TOKEN=n0t-a-real-one\n",
    });
    const racine = join(parent, "app");
    await symlink("../../partage/regles", join(racine, "docker/lien"));
    await symlink("../docker/./regles", join(racine, "docker/relais"));
    await symlink("docker/sous", join(racine, "alias"));
    for (let rang = 1; rang <= 255; rang += 1) {
      await symlink(String(rang - 1), join(racine, "relais", String(rang)));
    }
    await symlink("../partage", join(racine, "dehors"));
    await symlink(cible.replace("@", parent), join(racine, ".dockerignore"));
    const findings = await fichiersSecretsFindings(racine, manifest);
    assert.deepEqual(
      findings.map(({ code }) => code).filter((code) => code !== "credentials-cle-ecartee"),
      applique ? [] : ["fichier-env-secret"],
    );
  });
}

test("un dossier .env (environnement virtuel Python) est ignoré", async () => {
  const racine = await application({ ".env/bin/activate": "export API_TOKEN=n0t-a-real-one\n" });
  assert.deepEqual(await fichiersSecretsFindings(racine, {}), []);
});

test("une application absente ne fait pas échouer l'analyse", async () => {
  assert.deepEqual(await fichiersSecretsFindings(join(tmpdir(), "railsbox-inexistant"), {}), []);
});

test("un modèle ou un .env de test n'est relu que pour ses jetons réels", () => {
  // Ces fichiers sont VERSIONNÉS par convention : leurs valeurs sont à remplir,
  // ou propres au poste. Mastodon versionne ainsi trois clés de chiffrement
  // factices dans .env.development.
  const factice = "SMTP_PASSWORD=motdepasse\nSECRET_KEY_BASE=r0hvVmzBVsjxC7AMlwhOzmtc36ZCOS1E\n";
  const reel = "GITHUB=ghp_0123456789abcdefghijklmnopqrstuvwxyz\n";
  for (const nom of [
    ".env.example",
    ".env_sample",
    ".env.production.sample",
    ".env.erb",
    ".env.development",
    ".env.test",
  ]) {
    assert.deepEqual(variablesSuspectes(nom, factice), [], nom);
    assert.equal(variablesSuspectes(nom, reel).length, 1, nom);
  }
  // Le suffixe .local désigne au contraire les vraies valeurs du poste.
  for (const nom of [".env", ".env.local", ".env.development.local", ".env.production", ".envrc"]) {
    assert.equal(variablesSuspectes(nom, factice).length, 2, nom);
  }
});

test("une valeur qui ne divulgue rien n'est pas un secret, quel que soit son nom", () => {
  for (const valeur of [
    "",
    "# à renseigner",
    '""',
    "true",
    "3600",
    // Relevé dans le .env versionné d'une application libre bien réelle.
    '"f00d"',
    "changeme",
    "postgres",
    "<votre-cle>",
    "your_api_key_here",
    "sk_test_xxxxxxxxxxxxxxxxxxxx",
    "$AUTRE_VARIABLE",
    "${AUTRE_VARIABLE}",
    "$(op read op://coffre/entree/champ)",
    "op://coffre/entree/champ",
    // dotenvx et sops : c'est précisément la bonne façon de versionner un .env.
    '"encrypted:BG8M6U+GKJGwpGA42ml2erb9"',
    "ENC[AES256_GCM,data:abcd,type:str]",
  ]) {
    assert.deepEqual(variablesSuspectes(".env", `API_TOKEN=${valeur}`), [], valeur);
  }
});

test("les écritures de dotenv sont toutes relues", () => {
  for (const ligne of [
    "API_TOKEN=n0t-a-real-one",
    "  export API_TOKEN = n0t-a-real-one   # commentaire",
    "API_TOKEN: n0t-a-real-one",
    "API_TOKEN='n0t-a-real-one'",
    'API_TOKEN="n0t-a-real-one" # commentaire',
    'API_TOKEN="-----BEGIN PRIVATE KEY-----',
  ]) {
    assert.equal(variablesSuspectes(".env", `A=1\r\n${ligne}\r\nB=2`).length, 1, ligne);
  }
  assert.deepEqual(variablesSuspectes(".env", "# API_TOKEN=n0t-a-real-one"), []);
});

test("une variable assumée publique passe, sa valeur seule étant assumée", () => {
  const texte = "API_TOKEN=n0t-a-real-one\nAUTRE_TOKEN=n0t-a-real-one\n";
  const assumePublic = ["API_TOKEN"];
  assert.deepEqual(variablesSuspectes(".env", texte, { assumePublic }), ["AUTRE_TOKEN"]);
  // Le mainteneur a déclaré une valeur FACTICE dans env: et l'a assumée. Le
  // .env, lui, porte encore la vraie : la dérogation ne la couvre pas.
  const [suspecte] = variablesSuspectes(".env", texte, {
    assumePublic,
    env: { API_TOKEN: "jeton-bidon" },
  });
  assert.match(suspecte, /^API_TOKEN \(/);
});

// --- Identifiants de registre ----------------------------------------------

/**
 * Joue dans un dossier la DERNIÈRE instruction du vrai app.Dockerfile, celle
 * après laquelle /app part sur le disque public.
 * @param {string} racine dossier qui tient lieu de /app
 */
function finirLeDisque(racine) {
  const source = readFileSync("tools/build-v86-image/base/app.Dockerfile", "utf8");
  const [, commande] = /\nRUN (rm .+)\n$/.exec(source) ?? [];
  assert.ok(commande, "app.Dockerfile doit s'achever par le retrait de ces fichiers");
  const { status, stderr } = spawnSync("sh", ["-c", commande], { cwd: racine, encoding: "utf8" });
  assert.equal(status, 0, stderr);
}

for (const [fichier, cle, contenu] of [
  [
    ".npmrc",
    "_authToken",
    "@fixture:registry=https://npm.fixture.io/\n//npm.fixture.io/:_authToken=n0t-a-real-one\n",
  ],
  [
    ".yarnrc.yml",
    "npmAuthToken",
    'npmScopes:\n  fixture:\n    npmRegistryServer: "https://npm.fixture.io"\n' +
      '    npmAuthToken: "n0t-a-real-one"\n',
  ],
  [".netrc", "password", "machine npm.fixture.io\n  login app\n  password n0t-a-real-one\n"],
]) {
  test(`un jeton dans ${fichier} est signalé, et le fichier ne part pas sur le disque`, async () => {
    const racine = await application({ ...RAILS, [fichier]: contenu });
    const [finding, ...reste] = await fichiersSecretsFindings(racine, {}, { ci: true });
    assert.equal(reste.length, 0);
    assert.equal(finding?.code, "jeton-registre-ecarte");
    assert.equal(finding.severity, "warning");
    assert.ok(finding.message.includes(`${fichier} : ${cle}`), finding.message);
    // Le rapport part dans des journaux publics : ni valeur, ni hôte.
    assert.doesNotMatch(finding.message, /n0t-a-real-one|fixture/);
    assert.match(REMEDIES[finding.code], /révoquez/);

    finirLeDisque(racine);
    assert.equal(existsSync(join(racine, fichier)), false, `${fichier} reste sur le disque`);
    assert.equal(existsSync(join(racine, "Gemfile.lock")), true);
  });
}

test("un identifiant dans .bundle/config refuse la construction", async () => {
  const racine = await application({
    ...RAILS,
    ".bundle/config":
      '---\nBUNDLE_PATH: "vendor/bundle"\nBUNDLE_GEMS__FIXTURE__IO: "app:n0t-a-real-one"\n',
  });
  const { findings, args, report } = await analyzeApp(racine, "demo");
  const finding = findings.find(({ code }) => code === "fichier-env-secret");
  assert.equal(finding?.severity, "blocking");
  assert.match(finding.message, /— \.bundle\/config : BUNDLE_GEMS__FIXTURE__IO\./);
  assert.match(finding.message, /exclude: \[\.bundle\/config\]/);
  assert.match(REMEDIES[finding.code], /\.bundle\/config/);
  assert.deepEqual(args, {});
  assert.doesNotMatch(report, /n0t-a-real-one/);

  // Refusé plutôt qu'effacé : Bundler relit ce fichier dans la VM.
  finirLeDisque(racine);
  assert.equal(existsSync(join(racine, ".bundle/config")), true);
});

test("les écritures d'un identifiant de registre sont toutes relues", () => {
  const secret = "n0t-a-real-one";
  for (const [nom, texte] of [
    [".npmrc", `//npm.fixture.io/:_auth = "${secret}"`],
    [".npmrc", `//npm.fixture.io/:_password=${secret} ; commentaire`],
    [".npmrc", `email=a@fixture.io\r\n_authToken=\${JETON:-${secret}}\r\n`],
    [".npmrc", `registry=https://app:${secret}@npm.fixture.io/`],
    [".yarnrc.yml", `npmAuthIdent: app:${secret}`],
    [".yarnrc.yml", `npmScopes: { fixture: { npmAlwaysAuth: true, "npmAuthToken": '${secret}' } }`],
    [".yarnrc.yml", `httpsProxy: "http://app:${secret}@proxy.fixture.io:8080"`],
    [".netrc", `machine a.fixture.io login app password ${secret} machine b.fixture.io`],
    [".bundle/config", `BUNDLE_MY___GEMS__FIXTURE__IO: ${secret}`],
    [".bundle/config", `BUNDLE_GEM__FURY__IO: "${secret}:"`],
    [".bundle/config", `BUNDLE_GITHUB__COM: "${secret}:x-oauth-basic"`],
    [".bundle/config", `BUNDLE_HTTPS://GEMS__FIXTURE__IO/: "app:${secret}"`],
    [".bundle/config", `BUNDLE_GEMS__FIXTURE__IO: "-${secret}"`],
    [".bundle/config", `BUNDLE_GEMS__FIXTURE__IO: "${secret}:x"`],
    // Bundler tient TOUT nom pour un hôte possible : points tels quels, nom sans
    // point, nom qui commence comme une famille de réglages.
    [".bundle/config", `BUNDLE_GEMS.FIXTURE.IO: "app:${secret}"`],
    [".bundle/config", `BUNDLE_GEMSERVER: "app:${secret}"`],
    [".bundle/config", `BUNDLE_GEMSERVER: ${secret}==`],
    [".bundle/config", `BUNDLE_BUILD__FIXTURE__IO: "app:${secret}"`],
    [".bundle/config", `BUNDLE_LOCAL__SOCIETE: "app:${secret}"`],
    [".bundle/config", `BUNDLE_LOCAL__FIXTURE__IO: "${secret}"`],
    [".bundle/config", `BUNDLE_MIRROR__FIXTURE__IO: "app:${secret}"`],
    // Dans l'adresse d'un miroir, le jeton peut être seul, et l'hôte sans point.
    [".bundle/config", `BUNDLE_MIRROR__ALL: "https://app:${secret}@gems.fixture.io"`],
    [".bundle/config", `BUNDLE_MIRROR__ALL: "https://${secret}@gems.fixture.io"`],
    [".bundle/config", `BUNDLE_MIRROR__ALL: "http://app:${secret}@gemserver:9292"`],
  ]) {
    assert.equal(variablesSuspectes(nom, texte).length, 1, `${nom} : ${texte}`);
  }
});

test("un renvoi, un gabarit ou un réglage de registre n'est pas un identifiant", () => {
  for (const [nom, texte] of [
    [".npmrc", "//npm.fixture.io/:_authToken=${NPM_TOKEN}"],
    [".npmrc", "//npm.fixture.io/:_authToken=${NPM_TOKEN?} # posé par la CI"],
    [".npmrc", "//npm.fixture.io/:_authToken=$NPM_TOKEN"],
    [".npmrc", "# //npm.fixture.io/:_authToken=n0t-a-real-one"],
    [".npmrc", "always-auth=true\nregistry=https://npm.fixture.io/\n"],
    [".yarnrc.yml", 'npmAuthToken: "${NPM_TOKEN:-}"'],
    // Courant dans les .yarnrc.yml publics : un mot en guise de repli.
    [".yarnrc.yml", 'npmAuthToken: "${NPM_TOKEN:-jeton-absent}"'],
    [".yarnrc.yml", 'npmAuthIdent: "utilisateur:${NPM_PASS}"'],
    [".yarnrc.yml", 'npmAuthIdent: "utilisateur:${MDP}"'],
    [".yarnrc.yml", "npmAlwaysAuth: true\nyarnPath: .yarn/releases/yarn-4.9.1.cjs\n"],
    [".netrc", "machine npm.fixture.io login ${JETON} password x-oauth-basic"],
    [".netrc", "machine npm.fixture.io\n  login <votre compte>\n  password <votre jeton>\n"],
    [".bundle/config", 'BUNDLE_WITHOUT: "test:development"\nBUNDLE_TRUST___POLICY: "HighSecurity"'],
    [".bundle/config", 'BUNDLE_BUILD__NOKOGIRI: "--use-system-libraries"'],
    [".bundle/config", 'BUNDLE_BUILD__HTTP_PARSER__RB: "--with-cflags=-Wno-error"'],
    [".bundle/config", 'BUNDLE_BUILD__NIO4R: "CC=clang"\nBUNDLE_USER_AGENT: "ci-societe"'],
    [".bundle/config", 'BUNDLE_LOCAL__RACK: "C:/gems/rack"\nBUNDLE_SSL_CA_CERT: "/etc/ssl/ca.pem"'],
    // Un chemin relatif peut n'être qu'un mot.
    [".bundle/config", 'BUNDLE_LOCAL__RACK: "rack-local"'],
    [".bundle/config", 'BUNDLE_LOCAL__HTTP_PARSER__RB: "http_parser"'],
    // Le NOM d'une clé rangée ailleurs, que Bundler passe à `gem push --key`.
    [".bundle/config", 'BUNDLE_GEM__PUSH_KEY: "rubygems"'],
    [".bundle/config", 'BUNDLE_LOCAL__RACK: "/home/app/rack"\nBUNDLE_GEM.TEST: "minitest"'],
    [".bundle/config", 'BUNDLE_MIRROR__HTTPS://RUBYGEMS__ORG/: "https://gems.fixture.io"'],
    [".bundle/config", 'BUNDLE_RUBYGEMS__ORG: "https://gems.fixture.io"'],
    [".bundle/config", 'BUNDLE_GEMS__FIXTURE__IO: "username:password"'],
    [".bundle/config", 'BUNDLE_MIRROR__ALL: "https://username:pass@gems.fixture.io"'],
  ]) {
    assert.deepEqual(variablesSuspectes(nom, texte), [], `${nom} : ${texte}`);
  }
});

test("ni l'hôte d'un registre npm ni une adresse Bundler ne passent dans le rapport", () => {
  assert.deepEqual(
    variablesSuspectes(".npmrc", "//npm.fixture.io/:_authToken=ghp_0123456789abcdefghijklmnopqrst"),
    ["_authToken (forme d'un jeton connu)"],
  );
  assert.deepEqual(
    variablesSuspectes(
      ".bundle/config",
      "BUNDLE_HTTPS://APP:MDP@GEMS__FIXTURE__IO/: n0t-a-real-one",
    ),
    ["BUNDLE_HTTPS://…"],
  );
  assert.deepEqual(
    variablesSuspectes(".bundle/config", 'BUNDLE_MIRROR__ALL: "https://n0t-a-real-one@fixture.io"'),
    ["BUNDLE_MIRROR__ALL (URL avec identifiant)"],
  );
});

test("un identifiant de registre assumé public dans env: vaut pour le fichier qui le répète", () => {
  const nom = "BUNDLE_GEMS__FIXTURE__IO";
  const texte = `${nom}: "app:n0t-a-real-one"`;
  const relire = (valeur) =>
    variablesSuspectes(".bundle/config", texte, { env: { [nom]: valeur }, assumePublic: [nom] });
  assert.deepEqual(relire("app:n0t-a-real-one"), []);
  assert.deepEqual(relire("app:factice"), [`${nom} (autre valeur que celle assumée dans env:)`]);
});

test("exclude:, .dockerignore et env_assume_public: valent pour les fichiers de registre", async () => {
  const racine = await application({
    ".npmrc": "_authToken=n0t-a-real-one\n",
    ".bundle/config": 'BUNDLE_GEMS__FIXTURE__IO: "app:n0t-a-real-one"\n',
  });
  assert.deepEqual(codes(await fichiersSecretsFindings(racine, {}, { ci: false })), [
    "info jeton-registre-ecarte",
    "blocking fichier-env-secret",
  ]);
  assert.deepEqual(
    codes(
      await fichiersSecretsFindings(
        racine,
        { envAssumePublic: ["BUNDLE_GEMS__FIXTURE__IO"] },
        { ci: false },
      ),
    ),
    ["info jeton-registre-ecarte"],
  );
  const excludePaths = [".npmrc", ".bundle/config"];
  assert.deepEqual(await fichiersSecretsFindings(racine, { excludePaths }), []);
  // La ligne que Rails génère depuis 7.1 couvre .bundle, pas .npmrc.
  await writeFile(join(racine, ".dockerignore"), "/.bundle\n");
  assert.deepEqual(codes(await fichiersSecretsFindings(racine, {}, { ci: true })), [
    "warning jeton-registre-ecarte",
  ]);
});

// --- Câblage ---------------------------------------------------------------

test("l'analyse refuse l'application et ne rend aucun argument de construction", async () => {
  const racine = await application({ ...RAILS, ".env.production": `DATABASE_URL=${URL_REELLE}\n` });
  const { findings, args, report } = await analyzeApp(racine, "demo");
  assert.ok(findings.some((finding) => finding.code === "fichier-env-secret"));
  assert.deepEqual(args, {});
  assert.doesNotMatch(report, /n0t-a-real-one/);
});

test("exclude: et env_assume_public: de railsbox.yml lèvent le refus", async () => {
  for (const reglage of ["exclude: [.env.production]", "env_assume_public: [DATABASE_URL]"]) {
    const racine = await application({
      ...RAILS,
      ".env.production": `DATABASE_URL=${URL_REELLE}\n`,
      "railsbox.yml": `${reglage}\n`,
    });
    const { findings, args } = await analyzeApp(racine, "demo");
    assert.equal(
      findings.some((finding) => finding.severity === "blocking"),
      false,
      reglage,
    );
    assert.equal(args.APP_NAME, "demo");
  }
});

test("la publication de la clé n'est ouverte que par son nom", async () => {
  const fichiers = { ...RAILS, "config/master.key": CLE };
  const parDefaut = await analyzeApp(await application(fichiers), "demo");
  assert.equal(parDefaut.args.PUBLISH_CREDENTIALS_KEY, "0");
  const assumee = await analyzeApp(
    await application({ ...fichiers, "railsbox.yml": "env_assume_public: [RAILS_MASTER_KEY]\n" }),
    "demo",
  );
  assert.equal(assumee.args.PUBLISH_CREDENTIALS_KEY, "1");
});

test("la commande d'analyse rend le même verdict que la construction", async () => {
  const racine = await application({ ...RAILS, ".env": "API_TOKEN=n0t-a-real-one\n" });
  const { status, stdout } = spawnSync(process.execPath, ["tools/detect/cli.mjs", racine], {
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stdout, /\[fichier-env-secret\]/);
});
