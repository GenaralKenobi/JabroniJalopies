import { describe, expect, test } from 'vitest';
import {
  addMonths, bulkPassable, chainCount, chainSize, dueReading, dueStatus, groupContents, missingContents,
  parseChainSizes, parseDecimal, normalizeChainInventory, parseIntLenient, periodicIsDue, periodicNextDue, planInspection,
  believableIncrease, daysToRestore, everydayChecklist, itemProblem, readingQuestion,
  readingStatus, reminderStatus, summaryReminderStatus, scheduleDueDate, checkReading, readingRequired, scheduleStatus, validateChecklist, type ItemAnswer, emptyAnswer,
} from '../src/logic/logic';
import { defectTag, urgencyRank, type ChainInventory, type ChecklistItem, type ChecklistTemplate, type Defect, type Reminder, type TruckItem, type VehicleSummary } from '../src/logic/model';

const day = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h);
const item = (id: string, extra: Partial<ChecklistItem> = {}): ChecklistItem =>
  ({ id, title: id, requiresReading: false, readingLabel: '', unsafeIfFailed: false, ...extra });

describe('dates', () => {
  test('adding a month clamps to the end of shorter months', () => {
    expect(addMonths(day(2026, 1, 31), 1)).toEqual(day(2026, 2, 28));
    expect(addMonths(day(2026, 11, 10), 3)).toEqual(day(2027, 2, 10));
  });
});

describe('repeating items', () => {
  test('weekly items are due again on Monday, however late in the week they were done', () => {
    // Sunday Nov 15 2026 -> next Monday Nov 16.
    expect(periodicNextDue({ kind: 'weekly' }, day(2026, 11, 15, 18))).toEqual(day(2026, 11, 16));
    // Monday Nov 9 -> Monday Nov 16.
    expect(periodicNextDue({ kind: 'weekly' }, day(2026, 11, 9, 7))).toEqual(day(2026, 11, 16));
  });
  test('monthly items are due again on the 1st', () => {
    expect(periodicNextDue({ kind: 'monthly' }, day(2026, 11, 30))).toEqual(day(2026, 12, 1));
  });
  test('every N days counts from the day it was done', () => {
    expect(periodicNextDue({ kind: 'days', days: 14 }, day(2026, 11, 10, 15))).toEqual(day(2026, 11, 24));
  });
  test('never done means due; no frequency means always due', () => {
    expect(periodicIsDue({ kind: 'weekly' }, undefined)).toBe(true);
    expect(periodicIsDue(undefined, day(2026, 11, 10))).toBe(true);
    expect(periodicIsDue({ kind: 'weekly' }, day(2026, 11, 10), day(2026, 11, 12))).toBe(false);
  });
});

describe('scheduled checklists', () => {
  test('monthly and every few months count from when it was last done', () => {
    expect(scheduleDueDate({ kind: 'monthly' }, undefined, day(2026, 11, 10, 15))).toEqual(day(2026, 12, 10));
    expect(scheduleDueDate({ kind: 'monthly', months: 3 }, undefined, day(2026, 11, 10, 15))).toEqual(day(2027, 2, 10));
    expect(scheduleDueDate({ kind: 'days', days: 14 }, undefined, day(2026, 11, 10, 15))).toEqual(day(2026, 11, 24));
  });
  test('never done uses the first due date', () => {
    expect(scheduleDueDate({ kind: 'monthly' }, day(2026, 12, 1, 13), undefined)).toEqual(day(2026, 12, 1));
    expect(scheduleDueDate({ kind: 'monthly' }, undefined, undefined)).toBeUndefined();
  });
  test('managers are alerted two weeks ahead; overdue on the due date', () => {
    const due = day(2026, 12, 10);
    expect(scheduleStatus(due, day(2026, 11, 25, 23))).toBe(0);
    expect(scheduleStatus(due, day(2026, 11, 26, 9))).toBe(1);
    expect(scheduleStatus(due, day(2026, 12, 10, 0))).toBe(2);
  });
  test('reading-based checklists', () => {
    expect(dueReading(250, undefined, 1180)).toBe(1250);
    expect(dueReading(250, 1000, 1232)).toBe(1250);
    expect(dueReading(250, undefined, 0)).toBe(250);
    expect(readingStatus(1250, 250, 1189, 'hr')).toBe(0);
    expect(readingStatus(1250, 250, 1190, 'hr')).toBe(1);
    expect(readingStatus(1250, 250, 1250, 'hr')).toBe(2);
  });
});

