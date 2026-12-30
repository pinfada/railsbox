// La copie DURABLE du bocal à cookies (IndexedDB), et son effacement.
//
// Partagé parce que deux parties l'effacent. Le Service Worker la tient. La
// coquille l'efface aussi, au démarrage d'une distribution privée : un worker
// d'une version antérieure peut encore piloter la page, et il ne connaît pas
// cette consigne.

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
 * @param {IDBDatabase} db
 * @param {string} cle racine de publication
 * @returns {Promise<void>}
 */
export function effacerBocal(db, cle) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(MAGASIN_BOCAUX, "readwrite");
    transaction.objectStore(MAGASIN_BOCAUX).delete(cle);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
