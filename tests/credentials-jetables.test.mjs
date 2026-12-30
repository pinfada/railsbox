// Credentials jetables : la paire substituée doit être lisible par RAILS, pas
// seulement par nous.
//
// Ce que ces tests protègent. L'écrasante majorité des applications visées par
// railsbox versionnent `config/credentials.yml.enc` et PAS `config/master.key`.
// Quand leur `production.rb` porte `config.require_master_key = true`, Rails
// refuse de démarrer et la construction meurt sur « Missing encryption key to
// decrypt file with » — au milieu d'un build Docker, sans que le journal nomme
// la cause. La substitution d'une paire jetable lève cette panne entière.
//
// Le risque propre à ce module est le format. Il réimplémente en Node ce que
// `ActiveSupport::EncryptedFile` fait en Ruby : Marshal, puis aes-128-gcm, puis
// `base64--base64--base64`. Une erreur d'un octet produit un fichier que Rails
// rejette, et la panne serait identique à celle qu'on prétend corriger. L'ancre
// est donc la paire RÉELLE versionnée dans l'application de démonstration,
// écrite par un vrai `rails credentials:edit` : ce que Rails a produit, nous
// devons savoir le lire, et ce que nous produisons doit passer par le même
// chemin de déchiffrement.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  chiffrerCredentials,
  contenuCredentials,
  detecterCredentialsScalaires,
  ENV_SANDBOX,
  formaterRapport,
  genererPaire,
  KEEP_VARIABLE,
  MARQUEUR_DOCKERIGNORE,
  marshalChaineBinaire,
  reintegrerDansDockerignore,
  resoudrePaire,
  sourceDeLaCle,
  substituerCredentials,
} from "../tools/build-v86-image/credentials-jetables.mjs";

const RACINE_DEPOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEMO_CONFIG = join(RACINE_DEPOT, "tools", "demo-app", "demo", "config");

/** Clé inventée, au format de Rails : ce qui ne doit jamais ressortir d'ici. */
const VRAIE_CLE = "deadbeef".repeat(4);

const dossiers = [];

after(async () => {
  for (const dossier of dossiers) await rm(dossier, { recursive: true, force: true });
});

/**
 * Crée un contexte de construction factice.
 * @param {Record<string, string>} fichiers chemins relatifs vers contenus
 * @returns {Promise<string>} racine du dossier créé
 */
async function contexte(fichiers = {}) {
  const racine = await mkdtemp(join(tmpdir(), "railsbox-credentials-"));
  dossiers.push(racine);
  for (const [relatif, contenu] of Object.entries(fichiers)) {
    const chemin = resolve(racine, relatif);
    await mkdir(dirname(chemin), { recursive: true });
    await writeFile(chemin, contenu);
  }
  return racine;
}

/**
 * Déchiffre comme le ferait `ActiveSupport::EncryptedFile` : implémentation
 * indépendante de celle du module, pour que le test prouve autre chose que sa
 * propre symétrie.
 * @param {string} fichier contenu du `.yml.enc`
 * @param {string} cleHex clé hexadécimale
 * @returns {string} contenu en clair
 */
function dechiffrerCommeRails(fichier, cleHex) {
  const [chiffre, iv, sceau] = fichier.split("--").map((part) => Buffer.from(part, "base64"));
  const dechiffreur = createDecipheriv("aes-128-gcm", Buffer.from(cleHex, "hex"), iv);
  dechiffreur.setAuthTag(sceau);
  const marshal = Buffer.concat([dechiffreur.update(chiffre), dechiffreur.final()]);
  assert.deepEqual([...marshal.subarray(0, 3)], [0x04, 0x08, 0x22], "en-tête Marshal d'une chaîne");
  const { valeur, suivant } = lireLongueurMarshal(marshal, 3);
  return marshal.subarray(suivant, suivant + valeur).toString("utf8");
}

/**
 * Décode un entier Marshal : 0, forme courte (valeur + 5) sous 123, ou forme
 * longue (nombre d'octets, puis petit-boutiste).
 * @param {Buffer} marshal flux Marshal
 * @param {number} position index de l'octet de tête
 * @returns {{valeur: number, suivant: number}} valeur décodée et index suivant
 */
