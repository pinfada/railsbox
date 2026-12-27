import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as attendre } from "node:timers/promises";

const fichiers = ["index.html", "disks/v86-config.json", "badge.svg"];

export function empreinte(contenus) {
  const hash = createHash("sha256");
  for (const contenu of contenus) hash.update(createHash("sha256").update(contenu).digest());
  return hash.digest("hex");
}

export function adressePages(depot) {
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(depot))
    throw new Error("Dépôt attendu sous la forme compte/nom.");
  const [compte, nom] = depot.split("/");
  if (nom === "." || nom === "..") throw new Error("Nom de dépôt invalide.");
  const domaine = compte.toLowerCase() + ".github.io";
  return "https://" + domaine + "/" + (nom.toLowerCase() === domaine ? "" : nom + "/");
}

export async function verifier(depot, reference, lire = fetch) {
  if (!/^[a-f0-9]{64}$/.test(reference))
    throw new Error("Empreinte de construction manquante ou invalide.");
  const url = adressePages(depot);
  const contenus = [];
  for (const chemin of fichiers) {
    try {
      const reponse = await lire(url + (chemin === "index.html" ? "" : chemin), {
        redirect: "manual",
        signal: AbortSignal.timeout(6000),
        cache: "no-store",
      });
      if (reponse.status !== 200) return "HTTP " + reponse.status + " sur " + chemin;
      contenus.push(new Uint8Array(await reponse.arrayBuffer()));
    } catch {
      return "Réponse indisponible pour " + chemin;
    }
  }
  return empreinte(contenus) === reference ? null : "Une autre version est encore servie";
}

export function bilan(depot, raison) {
  const url = adressePages(depot);
  if (raison)
    return [
      "## Publication en attente de vérification",
      "",
      raison + ".",
      "",
      "Ouvrez les [réglages Pages](https://github.com/" +
        depot +
        "/settings/pages). Vérifiez la source gh-pages, dossier / (root), ou le domaine personnalisé en cas de redirection. Attendez la fin du déploiement puis relancez uniquement le job en échec.",
      "",
      "Adresse attendue : " + url,
      "",
    ].join("\n");
  return [
    "## Fichiers de la démo vérifiés",
    "",
    "La page, la configuration et le badge correspondent à cette construction.",
    "",
    "**[Ouvrir la démo](" +
      url +
      ")** et tester une action dans un nouvel onglet avant de partager. Le démarrage de Rails reste à confirmer.",
    "",
    "### Badge à copier dans le README",
    "",
    "```markdown",
    "[![Try with railsbox](" + url + "badge.svg)](" + url + ")",
    "```",
    "",
  ].join("\n");
}

async function main(args) {
  const [depot, valeur] = args;
  if (depot === "--empreinte") {
    console.log(empreinte(fichiers.map((f) => readFileSync(join(valeur, f)))));
    return;
  }
  let raison;
  for (let i = 0; i < 9; i++) {
    if (i) await attendre(10000);
    raison = await verifier(depot, valeur);
    if (!raison || /^HTTP 3/.test(raison)) break;
  }
  console.log(bilan(depot, raison));
  if (raison) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
