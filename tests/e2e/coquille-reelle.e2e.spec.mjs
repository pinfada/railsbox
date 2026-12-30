// Ce que la VRAIE coquille laisse à la portée de l'application et ce qu'elle
// garde des valeurs du visiteur. Voir coquille-reelle.mjs : seul l'émulateur
// est factice.
import { expect, test } from "@playwright/test";

import { refusDeSession } from "../../tools/simuler-session.mjs";
import { exposerVm } from "../bridage/exposer-vm.mjs";
import { attendreApplication, servirCoquilleReelle } from "./coquille-reelle.mjs";

const VARIABLE = "STRIPE_SECRET_KEY";
const VALEUR = "sk_test_saisie_par_le_visiteur";

test.describe("L'objet VM, vu depuis l'application", () => {
  // `sandbox.localhost` désigne cette machine sans figurer parmi les adresses
  // locales de la coquille : le navigateur y accepte un Service Worker comme sur
  // une sandbox publiée, sans certificat.
  const PUBLIEE = "sandbox.localhost";

  /**
   * @param {import("@playwright/test").Page} page
   * @param {string} hote
   * @returns {Promise<string>} type de `parent.__vm`, lu dans l'application
   */
  async function objetVm(page, hote) {
    await servirCoquilleReelle(page.context());
    const { port } = new URL(String(test.info().project.use.baseURL));
    await page.goto(`http://${hote}:${port}/`);
    await attendreApplication(page);
    return page
      .frameLocator("#app-frame")
      .locator("h1")
      .evaluate(() => typeof (/** @type {any} */ (globalThis).parent.__vm));
  }

  test("est absent d'une sandbox publiée", async ({ page }) => {
    expect(await objetVm(page, PUBLIEE)).toBe("undefined");
  });

  test("reste disponible en local, pour DevTools", async ({ page }) => {
    expect(await objetVm(page, "localhost")).toBe("object");
  });

  test("est rendu à la mesure sous bridage, dans son propre navigateur", async ({ page }) => {
    // `npm run test:bridage` vise la démonstration publiée et ne tourne pas en
    // CI : sans ce test, elle perdrait ses sondes sans que personne le voie.
    await exposerVm(page.context());
    expect(await objetVm(page, PUBLIEE)).toBe("object");
  });
});

/**
 * Fait ouvrir DEUX tours au worker pour une seule demande, comme au démarrage
 * d'une page chargée : la coquille demande le canal à l'ouverture, puis en
 * déclarant ses artefacts. Le worker n'accepte que la première réponse.
 * @param {boolean} enRetard le second tour n'arrive qu'une fois le canal en service
 */
function doublerLeTour(enRetard) {
  const vue = /** @type {any} */ (globalThis);
  const { ServiceWorker, MessagePort, EventTarget, navigator } = vue;
  const demander = ServiceWorker.prototype.postMessage;
  ServiceWorker.prototype.postMessage = function (message, transfert) {
    demander.call(this, message, transfert);
    if (message.type === "coquille-canal-demande") demander.call(this, message, transfert);
  };
  if (!enRetard) return;

  let livrerLeSecond = () => {};
  const commander = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, transfert) {
    commander.call(this, message, transfert);
    if (message.type === "artifact-config") livrerLeSecond();
  };
  const ecouter = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, recevoir, options) {
    let tours = 0;
    const retenir = (evenement) => {
      const second = evenement.data?.type === "coquille-canal-request" && ++tours === 2;
      if (second) livrerLeSecond = () => recevoir(evenement);
      else recevoir(evenement);
    };
    const canal = type === "message" && this === navigator.serviceWorker;
    return ecouter.call(this, type, canal ? retenir : recevoir, options);
  };
}

test.describe("Deux tours de canal au démarrage", () => {
  for (const [cas, enRetard] of /** @type {const} */ ([
    ["ouverts ensemble", false],
    ["dont le second arrive en retard", true],
  ])) {
    test(`${cas} : l'application s'affiche quand même`, async ({ page }) => {
      await servirCoquilleReelle(page.context());
      await page.addInitScript(doublerLeTour, enRetard);
      await page.goto("/");
      await attendreApplication(page);
    });
  }
});

