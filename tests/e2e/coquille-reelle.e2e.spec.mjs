// Ce que la VRAIE coquille laisse à la portée de l'application et ce qu'elle
// garde des valeurs du visiteur. Voir coquille-reelle.mjs : seul l'émulateur
// est factice.
import { expect, test } from "@playwright/test";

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
          resoudre(lecture.result.map((etat) => new TextDecoder().decode(etat)));
        };
      };
    });
    return { local: JSON.stringify({ ...vue.localStorage }), instantanes };
  });
}

/**
 * Démarre une application à qui il manque une variable et saisit celle-ci.
 * @param {import("@playwright/test").Page} page
 */
async function saisirLaValeur(page) {
  await servirCoquilleReelle(page.context(), { variableRequise: VARIABLE });
  await page.goto("/");
  // Le tiroir s'ouvre seul : la variable manquante bloque le démarrage.
  await page.getByLabel(`Valeur de ${VARIABLE}`).fill(VALEUR);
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
