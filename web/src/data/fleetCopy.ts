import {
  collection, getDocFromServer, getDocsFromServer, query, where, type DocumentData, type Query,
} from 'firebase/firestore';
import { getDownloadURL, ref } from 'firebase/storage';
import { docData } from './convert';
import { fb } from './firebase';
import { EQUIPMENT_SUBCOLLECTIONS, P, VEHICLE_SUBCOLLECTIONS } from './paths';
import { signal as connection } from './signal';
import {
  countRecords, dateStamp, photosToCopy, readme, receiptsToCopy, recordsJson, safeFileName, spreadsheets,
  type CopySummary, type EquipmentRecords, type FleetRecords, type VehicleRecords,
} from '../logic/fleetCopy';
import { fileTag } from '../logic/restore';
import type { ChecklistTemplate, Equipment, Fleet, Member, MemberContact, Vehicle } from '../logic/model';
import { vehicleName } from '../logic/model';
import { ZipBuilder } from '../logic/zip';

// "Download a Copy" (managers only): reads every record of the open fleet with the manager's own
// sign-in and builds one zip in the browser. Nothing is sent anywhere else.
// Always reads from the server, never this browser's saved copy, which may be incomplete.

async function readAll<T extends { id: string }>(q: Query<DocumentData>): Promise<T[]> {
  return (await getDocsFromServer(q)).docs.map((d) => docData<T>(d));
}

async function subcollections(parent: string[], names: string[]): Promise<Record<string, unknown[]>> {
  const [first, ...rest] = parent;
  const lists = await Promise.all(names.map((name) => readAll(collection(fb().db, first, ...rest, name))));
  return Object.fromEntries(names.map((name, i) => [name, lists[i]]));
}

async function readFleet(f: string, signal: AbortSignal, progress: (text: string) => void): Promise<FleetRecords> {
  const [fleet, members, contacts, invites, checklists, itemMoves, vehicles, equipment] = await Promise.all([
    getDocFromServer(P.fleet(f)).then((d) => docData<Fleet>(d)),
    readAll<Member>(P.members(f)), readAll<MemberContact>(P.contacts(f)),
    readAll<{ id: string }>(query(P.invites(), where('fleetId', '==', f))),
    readAll<ChecklistTemplate>(P.checklists(f)), readAll<{ id: string }>(P.itemMoves(f)),
    readAll<Vehicle>(P.vehicles(f)), readAll<Equipment>(P.equipmentCollection(f)),
  ]);
  vehicles.sort((a, b) => vehicleName(a).localeCompare(vehicleName(b), undefined, { numeric: true }));
  const data: FleetRecords = { fleet, members, contacts, invites, checklists, itemMoves, vehicles: [], equipment: [] };
  for (const [i, vehicle] of vehicles.entries()) {
    signal.throwIfAborted();
    progress(`Reading truck ${i + 1} of ${vehicles.length}…`);
    data.vehicles.push({ vehicle, ...await subcollections(['fleets', f, 'vehicles', vehicle.id], VEHICLE_SUBCOLLECTIONS) } as unknown as VehicleRecords);
  }
  progress('Reading chainsaws and ropes…');
  for (const item of equipment) {
    signal.throwIfAborted();
    data.equipment.push({ equipment: item, ...await subcollections(['fleets', f, 'equipment', item.id], EQUIPMENT_SUBCOLLECTIONS) } as unknown as EquipmentRecords);
  }
  return data;
}

async function downloadFile(path: string, signal: AbortSignal): Promise<Blob> {
  const url = await getDownloadURL(ref(fb().storage, path));
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`Download failed (${response.status}).`);
      return await response.blob();
    } catch (error) {
      if (signal.aborted || attempt === 2) throw error;
    }
  }
}

export interface FleetCopy { file: File; summary: CopySummary }

export async function makeFleetCopy(fleetId: string, photosWanted: boolean, signal: AbortSignal, progress: (text: string) => void): Promise<FleetCopy> {
  progress('Reading records…');
  const when = new Date();
  const data = await readFleet(fleetId, signal, progress);
  const zip = new ZipBuilder(when);
  const { photos, notUploaded } = photosToCopy(data);
  const summary: CopySummary = { records: countRecords(data), photos: 0, receipts: 0, photosWanted, missingPhotos: 0, notUploaded };
  const fileNames = new Map<string, string[]>();

  if (photosWanted) {
    const files = [...photos, ...receiptsToCopy(data)];
    const waiting = [...files];
    const worker = async () => {
      for (let file = waiting.shift(); file; file = waiting.shift()) {
        signal.throwIfAborted();
        let blob: Blob;
        try {
          blob = await downloadFile(file.path, signal);
        } catch {
          signal.throwIfAborted();
          // Don't count a photo as missing just because the phone lost its signal.
          if (!(await connection.check())) throw new Error('The connection dropped. Try again when you have signal.');
          summary.missingPhotos++;
          continue;
        }
        const name = await zip.add(`${file.name.slice(0, -4)}${fileTag(file.id, file.name)}`, blob);
        fileNames.set(file.recordId, [...(fileNames.get(file.recordId) ?? []), name]);
        if (file.name.startsWith('Receipts/')) summary.receipts++; else summary.photos++;
        progress(`Downloading photos: ${summary.photos + summary.receipts} of ${files.length}…`);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  progress('Putting it together…');
  for (const [name, text] of Object.entries(spreadsheets(data, fileNames))) await zip.add(`Spreadsheets/${name}`, text);
  await zip.add('All Records.json', recordsJson(data));
  await zip.add('Read Me.txt', readme(data.fleet.name, when, summary));
  signal.throwIfAborted();
  const name = `${safeFileName(data.fleet.name, 'Fleet')} copy ${dateStamp(when)}.zip`;
  return { file: new File([zip.finish()], name, { type: 'application/zip' }), summary };
}

/**
 * Hands the file over. On phones that can share it, this opens the share sheet (Save to Files,
 * Dropbox, Mail…), because websites added to the Home Screen can't download files the normal way.
 */
export async function saveFile(file: File) {
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