/**
 * Tout ce que le navigateur garde de cette origine, tel quel.
 * @param {import("@playwright/test").Page} page
 * @returns {Promise<{ local: string, instantanes: string[] }>}
 */
function conserve(page) {
  return page.evaluate(async () => {
    const vue = /** @type {any} */ (globalThis);
    const instantanes = await new Promise((resoudre, rejeter) => {
      const ouverture = vue.indexedDB.open("rib-v86-snapshots", 1);
      ouverture.onerror = () => rejeter(ouverture.error);
      ouverture.onsuccess = () => {
        const lecture = ouverture.result.transaction("states").objectStore("states").getAll();
        lecture.onsuccess = () => {
          ouverture.result.close();
          const etats = lecture.result.filter((valeur) => valeur instanceof vue.ArrayBuffer);
          resoudre(etats.map((etat) => new TextDecoder().decode(etat)));
        };
      };
    });
    return { local: JSON.stringify({ ...vue.localStorage }), instantanes };
  });
}

/**
 * Démarre une application à qui il manque une variable et saisit celle-ci.
 * @param {import("@playwright/test").Page} page
 * @param {{ headers?: Record<string, string> }} [reponse] ce qu'annonce l'hébergeur
 * @param {string} [cookiePose] cookie que l'application pose au visiteur
 */
async function saisirLaValeur(page, reponse, cookiePose) {
  await servirCoquilleReelle(page.context(), { variableRequise: VARIABLE, reponse, cookiePose });
  await page.goto("/");
  await remplir(page, VALEUR);
}

/**
 * Le tiroir s'ouvre seul : la variable manquante bloque le démarrage.
 * @param {import("@playwright/test").Page} page
 * @param {string} valeur
 */
async function remplir(page, valeur) {
  await page.getByLabel(`Valeur de ${VARIABLE}`).fill(valeur);
  await page.keyboard.press("Tab");
}

const caseConserver = (page) => page.getByLabel("Conserver les valeurs sur ce navigateur");
const appliquer = (page) => page.getByRole("button", { name: "Appliquer et redémarrer" }).click();
const journal = (page) => page.locator("#boot-log");

test.describe("« Session seulement »", () => {
  test("décochée avant d'appliquer : la valeur n'entre dans aucun stockage", async ({ page }) => {
    await saisirLaValeur(page);
    await caseConserver(page).uncheck();
    await appliquer(page);
    await expect(journal(page)).toContainText(/instantané (sauvegardé|non conservé)/);

    const { local, instantanes } = await conserve(page);
    expect(local).not.toContain(VALEUR);
    expect(instantanes.join()).not.toContain(VALEUR);
  });

  test("décochée après coup : l'instantané qui contient la valeur est effacé", async ({ page }) => {
    await saisirLaValeur(page);
    await appliquer(page);
    await expect(journal(page)).toContainText("instantané sauvegardé");
    // Témoin : cochée, la valeur est bien gardée, et la lecture sait la voir.
    const avant = await conserve(page);
    expect(avant.local).toContain(VALEUR);
    expect(avant.instantanes.join()).toContain(VALEUR);

    await caseConserver(page).uncheck();
    await expect(page.locator(".env-etat")).toContainText("rien ne sera conservé");
    const apres = await conserve(page);
    expect(apres.local).not.toContain(VALEUR);
    expect(apres.instantanes.join()).not.toContain(VALEUR);

    // Et la visite suivante repart réellement sans elle.
    await page.reload();
    await expect(page.getByLabel(`Valeur de ${VARIABLE}`)).toHaveValue("");
  });

  test("décochée PENDANT l'écriture : l'instantané ne reste pas", async ({ page }) => {
    // Sauver l'état d'une vraie VM prend des secondes : la case peut être
    // décochée après le départ de l'écriture, donc avant qu'il y ait quoi que
    // ce soit à effacer.
    await saisirLaValeur(page);
    await page.evaluate(() => {
      const vue = /** @type {any} */ (globalThis);
      vue.__instantaneRetenu = new Promise((resoudre) => (vue.__relacher = resoudre));
    });
    await appliquer(page);
    await expect(journal(page)).toContainText("Sauvegarde de l'instantané");
    await caseConserver(page).uncheck();
    await expect(page.locator(".env-etat")).toContainText("rien ne sera conservé");
    await page.evaluate(() => /** @type {any} */ (globalThis).__relacher());
    await expect(journal(page)).toContainText(/instantané (sauvegardé|non conservé)/);
    expect((await conserve(page)).instantanes.join()).not.toContain(VALEUR);
  });

  test("décochée sans rien avoir saisi : l'instantané est gardé", async ({ page, context }) => {
    // Le refaire coûte un boot à froid, plusieurs minutes : on ne l'efface que
    // s'il porte des valeurs.
    await servirCoquilleReelle(context);
    await page.goto("/");
    await attendreApplication(page);
    await expect(journal(page)).toContainText("instantané sauvegardé");
    await page.evaluate(() => {
      const vue = /** @type {any} */ (globalThis);
      vue.document.querySelector(".env-conserver").click();
    });
    await expect(page.locator(".env-etat")).toContainText("rien ne sera conservé");
    await page.reload();
    await expect(journal(page)).toContainText("instantané local trouvé");
  });
});

