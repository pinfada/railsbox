// Les secrets que l'application porte dans SES fichiers.
//
// `env-secrets.mjs` relit le bloc `env:` de railsbox.yml, que le mainteneur
// écrit pour la sandbox. Restait l'autre porte : l'arbre du dépôt est recopié
// sur le disque applicatif, que le navigateur de chaque visiteur télécharge. Une
// `config/master.key` ou un `.env.production` versionnés dans un dépôt PRIVÉ
// devenaient publics sans qu'une ligne du rapport ne le dise.
//
// Trois traitements, parce que l'application n'a pas le même besoin des trois :
//   · les CLÉS de credentials sont écartées d'office. Une paire jetable les
//     remplace (build-v86-image/credentials-jetables.mjs) : rien ne casse, on
//     informe ;
//   · `.npmrc`, `.yarnrc.yml` et `.netrc` ne servent qu'à installer des paquets.
//     La construction les efface du disque une fois finie
//     (build-v86-image/base/app.Dockerfile) : on informe aussi ;
//   · un `.env*` ou un `.bundle/config` peut porter un réglage que l'application
//     relit au démarrage. L'écarter en silence déplacerait la panne au milieu du
//     build. La construction est donc REFUSÉE, et c'est le mainteneur qui
//     tranche.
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
 * chiffrées (dotenvx, sops), mots de passe de démonstration notoires, et celui
 * que GitHub attend, constant, derrière un jeton.
 */
