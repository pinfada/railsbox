// Ce que le CONTENEUR rend à la machine de construction n'est pas digne de foi.
//
// Une dépendance hostile s'exécute pendant la construction. Elle peut remplacer
// `/app`, ou le rapport de l'étage d'assets, par un lien symbolique. Recréé tel
// quel sur l'hôte, ce lien y désigne les fichiers DE L'HÔTE : le script les
// recopiait sur le disque que chaque visiteur télécharge, ou dans le journal.
//
// Le vrai build-app-disk.sh est joué de bout en bout. Seuls Docker et les outils
// ext2 sont factices : le faux « disque » est la suite des fichiers que mke2fs
// aurait lus.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const FICHIER_DE_L_HOTE = "contenu-prive-de-l-hote";
const APP_EXPORTEE = "run Demo::Application\n";

/** Remplaçants des commandes que ce test ne peut pas jouer pour de vrai. */
const COMMANDES = {
  id: "echo 0",
  docker: `case "$1" in
  build)
    for argument in "$@"; do
      case "$argument" in
        type=local,dest=*) cp -a "$FAUX_ETAGE/." "\${argument#type=local,dest=}" ;;
      esac
    done ;;
  create) echo conteneur ;;
  export) tar -c -C "$FAUX_CONTENEUR" app ;;
esac`,
  mke2fs: `while [ $# -gt 0 ]; do
  case "$1" in
    -d) source="$2"; shift 2 ;;
    *.ext2) image="$1"; shift ;;
    *) shift ;;
  esac
done
cat "$source"/* > "$image"`,
  dumpe2fs: String.raw`printf 'Free blocks: 100000\nBlock size: 4096\n'`,
};

/** Tailwind impose l'étage amd64, celui qui rend un rapport. */
const APPLICATION = {
  Gemfile: 'source "https://rubygems.org"\ngem "rails"\ngem "sqlite3"\ngem "tailwindcss-rails"\n',
  "Gemfile.lock": `GEM
  remote: https://rubygems.org/
  specs:
    propshaft (1.1.0)
    rails (8.1.3.1)
    sqlite3 (2.1.0)
    tailwindcss-rails (4.0.0)
    tailwindcss-ruby (4.0.0)
`,
  "config/application.rb": "module Demo\n  class Application < Rails::Application\n  end\nend\n",
  "config/database.yml": "production:\n  adapter: sqlite3\n  database: db/production.sqlite3\n",
  "db/seeds.rb": 'Post.create!(title: "Bonjour")\n',
};

/** @type {string} */
let atelier;

/**
 * @param {string} racine
 * @param {Record<string, string>} fichiers chemins relatifs vers contenus
 */
function ecrire(racine, fichiers) {
  for (const [relatif, contenu] of Object.entries(fichiers)) {
    const chemin = join(racine, relatif);
    mkdirSync(dirname(chemin), { recursive: true });
    writeFileSync(chemin, contenu);
  }
}

before(() => {
  atelier = mkdtempSync(join(tmpdir(), "railsbox-liens-"));
  // Une copie, parce que le script écrit dans le public/disks de son dépôt.
  cpSync("tools", join(atelier, "depot/tools"), { recursive: true });
  cpSync("public/shared", join(atelier, "depot/public/shared"), { recursive: true });
  mkdirSync(join(atelier, "depot/public/disks"));
  writeFileSync(join(atelier, "depot/package.json"), '{ "type": "module" }');
  ecrire(join(atelier, "application"), APPLICATION);
  ecrire(join(atelier, "hote"), { "prive.txt": FICHIER_DE_L_HOTE });
  for (const [nom, corps] of Object.entries(COMMANDES)) {
    ecrire(join(atelier, "commandes"), { [nom]: `#!/usr/bin/env bash\nset -eu\n${corps}\n` });
    chmodSync(join(atelier, "commandes", nom), 0o755);
  }
});

after(() => rmSync(atelier, { recursive: true, force: true }));

/**
 * Joue la construction avec ce que le conteneur et l'étage d'assets « rendent ».
 * @param {string} nom nom de la sandbox
 * @param {(conteneur: string, etage: string) => void} piege modifie ces deux arbres
 */
function construire(nom, piege = () => {}) {
  const conteneur = join(atelier, `${nom}-conteneur`);
  const etage = join(atelier, `${nom}-etage`);
  ecrire(conteneur, { "app/config.ru": APP_EXPORTEE });
  ecrire(etage, { "public/assets/tailwind.css": "body{}\n" });
  piege(conteneur, etage);
  const { status, stdout, stderr } = spawnSync(
    "bash",
    [
      join(atelier, "depot/tools/build-v86-image/build-app-disk.sh"),
      join(atelier, "application"),
      "--name",
      nom,
      "--base",
      "railsbox-base-3.3-r2",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(atelier, "commandes")}:${process.env.PATH}`,
        FAUX_CONTENEUR: conteneur,
        FAUX_ETAGE: etage,
      },
    },
  );
  const disque = join(atelier, `depot/public/disks/${nom}-app.ext2`);
  return {
    status,
    journal: stdout + stderr,
    disque: existsSync(disque) ? readFileSync(disque, "utf8") : null,
  };
}

test("témoin : sans piège, l'application part sur le disque et le rapport est lu", () => {
  const { status, journal, disque } = construire("temoin", (_, etage) =>
    ecrire(etage, { ".railsbox-hors-export": "app/assets/oublie\n" }),
  );
  assert.equal(status, 0, journal);
  assert.equal(disque, APP_EXPORTEE);
  assert.match(journal, /NON exportés vers la sandbox :\n {4}app\/assets\/oublie\n/);
});

test("un /app devenu lien symbolique refuse la construction", () => {
  const { status, journal, disque } = construire("lien-app", (conteneur) => {
    rmSync(join(conteneur, "app"), { recursive: true });
    symlinkSync(join(atelier, "hote"), join(conteneur, "app"));
  });
  assert.equal(disque, null, "aucun disque ne doit être fabriqué");
  assert.equal(status, 1, journal);
  assert.match(journal, /✗ \/app est un lien symbolique/);
});

test("un /app/.railsbox devenu lien symbolique ne fait rien effacer sur l'hôte", () => {
  // Le script y lit un marqueur, puis l'efface : à travers le lien, c'est un
  // fichier de l'hôte qui disparaissait.
  ecrire(join(atelier, "hote-marqueur"), { "base-vide": FICHIER_DE_L_HOTE });
  const { status, journal, disque } = construire("lien-marqueur", (conteneur) =>
    symlinkSync(join(atelier, "hote-marqueur"), join(conteneur, "app/.railsbox")),
  );
  assert.equal(existsSync(join(atelier, "hote-marqueur/base-vide")), true);
  assert.equal(disque, null);
  assert.equal(status, 1, journal);
  assert.match(journal, /✗ \/app\/\.railsbox est un lien symbolique/);
});

test("un rapport d'assets devenu lien symbolique refuse la construction", () => {
  const { status, journal, disque } = construire("lien-rapport", (_, etage) =>
    symlinkSync(join(atelier, "hote/prive.txt"), join(etage, ".railsbox-hors-export")),
  );
  assert.doesNotMatch(journal, new RegExp(FICHIER_DE_L_HOTE), "le journal est public en CI");
  assert.equal(status, 1, journal);
  assert.match(journal, /✗ \.railsbox-hors-export est un lien symbolique/);
  assert.equal(disque, null);
});