describe('maintenance reminders', () => {
  const now = day(2026, 11, 18, 12);
  test('worst of date and distance', () => {
    expect(dueStatus(day(2027, 6, 1), 50_000, 40_000, now)).toBe(0);
    expect(dueStatus(day(2026, 12, 1), 50_000, 40_000, now)).toBe(1);
    expect(dueStatus(day(2027, 6, 1), 40_400, 40_000, now)).toBe(1);
    expect(dueStatus(day(2026, 11, 1), 50_000, 40_000, now)).toBe(2);
    expect(dueStatus(undefined, 40_000, 40_000, now)).toBe(2);
  });
  test('60 hours ahead on an hour meter, 500 ahead in miles', () => {
    const every = (intervalDistance: number): Reminder => ({ id: 'r', serviceType: 'oilChange', title: '', intervalDistance,
      lastServiceDate: now, lastServiceOdometer: 1000, notificationsEnabled: true });
    expect(reminderStatus(every(250), 1000, 'hr', now)).toBe(0);
    expect(reminderStatus(every(250), 1189, 'hr', now)).toBe(0);
    expect(reminderStatus(every(250), 1190, 'hr', now)).toBe(1);
    expect(reminderStatus(every(250), 1250, 'hr', now)).toBe(2);
    expect(reminderStatus(every(250), 1000, 'mi', now)).toBe(1);
    expect(reminderStatus(every(50), 1000, 'hr', now)).toBe(0);
    expect(summaryReminderStatus({ nextDueOdometer: 1250 } as VehicleSummary, 1189, 'hr', now)).toBe(0);
    expect(summaryReminderStatus({ nextDueOdometer: 1250 } as VehicleSummary, 1190, 'hr', now)).toBe(1);
    expect(readingStatus(45_000, 5_000, 44_499, 'mi')).toBe(0);
    expect(readingStatus(45_000, 5_000, 44_500, 'mi')).toBe(1);
  });
});

describe('numbers', () => {
  test('lenient parsing', () => {
    expect(parseIntLenient('48,250')).toBe(48250);
    expect(parseIntLenient('48 250 mi')).toBe(48250);
    expect(parseIntLenient('')).toBeUndefined();
    expect(parseDecimal('32.5')).toBe(32.5);
    expect(parseDecimal('32,5')).toBe(32.5);
    expect(parseDecimal('1,250')).toBe(1250);
    expect(parseDecimal('abc')).toBeUndefined();
  });
});