const ANODINE =
  /^(?:.{0,5}|\$\{?\w+\}?|\$\(.*\)|op:\/\/.*|<.*>|encrypted:.*|ENC\[.*|postgres|password|secret|change[-_ ]?me|x-oauth-basic)$/i;

/** Gabarits laissés à remplir : « sk_test_xxxxxxxx », « your_api_key_here ». */
const GABARIT = /x{4,}|(?:your|votre)[-_ ]|example|placeholder/i;

/** Ce que base/app.Dockerfile efface du disque : les deux listes vont ensemble. */
const EFFACES_DU_DISQUE = Object.freeze([".npmrc", ".yarnrc.yml", ".netrc"]);

/**
 * Où chaque gestionnaire de paquets range les identifiants de ses registres : ce
 * qui sépare deux réglages, la forme d'un réglage (nom, valeur), et les noms qui
 * portent un identifiant.
 *
 * Bundler prend pour nom l'HÔTE du registre, « __ » valant un point :
 * `BUNDLE_GEMS__FIXTURE__IO`. Des réglages ordinaires s'écrivent pareil. Ceux qui
 * sont exclus ici sont ceux que Bundler lui-même affiche sans les masquer
 * (`Settings#is_string`).
 */
const REGISTRES = Object.freeze({
  ".npmrc": {
    separateur: /[\r\n]/,
    reglage: /^(?:[^;#=]*:)?([^;#=:]+)=([^;]*)/,
    identifiant: /^_(?:authToken|auth|password)$/,
  },
  ".yarnrc.yml": {
    separateur: /[\r\n{},]/,
    reglage: /^\s*["']?([\w-]+)["']?\s*:\s(.*)/,
    identifiant: /^npmAuth(?:Token|Ident)$/,
  },
  ".netrc": {
    separateur: /\s(?=(?:machine|login|password)\s)/,
    reglage: /^\s*(\w+)\s+(.*)/,
    identifiant: /^password$/,
  },
  ".bundle/config": {
    separateur: /[\r\n]/,
    reglage: /^([^#]+?):\s(.*)/,
    identifiant:
      /^BUNDLE_(?!(?:BUILD|CREDENTIAL_STORE|LOCAL|MIRROR)__|GEM__(?:CI|GITHUB_USERNAME|LINTER|RUBOCOP|TEST)$).*(?:[^_]__[^_]|:\/\/)/,
  },
});

/** Renvoi à l'environnement : `${JETON}`, `${JETON?}`, ou `${JETON:-repli}`. */
const RENVOI = /\$\{(\w+)\??(?::?-([^{}]*))?\}/g;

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
 * Lit les affectations d'un fichier, ligne à ligne pour un dotenv. Une valeur
 * citée qui court sur plusieurs lignes n'est lue que jusqu'à la première :
 * l'en-tête d'une clé PEM y suffit.
 * @param {string} texte contenu du fichier
 * @param {RegExp} [separateur] ce qui sépare deux affectations
 * @param {RegExp} [motif] forme d'une affectation : nom, puis valeur
 * @returns {[string, string][]} couples nom, valeur
 */
function lireAffectations(texte, separateur = /\r?\n/, motif = AFFECTATION) {
  /** @type {[string, string][]} */
  const affectations = [];
  for (const ligne of texte.split(separateur)) {
    const [, variable, reste] = motif.exec(ligne) ?? [];
    if (variable === undefined) continue;
    const brute = reste.trim();
    const citee = /^(["'])(.*?)(?:\1|$)/.exec(brute)?.[2];
    affectations.push([variable.trim(), citee ?? brute.replace(/(?:^|\s)#.*$/, "").trim()]);
  }
  return affectations;
}

/**
 * Lit les réglages d'un fichier de registre. Un renvoi à l'environnement y est
 * réduit à son nom (`$JETON`), sauf repli porteur d'un chiffre : `:-jeton-absent`
 * est un mot laissé là, pas un jeton.
 * @param {string} nom nom du fichier, clé de REGISTRES
 * @param {string} texte contenu du fichier
 * @returns {[string, string][]} couples nom, valeur
 */
function lireRegistre(nom, texte) {
  const { separateur, reglage } = REGISTRES[nom];
  const litteral = texte.replace(RENVOI, (_, variable, repli = "") =>
    /\d/.test(repli) ? repli : `$${variable}`,
  );
  return lireAffectations(litteral, separateur, reglage).map(([cle, valeur]) => [
    cle,
    partieSecrete(valeur),
  ]);
}

/**
 * Isole le secret d'un identifiant de registre : le mot de passe de
 * « utilisateur:motdepasse », ou le jeton que GitHub et Gemfury placent à gauche.
 * @param {string} identifiant valeur lue
 * @returns {string} partie secrète ; une URL est rendue telle quelle
 */
function partieSecrete(identifiant) {
  if (identifiant.includes("://")) return identifiant;
  const [, gauche, droite] = /^([^:]*):?(.*)/.exec(identifiant);
  return droite === "" || droite === "x-oauth-basic" ? gauche : droite;
}

/**
 * Dit pourquoi une affectation ressemble à un secret.
 * @param {boolean} annonce vrai si le nom, à lui seul, annonce un secret
 * @param {string} valeur valeur lue
 * @param {boolean} partage vrai pour un modèle ou un fichier de test
 * @returns {string|null} précision à afficher (vide quand le nom suffit), ou `null`
 */
function precision(annonce, valeur, partage) {
  const motDePasse = motDePasseDansUrl(valeur);
  const secret = motDePasse ?? valeur;
  if (ANODINE.test(secret) || GABARIT.test(secret)) return null;
  if (looksLikeSecretValue(valeur)) return "forme d'un jeton connu";
  if (partage) return null;
  if (motDePasse !== null) return "URL avec mot de passe";
  return annonce ? "" : null;
}

/**
 * Variables d'un fichier `.env*` ou d'un fichier de registre qui ressemblent à
 * des secrets.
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
  const registre = REGISTRES[nom];
  const affectations = registre ? lireRegistre(nom, texte) : lireAffectations(texte);
  for (const [variable, valeur] of affectations) {
    // Une adresse de registre n'est un identifiant que par son mot de passe.
    const annonce = registre
      ? registre.identifiant.test(variable) && !valeur.includes("://")
      : secretNameHint(variable) !== null;
    let raison = precision(annonce, valeur, FICHIER_PARTAGE.test(nom));
    if (raison === null) continue;
    if (assumePublic.includes(variable)) {
      if (!Object.hasOwn(env, variable) || env[variable] === valeur) continue;
      raison = "autre valeur que celle assumée dans env:";
    }
    // Une adresse en guise de nom (Bundler l'admet) peut porter un mot de passe.
    const affiche = variable.replace(/:\/\/.*/, "://…");
    suspectes.add(raison === "" ? affiche : `${affiche} (${raison})`);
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
  const effaces = {};
  /** @type {Record<string, string[]>} */
  const suspects = {};
  const candidats = [...(await nomsFichiersEnv(appDir)), ...Object.keys(REGISTRES)];
  for (const nom of candidats.filter(estLivre)) {
    const texte = (await readOptionalFile(join(appDir, nom))) ?? "";
    const variables = variablesSuspectes(nom, texte, { env: manifest.env, assumePublic });
    if (variables.length === 0) continue;
    (EFFACES_DU_DISQUE.includes(nom) ? effaces : suspects)[nom] = variables;
  }
  /** @param {Record<string, string[]>} releve */
  const detail = (releve) =>
    Object.entries(releve)
      .map(([nom, variables]) => `${nom} : ${variables.join(", ")}`)
      .join(" ; ");

  if (Object.keys(effaces).length > 0) {
    findings.push(
      createFinding(
        ci ? SEVERITY.WARNING : SEVERITY.INFO,
        "jeton-registre-ecarte",
        `Identifiants de registre relevés — ${detail(effaces)}. Ces fichiers ne servent qu'à ` +
          "installer des paquets : la construction les efface du disque applicatif, que chaque " +
          "visiteur télécharge.",
        { files: effaces },
      ),
    );
  }

  const fichiers = Object.keys(suspects);
  if (fichiers.length > 0) {
    findings.push(
      createFinding(
        SEVERITY.BLOCKING,
        "fichier-env-secret",
        `Des valeurs ressemblent à des secrets — ${detail(suspects)}. L'arbre de l'application est ` +
          "recopié sur le disque applicatif, que le navigateur de chaque visiteur télécharge : " +
          "construire, ce serait les publier. Pour les écarter, dans railsbox.yml : " +
          `exclude: [${[...exclus, ...fichiers].join(", ")}]`,
        { files: suspects },
      ),
    );
  }
  return findings;
}
