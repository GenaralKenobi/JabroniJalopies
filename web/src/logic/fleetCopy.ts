// Turns a fleet's records into spreadsheets (CSV) for "Download a Copy" in Data & Storage.
import { levelName, memberLevel } from './abilities';
import {
  chainLogLabel, defectEventLabel, defectStatusLabel, defectTag, equipmentName, equipmentTypeName, frequencyLabel,
  priorityLabel, reminderTitle, serviceTitle, unitName, vehicleName, vehicleUnit,
  type ChainInventory, type ChainLog, type ChecklistTemplate, type Defect, type Equipment, type Fleet, type Inspection,
  type LengthChange, type Member, type MemberContact, type Reminder, type ServiceRecord, type TruckItem, type Vehicle,
} from './model';
import { chainCount } from './logic';

export interface VehicleRecords {
  vehicle: Vehicle;
  reminders: Reminder[];
  services: ServiceRecord[];
  costs: { id: string; amount?: number }[];
  inspections: Inspection[];
  defects: Defect[];
  chains: (Partial<ChainInventory> & { id: string })[];
  chainLogs: ChainLog[];
  checklistState: { id: string }[];
  contents: TruckItem[];
  receipts: Receipt[];
}

/** A scanned receipt. Its PDF is in Storage; the function in firebase/receipts fills in the result. */
export interface Receipt {
  id: string;
  createdAt?: Date;
  createdByName?: string;
  status: string;
  fileId: string;
  result?: {
    shopName?: string; invoiceNumber?: string; date?: string; odometer?: number;
    lineItems?: { description?: string; partNumber?: string; quantity?: number; unitPrice?: number; amount?: number }[];
    subtotal?: number; tax?: number; total?: number; services?: string[];
  };
  flags?: { what: string; verdict: string; reason?: string }[];
  readAt?: Date;
  /** The service records a manager's approval made. Their costs add up to the receipt's total. */
  serviceIds?: string[];
  /** What it was before a manager deleted it (status "deleted"). Its services are in `removed` until it's erased. */
  statusBefore?: string;
  reviewedByName?: string;
  reviewedAt?: Date;
}

export interface EquipmentRecords { equipment: Equipment; defects: Defect[]; lengthChanges: LengthChange[] }

/** Everything stored for one fleet. */
export interface FleetRecords {
  fleet: Fleet;
  members: Member[];
  contacts: MemberContact[];
  invites: { id: string }[];
  checklists: ChecklistTemplate[];
  itemMoves: { id: string }[];
  vehicles: VehicleRecords[];
  equipment: EquipmentRecords[];
}

type Cell = string | number | boolean | Date | null | undefined;

const two = (n: number) => String(n).padStart(2, '0');
export const dateStamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

function cellText(value: Cell): string {
  if (value == null) return '';
  if (value instanceof Date) return `${dateStamp(value)} ${two(value.getHours())}:${two(value.getMinutes())}`;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  // Spreadsheets run text starting with these as a formula. An apostrophe keeps it as text.
  // Plain numbers and phone numbers (+1 555…, -5) are left alone.
  return /^[=@\t\r]/.test(value) || (/^[+-]/.test(value) && !/^[+-][\d\s().-]*$/.test(value)) ? `'${value}` : value;
}

export function csv(header: string[], rows: Cell[][]): string {
  const line = (cells: Cell[]) => cells.map(cellText)
    .map((t) => (/[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t)).join(',');
  // The mark at the start makes Excel read accents and dashes correctly.
  return `\uFEFF${[header, ...rows].map(line).join('\r\n')}\r\n`;
}

/** A name that's safe to use for a file or folder on any computer. */
export function safeFileName(name: string, fallback: string): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/^\.+|[. ]+$/g, '');
  return clean || fallback;
}

/** A photo or PDF to copy. `recordId` is the problem or receipt it belongs to. */
export interface CopyFile { id: string; recordId: string; path: string; name: string }

interface OwnedDefect { owner: string; defect: Defect }

export function allDefects(data: FleetRecords): OwnedDefect[] {
  return [
    ...data.vehicles.flatMap((v) => v.defects.map((defect) => ({ owner: vehicleName(v.vehicle), defect }))),
    ...data.equipment.flatMap((e) => e.defects.map((defect) => ({ owner: equipmentName(e.equipment), defect }))),
  ];
}

