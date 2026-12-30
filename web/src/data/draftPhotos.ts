// Photos attached to something that hasn't been sent yet (a saved checklist or a half-typed problem
// report), kept in the browser's IndexedDB. Once it's sent, photos.ts keeps its own copies.

function draftPhotos(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('jalopies-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function change(run: (store: IDBObjectStore) => void) {
  const db = await draftPhotos();
  await new Promise<void>((resolve) => {
    const tx = db.transaction('photos', 'readwrite');
    run(tx.objectStore('photos'));
    tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); tx.onabort = () => resolve();
  });
  db.close();
}

export const putDraftPhoto = (id: string, blob: Blob) => change((store) => { store.put(blob, id); });

export async function getDraftPhoto(id: string): Promise<Blob | undefined> {
  const db = await draftPhotos();
  const blob = await new Promise<Blob | undefined>((resolve) => {
    const request = db.transaction('photos').objectStore('photos').get(id);
    request.onsuccess = () => resolve(request.result as Blob | undefined);
    request.onerror = () => resolve(undefined);
  });
  db.close();
  return blob;
}

export async function deleteDraftPhotos(ids: string[]) {
  if (ids.length) await change((store) => ids.forEach((id) => store.delete(id)));
}

export const clearDraftPhotos = () => change((store) => { store.clear(); });
