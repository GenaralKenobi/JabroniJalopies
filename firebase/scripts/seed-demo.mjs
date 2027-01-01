// Seeds the local Firebase emulators with a demo fleet for screenshots.
// Usage (with emulators running): node scripts/seed-demo.mjs
// The app's debug demo mode signs in as mia.manager@demo.test.

import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';

const PROJECT = 'demo-maintenance';
const AUTH = 'http://127.0.0.1:9099';
const EMAIL = 'mia.manager@demo.test';
const PASSWORD = 'demo-password';

async function createUser(email, password) {
  const url = `${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`signUp failed: ${JSON.stringify(body)}`);
  return body.localId;
}

/** A one-page PDF with these lines of text. */
function textPdf(lines) {
  const drawing = `BT /F1 14 Tf 60 730 Td 22 TL ${lines.map((line) => `(${line.replace(/[()\\]/g, '\\$&')}) Tj T*`).join(' ')} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = text.length; text += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = text.length;
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${text}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
}

async function upload(path, body, type) {
  const url = `http://127.0.0.1:9199/v0/b/${PROJECT}.appspot.com/o?uploadType=media&name=${encodeURIComponent(path)}`;
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': type, Authorization: 'Bearer owner' }, body });
  if (!res.ok) throw new Error(`Uploading ${path} failed: ${res.status} ${await res.text()}`);
}

const now = new Date();
const daysAgo = (days, hour = 7) => {
  const d = new Date(now);
  d.setDate(d.getDate() - days);
  d.setHours(hour, 12, 0, 0);
  // Never in the future (e.g. "6 AM today" when CI runs just after midnight).
  return Timestamp.fromDate(d > now ? new Date(now.getTime() - 60 * 60 * 1000) : d);
};
const yearsFromNow = (years) => {
  const d = new Date(now);
  d.setFullYear(d.getFullYear() + years);
  return Timestamp.fromDate(d);
};
const daysFromNow = (days, hour = 0) => {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return Timestamp.fromDate(d);
};
let idCounter = 0;
const id = (prefix) => `${prefix}-${++idCounter}`;

const SPEC_TEMPLATE = [
  ['Fluids', ['Engine oil', 'Oil capacity', 'Coolant', 'Transmission fluid', 'Brake fluid',
    'Power steering fluid', 'Differential / axle oil', 'DEF', 'Washer fluid', 'Fuel type']],
  ['Tires & Wheels', ['Tire size', 'Brand / model', 'Load index / speed rating', 'Front pressure (cold, PSI)',
    'Rear pressure (cold, PSI)', 'Spare pressure (PSI)', 'Lug nut torque', 'Dual rear wheels']],
  ['Parts & Capacities', ['Oil filter', 'Engine air filter', 'Cabin air filter', 'Battery (group / CCA)',
    'Wiper blades', 'Headlight bulb', 'GVWR', 'Towing capacity']],
];

const VAN_SPECS = {
  'Engine oil': '5W-30 full synthetic', 'Oil capacity': '6.2 qt', Coolant: 'Motorcraft Orange',
  'Transmission fluid': 'Mercon ULV', 'Brake fluid': 'DOT 4 LV', 'Power steering fluid': 'Electric — none',
  'Washer fluid': 'All-season', 'Fuel type': 'Regular unleaded',
  'Tire size': 'LT235/65R16C', 'Brand / model': 'Continental VanContact', 'Load index / speed rating': '121/119R',
  'Front pressure (cold, PSI)': '57', 'Rear pressure (cold, PSI)': '68', 'Spare pressure (PSI)': '68',
  'Lug nut torque': '150 ft-lb', 'Dual rear wheels': 'No',
  'Oil filter': 'Motorcraft FL-2062', 'Engine air filter': 'FA-1927', 'Battery (group / CCA)': 'H7 / 800 CCA',
  'Wiper blades': '28" / 22"',
};
const TRUCK_SPECS = {
  'Engine oil': '15W-40 (CK-4)', 'Oil capacity': '12 qt', Coolant: 'HOAT (Mopar OAT)', 'Transmission fluid': 'ATF+4',
  'Brake fluid': 'DOT 3', DEF: 'Yes — 5 gal tank', 'Washer fluid': 'All-season', 'Fuel type': 'Diesel',
  'Tire size': 'LT275/70R18', 'Brand / model': 'Michelin Defender LTX', 'Load index / speed rating': '125/122S',
  'Front pressure (cold, PSI)': '65', 'Rear pressure (cold, PSI)': '80', 'Spare pressure (PSI)': '80',
  'Lug nut torque': '130 ft-lb', 'Dual rear wheels': 'Yes',
};

