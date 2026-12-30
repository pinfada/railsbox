// L'archive de Ruby est compilée puis exécutée par TOUTES les sandboxes. Le
// HTTPS dit d'où elle vient, pas qu'elle est restée la même : seule une empreinte
// inscrite dans ce dépôt arrête une archive altérée à la source.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BASE_RUBY_VERSIONS } from "../tools/detect/bases.mjs";
import {
  DEFAULT_RUBY_VERSION,
  RUBY_PATCH_LEVELS,
} from "../tools/build-v86-image/manifest-to-args.mjs";

const EMPREINTES = "tools/build-v86-image/base/ruby-sha256.txt";
const DOCKERFILES = ["tools/build-v86-image/base/Dockerfile", "tools/build-v86-image/Dockerfile"];

const ateliers = [];
after(() => ateliers.forEach((atelier) => rmSync(atelier, { recursive: true, force: true })));

/**
 * Joue la VRAIE instruction RUN qui compile Ruby, avec une archive factice.
 * `tar` est remplacé : l'appeler veut dire que l'archive a été acceptée.
 * @param {string} dockerfile
 * @param {{ version: string, empreintes: string }} options
 */
function compiler(dockerfile, { version, empreintes }) {
  const source = readFileSync(dockerfile, "utf8");
  const [, instruction] =
    /\nRUN ((?:[^\n]*\\\n)*?[^\n]*cache\.ruby-lang\.org(?:[^\n]*\\\n)+[^\n]*)/.exec(source) ?? [];
  assert.ok(instruction, `${dockerfile} : instruction qui télécharge Ruby introuvable`);

  const atelier = mkdtempSync(join(tmpdir(), "railsbox-ruby-"));
  ateliers.push(atelier);
  mkdirSync(join(atelier, "tmp"));
  writeFileSync(join(atelier, "ruby-sha256.txt"), empreintes);
  const montage =
    /^--mount=type=bind,(?:from=[\w-]+,)?source=ruby-sha256\.txt,target=(\S+)\s*\\?\n?/;
  const cible = montage.exec(instruction)?.[1] ?? "/sans-empreintes";
  const script = instruction
    .replace(montage, "")
    .replaceAll("/tmp/", `${join(atelier, "tmp")}/`)
    .replaceAll(cible, join(atelier, "ruby-sha256.txt"));
  const { stderr } = spawnSync(
    "sh",
    [
      "-c",
      `curl() { while [ "$1" != -o ]; do shift; done; echo telechargee > "$ATELIER/curl"; printf archive > "$2"; }
tar() { echo acceptee > "$ATELIER/tar"; exit 9; }
${script}`,
    ],
    { encoding: "utf8", env: { ...process.env, RUBY_VERSION: version, ATELIER: atelier } },
  );
  return {
    stderr,
    telechargee: existsSync(join(atelier, "curl")),
    acceptee: existsSync(join(atelier, "tar")),
  };
}

const empreinte = (contenu) => createHash("sha256").update(contenu).digest("hex");

for (const dockerfile of DOCKERFILES) {
  test(`${dockerfile} : seule l'archive attendue est ouverte`, () => {
    const version = "3.3.1";
    const ligne = (contenu, nom = version) => `${empreinte(contenu)}  ruby-${nom}.tar.gz\n`;

    const conforme = compiler(dockerfile, { version, empreintes: ligne("archive") });
    assert.equal(conforme.acceptee, true, conforme.stderr);

    const alteree = compiler(dockerfile, { version, empreintes: ligne("autre contenu") });
    assert.equal(alteree.telechargee, true, alteree.stderr);
    assert.equal(alteree.acceptee, false, "une archive altérée ne doit jamais être ouverte");

    // 3.3.12 ne vaut pas pour 3.3.1 : sans sa propre ligne, on ne télécharge rien.
    const inconnue = compiler(dockerfile, { version, empreintes: ligne("archive", "3.3.12") });
    assert.equal(inconnue.telechargee, false);
    assert.equal(inconnue.acceptee, false);
    assert.match(inconnue.stderr, /ruby 3\.3\.1 .*base\/ruby-sha256\.txt/i);
  });
}

test("toute version de Ruby que le dépôt propose a son empreinte", () => {
  const lignes = readFileSync(EMPREINTES, "utf8").trimEnd().split("\n");
  const versions = lignes.map((ligne) => {
    const [, version] = /^[0-9a-f]{64} {2}ruby-(\d+\.\d+\.\d+)\.tar\.gz$/.exec(ligne) ?? [];
    assert.ok(version, `ligne illisible pour sha256sum : ${ligne}`);
    return version;
  });
  assert.equal(new Set(versions).size, versions.length, "une seule empreinte par version");
  const defauts = DOCKERFILES.map(
    (dockerfile) => /^ARG RUBY_VERSION=(\S+)$/m.exec(readFileSync(dockerfile, "utf8"))?.[1],
  );
  for (const version of [
    DEFAULT_RUBY_VERSION,
    ...defauts,
    ...Object.values(BASE_RUBY_VERSIONS),
    ...Object.values(RUBY_PATCH_LEVELS),
  ]) {
    assert.ok(versions.includes(version), `Ruby ${version} : empreinte absente`);
  }
});

test("la voie monolithique transmet la table à docker", () => {
  // Son contexte est l'application : la table n'y est pas, il faut la nommer.
  const script = readFileSync("tools/build-v86-image/build.sh", "utf8");
  assert.match(script, /docker build [^#]*--build-context "railsbox-base=\$SCRIPT_DIR\/base" \\\n/);
});
