// Les secrets que l'application porte dans SES fichiers.
//
// `env-secrets.mjs` relit le bloc `env:` de railsbox.yml, que le mainteneur
// écrit pour la sandbox. Restait l'autre porte : l'arbre du dépôt est recopié
// sur le disque applicatif, que le navigateur de chaque visiteur télécharge. Une
// `config/master.key` ou un `.env.production` versionnés dans un dépôt PRIVÉ
// devenaient publics sans qu'une ligne du rapport ne le dise.
//
// Deux traitements, parce que l'application n'a pas le même besoin des deux :
//   · les CLÉS de credentials sont écartées d'office. Une paire jetable les
//     remplace (build-v86-image/credentials-jetables.mjs) : rien ne casse, on
//     informe ;
//   · un `.env*` peut porter un réglage sans lequel l'application ne démarre
//     pas. L'écarter en silence déplacerait la panne au milieu du build. La
//     construction est donc REFUSÉE, et c'est le mainteneur qui tranche.
//
// Ce module ne cite jamais une valeur : le rapport part dans des journaux de CI.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { readOptionalFile } from "./detect.mjs";
import { ecarteParDockerignore } from "./dockerignore.mjs";
import { looksLikeSecretValue, motDePasseDansUrl, secretNameHint } from "./env-secrets.mjs";
import { SEVERITY, createFinding } from "./findings.mjs";

/** @typedef {import("./findings.mjs").Finding} Finding */
/** @typedef {import("./manifest.mjs").Manifest} Manifest */

/** Nom à inscrire dans `env_assume_public:` pour publier ses clés de credentials. */
export const DEROGATION_CLES = "RAILS_MASTER_KEY";

/** Où Rails range ses clés de déchiffrement, et sous quels noms. */
const EMPLACEMENTS_CLES = Object.freeze([
  { dossier: "config", nom: /^master\.key$/ },
  { dossier: "config/credentials", nom: /\.key$/ },
]);

/**
 * Fichiers versionnés par convention, aux valeurs à remplir ou propres aux
 * tests. Seul un jeton réel y est suspect ; un nom ne dit rien.
 */
const FICHIER_PARTAGE =
  /^\.env[._-](?:development|dev|test|ci)$|[._-](?:example|exemple|sample|template|tmpl|dist|defaults?|erb)$/i;

/** Une affectation, dans les trois écritures que dotenv accepte. */
const AFFECTATION = /^\s*(?:export\s+)?([\w.]+)\s*(?:=|:\s)(.*)$/;

/**
 * Valeurs qui ne divulguent rien : trop courtes pour un vrai secret (`true`,
 * `3600`, `dummy`), renvois (`${AUTRE}`, `$(commande)`, `op://…`), valeurs déjà
 * chiffrées (dotenvx, sops), mots de passe de démonstration notoires.
 */
