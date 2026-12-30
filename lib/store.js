// Scans are kept in the phone's browser storage until they are deleted.

let database;

function open() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("card-scanner", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("scans", { keyPath: "id", autoIncrement: true });
      request.result.createObjectStore("photos");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function run(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const request = work(tx);
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const allScans = () => run(["scans"], "readonly", (tx) => tx.objectStore("scans").getAll());

export const addScan = (scan) => run(["scans"], "readwrite", (tx) => tx.objectStore("scans").add(scan));

export const saveScan = (scan) => run(["scans"], "readwrite", (tx) => tx.objectStore("scans").put(scan));

export const savePhoto = (id, bytes) => run(["photos"], "readwrite", (tx) => tx.objectStore("photos").put(bytes, id));

export const getPhoto = (id) => run(["photos"], "readonly", (tx) => tx.objectStore("photos").get(id));

export const deleteScan = (id) =>
  run(["scans", "photos"], "readwrite", (tx) => {
    tx.objectStore("scans").delete(id);
    tx.objectStore("photos").delete(id);
  });

export const deleteAll = () =>
  run(["scans", "photos"], "readwrite", (tx) => {
    tx.objectStore("scans").clear();
    tx.objectStore("photos").clear();
  });
