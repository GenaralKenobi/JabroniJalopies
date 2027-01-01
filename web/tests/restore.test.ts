import { describe, expect, test } from 'vitest';
import { recordsJson, type FleetRecords } from '../src/logic/fleetCopy';
import { compare, fileTag, matchFiles, parseCopy, restoredData, type RestoreFile } from '../src/logic/restore';
import { ZipBuilder, readZip } from '../src/logic/zip';

const at = new Date('2026-12-01T12:00:00.000Z');
const truck = (id: string, more: object = {}) => ({
  vehicle: { id, name: id, make: '', model: '', year: 0, vin: '', licensePlate: 'ABC', odometer: 10, assignedUids: [], specSections: [] },
  reminders: [], services: [], costs: [], inspections: [], defects: [], chains: [], chainLogs: [], checklistState: [], contents: [], receipts: [], ...more,
});
const fleet = (...vehicles: object[]) => ({
  fleet: { id: 'f', name: 'Acme', createdBy: 'u' }, members: [], contacts: [], invites: [], checklists: [], itemMoves: [], vehicles, equipment: [],
}) as unknown as FleetRecords;
const again = (data: FleetRecords) => parseCopy(recordsJson(data));

describe('comparing a copy', () => {
  test('a record that went through the copy unchanged is the same', () => {
    const data = fleet(truck('a', { defects: [{ id: 'd', title: 'x', reportedAt: at, history: [{ at }] }] }));
    expect(compare(again(data), data)).toEqual([]);
  });
  test('an item moved to another truck is not missing', () => {
    const item = { id: 'i', name: 'Rake' };
    expect(compare(again(fleet(truck('a', { contents: [item] }), truck('b'))), fleet(truck('a'), truck('b', { contents: [item] })))).toEqual([]);
  });
  test('records older than 5 years are brought back too', () => {
    const inspections = [{ id: 'old', expireAt: new Date('2020-01-01T00:00:00.000Z') }, { id: 'new', expireAt: new Date('2090-01-01T00:00:00.000Z') }];
    expect(compare(again(fleet(truck('a', { inspections }))), fleet(truck('a'))).map((i) => i.id)).toEqual(['vehicles/a/inspections/old', 'vehicles/a/inspections/new']);
  });
  test('a truck in Recently Deleted is explained, and everyday mileage is not a change', () => {
    const live = truck('a');
    Object.assign(live.vehicle, { odometer: 99, deletedBy: 'u2', deletedAt: at });
    expect(compare(again(fleet(truck('a'))), fleet(live))[0]).toMatchObject({ state: 'changed', changes: ['It was deleted since then'] });
    expect(restoredData({ id: 'vehicles/a', owner: '', label: '', data: { odometer: 10, name: 'a' } }, { odometer: 99, deletedBy: 'u2' })).toEqual({ odometer: 99, name: 'a' });
  });
  test('services held by a deleted receipt are not missing, and an erased one comes back as it was', () => {
    const before = fleet(truck('a', { services: [{ id: 's', serviceType: 'oilChange', date: at }], costs: [{ id: 's', amount: 5 }], receipts: [{ id: 'r', status: 'approved', serviceIds: ['s'] }] }));
    const deleted = { id: 'r', status: 'deleted', statusBefore: 'approved', deletedBy: 'u', deletedAt: at, serviceIds: ['s'], removed: [{ id: 's' }] };
    expect(compare(again(before), fleet(truck('a', { receipts: [deleted] })))).toEqual([]);
    const { id: _id, ...data } = deleted;
    expect(restoredData({ id: 'vehicles/a/receipts/r', owner: '', label: '', data })).toEqual({ status: 'approved', serviceIds: ['s'], removed: [{ id: 's' }] });
  });
  test('ids that would write somewhere else are left out', () => {
    expect(parseCopy(JSON.stringify(fleet(truck('a/b/c'), truck('..'), truck('ok')))).vehicles.map((v) => v.vehicle.id)).toEqual(['ok']);
  });
});

describe('matching files', () => {
  const file = (id: string, name: string): RestoreFile => ({ path: id, tag: fileTag(id, name), name, recordId: '', type: 'image/jpeg' });
  test('by the tag in the name, or by a plain name when only one fits', () => {
    const missing = [file('aaaaaaaa-1', 'Dent.jpg'), file('bbbbbbbb-1', 'Dent.jpg'), file('cccccccc-1', 'Crack.jpg')];
    const picked = [{ name: 'Truck 3/Dent (bbbbbbbb) (1).jpg' }, { name: 'dent.jpg' }, { name: 'Crack.jpg' }];
    expect(matchFiles(missing, picked).map((m) => [m.file.path, m.from.name])).toEqual([
      ['bbbbbbbb-1', 'Truck 3/Dent (bbbbbbbb) (1).jpg'], ['cccccccc-1', 'Crack.jpg'],
    ]);
  });
});

describe('reading zips', () => {
  test('our own, and one another program compressed', async () => {
    const zip = new ZipBuilder(at);
    await zip.add('All Records.json', 'é'.repeat(500));
    const [entry] = await readZip(zip.finish());
    expect(entry.name).toBe('All Records.json');
    expect(await (await entry.read()).text()).toBe('é'.repeat(500));

    // Made with the zip command: a.txt holding 5,000 b's.
    const compressed = Uint8Array.from(atob('UEsDBBQAAAAIAAMWnl38CJHQFwAAAIgTAAAFAAAAYS50eHTtwTEBAAAAwqCu6x/CFH5AAQAAAABvA1BLAQIeAxQAAAAIAAMWnl38CJHQFwAAAIgTAAAFAAAAAAAAAAEAAACkgQAAAABhLnR4dFBLBQYAAAAAAQABADMAAAA6AAAAAAA='), (c) => c.charCodeAt(0));
    expect(await (await (await readZip(new Blob([compressed])))[0].read()).text()).toBe('b'.repeat(5000));
  });
  test('something else is refused', async () => {
    await expect(readZip(new Blob(['not a zip']))).rejects.toThrow("can't be read");
  });
});