test.describe("Une distribution privée ne laisse aucun instantané sur le poste", () => {
  /** Ce qu'annonce un hébergeur qui sert un fichier au titulaire d'une session. */
  const PRIVEE = { "cache-control": "private, no-store", vary: "Cookie" };
  /** Ce qu'annonce GitHub Pages. */
  const PAGES = { "cache-control": "max-age=600", vary: "Accept-Encoding" };
  /** La coquille a renoncé à démarrer : le contrôle d'accès est déjà passé. */
  const introuvable = /v86-config\.json introuvable/;

  /**
   * Une visite publique, qui laisse une copie : l'état d'un navigateur avant la
   * mise à jour, ou avant que l'hébergeur n'exige une session.
   * @param {import("@playwright/test").Page} page
   */
  async function laisserUneCopie(page) {
    await servirCoquilleReelle(page.context(), { reponse: { headers: PAGES } });
    await page.goto("/");
    await expect(journal(page)).toContainText("instantané sauvegardé");
    expect((await conserve(page)).instantanes).toHaveLength(1);
  }

  test("la mémoire de la VM n'y est jamais écrite", async ({ page }) => {
    await saisirLaValeur(page, { headers: PRIVEE });
    await appliquer(page);
    await expect(journal(page)).toContainText(/[Ii]nstantané (non )?(sauvegardé|conservé)/);
    expect((await conserve(page)).instantanes).toEqual([]);
  });

  test("l'instantané publié est restauré sans y être copié", async ({ page, context }) => {
    let telechargements = 0;
    await servirCoquilleReelle(context, {
      configPubliee: { state: "disks/coquille-reelle-state.bin" },
      reponse: { headers: PRIVEE },
    });
    await context.route("**/disks/coquille-reelle-state*", (route) => {
      if (route.request().url().endsWith(".json")) return route.fulfill({ status: 404 });
      telechargements += 1;
      return route.fulfill({ headers: PRIVEE, body: '{"env":{}}' });
    });
    for (const visite of [1, 2]) {
      await page.goto("/");
      await attendreApplication(page);
      await expect(journal(page)).toContainText("restauration depuis l'instantané pré-calculé");
      expect((await conserve(page)).instantanes, `visite ${visite}`).toEqual([]);
      expect(telechargements, "chaque visite repasse par l'hébergeur").toBe(visite);
    }
  });

  test("la copie d'une visite antérieure n'est ni restaurée ni gardée", async ({ page }) => {
    // Rien ne dit que la session d'aujourd'hui est celle qui l'a laissée.
    await laisserUneCopie(page);
    await servirCoquilleReelle(page.context(), { reponse: { headers: PRIVEE } });
    await page.reload();
    await attendreApplication(page);
    await expect(journal(page)).toContainText("instantané non conservé");
    await expect(journal(page)).not.toContainText("instantané local trouvé");
    expect((await conserve(page)).instantanes).toEqual([]);
  });

  for (const [cas, reponse] of /** @type {const} */ ([
    ["expirée", { status: 401, headers: refusDeSession().headers }],
    ["révoquée", { status: 403, headers: PRIVEE }],
  ])) {
    test(`session ${cas} : la copie est effacée`, async ({ page }) => {
      await laisserUneCopie(page);
      await servirCoquilleReelle(page.context(), { reponse });
      await page.reload();
      await expect(journal(page)).toContainText(introuvable);
      expect((await conserve(page)).instantanes).toEqual([]);
    });
  }

  /**
   * L'hébergeur refuse une lecture de disque, sans avoir rien annoncé en servant
   * la configuration.
   * @param {import("@playwright/test").Page} page
   */
  async function perdreLaSession(page) {
    const morceau = "disks/coquille-reelle-0-4096.ext2.zst";
    await page
      .context()
      .route(`**/${morceau}`, (route) => route.fulfill({ ...refusDeSession(), body: "" }));
    await page.evaluate((cible) => {
      void fetch(cible).catch(() => {});
    }, morceau);
    await expect(journal(page)).toContainText("Session expirée");
  }

  test("une session perdue EN COURS de visite efface la copie", async ({ page }) => {
    await laisserUneCopie(page);
    await perdreLaSession(page);
    await expect.poll(async () => (await conserve(page)).instantanes).toEqual([]);
  });

  test("une session perdue PENDANT l'écriture ne laisse rien non plus", async ({ page }) => {
    await page.addInitScript(() => {
      const vue = /** @type {any} */ (globalThis);
      vue.__instantaneRetenu = new Promise((resoudre) => (vue.__relacher = resoudre));
    });
    await servirCoquilleReelle(page.context(), { reponse: { headers: PAGES } });
    await page.goto("/");
    await expect(journal(page)).toContainText("Sauvegarde de l'instantané");
    await perdreLaSession(page);
    // L'effacement est passé ; l'écriture, elle, n'est pas encore partie.
    await expect.poll(async () => (await conserve(page)).instantanes).toEqual([]);
    await page.evaluate(() => /** @type {any} */ (globalThis).__relacher());
    await expect(journal(page)).toContainText(/[Ii]nstantané (sauvegardé|non sauvegardé)/);
    expect((await conserve(page)).instantanes).toEqual([]);
  });

  for (const [cas, retour] of /** @type {const} */ ([
    ["resté sur l'ancienne réponse", null],
    ["même après un retour en public", "ordinaire"],
    ["même après un démarrage à froid demandé", "fresh"],
  ])) {
    test(`un autre onglet ne réécrit rien, ${cas}`, async ({ page, context }) => {
      // L'onglet évincé se recharge ; tant que le réseau n'a pas répondu, son
      // document vit encore et sa capture peut aboutir APRÈS l'effacement.
      await page.addInitScript(() => {
        const vue = /** @type {any} */ (globalThis);
        const signal = new vue.BroadcastChannel("capture");
        const transaction = vue.IDBDatabase.prototype.transaction;
        vue.__instantaneRetenu = new Promise((resoudre) => {
          signal.onmessage = () => {
            vue.IDBDatabase.prototype.transaction = function (...args) {
              const ecriture = transaction.apply(this, args);
              ecriture.addEventListener("complete", () => signal.postMessage("terminee"));
              return ecriture;
            };
            resoudre(null);
          };
        });
      });
      await servirCoquilleReelle(context, { reponse: { headers: PAGES } });
      await page.goto("/");
      await expect(journal(page)).toContainText("Sauvegarde de l'instantané");
      await page.evaluate(() => {
        /** @type {any} */ (globalThis).__vm._emulator.memoire.env.ancienne = "capture périmée";
      });

      await servirCoquilleReelle(context, { reponse: { headers: PRIVEE } });
      const suivant = await context.newPage();
      await suivant.goto("/");
      const accueil = suivant.url();
      const rechargement = new Promise((resoudre) => context.route(accueil, resoudre));
      await suivant.getByRole("button", { name: "Reprendre la sandbox dans cet onglet" }).click();
      await rechargement;
      await attendreApplication(suivant);
      await expect(journal(suivant)).toContainText("instantané non conservé");
      await context.unroute(accueil);

      if (retour) {
        await servirCoquilleReelle(context, { reponse: { headers: PAGES } });
        await suivant.goto(retour === "fresh" ? "/?fresh=1" : "/");
        await expect(journal(suivant)).toContainText("instantané sauvegardé");
      }
      await suivant.evaluate(
        () =>
          new Promise((resoudre) => {
            const signal = new /** @type {any} */ (globalThis).BroadcastChannel("capture");
            signal.onmessage = resoudre;
            signal.postMessage("relacher");
          }),
      );
      const { instantanes } = await conserve(suivant);
      expect(instantanes).toHaveLength(retour ? 1 : 0);
      expect(instantanes.join()).not.toContain("capture périmée");
    });
  }

  test("une copie dont la lecture est déjà partie n'est pas restaurée", async ({ page }) => {
    // Avec une valeur saisie : sa clé est lue la première, donc avant l'effacement.
    await saisirLaValeur(page, { headers: PAGES });
    await appliquer(page);
    await expect(journal(page)).toContainText("instantané sauvegardé");
    await page.addInitScript(() => {
      const vue = /** @type {any} */ (globalThis);
      if (vue !== vue.top) return;
      // Occupe le magasin : la lecture de la coquille attend derrière.
      const ouverture = vue.indexedDB.open("rib-v86-snapshots", 1);
      ouverture.onsuccess = () => {
        const magasin = ouverture.result.transaction("states", "readwrite").objectStore("states");
        const retenir = () => {
          if (!vue.__liberer) magasin.get("rien").onsuccess = retenir;
        };
        retenir();
      };
      const transaction = vue.IDBDatabase.prototype.transaction;
      vue.IDBDatabase.prototype.transaction = function (...args) {
        if (this.name === "rib-v86-snapshots" && args.length === 1) vue.__lectureEnFile = true;
        return transaction.apply(this, args);
      };
    });
    await page.reload();
    await page.waitForFunction(() => /** @type {any} */ (globalThis).__lectureEnFile);
    await perdreLaSession(page);
    await page.evaluate(() => {
      /** @type {any} */ (globalThis).__liberer = true;
    });
    await expect(journal(page)).toContainText(/instantané local trouvé|aucun instantané/);
    await expect(journal(page)).not.toContainText("instantané local trouvé");
  });

  test("après un passage en privé, une sandbox redevenue publique garde sa copie", async ({
    page,
  }) => {
    await servirCoquilleReelle(page.context(), { reponse: { headers: PRIVEE } });
    await page.goto("/");
    await expect(journal(page)).toContainText("instantané non conservé");
    await laisserUneCopie(page);
  });

  test("une copie impossible à effacer n'est pas relue pour autant", async ({ page }) => {
    await laisserUneCopie(page);
    await page.addInitScript(() => {
      /** @type {any} */ (globalThis).IDBObjectStore.prototype.clear = () => {
        throw new Error("effacement refusé");
      };
    });
    await servirCoquilleReelle(page.context(), { reponse: { headers: PRIVEE } });
    await page.reload();
    await attendreApplication(page);
    await expect(journal(page)).toContainText("instantané local non effacé (effacement refusé)");
    await expect(journal(page)).not.toContainText("instantané local trouvé");
  });

  test("témoin : une panne d'hébergeur public ne coûte pas sa copie au visiteur", async ({
    page,
  }) => {
    await laisserUneCopie(page);
    // Les pages d'erreur des CDN se disent volontiers « private, no-store ».
    await servirCoquilleReelle(page.context(), { reponse: { status: 503, headers: PRIVEE } });
    await page.reload();
    await expect(journal(page)).toContainText(introuvable);
    await servirCoquilleReelle(page.context(), { reponse: { headers: PAGES } });
    await page.reload();
    await expect(journal(page)).toContainText("instantané local trouvé");
  });
});

