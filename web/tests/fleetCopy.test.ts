import { describe, expect, test } from 'vitest';
import {
  countRecords, csv, photosToCopy, readme, recordsJson, safeFileName, spreadsheets, type FleetRecords, type VehicleRecords,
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
      photos: [{ photoId: 'a', defectId: 'd1', path: 'fleets/f/a.jpg', name: 'Photos/Van 12/2026-12-26 Brakes parking brake.jpg' }], notUploaded: 1,
    });
    expect(safeFileName('../..', 'Truck')).not.toMatch(/[/\\]|^\./);
    expect(safeFileName('???', 'Truck')).toBe('Truck');
  });
  test('the full records keep every field, with truck pictures as text', () => {
    const json = JSON.parse(recordsJson(data({ photo: new Uint8Array([255, 216, 0]) })));
    expect(json.vehicles[0].vehicle.photo).toBe('/9gA');
    expect(json.vehicles[0].defects[0].history[0].at).toBe(at.toISOString());
  });
  test('counts the fleet, the truck and what is under it', () => expect(countRecords(data())).toBe(5));
  test('the read-me says what is missing', () => {
    const text = readme('Acme', at, { records: 5, photos: 1, photosWanted: true, missingPhotos: 2, notUploaded: 1 });
    expect(text).toContain('2 photos could not be downloaded');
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