const ANODINE =
  /^(?:.{0,5}|\$\{?\w+\}?|\$\(.*\)|op:\/\/.*|<.*>|encrypted:.*|ENC\[.*|postgres|password|secret|change[-_ ]?me)$/i;

/** Gabarits laissés à remplir : « sk_test_xxxxxxxx », « your_api_key_here ». */
const GABARIT = /x{4,}|(?:your|votre)[-_ ]|example|placeholder/i;

/**
 * Relève les clés de credentials présentes dans un arbre applicatif.
 *
 * Un dossier qui est un lien vers l'EXTÉRIEUR de l'arbre n'est pas parcouru : le
 * constructeur SUPPRIME ce que cette liste rend, et ce serait alors la vraie clé
 * du mainteneur. Rien n'est publié pour autant, Docker ne copiant que le lien.
 * @param {string} racine racine de l'application ou du contexte de construction
 * @returns {string[]} chemins relatifs, séparateur `/`
 */
export function clesDeCredentials(racine) {
  /** @type {string[]} */
  const cles = [];
  for (const { dossier, nom } of EMPLACEMENTS_CLES) {
    const chemin = join(racine, dossier);
    if (!statSync(chemin, { throwIfNoEntry: false })?.isDirectory()) break;
    if (!realpathSync(chemin).startsWith(realpathSync(racine) + sep)) break;
    const trouvees = readdirSync(chemin).filter((fichier) => nom.test(fichier));
    cles.push(...trouvees.sort().map((fichier) => `${dossier}/${fichier}`));
  }
  return cles;
}

/**
 * Lit les affectations d'un fichier dotenv, ligne à ligne. Une valeur citée qui
 * court sur plusieurs lignes n'est lue que jusqu'à la première : l'en-tête d'une
 * clé PEM y suffit.
 * @param {string} texte contenu du fichier
 * @returns {[string, string][]} couples nom, valeur
 */
function lireAffectations(texte) {
  /** @type {[string, string][]} */
  const affectations = [];
  for (const ligne of texte.split(/\r?\n/)) {
    const [, variable, reste] = AFFECTATION.exec(ligne) ?? [];
    if (variable === undefined) continue;
    const brute = reste.trim();
    const citee = /^(["'])(.*?)(?:\1|$)/.exec(brute)?.[2];
    affectations.push([variable, citee ?? brute.replace(/(?:^|\s)#.*$/, "").trim()]);
  }
  return affectations;
}

/**
 * Dit pourquoi une affectation ressemble à un secret.
 * @param {string} variable nom de la variable
 * @param {string} valeur valeur lue
 * @param {boolean} partage vrai pour un modèle ou un fichier de test
 * @returns {string|null} précision à afficher (vide quand le nom suffit), ou `null`
 */
function precision(variable, valeur, partage) {
  const motDePasse = motDePasseDansUrl(valeur);
  const secret = motDePasse ?? valeur;
  if (ANODINE.test(secret) || GABARIT.test(secret)) return null;
  if (looksLikeSecretValue(valeur)) return "forme d'un jeton connu";
  if (partage) return null;
  if (motDePasse !== null) return "URL avec mot de passe";
  return secretNameHint(variable) === null ? null : "";
}

/**
 * Variables d'un fichier `.env*` qui ressemblent à des secrets.
 *
 * `env_assume_public:` les couvre par leur nom, comme dans le bloc `env:`. Une
 * exception : quand `env:` déclare la même variable avec une AUTRE valeur, c'est
 * cette valeur-là — factice — que le mainteneur a assumée, pas celle du fichier.
 * @param {string} nom nom du fichier
 * @param {string} texte contenu du fichier
 * @param {{env?: Record<string, string>, assumePublic?: readonly string[]}} [declare] ce que railsbox.yml déclare
 * @returns {string[]} noms des variables, suivis d'une précision s'il en faut une
 */
export function variablesSuspectes(nom, texte, { env = {}, assumePublic = [] } = {}) {
  /** @type {Set<string>} */
  const suspectes = new Set();
  for (const [variable, valeur] of lireAffectations(texte)) {
    let raison = precision(variable, valeur, FICHIER_PARTAGE.test(nom));
    if (raison === null) continue;
    if (assumePublic.includes(variable)) {
      if (!Object.hasOwn(env, variable) || env[variable] === valeur) continue;
      raison = "autre valeur que celle assumée dans env:";
    }
    suspectes.add(raison === "" ? variable : `${variable} (${raison})`);
  }
  return [...suspectes];
}

/**
 * Noms des fichiers `.env*` à la racine de l'application.
 * @param {string} appDir racine de l'application
 * @returns {Promise<string[]>} noms triés ; vide si le dossier n'existe pas
 */
async function nomsFichiersEnv(appDir) {
  try {
    return (await readdir(appDir)).filter((nom) => nom.startsWith(".env")).sort();
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return [];
    throw error;
  }
}

/**
 * Diagnostics sur les fichiers de l'application qui publieraient un secret.
 *
 * Ne juge que ce qui atteindrait le disque : ce que `exclude:` ou le
 * `.dockerignore` de l'application écartent déjà n'est pas reproché.
 * @param {string} appDir racine de l'application
 * @param {Manifest} manifest manifeste FUSIONNÉ avec railsbox.yml
 * @param {{ci?: boolean}} [options] `ci` : un checkout ne contient que des
 *   fichiers versionnés, donc déjà publiés par les sandboxes passées. Sur un
 *   poste, `config/master.key` est presque toujours là, ignorée par git.
 * @returns {Promise<Finding[]>} diagnostics
 */
export async function fichiersSecretsFindings(
  appDir,
  manifest,
  { ci = process.env.GITHUB_ACTIONS === "true" } = {},
) {
  const exclus = manifest.excludePaths ?? [];
  const assumePublic = manifest.envAssumePublic ?? [];
  const estExclu = (chemin) =>
    exclus.some((exclu) => chemin === exclu || chemin.startsWith(`${exclu}/`));
  const dockerignore = estExclu(".dockerignore")
    ? null
    : await readOptionalFile(join(appDir, ".dockerignore"));
  const estLivre = (chemin) => !estExclu(chemin) && !ecarteParDockerignore(dockerignore, chemin);
  /** @type {Finding[]} */
  const findings = [];

  const cles = assumePublic.includes(DEROGATION_CLES)
    ? []
    : clesDeCredentials(appDir).filter(estLivre);
  if (cles.length > 0) {
    findings.push(
      createFinding(
        ci ? SEVERITY.WARNING : SEVERITY.INFO,
        "credentials-cle-ecartee",
        "Clés de credentials écartées du disque applicatif, que chaque visiteur télécharge : " +
          `${cles.join(", ")}. Une paire jetable prend le relais ; les credentials métier de ` +
          "l'application vaudront nil dans la sandbox.",
        { files: cles },
      ),
    );
  }

  /** @type {Record<string, string[]>} */
  const suspects = {};
  for (const nom of (await nomsFichiersEnv(appDir)).filter(estLivre)) {
    const texte = (await readOptionalFile(join(appDir, nom))) ?? "";
    const variables = variablesSuspectes(nom, texte, { env: manifest.env, assumePublic });
    if (variables.length > 0) suspects[nom] = variables;
  }
  const fichiers = Object.keys(suspects);
  if (fichiers.length > 0) {
    const detail = fichiers.map((nom) => `${nom} : ${suspects[nom].join(", ")}`).join(" ; ");
    findings.push(
      createFinding(
        SEVERITY.BLOCKING,
        "fichier-env-secret",
        `Des valeurs ressemblent à des secrets — ${detail}. L'arbre de l'application est ` +
          "recopié sur le disque applicatif, que le navigateur de chaque visiteur télécharge : " +
          "construire, ce serait les publier. Pour les écarter, dans railsbox.yml : " +
          `exclude: [${[...exclus, ...fichiers].join(", ")}]`,
        { files: suspects },
      ),
    );
  }
  return findings;
}