const specs = (values) => SPEC_TEMPLATE.map(([title, rows]) => ({
  id: id('sec'), title,
  rows: rows.map((label) => ({ id: id('row'), label, value: values[label] ?? '' })),
}));

const item = (title, { reading, unsafe = false, details } = {}) => ({
  id: id('item'), title, requiresReading: Boolean(reading), readingLabel: reading ?? '', unsafeIfFailed: unsafe,
  ...(details ? { details } : {}),
});

async function main() {
  const uid = await createUser(EMAIL, PASSWORD);
  const env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { host: '127.0.0.1', port: 8080, rules: readFileSync('firestore.rules', 'utf8') },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const set = (path, data, options) => setDoc(doc(db, path), data, options ?? {});
    const F = 'fleets/demo-fleet';
    const mia = 'Mia Rodriguez';

    await set(F, {
      name: 'Acme Delivery', createdBy: uid, createdAt: daysAgo(400), photosEnabled: true, receiptScanning: true,
      // No checklistReminderTime here: it would put a notification prompt over the CI screenshots.
      distanceUnit: 'mi',
      usage: { photoBytes: 1_350_000_000, photoCount: 2900, recordCount: 18400 },
    });
    await set(`${F}/members/${uid}`, {
      role: 'manager', displayName: mia, seesAllVehicles: true, joinedAt: daysAgo(400),
    });
    await set(`${F}/contacts/${uid}`, { email: EMAIL, phone: '555-0142' });
    await set(`users/${uid}/memberships/demo-fleet`, { fleetName: 'Acme Delivery', joinedAt: daysAgo(400) });
    // Profiles only; they never sign in to the emulators.
    for (const [driverId, name, phone, email, access] of [
      ['driver-dan', 'Dan Okafor', '555-0155', 'dan@demo.test'],
      ['driver-ana', 'Ana Lima', '555-0167', 'ana@demo.test'],
      ['mechanic-ray', 'Ray Novak', '555-0171', 'ray@demo.test', { kind: 'mechanic', can: { seeCosts: true } }],
      ['viewer-lou', 'Lou Bennett', '555-0183', 'lou@demo.test', { kind: 'viewer' }],
    ]) {
      await set(`${F}/members/${driverId}`, { role: 'driver', displayName: name, seesAllVehicles: true, joinedAt: daysAgo(300), ...access });
      await set(`${F}/contacts/${driverId}`, { email, phone });
    }

    const items = [
      item('Tires — inflation and tread', { unsafe: true }),
      item('Lowest tire pressure', { reading: 'PSI', details: ['Check before driving, while the tires are cold', 'Include the spare'] }),
      item('Brakes and parking brake', { unsafe: true }),
      item('Headlights, brake lights and turn signals', { unsafe: true }),
      item('Windshield, wipers and washer fluid'),
      item('Mirrors'),
      item('Horn'),
      item('Seat belts', { unsafe: true }),
      item('Fluid leaks under vehicle'),
      item('Engine oil level'),
      item('Warning lights on dash'),
      item('Fire extinguisher and first-aid kit'),
      { ...item('Fire extinguisher gauge in green'), frequency: { kind: 'weekly' } },
      { ...item('Chainsaw chain brake test'), frequency: { kind: 'weekly' } },
    ];
    const itemByPrefix = (prefix) => items.find((i) => i.title.startsWith(prefix));
    await set(`${F}/checklists/morning`, { name: 'Morning Checklist', items, vehicleIds: [], updatedAt: daysAgo(30) });
    // Scheduled checklists: due on each truck monthly / every 14 days from when last done.
    const monthlyItems = [item('Grease fittings'), item('Tire tread depth', { reading: '32nds' }),
      item('Battery terminals clean and tight'), item('Brake pads (visual)', { unsafe: true })];
    await set(`${F}/checklists/monthly`, {
      name: 'Monthly Service', items: monthlyItems, vehicleIds: [], updatedAt: daysAgo(60),
      schedule: { kind: 'monthly' }, firstDue: daysFromNow(20),
    });
    await set(`${F}/checklists/belts`, {
      name: 'Belts & Filters', items: [item('Drive belts'), item('Engine air filter'), item('Cabin air filter')],
      vehicleIds: [], updatedAt: daysAgo(60), schedule: { kind: 'days', days: 14 }, firstDue: daysFromNow(25),
    });
    // Due every 250 hours of the chipper's hour meter (last done at 1,000 hours, so due at 1,250).
    await set(`${F}/checklists/hours250`, {
      name: '250-Hour Service', items: [item('Grease all fittings'), item('Check hydraulic oil level'),
        item('Inspect knives and anvil', { unsafe: true }), item('Engine oil and filter')],
      vehicleIds: ['chipper-1'], updatedAt: daysAgo(30), readingInterval: 250,
    });
    await set(`${F}/checklists/weekly`, {
      name: 'Weekly Walk-Around',
      items: [item('Body damage'), item('Coolant level'), item('Battery terminals'), item('Spare tire', { reading: 'PSI' })],
      vehicleIds: [], updatedAt: daysAgo(30),
    });

    const vehicles = [
      { id: 'van-12', name: 'Van 12', make: 'Ford', model: 'Transit 250', year: 2021, plate: '8KDL442', odo: 64820, specs: VAN_SPECS },
      { id: 'truck-3', name: 'Truck 3', make: 'Ram', model: '3500', year: 2019, plate: '7TRK903', odo: 118450, specs: TRUCK_SPECS },
      { id: 'van-7', name: 'Van 7', make: 'Mercedes-Benz', model: 'Sprinter', year: 2022, plate: '9MBS117', odo: 41300, specs: VAN_SPECS },
      { id: 'car-2', name: 'Car 2', make: 'Toyota', model: 'Camry', year: 2020, plate: '8CAM220', odo: 52900, specs: {} },
      { id: 'chipper-1', name: 'Chipper 1', make: 'Morbark', model: 'M12R', year: 2019, plate: '', odo: 1232, specs: {}, unit: 'hr' },
    ];
    for (const v of vehicles) {
      await set(`${F}/vehicles/${v.id}`, {
        name: v.name, make: v.make, model: v.model, year: v.year, vin: `1FTBR1C8${v.year}KA${v.odo}`,
        licensePlate: v.plate, odometer: v.odo, assignedUids: [], specSections: specs(v.specs), createdAt: daysAgo(400),
        ...(v.unit ? { readingUnit: v.unit } : {}),
      });
    }

    // Van 12: the weekly extinguisher check is due; grease and battery were done recently.
    // Van 12: the extinguisher check was skipped 3 times (overdue), Monthly Service is overdue.
    // Truck 3: Monthly Service due in ~10 days with a day planned; Belts & Filters due in 4 days, not planned.
    // Schedule state and summaries live on each truck's document. (Summary counts are
    // left out here, so the app works them out from the records and fills them in.)
    const merge = (path, data) => set(path, data, { merge: true });
    await merge(`${F}/vehicles/van-12`, {
      checklistState: {
        lastDone: { [itemByPrefix('Fire extinguisher gauge').id]: daysAgo(15), [itemByPrefix('Chainsaw chain').id]: daysAgo(1) },
        skips: { [itemByPrefix('Fire extinguisher gauge').id]: 3 },
        checklistLastDone: { monthly: daysAgo(35), belts: daysAgo(3) },
      },
      summary: { lastChecklistAt: daysAgo(0, 6), lastChecklistBy: 'Dan Okafor' },
    });
    await merge(`${F}/vehicles/truck-3`, {
      checklistState: {
        lastDone: { [itemByPrefix('Fire extinguisher gauge').id]: daysAgo(1), [itemByPrefix('Chainsaw chain').id]: daysAgo(1) },
        checklistLastDone: { monthly: daysAgo(20), belts: daysAgo(10) },
      },
      summary: { lastChecklistAt: daysAgo(1, 6), lastChecklistBy: 'Ana Lima' },
    });
    await merge(`${F}/vehicles/chipper-1`, {
      checklistState: { lastDone: {}, checklistLastDone: { hours250: daysAgo(40) }, checklistLastReading: { hours250: 1000 } },
    });
    await merge(`${F}/vehicles/van-7`, {
      checklistState: { lastDone: {}, checklistLastDone: { monthly: daysAgo(5), belts: daysAgo(2) } },
    });
    {
      // The monthly due date on Truck 3 (one month after it was last done, at midnight).
      const due = daysAgo(20, 0).toDate();
      due.setHours(0, 0, 0, 0);
      due.setMonth(due.getMonth() + 1);
      await set(`${F}/vehicles/truck-3`, {
        checklistPlans: { monthly: { date: daysFromNow(6, 0), forDue: Timestamp.fromDate(due), byName: mia } },
      }, { merge: true });
    }

    const brakes = itemByPrefix('Brakes');
    const lights = itemByPrefix('Headlights');
    const mirrors = itemByPrefix('Mirrors');
    const V12 = `${F}/vehicles/van-12`;

    await set(`${V12}/defects/defect-brakes`, {
      itemId: brakes.id, title: brakes.title, details: 'Grinding noise from front left when braking. Pedal feels soft.',
      unsafe: true, status: 'open', reportedBy: 'driver-dan', reportedByName: 'Dan Okafor',
      reportedAt: daysAgo(0, 6), receivedAt: daysAgo(0, 7), inspectionId: 'insp-today',
      history: [{ type: 'reported', by: 'driver-dan', byName: 'Dan Okafor', at: daysAgo(0, 6),
        note: 'Grinding noise from front left when braking. Pedal feels soft.' }],
      photos: { 'p-brake': { status: 'pending', addedBy: 'driver-dan', addedByName: 'Dan Okafor', addedAt: daysAgo(0, 6) } },
      updatedAt: daysAgo(0, 6),
    });
    await set(`${V12}/defects/defect-lights`, {
      itemId: lights.id, title: lights.title, details: 'Left headlight out.', unsafe: false, status: 'reportedFixed',
      reportedBy: 'driver-ana', reportedByName: 'Ana Lima', reportedAt: daysAgo(3), receivedAt: daysAgo(3),
      history: [
        { type: 'reported', by: 'driver-ana', byName: 'Ana Lima', at: daysAgo(3), note: 'Left headlight out.' },
        { type: 'confirmed', by: 'driver-dan', byName: 'Dan Okafor', at: daysAgo(2) },
        { type: 'reportedFixed', by: 'driver-dan', byName: 'Dan Okafor', at: daysAgo(0, 6),
          note: 'Bulb works now — someone must have replaced it.' },
      ],
      photos: {}, updatedAt: daysAgo(0, 6),
    });
    await set(`${F}/vehicles/truck-3/defects/defect-mirror`, {
      itemId: mirrors.id, title: mirrors.title, details: 'Passenger mirror housing cracked, still usable.', unsafe: false,
      status: 'open', reportedBy: 'driver-ana', reportedByName: 'Ana Lima', reportedAt: daysAgo(1), receivedAt: daysAgo(1),
      history: [{ type: 'reported', by: 'driver-ana', byName: 'Ana Lima', at: daysAgo(1),
        note: 'Passenger mirror housing cracked, still usable.' }],
      photos: {}, updatedAt: daysAgo(1),
    });

    const results = (failBrakes) => items.filter((i) => !i.frequency).map((i) => {
      const failed = failBrakes && i.id === brakes.id;
      const r = { itemId: i.id, title: i.title, passed: !failed };
      if (i.requiresReading) { r.reading = 72; r.readingLabel = i.readingLabel; }
      if (failed) { r.note = 'Grinding noise from front left when braking.'; r.defectId = 'defect-brakes'; }
      return r;
    });
    await set(`${V12}/inspections/insp-today`, {
      checklistId: 'morning', checklistName: 'Morning Checklist', performedBy: 'driver-dan', performedByName: 'Dan Okafor',
      completedAt: daysAgo(0, 6), receivedAt: daysAgo(0, 7), odometer: 64820, results: results(true),
      failedCount: 1, unsafe: true, expireAt: yearsFromNow(5),
    });
    for (let day = 1; day <= 5; day++) {
      const ana = day % 2 === 0;
      await set(`${V12}/inspections/insp-${day}`, {
        checklistId: 'morning', checklistName: 'Morning Checklist',
        performedBy: ana ? 'driver-ana' : 'driver-dan', performedByName: ana ? 'Ana Lima' : 'Dan Okafor',
        completedAt: daysAgo(day, 6), receivedAt: daysAgo(day, 6), odometer: 64820 - day * 140,
        results: results(false), failedCount: 0, unsafe: false, expireAt: yearsFromNow(5),
      });
    }

    const reminders = [
      ['van-12', 'oilChange', 7500, 6, 160, 58200],
      ['van-12', 'tireRotation', 7500, 6, 160, 58200],
      ['truck-3', 'oilChange', 5000, 6, 175, 113900],
      ['van-7', 'inspection', null, 12, 340, 30000],
      ['car-2', 'oilChange', 5000, 6, 90, 50100],
      // Every 250 hours, 198 to go: not due soon yet (that starts 60 hours ahead).
      ['chipper-1', 'oilChange', 250, null, 20, 1180],
    ];
    for (const [vid, type, dist, months, ago, odo] of reminders) {
      const r = { serviceType: type, title: '', lastServiceDate: daysAgo(ago),
        lastServiceOdometer: odo, notificationsEnabled: false };
      if (months) r.intervalMonths = months;
      if (dist) r.intervalDistance = dist;
      await set(`${F}/vehicles/${vid}/reminders/${id('rem')}`, r);
    }

    // A scanned receipt that's been read and is waiting for a manager. All made up.
    const visit = daysAgo(1).toDate();
    await set(`${F}/vehicles/van-12/receipts/demo-receipt`, {
      createdBy: 'driver-ana', createdByName: 'Ana Lima', createdAt: daysAgo(1), requestedAt: daysAgo(1), readAt: daysAgo(1),
      status: 'needsReview', fileId: 'demo', pageCount: 1, expireAt: yearsFromNow(5), flagsChecked: true,
      result: {
        shopName: 'Main Street Truck & Auto', invoiceNumber: '48213', odometer: 64790, vehicle: '2021 Ford Transit 250',
        date: `${visit.getFullYear()}-${String(visit.getMonth() + 1).padStart(2, '0')}-${String(visit.getDate()).padStart(2, '0')}`,
        lineItems: [
          { description: 'Oil and filter change', category: 'labor', partNumber: null, quantity: 1, unitPrice: 89.95, amount: 89.95 },
          { description: 'Engine oil 15W-40', category: 'part', partNumber: 'EO-1540', quantity: 12, unitPrice: 6.5, amount: 78 },
          { description: 'Oil filter', category: 'part', partNumber: 'FL-2051', quantity: 1, unitPrice: 24.5, amount: 24.5 },
          { description: 'Tire rotation', category: 'labor', partNumber: null, quantity: 1, unitPrice: 40, amount: 40 },
          { description: 'Rotate tires, set pressures', category: 'labor', partNumber: null, quantity: 1, unitPrice: 40, amount: 40 },
          { description: 'Shop supplies', category: 'fee', partNumber: null, quantity: null, unitPrice: null, amount: 12 },
        ],
        subtotal: 284.45, tax: 5.43, total: 289.88, services: ['oilChange', 'tireRotation'],
        jobs: [{ title: 'Oil and filter change', services: ['oilChange'], lines: [0, 1, 2] },
          { title: 'Tire rotation', services: ['tireRotation'], lines: [3, 4] }],
      },
      flags: [
        { what: 'Tire rotation may be charged twice', lines: [3, 4], amounts: [40, 40], verdict: 'worthAsking',
          reason: 'Two separate labor lines describe the same job at the same price.', evidence: 'Rotate tires, set pressures' },
        { what: 'Oil filter alongside the oil change', lines: [0, 2], amounts: [89.95, 24.5], verdict: 'probablyFine',
          reason: 'The oil change price is labor, and parts are listed separately.', evidence: 'Oil and filter change' },
      ],
    });

    // One that was approved, and one scanned twice and deleted.
    const past = {
      createdBy: uid, createdByName: mia, createdAt: daysAgo(20), requestedAt: daysAgo(20), readAt: daysAgo(20),
      status: 'approved', fileId: 'demo', pageCount: 1, expireAt: yearsFromNow(5), flagsChecked: true, flags: [],
      reviewedBy: uid, reviewedByName: mia, reviewedAt: daysAgo(19), serviceIds: [],
      result: {
        shopName: 'Hilltop Truck Service', invoiceNumber: '7731', odometer: 64100, vehicle: '2021 Ford Transit 250', date: null,
        lineItems: [
          { description: 'Replace front brake pads and rotors', category: 'labor', partNumber: null, quantity: 1, unitPrice: 240, amount: 240 },
          { description: 'Front pad set', category: 'part', partNumber: 'BP-118', quantity: 1, unitPrice: 96.4, amount: 96.4 },
          { description: 'Front rotor', category: 'part', partNumber: 'RT-220', quantity: 2, unitPrice: 88, amount: 176 },
          { description: 'Wheel alignment', category: 'labor', partNumber: null, quantity: 1, unitPrice: 129, amount: 129 },
          { description: 'Multi-point inspection', category: 'labor', partNumber: null, quantity: 1, unitPrice: 0, amount: 0 },
          { description: 'Shop supplies', category: 'fee', partNumber: null, quantity: null, unitPrice: null, amount: 18 },
        ],
        subtotal: 659.4, tax: 31.2, total: 690.6, services: ['brakes', 'alignment'],
        jobs: [{ title: 'Front brake pads and rotors', services: ['brakes'], lines: [0, 1, 2] },
          { title: 'Wheel alignment', services: ['alignment'], lines: [3] },
          { title: 'Multi-point inspection', services: [], lines: [4] }],
      },
    };
    await set(`${F}/vehicles/van-12/receipts/demo-approved`, past);
    await set(`${F}/vehicles/van-12/receipts/demo-deleted`, { ...past, createdAt: daysAgo(21), status: 'deleted', statusBefore: 'setAside',
      deletedBy: uid, deletedByName: mia, deletedAt: daysAgo(4) });
    for (const name of ['demo-approved', 'demo-deleted']) {
      await upload(`${F}/vehicles/van-12/receipts/${name}/demo.pdf`, textPdf(['HILLTOP TRUCK SERVICE', 'Invoice 7731', '', 'TOTAL 690.60']), 'application/pdf');
    }

    await upload(`${F}/vehicles/van-12/receipts/demo-receipt/demo.pdf`, textPdf(['MAIN STREET TRUCK & AUTO', 'Invoice 48213', '',
      'Oil and filter change 89.95', 'Engine oil 15W-40 x12 78.00', 'Oil filter 24.50', 'Tire rotation 40.00',
      'Rotate tires, set pressures 40.00', 'Shop supplies 12.00', 'Tax 5.43', 'TOTAL 289.88']), 'application/pdf');

    const services = [
      ['van-12', 'oilChange', 160, 58200, 'Quick Lube', 'approved', mia, uid, 89.99],
      ['van-12', 'tireRotation', 160, 58200, 'Quick Lube', 'approved', mia, uid, 30],
      ['van-12', 'wipers', 2, 64700, 'Auto parts store', 'pending', 'Dan Okafor', 'driver-dan', null],
      ['van-12', 'brakes', 300, 52000, 'Main Street Auto', 'approved', mia, uid, 412.5],
      ['truck-3', 'brakes', 95, 116000, 'Main Street Truck & Auto', 'approved', mia, uid, 612.4],
    ];
    for (const [vid, type, ago, odo, shop, status, byName, by, cost] of services) {
      const sid = id('svc');
      const rec = { date: daysAgo(ago), odometer: odo, serviceType: type, title: '', shop, notes: '', status,
        createdBy: by, createdByName: byName, createdAt: daysAgo(ago), expireAt: yearsFromNow(5) };
      if (status === 'approved') Object.assign(rec, { reviewedBy: uid, reviewedByName: mia, reviewedAt: daysAgo(ago) });
      await set(`${F}/vehicles/${vid}/services/${sid}`, rec);
      if (cost != null) await set(`${F}/vehicles/${vid}/costs/${sid}`, { amount: cost, expireAt: yearsFromNow(5) });
    }

    // Chainsaws and ropes.
    const equipment = [
      { id: 'saw-4', type: 'chainsaw', name: 'Saw 4', vehicleId: 'van-12', make: 'Stihl', model: 'MS 462', barLengthInches: 20 },
      { id: 'saw-7', type: 'chainsaw', name: 'Saw 7', vehicleId: 'van-12', make: 'Husqvarna', model: '572 XP', barLengthInches: 18 },
      { id: 'saw-2', type: 'chainsaw', name: 'Saw 2', vehicleId: 'truck-3', make: 'Stihl', model: 'MS 500i', barLengthInches: 25 },
      { id: 'rope-a', type: 'rope', name: 'Rigging Rope A', vehicleId: 'van-12', diameter: '1/2 in', lengthFeet: 150, minLengthFeet: 100 },
      { id: 'rope-b', type: 'rope', name: 'Rigging Rope B', vehicleId: 'truck-3', diameter: '5/8 in', lengthFeet: 96, minLengthFeet: 100 },
    ];
    for (const e of equipment) {
      const { id: eid, ...data } = e;
      await set(`${F}/equipment/${eid}`, {
        make: '', model: '', serialNumber: '', notes: '', diameter: '', createdAt: daysAgo(200), ...data,
      });
    }
    await set(`${F}/equipment/saw-7/defects/defect-chainbrake`, {
      title: 'Chain brake', details: "Chain brake doesn't engage on kickback test.", unsafe: true, status: 'open',
      reportedBy: 'driver-ana', reportedByName: 'Ana Lima', reportedAt: daysAgo(0, 8), receivedAt: daysAgo(0, 8),
      history: [{ type: 'reported', by: 'driver-ana', byName: 'Ana Lima', at: daysAgo(0, 8),
        note: "Chain brake doesn't engage on kickback test." }],
      photos: {}, updatedAt: daysAgo(0, 8),
    });
    await set(`${F}/equipment/rope-a/lengthChanges/change-1`, {
      amountFeet: 12, reason: 'Cut out a section with a flat spot from a pinch.', status: 'pending',
      submittedBy: 'driver-dan', submittedByName: 'Dan Okafor', submittedAt: daysAgo(0, 15), expireAt: yearsFromNow(5),
    });
    await set(`${F}/equipment/rope-a/lengthChanges/change-0`, {
      amountFeet: 8, reason: 'Trimmed glazed end.', status: 'approved', submittedBy: 'driver-ana', submittedByName: 'Ana Lima',
      submittedAt: daysAgo(30), reviewedBy: uid, reviewedByName: mia, reviewedAt: daysAgo(29), expireAt: yearsFromNow(5),
    });

    // Van 12's contents; Dan is its truck lead.
    await set(`${F}/vehicles/van-12`, { contentsEditorUid: 'driver-dan' }, { merge: true });
    const contents = [
      ['Cab', 'First-aid kit', 1, ''],
      ['Cab', 'Fire extinguisher (5 lb ABC)', 1, 'Behind the driver seat'],
      ['Cab', 'Reflective triangles', 3, ''],
      ['Cab', 'Spill kit', 1, 'Under the passenger seat'],
      ['Left side box', 'Felling wedges', 6, ''],
      ['Left side box', 'Bar oil (gallon)', 2, ''],
      ['Left side box', 'Mix gas cans', 2, '50:1 — red cans only'],
      ['Left side box', 'File kit', 1, ''],
      ['Right side box', 'Hard hats', 4, ''],
      ['Right side box', 'Chainsaw chaps', 4, ''],
      ['Right side box', 'Ear muffs', 4, ''],
      ['Right side box', 'Work gloves (pairs)', 8, ''],
      ['Bed', 'Traffic cones', 6, ''],
      ['Bed', 'Rakes', 2, ''],
      ['Bed', 'Pole saw', 1, ''],
      ['Bed', 'Rigging blocks', 2, ''],
      ['', 'Rain gear', null, 'One set per person'],
    ];
    for (const [location, name, quantity, notes] of contents) {
      await set(`${F}/vehicles/van-12/contents/${id('item')}`, {
        name, quantity, location, notes, updatedAt: daysAgo(3), updatedBy: 'driver-dan', updatedByName: 'Dan Okafor',
      });
    }

    // Chains.
    const size = (inches) => ({ key: `in${String(inches).replace('.', '_')}`, inches });
    await set(`${F}/vehicles/van-12/chains/inventory`, {
      sizes: [size(16), size(18), size(20)], counts: { in16: 6, in18: 9, in20: 4 }, updatedAt: daysAgo(0, 16),
    });
    await set(`${F}/vehicles/truck-3/chains/inventory`, {
      sizes: [size(20), size(25)], counts: { in20: 5, in25: 3 }, updatedAt: daysAgo(1, 16),
    });
    const chainLog = (kind, ago, by, byName, items) => set(`${F}/vehicles/van-12/chainLogs/${id('chain')}`, {
      kind, items, loggedBy: by, loggedByName: byName, loggedAt: daysAgo(ago, 16), receivedAt: daysAgo(ago, 16),
      expireAt: yearsFromNow(5),
    });
    const chainItem = (inches, { dull = 0, discarded = 0, added = 0, adjustment = 0 }) =>
      ({ sizeKey: size(inches).key, inches, dull, discarded, added, adjustment });
    await chainLog('usedBox', 0, 'driver-dan', 'Dan Okafor', [chainItem(16, { dull: 2 }), chainItem(18, { dull: 3, discarded: 1 }), chainItem(20, { dull: 1 })]);
    await chainLog('added', 1, 'driver-ana', 'Ana Lima', [chainItem(18, { added: 6 }), chainItem(20, { added: 2 })]);
    await chainLog('usedBox', 1, 'driver-ana', 'Ana Lima', [chainItem(16, { dull: 1 }), chainItem(18, { dull: 2 })]);
    await chainLog('usedBox', 2, 'driver-dan', 'Dan Okafor', [chainItem(18, { dull: 2, discarded: 1 }), chainItem(20, { discarded: 1 })]);

    await set(`appOwners/${uid}`, { addedAt: daysAgo(400) });
    await set('crashReports/crash-1', {
      kind: 'crash', note: 'Adding a photo to a checklist', reportedBy: 'driver-dan', reportedByName: 'Dan Okafor',
      createdAt: daysAgo(0, 7), receivedAt: daysAgo(0, 7), expireAt: yearsFromNow(1), appVersion: '1.3 (30.1)',
      osVersion: 'iOS 27.3', device: 'iPhone17,1', summary: 'Exception type 6, code 1, signal 5', log: '{}',
    });
    await set('crashReports/problem-1', {
      kind: 'problem', note: 'The Upcoming tab was stuck loading', reportedBy: 'driver-ana', reportedByName: 'Ana Lima',
      createdAt: daysAgo(2, 15), receivedAt: daysAgo(2, 15), expireAt: yearsFromNow(1), appVersion: '1.3 (30.1)',
      osVersion: 'iOS 26.4', device: 'iPhone15,4',
    });

    await set('invites/invite-sam', {
      fleetId: 'demo-fleet', fleetName: 'Acme Delivery', email: 'sam.new@demo.test', role: 'driver',
      invitedBy: uid, invitedByName: mia, createdAt: daysAgo(1), status: 'pending',
    });
  });

  await env.cleanup();
  console.log(`Seeded demo fleet for ${EMAIL} (${uid})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
