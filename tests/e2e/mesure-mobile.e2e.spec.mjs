// Contrôle de l'instrument uniquement. Aucun temps de ce test n'est une mesure mobile.
import { test, expect } from "@playwright/test";
import { mesurerVisite } from "../../tools/mesurer-mobile.mjs";

test("le chronomètre attend le contenu de la VM puis lit les trois réponses", async ({ page }) => {
  let lectures = 0;
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    let body = '<iframe id="app-frame" src="app/"></iframe>';
    if (url.pathname.endsWith("/app/"))
      body = '<body><script>setTimeout(()=>document.body.textContent="Posts",150)</script></body>';
    if (url.pathname.endsWith("/app/posts")) {
      lectures++;
      body = "Posts";
    }
    return route.fulfill({ contentType: "text/html", body });
  });
  const result = await mesurerVisite(page);
  expect(result.visibleMs).toBeGreaterThanOrEqual(140);
  expect(result.lecturesMs).toHaveLength(3);
  expect(lectures).toBe(3);
});

test("une erreur de la VM ne donne pas une durée de démarrage", async ({ page }) => {
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: '<section id="diagnostic">Erreur</section>' }),
  );
  await expect(mesurerVisite(page)).rejects.toThrow("échec du démarrage");
});
