// La frontière entre l'application et le reste, telle que le VRAI sw-proxy.js
// la tient : qui peut devenir la coquille, où part une adresse de
// l'application, et avec quelle politique ses réponses reviennent.
import { test } from "node:test";
import assert from "node:assert/strict";

import { chargerWorker, configFactice, reponseFactice, urlMorceau } from "./sw-proxy-harness.mjs";

const SCOPE = "http://localhost/";
const COQUILLE = `${SCOPE}index.html`;

/**
 * Worker prêt à servir l'application : canal établi, disque déclaré, et un pont
 * qui rend ce que rendrait la VM.
 * @param {(request: Request) => any} [hebergeur] réponse de l'hébergeur statique
 */
async function worker(hebergeur = () => reponseFactice({ status: 404 })) {
  const banc = await chargerWorker({ scope: SCOPE, repondre: hebergeur });
  banc.poserClients([{ url: COQUILLE, id: "coquille-1", frameType: "top-level" }]);
  await banc.etablirCanal();
  await banc.declarerConfig(configFactice(SCOPE));
  /** @type {string[]} */
  const vusParLaVm = [];
  const pont = {
    onmessage: /** @type {((event: any) => void) | null} */ (null),
    postMessage({ descriptor }) {
      vusParLaVm.push(descriptor.path);
      this.onmessage?.({
        data: { type: "http-response", id: descriptor.id, status: 200, body: "rendu par Rails" },
      });
    },
  };
  await banc.commander({ type: "bridge-port" }, [pont]);
  return { banc, vusParLaVm };
}

// --- Qui peut devenir la coquille -------------------------------------------

test("une coquille affichée dans un cadre ne reçoit aucun nonce", async () => {
  // L'application peut afficher l'adresse de la coquille dans un cadre à elle.
  // Elle en pilote alors le code avant le nôtre : l'argument « la coquille
  // s'est inscrite la première » ne vaut plus pour ce client-là.
  const banc = await chargerWorker({ scope: SCOPE, repondre: () => reponseFactice() });
  try {
    banc.poserClients([
      { url: COQUILLE, id: "cadre", frameType: "nested" },
      { url: COQUILLE, id: "coquille-1", frameType: "top-level" },
    ]);
    const tour = await banc.ouvrirTour();
    assert.deepEqual(
      tour.map((demande) => demande.id),
      ["coquille-1"],
    );
  } finally {
    banc.fermer();
  }
});

test("un cadre ne peut ni ouvrir un tour ni y répondre", async () => {
  const banc = await chargerWorker({ scope: SCOPE, repondre: () => reponseFactice() });
  try {
    banc.poserClients([{ url: COQUILLE, id: "coquille-1", frameType: "top-level" }]);
    assert.deepEqual(await banc.ouvrirTour({ id: "cadre", frameType: "nested" }), []);
    const [{ nonce }] = await banc.ouvrirTour();
    assert.equal(await banc.repondreAuTour({ nonce, frameType: "nested" }), null);
    assert.ok(await banc.repondreAuTour({ nonce }), "la vraie coquille, elle, obtient son canal");
  } finally {
    banc.fermer();
  }
});

test("une sandbox ouverte par une autre page garde son canal", async () => {
  // Firefox et WebKit nomment « auxiliary » une fenêtre ouverte par script, là
  // où Chromium dit « top-level ». C'est une coquille entière dans les deux cas.
  const banc = await chargerWorker({ scope: SCOPE, repondre: () => reponseFactice() });
  try {
    banc.poserClients([{ url: COQUILLE, id: "coquille-1", frameType: "auxiliary" }]);
    assert.ok(await banc.etablirCanal({ frameType: "auxiliary" }));
  } finally {
    banc.fermer();
  }
});

// --- Où part une adresse de l'application ------------------------------------

