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
  isTransmissibleCookie,
  mergeBrowserCookies,
  parseDocumentCookie,
  parseSetCookie,
  pathMatches,
} from "./cookie-jar.js";

// Juste après un rechargement, le worker peut encore viser le pont de la page
// d'avant : la requête s'y perd, on la refait.
const ESSAIS = 5;
const DELAI_ESSAI_MS = 2_000;

/**
 * @typedef {{ path: string, cookie?: string | null, avecCookies?: boolean,
 *   bocal?: unknown }} Requete
 *   `avecCookies` manque sous un worker d'une version antérieure. On les joint alors :
 *   se tromper dans l'autre sens déconnecterait le visiteur de son application.
 * @typedef {{ status: number, headers: Array<[string, string]>, body: ArrayBuffer | null,
 *   oublier?: boolean }} Reponse `oublier` : le worker vide son bocal
 * @typedef {{ oublier: boolean, repondu: boolean, cookie?: string | null, bocal?: unknown }} Message
 *   requête de la page au worker, et ce qu'il y a joint : son en-tête `Cookie`, et
 *   son bocal s'il est à jour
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
  /** @type {number | null} */
  let horloge = null;
  const bocal = createCookieJar({ now: () => horloge ?? Date.now() });
  // Tant que la visite n'est pas privée : le dernier `Set-Cookie` de chaque cookie.
  /** @type {Map<string, { name: string, path: string, brut: string, chemin: string, recu: number }>} */
  const poses = new Map();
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
  /** @type {Map<string, Message>} */
  const messages = new Map();

  /** @returns {Promise<any[] | null>} la copie retirée du poste, s'il y en avait une */
  async function retirerDuPoste() {
    try {
      const cookies = await retirerCopie();
      // Tout script de l'origine a pu y écrire n'importe quoi.
      return Array.isArray(cookies) ? cookies.filter(isTransmissibleCookie) : null;
    } catch (error) {
      const raison = error instanceof Error ? error.message : String(error);
      journal(`[session] cookies de l'application non effacés (${raison})`);
      return null;
    }
  }

  /**
   * Fait passer une réponse de la page par le worker. Quand elle revient, il a
   * fini de traiter toutes celles d'avant.
   * @param {{ oublier: boolean, essais?: number }} options
   * @returns {Promise<Message>}
   */
  async function passerParLeWorker({ oublier, essais = ESSAIS }) {
    const chemin = `${prefixe}${crypto.randomUUID()}`;
    /** @type {Message} */
    const message = { oublier, repondu: false };
    messages.set(chemin, message);
    for (let essai = 0; essai < essais; essai += 1) {
      const signal = AbortSignal.timeout(DELAI_ESSAI_MS);
      message.repondu = await fetch(chemin, { cache: "no-store", signal }).then(
        (reponse) => reponse.status === 204,
        () => false,
      );
      if (message.repondu) break;
    }
    return message;
  }

  /**
   * Remplit le bocal de ce que le worker tenait.
   * @param {any[]} copie retirée du poste
   * @param {Message} message ce que le worker vient de joindre
   */
  function reprendre(copie, { repondu, bocal: exact, cookie: entete }) {
    if (repondu && Array.isArray(exact)) {
      bocal.load(exact);
      return;
    }
    // La copie retarde si le navigateur a refusé de l'écrire : on y rejoue ce que
    // cette page a vu passer. `Max-Age` se compte depuis la réponse.
    bocal.load(copie);
    for (const { brut, chemin, recu } of poses.values()) {
      horloge = recu;
      bocal.ingest([brut], chemin);
    }
    horloge = null;
    // Un worker d'une version antérieure ne montre que son en-tête, sans chemins ni
    // échéances : il dit ce qui n'a plus cours, pas de quoi reprendre le reste.
    const etat = bocal.snapshot();
    const joints = etat.filter(({ path }) => pathMatches(path, prefixe));
    const noms = new Set(joints.map(({ name }) => name));
    const duDocument = new Set(cookiesDuDocument().map(({ name }) => name));
    const tenus = parseDocumentCookie(entete).filter(
      ({ name }) => noms.has(name) || !duDocument.has(name),
    );
    // S'il n'a pas répondu à temps, son silence ne dit rien.
    if (!repondu && tenus.length === 0) return;
    const enCours = new Set(tenus.map(({ name, value }) => `${name}=${value}`));
    bocal.load(etat.filter((c) => !joints.includes(c) || enCours.has(`${c.name}=${c.value}`)));
  }

  /** Note de quoi faire oublier au worker chaque cookie qu'il peut tenir. */
  function noterEffacements(
    /** @type {any[]} */ copie,
    /** @type {string | null | undefined} */ entete,
  ) {
    /** @type {(name: string, path: string) => void} */
    const effacer = (name, path) => effacements.add(`${name}=; Path=${path}; Max-Age=0`);
    for (const { name, path } of [...copie, ...poses.values()]) effacer(name, path);
    // Un en-tête ne dit pas les chemins : tous ceux qui ont pu convenir.
    const chemins = [...prefixe].flatMap((c, i) =>
      c === "/" ? [prefixe.slice(0, i) || "/", prefixe.slice(0, i + 1)] : [],
    );
    for (const { name } of parseDocumentCookie(entete)) {
      for (const path of chemins) effacer(name, path);
    }
  }

  /**
   * Retire la copie du poste, y compris celle qu'une réponse déjà partie ferait
   * encore écrire, puis fait oublier ces cookies au worker.
   * @param {(copie: any[], message: Message) => void} [avantOubli]
   */
  function vider(avantOubli = () => {}) {
    file = file.then(async () => {
      // D'abord lui : tout juste redémarré, il relit sa copie avant qu'on la retire,
      // et finit d'écrire. Un seul essai, l'effacement n'attend pas davantage.
      const { repondu } = await passerParLeWorker({ oublier: false, essais: 1 });
      const copie = (await retirerDuPoste()) ?? [];
      const message = await passerParLeWorker({ oublier: false });
      if (!repondu) copie.push(...((await retirerDuPoste()) ?? []));
      noterEffacements(copie, message.cookie);
      avantOubli(copie, { ...message, repondu: repondu && message.repondu });
      await passerParLeWorker({ oublier: true });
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

  /**
   * @param {Requete} requete
   * @param {Reponse} reponse
   */
  function noter({ path, avecCookies = true }, { headers }) {
    if (!avecCookies) return;
    const chemin = sansRecherche(path);
    for (const brut of extractSetCookie(headers).setCookies) {
      const cookie = parseSetCookie(brut, { requestPath: chemin });
      if (!cookie || !isTransmissibleCookie(cookie)) continue;
      const { name } = cookie;
      poses.set(`${name} ${cookie.path}`, {
        name,
        path: cookie.path,
        brut,
        chemin,
        recu: Date.now(),
      });
    }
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
          vider((copie, message) => {
            reprendre(copie, message);
            resolve();
          });
        });
        return pret;
      }
      noterEffacements((await retirerDuPoste()) ?? [], null);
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
        message.cookie = requete.cookie;
        message.bocal = requete.bocal;
        if (!message.oublier) return { status: 204, headers: [], body: null };
        // Un worker d'une version antérieure ignore `oublier`, pas ces en-têtes.
        const headers = [...effacements].map(
          (v) => /** @type {[string, string]} */ (["set-cookie", v]),
        );
        return { status: 204, headers, body: null, oublier: true };
      }
      if (!actif) {
        const reponse = await servir(requete);
        // La session a pu se perdre pendant que l'application répondait.
        if (actif) return ranger(requete, reponse);
        noter(requete, reponse);
        return reponse;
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
