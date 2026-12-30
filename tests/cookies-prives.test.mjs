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

test("les requêtes de la page au worker n'atteignent jamais la VM", async () => {
  const { demander, vues } = banc();
  const reponse = await demander({ path: "/app/.railsbox/tardive" });
  assert.deepEqual(reponse, { status: 204, headers: [], body: null });
  assert.deepEqual(vues, []);
});