function lireLongueurMarshal(marshal, position) {
  const tete = marshal[position];
  if (tete === 0) return { valeur: 0, suivant: position + 1 };
  if (tete <= 4) {
    let valeur = 0;
    for (let index = 0; index < tete; index += 1) {
      valeur += marshal[position + 1 + index] * 256 ** index;
    }
    return { valeur, suivant: position + 1 + tete };
  }
  return { valeur: tete - 5, suivant: position + 1 };
}

// La paire de la démonstration est écrite par un vrai `rails credentials:edit`,
// mais sa `master.key` est gitignorée — comme dans toute application Rails, et
// c'est bien le comportement que ce module existe pour rattraper. Elle n'est
// donc présente que sur une machine où la démonstration a été préparée : ces
// deux tests confrontent le module à du Rails RÉEL quand c'est possible, et
// s'abstiennent sinon plutôt que de tomber. Ce qu'ils vérifient en plus du
// reste de la suite, c'est l'identité du fichier entier ; la partie
// véritablement risquée du format — l'en-tête Marshal — est figée en octets
// littéraux plus bas, dans un test qui tourne partout.
const PAIRE_REELLE = (() => {
  try {
    return {
      cle: readFileSync(join(DEMO_CONFIG, "master.key"), "utf8").trim(),
      fichier: readFileSync(join(DEMO_CONFIG, "credentials.yml.enc"), "utf8").trim(),
    };
  } catch {
    return null;
  }
})();

test("lit la paire réelle écrite par rails credentials:edit", { skip: !PAIRE_REELLE }, () => {
  // Ancre du format : cette paire n'a pas été produite par ce module, mais par
  // Rails. Si notre lecture s'en écarte, notre écriture s'en écarte aussi.
  const clair = dechiffrerCommeRails(PAIRE_REELLE.fichier, PAIRE_REELLE.cle);
  assert.match(clair, /^secret_key_base: [0-9a-f]{128}$/m);
});

test("réencode à l'identique ce que Rails a écrit", { skip: !PAIRE_REELLE }, () => {
  // Même clé, même IV, même sceau attendu : la seule variable est notre
  // sérialisation. Un octet d'écart sur l'en-tête Marshal casserait l'égalité.
  const [, iv] = PAIRE_REELLE.fichier.split("--");
  const clair = dechiffrerCommeRails(PAIRE_REELLE.fichier, PAIRE_REELLE.cle);
  const refait = chiffrerCredentials(clair, PAIRE_REELLE.cle, Buffer.from(iv, "base64"));
  assert.equal(refait, PAIRE_REELLE.fichier);
});

test("la paire générée se relit par le chemin de Rails", () => {
  const { cle, contenu, clair } = genererPaire();
  assert.match(cle, /^[0-9a-f]{32}$/, "32 caractères hexadécimaux : check_key_length");
  assert.equal(dechiffrerCommeRails(contenu, cle), clair);
  assert.match(clair, /^secret_key_base: [0-9a-f]{128}$/m);
  assert.match(clair, /^\s+primary_key: [0-9a-f]{32}$/m);
  assert.match(clair, /^\s+deterministic_key: [0-9a-f]{32}$/m);
  assert.match(clair, /^\s+key_derivation_salt: [0-9a-f]{32}$/m);
});

test("enveloppe Marshal : les octets attendus par Ruby, aux bornes", () => {
  // Vecteurs figés — c'est l'ancre de format qui tourne PARTOUT, y compris là où
  // la paire de la démonstration est absente. L'entier Marshal change de forme
  // deux fois (zéro, courte à +5 jusqu'à 122, longue préfixée du nombre
  // d'octets) : ce sont ces bascules qui produiraient un fichier que Rails
  // rejette, et elles ne se voient pas dans un aller-retour avec nous-mêmes.
  const entete = (taille) => [...marshalChaineBinaire(Buffer.alloc(taille)).subarray(0, 7)];
  assert.deepEqual(entete(0).slice(0, 4), [0x04, 0x08, 0x22, 0x00]);
  assert.deepEqual(entete(1).slice(0, 4), [0x04, 0x08, 0x22, 0x06]);
  assert.deepEqual(entete(122).slice(0, 4), [0x04, 0x08, 0x22, 0x7f]);
  assert.deepEqual(entete(123).slice(0, 5), [0x04, 0x08, 0x22, 0x01, 0x7b]);
  assert.deepEqual(entete(255).slice(0, 5), [0x04, 0x08, 0x22, 0x01, 0xff]);
  assert.deepEqual(entete(256).slice(0, 6), [0x04, 0x08, 0x22, 0x02, 0x00, 0x01]);
  // 372 octets : la longueur EXACTE du clair de la paire écrite par Rails dans
  // l'application de démonstration, et l'en-tête relevé sur ce fichier.
  assert.deepEqual(entete(372).slice(0, 6), [0x04, 0x08, 0x22, 0x02, 0x74, 0x01]);
  // La charge utile suit immédiatement l'en-tête, sans marqueur d'encodage :
  // Rails chiffre une chaîne BINAIRE, pas une chaîne utf8 (qui vaudrait `I"…`).
  assert.deepEqual([...marshalChaineBinaire(Buffer.from("ab"))], [0x04, 0x08, 0x22, 0x07, 97, 98]);
});

