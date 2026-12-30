// La frontière entre l'application et le reste, telle que le VRAI sw-proxy.js
// la tient : qui peut devenir la coquille, où part une adresse de
// l'application, et avec quelle politique ses réponses reviennent.
import { test } from "node:test";
import assert from "node:assert/strict";

import { chargerWorker, configFactice, reponseFactice } from "./sw-proxy-harness.mjs";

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

test("un script extrait de l'application revient avec sa politique, à toutes ses adresses", async () => {
  // Un worker tient sa politique de la réponse qui porte SON script, jamais de
  // la page qui le lance : sans elle, il écrit où il veut. L'adresse brute de
  // l'extraction sert le même fichier que l'adresse de l'application.
  const { banc } = await worker(() => new Response("onmessage = () => {}"));
  try {
    for (const adresse of [
      "app/assets/atelier-0a1b2c.js",
      "disks/assets/atelier-0a1b2c.js",
      "disks/appstatic/atelier.js",
    ]) {
      const reponse = await banc.requeter(`${SCOPE}${adresse}`);
      const politique = reponse?.headers.get("content-security-policy") ?? "aucune";
      assert.match(politique, /connect-src 'self'/, adresse);
    }
  } finally {
    banc.fermer();
  }
});

test("une extraction illisible n'est pas rendue sans politique", async () => {
  // Une redirection fait échouer la première lecture. Un repli qui la suivrait
  // rendrait le fichier tel quel.
  const { banc } = await worker(() => {
    throw new TypeError("redirection refusée");
  });
  try {
    assert.equal((await banc.requeter(`${SCOPE}disks/assets/atelier-0a1b2c.js`)).status, 404);
    assert.equal(banc.requetesReseau.length, 1);
  } finally {
    banc.fermer();
  }
});
