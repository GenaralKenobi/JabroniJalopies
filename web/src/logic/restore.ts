// Compares a copy's "All Records.json" with what's in the app now, to work out what can be put back.
// Shared by the website and the restore function (firebase/functions/restore.js).
import { dateStamp, photosToCopy, receiptsToCopy, type FleetRecords } from './fleetCopy';
import {
  chainLogLabel, equipmentName, reminderTitle, serviceTitle, vehicleName,
  type ChainLog, type Defect, type Inspection, type LengthChange, type Reminder, type ServiceRecord, type TruckItem,
} from './model';

export class RestoreError extends Error {}

type Data = Record<string, unknown>;

/** Something to put back. `id` is where it's kept, below the fleet. */
export interface RestoreItem {
  id: string;
  /** The truck or equipment it belongs to, or "Checklists". */
  owner: string;
  label: string;
  /** Missing from the app, or there but different. */
  state: 'missing' | 'changed';
  /** For a changed one: what's different, and the restore that last wrote it, if any (for undoing that one). */
  changes?: string[];
  restoreId?: string;
}

/** A photo or receipt whose record is in the copy but whose file is gone from the app. */
export interface RestoreFile { path: string; tag: string; name: string; recordId: string; type: 'image/jpeg' | 'application/pdf' }

export interface RestorePreview {
  items: RestoreItem[];
  files: RestoreFile[];
  /** People who were in the fleet when the copy was made, but aren't now. */
  people: string[];
}

/** One record of the copy, ready to be written. */
export interface CopyRecord { id: string; owner: string; label: string; data: Data }

/** The end of a photo's or receipt's file name, which is how it's recognised. */
export const fileTag = (id: string, name: string) => ` (${id.slice(0, 8)})${name.slice(-4)}`;

const RESTORED = ['restoredAt', 'restoredBy', 'restoreId'];
/** Fields that change by themselves in everyday use. They don't count as a change and are never put back over newer ones. */
export const KEPT: Record<string, string[]> = {
  vehicles: ['summary', 'odometer', 'odometerUpdatedAt', 'odometerUpdatedBy', 'checklistState', 'checklistPlans', 'updatedAt'],
  equipment: ['summary', 'updatedAt'],
  chains: ['changes', 'updatedAt'],
  checklists: ['updatedAt'],
  contents: ['updatedAt', 'updatedBy', 'updatedByName'],
  defects: ['updatedAt'],
};
/** Kinds that are only put back when missing: they move on by themselves, or can't be edited anyway. */
const ONLY_MISSING = new Set(['checklistState', 'receipts']);

const collectionOf = (id: string) => id.split('/').at(-2)!;

const isObject = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): Data[] => (Array.isArray(value) ? value.filter(isObject) : []);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[^/]{1,200}$/.test(id) && !/^\.\.?$|^__.*__$/.test(id);

const VEHICLE_PARTS = ['reminders', 'services', 'costs', 'inspections', 'defects', 'chains', 'chainLogs', 'checklistState', 'contents', 'receipts'] as const;
const EQUIPMENT_PARTS = ['defects', 'lengthChanges'] as const;
const FLEET_PARTS = ['members', 'contacts', 'invites', 'checklists', 'itemMoves'] as const;

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
/** Times are saved as text in the copy. */
function withDates(value: unknown): unknown {
  if (typeof value === 'string') return ISO.test(value) ? new Date(value) : value;
  if (Array.isArray(value)) return value.map(withDates);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, withDates(v)]));
  return value;
}

/** Reads "All Records.json". Anything that isn't in the shape the app writes is left out. */
export function parseCopy(text: string): FleetRecords {
  let raw: unknown;
  try { raw = withDates(JSON.parse(text)); } catch { throw new RestoreError("That file can't be read. Choose a zip from Daily Copies or Monthly Copies."); }
  if (!isObject(raw) || !isObject(raw.fleet) || !validId(raw.fleet.id) || !Array.isArray(raw.vehicles) || !Array.isArray(raw.equipment)) {
    throw new RestoreError("That isn't a copy of a fleet's records. Choose a zip from Daily Copies or Monthly Copies.");
  }
  const records = (value: unknown) => list(value).filter((r) => validId(r.id));
  const groups = (value: unknown, main: string, parts: readonly string[]) => list(value)
    .filter((group) => isObject(group[main]) && validId((group[main] as Data).id))
    .map((group) => ({ [main]: group[main], ...Object.fromEntries(parts.map((part) => [part, records(group[part])])) }));
  return {
    fleet: raw.fleet,
    ...Object.fromEntries(FLEET_PARTS.map((part) => [part, records(raw[part])])),
    vehicles: groups(raw.vehicles, 'vehicle', VEHICLE_PARTS),
    equipment: groups(raw.equipment, 'equipment', EQUIPMENT_PARTS),
  } as unknown as FleetRecords;
}