describe('completing a checklist', () => {
  const items = [item('tires', { unsafeIfFailed: true }), item('psi', { requiresReading: true, readingLabel: 'PSI' }),
    item('mirrors'), item('horn'), item('wipers', { frequency: { kind: 'weekly' } })];
  const answers = (map: Record<string, Partial<ItemAnswer>>) =>
    Object.fromEntries(Object.entries(map).map(([k, v]) => [k, { ...emptyAnswer(), ...v }]));

  test('quick pass skips safety, number, open-problem and optional items', () => {
    const open = { horn: { id: 'd1' } as Defect };
    expect(bulkPassable(items, {}, open).map((i) => i.id)).toEqual(['mirrors']);
  });

  test('validation messages match the app', () => {
    expect(validateChecklist(items.slice(0, 2), answers({ tires: { verdict: 'pass' } }), {}))
      .toBe('Mark pass or fail for: psi.');
    expect(validateChecklist(items.slice(0, 2), answers({ tires: { verdict: 'pass' }, psi: { verdict: 'pass' } }), {}))
      .toBe('Enter a number for: psi.');
  });

  test('a failed safety item makes a defect and marks the vehicle unsafe', () => {
    let n = 0;
    const template = { id: 'c1', name: 'Morning', items, vehicleIds: [] } as ChecklistTemplate;
    const plan = planInspection(template, items.slice(0, 4), answers({
      tires: { verdict: 'fail', details: ' Flat ' }, psi: { verdict: 'pass', reading: '32' },
      mirrors: { verdict: 'pass' }, horn: { verdict: 'pass' },
    }), {}, { uid: 'u1', name: 'Dan' }, 41000, day(2026, 11, 18, 7), () => `id${++n}`);
    expect(plan.inspectionId).toBe('id1');
    expect(plan.newDefects).toHaveLength(1);
    expect(plan.newDefects[0].defect.details).toBe('Flat');
    expect(plan.newDefects[0].defect.unsafe).toBe(true);
    expect(plan.newDefects[0].defect.priority).toBe('unsafe');
    expect(plan.unsafeItems).toEqual(['tires']);
    expect(plan.inspection.failedCount).toBe(1);
    expect(plan.inspection.results[1].reading).toBe(32);
    expect(plan.inspection.expireAt).toEqual(day(2031, 11, 18, 7));
  });

  test('an existing problem is confirmed or reported fixed instead of duplicated', () => {
    const existing = { id: 'd9', status: 'reportedFixed', unsafe: false } as Defect;
    const template = { id: 'c1', name: 'Morning', items, vehicleIds: [] } as ChecklistTemplate;
    const plan = planInspection(template, [item('horn')], answers({ horn: { verdict: 'fail', note: 'still quiet' } }),
      { horn: existing }, { uid: 'u1', name: 'Dan' }, undefined, new Date(), () => 'x');
    expect(plan.newDefects).toHaveLength(0);
    expect(plan.defectUpdates[0]).toMatchObject({ defectId: 'd9', newStatus: 'open' });
    expect(plan.defectUpdates[0].event).toMatchObject({ type: 'confirmed', note: 'still quiet' });
  });
});

describe('truck contents', () => {
  const t = (name: string, location = ''): TruckItem => ({ id: name, name, location, notes: '' });
  test('grouped by location, unplaced last', () => {
    const groups = groupContents([t('Saw', 'Left box'), t('Rain gear'), t('Wedges', 'left box '), t('Axe', 'Cab')]);
    expect(groups.map((g) => g.title)).toEqual(['Cab', 'Left box', 'Other']);
    expect(groups[1].items.map((i) => i.name)).toEqual(['Saw', 'Wedges']);
  });
  test('copying skips items already on the truck', () => {
    expect(missingContents([t('Saw', 'Cab'), t('Rope')], [t('saw', 'cab ')]).map((i) => i.name)).toEqual(['Rope']);
  });
});

describe('chains', () => {
  test('size keys match the app', () => {
    expect(chainSize(18).key).toBe('in18');
    expect(chainSize(18.5).key).toBe('in18_5');
    expect(parseChainSizes('16, 18" 20.5 18').map((s) => s.key)).toEqual(['in16', 'in18', 'in20_5']);
  });
  test('the manager count is the base; only later logs add on', () => {
    const inv: ChainInventory = {
      sizes: [chainSize(18)], counts: { in18: 10 }, correctedAt: day(2026, 11, 10, 12),
      changes: { a: { at: day(2026, 11, 10, 9), d: { in18: -3 } }, b: { at: day(2026, 11, 11), d: { in18: -12 } } },
    };
    expect(chainCount(inv, chainSize(18))).toBe(-2);
  });
});

describe('checklist reading', () => {
  test('every checklist needs a reading; lower ones are flagged', () => {
    expect(checkReading('', 41000).kind).toBe('missing');
    expect(checkReading('41,250', 41000)).toEqual({ kind: 'ok', value: 41250 });
    expect(checkReading('4,100', 41000)).toEqual({ kind: 'lower', current: 41000, value: 4100 });
  });
  test('needed once a week per truck (Monday to Sunday), always for reading-based checklists', () => {
    expect(readingRequired(undefined, false, day(2026, 11, 18))).toBe(true);
    expect(readingRequired(day(2026, 11, 17, 7), false, day(2026, 11, 22, 18))).toBe(false);
    expect(readingRequired(day(2026, 11, 17, 7), false, day(2026, 11, 23, 6))).toBe(true);
    expect(readingRequired(day(2026, 11, 18, 7), true, day(2026, 11, 18, 9))).toBe(true);
  });
});

