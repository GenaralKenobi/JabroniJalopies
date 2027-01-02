import { doc, increment, onSnapshot, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { getDownloadURL, getMetadata, ref, uploadBytes } from 'firebase/storage';
import { docData } from './convert';
import { fb, usingEmulator } from './firebase';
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

const STEPS: Restore['status'][] = ['checking', 'comparing', 'ready', 'confirmed', 'restoring', 'done', 'failed'];

/** The fields of a restore as Firestore's web address gives them: { status: { stringValue: 'done' }, … } */
function fromRest(id: string, fields: Record<string, Record<string, string>>): Restore {
  return Object.fromEntries([['id', id], ...Object.entries(fields).map(([key, value]) => {
    const [[type, v]] = Object.entries(value);
    return [key, type === 'timestampValue' ? new Date(v) : type === 'integerValue' ? Number(v) : v];
  })]) as Restore;
}

async function askOnce(fleetId: string, id: string): Promise<Restore | undefined> {
  const { app, auth } = fb();
  const host = usingEmulator ? `http://${window.location.hostname || '127.0.0.1'}:8080` : 'https://firestore.googleapis.com';
  const path = `v1/projects/${app.options.projectId}/databases/(default)/documents/fleets/${fleetId}/restores/${id}`;
  const response = await fetch(`${host}/${path}`, {
    headers: { Authorization: `Bearer ${await auth.currentUser?.getIdToken()}` }, cache: 'no-store', signal: AbortSignal.timeout(5000),
  });
  return response.ok ? fromRest(id, (await response.json()).fields) : undefined;
}

const ASK_MS = 3000;

/**
 * Follows a restore. Firestore's live connection can go quiet for a minute or so on a phone that was in
 * another app for a moment, so while the server is working this also asks directly every few seconds.
 */
export function watchRestore(fleetId: string, id: string, next: (restore: Restore | null) => void, failed: (error: unknown) => void): () => void {
  let latest: Restore | undefined;
  let ended = false;
  const take = (restore: Restore, live: boolean) => {
    // Whichever way is slower mustn't turn the page back, except when the server refused the confirmation.
    const refused = live && latest?.status === 'confirmed' && restore.status === 'ready';
    if (ended || (latest && !refused && STEPS.indexOf(restore.status) < STEPS.indexOf(latest.status))) return;
    latest = restore;
    next(restore);
  };
  const ask = () => {
    if (latest && isBusy(latest) && document.visibilityState === 'visible') askOnce(fleetId, id).then((r) => { if (r) take(r, false); }, () => undefined);
  };
  const stop = onSnapshot(doc(P.restores(fleetId), id), (snapshot) => {
    if (snapshot.exists()) take(docData<Restore>(snapshot), true); else if (!latest) next(null);
  }, failed);
  const timer = setInterval(ask, ASK_MS);
  document.addEventListener('visibilitychange', ask);
  return () => { ended = true; stop(); clearInterval(timer); document.removeEventListener('visibilitychange', ask); };
}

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
  if (photos) updateDoc(P.fleet(fleetId), { 'usage.photoBytes': increment(bytes), 'usage.photoCount': increment(photos) }).catch(() => undefined);
  if (problem && !back.length) throw problem;
  return back;
}
