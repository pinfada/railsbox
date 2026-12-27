/**
 * Seul le GET initial est rejoué, jamais les navigations du visiteur.
 * Le marqueur est produit par la page d'erreur du pont, pas par Rails.
 * @param {EventTarget & {src: string, contentDocument: {body: {dataset: { [key:string]: string | undefined }}} | null}} cadre
 * @param {string} url
 * @param {{attente: (essai:number)=>void, succes: ()=>void, echec: (reprendre:()=>void)=>void}} actions
 */
export function ouvrirApplication(cadre, url, actions) {
  let reprises = 0;
  function ouvrir() {
    cadre.addEventListener("load", verifier, { once: true });
    cadre.src = url;
  }
  function verifier() {
    const doc = cadre.contentDocument;
    if (doc?.body?.dataset.railsboxErreur !== "502") {
      actions.succes();
      return;
    }
    if (reprises === 2) {
      actions.echec(ouvrir);
      return;
    }
    reprises++;
    actions.attente(reprises);
    setTimeout(ouvrir, reprises * 1500);
  }
  ouvrir();
}
