import test from "node:test";
import assert from "node:assert/strict";
import { ouvrirApplication } from "../public/shared/ouverture.js";

function scenario(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cadre = Object.assign(new EventTarget(), { src: "", contentDocument: null });
  const etapes = [];
  let relancer;
  ouvrirApplication(cadre, "/app/", {
    attente: (n) => etapes.push(n),
    succes: () => etapes.push("prêt"),
    echec: (fn) => {
      etapes.push("échec");
      relancer = fn;
    },
  });
  assert.equal(cadre.src, "/app/");
  return {
    etapes,
    repondre(railsboxErreur) {
      cadre.contentDocument = { body: { dataset: { railsboxErreur } } };
      cadre.dispatchEvent(new Event("load"));
    },
    reprendre: () => relancer(),
  };
}

test("un 502 initial est réessayé, les navigations suivantes ne le sont pas", (t) => {
  const page = scenario(t);
  page.repondre("502");
  t.mock.timers.tick(1500);
  page.repondre();
  page.repondre("502");
  assert.deepEqual(page.etapes, [1, "prêt"]);
});

test("après deux reprises le visiteur peut rouvrir sans redémarrage", (t) => {
  const page = scenario(t);
  page.repondre("502");
  t.mock.timers.tick(1500);
  page.repondre("502");
  t.mock.timers.tick(3000);
  page.repondre("502");
  t.mock.timers.tick(10000);
  assert.deepEqual(page.etapes, [1, 2, "échec"]);
  page.reprendre();
  page.repondre();
  assert.equal(page.etapes.at(-1), "prêt");
});
