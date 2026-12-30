// Les cookies de l'application pendant une visite PRIVÉE : tenus par la page.
//
// D'ordinaire le Service Worker les tient, et en garde une copie sur le poste
// parce que le navigateur le tue sans prévenir. Cette copie survivrait à la
// session d'une distribution privée. La consigne « n'écris rien » ne suffirait
// pas : un worker d'une version antérieure, qui l'ignore, peut piloter la page
// longtemps après la mise à jour du site.
//
// Toutes les réponses de la VM passent par la page avant d'atteindre le worker.
// Elle en retire donc les `Set-Cookie` et les range ici, puis pose elle-même
// l'en-tête `Cookie` des requêtes. Aucun worker n'a plus rien à écrire, quelle
// que soit sa version, et ce bocal meurt avec la page.

import {
  createCookieJar,
  extractSetCookie,
  mergeBrowserCookies,
  pathMatches,
  parseDocumentCookie,
} from "./cookie-jar.js";

// Juste après un rechargement, le worker peut encore viser le pont de la page
// d'avant : la requête s'y perd, on la refait.
const ESSAIS = 5;
const DELAI_ESSAI_MS = 2_000;

/**
 * @typedef {{ path: string, cookie?: string | null, avecCookies?: boolean }} Requete
 *   `avecCookies` manque sous un worker d'une version antérieure. On les joint alors :
 *   se tromper dans l'autre sens déconnecterait le visiteur de son application.
 * @typedef {{ status: number, headers: Array<[string, string]>, body: ArrayBuffer | null }} Reponse
 */

/**
 * @param {object} options
 * @param {string} options.racine racine de publication
 * @param {() => Promise<unknown>} options.retirerCopie efface la copie du poste, et la rend
 * @param {() => Array<{ name: string, value: string, path: string }>} options.cookiesDuDocument
 *   ceux que l'application pose en JavaScript et que la sandbox a déclarés
 * @param {(ligne: string) => void} options.journal
 */
