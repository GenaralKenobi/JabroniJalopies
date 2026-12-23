import { describe, expect, test } from 'vitest';
import { applySetupSpecs, defaultSpecSections, setupSpecValues } from '../src/logic/defaults';
import { fillSpecs, normalizeVin, readVinResult, undoVinFill, vinCheckDigitOk, vinFormFill, vinWellFormed } from '../src/logic/vin';

const VIN = '1M8GDM9AXKP042788'; // The standard check-digit example; its check digit is X.
const result = {
  Make: 'FORD', Model: 'Transit', ModelYear: '2021', Series: 'T-250', Trim: '', BodyClass: 'Van',
  DisplacementL: '3.5', EngineConfiguration: 'V-Shaped', EngineCylinders: '6', FuelTypePrimary: 'Gasoline',
  TransmissionSpeeds: '10', TransmissionStyle: 'Automatic', DriveType: 'Not Applicable',
  GVWR: 'Class 2H: 9,001 - 10,000 lb (4,082 - 4,536 kg)', GVWR_to: 'Class 2H: 9,001 - 10,000 lb (4,082 - 4,536 kg)',
};
const value = (sections: ReturnType<typeof defaultSpecSections>, label: string) =>
  sections.flatMap((s) => s.rows).find((r) => r.label === label)?.value;

describe('VINs', () => {
  test('check digit', () => {
    expect(vinCheckDigitOk(VIN)).toBe(true);
    expect(vinCheckDigitOk('11111111111111111')).toBe(true);
    expect(vinCheckDigitOk('1M8GDM9AXKP042789')).toBe(false);
    expect(vinWellFormed('1M8GDM9AXKPO42788')).toBe(false);
    expect(normalizeVin(' 1m8-gdm9axkp042788 ')).toBe(VIN);
  });

  test('reads what the VIN database sends', () => {
    const details = readVinResult(VIN, result)!;
    expect([details.year, details.make, details.model]).toEqual([2021, 'Ford', 'Transit']);
    expect(Object.fromEntries(details.specs.map((s) => [s.label, s.value]))).toEqual({
      Series: 'T-250', 'Body style': 'Van', Engine: '3.5L V6', 'Fuel type': 'Gasoline',
      Transmission: '10-speed Automatic', GVWR: 'Class 2H: 9,001 - 10,000 lb',
    });
    expect(readVinResult(VIN, { ...result, Make: 'MERCEDES-BENZ' })!.make).toBe('Mercedes-Benz');
    expect(readVinResult(VIN, { ...result, Make: 'GMC' })!.make).toBe('GMC');
    expect(readVinResult(VIN, { ...result, Make: '' })).toBeUndefined();
  });

  test('tidies wording real vehicles come back with', () => {
    const specs = readVinResult(VIN, { ...result, EngineModel: '3.5L V6 Cyclone', DriveType: '4WD/4-Wheel Drive/4x4',
      GVWR: 'Class 1: 6,000 lb or less (2,722 kg or less)', GVWR_to: '' })!.specs;
    const found = Object.fromEntries(specs.map((s) => [s.label, s.value]));
    expect([found.Engine, found['Drive type'], found.GVWR]).toEqual(['3.5L V6 Cyclone', '4WD', 'Class 1: 6,000 lb or less']);
  });

  test('fills only empty specs, and running it twice changes nothing', () => {
    const sections = defaultSpecSections();
    sections[0].rows.find((r) => r.label === 'Fuel type')!.value = 'E85';
    const filled = fillSpecs(readVinResult(VIN, result)!, sections);
    expect(value(filled, 'Fuel type')).toBe('E85');
    expect(value(filled, 'GVWR')).toBe('Class 2H: 9,001 - 10,000 lb');
    expect(filled[0].title).toBe('Vehicle Details');
    expect(value(filled, 'Engine')).toBe('3.5L V6');
    expect(value(sections, 'GVWR')).toBe('');
    expect(fillSpecs(readVinResult(VIN, result)!, filled)).toEqual(filled);
  });

  test('tire and oil boxes write only what changed', () => {
    const sections = defaultSpecSections().filter((s) => s.title !== 'Fluids');
    const before = setupSpecValues(sections);
    const latest = applySetupSpecs({ ...before, 'Rear pressure (cold, PSI)': '80' }, before, sections);
    const after = applySetupSpecs({ ...before, 'Tire size': ' LT245/75R17 ', 'Oil capacity': '6 qt' }, before, latest);
    expect(value(after, 'Tire size')).toBe('LT245/75R17');
    expect(value(after, 'Rear pressure (cold, PSI)')).toBe('80');
    expect(value(after, 'Oil capacity')).toBe('6 qt');
    expect(after.map((s) => s.title)).toEqual(['Tires & Wheels', 'Parts & Capacities', 'Fluids']);
    expect(applySetupSpecs(before, before, sections)).toEqual(sections);
  });

  test('typed details stay, and a corrected VIN takes back only its own', () => {
    const details = readVinResult(VIN, result)!;
    const fill = vinFormFill(details, { year: 2026, make: '', model: 'Transit 250' }, true);
    expect(fill).toEqual({ year: 2021, make: 'Ford' });
    expect(undoVinFill(fill, { year: 2021, make: 'Ford', model: 'Transit 250' }, 2026)).toEqual({ year: 2026, make: '' });
    expect(undoVinFill(fill, { year: 2020, make: 'Ford Pro', model: '' }, 2026)).toEqual({});
    expect(vinFormFill(details, { year: 2019, make: 'Ram', model: '3500' }, false)).toEqual({});
  });
});
