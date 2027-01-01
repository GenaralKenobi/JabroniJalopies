import { describe, expect, test } from 'vitest';
import {
  countRecords, csv, photosToCopy, readme, receiptsToCopy, recordsJson, safeFileName, spreadsheets, type FleetRecords, type VehicleRecords,
} from '../src/logic/fleetCopy';
import { ZipBuilder, crc32 } from '../src/logic/zip';
import type { Defect, Vehicle } from '../src/logic/model';

const at = new Date(2026, 11, 26, 9, 5);
const defect: Defect = {
  id: 'd1', title: 'Brakes / parking brake', details: 'Grinding, "soft" pedal', unsafe: true, status: 'open',
  reportedBy: 'u1', reportedByName: 'Dan', reportedAt: at, history: [{ type: 'reported', by: 'u1', byName: 'Dan', at }],
  photos: {
    a: { status: 'uploaded', path: 'fleets/f/a.jpg', addedBy: 'u1', addedByName: 'Dan', addedAt: at },
    b: { status: 'pending', addedBy: 'u1', addedByName: 'Dan', addedAt: at },
  },
};
const truck = (vehicle: Partial<Vehicle>): VehicleRecords => ({
  vehicle: { id: 'v1', name: 'Van: 12', make: 'Ford', model: 'Transit', year: 2021, vin: 'X', licensePlate: '', odometer: 10,
    assignedUids: [], specSections: [], ...vehicle },
  reminders: [], inspections: [], chains: [], chainLogs: [], checklistState: [], contents: [],
  services: [{ id: 's1', date: at, odometer: 9, serviceType: 'oilChange', title: '', shop: 'Quick Lube', notes: '', status: 'approved', createdBy: 'u1', createdByName: 'Dan' }],
  costs: [{ id: 's1', amount: 89.99 }],
  defects: [defect],
  receipts: [
    { id: 'r1', fileId: 'x1', status: 'approved', createdAt: at, createdByName: 'Dan',
      result: { shopName: 'Joe\'s Tire/Brake', date: '2026-12-20', total: 412.5, services: ['oilChange', 'tireRotation'], lineItems: [{ description: 'Oil', amount: 40 }] },
      flags: [{ what: 'Oil twice', verdict: 'worthAsking' }, { what: 'Fee', verdict: 'probablyFine' }] },
    { id: 'r2', fileId: 'x2', status: 'failed', createdAt: at },
  ],
});
const data = (vehicle: Partial<Vehicle> = {}): FleetRecords => ({
  fleet: { id: 'f', name: 'Acme', createdBy: 'u1' }, members: [], contacts: [], invites: [], checklists: [], itemMoves: [],
  vehicles: [truck(vehicle)], equipment: [],
});

describe('spreadsheets', () => {
  test('quotes, dates and blanks', () => {
    expect(csv(['A', 'B'], [['x,"y"\nz', at], [undefined, true]])).toBe('\uFEFFA,B\r\n"x,""y""\nz",2026-12-26 09:05\r\n,Yes\r\n');
  });
  test('text that a spreadsheet would run as a formula stays text; numbers and phones are unchanged', () => {
    expect(csv(['A'], [['=1+1'], ['@x'], ['-cmd'], ['+1 (555) 123-4567'], [-5]])).toBe("\uFEFFA\r\n'=1+1\r\n'@x\r\n'-cmd\r\n+1 (555) 123-4567\r\n-5\r\n");
  });
  test('a service is matched with its cost, and a problem lists its photo files', () => {
    const sheets = spreadsheets(data(), new Map([['d1', ['Photos/one.jpg', 'Photos/two.jpg']]]));
    expect(sheets['Service History.csv']).toContain('Van: 12,2026-12-26 09:05,Oil Change,9,Quick Lube,89.99');
    expect(sheets['Problems.csv']).toContain('Photos/one.jpg; Photos/two.jpg');
    expect(sheets['Problems.csv']).toContain('"Grinding, ""soft"" pedal",Unsafe to drive,Open');
  });
});

