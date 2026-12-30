// L'API de trafic de GitHub n'expose que quatorze jours : sans capture
// régulière, l'histoire de l'adoption est définitivement perdue. Cette page
// est la capture — et elle doit dire ce qu'elle NE mesure pas, sans quoi elle
// se lirait comme un recensement.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageAdoption } from "../tools/mesurer-adoption.mjs";

const MESURES = {
  date: "19 août 2026",
  trafic: { vues: 81, vuesUniques: 1, clones: 193, clonesUniques: 28 },
  versionsBase: 5,
  depotsPublics: ["pinfada/tchopmygrinds", "acme/boutique"],
  constructionsInternes: 31,
};

test("une mesure absente s'écrit « — », jamais zéro", () => {
  // Zéro est une mesure ; l'absence n'en est pas une. Les confondre ferait
  // lire une chute d'activité là où le jeton a simplement manqué.
  const md = pageAdoption({ date: "x" });
  assert.match(md, /Vues du dépôt \| — /);
  assert.doesNotMatch(md, /Vues du dépôt \| 0 /);
});

test("« unique » s'accorde", () => {
  const md = pageAdoption(MESURES);
  assert.match(md, /81 \(1 unique\)/);
  assert.match(md, /193 \(28 uniques\)/);
});

test("les dépôts privés sont déclarés non mesurables, pas comptés à zéro", () => {
  const md = pageAdoption(MESURES);
  assert.match(md, /\*\*non mesurable\*\*/);
  assert.match(md, /Les dépôts privés sont invisibles/);
});

test("la mise en garde sur les clones cite les constructions internes", () => {
  // Sans elle, on lit une adoption là où on mesure sa propre CI.
  assert.match(pageAdoption(MESURES), /31 construction\(s\)/);
});