describe('priority tags', () => {
  test('failed items take the driver\'s tag; safety items are always unsafe', () => {
    let n = 0;
    const items = [item('mirrors'), item('tires', { unsafeIfFailed: true })];
    const template = { id: 'c1', name: 'Morning', items, vehicleIds: [] } as ChecklistTemplate;
    const plan = planInspection(template, items, {
      mirrors: { ...emptyAnswer(), verdict: 'fail', priority: 'whenever' },
      tires: { ...emptyAnswer(), verdict: 'fail', priority: 'whenever' },
    }, {}, { uid: 'u', name: 'U' }, undefined, new Date(), () => `id${++n}`);
    expect(plan.newDefects.map((d) => [d.defect.priority, d.defect.unsafe])).toEqual([['whenever', false], ['unsafe', true]]);
  });
  test('the unsafe flag wins; untagged sort with "fix soon"', () => {
    expect(defectTag({ unsafe: true, priority: 'whenever' })).toBe('unsafe');
    expect(defectTag({ unsafe: false, priority: 'unsafe' })).toBeUndefined();
    expect([urgencyRank({ unsafe: false, priority: 'whenever' }), urgencyRank({ unsafe: false })]).toEqual([4, 2]);
  });
});

describe('chain records without counts', () => {
  test('a truck whose sizes were just set up reads as zero chains', () => {
    const inv = normalizeChainInventory({ sizes: [chainSize(18)] });
    expect(chainCount(inv, chainSize(18))).toBe(0);
  });
});

describe('kits', () => {
  test('lists what is inside and search finds it', async () => {
    const { partsText, filterContents } = await import('../src/logic/logic');
    const parts = [{ id: '1', name: 'Gauze pads', quantity: 4 }, { id: '2', name: 'Eyewash' }, { id: '3', name: '  ' }];
    expect(partsText(parts)).toBe('Gauze pads ×4 · Eyewash');
    expect(partsText([])).toBeUndefined();
    const item = { id: 'a', name: 'First aid kit', location: 'Cab', notes: '', parts };
    expect(filterContents([item], 'eyewash')).toHaveLength(1);
  });
});

describe('checklist template', () => {
  test('common items skip ones already on the checklist', async () => {
    const { commonItems, morningChecklist } = await import('../src/logic/defaults');
    const all = morningChecklist().items;
    expect(commonItems([])).toHaveLength(all.length);
    const left = commonItems([{ ...all[0], title: ' TIRES — inflation and tread ' }]);
    expect(left).toHaveLength(all.length - 1);
    expect(left.some((i) => i.title === all[0].title)).toBe(false);
  });
});

describe('service contact', () => {
  test('cleans fields and builds links', async () => {
    const { cleanServiceContact, phoneHref, websiteHref, mapsHref } = await import('../src/logic/logic');
    expect(cleanServiceContact({ name: '  ', phone: '' })).toBeUndefined();
    expect(cleanServiceContact({ name: ' Main Street Ford ', phone: '' })).toEqual({ name: 'Main Street Ford' });
    expect(phoneHref('(555) 123-4567')).toBe('tel:5551234567');
    expect(phoneHref('+1 555 123 4567')).toBe('tel:+15551234567');
    expect(phoneHref('call Bob')).toBeUndefined();
    expect(websiteHref('mainstreetford.com')).toBe('https://mainstreetford.com/');
    expect(websiteHref('not a site')).toBeUndefined();
    expect(mapsHref('12 Main St, Springfield')).toBe('https://maps.apple.com/?q=12%20Main%20St%2C%20Springfield');
  });
});

describe('fix whenever problems', () => {
  test("don't flag the truck", async () => {
    const { conditionOf, conditionFromSummary } = await import('../src/logic/logic');
    const base = { id: 'd', title: 'Scratch', details: '', status: 'open', reportedBy: 'a', reportedByName: 'A', reportedAt: new Date(), history: [] };
    const whenever = { ...base, unsafe: false, priority: 'whenever' } as never;
    const soon = { ...base, id: 'e', unsafe: false, priority: 'soon' } as never;
    expect(conditionOf([whenever])).toBe('ok');
    expect(conditionOf([whenever, soon])).toBe('attention');
    expect(conditionOf([{ ...(whenever as object), unsafe: true } as never])).toBe('unsafe');
    expect(conditionFromSummary({ openDefects: 2, unsafeDefects: 0, minorDefects: 2 })).toBe('ok');
    expect(conditionFromSummary({ openDefects: 2, unsafeDefects: 0, minorDefects: 1 })).toBe('attention');
  });
});

