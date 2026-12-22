// Checking VINs and using what NHTSA's free vehicle database says about them.
// The app's copies are Logic/VIN.swift, Logic/VINDetails.swift and Backend/VINLookup.swift.
import { uuid } from './defaults';
import type { SpecSection } from './model';

const VALUES: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

export const normalizeVin = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** 17 letters and numbers, never I, O or Q. */
export const vinWellFormed = (vin: string) => /^[A-HJ-NPR-Z0-9]{17}$/.test(vin);

/** The 9th character is worked out from the others, so most typos fail this. Vehicles from outside the US and Canada may too. */
export function vinCheckDigitOk(vin: string): boolean {
  if (!vinWellFormed(vin)) return false;
  const remainder = [...vin].reduce((sum, c, i) => sum + (VALUES[c] ?? Number(c)) * WEIGHTS[i], 0) % 11;
  return vin[8] === (remainder === 10 ? 'X' : String(remainder));
}

export interface VinDetails { vin: string; year?: number; make: string; model: string; specs: { label: string; value: string }[] }

export const VIN_SECTION = 'Vehicle Details';

export const vinTitle = (d: VinDetails) => [d.year, d.make, d.model].filter(Boolean).join(' ');

/** Reads one result from NHTSA's DecodeVinValues; undefined when it doesn't recognise the VIN. */
export function readVinResult(vin: string, result: Record<string, unknown>): VinDetails | undefined {
  const field = (name: string) => {
    const value = typeof result[name] === 'string' ? (result[name] as string).trim() : '';
    return value.toLowerCase() === 'not applicable' ? '' : value;
  };
  const make = tidyMake(field('Make'));
  if (!make) return undefined;
  const year = Number(field('ModelYear'));
  const speeds = field('TransmissionSpeeds');
  const specs: [string, string][] = [
    ['Series', field('Series')],
    ['Trim', field('Trim')],
    ['Body style', field('BodyClass')],
    ['Cab', field('BodyCabType')],
    ['Engine', engine(field('DisplacementL'), field('EngineConfiguration'), field('EngineCylinders'), field('EngineModel'))],
    ['Fuel type', [field('FuelTypePrimary'), field('FuelTypeSecondary')].filter(Boolean).join(' / ')],
    ['Transmission', [speeds && `${speeds}-speed`, field('TransmissionStyle')].filter(Boolean).join(' ')],
    ['Drive type', field('DriveType').split('/')[0]], // "4WD/4-Wheel Drive/4x4"
    ['Brake system', field('BrakeSystemType')],
    ['GVWR', weight(field('GVWR'), field('GVWR_to'))],
  ];
  return {
    vin, year: year > 1900 ? year : undefined, make, model: field('Model'),
    specs: specs.filter(([, value]) => value).map(([label, value]) => ({ label, value })),
  };
}

/** "MERCEDES-BENZ" → "Mercedes-Benz", but "GMC" and "BMW" stay as they are. */
function tidyMake(make: string): string {
  if (make.length <= 3 && !['RAM', 'KIA'].includes(make.toUpperCase())) return make;
  return make.toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());
}

function engine(liters: string, layout: string, cylinders: string, model: string): string {
  const kind = { 'v-shaped': `V${cylinders}`, 'in-line': `Inline-${cylinders}` }[layout.toLowerCase()] ?? `${cylinders}-cylinder`;
  const size = [Number(liters) > 0 && `${Number(liters).toFixed(1)}L`, cylinders && kind].filter(Boolean).join(' ');
  // Some makers repeat the size in the engine's name.
  return model.startsWith(size) ? model : [size, model].filter(Boolean).join(' ');
}

/** NHTSA gives a weight class, sometimes as a from–to pair, with kilograms in brackets that are left out here. */
function weight(from: string, to: string): string {
  const pounds = (text: string) => text.replace(/\s*\([^)]*kg[^)]*\)/g, '').trim();
  return [...new Set([pounds(from), pounds(to)].filter(Boolean))].join(' to ');
}

/** Fills the details into a truck's specs. Values someone already entered are never changed. */
export function fillSpecs(details: VinDetails, sections: SpecSection[]): SpecSection[] {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.toLowerCase();
  const filled = structuredClone(sections);
  const newRows: SpecSection['rows'] = [];
  for (const { label, value } of details.specs) {
    const row = filled.flatMap((s) => s.rows).find((r) => same(r.label, label));
    if (!row) newRows.push({ id: uuid(), label, value });
    else if (!row.value.trim()) row.value = value;
  }
  if (!newRows.length) return filled;
  const existing = filled.find((s) => same(s.title, VIN_SECTION));
  if (existing) existing.rows.push(...newRows);
  else filled.unshift({ id: uuid(), title: VIN_SECTION, rows: newRows });
  return filled;
}

type Basics = { year: number; make: string; model: string };

/** What a VIN changes on the form: the year if nobody picked one, and make and model if they're empty. */
export function vinFormFill(details: VinDetails, form: Basics, yearIsDefault: boolean): Partial<Basics> {
  return {
    ...(yearIsDefault && details.year ? { year: details.year } : {}),
    ...(form.make.trim() ? {} : { make: details.make }),
    ...(form.model.trim() || !details.model ? {} : { model: details.model }),
  };
}

/** Takes back what an earlier VIN filled in, unless it's been edited since. */
export function undoVinFill(filled: Partial<Basics>, form: Basics, defaultYear: number): Partial<Basics> {
  return {
    ...(filled.year != null && filled.year === form.year ? { year: defaultYear } : {}),
    ...(filled.make != null && filled.make === form.make ? { make: '' } : {}),
    ...(filled.model != null && filled.model === form.model ? { model: '' } : {}),
  };
}

/** Looks a VIN up in NHTSA's free database. Only the VIN is sent. */
export async function lookUpVin(vin: string, signal?: AbortSignal): Promise<VinDetails> {
  let response: Response;
  try {
    response = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`,
      { signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]), referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error("Couldn't reach the VIN database. You can save now and look the VIN up later from Edit Vehicle.");
  }
  if (!response.ok) throw new Error("The VIN database isn't answering right now. Try again later, or fill in the details yourself.");
  const body = await response.json().catch(() => undefined) as { Results?: Record<string, unknown>[] } | undefined;
  if (!body?.Results?.[0]) throw new Error("The VIN database sent an answer the website couldn't read. Try again later.");
  const details = readVinResult(vin, body.Results[0]);
  if (!details) throw new Error("The VIN database doesn't recognise this VIN. Check it for typos, or fill in the details yourself.");
  return details;
}
