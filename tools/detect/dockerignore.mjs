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

import { lstatSync, readlinkSync } from "node:fs";
import { join, sep } from "node:path";

/** Plafond de BuildKit : au-delà, il n'applique plus aucune règle. */
const LIENS_MAX = 255;

/**
 * Chemins que BuildKit demande sans les trouver : il les prend pour des motifs.
 * Relevé avec de vrais builds, un par caractère ASCII et par place dans le nom.
 */
const INTROUVABLE = /[\\[]|^[!\s\u0085]|[\s\u0085]$/;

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

/** Ce que credentials-jetables.mjs retire ou réécrit avant que BuildKit ne lise. */
const REMPLACE_AVANT_LECTURE = /\.(?:key|yml\.enc)$/;

/**
 * Applique la cible d'un lien au dossier qui le contient. « / » est la racine du
 * contexte, et « .. » ne remonte pas plus haut.
 *
 * Remonter depuis un lien ou un fichier (`alias/../regles`) est tenu pour
 * illisible : BuildKit résout ce chemin deux fois, pour choisir les fichiers à
 * envoyer puis pour les lire, et n'arrive pas toujours au même endroit.
 * @param {string} racine racine du contexte
 * @param {readonly string[]} dossier segments du dossier, sans aucun lien
 * @param {string} cible cible du lien, séparateur `/`
 * @returns {string[]|null} segments du chemin désigné, ou `null` s'il est illisible
 */
function appliquerCible(racine, dossier, cible) {
  const chemin = cible.startsWith("/") ? [] : [...dossier];
  for (const segment of cible.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") {
      chemin.push(segment);
      continue;
    }
    for (let rang = 1; rang <= chemin.length; rang += 1) {
      const etat = lstatSync(join(racine, ...chemin.slice(0, rang)), { throwIfNoEntry: false });
      if (!etat) break; // absent : rien ne peut détourner la remontée
      if (!etat.isDirectory()) return null;
    }
    chemin.pop();
  }
  return chemin;
}

/**
 * Le fichier dont BuildKit applique les règles sous le nom `.dockerignore`.
 *
 * Quand c'est un lien symbolique, BuildKit le résout DANS le contexte, une copie
 * de l'application, et n'en sort jamais. Le système, lui, le suit jusqu'à un
 * fichier que BuildKit ne verra pas. Dans le doute, aucune règle ne s'applique.
 * @param {string} racine racine de l'application ou du contexte de construction
 * @param {(chemin: string) => boolean} [estExclu] ce que le contexte n'emporte pas
 * @returns {string|null} chemin relatif sans aucun lien, ou `null` si aucune règle ne s'applique
 */
export function cheminDuDockerignore(racine, estExclu = () => false) {
  /** @type {string[]|null} */
  let segments = [".dockerignore"];
  for (let liens = 0; segments !== null && liens <= LIENS_MAX; liens += 1) {
    const chemin = segments.join("/");
    if (INTROUVABLE.test(chemin) || REMPLACE_AVANT_LECTURE.test(chemin)) return null;
    let rang = 0;
    let etat;
    do {
      rang += 1;
      const atteint = segments.slice(0, rang);
      if (estExclu(atteint.join("/"))) return null;
      etat = lstatSync(join(racine, ...atteint), { throwIfNoEntry: false });
    } while (rang < segments.length && etat?.isDirectory());
    if (!etat?.isSymbolicLink()) {
      return rang === segments.length && etat?.isFile() ? chemin : null;
    }
    // `sep` : l'antislash ne sépare que sous Windows ; ailleurs, il fait partie du nom.
    const cible = readlinkSync(join(racine, ...segments.slice(0, rang))).replaceAll(sep, "/");
    const suite = segments.slice(rang);
    segments = appliquerCible(racine, segments.slice(0, rang - 1), cible)?.concat(suite) ?? null;
  }
  return null;
}
