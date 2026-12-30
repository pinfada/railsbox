// Une expression `${{ … }}` placée dans un bloc `run:` n'est pas une variable :
// le moteur d'Actions recopie son texte dans le script AVANT que le shell ne le
// lise. Une entrée `3.3"; curl … | sh; "` y devient du code, exécuté avec le
// jeton et les secrets du job.
//
// La règle est écrite dans CONTRIBUTING.md et dans trois workflows. Elle était
// violée vingt fois dans publier-base.yml, celui qui porte `packages: write` et
// la clé de déploiement du dépôt d'artefacts. Un commentaire ne suffit pas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DOSSIER = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
const WORKFLOWS = readdirSync(DOSSIER).filter((nom) => /\.ya?ml$/.test(nom));

/**
 * Lignes appartenant aux blocs `run:` d'un workflow, avec leur numéro.
 * @param {string} yaml source du workflow
 * @returns {{ligne: number, texte: string}[]}
 */
function lignesExecutees(yaml) {
  const executees = [];
  let retrait = null;
  for (const [index, texte] of yaml.split("\n").entries()) {
    const debut = texte.search(/\S/);
    // Un bloc s'arrête à la première ligne non vide qui n'est plus en retrait.
    if (retrait !== null && debut !== -1 && debut <= retrait) retrait = null;
    const cle = /^(\s*(?:- )?)run:(.*)$/.exec(texte);
    if (retrait === null && cle) {
      retrait = cle[1].length;
      executees.push({ ligne: index + 1, texte: cle[2] });
    } else if (retrait !== null) {
      executees.push({ ligne: index + 1, texte });
    }
  }
  return executees;
}

test("la lecture des blocs run: couvre les trois écritures", () => {
  const yaml =
    "steps:\n  - run: a\n    env:\n      B: b\n  - name: n\n    run: |\n      c\n\n      d\n    if: e\n";
  assert.deepEqual(
    lignesExecutees(yaml)
      .map(({ texte }) => texte.trim())
      .filter(Boolean),
    ["a", "|", "c", "d"],
  );
});

test("aucun workflow n'interpole une expression dans un bloc run:", () => {
  assert.ok(WORKFLOWS.length >= 9, "les workflows doivent être lus");
  const fautes = WORKFLOWS.flatMap((nom) =>
    lignesExecutees(readFileSync(join(DOSSIER, nom), "utf8"))
      .filter(({ texte }) => texte.includes("${{"))
      .map(({ ligne, texte }) => `${nom}:${ligne} ${texte.trim()}`),
  );
  assert.deepEqual(fautes, []);
});

test(
  "publier-base.yml refuse une entrée malformée avant toute autre étape",
  { skip: !existsSync("/bin/bash") },
  () => {
    const yaml = readFileSync(join(DOSSIER, "publier-base.yml"), "utf8");
    const etape = yaml.split("    steps:\n")[1].split(/^ {6}- /m)[1];
    assert.match(etape, /^name: Validation des entrées\n {8}run: \|\n/);
    assert.doesNotMatch(etape, /\bif:/, "la validation vaut aussi sans publication");
    const script = etape.split("run: |\n")[1].replace(/^ {10}/gm, "");
    const valide = {
      IN_TAG: "3.3-r3",
      IN_RUBY: "3.3.12",
      IN_ASSETS_REPO: "pinfada/railsbox-assets",
    };
    const statut = (env) =>
      spawnSync("/bin/bash", ["-e"], {
        input: script,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", ...valide, ...env },
      }).status;

    assert.equal(statut({}), 0);
    // Toutes les versions déjà publiées restent acceptées.
    for (const IN_TAG of ["3.3", "3.3-r2", "3.4", "4.0", "4.0.10"]) {
      assert.equal(statut({ IN_TAG }), 0, IN_TAG);
    }
    for (const env of [
      { IN_TAG: "" },
      { IN_TAG: '3.3"; id; "' },
      { IN_TAG: "../3.3" },
      { IN_TAG: "3.3\nBRANCHE_BASE=main" },
      { IN_RUBY: "3.3" },
      { IN_RUBY: "$(id)" },
      { IN_ASSETS_REPO: "railsbox-assets" },
      { IN_ASSETS_REPO: "pinfada/railsbox-assets.git --upload-pack=id" },
      { IN_ASSETS_REPO: "-x/depot" },
    ]) {
      assert.equal(statut(env), 1, JSON.stringify(env));
    }
  },
);
