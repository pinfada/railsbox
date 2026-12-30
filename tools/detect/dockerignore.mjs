// Le `.dockerignore` de l'application écarte-t-il ce fichier ?
//
// railsbox conserve celui que l'application fournit, et BuildKit l'applique
// par-dessus le filtrage du contexte. Un fichier qu'il écarte n'atteint donc
// jamais le disque applicatif : lui reprocher un secret refuserait à tort toute
// application Rails depuis 7.1, dont le fichier généré porte déjà `/.env*`.
//
// Ce n'est PAS un moteur complet. Les motifs relus sont ceux que l'on écrit
// (`*`, `**`, `!`), et tout le reste — classes de caractères, « ? »,
// échappements, « .. » — est tenu pour illisible. L'asymétrie est voulue :
// dans le doute, le fichier est réputé LIVRÉ. Un refus à tort se lève d'une
// ligne ; un secret publié ne se reprend pas.

/** Ce qu'un segment de motif peut porter sans que cette relecture l'interprète. */
const ILLISIBLE = /[?[\]\\]|^\.\.$|\*\*./;

/**
 * Compare un segment de chemin à un segment de motif portant des « * ».
 *
 * Recherche gauche à droite plutôt qu'expression rationnelle : le motif et le
 * nom viennent d'un dépôt tiers, et `*a*a*a*…` figerait un moteur à retour
 * arrière.
 * @param {string} motif segment de motif
 * @param {string} texte segment de chemin
 * @returns {boolean} vrai si le segment correspond
 */
function segmentCorrespond(motif, texte) {
  const [debut, ...suite] = motif.split("*");
  if (suite.length === 0) return motif === texte;
  const fin = suite.pop() ?? "";
  if (texte.length < debut.length + fin.length) return false;
  if (!texte.startsWith(debut) || !texte.endsWith(fin)) return false;
  const milieu = texte.slice(debut.length, texte.length - fin.length);
  let position = 0;
  for (const morceau of suite) {
    const trouve = milieu.indexOf(morceau, position);
    if (trouve === -1) return false;
    position = trouve + morceau.length;
  }
  return true;
}

/**
 * Compare un chemin à un motif, segment par segment. Un motif épuisé avant le
 * chemin désigne un dossier parent : Docker écarte alors ce qu'il contient.
 * @param {readonly string[]} motif segments du motif
 * @param {readonly string[]} chemin segments du chemin
 * @returns {boolean} vrai si le motif couvre le chemin
 */
function cheminCorrespond(motif, chemin) {
  if (motif.length === 0) return true;
  const [tete, ...suite] = motif;
  if (tete === "**") {
    return chemin.some((_, index) => cheminCorrespond(suite, chemin.slice(index)));
  }
  return (
    chemin.length > 0 &&
    segmentCorrespond(tete, chemin[0]) &&
    cheminCorrespond(suite, chemin.slice(1))
  );
}

/**
 * Dit si un `.dockerignore` écarte un chemin du contexte de construction. La
 * dernière règle qui correspond l'emporte, comme chez Docker.
 * @param {string|null|undefined} source contenu du fichier, ou `null` s'il manque
 * @param {string} chemin chemin relatif à la racine, séparateur `/`
 * @returns {boolean} vrai seulement si l'exclusion est certaine
 */
export function ecarteParDockerignore(source, chemin) {
  const segments = chemin.split("/");
  let ecarte = false;
  for (const ligne of (source ?? "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (ligne.startsWith("#")) continue;
    const regle = ligne.trim();
    const negation = regle.startsWith("!");
    const motif = (negation ? regle.slice(1) : regle)
      .trim()
      .split("/")
      .filter((segment) => segment !== "" && segment !== ".");
    if (motif.length === 0) continue;
    // Docker ne retire cette marque qu'en tête de fichier ; `trim()`, partout.
    const illisible = ligne.includes("\uFEFF") || motif.some((segment) => ILLISIBLE.test(segment));
    if (illisible ? negation : cheminCorrespond(motif, segments)) ecarte = !negation;
  }
  return ecarte;
}