/** The same copy for another (new) fleet: photos are kept under the fleet's id. */
export function moveToFleet(copy: FleetRecords, fleetId: string): FleetRecords {
  const from = `fleets/${copy.fleet.id}/`;
  const change = (value: unknown): unknown => {
    if (typeof value === 'string') return value.startsWith(from) ? `fleets/${fleetId}/${value.slice(from.length)}` : value;
    if (Array.isArray(value)) return value.map(change);
    if (isObject(value) && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, change(v)]));
    }
    return value;
  };
  const moved = change(copy) as FleetRecords;
  return { ...moved, fleet: { ...moved.fleet, id: fleetId } };
}

const day = (value: unknown) => (value instanceof Date ? `, ${dateStamp(value)}` : '');

/**
 * Every record that can be put back. People, invites and the fleet itself aren't: someone who was
 * removed must be invited again, not let back in by a file.
 */
export function restorable(copy: FleetRecords): CopyRecord[] {
  const out: CopyRecord[] = [];
  const add = (id: string, owner: string, label: string, record: object) => {
    const { id: _id, ...data } = record as Data;
    out.push({ id, owner, label, data });
  };
  for (const c of copy.checklists) add(`checklists/${c.id}`, 'Checklists', c.name || 'Checklist', c);
  for (const v of copy.vehicles) {
    const owner = vehicleName(v.vehicle);
    const at = `vehicles/${v.vehicle.id}`;
    const services = new Map(v.services.map((s) => [s.id, s]));
    const each = <T extends { id: string }>(part: typeof VEHICLE_PARTS[number], label: (r: T) => string) => {
      for (const r of v[part] as unknown as T[]) add(`${at}/${part}/${r.id}`, owner, label(r), r);
    };
    add(at, owner, 'The truck and its specs', v.vehicle);
    each<Reminder>('reminders', (r) => `Maintenance reminder: ${reminderTitle(r)}`);
    each<ServiceRecord>('services', (r) => `Service: ${serviceTitle(r)}${day(r.date)}`);
    each<{ id: string; amount?: number }>('costs', (r) => {
      const service = services.get(r.id);
      return `Cost: ${service ? `${serviceTitle(service)}${day(service.date)}` : 'service'}${typeof r.amount === 'number' ? `, $${r.amount.toFixed(2)}` : ''}`;
    });
    each<Inspection>('inspections', (r) => `Completed checklist: ${r.checklistName || 'Checklist'}${day(r.completedAt)}`);
    each<Defect>('defects', (r) => `Problem: ${r.title || 'Problem'}${day(r.reportedAt)}`);
    each('chains', () => 'Chain sizes and counts');
    each<ChainLog>('chainLogs', (r) => `Chain log: ${chainLogLabel[r.kind] ?? 'Chains'}${day(r.loggedAt)}`);
    each('checklistState', () => 'When checklist items were last done');
    each<TruckItem>('contents', (r) => `Item on the truck: ${r.name || 'Item'}`);
    each<{ id: string; createdAt?: Date }>('receipts', (r) => `Receipt${day(r.createdAt)}`);
  }
  for (const e of copy.equipment) {
    const owner = equipmentName(e.equipment);
    const at = `equipment/${e.equipment.id}`;
    add(at, owner, `The ${e.equipment.type === 'rope' ? 'rope' : 'chainsaw'} itself`, e.equipment);
    for (const d of e.defects as Defect[]) add(`${at}/defects/${d.id}`, owner, `Problem: ${d.title || 'Problem'}${day(d.reportedAt)}`, d);
    for (const c of e.lengthChanges as LengthChange[]) add(`${at}/lengthChanges/${c.id}`, owner, `Rope shortened${day(c.submittedAt)}`, c);
  }
  return out;
}

/** The same text for the same content, whatever order the fields are in. */
function stable(value: unknown): string {
  if (value instanceof Uint8Array) return stable(btoa(Array.from(value, (b) => String.fromCharCode(b)).join('')));
  if (value instanceof Date) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stable(v ?? null)).join()}]`;
  if (isObject(value)) return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join()}}`;
  return JSON.stringify(value) ?? 'null';
}

