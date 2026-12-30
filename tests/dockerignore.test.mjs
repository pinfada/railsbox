// Le `.dockerignore` de l'application est appliqué par BuildKit PAR-DESSUS le
// filtrage de railsbox. Un `.env` qu'il écarte n'atteint donc jamais le disque,
// et refuser la construction à cause de lui serait un refus à tort — chez
// toutes les applications Rails depuis 7.1, qui génèrent `/.env*`.
//
// L'erreur inverse coûte bien plus cher : croire écarté un fichier qui part.
// D'où la seconde moitié de ces tests, sur ce que la relecture ne sait PAS lire.
import { test } from "node:test";
import assert from "node:assert/strict";

import { ecarteParDockerignore } from "../tools/detect/dockerignore.mjs";

/** Extrait fidèle du fichier que génère `rails new` depuis 7.1. */
const RAILS = `# See https://docs.docker.com/engine/reference/builder/#dockerignore-file

# Ignore git directory.
/.git/

# Ignore all environment files (except templates).
/.env*
!/.env*.erb

# Ignore all default key files.
/config/master.key
/config/credentials/*.key
`;

test("le .dockerignore généré par Rails écarte les .env et les clés", () => {
  for (const chemin of [
    ".env",
    ".env.production",
    "config/master.key",
    "config/credentials/production.key",
  ]) {
    assert.equal(ecarteParDockerignore(RAILS, chemin), true, chemin);
  }
  for (const chemin of [".env.production.erb", "config/credentials.yml.enc", "Gemfile"]) {
    assert.equal(ecarteParDockerignore(RAILS, chemin), false, chemin);
  }
});

test("sans fichier, rien n'est écarté", () => {
  assert.equal(ecarteParDockerignore(null, ".env"), false);
  assert.equal(ecarteParDockerignore("", ".env"), false);
});

test("un motif vise la racine, sauf s'il commence par **/", () => {
  assert.equal(ecarteParDockerignore("*.key", "config/master.key"), false);
  assert.equal(ecarteParDockerignore("**/*.key", "config/master.key"), true);
  assert.equal(ecarteParDockerignore("**/.env", ".env"), true);
});

test("écarter un dossier écarte ce qu'il contient", () => {
  assert.equal(ecarteParDockerignore("config/credentials/", "config/credentials/a.key"), true);
  assert.equal(ecarteParDockerignore("*", "config/master.key"), true);
});

test("la dernière règle qui correspond l'emporte", () => {
  assert.equal(ecarteParDockerignore("*\n!config", "config/master.key"), false);
  assert.equal(ecarteParDockerignore("!.env\n.env*", ".env"), true);
  assert.equal(ecarteParDockerignore(".env*\r\n!.env\r\n", ".env"), false);
});

test("un nom voisin n'est pas confondu avec le motif", () => {
  assert.equal(ecarteParDockerignore(".env", ".env.production"), false);
  assert.equal(ecarteParDockerignore(".env.*.local", ".env.local"), false);
  assert.equal(ecarteParDockerignore(".env.*.local", ".env.test.local"), true);
  assert.equal(ecarteParDockerignore("# .env", ".env"), false);
});

test("un motif que l'on ne sait pas relire ne vaut jamais exclusion", () => {
  // Classes de caractères, « ? », échappements, « .. », « ** » collé à un nom :
  // la grammaire de Docker est plus large que celle-ci. Dans le doute le fichier
  // est tenu pour LIVRÉ — une négation illisible le réintègre, une exclusion
  // illisible ne l'écarte pas.
  for (const motif of [".en[vw]", ".en?", "\\.env", "config/../.env", ".e**nv"]) {
    assert.equal(ecarteParDockerignore(motif, ".env"), false, motif);
    assert.equal(ecarteParDockerignore(`.env\n!${motif}`, ".env"), false, `!${motif}`);
  }
});

test("une marque d'ordre des octets n'est retirée qu'en tête de fichier, comme chez Docker", () => {
  // Deux fichiers collés bout à bout : Docker garde la marque du second, et sa
  // première règle ne désigne plus rien. Le `.env` part alors sur le disque.
  const BOM = "\uFEFF";
  assert.equal(ecarteParDockerignore(`${BOM}/.env*\n`, ".env"), true);
  assert.equal(ecarteParDockerignore(`${BOM}!.env\n`, ".env"), false);
  for (const regle of [`${BOM}/.env*`, `/${BOM}.env*`, `/.env*${BOM}`, `${BOM}*`, `${BOM}**`]) {
    assert.equal(ecarteParDockerignore(`/log/*\n${regle}\n`, ".env"), false, JSON.stringify(regle));
  }
  assert.equal(ecarteParDockerignore(`${BOM}${BOM}/.env*`, ".env"), false, "une seule est retirée");
  // Une réintégration illisible, elle, est présumée agir : dans le doute, livré.
  assert.equal(ecarteParDockerignore(`.env\n!${BOM}.env`, ".env"), false);
  // Et la marque ne condamne que sa ligne.
  assert.equal(ecarteParDockerignore(`/log/*\n${BOM}# suite\n/.env*\n`, ".env"), true);
});

test("un motif hostile ne fige pas l'analyse", () => {
  // Le motif ET le nom du fichier viennent du dépôt tiers : une expression
  // rationnelle à rebours y passerait des heures.
  const debut = Date.now();
  assert.equal(ecarteParDockerignore(`${"*a".repeat(40)}b`, `.env${"a".repeat(240)}`), false);
  assert.ok(Date.now() - debut < 1000);
});
