// LA VRAIE COQUILLE, sans machine virtuelle.
//
// `main.js`, `env-drawer.js`, `vm/v86-vm.js` et `sw-proxy.js` sont ceux du
// dépôt. Seul l'ÉMULATEUR est remplacé : un faux `V86` qui parle le protocole
// série de l'invité (shared/serial-codec.js) et répond en quelques
// millisecondes. Aucun artefact n'est requis, ces épreuves tournent donc en CI,
// là où `relais-onglets-reel.e2e.spec.mjs` s'ignore faute de disques.
//
// Chromium seulement : une fois la page contrôlée, c'est le Service Worker qui
// va chercher `libv86.js`, et lui seul laisse Playwright répondre à sa place.

/** Configuration d'une sandbox sans instantané publié : boot à froid. */
const CONFIG = {
  name: "coquille-reelle",
  baseName: "e2e-base",
  builtAt: "2026-12-30T00:00:00Z",
  disk: "disks/coquille-reelle.ext2",
  kernel: "disks/vmlinuz",
  initrd: "disks/initrd",
};

/**
 * L'émulateur factice, évalué par la page à la place de libv86.js.
 *
 * `memoire` est tout ce que l'invité retient, et `save_state` rend exactement
 * cela : ce qu'une épreuve lit dans un instantané est donc ce que la coquille a
 * réellement confié à la VM.
 * @param {string | null} variableRequise l'application refuse de démarrer sans elle
 * @param {string | null} cookiePose `Set-Cookie` de l'application à qui n'en rend aucun
 */
function emulateurFactice(variableRequise, cookiePose) {
  const vue = /** @type {any} */ (globalThis);
  vue.__cookiesRecus = []; // l'en-tête `Cookie` de chaque requête relayée
  const texte = { lire: new TextDecoder(), ecrire: new TextEncoder() };
  vue.V86 = class {
    constructor({ initial_state: etat }) {
      this.memoire = etat ? JSON.parse(texte.lire.decode(etat.buffer)) : { env: {} };
      this.surOctet = /** @type {(octet: number) => void} */ (() => {});
      this.requetes = new Map();
    }
    add_listener(nom, fn) {
      if (nom === "serial0-output-byte") this.surOctet = fn;
    }
    dire(ligne) {
      for (const octet of texte.ecrire.encode(`${ligne}\n`)) this.surOctet(octet);
    }
    serial0_send(trames) {
      // Différé : le vrai port série ne répond jamais dans la pile d'appel.
      setTimeout(() => trames.split("\n").forEach((trame) => this.recevoir(trame)));
    }
    recevoir(trame) {
      const [, genre, id, valeur] = trame.split(" ");
      if (genre === "REQ") this.requetes.set(id, JSON.parse(atob(valeur)));
      if (genre === "ENV") Object.assign(this.memoire.env, JSON.parse(atob(valeur)));
      if (["BOD", "ENV", "RST"].includes(genre)) this.dire(`@RIB1 ACK ${id}`);
      if (genre === "FIN") this.repondre(id, this.requetes.get(id));
    }
    repondre(id, { path, headers }, liberee = false) {
      // Une réponse que l'épreuve retient, et qui renouvelle la session.
      const rotation = path === "/app/rotation";
      if (rotation && !liberee) {
        vue.__libererRotation = () => this.repondre(id, { path, headers }, true);
        return;
      }
      const cookie = Object.fromEntries(headers).cookie ?? null;
      vue.__cookiesRecus.push(cookie);
      if (variableRequise && !this.memoire.env[variableRequise]) {
        this.dire(`KeyError: key not found: "${variableRequise}"`);
        this.dire(`@RIB1 ERR ${id} 7`);
        return;
      }
      const session = rotation ? `${cookiePose}-renouvelee` : cookiePose;
      const pose = cookiePose && (rotation || !cookie) ? `set-cookie: ${session}\r\n` : "";
      const reponse = `HTTP/1.1 200 OK\r\ncontent-type: text/html\r\n${pose}\r\n<h1>Application ${path}</h1>`;
      this.dire(`@RIB1 RSB ${id} ${texte.ecrire.encode(reponse).length}`);
      this.dire(`@RIB1 DAT ${id} ${btoa(reponse)}`);
      this.dire(`@RIB1 END ${id}`);
    }
    async save_state() {
      await vue.__instantaneRetenu; // posé par l'épreuve qui veut figer cet instant
      return texte.ecrire.encode(JSON.stringify(this.memoire)).buffer;
    }
    async stop() {}
    run() {}
  };
}

/**
 * Remplace l'émulateur et la configuration dans tout le contexte. Un second
 * appel remplace le premier : la même coquille, chez un hébergeur qui a changé
 * d'avis.
 * @param {import("@playwright/test").BrowserContext} contexte
 * @param {{
 *   variableRequise?: string,
 *   cookiePose?: string,
 *   configPubliee?: Record<string, unknown>,
 *   reponse?: { status?: number, headers?: Record<string, string> },
 * }} [options] `reponse` : ce que l'hébergeur dit en servant v86-config.json
 */
export async function servirCoquilleReelle(
  contexte,
  { variableRequise, cookiePose, configPubliee = {}, reponse = {} } = {},
) {
  await contexte.route("**/vendor/v86/libv86.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `(${emulateurFactice})(${JSON.stringify(variableRequise ?? null)}, ${JSON.stringify(cookiePose ?? null)});`,
    }),
  );
  await contexte.route("**/disks/v86-config.json", (route) =>
    route.fulfill({ ...reponse, json: { ...CONFIG, ...configPubliee } }),
  );
}

/**
 * Attend que l'application soit affichée dans son cadre.
 * @param {import("@playwright/test").Page} page
 */
export async function attendreApplication(page) {
  await page
    .frameLocator("#app-frame")
    .getByRole("heading", { name: "Application /app/" })
    .waitFor();
}