test("une adresse de l'application n'est jamais prise pour un morceau de disque", async () => {
  // « nom-début-fin.extension » : un rapport daté a la forme d'un morceau. Il
  // partait chez l'hébergeur statique, jeton compris, au lieu d'aller à Rails.
  const { banc, vusParLaVm } = await worker();
  try {
    const adresse = "app/rapports/2024-01-15.pdf?jeton=secret";
    const reponse = await banc.requeter(`${SCOPE}${adresse}`);
    assert.equal(await reponse?.text(), "rendu par Rails");
    assert.deepEqual(vusParLaVm, [`/${adresse}`]);
    assert.deepEqual(banc.requetesReseau, []);
  } finally {
    banc.fermer();
  }
});

// --- Avec quelle politique une réponse revient --------------------------------

const PAGE = { destination: "document", mode: "navigate" };
const CADRE = { destination: "iframe", mode: "navigate" };
const WORKER = { destination: "worker" };

/** @param {Response | null} reponse */
const politique = (reponse) => reponse?.headers.get("content-security-policy") ?? "aucune";

test("tout document et tout worker hors coquille porte la politique de l'application", async () => {
  // Ils la tiennent de la réponse qui les porte, jamais de qui les ouvre : une
  // seule page sans politique, et l'application se sert de son réseau.
  const { banc } = await worker(() => new Response("servi par l'hébergeur"));
  try {
    for (const [cas, adresse, usage] of /** @type {const} */ ([
      ["worker, sous /app/", "app/assets/atelier-0a1b2c.js", WORKER],
      ["worker, adresse brute", "disks/assets/atelier-0a1b2c.js", WORKER],
      ["worker, adresse encodée", "disks/%61ssets/atelier-0a1b2c.js", WORKER],
      ["worker, dossier encodé", "%64isks/assets/atelier.js", { destination: "sharedworker" }],
      ["worker, morceau de disque", "disks/essai-0-4194304.ext2.zst", WORKER],
      ["cadre, script de la coquille", "main.js", CADRE],
      ["cadre, page absente", "disks/nulle-part", CADRE],
      ["cadre, formulaire envoyé", "main.js", { ...CADRE, method: "POST" }],
      ["cadre, notre page d'erreur", "disks/assets/page.html", CADRE],
      ["cadre, la coquille elle-même", "", CADRE],
      ["fenêtre, hors coquille", "main.js", PAGE],
    ])) {
      const reponse = await banc.requeter(`${SCOPE}${adresse}`, usage);
      assert.match(politique(reponse), /connect-src 'self'/, cas);
    }
  } finally {
    banc.fermer();
  }
});

test("un worker n'est jamais servi depuis le cache des artefacts", async () => {
  // L'application partage notre origine, donc ce cache : elle peut y déposer son
  // propre script, sans politique, sous le nom d'un morceau de disque.
  const { banc } = await worker(() => reponseFactice({ headers: { "Cache-Control": "public" } }));
  const passagesReseau = async (usage = {}) => {
    const avant = banc.requetesReseau.length;
    await banc.requeter(urlMorceau(SCOPE), usage);
    await banc.viderDifferes();
    return banc.requetesReseau.length - avant;
  };
  try {
    assert.equal(await passagesReseau(), 1, "v86 télécharge le morceau");
    assert.equal(await passagesReseau(), 0, "puis le relit dans le cache");
    assert.equal(await passagesReseau(WORKER), 1, "un worker, lui, passe par le réseau");
  } finally {
    banc.fermer();
  }
});

test("la coquille ouverte comme page garde sa propre politique", async () => {
  // La nôtre lui interdirait la base mutualisée et WebAssembly.
  const { banc } = await worker(() => new Response("<!doctype html>"));
  try {
    for (const adresse of ["", "index.html", "?fresh=1"]) {
      const reponse = await banc.requeter(`${SCOPE}${adresse}`, PAGE);
      assert.equal(politique(reponse), "aucune", adresse);
    }
  } finally {
    banc.fermer();
  }
});
