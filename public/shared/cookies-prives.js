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

import { createCookieJar, extractSetCookie, mergeBrowserCookies } from "./cookie-jar.js";

// Juste après un rechargement, le worker peut encore viser le pont de la page
// d'avant : la requête s'y perd, on la refait.
const ESSAIS = 5;
const DELAI_ESSAI_MS = 2_000;

/**
 * @typedef {{ path: string, cookie?: string | null, avecCookies?: boolean }} Requete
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
  // Requêtes de la page au worker, que la VM ne voit pas : chemin -> `Set-Cookie`.
  /** @type {Map<string, string[]>} */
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
   * @returns {Promise<void>}
   */
  async function passerParLeWorker(setCookies) {
    const chemin = `${prefixe}${crypto.randomUUID()}`;
    messages.set(chemin, setCookies);
    for (let essai = 0; essai < ESSAIS; essai += 1) {
      const signal = AbortSignal.timeout(DELAI_ESSAI_MS);
      const passee = await fetch(chemin, { cache: "no-store", signal }).then(
        (reponse) => reponse.status === 204,
        () => false,
      );
      if (passee) break;
    }
    messages.delete(chemin);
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
      reprendre((await retirerDuPoste()) ?? avant ?? []);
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
      if (requete.path.startsWith(prefixe)) {
        const setCookies = messages.get(requete.path) ?? [];
        return { status: 204, headers: setCookies.map((v) => ["set-cookie", v]), body: null };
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