describe('fix soon problems being worked on', () => {
  test("don't count or flag the truck, unless they're more urgent", async () => {
    const { conditionOf, defectCounts } = await import('../src/logic/logic');
    const make = (priority: string | undefined, working = false, unsafe = false) => ({
      id: 'd', title: 'Scratch', details: '', status: 'open', history: [], reportedAt: new Date(), unsafe, priority,
      inProgress: working ? { since: new Date(), by: 'm', byName: 'M' } : undefined }) as never;
    expect(conditionOf([make('soon')])).toBe('attention');
    expect(conditionOf([make('soon', true)])).toBe('ok');
    expect(conditionOf([make(undefined, true)])).toBe('ok');
    expect(conditionOf([make('immediately', true)])).toBe('attention');
    expect(conditionOf([make('soon', true, true)])).toBe('unsafe');
    expect(defectCounts([make('soon'), make('unsafe', true, true), make('soon', true), make('whenever'), make('whenever')]).summary)
      .toBe('2 problems · 1 unsafe · 1 being worked on · 2 fix whenever');
    expect(defectCounts([make('whenever')])).toEqual({ flagged: 0, unsafe: 0, summary: '1 fix whenever' });
    expect([urgencyRank(make('soon')), urgencyRank(make('soon', true))]).toEqual([2, 3]);
  });
});

describe('printing', () => {
  test('checklists print each item with its details as bullets', async () => {
    const { printChecklist, printContents } = await import('../src/logic/logic');
    const doc = printChecklist({ name: 'Morning', items: [
      { id: '1', title: 'Mirrors', requiresReading: false, readingLabel: '', unsafeIfFailed: false, details: ['Not cracked', ' ', 'Adjusted correctly'] },
      { id: '2', title: 'Lowest tire pressure', requiresReading: true, readingLabel: 'PSI', unsafeIfFailed: false },
      { id: '3', title: '  ', requiresReading: false, readingLabel: '', unsafeIfFailed: false },
      { id: '4', title: 'Grease fittings', requiresReading: false, readingLabel: '', unsafeIfFailed: false, frequency: { kind: 'weekly' } },
    ] });
    expect(doc.title).toBe('Morning');
    expect(doc.sections[0].entries).toEqual([
      { title: '1. Mirrors', suffix: undefined, bullets: ['Not cracked', 'Adjusted correctly'] },
      { title: '2. Lowest tire pressure', suffix: 'PSI: ________', bullets: [] },
      { title: '3. Grease fittings', suffix: '(Weekly)', bullets: [] },
    ]);
    const contents = printContents([
      { id: 'a', name: 'First aid kit', location: 'Cab', notes: 'Check monthly', quantity: 1, parts: [{ id: 'p', name: 'Gauze', quantity: 4 }] },
      { id: 'b', name: 'Cones', location: '', notes: '' },
    ], 'Van 12');
    expect(contents.title).toBe("Van 12: What's on the Truck");
    expect(contents.sections[0].entries[0]).toEqual({ title: 'First aid kit', suffix: '×1', bullets: ['Gauze ×4', 'Note: Check monthly'] });
  });
});