/** The defect photos to download, and how many never finished uploading (they're still on someone's phone). */
export function photosToCopy(data: FleetRecords): { photos: CopyFile[]; notUploaded: number } {
  const photos: CopyFile[] = [];
  let notUploaded = 0;
  for (const { owner, defect } of allDefects(data)) {
    for (const [photoId, photo] of Object.entries(defect.photos ?? {})) {
      if (!photo.path) { notUploaded++; continue; }
      const folder = safeFileName(owner, 'Truck');
      photos.push({
        id: photoId, recordId: defect.id, path: photo.path,
        name: `Photos/${folder}/${dateStamp(defect.reportedAt)} ${safeFileName(defect.title, 'Problem')}.jpg`,
      });
    }
  }
  return { photos, notUploaded };
}

/** A receipt's PDF, with words for finding it by. */
export interface ReceiptFile extends CopyFile {
  /** What the receipt says, put into the Dropbox copy as invisible text so searching inside PDFs finds it. */
  text: string;
  /** When its details last changed (read, or approved by a manager). */
  changedAt?: Date;
}

/** What a manager approved (they may have corrected it, or typed it in by hand), otherwise what was read. */
function receiptDetails({ services, costs }: VehicleRecords, r: Receipt) {
  const saved = (r.serviceIds ?? []).map((id) => services.find((s) => s.id === id)).filter((s): s is ServiceRecord => !!s);
  const amounts = costs.filter((c) => r.serviceIds?.includes(c.id)).map((c) => c.amount ?? 0);
  const cost = amounts.length ? Math.round(amounts.reduce((sum, amount) => sum + amount, 0) * 100) / 100 : undefined;
  const read = r.result;
  const printed = /^\d{4}-\d\d-\d\d$/.test(read?.date ?? '') ? read!.date! : undefined;
  return {
    day: saved.length ? dateStamp(saved[0].date) : printed,
    shop: saved.length ? saved[0].shop : read?.shopName,
    total: saved.length ? cost : read?.total,
    reading: saved.length ? saved[0].odometer : read?.odometer,
    work: saved.length ? saved.map(serviceTitle)
      : (read?.services ?? []).map((type) => serviceTitle({ serviceType: type as ServiceRecord['serviceType'], title: '' })),
  };
}

/**
 * Every receipt's PDF, in a folder per truck, whether or not it could be read. The name says what it's
 * for, because every Dropbox plan can search names.
 */
export function receiptsToCopy(data: FleetRecords): ReceiptFile[] {
  return data.vehicles.flatMap((records) => records.receipts.map((r) => {
    const { vehicle } = records;
    const { day, shop, total, reading, work } = receiptDetails(records, r);
    const truck = vehicleName(vehicle);
    const price = total != null ? `$${total.toFixed(2)}` : '';
    const what = [work.slice(0, 3).join(', ') || 'Receipt', shop, price, truck].filter((part): part is string => !!part);
    const text = [
      `${truck} ${[vehicle.year || '', vehicle.make, vehicle.model].join(' ').trim()} ${vehicle.vin ?? ''} ${vehicle.licensePlate ?? ''}`,
      [day, shop, r.result?.shopName, r.result?.invoiceNumber && `Invoice ${r.result.invoiceNumber}`, reading].filter(Boolean).join(' '),
      ...work,
      ...(r.result?.lineItems ?? []).map((l) => [l.description, l.partNumber, l.quantity, l.unitPrice?.toFixed(2), l.amount?.toFixed(2)]
        .filter((part) => part != null && part !== '').join(' ')),
      total != null ? `Total ${total.toFixed(2)}` : '',
    ].map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
    return {
      id: r.id, recordId: r.id, path: `fleets/${data.fleet.id}/vehicles/${vehicle.id}/receipts/${r.id}/${r.fileId}.pdf`,
      name: `Receipts/${safeFileName(truck, 'Truck')}/${day ?? (r.createdAt ? dateStamp(r.createdAt) : 'No date')} ${what.map((w) => safeFileName(w, 'Receipt')).join(' - ')}.pdf`,
      text, changedAt: r.reviewedAt ?? r.readAt,
    };
  }));
}

const receiptStatus: Record<string, string> = {
  waiting: 'Waiting to be read', reading: 'Waiting to be read', needsReview: 'Waiting for approval',
  failed: 'Could not be read', approved: 'Approved', setAside: 'Set aside',
};

const byDate = <T>(key: (row: T) => Date | undefined) => (a: T, b: T) => (key(b)?.getTime() ?? 0) - (key(a)?.getTime() ?? 0);