test("deux constructions ne partagent aucun secret", () => {
  const premiere = genererPaire();
  const seconde = genererPaire();
  assert.notEqual(premiere.cle, seconde.cle);
  assert.notEqual(premiere.clair, seconde.clair);
});

test("détecte uniquement les credentials scalaires secrets lus directement", async () => {
  const racine = await contexte({
    "app/services/chiffrement.rb": [
      "Rails.application.credentials.fetch(:encryption_service_salt, nil)",
      "credentials.fetch(:api_token)",
      "Rails.application.credentials.fetch(:region, nil)",
      "Rails.application.credentials.dig(:aws, :secret_access_key)",
    ].join("\n"),
  });

  assert.deepEqual(detecterCredentialsScalaires(racine), ["api_token", "encryption_service_salt"]);
  const { clair } = genererPaire((taille) => Buffer.alloc(taille, 7), ["encryption_service_salt"]);
  assert.match(clair, /^encryption_service_salt: [0-9a-f]{64}$/m);
});

test("la paire propre à l'environnement prime la paire par défaut", async () => {
  const racine = await contexte({
    "config/credentials.yml.enc": "defaut",
    [`config/credentials/${ENV_SANDBOX}.yml.enc`]: "production",
  });
  assert.deepEqual(resoudrePaire(racine), {
    contenu: `config/credentials/${ENV_SANDBOX}.yml.enc`,
    cle: `config/credentials/${ENV_SANDBOX}.key`,
  });
});

test("sans paire d'environnement, c'est master.key qui décide", async () => {
  const racine = await contexte({ "config/credentials.yml.enc": "defaut" });
  assert.deepEqual(resoudrePaire(racine), {
    contenu: "config/credentials.yml.enc",
    cle: "config/master.key",
  });
});

test("une clé versionnée n'entre jamais dans la sandbox : une paire jetable la remplace", async () => {
  // Le disque applicatif est public. La clé était pourtant « conservée », avec
  // le fichier qu'elle déchiffre : publier la sandbox d'un dépôt privé publiait
  // tous ses credentials.
  const racine = await contexte({
    "config/credentials.yml.enc": "chiffré",
    "config/master.key": VRAIE_CLE,
    "config/credentials/staging.yml.enc": "chiffré",
    "config/credentials/staging.key": VRAIE_CLE,
    "config/credentials/orpheline.key": VRAIE_CLE,
    ".dockerignore": "/config/master.key\n/config/credentials/*.key\n",
  });
  const resultat = substituerCredentials(racine);
  assert.equal(resultat.substituee, true);
  assert.deepEqual(resultat.ecartees, [
    "config/master.key",
    "config/credentials/orpheline.key",
    "config/credentials/staging.key",
  ]);

  // Celle de staging aussi est remplacée : des seeds qui refusent la production
  // y tournent, et une application peut y exiger sa clé.
  const dockerignore = await readFile(join(racine, ".dockerignore"), "utf8");
  for (const [chemin, chiffre] of [
    ["config/master.key", "config/credentials.yml.enc"],
    ["config/credentials/staging.key", "config/credentials/staging.yml.enc"],
  ]) {
    const cle = await readFile(join(racine, chemin), "utf8");
    assert.notEqual(cle, VRAIE_CLE, chemin);
    const contenu = await readFile(join(racine, chiffre), "utf8");
    assert.match(dechiffrerCommeRails(contenu, cle), /^secret_key_base: /m);
    assert.ok(dockerignore.includes(`\n!${chemin}\n`), chemin);
  }
  // Une clé sans fichier à déchiffrer n'a rien à ouvrir : elle part.
  assert.equal(existsSync(join(racine, "config/credentials/orpheline.key")), false);

  const rapport = formaterRapport(resultat);
  assert.match(rapport, /config\/master\.key, .*config\/credentials\/staging\.key/);
  assert.match(rapport, /écartée/);
  assert.match(rapport, /env_assume_public: \[RAILS_MASTER_KEY\]/, "la dérogation est nommée");
  assert.doesNotMatch(rapport, /absent/, "la clé n'était pas absente, elle a été retirée");
  assert.doesNotMatch(rapport, new RegExp(VRAIE_CLE));
});

