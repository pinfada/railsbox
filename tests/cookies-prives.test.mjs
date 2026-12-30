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

/**
 * Une page et son worker, qui joint à chaque requête de la page l'en-tête `tenu`
 * et, s'il est à jour, son bocal.
 * @param {import("node:test").TestContext} t
 * @param {{ copie?: any[] | null, tenu?: string | null, bocal?: any[], muet?: boolean, racine?: string }} options
 */
function visite(t, { copie = null, tenu = null, bocal, muet = false, racine = "/" }) {
  let enPlace = copie;
  /** @type {any[]} */
  const reponses = [];
  const cookies = creerCookiesPrives({
    racine,
    retirerCopie: async () => {
      const retiree = enPlace;
      enPlace = null;
      return retiree;
    },
    cookiesDuDocument: () => [{ name: "fuseau", value: "Paris", path: "/" }],
    journal: () => {},
  });
  let essais = 0;
  t.mock.method(globalThis, "fetch", async (/** @type {string} */ path) => {
    essais += 1;
    if (muet && essais === 1) throw new Error("délai dépassé");
    const reponse = await cookies.relayer({ path, cookie: tenu, bocal }, () => {
      throw new Error("la VM n'a pas à la voir");
    });
    reponses.push(reponse);
    return { status: reponse.status };
  });
  return {
    reponses,
    /**
     * @param {string[]} [poses] `Set-Cookie` de la réponse
     * @param {string} [path]
     * @returns {Promise<string | null | undefined>} l'en-tête reçu par la VM
     */
    async demander(poses = [], path = `${racine}app/page`) {
      let recu;
      await cookies.relayer({ path }, async ({ cookie }) => {
        recu = cookie;
        return { ...REPONSE, headers: poses.map((pose) => ["set-cookie", pose]) };
      });
      return recu;
    },
    async perdreLaSession() {
      await cookies.retenir({ enCours: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
    },
  };
}

const ecrit = (name, value, reste = {}) => ({ name, value, path: "/", expiresAt: null, ...reste });

for (const [cas, options, attendu] of /** @type {Array<[string, any, string]>} */ ([
  [
    "le bocal du worker fait foi",
    { copie: [ecrit("s", "disque")], bocal: [ecrit("s", "1")] },
    "s=1; ",
  ],
  [
    "worker muet au premier essai : la copie est reprise",
    { muet: true, copie: [ecrit("s", "1")], bocal: [] },
    "s=1; ",
  ],
  [
    "ancien worker : la copie est reprise",
    { copie: [ecrit("s", "1")], tenu: "s=1; fuseau=Paris" },
    "s=1; ",
  ],
  [
    "ancien worker, cookie effacé depuis",
    { copie: [ecrit("s", "1"), ecrit("vieux", "x")], tenu: "s=1" },
    "s=1; ",
  ],
  // Sa validité est inconnue : le garder pourrait la prolonger.
  ["ancien worker, cookie jamais écrit ni vu passer", { tenu: "s=1; fuseau=Paris" }, ""],
])) {
  test(`session perdue en cours de visite, ${cas}`, async (t) => {
    const page = visite(t, options);
    await page.perdreLaSession();
    assert.equal(await page.demander(), `${attendu}fuseau=Paris`);
  });
}

test("un cookie effacé par l'application ne revient pas d'une copie en retard", async (t) => {
  for (const bocal of [[], undefined]) {
    const page = visite(t, { copie: [ecrit("s", "avant-deconnexion")], bocal });
    await page.perdreLaSession();
    assert.equal(await page.demander(), "fuseau=Paris");
  }
});

test("un cookie repris du worker expire à son heure", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const page = visite(t, { tenu: "s=1", bocal: [ecrit("s", "1", { expiresAt: 3_000 })] });
  await page.perdreLaSession();
  assert.equal(await page.demander(), "s=1; fuseau=Paris");
  t.mock.timers.setTime(5_000);
  assert.equal(await page.demander(), "fuseau=Paris");
});

test("un cookie renouvelé ne garde pas l'échéance de sa copie", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const page = visite(t, { copie: [ecrit("s", "avant", { expiresAt: 2_000 })], tenu: "s=apres" });
  await page.demander(["s=apres; Path=/"]);
  t.mock.timers.setTime(5_000);
  await page.perdreLaSession();
  assert.equal(await page.demander(), "s=apres; fuseau=Paris");
});

test("une échéance se compte depuis la réponse, pas depuis la perte de la session", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const page = visite(t, { tenu: "long=1" });
  await page.demander(["bref=1; Path=/; Max-Age=2", "long=1; Path=/; Max-Age=60"]);
  t.mock.timers.setTime(5_000);
  await page.perdreLaSession();
  assert.equal(await page.demander(), "long=1; fuseau=Paris");
});

test("un cookie effacé pendant la visite ne revient pas de la copie", async (t) => {
  const page = visite(t, { copie: [ecrit("s", "x", { path: "/app" })] });
  await page.demander(["s=; Path=/app; Max-Age=0"]);
  await page.perdreLaSession();
  assert.equal(await page.demander(), "fuseau=Paris");
});

test("chaque cookie garde son chemin", async (t) => {
  const page = visite(t, { tenu: "s=1" });
  await page.demander(["s=1; Path=/app", "a=1; Path=/app/admin"]);
  await page.perdreLaSession();
  assert.equal(await page.demander([], "/app/admin"), "a=1; s=1; fuseau=Paris");
  assert.equal(await page.demander(), "s=1; fuseau=Paris");
});

test("un même nom à deux chemins reste deux cookies", async (t) => {
  const page = visite(t, { tenu: "s=1; s=1" });
  await page.demander(["s=1; Path=/", "s=1; Path=/app"]);
  await page.perdreLaSession();
  assert.equal(await page.demander(["s=; Path=/app; Max-Age=0"]), "s=1; s=1; fuseau=Paris");
  assert.equal(await page.demander(), "s=1; fuseau=Paris");
});

test("une copie du poste abîmée n'arrête pas l'application", async (t) => {
  const page = visite(t, {
    tenu: "s=1",
    copie: [null, { name: "x" }, ecrit("a", "1; b=2"), ecrit("s", "1")],
  });
  await page.perdreLaSession();
  assert.equal(await page.demander(), "s=1; fuseau=Paris");
});

test("le worker oublie tout, à tous les chemins d'où un cookie a pu lui venir", async (t) => {
  const page = visite(t, { racine: "/demo/", tenu: "s=1" });
  await page.demander(["a=1; Path=/demo/app/admin"], "/demo/app/x");
  await page.perdreLaSession();
  const { oublier, headers } = page.reponses.at(-1);
  assert.equal(oublier, true, "un worker à jour vide son bocal");
  // Une version antérieure ignore ce champ : il lui faut un effacement par chemin.
  const valeurs = headers.map(([, valeur]) => valeur);
  for (const path of ["/", "/demo", "/demo/", "/demo/app", "/demo/app/"]) {
    assert.ok(valeurs.includes(`s=; Path=${path}; Max-Age=0`), path);
  }
  assert.ok(valeurs.includes("a=; Path=/demo/app/admin; Max-Age=0"));
});