/** One spreadsheet per kind of record. `fileNames` lists each problem's and receipt's files in the copy. */
export function spreadsheets(data: FleetRecords, fileNames: Map<string, string[]>): Record<string, string> {
  const { fleet, vehicles, equipment } = data;
  const people = new Map(data.members.map((m) => [m.id, m.displayName]));
  const person = (uid?: string) => (uid ? people.get(uid) ?? '' : '');
  const truckNames = new Map(vehicles.map((v) => [v.vehicle.id, vehicleName(v.vehicle)]));
  const contacts = new Map(data.contacts.map((c) => [c.id, c]));
  const defects = allDefects(data).sort(byDate((r) => r.defect.reportedAt));
  const perTruck = <T>(rows: (v: VehicleRecords, truck: string) => T[]) => vehicles.flatMap((v) => rows(v, vehicleName(v.vehicle)));
  const inspections = perTruck((v, truck) => v.inspections.map((i) => ({ truck, i }))).sort(byDate((r) => r.i.completedAt));
  const receipts = perTruck((v, truck) => v.receipts.filter((r) => r.status !== 'deleted').map((r) => ({ truck, r, d: receiptDetails(v, r) }))).sort(byDate((x) => x.r.createdAt));

  return {
    'Trucks.csv': csv(
      ['Truck', 'Year', 'Make', 'Model', 'VIN', 'License plate', 'Reading', 'Unit', 'Reading taken', 'Truck lead',
        'Service shop', 'Shop phone', 'Shop website', 'Shop address', 'Added'],
      vehicles.map(({ vehicle: v }) => [vehicleName(v), v.year || '', v.make, v.model, v.vin, v.licensePlate, v.odometer,
        unitName(vehicleUnit(v, fleet.distanceUnit)), v.odometerUpdatedAt, v.contentsEditorName ?? person(v.contentsEditorUid),
        v.serviceContact?.name, v.serviceContact?.phone, v.serviceContact?.website, v.serviceContact?.address, v.createdAt]),
    ),
    'Truck Specs.csv': csv(['Truck', 'Section', 'Spec', 'Value'],
      perTruck((v, truck) => (v.vehicle.specSections ?? []).flatMap((s) => s.rows.filter((r) => r.value).map((r) => [truck, s.title, r.label, r.value])))),
    'Service History.csv': csv(
      ['Truck', 'Date', 'Service', 'Reading', 'Shop', 'Cost', 'Notes', 'Status', 'Logged by', 'Reviewed by', 'Reviewed', 'Review note'],
      perTruck((v, truck) => {
        const costs = new Map(v.costs.map((c) => [c.id, c.amount]));
        return v.services.map((s) => ({ truck, s, cost: costs.get(s.id) }));
      }).sort(byDate((r) => r.s.date)).map(({ truck, s, cost }) => [truck, s.date, serviceTitle(s), s.odometer, s.shop, cost, s.notes,
        s.status === 'approved' ? 'Approved' : s.status === 'rejected' ? 'Rejected' : 'Waiting for approval',
        s.createdByName, s.reviewedByName, s.reviewedAt, s.reviewNote]),
    ),
    'Receipts.csv': csv(
      ['Truck', 'Receipt date', 'Shop', 'Invoice', 'Reading', 'Subtotal', 'Tax', 'Total', 'Status', 'Possible double charges',
        'Scanned', 'Scanned by', 'Reviewed', 'Reviewed by', 'File', 'Record ID'],
      receipts.map(({ truck, r, d }) => [truck, d.day, d.shop, r.result?.invoiceNumber, d.reading,
        r.result?.subtotal, r.result?.tax, d.total, receiptStatus[r.status] ?? r.status,
        (r.flags ?? []).filter((f) => f.verdict === 'worthAsking').map((f) => f.what).join('; '),
        r.createdAt, r.createdByName, r.reviewedAt, r.reviewedByName, (fileNames.get(r.id) ?? []).join('; '), r.id]),
    ),
    'Receipt Lines.csv': csv(['Truck', 'Receipt date', 'Shop', 'Line', 'Part number', 'Quantity', 'Unit price', 'Amount', 'File', 'Receipt record ID'],
      receipts.flatMap(({ truck, r, d }) => (r.result?.lineItems ?? []).map((l) => [truck, d.day, d.shop,
        l.description, l.partNumber, l.quantity, l.unitPrice, l.amount, (fileNames.get(r.id) ?? []).join('; '), r.id]))),
    'Maintenance Schedule.csv': csv(['Truck', 'Service', 'Every (distance or hours)', 'Every (months)', 'Last done', 'Last reading'],
      perTruck((v, truck) => v.reminders.map((r) => [truck, reminderTitle(r), r.intervalDistance, r.intervalMonths, r.lastServiceDate, r.lastServiceOdometer]))),
    'Completed Checklists.csv': csv(['Truck', 'Completed', 'Checklist', 'Done by', 'Reading', 'Items failed', 'Unsafe to drive', 'Record ID'],
      inspections.map(({ truck, i }) => [truck, i.completedAt, i.checklistName, i.performedByName, i.odometer, i.failedCount, i.unsafe, i.id])),
    'Checklist Answers.csv': csv(['Truck', 'Completed', 'Checklist', 'Item', 'Result', 'Reading', 'Reading unit', 'Note', 'Checklist record ID'],
      inspections.flatMap(({ truck, i }) => i.results.map((r) => [truck, i.completedAt, i.checklistName, r.title, r.passed ? 'Pass' : 'Fail',
        r.reading, r.readingLabel, r.note, i.id]))),
    'Problems.csv': csv(
      ['Truck or equipment', 'Problem', 'Details', 'Tag', 'Status', 'Reported', 'Reported by', 'Being worked on', 'Closed', 'Closed by', 'Outcome', 'Photos', 'Record ID'],
      defects.map(({ owner, defect: d }) => {
        const tag = defectTag(d);
        return [owner, d.title, d.details, tag && priorityLabel(tag), defectStatusLabel(d.status), d.reportedAt, d.reportedByName,
          d.inProgress && (d.inProgress.note || 'Yes'), d.closedAt, d.closedByName,
          d.resolution === 'repaired' ? 'Repaired' : d.resolution === 'notDefect' ? 'Not a defect' : '',
          (fileNames.get(d.id) ?? []).join('; '), d.id];
      }),
    ),
    'Problem History.csv': csv(['Truck or equipment', 'Problem', 'When', 'What happened', 'By', 'Note', 'Problem record ID'],
      defects.flatMap(({ owner, defect: d }) => (d.history ?? []).map((h) => [owner, d.title, h.at, defectEventLabel[h.type] ?? h.type, h.byName, h.note, d.id]))),
    'Truck Contents.csv': csv(['Truck', 'Where', 'Item', 'Quantity', "What's inside", 'Notes', 'On loan from', 'Updated', 'Updated by'],
      perTruck((v, truck) => v.contents.map((c) => [truck, c.location, c.name, c.quantity,
        (c.parts ?? []).map((p) => (p.quantity ? `${p.name} x${p.quantity}` : p.name)).join('; '), c.notes,
        c.movedFromVehicleId && c.movedAt ? c.movedFromName : '', c.updatedAt, c.updatedByName]))),
    'Chainsaws and Ropes.csv': csv(
      ['Name', 'Type', 'Truck', 'Make', 'Model', 'Serial number', 'Bar length (in)', 'Diameter', 'Length (ft)', 'Minimum length (ft)', 'Notes', 'Added'],
      equipment.map(({ equipment: e }) => [equipmentName(e), equipmentTypeName(e.type), truckNames.get(e.vehicleId), e.make, e.model, e.serialNumber,
        e.barLengthInches, e.diameter, e.lengthFeet, e.minLengthFeet, e.notes, e.createdAt]),
    ),
    'Rope Length Changes.csv': csv(['Rope', 'Feet removed', 'Reason', 'Status', 'Submitted', 'Submitted by', 'Reviewed', 'Reviewed by'],
      equipment.flatMap(({ equipment: e, lengthChanges }) => lengthChanges.map((c) => [equipmentName(e), c.amountFeet, c.reason,
        c.status === 'approved' ? 'Approved' : c.status === 'rejected' ? 'Rejected' : 'Waiting for approval',
        c.submittedAt, c.submittedByName, c.reviewedAt, c.reviewedByName]))),
    'Chain Counts.csv': csv(['Truck', 'Chain size (in)', 'On the truck'],
      perTruck((v, truck) => v.chains.filter((c) => c.id === 'inventory').flatMap((c) => {
        const inventory: ChainInventory = { ...c, sizes: c.sizes ?? [], counts: c.counts ?? {} };
        return inventory.sizes.map((s) => [truck, s.inches, chainCount(inventory, s)]);
      }))),
    'Chain Log.csv': csv(['Truck', 'When', 'What', 'Chain size (in)', 'Dull', 'Discarded', 'Added', 'Counted', 'Logged by'],
      perTruck((v, truck) => v.chainLogs.map((l) => ({ truck, l }))).sort(byDate((r) => r.l.loggedAt)).flatMap(({ truck, l }) =>
        l.items.map((i) => [truck, l.loggedAt, chainLogLabel[l.kind] ?? l.kind, i.inches, i.dull, i.discarded, i.added, i.counted, l.loggedByName]))),
    'Checklist Templates.csv': csv(['Checklist', 'Repeats', 'For', 'Item', 'Item repeats', 'Unsafe if failed', 'Reading', 'What to check'],
      data.checklists.flatMap((c) => c.items.map((i) => [c.name,
        [c.schedule && frequencyLabel(c.schedule), c.readingInterval && `Every ${c.readingInterval} on the meter`].filter(Boolean).join('; '),
        c.vehicleIds?.length ? c.vehicleIds.map((v) => truckNames.get(v) ?? 'Deleted truck').join('; ') : 'All trucks',
        i.title, i.frequency && frequencyLabel(i.frequency), i.unsafeIfFailed, i.requiresReading ? i.readingLabel || 'Yes' : '', (i.details ?? []).join('; ')]))),
    'Members.csv': csv(['Name', 'Role', 'Email', 'Phone', 'Sees all trucks', 'Joined'],
      data.members.map((m) => [m.displayName, levelName(memberLevel(data.fleet, m, data.members)), contacts.get(m.id)?.email, contacts.get(m.id)?.phone, m.seesAllVehicles || m.role === 'manager', m.joinedAt])),
  };
}