test("désarmer la substitution ne laisse pas passer la clé", async () => {
  const racine = await contexte({ "config/master.key": VRAIE_CLE });
  const resultat = substituerCredentials(racine, { keep: true });
  assert.equal(resultat.substituee, false);
  assert.equal(existsSync(join(racine, "config/master.key")), false);
  assert.match(formaterRapport(resultat), /écartée/);
});

test("une clé assumée publique est conservée, et le rapport dit qu'elle est publiée", async () => {
  const racine = await contexte({
    "config/credentials.yml.enc": "chiffré",
    "config/master.key": VRAIE_CLE,
  });
  const resultat = substituerCredentials(racine, { cleAssumeePublique: true });
  assert.equal(resultat.substituee, false);
  assert.equal(resultat.raison, "fichier");
  assert.equal(await readFile(join(racine, "config/master.key"), "utf8"), VRAIE_CLE);
  assert.equal(await readFile(join(racine, "config/credentials.yml.enc"), "utf8"), "chiffré");
  assert.match(formaterRapport(resultat), /config\/master\.key.*PUBLIÉE/);
});

test("la paire est écrite dans le contexte, jamais à travers un lien", async () => {
  // Un lien absolu survit à la copie du contexte : écrire à travers lui
  // remplacerait les credentials du mainteneur, sur son propre disque.
  const ailleurs = await contexte({ "credentials.yml.enc": "les vrais" });
  const racine = await contexte({ "config/application.rb": "" });
  await symlink(join(ailleurs, "credentials.yml.enc"), join(racine, "config/credentials.yml.enc"));
  assert.equal(substituerCredentials(racine).substituee, true);
  assert.equal(await readFile(join(ailleurs, "credentials.yml.enc"), "utf8"), "les vrais");
  const cle = await readFile(join(racine, "config/master.key"), "utf8");
  const contenu = await readFile(join(racine, "config/credentials.yml.enc"), "utf8");
  assert.match(dechiffrerCommeRails(contenu, cle), /^secret_key_base: /m);
});

for (const [lien, fichiers, dansLeContexte] of /** @type {const} */ ([
  ["config", { "credentials.yml.enc": "les vrais" }, {}],
  ["config/credentials", { "production.yml.enc": "les vrais" }, { "config/application.rb": "" }],
  [".dockerignore", { regles: "/config/master.key\n" }, { "config/application.rb": "" }],
])) {
  test(`rien ne s'écrit à travers ${lien} s'il mène hors du contexte`, async () => {
    // En construction locale, le lien mène au vrai dossier du mainteneur : y
    // écrire détruirait ses credentials, sans copie.
    const ailleurs = await contexte(fichiers);
    const racine = await contexte(dansLeContexte);
    const cible = lien === ".dockerignore" ? join(ailleurs, "regles") : ailleurs;
    await symlink(cible, join(racine, lien));

    assert.throws(() => substituerCredentials(racine), {
      message: new RegExp(`^${lien.replace(".", "\\.")} mène hors de l'application`),
    });
    const [[nom, contenu]] = Object.entries(fichiers);
    assert.deepEqual(await readdir(ailleurs), [nom], "aucun fichier ajouté");
    assert.equal(await readFile(join(ailleurs, nom), "utf8"), contenu);
  });
}

test("un lien qui reste dans le contexte est suivi", async () => {
  const racine = await contexte({
    "partage/production.yml.enc": "illisible sans sa clé",
    "partage/regles": "/config/credentials/*.key\n",
    "config/application.rb": "",
  });
  await symlink("../partage", join(racine, "config/credentials"));
  await symlink("partage/regles", join(racine, ".dockerignore"));
  const { substituee, dockerignore } = substituerCredentials(racine);
  assert.deepEqual({ substituee, dockerignore }, { substituee: true, dockerignore: true });
  const cle = await readFile(join(racine, "partage/production.key"), "utf8");
  const contenu = await readFile(join(racine, "partage/production.yml.enc"), "utf8");
  assert.match(dechiffrerCommeRails(contenu, cle), /^secret_key_base: /m);
});

