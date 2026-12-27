import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bash =
  process.platform === "win32"
    ? join(process.env.ProgramFiles || "C:/Program Files", "Git/bin/bash.exe")
    : "/bin/bash";

test("le modèle commence en lecture seule et ne publie que sur demande", () => {
  const exemple = readFileSync("docs/sandbox.yml", "utf8");
  assert.match(exemple, /publier:[\s\S]*?default: false/);
  assert.match(
    exemple,
    /if: \$\{\{ !inputs.publier && !inputs.construire \}\}\s+uses: .*diagnostic.yml@main\s+permissions:\s+contents: read/,
  );
  assert.match(
    exemple,
    /if: \$\{\{ inputs.publier && !inputs.construire \}\}\s+uses: .*construire-sandbox.yml@main/,
  );
  assert.match(
    exemple,
    /inputs.construire && !inputs.publier[\s\S]*?contents: read[\s\S]*?publish: false/,
  );
  assert.match(exemple, /needs: publication[\s\S]*?confirmer-pages.yml@main/);
  assert.match(exemple, /inputs.construire && inputs.publier[\s\S]*?exit 1/);
  const diagnostic = readFileSync(".github/workflows/diagnostic.yml", "utf8");
  assert.doesNotMatch(diagnostic, /contents: write|docker |npm ci/);
  assert.match(diagnostic, /bash tools\/diagnostic.sh/);
  const build = readFileSync(".github/workflows/construire-sandbox.yml", "utf8");
  const controle = build.indexOf("bash tools/diagnostic.sh");
  assert.ok(
    controle > 0 &&
      controle < build.indexOf("npm ci") &&
      controle < build.indexOf("Réassemblage du rootfs"),
  );
});

for (const [dossier, code] of /** @type {const} */ ([
  ["tools/demo-app/demo", 0],
  ["docs", 1],
])) {
  test("diagnostic de " + dossier + " avant construction", { skip: !existsSync(bash) }, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "railsbox-diag-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "resume.md");
    const result = spawnSync(bash, ["tools/diagnostic.sh", dossier, "3.3-r2", "demo"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_STEP_SUMMARY: file },
    });
    assert.equal(result.status, code, result.stderr);
    const summary = readFileSync(file, "utf8");
    assert.match(summary, code === 0 ? /aucun blocage détecté/ : /Construction refusée/);
    assert.doesNotMatch(summary, /^APP_NAME=/m);
    if (code === 0) assert.match(result.stdout, /^APP_NAME='demo'/m);
    else assert.equal(result.stdout, "");
  });
}

test("les choix du modèle et du diagnostic concordent avec les sources d’artefacts", async () => {
  const { STARTER_BASES, baseRubyVersion } = await import("../tools/detect/bases.mjs");
  const { assetsRoot } = await import("../tools/detect/assets-url.mjs");
  const yaml = readFileSync("docs/sandbox.yml", "utf8");
  const choices = JSON.parse(yaml.match(/options: (\[.*\])/)?.[1] ?? "[]");
  assert.deepEqual(choices.sort(), [...STARTER_BASES].sort());
  for (const tag of choices) {
    assert.ok(baseRubyVersion(tag));
    const url = new URL(assetsRoot(tag));
    assert.equal(
      url.host,
      tag.startsWith("3.3-") ? "pinfada.github.io" : "raw.githubusercontent.com",
    );
  }
  assert.equal(new Set(["3.4", "4.0", "4.0.10"].map(assetsRoot)).size, 3);
});

test(
  "Pages ne demande un déploiement que sur gh-pages à la racine",
  { skip: !existsSync(bash) },
  (t) => {
    const yaml = readFileSync(".github/workflows/confirmer-pages.yml", "utf8");
    const script = yaml
      .split("run: |\n")[1]
      .split("\n      - name:")[0]
      .replace(/^ {10}/gm, "");
    const dir = mkdtempSync(join(tmpdir(), "railsbox-pages-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const [retour, attendu] of [
      ["HTTP 404", "Settings → Pages"],
      ["HTTP 403", "pages: write"],
      ["legacy main /", "source Pages"],
      ["legacy gh-pages /docs", "source Pages"],
      ["legacy gh-pages /", ""],
    ]) {
      const file = join(dir, "resume.md");
      const resultat = spawnSync(bash, ["-s"], {
        input: `gh() {
       if [ "$2" = "--method" ]; then echo "$*"; return 0; fi
       echo "$RETOUR"
       [[ "$RETOUR" != HTTP* ]]
     }
     ${script}`,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: file,
          GITHUB_REPOSITORY: "alice/demo",
          RETOUR: retour,
        },
      });
      assert.equal(resultat.status, attendu ? 1 : 0, resultat.stderr);
      if (attendu) {
        assert.equal(resultat.stdout, "");
        assert.ok(readFileSync(file, "utf8").includes(attendu));
        rmSync(file);
      } else
        assert.equal(
          resultat.stdout.trim(),
          "api --method POST repos/alice/demo/pages/builds --silent",
        );
    }
  },
);

test("le modèle permet de figer les quatre workflows et leurs outils au même commit", () => {
  const modele = readFileSync("docs/sandbox.yml", "utf8");
  const appels = modele.split("    uses: pinfada/railsbox/").slice(1);
  assert.equal(appels.length, 4);
  for (const appel of appels) {
    const [chemin] = appel.split("@main");
    assert.match(appel.split(/\n {2}[a-z]+:/)[0], /with:\s+railsbox-ref: main/);
    const workflow = readFileSync(chemin, "utf8");
    assert.match(workflow, /ref: \$\{\{ inputs\.railsbox-ref \}\}/);
  }
});
