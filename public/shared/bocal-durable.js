// La copie DURABLE du bocal à cookies (IndexedDB), et son effacement.
//
// Partagé parce que deux parties y touchent : le Service Worker l'écrit et la
// relit, la page l'efface dans une distribution privée (voir cookies-prives.js).

const BASE = "railsbox-cookies";
/** Magasin d'objets : un bocal par racine de publication. */
export const MAGASIN_BOCAUX = "jars";

/** @returns {Promise<IDBDatabase>} */
export function ouvrirBocaux() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(BASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(MAGASIN_BOCAUX);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Efface la copie durable, et la rend : l'appelant peut encore la tenir en mémoire.
 * @param {IDBDatabase} db
 * @param {string} cle racine de publication
 * @returns {Promise<unknown>} ce qui était gardé
 */
export function retirerBocal(db, cle) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(MAGASIN_BOCAUX, "readwrite");
    const magasin = transaction.objectStore(MAGASIN_BOCAUX);
    const lecture = magasin.get(cle);
    magasin.delete(cle);
    transaction.oncomplete = () => resolve(lecture.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