for (const cible of ["alias/../regles", "/regles"]) {
  test(`les négations vont au fichier que BuildKit applique (${cible})`, async () => {
    // Le système suivrait « alias » avant de remonter, ou partirait de la racine
    // de cette machine : la clé écrite resterait écartée du disque.
    const racine = await contexte({
      regles: "/config/master.key\n",
      "docker/regles": "# un autre fichier\n",
      "docker/sous/rien": "",
      "config/application.rb": "",
    });
    await symlink("docker/sous", join(racine, "alias"));
    await symlink(cible, join(racine, ".dockerignore"));
    assert.equal(substituerCredentials(racine).dockerignore, true);
    assert.match(await readFile(join(racine, "regles"), "utf8"), /^!config\/master\.key$/m);
    assert.equal(await readFile(join(racine, "docker/regles"), "utf8"), "# un autre fichier\n");
  });
}

test("la construction s'arrête en nommant le lien, sans trace de pile", async () => {
  const ailleurs = await contexte({ "credentials.yml.enc": "les vrais" });
  const racine = await contexte();
  await symlink(ailleurs, join(racine, "config"));
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["tools/build-v86-image/credentials-jetables.mjs", racine],
    { cwd: RACINE_DEPOT, encoding: "utf8" },
  );
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /^✗ config mène hors de l'application/);
  assert.doesNotMatch(stderr, /\n\s+at /);
});

test("la construction transmet la dérogation, et rien d'autre ne l'ouvre", async () => {
  const script = "tools/build-v86-image/credentials-jetables.mjs";
  for (const [publier, conservee] of Object.entries({ 1: true, 0: false, "": false })) {
    const racine = await contexte({ "config/master.key": VRAIE_CLE });
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, racine], {
      cwd: RACINE_DEPOT,
      encoding: "utf8",
      env: { ...process.env, APP_ENV_MANIFEST: "", PUBLISH_CREDENTIALS_KEY: publier },
    });
    assert.equal(status, 0, stderr);
    assert.doesNotMatch(stdout, new RegExp(VRAIE_CLE));
    const cle = await readFile(join(racine, "config/master.key"), "utf8");
    assert.equal(cle === VRAIE_CLE, conservee, `PUBLISH_CREDENTIALS_KEY=${publier}`);
  }
  const construction = readFileSync(
    join(RACINE_DEPOT, "tools/build-v86-image/build-app-disk.sh"),
    "utf8",
  );
  assert.match(
    construction,
    /PUBLISH_CREDENTIALS_KEY="\$\{PUBLISH_CREDENTIALS_KEY:-0\}" \\\n {2}node "\$SCRIPT_DIR\/credentials-jetables\.mjs" "\$BUILD_CONTEXT"/,
  );
});

test("un RAILS_MASTER_KEY déclaré dans railsbox.yml est respecté", async () => {
  const racine = await contexte({ "config/credentials.yml.enc": "chiffré" });
  const envManifest = `export DEMO_TOKEN='x'\nexport RAILS_MASTER_KEY='${VRAIE_CLE}'\n`;
  assert.equal(sourceDeLaCle(racine, resoudrePaire(racine), envManifest), "environnement");
  const resultat = substituerCredentials(racine, { envManifest });
  assert.equal(resultat.substituee, false);
  assert.equal(await readFile(join(racine, "config/credentials.yml.enc"), "utf8"), "chiffré");
});

test("une variable au nom voisin ne passe pas pour la clé", async () => {
  const racine = await contexte({ "config/credentials.yml.enc": "chiffré" });
  const envManifest = "export DUMP_RAILS_MASTER_KEY='non'\n";
  assert.equal(sourceDeLaCle(racine, resoudrePaire(racine), envManifest), null);
});

