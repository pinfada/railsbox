// Même analyse pour le poste du développeur et le résumé GitHub Actions.
// Le plan peut contenir des valeurs privées. Seul diagnostic.sh le demande.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeApp, formatAssignments } from "./build-v86-image/manifest-to-args.mjs";
import { DEFAULT_BASE, STARTER_BASES, baseRubyVersion } from "./detect/bases.mjs";
import { hasBlocking, REMEDIES } from "./detect/report.mjs";

const modele = new URL("../docs/sandbox.yml", import.meta.url);

export function installer(dossier, base) {
  if (!STARTER_BASES.includes(base)) throw new Error("Base absente du modèle.");
  const dir = join(dossier, ".github", "workflows");
  const yaml = readFileSync(modele, "utf8").replace(
    'default: "' + DEFAULT_BASE + '"',
    'default: "' + base + '"',
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sandbox.yml"), yaml, { flag: "wx" });
}

function bloc(texte) {
  return texte
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => "    " + l)
    .join("\n");
}

export async function diagnostic(dossier, base, nom = "sandbox", mode = "local") {
  const analyse = await analyzeApp(dossier, nom, { base });
  const blocages = analyse.findings.filter((f) => f.severity === "blocking");
  const alertes = analyse.findings.filter((f) => f.severity === "warning").length;
  const ruby = baseRubyVersion(base);
  const titre = blocages.length ? "Construction refusée" : "Compatibilité — aucun blocage détecté";
  const lignes = [
    "### " + titre,
    "",
    "Base " +
      (ruby ? base + " (Ruby " + ruby + ")" : "personnalisée, Ruby à vérifier") +
      " · " +
      blocages.length +
      " blocage(s) · " +
      alertes +
      " avertissement(s)",
    "",
  ];
  let action;
  if (blocages.length) {
    const premier = blocages[0];
    let solution;
    if (
      blocages.some(
        (f) => f.code.includes("ruby") || f.code.includes("base") || f.code.includes("extension"),
      )
    ) {
      // Ne pas recommander une version qui échoue sur une autre exigence.
      for (const tag of STARTER_BASES) {
        if (tag === base) continue;
        const autre = await analyzeApp(dossier, nom, { base: tag });
        if (!hasBlocking(autre.findings)) {
          solution = tag;
          break;
        }
      }
    }
    const raison =
      premier.code === "ruby-version-incompatible"
        ? "Ruby demandé par le Gemfile " +
          premier.details.required +
          " · Ruby fourni " +
          premier.details.provided
        : premier.message;
    lignes.push(bloc(raison), "");
    action = solution
      ? "Relancez le diagnostic avec la base " +
        solution +
        " (Ruby " +
        baseRubyVersion(solution) +
        ")."
      : REMEDIES[premier.code] ||
        "Corrigez le premier blocage ci-dessus puis relancez le diagnostic.";
  } else if (mode === "construction") {
    action = "Consultez le résultat de la construction ci-dessous.";
  } else if (mode === "installation") {
    action = "Vérifiez le résultat de la création du workflow ci-dessous.";
  } else if (mode === "local") {
    action = "Utilisez --installer pour ajouter .github/workflows/sandbox.yml au dépôt Rails.";
  } else {
    action =
      "Relancez Actions → Railsbox avec « Construire sans publier » pour tester la construction.";
  }
  lignes.push("**Prochaine étape**", "", action, "");
  if (mode !== "construction")
    lignes.push(
      "Ce diagnostic ne démarre pas Rails. Avant toute publication, retirez les secrets et les données réelles. Les sources seront lisibles et gh-pages sera remplacée.",
      "",
    );
  lignes.push(
    "<details><summary>Rapport complet et corrections</summary>",
    "",
    bloc(analyse.report),
    "",
    "</details>",
    "",
  );
  return { analyse, resume: lignes.join("\n"), code: blocages.length ? 1 : 0 };
}

async function main(args) {
  const [dossier, ...options] = args;
  const interne = options[0] === "--plan-ci";
  const installerMode = options.includes("--installer");
  const pos = options.indexOf("--base");
  const base = interne ? options[1] : pos < 0 ? DEFAULT_BASE : options[pos + 1];
  if (
    !dossier ||
    dossier.startsWith("--") ||
    (!interne &&
      (!STARTER_BASES.includes(base) ||
        options.some((o, i) => o !== "--installer" && i !== pos && (pos < 0 || i !== pos + 1))))
  ) {
    console.error(
      "Usage : node tools/demarrer.mjs <racine Rails> [--base " +
        STARTER_BASES.join("|") +
        "] [--installer]",
    );
    return dossier === "--help" ? 0 : 2;
  }
  const { analyse, resume, code } = await diagnostic(
    dossier,
    base,
    interne ? options[2] : "sandbox",
    interne ? options[3] || "diagnostic" : installerMode ? "installation" : "local",
  );
  if (interne) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, resume + "\n");
    console.error(analyse.report);
    if (!code) process.stdout.write(formatAssignments(analyse.args) + "\n");
  } else {
    console.log(resume.split("<details>")[0].replaceAll("*", "").replace("### ", "").trim());
    if (code || analyse.findings.some((f) => f.severity === "warning")) console.log(analyse.report);
    if (!code && installerMode) {
      installer(dossier, base);
      console.log(
        "Workflow créé. Relisez .github/workflows/sandbox.yml, ajoutez-le à la branche par défaut, puis lancez Actions → Railsbox sans cocher de case.",
      );
    }
  }
  return code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const message =
        error.code === "EEXIST"
          ? "sandbox.yml existe déjà. Aucun remplacement. Comparez-le avec docs/sandbox.yml."
          : "Analyse ou installation impossible. Vérifiez le dossier Rails et ses permissions.";
      console.error(message, error.message);
      if (process.argv[3] === "--plan-ci" && process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          "### Analyse impossible\n\n" + message + "\n",
        );
      process.exitCode = 2;
    });
}