describe('two-column print layout', () => {
  test('continues a long section with (cont.) and never splits entries', async () => {
    const { layoutPrintColumns } = await import('../src/logic/logic');
    const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `T${i}`, bullets: [] }));
    const doc = { title: 'Van', columns: 2 as const, sections: [{ heading: 'Cab', entries: entries(10) }, { heading: 'Bed', entries: entries(3) }] };
    // Each entry 20 tall + 10 gap; a column holds 100.
    const pages = layoutPrintColumns(doc, { pageHeight: 100, firstPageTop: 0, columns: 2,
      heading: () => 10, entry: () => 20, headingGap: 0, entryGap: 10, sectionGap: 20 });
    const flat = pages.flat();
    expect(flat[0][0]).toEqual({ kind: 'heading', section: 0 });
    expect(flat[1][0]).toEqual({ kind: 'cont', section: 0 });
    expect(pages[0].length).toBe(2);
    expect(pages.length).toBeGreaterThan(1);
    const placed = flat.flat().filter((b) => b.kind === 'entry');
    expect(placed.length).toBe(13);
    // The Bed heading always sits right before its first entry.
    const bedColumn = flat.find((c) => c.some((b) => b.kind === 'heading' && b.section === 1))!;
    const i = bedColumn.findIndex((b) => b.kind === 'heading' && b.section === 1);
    expect(bedColumn[i + 1]).toEqual({ kind: 'entry', section: 1, entry: 0 });
  });
});

describe('items moved between trucks', () => {
  test('each person is told once about other people\'s recent moves on trucks they can see', async () => {
    const { unseenMoves, movedLabel } = await import('../src/logic/logic');
    const now = new Date();
    const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
    const move = (itemName: string, hours: number, movedBy = 'dan', toVehicleId = 'truck-3') => ({
      id: itemName, itemName, fromVehicleId: 'van-12', fromVehicleName: 'Van 12', toVehicleId, toVehicleName: 'Truck 3',
      movedAt: ago(hours), movedBy, movedByName: 'Dan',
    });
    const moves = [move('First-aid kit', 14), move('Mine', 10, 'me'), move('Old', 24 * 5), move('Spill kit', 2), move('Hidden', 1, 'dan', 'secret')];
    const canSee = (id: string) => id !== 'secret' && id !== 'van-12-hidden';
    // 'Hidden' goes from van-12 (visible) so it still shows; make one fully hidden:
    const hidden = { ...move('Fully hidden', 1), fromVehicleId: 'x', toVehicleId: 'y' };
    const unseen = unseenMoves([...moves, hidden], undefined, 'me', (id) => canSee(id) && id !== 'x' && id !== 'y', now);
    // 'Old' (5 days) is still told about: someone away for days still hears about moves.
    expect(unseen.map((m) => m.itemName)).toEqual(['Old', 'First-aid kit', 'Spill kit', 'Hidden']);
    expect(unseenMoves(moves, ago(5), 'me', () => true, now).map((m) => m.itemName)).toEqual(['Spill kit', 'Hidden']);
    expect(movedLabel({ movedFromName: 'Van 12', movedAt: ago(24 * 20), movedFromVehicleId: 'van-12' })).toMatch(/^On loan from Van 12 since /);
    expect(movedLabel({ movedFromName: 'Van 12', movedAt: ago(48) })).toBeUndefined();
  });
});

describe('moving an item back', () => {
  test('cancels the notice for people who had not seen it, and tells people who had', async () => {
    const { unseenMoves, moveBeingUndone } = await import('../src/logic/logic');
    const now = new Date();
    const out = { id: 'm1', itemId: 'kit-1', itemName: 'Spill kit', fromVehicleId: 'van-12', fromVehicleName: 'Van 12',
      toVehicleId: 'car-2', toVehicleName: 'Car 2', movedAt: new Date(now.getTime() - 5 * 3_600_000), movedBy: 'dan', movedByName: 'Dan' };
    expect(moveBeingUndone('kit-1', 'Spill kit', 'car-2', 'van-12', [out])?.id).toBe('m1');
    expect(moveBeingUndone('kit-1', 'Spill kit', 'car-2', 'truck-3', [out])).toBeUndefined();
    const back = { ...out, id: 'm2', fromVehicleId: 'car-2', toVehicleId: 'van-12', movedAt: new Date(now.getTime() - 3_600_000),
      returnsMoveId: 'm1', returnsMoveAt: out.movedAt };
    expect(unseenMoves([back, out], undefined, 'me', () => true, now)).toEqual([]);
    expect(unseenMoves([back, out], out.movedAt, 'me', () => true, now).map((m) => m.id)).toEqual(['m2']);
  });
});