export function creerCookiesPrives({ racine, retirerCopie, cookiesDuDocument, journal }) {
  const bocal = createCookieJar();
  const prefixe = `${racine}app/.railsbox/`;
  let actif = false;
  /** Le bocal est complet : rien ne part ni n'est rangé avant. */
  let pret = Promise.resolve();
  /** Un vidage à la fois. */
  let file = Promise.resolve();
  // Ce que le worker peut encore tenir en mémoire, sous forme d'effacements.
  /** @type {Set<string>} */
  const effacements = new Set();
  // Requêtes de la page au worker, que la VM ne voit pas. Gardées : un essai
  // abandonné peut arriver bien après.
  /** @type {Map<string, { setCookies: string[], cookie?: string | null }>} */
  const messages = new Map();

  /** @returns {Promise<any[] | null>} la copie retirée du poste, s'il y en avait une */
  async function retirerDuPoste() {
    try {
      const cookies = await retirerCopie();
      if (!Array.isArray(cookies)) return null;
      for (const { name, path } of cookies) effacements.add(`${name}=; Path=${path}; Max-Age=0`);
      return cookies;
    } catch (error) {
      const raison = error instanceof Error ? error.message : String(error);
      journal(`[session] cookies de l'application non effacés (${raison})`);
      return null;
    }
  }

  /**
   * Fait passer une réponse de la page par le worker. Quand elle revient, il a
   * fini de traiter toutes celles d'avant.
   * @param {string[]} setCookies
   * @returns {Promise<string | null | undefined>} l'en-tête `Cookie` qu'il y a joint ;
   *   `undefined` s'il n'a pas répondu
   */
  async function passerParLeWorker(setCookies) {
    const chemin = `${prefixe}${crypto.randomUUID()}`;
    /** @type {{ setCookies: string[], cookie?: string | null }} */
    const message = { setCookies };
    messages.set(chemin, message);
    for (let essai = 0; essai < ESSAIS; essai += 1) {
      const signal = AbortSignal.timeout(DELAI_ESSAI_MS);
      const passee = await fetch(chemin, { cache: "no-store", signal }).then(
        (reponse) => reponse.status === 204,
        () => false,
      );
      if (passee) break;
    }
    return message.cookie;
  }

  /**
   * Les cookies du worker, au complet. Sa copie sur le poste a leurs chemins et
   * leurs échéances, mais elle manque ou retarde si le navigateur a refusé de
   * l'écrire : l'en-tête qu'il vient d'envoyer fait foi.
   * @param {any[]} copie
   * @param {string | null | undefined} entete
   * @returns {any[]}
   */
  function completer(copie, entete) {
    /** @param {any} cookie */
    const joint = ({ path }) => pathMatches(path, prefixe);
    const connus = new Set(copie.filter(joint).map(({ name }) => name));
    // Le worker joint aussi à son en-tête les cookies du document : pas les siens.
    const duDocument = new Set(cookiesDuDocument().map(({ name }) => name));
    const tenus = parseDocumentCookie(entete).filter(
      ({ name }) => connus.has(name) || !duDocument.has(name),
    );
    // Un worker tout juste redémarré n'a encore rien relu : la copie seule compte.
    if (tenus.length === 0) return copie;
    const complets = copie.filter((cookie) => !joint(cookie));
    for (const { name, value } of tenus) {
      const memeNom = copie.filter((cookie) => joint(cookie) && cookie.name === name);
      const ecrit = memeNom.find((cookie) => cookie.value === value) ?? memeNom[0];
      complets.push({ path: "/", expiresAt: null, ...ecrit, name, value });
      if (!ecrit) effacements.add(`${name}=; Path=/; Max-Age=0`);
    }
    return complets;
  }

  /**
   * Retire la copie du poste, y compris celle qu'une réponse déjà partie ferait
   * encore écrire, puis fait oublier ces cookies au worker.
   * @param {(cookies: any[]) => void} [reprendre] reçoit le dernier état retiré
   */
  function vider(reprendre = () => {}) {
    file = file.then(async () => {
      const avant = await retirerDuPoste();
      await passerParLeWorker([]);
      const entete = await passerParLeWorker([]);
      reprendre(completer((await retirerDuPoste()) ?? avant ?? [], entete));
      if (effacements.size > 0) await passerParLeWorker([...effacements]);
    });
  }

  /**
   * @param {Requete} requete
   * @param {Reponse} reponse
   * @returns {Promise<Reponse>} la réponse, sans aucun cookie
   */
  async function ranger({ path, avecCookies = true }, reponse) {
    const { setCookies, headers } = extractSetCookie(reponse.headers);
    await pret;
    if (avecCookies) bocal.ingest(setCookies, sansRecherche(path));
    return { ...reponse, headers };
  }

  return {
    /**
     * La distribution est privée : plus aucun cookie ne va au worker ni au poste.
     * @param {{ enCours: boolean }} visite `enCours` : l'application tourne déjà,
     *   ses cookies sont repris. Sinon rien ne dit que ce compte est celui d'avant.
     * @returns {Promise<void>} résolue quand la copie du poste est effacée
     */
    async retenir({ enCours }) {
      if (actif) return;
      actif = true;
      if (enCours) {
        pret = new Promise((resolve) => {
          vider((cookies) => {
            bocal.load(cookies);
            resolve();
          });
        });
        return pret;
      }
      await retirerDuPoste();
    },

    /** À appeler quand le worker reçoit un pont : il peut tenir d'anciens cookies. */
    pontEnvoye() {
      if (actif) vider();
    },

    /**
     * @param {Requete} requete reçue du worker
     * @param {(requete: Requete) => Promise<Reponse>} servir la donne à la VM
     * @returns {Promise<Reponse>} ce que le worker peut voir
     */
    async relayer(requete, servir) {
      const message = messages.get(requete.path);
      if (message) {
        message.cookie = requete.cookie ?? null;
        return {
          status: 204,
          headers: message.setCookies.map((v) => ["set-cookie", v]),
          body: null,
        };
      }
      if (!actif) {
        const reponse = await servir(requete);
        // La session a pu se perdre pendant que l'application répondait.
        return actif ? ranger(requete, reponse) : reponse;
      }
      await pret;
      const chemin = sansRecherche(requete.path);
      const cookie =
        requete.avecCookies === false
          ? null
          : mergeBrowserCookies(bocal.headerFor(chemin), cookiesDuDocument(), chemin);
      return ranger(requete, await servir({ ...requete, cookie }));
    },
  };
}

/** @param {string} path */
function sansRecherche(path) {
  return path.split("?", 1)[0];
}