test("la mise en garde tient même sans ce chiffre", () => {
  const md = pageAdoption({ ...MESURES, constructionsInternes: null });
  assert.match(md, /Les clones ne mesurent pas l'adoption/);
  assert.doesNotMatch(md, /null/);
});

test("les dépôts détectés sont triés et liés", () => {
  const md = pageAdoption(MESURES);
  const i = md.indexOf("acme/boutique");
  const j = md.indexOf("pinfada/tchopmygrinds");
  assert.ok(i !== -1 && j !== -1 && i < j, "ordre alphabétique");
  assert.match(md, /\[`acme\/boutique`\]\(https:\/\/github\.com\/acme\/boutique\)/);
});

test("aucun dépôt détecté ne produit pas une liste vide muette", () => {
  assert.match(pageAdoption({ date: "x", depotsPublics: [] }), /Aucun dépôt public détecté/);
});

test("la date de mesure figure en tête", () => {
  assert.match(pageAdoption(MESURES), /Mesuré le 19 août 2026/);
});

test("la limite de la recherche de code est écrite", () => {
  // Elle voit les privés du jeton employé : sans le dire, la liste passerait
  // pour un recensement public exhaustif.
  assert.match(pageAdoption(MESURES), /dépend du jeton employé/);
});

test("le compteur ghcr n'est jamais présenté comme un signal d'usage", () => {
  // Erreur commise le 19/08/2026, corrigée après vérification de l'API : elle
  // n'expose AUCUN nombre de téléchargements pour une image de conteneur, et
  // le laisser croire ferait lire une adoption dans notre propre activité de
  // publication.
  const md = pageAdoption(MESURES);
  assert.match(md, /Versions publiées de l'image de base/);
  assert.doesNotMatch(md, /Tirages/);
  assert.match(md, /aucun compteur de téléchargements/);
  assert.match(md, /Aucune ligne de ce tableau ne mesure l'usage privé/);
});

test("la liste manuelle apparaît, sans ses instructions de contribution", () => {
  const md = pageAdoption({
    ...MESURES,
    utilisateurs: "<!-- comment s'ajouter -->\n- [Acme](https://acme.test) — boutique",
  });
  assert.match(md, /- \[Acme\]\(https:\/\/acme\.test\) — boutique/);
  assert.doesNotMatch(md, /comment s'ajouter/, "le guide du contributeur n'est pas publié");
});

test("liste vide : on invite, et on dit pourquoi elle est le seul canal", () => {
  const md = pageAdoption({ ...MESURES, utilisateurs: "<!-- guide seul -->" });
  assert.match(md, /Personne ne s'est encore déclaré/);
  assert.match(md, /seule façon d'apparaître depuis un dépôt privé/);
});

test("la page renvoie vers le fichier à modifier, pas vers elle-même", () => {
  // Éditer adoption.md serait perdu au prochain lundi : la page doit le dire.
  const md = pageAdoption(MESURES);
  assert.match(md, /docs\/utilisateurs\.md/);
  assert.match(md, /régénérée chaque semaine/);
});

test("les liens de la page visent main, pas la branche de mesure", () => {
  // La branche de mesure n'avance que pour cette page : ses autres fichiers sont
  // figés. Un lien relatif y ouvrirait une vieille liste d'utilisateurs, à éditer
  // en pure perte.
  const liens = [...pageAdoption(MESURES).matchAll(/\]\(([^)]+)\)/g)].map(([, lien]) => lien);
  assert.ok(liens.some((lien) => lien.endsWith("/blob/main/docs/utilisateurs.md")));
  assert.deepEqual(
    liens.filter((lien) => !lien.startsWith("https://")),
    [],
    "aucun lien relatif",
  );
});

// --- La capture hebdomadaire, EXÉCUTÉE ------------------------------------
//
// Le 28/12/2026, la tâche a mesuré puis perdu sa mesure : `main` n'accepte plus
// que des demandes de fusion, et son `git push` a été refusé. L'étape est donc
// jouée ici contre un dépôt distant qui refuse `main`, comme le vrai.
const dossiers = [];
after(() => {
  for (const dossier of dossiers) rmSync(dossier, { recursive: true, force: true });
});

/**
 * @param {string} dossier
 * @param {...string} args
 * @returns {string} sortie de git, sans saut de ligne final
 */
function git(dossier, ...args) {
  const { status, stdout, stderr } = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@exemple.org", ...args],
    { cwd: dossier, encoding: "utf8" },
  );
  assert.equal(status, 0, `git ${args.join(" ")} : ${stderr}`);
  return stdout.trimEnd();
}

/** Dépôt distant qui porte une première page sur main, puis refuse main. */
function distantProtege() {
  const racine = mkdtempSync(join(tmpdir(), "railsbox-adoption-"));
  dossiers.push(racine);
  const distant = join(racine, "distant.git");
  git(racine, "init", "--quiet", "--bare", "--initial-branch=main", distant);
  const source = join(racine, "source");
  git(racine, "clone", "--quiet", distant, source);
  mkdirSync(join(source, "docs"));
  writeFileSync(join(source, "README.md"), "railsbox\n");
  writeFileSync(join(source, "docs/adoption.md"), "mesure 0\n");
  git(source, "add", ".");
  git(source, "commit", "--quiet", "-m", "chore: mesure d'adoption du 21/12/2026");
  git(source, "push", "--quiet", "origin", "HEAD:main");
  writeFileSync(
    join(distant, "hooks/update"),
    '#!/bin/sh\n[ "$1" != refs/heads/main ] || { echo "GH013: Changes must be made through a pull request." >&2; exit 1; }\n',
    { mode: 0o755 },
  );
  return { racine, distant };
}

/**
 * Une semaine : clone superficiel de main comme le fait actions/checkout, page
 * écrite par le collecteur, puis la VRAIE étape du workflow.
 * @param {{ racine: string, distant: string }} depot
 * @param {string} page
 */
function semaine({ racine, distant }, page) {
  const runner = mkdtempSync(join(racine, "runner-"));
  const travail = join(runner, "travail");
  git(runner, "clone", "--quiet", "--depth=1", "--branch=main", `file://${distant}`, travail);
  writeFileSync(join(travail, "docs/adoption.md"), page);
  const workflow = readFileSync(
    new URL("../.github/workflows/mesurer-adoption.yml", import.meta.url),
    "utf8",
  );
  const etape = workflow.split("      - name: Consigner la mesure\n")[1];
  const script = etape.split("        run: |\n")[1].replace(/^ {10}/gm, "");
  return spawnSync("/bin/bash", ["-e"], {
    cwd: travail,
    input: script,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: runner, RUNNER_TEMP: runner },
  });
}

test("la mesure est consignée sans toucher à main", { skip: !existsSync("/bin/bash") }, () => {
  const depot = distantProtege();
  const main = git(depot.distant, "rev-parse", "main");

  for (const page of ["mesure 1\n", "mesure 2\n"]) {
    const { status, stderr } = semaine(depot, page);
    assert.equal(status, 0, stderr);
  }
  const inchangee = semaine(depot, "mesure 2\n");
  assert.equal(inchangee.status, 0, inchangee.stderr);

  assert.equal(git(depot.distant, "rev-parse", "main"), main, "main n'a pas bougé");
  assert.equal(git(depot.distant, "show", "adoption:docs/adoption.md"), "mesure 2");
  // La série continue celle de main, une entrée par semaine qui a changé : la
  // troisième, identique, n'en ajoute pas.
  const serie = git(depot.distant, "log", "--format=%h", "adoption", "--", "docs/adoption.md");
  assert.equal(serie.split("\n").length, 3);
});