describe('items that now belong to another truck', () => {
  test('are not undone by moving back, and the notice says where they belong', async () => {
    const { moveBeingUndone } = await import('../src/logic/logic');
    const { moveNoticeTitle } = await import('../src/logic/model');
    const out = { id: 'm1', itemId: 'kit-1', itemName: 'Spill kit', fromVehicleId: 'van-12', fromVehicleName: 'Van 12',
      toVehicleId: 'car-2', toVehicleName: 'Car 2', movedAt: new Date(), movedBy: 'mia', movedByName: 'Mia', permanent: true };
    expect(moveBeingUndone('kit-1', 'Spill kit', 'car-2', 'van-12', [out])).toBeUndefined();
    expect(moveNoticeTitle(out)).toBe('Spill kit (now belongs to Car 2)');
    const { unseenMoves } = await import('../src/logic/logic');
    const loan = { ...out, id: 'm0', permanent: undefined, movedAt: new Date(Date.now() - 3_600_000) };
    expect(unseenMoves([out, loan], undefined, 'dan', () => true).map((m) => m.id)).toEqual(['m1']);
  });
});

describe('unlikely readings', () => {
  const now = day(2026, 12, 28, 9);
  test('an ordinary day passes; a drop or an extra digit is asked about', () => {
    expect(checkReading('53,010', 52_900, 'mi', day(2026, 12, 27), now).kind).toBe('ok');
    expect(checkReading('5,290', 52_900, 'mi', day(2026, 12, 27), now).kind).toBe('lower');
    expect(checkReading('529,000', 52_900, 'mi', day(2026, 12, 27), now).kind).toBe('high');
    expect(checkReading('', 52_900, 'mi', undefined, now).kind).toBe('missing');
  });
  test('a truck with no reading yet accepts any', () => {
    expect(checkReading('180,000', 0, 'mi', undefined, now).kind).toBe('ok');
  });
  test('hour meters allow far less than odometers', () => {
    expect(checkReading('1,300', 1_200, 'hr', day(2026, 12, 27), now).kind).toBe('high');
    expect(checkReading('1,208', 1_200, 'hr', day(2026, 12, 27), now).kind).toBe('ok');
  });
  test('the longer since the last reading, the more it may have grown', () => {
    expect(believableIncrease('mi', day(2026, 11, 28), now)).toBeGreaterThan(believableIncrease('mi', day(2026, 12, 27), now));
  });
  test('the question names the reading', () => {
    expect(readingQuestion(checkReading('529,000', 52_900, 'mi', undefined, now), 'mi')).toMatch(/529,000/);
    expect(readingQuestion(checkReading('52,950', 52_900, 'mi', undefined, now), 'mi')).toBeUndefined();
  });
});

describe('describing safety problems', () => {
  const fail = (extra: Partial<ItemAnswer> = {}): ItemAnswer => ({ ...emptyAnswer(), verdict: 'fail', ...extra });
  test('required for safety items and problems marked unsafe', () => {
    expect(itemProblem(item('Brakes', { unsafeIfFailed: true }), fail(), undefined)).toBeTruthy();
    expect(itemProblem(item('Brakes', { unsafeIfFailed: true }), fail({ details: 'Pedal soft' }), undefined)).toBeUndefined();
    expect(itemProblem(item('Mirror'), fail({ priority: 'unsafe' }), undefined)).toBeTruthy();
    expect(itemProblem(item('Mirror'), fail(), undefined)).toBeUndefined();
  });
});

describe('choosing the checklist and truck', () => {
  const list = (id: string, extra: Partial<ChecklistTemplate> = {}): ChecklistTemplate => ({ id, name: id, items: [], vehicleIds: [], ...extra });
  test('the everyday checklist skips scheduled ones and prefers one made for the truck', () => {
    expect(everydayChecklist([list('monthly', { schedule: { kind: 'monthly' } }), list('morning')])?.id).toBe('morning');
    expect(everydayChecklist([list('morning'), list('chipper', { vehicleIds: ['t1'] })])?.id).toBe('chipper');
    expect(everydayChecklist([])).toBeUndefined();
  });
  test('Recently Deleted counts down 30 days', () => {
    expect(daysToRestore(day(2026, 12, 28), day(2026, 12, 28))).toBe(30);
    expect(daysToRestore(day(2026, 11, 1), day(2026, 12, 28))).toBe(0);
  });
});