/** Every record with every field, for moving to another system. Truck pictures (bytes) are saved as text. */
export function recordsJson(data: FleetRecords): string {
  return JSON.stringify(data, (_key, value) => {
    if (!(value instanceof Uint8Array)) return value;
    let text = '';
    for (const byte of value) text += String.fromCharCode(byte);
    return btoa(text);
  }, 1);
}

export function countRecords(data: FleetRecords): number {
  const sum = (group: object) => Object.values(group).reduce((n: number, v) => n + (Array.isArray(v) ? v.length : 0), 0);
  return 1 + sum({ ...data, vehicles: [], equipment: [] })
    + [...data.vehicles, ...data.equipment].reduce((n, group) => n + 1 + sum(group), 0);
}

export interface CopySummary { records: number; photos: number; receipts: number; photosWanted: boolean; missingPhotos: number; notUploaded: number }

export function readme(fleetName: string, when: Date, s: CopySummary): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [
    `${fleetName} - copy of fleet records from Jabroni Jalopies`,
    `Made ${cellText(when)}. ${plural(s.records, 'record')}, ${plural(s.photos, 'photo')} of problems, ${plural(s.receipts, 'receipt')}.`,
    '',
    'Spreadsheets/  Open these in Excel, Numbers or Google Sheets.',
    ...(s.photosWanted ? ['Photos/        Photos of problems, in a folder per truck. Problems.csv lists each one.',
      'Receipts/      Scanned receipts as PDFs, in a folder per truck. Receipts.csv lists each one.']
      : ['Photos and receipts were left out of this copy.']),
    'All Records.json  Every record with every field, for a developer or for moving to another system.',
    '',
    ...(s.missingPhotos ? [`${plural(s.missingPhotos, 'file')} could not be downloaded. Make another copy to try again.`, ''] : []),
    ...(s.photosWanted && s.notUploaded ? [`${plural(s.notUploaded, 'photo')} had not finished uploading from someone's phone, so could not be included.`, ''] : []),
    'This is a snapshot: it does not update.',
    'To put records back: on the website, Settings > Data & Storage > Restore From a Copy.',
    'It includes names, emails, phone numbers and costs, so keep it somewhere private.',
    '',
  ].join('\r\n');
}

/** The Read Me for the copy kept in Dropbox (firebase/functions/dropboxCopy.js). */
export function dropboxReadme(fleetName: string, when: Date): string {
  return [
    `${fleetName} - copy of fleet records from Jabroni Jalopies`,
    `Last updated ${cellText(when)}. This folder is updated automatically every night.`,
    '',
    'Spreadsheets/    The latest records. Replaced each time, so make your own copy before editing one.',
    'Checklists/      Blank checklists to print and fill in by hand if the app is down.',
    '                 If one is renamed or deleted in the app, its old file stays here.',
    'Photos/          Photos of problems, in a folder per truck. New ones are added; none are removed.',
    'Receipts/        Scanned receipts as PDFs, in a folder per truck. New ones are added; none are removed.',
    'Daily Copies/    One zip per day for the last month, with the spreadsheets and every record with every field.',
    '                 Look here for something that was deleted or changed by mistake. To put it back in the app:',
    '                 on the website, Settings > Data & Storage > Restore From a Copy.',
    'Monthly Copies/  The same, one per month, kept for good.',
    '',
    'Changes made here do not go back into the app by themselves.',
    'It includes names, emails, phone numbers and costs, so be careful who you share this folder with.',
    '',
  ].join('\r\n');
}
