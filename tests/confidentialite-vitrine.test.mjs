// Ce qu'une vitrine publique révèle du dépôt qui l'alimente.
//
// Le dépôt vitrine existe pour UNE raison : garder la source privée. Son README
// nommait pourtant cette source en toutes lettres, et le nom de la sandbox —
// titre du README, message de commit, noms de fichiers — reprenait par défaut
// celui du dépôt privé. Et le modèle proposé à ces dépôts-là accordait au
// workflow un droit d'écriture sur la source, alors que c'est la clé de
// déploiement de la vitrine qui publie.
//
// Les blocs `run:` sont EXÉCUTÉS ici, pas seulement relus : une condition
// inversée se lit très bien et publie le nom quand même.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RACINE = fileURLToPath(new URL("../", import.meta.url));
const lire = (chemin) => readFileSync(join(RACINE, chemin), "utf8");
const WORKFLOW = lire(".github/workflows/construire-sandbox.yml");
const BASH = { skip: !existsSync("/bin/bash") };

const PRIVE = "acme/projet-confidentiel";
const VITRINE = "acme/demo-publique";

const dossiers = [];
after(() => {
  for (const dossier of dossiers) rmSync(dossier, { recursive: true, force: true });
});

/**
 * Script d'une étape du workflow, désindenté.
 * @param {string} nom intitulé exact de l'étape
 * @returns {string}
 */
function script(nom) {
  const etape = WORKFLOW.split(`      - name: ${nom}\n`)[1]?.split("\n      - ")[0];
  assert.ok(etape, `l'étape « ${nom} » doit exister`);
  return etape.split("        run: |\n")[1].replace(/^ {10}/gm, "");
}

/**
 * Exécute un script comme le ferait le runner, dans un dossier jetable.
 * @param {string} contenu script
 * @param {Record<string, string>} env variables de l'étape
 * @param {string} [bouchon] fonctions shell définies avant le script
 * @returns {{dossier: string, stdout: string, env: Record<string, string>}} sorties
 */
function executer(contenu, env, bouchon = "") {
  const dossier = mkdtempSync(join(tmpdir(), "railsbox-vitrine-"));
  dossiers.push(dossier);
  const fichierEnv = join(dossier, "github-env");
  writeFileSync(fichierEnv, "");
  const { status, stdout, stderr } = spawnSync("/bin/bash", ["-e"], {
    cwd: dossier,
    input: `${bouchon}\n${contenu}`,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      RUNNER_TEMP: dossier,
      GITHUB_ENV: fichierEnv,
      GITHUB_STEP_SUMMARY: join(dossier, "resume.md"),
      GITHUB_REPOSITORY: PRIVE,
      IN_TARGET_REPO: VITRINE,
      IN_NOM: "",
      IN_BASE: "3.3-r2",
      IN_ASSETS_URL: "https://assets.example.com",
      ...env,
    },
  });
  assert.equal(status, 0, stderr);
  const lignes = readFileSync(fichierEnv, "utf8").split("\n").filter(Boolean);
  return {
    dossier,
    stdout,
    env: Object.fromEntries(
      lignes.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    ),
  };
}

test("la source n'est dite publique que si GitHub le confirme", BASH, () => {
  const garde = script("Destination de la publication");
  for (const [evenement, api, attendu] of [
    ["false", "", "true"],
    ["true", "", undefined],
    ["", "false", "true"],
    ["", "true", undefined],
    // API muette ou en erreur : une visibilité inconnue n'est PAS publique.
    ["", "", undefined],
  ]) {
    const { env } = executer(
      garde,
      { PRIVE_EVENEMENT: evenement },
      `gh() { [ -n "${api}" ] || return 1; echo "${api}"; }`,
    );
    assert.equal(env.SB_SOURCE_PUBLIQUE, attendu, `événement « ${evenement} », API « ${api} »`);
  }
});

test("le nom par défaut d'une vitrine ne trahit pas la source privée", BASH, () => {
  const parametres = script("Paramètres de la construction");
  for (const [env, attendu] of /** @type {[Record<string, string>, string][]} */ ([
    [{}, "demo-publique"],
    [{ SB_SOURCE_PUBLIQUE: "true" }, "projet-confidentiel"],
    // Publication sur soi : le nom du dépôt EST celui du site.
    [{ IN_TARGET_REPO: "" }, "projet-confidentiel"],
    [{ IN_NOM: "Mon Nom" }, "mon-nom"],
  ])) {
    assert.equal(executer(parametres, env).env.SB_NOM, attendu, JSON.stringify(env));
  }
});

test("le README de la vitrine ne nomme la source que si elle est publique", BASH, () => {
  const appel = script("Assemblage de la coquille").match(
    /# Le dépôt source n'est nommé[\s\S]*?"\$\{provenance\[@\]\}"\n/,
  )?.[0];
  assert.ok(appel, "le bloc qui écrit le README doit être retrouvé");
  const readme = (env) => {
    const { dossier } = executer(
      `mkdir -p publication\nproprietaire=acme\ncible="\${IN_TARGET_REPO:-$GITHUB_REPOSITORY}"\n` +
        appel.replaceAll("node tools/", `node "${RACINE}"tools/`),
      { SB_NOM: "demo", ...env },
    );
    return readFileSync(join(dossier, "publication", "README.md"), "utf8");
  };
  assert.doesNotMatch(readme({}), /confidentiel/);
  assert.match(readme({}), /Chaque visiteur peut lire le code Rails/);
  assert.match(readme({ SB_SOURCE_PUBLIQUE: "true" }), /dépôt source `acme\/projet-confidentiel`/);
  // Publication sur soi : le texte propre à ce cas, et l'adresse du dépôt.
  assert.match(readme({ IN_TARGET_REPO: "" }), /Le code de l'application vit sur la branche/);
});

test("rien d'autre ne transmet le nom de la source à ce qui est publié", () => {
  // Le dépôt source reste nommé dans les journaux et le récapitulatif, qui ne
  // sortent pas du dépôt privé. Pas dans ce qui part sur gh-pages.
  const publication = script("Publication sur gh-pages");
  assert.doesNotMatch(
    publication.slice(publication.indexOf("git init")),
    /GITHUB_REPOSITORY/,
    "ni le message de commit ni les fichiers ne nomment la source",
  );
});

test("le modèle d'un dépôt privé ne demande qu'un droit de lecture", () => {
  // La clé de déploiement écrit, et sur la vitrine seulement. Un jeton en
  // écriture sur la source ne servirait qu'à un attaquant.
  for (const chemin of [
    "docs/depot-prive.md",
    "docs/depot-prive.en.md",
    "tools/amorcer-vitrine.sh",
  ]) {
    const texte = lire(chemin);
    assert.match(texte, /permissions:\n {6}contents: read\n {4}with:\n {6}target-repo:/, chemin);
    assert.doesNotMatch(texte, /^ {6}contents: write/m, chemin);
  }
  // Et le workflow appelé ne réclame rien de plus : GitHub refuserait de lancer
  // l'appel si un job y demandait davantage que ce que l'appelant accorde.
  assert.doesNotMatch(WORKFLOW, /^ *permissions:/m);
});
