// Les cookies tenus par la page : ce que voit la VM, et ce que voit le worker.
// L'effacement du poste et du worker se vérifie dans un vrai navigateur
// (tests/e2e/coquille-reelle.e2e.spec.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";

import { creerCookiesPrives } from "../public/shared/cookies-prives.js";

const REPONSE = {
  status: 200,
  headers: /** @type {Array<[string, string]>} */ ([
    ["content-type", "text/html"],
    ["Set-Cookie", "s=recu; Path=/app"],
  ]),
  body: null,
};

function banc() {
  /** @type {any[]} */
  const vues = [];
  const cookies = creerCookiesPrives({
    racine: "/",
    retirerCopie: async () => null,
    cookiesDuDocument: () => [{ name: "fuseau", value: "Paris", path: "/" }],
    journal: () => {},
  });
  /** @param {any} requete */
  const demander = (requete) =>
    cookies.relayer({ path: "/app/page?x=1", cookie: "s=du-worker", ...requete }, async (vue) => {
      vues.push(vue.cookie);
      return REPONSE;
    });
  return { cookies, demander, vues };
}

test("sandbox publique : la page ne touche à rien", async () => {
  const { demander, vues } = banc();
  assert.equal(await demander({}), REPONSE);
  assert.deepEqual(vues, ["s=du-worker"]);
});

test("visite privée : le worker ne voit aucun cookie, la VM reçoit ceux de la page", async () => {
  const { cookies, demander, vues } = banc();
  await cookies.retenir({ enCours: false });
  const { headers } = await demander({});
  assert.deepEqual(headers, [["content-type", "text/html"]]);
  await demander({});
  // Celui du worker vient peut-être d'un autre compte : il est écarté.
  assert.deepEqual(vues, ["fuseau=Paris", "s=recu; fuseau=Paris"]);
});

test("visite privée : une requête sans identifiants n'en porte ni n'en dépose", async () => {
  const { cookies, demander, vues } = banc();
  await cookies.retenir({ enCours: false });
  const { headers } = await demander({ avecCookies: false });
  assert.deepEqual(headers, [["content-type", "text/html"]]);
  await demander({});
  assert.deepEqual(vues, [null, "fuseau=Paris"]);
});

test("seules les requêtes que la page a émises lui sont réservées", async () => {
  const { cookies, demander, vues } = banc();
  await cookies.retenir({ enCours: false });
  await demander({ path: "/app/.railsbox/route-de-l-application" });
  assert.equal(vues.length, 1, "la VM la reçoit");
});

for (const [cas, copie, entete, attendu] of /** @type {const} */ ([
  ["absente : l'en-tête du worker suffit", null, "s=memoire; fuseau=Paris", "s=memoire"],
  ["en retard : la valeur du worker l'emporte", ["s", "disque"], "s=memoire", "s=memoire"],
  ["seule, worker redémarré : elle est reprise", ["s", "disque"], null, "s=disque"],
  ["avec un cookie effacé depuis : il ne revient pas", ["vieux", "x"], "s=memoire", "s=memoire"],
])) {
  test(`session perdue en cours de visite, copie du poste ${cas}`, async (t) => {
    /** @type {any} */
    let enPlace = copie && [{ name: copie[0], value: copie[1], path: "/", expiresAt: null }];
    const cookies = creerCookiesPrives({
      racine: "/",
      retirerCopie: async () => {
        const retiree = enPlace;
        enPlace = null;
        return retiree;
      },
      cookiesDuDocument: () => [{ name: "fuseau", value: "Paris", path: "/" }],
      journal: () => {},
    });
    /** @type {string[]} */
    const oublies = [];
    // Le worker : il joint ce qu'il tient à la requête de la page.
    t.mock.method(globalThis, "fetch", async (/** @type {string} */ path) => {
      const { status, headers } = await cookies.relayer({ path, cookie: entete }, () => {
        throw new Error("la VM n'a pas à la voir");
      });
      oublies.push(...headers.map(([, valeur]) => valeur.split("=")[0]));
      return { status };
    });
    await cookies.retenir({ enCours: true });
    /** @type {any} */
    let recu;
    await cookies.relayer({ path: "/app/" }, async ({ cookie }) => {
      recu = cookie;
      return REPONSE;
    });
    assert.equal(recu, `${attendu}; fuseau=Paris`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(oublies.includes(copie?.[0] ?? "s"), "le worker les oublie");
  });
}
