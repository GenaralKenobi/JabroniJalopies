import { doc, increment, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { getDownloadURL, getMetadata, ref, uploadBytes } from 'firebase/storage';
import { fb } from './firebase';
import type { FleetStore } from './fleet';
import { P, newId } from './paths';
import { matchFiles, parseCopy, type RestoreFile, type RestorePreview } from '../logic/restore';
import { readZip } from '../logic/zip';

// "Restore From a Copy" (managers only). The website sends the copy's records to the server, which
// compares them with the app and writes what the manager picks (firebase/functions/restore.js).

export interface Restore {
  id: string;
  /** checking → comparing → ready → confirmed → restoring → done, or failed */
  status: 'checking' | 'comparing' | 'ready' | 'confirmed' | 'restoring' | 'done' | 'failed';
  fileName: string;
  undoOf?: string;
  requestedByName: string;
  requestedAt?: Date;
  confirmedAt?: Date;
  doneAt?: Date;
  missing?: number;
  changed?: number;
  added?: number;
  replaced?: number;
  failed?: number;
  error?: string;
}

const RECORDS = 'All Records.json';
/** The server allows itself 9 minutes, so one still busy after this has stopped. */
const STOPPED_MS = 11 * 60_000;
/** The files of a restore are deleted after 30 days. */
export const UNDO_DAYS = 29;

export const isBusy = (r: Restore) => ['checking', 'comparing', 'confirmed', 'restoring'].includes(r.status);
export const hasStopped = (r: Restore) => isBusy(r) && Date.now() - ((r.confirmedAt ?? r.requestedAt)?.getTime() ?? Date.now()) > STOPPED_MS;

interface Picked { name: string; read(): Promise<Blob> }
/** Photos in the zip that was chosen, kept until the website is closed. */
const photosOf = new Map<string, Picked[]>();
export const photosInZip = (restoreId: string) => photosOf.get(restoreId) ?? [];

const isZip = (file: File) => /\.zip$/i.test(file.name) || file.type.includes('zip');

const file = (fleetId: string, id: string, name: string) => ref(fb().storage, `fleets/${fleetId}/restores/${id}/${name}.restore.json`);
const upload = (fleetId: string, id: string, name: string, text: string) =>
  uploadBytes(file(fleetId, id, name), new Blob([text], { type: 'application/json' }), { contentType: 'application/json' });

async function create(fleet: FleetStore, id: string, more: { fileName: string; undoOf?: string }) {
  await setDoc(doc(P.restores(fleet.fleetId), id), {
    status: 'checking', requestedBy: fleet.uid, requestedByName: fleet.myName, requestedAt: serverTimestamp(), ...more,
  });
  return id;
}

/** Sends the copy to be compared. Resolves to the restore's id. */
export async function startRestore(fleet: FleetStore, copy: File): Promise<string> {
  let text: string;
  let photos: Picked[] = [];
  if (isZip(copy)) {
    const entries = (await readZip(copy)).filter((e) => !e.name.startsWith('__MACOSX/'));
    const records = entries.find((e) => e.name.split('/').at(-1) === RECORDS);
    if (!records) throw new Error('That zip has no records in it. Choose one from Daily Copies or Monthly Copies.');
    text = await (await records.read()).text();
    photos = entries.filter((e) => /\.(jpg|pdf)$/i.test(e.name));
  } else {
    text = await copy.text();
  }
  parseCopy(text); // a wrong file is refused here, before anything is sent
  const id = newId();
  await upload(fleet.fleetId, id, 'source', text);
  photosOf.set(id, photos);
  return create(fleet, id, { fileName: copy.name.slice(0, 200) });
}

export const undoRestore = (fleet: FleetStore, restore: Restore) =>
  create(fleet, newId(), { fileName: `Undo: ${restore.fileName}`.slice(0, 200), undoOf: restore.id });

export async function loadPreview(fleetId: string, id: string): Promise<RestorePreview> {
  const response = await fetch(await getDownloadURL(file(fleetId, id, 'preview')));
  if (!response.ok) throw new Error("Couldn't load the list. Try again.");
  return await response.json() as RestorePreview;
}

export async function confirmRestore(fleet: FleetStore, id: string, chosen: string[]) {
  try {
    await upload(fleet.fleetId, id, 'choice', JSON.stringify({ restore: chosen }));
  } catch (error) {
    // Sent before, but the last step didn't get through. It can't be replaced, so start again.
    if ((error as { code?: string }).code === 'storage/unauthorized') throw new Error("That didn't go through last time. Choose the zip again.");
    throw error;
  }
  await updateDoc(doc(P.restores(fleet.fleetId), id), { status: 'confirmed', confirmedBy: fleet.uid, confirmedAt: serverTimestamp() });
}

/** Turns what a manager picked (photos, PDFs, or zips of them, as Dropbox makes for a folder) into single files. */
export async function openPicked(files: File[]): Promise<Picked[]> {
  const lists = await Promise.all(files.map(async (f): Promise<Picked[]> => (isZip(f)
    ? (await readZip(f)).filter((e) => !e.name.startsWith('__MACOSX/')) : [{ name: f.name, read: async () => f }])));
  return lists.flat();
}

/** Uploads the missing photos and receipts found among `picked`. Resolves to the paths that are back. */
export async function restoreFiles(fleetId: string, missing: RestoreFile[], picked: Picked[], progress: (done: number, of: number) => void): Promise<string[]> {
  const matches = matchFiles(missing, picked);
  const waiting = [...matches];
  const back: string[] = [];
  let photos = 0;
  let bytes = 0;
  let problem: unknown;
  progress(0, matches.length);
  const worker = async () => {
    for (let match = waiting.shift(); match; match = waiting.shift()) {
      try {
        const blob = new Blob([await match.from.read()], { type: match.file.type });
        const target = ref(fb().storage, match.file.path);
        const isNew = await uploadBytes(target, blob, { contentType: match.file.type }).then(() => true, async (error) => {
          // Files already there can't be replaced, so this one came back earlier.
          if (error.code !== 'storage/unauthorized' || !(await getMetadata(target).catch(() => undefined))) throw error;
          return false;
        });
        back.push(match.file.path);
        if (isNew && match.file.type === 'image/jpeg') { photos++; bytes += blob.size; }
        progress(back.length, matches.length);
      } catch (error) {
        problem = error;
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (photos) await updateDoc(P.fleet(fleetId), { 'usage.photoBytes': increment(bytes), 'usage.photoCount': increment(photos) }).catch(() => undefined);
  if (problem && !back.length) throw problem;
  return back;
}
