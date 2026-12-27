import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { urlSandbox } from "../tests/live/url-sandbox.mjs";

/** @param {import("@playwright/test").Page} page */
export async function mesurerVisite(page) {
  await page.addInitScript(() => {
    const web = /** @type {any} */ (globalThis);
    web.document.addEventListener("visibilitychange", () => {
      if (web.document.hidden) web.railsboxMesureInterrompue = true;
    });
  });
  const debut = Date.now();
  await page.goto(urlSandbox(), { waitUntil: "commit", timeout: 90000 });
  // Les anciennes coquilles n'ont pas de bilan. Observer le document rendu
  // permet de chronométrer la même étape sur toutes les versions.
  await page.waitForFunction(
    () => {
      const doc = /** @type {any} */ (globalThis).document;
      const frame = doc.querySelector("#app-frame");
      if (doc.querySelector("#diagnostic:not([hidden]), .badge.error")) return true;
      const contenu = frame?.contentDocument;
      return (
        frame?.src.includes("/app/") &&
        contenu?.readyState === "complete" &&
        contenu.body?.innerText.trim().length > 0
      );
    },
    null,
    { timeout: 300000, polling: 150 },
  );
  if (await page.locator("#diagnostic:not([hidden]), .badge.error").count())
    throw Error("La sandbox signale un échec du démarrage.");
  const visibleMs = Date.now() - debut;
  const lectures = await page.evaluate(async () => {
    const web = /** @type {any} */ (globalThis);
    const durees = [];
    for (let i = 0; i < 3; i++) {
      const t = web.performance.now();
      const reponse = await web.fetch("app/posts", { signal: web.AbortSignal.timeout(60000) });
      if (!reponse.ok || !(await reponse.text()).trim())
        throw Error("GET app/posts : " + reponse.status);
      durees.push(Math.round(web.performance.now() - t));
    }
    if (web.document.hidden || web.railsboxMesureInterrompue)
      throw Error("Mesure interrompue : gardez Chrome au premier plan.");
    return durees;
  });
  return { visibleMs, lecturesMs: lectures };
}

function adb(...args) {
  return execFileSync("adb", args, { encoding: "utf8", timeout: 15000 }).trim();
}

async function mesurerTelephone() {
  const serie = process.env.ANDROID_SERIAL;
  const appareils = adb("devices")
    .split(/\r?\n/)
    .filter((l) => /\sdevice$/.test(l))
    .map((l) => l.split(/\s/)[0])
    .filter((id) => !serie || id === serie);
  if (appareils.length !== 1)
    throw Error(
      "Connectez un téléphone Android autorisé et sélectionnez-le avec ANDROID_SERIAL si nécessaire.",
    );
  const id = appareils[0];
  const commande = (...args) => adb("-s", id, ...args);
  const propriete = (cle) => commande("shell", "getprop", cle);
  if (
    id.startsWith("emulator-") ||
    propriete("ro.kernel.qemu") === "1" ||
    propriete("ro.boot.qemu") === "1"
  )
    throw Error("Émulateur exclu des mesures physiques");
  const modele = propriete("ro.product.model");
  const android = propriete("ro.build.version.release");
  const port = commande("forward", "tcp:0", "localabstract:chrome_devtools_remote");
  try {
    const navigateur = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
      timeout: 15000,
    });
    try {
      const visites = [];
      for (let i = 0; i < 2; i++) {
        const page = await navigateur.contexts()[0].newPage();
        try {
          await page.bringToFront();
          visites.push(await mesurerVisite(page));
        } finally {
          await page.close();
        }
      }
      const resultat = {
        modele,
        android,
        chrome: navigateur.version(),
        url: urlSandbox(),
        date: new Date().toISOString(),
        visites,
      };
      await mkdir("test-results", { recursive: true });
      const fichier = "test-results/mobile-" + Date.now() + ".json";
      await writeFile(fichier, JSON.stringify(resultat, null, 2) + "\n");
      console.log(fichier, resultat);
    } finally {
      await navigateur.close();
    }
  } finally {
    commande("forward", "--remove", "tcp:" + port);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mesurerTelephone().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
