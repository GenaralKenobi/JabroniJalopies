import type { ChecklistItem, ChecklistTemplate, SpecSection, Vehicle } from './model';

const uuid = () => crypto.randomUUID().toUpperCase();

/** The starter checklist created with every new fleet (ChecklistDefaults.swift). */
export function morningChecklist(): Omit<ChecklistTemplate, 'id'> {
  const item = (title: string, reading?: string, unsafe = false): ChecklistItem => ({
    id: uuid(), title, requiresReading: reading != null, readingLabel: reading ?? '', unsafeIfFailed: unsafe,
  });
  return {
    name: 'Morning Checklist',
    items: [
      item('Tires — inflation and tread', undefined, true),
      item('Lowest tire pressure', 'PSI'),
      item('Brakes and parking brake', undefined, true),
      item('Headlights, brake lights and turn signals', undefined, true),
      item('Windshield, wipers and washer fluid'),
      item('Mirrors'),
      item('Horn'),
      item('Seat belts', undefined, true),
      item('Fluid leaks under vehicle'),
      item('Engine oil level'),
      item('Warning lights on dash'),
      item('Fire extinguisher and first-aid kit'),
      item('Coolant level'),
      item('Lug nuts and wheels'),
      item('Backup alarm'),
      item('Load and tools secured', undefined, true),
    ],
    vehicleIds: [],
    updatedAt: new Date(),
  };
}

/** The template's items not already on a checklist (by title), to add one at a time. */
export function commonItems(items: ChecklistItem[]): ChecklistItem[] {
  const existing = new Set(items.map((i) => i.title.trim().toLowerCase()));
  return morningChecklist().items.filter((i) => !existing.has(i.title.toLowerCase()));
}

export const newChecklistItem = (title = ''): ChecklistItem =>
  ({ id: uuid(), title, requiresReading: false, readingLabel: '', unsafeIfFailed: false });

const SPEC_TEMPLATE: [string, string[]][] = [
  ['Fluids', ['Engine oil', 'Oil capacity', 'Coolant', 'Transmission fluid', 'Brake fluid',
    'Power steering fluid', 'Differential / axle oil', 'DEF', 'Washer fluid', 'Fuel type']],
  ['Tires & Wheels', ['Tire size', 'Brand / model', 'Load index / speed rating', 'Front pressure (cold, PSI)',
    'Rear pressure (cold, PSI)', 'Spare pressure (PSI)', 'Lug nut torque', 'Dual rear wheels']],
  ['Parts & Capacities', ['Oil filter', 'Engine air filter', 'Cabin air filter', 'Battery (group / CCA)',
    'Wiper blades', 'Headlight bulb', 'GVWR', 'Towing capacity']],
];

export function defaultSpecSections(): SpecSection[] {
  return SPEC_TEMPLATE.map(([title, rows]) => ({
    id: uuid(), title, rows: rows.map((label) => ({ id: uuid(), label, value: '' })),
  }));
}

/** Specs that can be filled in while setting a vehicle up, because a VIN doesn't include them (SetupSpecs.swift). */
export const SETUP_SPECS = [
  { label: 'Tire size', section: 'Tires & Wheels', placeholder: 'e.g. LT245/75R17' },
  { label: 'Front pressure (cold, PSI)', section: 'Tires & Wheels', placeholder: 'PSI' },
  { label: 'Rear pressure (cold, PSI)', section: 'Tires & Wheels', placeholder: 'PSI' },
  { label: 'Spare pressure (PSI)', section: 'Tires & Wheels', placeholder: 'PSI' },
  { label: 'Engine oil', section: 'Fluids', placeholder: 'e.g. 5W-30' },
  { label: 'Oil capacity', section: 'Fluids', placeholder: 'e.g. 6 qt' },
];

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.toLowerCase();

export function setupSpecValues(sections: SpecSection[]): Record<string, string> {
  const rows = sections.flatMap((s) => s.rows);
  return Object.fromEntries(SETUP_SPECS.map(({ label }) => [label, rows.find((r) => sameText(r.label, label))?.value ?? '']));
}

/** Writes only the values that changed on the form, so anything else someone edited meanwhile is kept. */
export function applySetupSpecs(values: Record<string, string>, original: Record<string, string>, sections: SpecSection[]): SpecSection[] {
  const updated = structuredClone(sections);
  for (const { label, section: title } of SETUP_SPECS) {
    const value = (values[label] ?? '').trim();
    if (value === (original[label] ?? '').trim()) continue;
    const row = updated.flatMap((s) => s.rows).find((r) => sameText(r.label, label));
    if (row) { row.value = value; continue; }
    const added = { id: uuid(), label, value };
    const section = updated.find((s) => sameText(s.title, title));
    if (section) section.rows.push(added);
    else updated.push({ id: uuid(), title, rows: [added] });
  }
  return updated;
}

/** Sections with only the rows that have values (what the quick view shows). */
export function filledSpecs(sections: SpecSection[]): SpecSection[] {
  return sections.map((s) => ({ ...s, rows: s.rows.filter((r) => r.value.trim()) })).filter((s) => s.rows.length);
}

export function newVehicle(): Omit<Vehicle, 'id'> {
  return {
    name: '', make: '', model: '', year: new Date().getFullYear(), vin: '', licensePlate: '', odometer: 0,
    assignedUids: [], specSections: defaultSpecSections(),
  };
}

export { uuid };
