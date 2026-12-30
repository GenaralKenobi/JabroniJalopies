import { beforeEach, describe, expect, test } from 'vitest';
import { KEEP_MS, dropForm, keepForm, keptForm, latestForm } from '../src/data/keptForms';

// Just enough of a browser's localStorage.
beforeEach(() => {
  const storage = Object.create({
    getItem(key: string) { return (this as Record<string, string>)[key] ?? null; },
    setItem(key: string, value: string) { (this as Record<string, string>)[key] = value; },
    removeItem(key: string) { delete (this as Record<string, string>)[key]; },
  });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

const form = (path: string, savedAt = Date.now()) => ({ path, values: { title: path }, photoIds: [], savedAt });

describe('half-typed forms', () => {
  test('come back for the same person and page only', () => {
    keepForm('mia', form('/v/1/report'));
    expect(keptForm('mia', '/v/1/report')?.values.title).toBe('/v/1/report');
    expect(keptForm('mia', '/v/2/report')).toBeUndefined();
    expect(keptForm('dan', '/v/1/report')).toBeUndefined();
    dropForm('mia', '/v/1/report');
    expect(keptForm('mia', '/v/1/report')).toBeUndefined();
  });
  test('the last one typed in is reopened', () => {
    const now = Date.now();
    keepForm('mia', form('/a', now - 2000));
    keepForm('mia', form('/b', now - 1000));
    keepForm('dan', form('/c', now));
    expect(latestForm('mia')?.path).toBe('/b');
  });
  test('old ones are forgotten', () => {
    keepForm('mia', form('/a', Date.now() - KEEP_MS));
    expect(keptForm('mia', '/a')).toBeUndefined();
    expect(latestForm('mia')).toBeUndefined();
    expect(Object.keys(localStorage)).toEqual([]);
  });
});