describe('copy contents', () => {
  test('photo names are safe on any computer, and photos still on a phone are counted', () => {
    expect(photosToCopy(data())).toEqual({
      photos: [{ id: 'a', recordId: 'd1', path: 'fleets/f/a.jpg', name: 'Photos/Van 12/2026-12-26 Brakes parking brake.jpg' }], notUploaded: 1,
    });
    expect(safeFileName('../..', 'Truck')).not.toMatch(/[/\\]|^\./);
    expect(safeFileName('???', 'Truck')).toBe('Truck');
  });
  test('every receipt is copied into its truck\'s folder, even one that could not be read', () => {
    expect(receiptsToCopy(data()).map(({ id, recordId, path, name }) => ({ id, recordId, path, name }))).toEqual([
      { id: 'r1', recordId: 'r1', path: 'fleets/f/vehicles/v1/receipts/r1/x1.pdf', name: 'Receipts/Van 12/2026-12-20 Oil Change, Tire Rotation - Joe\'s Tire Brake - $412.50 - Van 12.pdf' },
      { id: 'r2', recordId: 'r2', path: 'fleets/f/vehicles/v1/receipts/r2/x2.pdf', name: 'Receipts/Van 12/2026-12-26 Receipt - Van 12.pdf' },
    ]);
    const sheets = spreadsheets(data(), new Map([['r1', ['Receipts/one.pdf']]]));
    expect(sheets['Receipts.csv']).toMatch(/2026-12-20,Joe's Tire\/Brake,.*412\.5,Approved,Oil twice,.*Receipts\/one\.pdf,r1/);
    expect(sheets['Receipts.csv']).toContain('Could not be read');
    expect(sheets['Receipt Lines.csv']).toContain('Oil,,,,40,Receipts/one.pdf,r1');
  });
  test('a receipt typed in by hand is named after what the manager saved, and its text holds what was read', () => {
    const records = data();
    records.vehicles[0].receipts[1] = { ...records.vehicles[0].receipts[1], status: 'approved', serviceIds: ['s1'], reviewedAt: at };
    const [read, typed] = receiptsToCopy(records);
    // Two jobs from one receipt: the file name holds what both cost.
    const { services, costs } = records.vehicles[0];
    services.push({ ...services[0], id: 's2', serviceType: 'other', title: 'Water pump' });
    costs.push({ id: 's2', amount: 300.02 });
    records.vehicles[0].receipts[1].serviceIds = ['s1', 's2'];
    expect(receiptsToCopy(records)[1].name).toContain('Oil Change, Water pump - Quick Lube - $390.01');
    expect(typed.name).toBe('Receipts/Van 12/2026-12-26 Oil Change - Quick Lube - $89.99 - Van 12.pdf');
    expect(typed.changedAt).toBe(at);
    expect(read.text.split('\n')).toEqual(["Van: 12 2021 Ford Transit X", "2026-12-20 Joe's Tire/Brake Joe's Tire/Brake", 'Oil Change', 'Tire Rotation', 'Oil 40.00', 'Total 412.50']);
  });
  test('a deleted receipt leaves the spreadsheets, so nothing is counted twice, but its PDF is still copied', () => {
    const records = data();
    records.vehicles[0].receipts[0].status = 'deleted';
    const sheets = spreadsheets(records, new Map());
    expect(sheets['Receipts.csv']).not.toContain('r1');
    expect(sheets['Receipt Lines.csv']).not.toContain('r1');
    expect(receiptsToCopy(records).map((r) => r.id)).toEqual(['r1', 'r2']);
  });
  test('the full records keep every field, with truck pictures as text', () => {
    const json = JSON.parse(recordsJson(data({ photo: new Uint8Array([255, 216, 0]) })));
    expect(json.vehicles[0].vehicle.photo).toBe('/9gA');
    expect(json.vehicles[0].defects[0].history[0].at).toBe(at.toISOString());
  });
  test('counts the fleet, the truck and what is under it', () => expect(countRecords(data())).toBe(7));
  test('the read-me says what is missing', () => {
    const text = readme('Acme', at, { records: 5, photos: 1, receipts: 0, photosWanted: true, missingPhotos: 2, notUploaded: 1 });
    expect(text).toContain('2 files could not be downloaded');
    expect(text).toContain('1 photo had not finished uploading');
  });
});

describe('zip', () => {
  test('checksum matches the standard check value', () => expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926));
  test('repeated names get a number, whatever their capitals', async () => {
    const zip = new ZipBuilder(at);
    expect(await Promise.all([zip.add('a/x.jpg', '1'), zip.add('a/X.jpg', '2'), zip.add('a/x.jpg', '3')])).toEqual(['a/x.jpg', 'a/X (2).jpg', 'a/x (3).jpg']);
    const bytes = new Uint8Array(await zip.finish().arrayBuffer());
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(bytes.length - 12, true)).toBe(3);
  });
});
