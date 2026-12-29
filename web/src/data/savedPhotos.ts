import { getDownloadURL, ref } from 'firebase/storage';
import { fb } from './firebase';
import { signal } from './signal';
import { photosToRemove } from '../logic/logic';

// Copies of uploaded defect photos kept on the phone, so they can be seen without signal
// (PhotoCache.swift). Photos viewed or uploaded here are kept; the least recently viewed are
// removed once they pass LIMIT_BYTES, photos of open problems last.
//
// Downloading a photo's contents needs the storage bucket to allow this website
// (firebase/storage-cors.json, applied by the Deploy Firebase Rules workflow). Without that,
// photos still show from the internet but aren't kept.

interface SavedPhoto { path: string; blob: Blob; used: number }

const DB_NAME = 'jalopies-saved-photos';
const STORE = 'photos';
const LIMIT_BYTES = 100 * 1024 * 1024;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'path' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => { resolve(request.result); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
    tx.onabort = () => { reject(tx.error); db.close(); };
  });
}

class SavedPhotos {
  private kept = new Set<string>();
  /** Sizes and last use, so checking the limit doesn't read every photo. Loaded on first use. */
  private index?: Promise<Map<string, { size: number; used: number }>>;

  private getIndex() {
    this.index ??= withStore<SavedPhoto[]>('readonly', (s) => s.getAll() as IDBRequest<SavedPhoto[]>)
      .then((all) => new Map(all.map((p) => [p.path, { size: p.blob.size, used: p.used }])))
      .catch(() => new Map());
    return this.index;
  }

  /** Photos of open problems, which are removed last. */
  keep(paths: string[]) { this.kept = new Set(paths); }

  /** Makes sure there's a saved copy. */
  async save(path: string) {
    if (!(await this.getIndex()).has(path)) await this.show(path);
  }

  /** An address to show a photo from: the saved copy, or a download (which is then saved). */
  async show(path: string): Promise<string> {
    const saved = await withStore<SavedPhoto | undefined>('readonly', (s) => s.get(path)).catch(() => undefined);
    if (saved) {
      await this.store(path, saved.blob);
      return URL.createObjectURL(saved.blob);
    }
    // Firebase would keep trying for two minutes.
    if (!signal.online) throw new Error('No connection.');
    const url = await getDownloadURL(ref(fb().storage, path));
    const blob = await fetch(url).then((r) => (r.ok ? r.blob() : undefined)).catch(() => undefined);
    if (!blob) return url;
    await this.store(path, blob);
    return URL.createObjectURL(blob);
  }

  async store(path: string, blob: Blob) {
    const used = Date.now();
    try {
      const index = await this.getIndex();
      await withStore('readwrite', (s) => s.put({ path, blob, used } satisfies SavedPhoto));
      index.set(path, { size: blob.size, used });
      const sizes = [...index].map(([p, info]) => ({ path: p, ...info }));
      for (const old of photosToRemove(sizes, this.kept, LIMIT_BYTES)) {
        await withStore('readwrite', (s) => s.delete(old));
        index.delete(old);
      }
    } catch { /* out of space or similar: the photo still shows from the internet */ }
  }

  async clear() {
    await withStore('readwrite', (s) => s.clear()).catch(() => undefined);
    this.index = undefined;
  }
}

export const savedPhotos = new SavedPhotos();
