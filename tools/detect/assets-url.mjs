// Seules les nouvelles bases ont une branche dédiée. Les sandboxes qui
// épinglent les précédentes continuent à lire les mêmes URL sur Pages.
import { pathToFileURL } from "node:url";

const revisions = new Map([
  ["3.4", "base-3.4"],
  ["4.0", "base-4.0"],
  ["4.0.10", "base-4.0.10"],
]);

/** @param {string} base */
export function assetsRoot(base) {
  const ref = revisions.get(base);
  return ref
    ? "https://raw.githubusercontent.com/pinfada/railsbox-assets/" + ref
    : "https://pinfada.github.io/railsbox-assets";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(assetsRoot(process.argv[2]));
}