test("sans clé, la paire est substituée et redevient lisible", async () => {
  const racine = await contexte({
    "config/credentials.yml.enc": "indéchiffrable",
    "app/service.rb": "Rails.application.credentials.fetch(:encryption_service_salt, nil)",
  });
  const resultat = substituerCredentials(racine);
  assert.equal(resultat.substituee, true);
  const cle = await readFile(join(racine, "config/master.key"), "utf8");
  const contenu = await readFile(join(racine, "config/credentials.yml.enc"), "utf8");
  assert.match(cle, /^[0-9a-f]{32}$/, "aucun saut de ligne parasite");
  assert.match(dechiffrerCommeRails(contenu, cle), /^secret_key_base: /m);
  assert.match(dechiffrerCommeRails(contenu, cle), /^encryption_service_salt: /m);
});

test("la substitution suit la paire propre à l'environnement", async () => {
  const racine = await contexte({
    "config/credentials.yml.enc": "defaut",
    [`config/credentials/${ENV_SANDBOX}.yml.enc`]: "indéchiffrable",
  });
  const resultat = substituerCredentials(racine);
  assert.equal(resultat.paire.cle, `config/credentials/${ENV_SANDBOX}.key`);
  const cle = await readFile(join(racine, `config/credentials/${ENV_SANDBOX}.key`), "utf8");
  const contenu = await readFile(join(racine, `config/credentials/${ENV_SANDBOX}.yml.enc`), "utf8");
  assert.match(dechiffrerCommeRails(contenu, cle), /^secret_key_base: /m);
  // La paire par défaut n'est pas touchée : Rails ne la lira pas.
  assert.equal(await readFile(join(racine, "config/credentials.yml.enc"), "utf8"), "defaut");
});

test("le .dockerignore de Rails n'écarte plus la clé écrite", async () => {
  // Sans cette réintégration, BuildKit supprimerait du contexte la clé qu'on
  // vient d'y déposer, et la construction échouerait exactement comme avant.
  const racine = await contexte({
    "config/credentials.yml.enc": "indéchiffrable",
    ".dockerignore": "/config/master.key\n/config/credentials/*.key\n",
  });
  const resultat = substituerCredentials(racine);
  assert.equal(resultat.dockerignore, true);
  const dockerignore = await readFile(join(racine, ".dockerignore"), "utf8");
  assert.match(dockerignore, /^!config\/master\.key$/m);
  assert.match(dockerignore, /^!config\/credentials\.yml\.enc$/m);
  // Les règles de l'application restent en place : seules les négations, qui
  // gagnent parce qu'elles sont dernières, s'y ajoutent.
  assert.ok(dockerignore.startsWith("/config/master.key\n"));
  assert.ok(
    dockerignore.indexOf("!config/master.key") > dockerignore.indexOf("/config/master.key"),
  );
});

test("le .dockerignore n'est complété qu'une fois", async () => {
  const racine = await contexte({ ".dockerignore": "/config/master.key" });
  const paire = resoudrePaire(racine);
  assert.equal(reintegrerDansDockerignore(racine, paire), true);
  assert.equal(reintegrerDansDockerignore(racine, paire), false);
  const dockerignore = await readFile(join(racine, ".dockerignore"), "utf8");
  assert.equal(dockerignore.split(MARQUEUR_DOCKERIGNORE).length - 1, 1);
});

test("sans .dockerignore, il n'y a rien à contredire", async () => {
  const racine = await contexte({ "config/credentials.yml.enc": "indéchiffrable" });
  const resultat = substituerCredentials(racine);
  assert.equal(resultat.dockerignore, false);
});

test("la substitution se désarme, et le dit", async () => {
  const racine = await contexte({ "config/credentials.yml.enc": "indéchiffrable" });
  const resultat = substituerCredentials(racine, { keep: true });
  assert.equal(resultat.substituee, false);
  assert.match(formaterRapport(resultat), new RegExp(KEEP_VARIABLE));
});

test("le rapport nomme la substitution plutôt que de la taire", async () => {
  const racine = await contexte({
    "config/credentials.yml.enc": "indéchiffrable",
    ".dockerignore": "/config/master.key\n",
  });
  const rapport = formaterRapport(substituerCredentials(racine));
  assert.match(rapport, /config\/master\.key absent/);
  assert.match(rapport, /JETABLE/);
  assert.match(rapport, /\.dockerignore/);
});

test("le contenu n'annonce jamais un secret réel", () => {
  const clair = contenuCredentials({
    secretKeyBase: "a".repeat(128),
    primaryKey: "b".repeat(32),
    deterministicKey: "c".repeat(32),
    keyDerivationSalt: "d".repeat(32),
  });
  assert.match(clair, /JETABLES/);
  assert.match(clair, /tirées au hasard/);
});
