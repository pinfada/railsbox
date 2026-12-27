// Seules les nouvelles bases ont une branche dédiée. Les sandboxes qui
// épinglent les précédentes continuent à lire les mêmes URL sur Pages.
import { pathToFileURL } from "node:url";

// Les URL complètes désignent les commits publics du dépôt d’artefacts.
const sources = new Map([
  [
    "3.4",
    "https://raw.githubusercontent.com/pinfada/railsbox-assets/a564c25b6f45e1a427106556e44b2c1d180eaa8a",
  ],
  [
    "4.0",
    "https://raw.githubusercontent.com/pinfada/railsbox-assets/58c9090daa14e0ab4afa694afc88d575f19c78ae",
  ],
  [
    "4.0.10",
    "https://raw.githubusercontent.com/pinfada/railsbox-assets/132472639b40e6247bd56161bcf3b561e2544092",
  ],
]);

/** @param {string} base */
export function assetsRoot(base) {
  return sources.get(base) ?? "https://pinfada.github.io/railsbox-assets";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(assetsRoot(process.argv[2]));
}