test.describe("Une distribution privée ne garde ni les valeurs saisies ni les cookies", () => {
  const PRIVEE = { "cache-control": "private, no-store", vary: "Cookie" };
  const PAGES = { "cache-control": "max-age=600", vary: "Accept-Encoding" };
  const COOKIE = "_demo_session=session-du-premier-compte";
  const introuvable = /v86-config\.json introuvable/;

  /**
   * Ce que le navigateur garde du visiteur : valeurs saisies et bocal à cookies.
   * @param {import("@playwright/test").Page} page
   * @returns {Promise<{ valeurs: boolean, cookies: boolean }>}
   */
  async function garde(page) {
    const { local } = await conserve(page);
    const bocal = await page.evaluate(
      () =>
        new Promise((resoudre, rejeter) => {
          const ouverture = /** @type {any} */ (globalThis).indexedDB.open("railsbox-cookies", 1);
          ouverture.onupgradeneeded = () => ouverture.result.createObjectStore("jars");
          ouverture.onerror = () => rejeter(ouverture.error);
          ouverture.onsuccess = () => {
            const lecture = ouverture.result.transaction("jars").objectStore("jars").getAll();
            lecture.onsuccess = () => {
              ouverture.result.close();
              resoudre(JSON.stringify(lecture.result));
            };
          };
        }),
    );
    return { valeurs: local.includes(VALEUR), cookies: bocal.includes("premier-compte") };
  }

  /**
   * Une visite entière : une valeur saisie et appliquée, un cookie de session reçu.
   * @param {import("@playwright/test").Page} page
   * @param {Record<string, string>} headers ce qu'annonce l'hébergeur
   */
  async function visiter(page, headers) {
    await saisirLaValeur(page, { headers }, COOKIE);
    await appliquer(page);
    await attendreApplication(page);
    await expect(journal(page)).toContainText(/nstantané (non )?(sauvegardé|conservé)/);
    expect(await cookieEnvoye(page), "témoin : le proxy tient la session").toBe(COOKIE);
  }

  /**
   * L'en-tête `Cookie` que l'application reçoit à la requête suivante.
   * @param {import("@playwright/test").Page} page
   * @returns {Promise<string | null>}
   */
  function cookieEnvoye(page) {
    return page.evaluate(async () => {
      const vue = /** @type {any} */ (globalThis);
      await vue.fetch("/app/suite");
      return vue.__cookiesRecus.at(-1);
    });
  }

  const RIEN = { valeurs: false, cookies: false };
  const TOUT = { valeurs: true, cookies: true };

  /**
   * Recharge la page chez un hébergeur qui répond désormais ceci, et démarre
   * l'application avec une autre valeur.
   * @param {import("@playwright/test").Page} page
   * @param {Record<string, string>} headers
   */
  async function revenir(page, headers) {
    await servirCoquilleReelle(page.context(), {
      variableRequise: VARIABLE,
      reponse: { headers },
    });
    await page.reload();
    await expect(page.getByLabel(`Valeur de ${VARIABLE}`)).toHaveValue("");
    await remplir(page, "autre-valeur");
    await appliquer(page);
    await attendreApplication(page);
  }

  /**
   * Le navigateur tue le worker dès qu'il est inactif : on le fait à sa place.
   * @param {import("@playwright/test").Page} page
   */
  async function arreterLeWorker(page) {
    const client = await page.context().newCDPSession(page);
    await client.send("ServiceWorker.enable");
    await client.send("ServiceWorker.stopAllWorkers");
    await client.detach();
  }

  /**
   * L'hébergeur refuse une lecture de disque, sans avoir rien annoncé avant.
   * @param {import("@playwright/test").Page} page
   */
  async function perdreLaSession(page) {
    const morceau = "disks/coquille-reelle-0-4096.ext2.zst";
    await page
      .context()
      .route(`**/${morceau}`, (route) => route.fulfill({ ...refusDeSession(), body: "" }));
    await page.evaluate((cible) => {
      void fetch(cible).catch(() => {});
    }, morceau);
    await expect(journal(page)).toContainText("Session expirée");
  }

  for (const [cas, reponse] of /** @type {const} */ ([
    ["expirée", { status: 401, headers: refusDeSession().headers }],
    ["révoquée", { status: 403, headers: PRIVEE }],
  ])) {
    test(`session ${cas} : tout est effacé, le compte suivant n'en reçoit rien`, async ({
      page,
    }) => {
      await visiter(page, PAGES);
      expect(await garde(page), "témoin").toEqual(TOUT);
      await servirCoquilleReelle(page.context(), { reponse });
      await page.reload();
      await expect(journal(page)).toContainText(introuvable);
      await expect.poll(() => garde(page)).toEqual(RIEN);

      await revenir(page, PRIVEE);
      expect(await cookieEnvoye(page)).toBeNull();
    });
  }

  test("rien n'est écrit pendant la session, et la case est verrouillée", async ({ page }) => {
    await saisirLaValeur(page, { headers: PRIVEE }, COOKIE);
    await expect(caseConserver(page)).not.toBeChecked();
    await expect(caseConserver(page)).toBeDisabled();
    await expect(page.getByText("les valeurs disparaissent avec cette page")).toBeVisible();
    // Même déverrouillée à la main, elle n'écrit rien.
    await caseConserver(page).evaluate((element) => {
      const saisie = /** @type {any} */ (element);
      saisie.disabled = false;
      saisie.click();
    });
    await appliquer(page);
    await attendreApplication(page);
    expect(await cookieEnvoye(page), "témoin : le proxy tient la session").toBe(COOKIE);
    expect(await garde(page)).toEqual(RIEN);
  });

  test("le worker arrêté en pleine visite retrouve la session Rails", async ({ page }) => {
    // Sans copie sur le poste, elle ne tient plus qu'à la page : la perdre ici
    // ferait répondre 422 au premier formulaire envoyé après une pause.
    await visiter(page, PRIVEE);
    await arreterLeWorker(page);
    expect(await cookieEnvoye(page)).toBe(COOKIE);
    expect(await garde(page)).toEqual(RIEN);
  });

  test("la visite suivante ne reçoit rien, même si le worker n'est pas mort", async ({ page }) => {
    await visiter(page, PRIVEE);
    await revenir(page, PRIVEE);
    expect(await cookieEnvoye(page)).toBeNull();
  });

  for (const workerArrete of [false, true]) {
    const cas = workerArrete ? ", worker tout juste redémarré" : "";
    test(`session perdue EN COURS de visite${cas} : tout est effacé, la page garde sa session`, async ({
      page,
    }) => {
      await visiter(page, PAGES);
      expect(await garde(page), "témoin").toEqual(TOUT);
      if (workerArrete) await arreterLeWorker(page);
      await perdreLaSession(page);
      await expect.poll(() => garde(page)).toEqual(RIEN);
      await expect(caseConserver(page)).toBeDisabled();
      await expect(caseConserver(page)).not.toBeChecked();
      expect(await cookieEnvoye(page)).toBe(COOKIE);
      await arreterLeWorker(page);
      expect(await cookieEnvoye(page)).toBe(COOKIE);
      expect(await garde(page)).toEqual(RIEN);
    });
  }

  test.describe("sous le worker d'une version antérieure", () => {
    /**
     * Installe un worker qui ignore les visites privées, comme ceux d'avant.
     * L'hébergeur, lui, sert déjà le nouveau.
     * @param {import("@playwright/test").Page} page
     */
    async function installerAncienWorker(page) {
      const adresse = "**/sw-proxy.js";
      await page.context().route(adresse, async (route) => {
        const reponse = await route.fetch();
        const source = await reponse.text();
        const ancienne = source.replace("adopterVisite(data.privee)", "undefined");
        expect(ancienne).not.toBe(source);
        await route.fulfill({ response: reponse, body: ancienne });
      });
      await page.goto("/?coquille=nue");
      await page.evaluate(async () => {
        const { serviceWorker } = /** @type {any} */ (globalThis).navigator;
        await serviceWorker.register("/sw-proxy.js", { type: "module", updateViaCache: "none" });
        await serviceWorker.ready;
      });
      await page.context().unroute(adresse);
    }

    test("il est remplacé avant de démarrer", async ({ page }) => {
      await installerAncienWorker(page);
      await visiter(page, PRIVEE);
      expect(await garde(page)).toEqual(RIEN);
      await arreterLeWorker(page);
      expect(await cookieEnvoye(page)).toBe(COOKIE);
      await revenir(page, PRIVEE);
      expect(await cookieEnvoye(page)).toBeNull();
    });

    test("faute de remplaçant, l'application ne démarre pas", async ({ page }) => {
      // Le navigateur mettrait le worker à jour de lui-même : on lui cache plutôt
      // que la visite est privée, ce qui revient à ne jamais la voir confirmée.
      await page.addInitScript(() => {
        const { prototype } = /** @type {any} */ (globalThis).MessagePort;
        const envoyer = prototype.postMessage;
        prototype.postMessage = function (message, transfert) {
          if (message?.type === "artifact-config") delete message.privee;
          envoyer.call(this, message, transfert);
        };
      });
      await servirCoquilleReelle(page.context(), { reponse: { headers: PRIVEE } });
      await page.goto("/");
      await expect(journal(page)).toContainText("n'a pas confirmé", { timeout: 28_000 });
      await expect(page.locator("#app-frame")).not.toHaveAttribute("src", /app/);
      expect(await garde(page)).toEqual(RIEN);
    });

    test("session perdue en cours de visite : il est remplacé, tout est effacé", async ({
      page,
    }) => {
      await installerAncienWorker(page);
      await visiter(page, PAGES);
      await perdreLaSession(page);
      await expect.poll(() => garde(page)).toEqual(RIEN);
      expect(await cookieEnvoye(page)).toBe(COOKIE);
    });

    test("session perdue, et il ne peut pas être remplacé : tout est effacé quand même", async ({
      page,
      context,
    }) => {
      await installerAncienWorker(page);
      // Une lecture en cours le garde en vie : le navigateur n'active pas l'autre.
      const autre = await context.newPage();
      await autre.goto("/?coquille=nue");
      const lente = "disks/lente-0-4096.ext2.zst";
      /** @type {import("@playwright/test").Route[]} */
      const enAttente = [];
      await context.route(`**/${lente}`, (route) => void enAttente.push(route));
      await autre.evaluate((cible) => {
        void fetch(cible).catch(() => {});
      }, lente);
      await expect.poll(() => enAttente.length).toBe(1);

      await visiter(page, PAGES);
      await perdreLaSession(page);
      const remplacant = () =>
        page.evaluate(async () => {
          const { serviceWorker } = /** @type {any} */ (globalThis).navigator;
          return (await serviceWorker.getRegistration()).waiting !== null;
        });
      await expect.poll(remplacant, "témoin : l'ancien pilote toujours").toBe(true);
      await expect.poll(() => garde(page)).toEqual(RIEN);

      // Session rouverte, lectures finies : le nouveau prend la main et reçoit la
      // session Rails.
      await context.route("**/disks/coquille-reelle-0-*", (route) =>
        route.fulfill({ status: 404 }),
      );
      await context.route("**/auth/etat", (route) => route.fulfill({ status: 200, body: "{}" }));
      await enAttente[0].fulfill({ status: 404 });
      await expect(journal(page)).toContainText("Session rétablie");
      await expect.poll(remplacant).toBe(false);
      await expect.poll(() => cookieEnvoye(page)).toBe(COOKIE);
      expect(await garde(page)).toEqual(RIEN);
    });
  });

  test("redevenue publique, elle n'enregistre pas les cookies d'avant", async ({ page }) => {
    await visiter(page, PRIVEE);
    await revenir(page, PAGES);
    expect(await cookieEnvoye(page)).toBeNull();
    expect((await garde(page)).cookies).toBe(false);
  });

  test("témoin : une sandbox publique garde tout, même après une panne", async ({ page }) => {
    await visiter(page, PAGES);
    await servirCoquilleReelle(page.context(), { reponse: { status: 503, headers: PRIVEE } });
    await page.reload();
    await expect(journal(page)).toContainText(introuvable);
    expect(await garde(page)).toEqual(TOUT);

    await servirCoquilleReelle(page.context(), { variableRequise: VARIABLE });
    await arreterLeWorker(page);
    await page.reload();
    await attendreApplication(page);
    await expect(caseConserver(page)).toBeChecked();
    await expect(caseConserver(page)).toBeEnabled();
    expect(await cookieEnvoye(page)).toBe(COOKIE);
  });
});