function describe(value: unknown): string | undefined {
  if (value == null || value === '') return 'blank';
  if (value instanceof Date) return dateStamp(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string' && !(value.length > 200 && !value.includes(' '))) return `“${value.length > 40 ? `${value.slice(0, 40)}…` : value}”`;
  return undefined;
}

/** What's different, as "License plate: now “A”, was “B”". */
function differences(kind: string, before: Data, now: Data): string[] {
  const ignored = new Set([...(KEPT[kind] ?? []), ...RESTORED, 'expireAt', 'deletedAt', 'id']);
  return [...new Set([...Object.keys(before), ...Object.keys(now)])]
    .filter((key) => !ignored.has(key) && stable(before[key]) !== stable(now[key]))
    .map((key) => {
      if (key === 'deletedBy' && now[key]) return 'It was deleted since then';
      const words = key.replace(/([A-Z])/g, ' $1').toLowerCase().trim();
      const name = words[0].toUpperCase() + words.slice(1);
      const [a, b] = [describe(now[key]), describe(before[key])];
      return a && b ? `${name}: now ${a}, was ${b}` : name;
    });
}

/** What's in the copy but not in the app, or different there. */
export function compare(copy: FleetRecords, live: FleetRecords, now = new Date()): RestoreItem[] {
  const current = new Map(restorable(live).map((r) => [r.id, r]));
  // Something moved to another truck since then isn't missing.
  const contents = new Set([...current.keys()].filter((id) => collectionOf(id) === 'contents').map((id) => id.split('/').at(-1)));
  // A deleted receipt holds the services it added, so they aren't missing either.
  const withReceipt = new Set(live.vehicles.flatMap((v) => v.receipts.filter((r) => r.status === 'deleted').flatMap((r) => r.serviceIds ?? [])));
  const items: RestoreItem[] = [];
  for (const { id, owner, label, data } of restorable(copy)) {
    const kind = collectionOf(id);
    const there = current.get(id);
    if (!there) {
      if (data.expireAt instanceof Date && data.expireAt <= now) continue; // past the 5 years records are kept
      if (kind === 'contents' && contents.has(id.split('/').at(-1))) continue;
      if ((kind === 'services' || kind === 'costs') && withReceipt.has(id.split('/').at(-1)!)) continue;
      items.push({ id, owner, label, state: 'missing' });
    } else if (!ONLY_MISSING.has(kind)) {
      const changes = differences(kind, data, there.data);
      if (changes.length) items.push({ id, owner, label, state: 'changed', changes, ...(typeof there.data.restoreId === 'string' && { restoreId: there.data.restoreId }) });
    }
  }
  return items;
}

/** What to write to put a record back. A changed one keeps the newer values of fields that change by themselves. */
export function restoredData(record: CopyRecord, live?: Data): Data {
  const kind = collectionOf(record.id);
  const data = { ...record.data };
  for (const key of RESTORED) delete data[key];
  if (live) {
    for (const key of KEPT[kind] ?? []) {
      if (live[key] === undefined) delete data[key]; else data[key] = live[key];
    }
  }
  // Someone wants a receipt that was deleted and erased. The server puts its services back too.
  if (kind === 'receipts' && data.status === 'deleted') {
    data.status = data.statusBefore;
    for (const key of ['statusBefore', 'deletedBy', 'deletedByName', 'deletedAt']) delete data[key];
  }
  // The server would start reading it again before its PDF is back. A manager can still tap Try Again.
  if (kind === 'receipts' && ['waiting', 'reading'].includes(data.status as string)) data.status = 'failed';
  return data;
}

/** The photos and receipts in the copy whose files aren't in the app any more (`exists` says which are). */
export function missingFiles(copy: FleetRecords, exists: (path: string) => boolean): RestoreFile[] {
  const records = new Map(restorable(copy).map((r) => [r.id, r]));
  return [...photosToCopy(copy).photos, ...receiptsToCopy(copy)].flatMap(({ id, path, name }) => {
    // fleets/{fleet}/vehicles/{truck}/defects/{problem}/{photo}.jpg: the file is kept under its record.
    const recordId = path.split('/').slice(2, -1).join('/');
    if (!path.startsWith(`fleets/${copy.fleet.id}/`) || !records.has(recordId) || exists(path)) return [];
    return [{ path, tag: fileTag(id, name), name: name.split('/').at(-1)!, recordId, type: name.endsWith('.pdf') ? 'application/pdf' as const : 'image/jpeg' as const }];
  });
}

/** Matches the files a manager picked with the missing ones. Browsers may add " (1)" after the part it looks for. */
export function matchFiles<T extends { name: string }>(missing: RestoreFile[], picked: T[]): { file: RestoreFile; from: T }[] {
  const names = picked.map((p) => p.name.split('/').at(-1)!.normalize('NFC').toLowerCase());
  return missing.flatMap((file) => {
    const [tag, type] = [file.tag.slice(0, -4).toLowerCase(), file.tag.slice(-4)];
    let at = names.findIndex((name) => name.includes(tag) && name.endsWith(type));
    // Zips made before file names had this only have the plain name, which must be the only one like it.
    if (at < 0 && missing.filter((other) => other.name === file.name).length === 1) at = names.indexOf(file.name.normalize('NFC').toLowerCase());
    return at < 0 ? [] : [{ file, from: picked[at] }];
  });
}
