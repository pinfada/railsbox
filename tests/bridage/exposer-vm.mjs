// La coquille PUBLIÉE ne donne plus l'objet VM à la page (voir SECURITY.md).
// Cette mesure en a besoin : elle sonde la VM sans passer par le Service
// Worker. Comme elle pilote son propre navigateur, elle lève la condition dans
// la copie de main.js qu'ELLE charge, et nulle part ailleurs.
const CONDITION = "HOTES_LOCAUX.includes(location.hostname)";

/**
 * Sans effet sur une sandbox d'avant la condition : l'objet y est déjà exposé.
 * @param {import("@playwright/test").BrowserContext} contexte
 */
export async function exposerVm(contexte) {
  await contexte.route("**/main.js", async (route) => {
    const reponse = await route.fetch();
    const source = await reponse.text();
    await route.fulfill({ response: reponse, body: source.replace(CONDITION, "true") });
  });
}
