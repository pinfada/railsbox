// Le serveur de développement livre public/ sans contrôle d'accès, disques
// construits compris. Il ne doit donc répondre qu'à CETTE machine tant qu'on ne
// lui demande pas autre chose.
//
// Éprouvé avec le vrai serve.mjs et de vraies connexions : une adresse d'écoute
// oubliée à l'appel de `listen()` ne se voit dans aucune fonction pure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const RACINE = fileURLToPath(new URL("..", import.meta.url));

/** Adresse IPv4 par laquelle le réseau voit cette machine, s'il y en a une. */
const ADRESSE_RESEAU = Object.values(networkInterfaces())
  .flat()
  .find((carte) => carte && !carte.internal && carte.family === "IPv4")?.address;
const SANS_RESEAU = ADRESSE_RESEAU ? false : "cette machine n'a aucune adresse de réseau";

async function portLibre() {
  const sonde = createServer().listen(0, "127.0.0.1");
  await once(sonde, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (sonde.address());
  sonde.close();
  await once(sonde, "close");
  return port;
}

/**
 * Lance serve.mjs et rend son port et ce qu'il annonce au démarrage.
 * @param {import("node:test").TestContext} contexte
 * @param {string} [hote] valeur de HOST, absente par défaut
 */
async function lancer(contexte, hote) {
  const port = await portLibre();
  const env = { ...process.env, PORT: String(port), HOST: hote ?? "" };
  const serveur = spawn(process.execPath, ["serve.mjs"], { cwd: RACINE, env });
  contexte.after(() => serveur.kill());
  const [annonce] = await once(serveur.stdout, "data");
  return { port, annonce: String(annonce) };
}

/** @param {string | undefined} hote @param {number} port */
async function repond(hote, port) {
  try {
    return (await fetch(`http://${hote}:${port}/shared/version.js`)).status;
  } catch (erreur) {
    return /** @type {any} */ (erreur).cause?.code ?? "échec";
  }
}

test("par défaut, le serveur ne répond qu'à cette machine", { skip: SANS_RESEAU }, async (t) => {
  const { port, annonce } = await lancer(t);
  assert.equal(await repond("127.0.0.1", port), 200);
  assert.equal(await repond(ADRESSE_RESEAU, port), "ECONNREFUSED");
  assert.doesNotMatch(annonce, /réseau/);
});

test("HOST élargit l'écoute, et le serveur le dit", { skip: SANS_RESEAU }, async (t) => {
  const { port, annonce } = await lancer(t, "0.0.0.0");
  assert.equal(await repond(ADRESSE_RESEAU, port), 200);
  assert.match(annonce, /ouvert au réseau/i);
});
