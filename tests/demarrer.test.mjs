import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { adressePages, bilan, empreinte, verifier } from "../tools/verifier-pages.mjs";

test("essai local, refus Ruby, correction, installation sans écrasement", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "railsbox premier essai "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync("tools/demo-app/demo", dir, { recursive: true });
  const fichier = join(dir, ".github/workflows/sandbox.yml");
  const run = (...options) =>
    spawnSync(process.execPath, ["tools/demarrer.mjs", dir, ...options], { encoding: "utf8" });
  appendFileSync(join(dir, "Gemfile"), '\nruby "3.4.3"\n');
  const refus = run("--installer");
  assert.equal(refus.status, 1, refus.stderr);
  assert.match(refus.stdout, /base 3\.4 \(Ruby 3\.4\.3\)/);
  assert.throws(() => readFileSync(fichier), { code: "ENOENT" });
  const essai = run("--base", "3.4");
  assert.equal(essai.status, 0, essai.stdout);
  assert.doesNotMatch(essai.stdout, /APP_NAME=|APP_ENV_MANIFEST=/);
  assert.throws(() => readFileSync(fichier), { code: "ENOENT" });
  const installation = run("--base", "3.4", "--installer");
  assert.equal(installation.status, 0, installation.stderr);
  assert.match(readFileSync(fichier, "utf8"), /default: "3.4"/);
  appendFileSync(fichier, "# local");
  assert.equal(run("--base", "3.4", "--installer").status, 2);
  assert.ok(readFileSync(fichier, "utf8").endsWith("# local"));
});

test("l'adresse distingue une vitrine racine d'un projet", () => {
  assert.equal(adressePages("Exemple/exemple.github.io"), "https://exemple.github.io/");
  assert.equal(adressePages("Exemple/MonSite"), "https://exemple.github.io/MonSite/");
  assert.throws(() => adressePages("https://exemple.org/"));
});

test("Pages ne valide ni une ancienne configuration ni une erreur HTTP", async () => {
  const depot = "alice/demo";
  const fichiers = ["index", "config", "badge"];
  const reference = empreinte(fichiers);
  const lire = async (url) =>
    new Response(url.endsWith("/") ? "index" : url.endsWith("svg") ? "badge" : "config");
  assert.equal(await verifier(depot, reference, lire), null);
  const ancien = await verifier(depot, empreinte(["index", "ancienne", "badge"]), lire);
  assert.match(ancien, /autre version/);
  for (const status of [301, 403, 404, 502]) {
    const erreur = await verifier(depot, reference, async () => new Response("", { status }));
    assert.match(erreur, new RegExp("HTTP " + status));
    assert.doesNotMatch(bilan(depot, erreur), /Try with railsbox/);
  }
  assert.match(bilan(depot, null), /https:\/\/alice.github.io\/demo\/badge.svg/);
});
