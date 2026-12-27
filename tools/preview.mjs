// La capture est volontaire : aucune page de session n'est publiée automatiquement.
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , application, publication] = process.argv;
const source = join(application, "railsbox-preview.jpg");
const stat = lstatSync(source, { throwIfNoEntry: false });
if (stat) {
  if (!stat.isFile() || stat.size > 200 * 1024)
    throw Error("railsbox-preview.jpg : fichier JPEG de 200 Kio maximum attendu");
  const bytes = readFileSync(source);
  if (!bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    throw Error("railsbox-preview.jpg : JPEG attendu");
  const index = join(publication, "index.html");
  const html = readFileSync(index, "utf8");
  const marker = "<!-- railsbox-preview -->";
  if (!html.includes(marker)) throw Error("Emplacement de l’aperçu absent");
  writeFileSync(join(publication, "railsbox-preview.jpg"), bytes);
  writeFileSync(
    index,
    html.replace(
      marker,
      '<div id="apercu"><img src="railsbox-preview.jpg" fetchpriority="high" alt="Aperçu statique de l’application"><span>Aperçu · Démarrage en cours</span></div>',
    ),
  );
}
