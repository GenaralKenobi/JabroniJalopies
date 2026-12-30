import { deleteDraftPhotos } from './draftPhotos';

// What's been typed into a form that isn't saved yet, kept on the phone in case the iPhone closes or
// reloads the website part way through (see ui/useKeptForm.ts). Signing out clears it.

/** `values` holds only what was changed; `photoIds` are in draftPhotos.ts. */
export interface KeptForm { path: string; values: Record<string, string>; photoIds: string[]; savedAt: number }

/** Long enough for a lunch break, short enough that yesterday's form doesn't come back. */
export const KEEP_MS = 12 * 3600_000;

const PREFIX = 'form:';
const formKey = (person: string, path: string) => `${PREFIX}${person}:${path}`;

function read(key: string): KeptForm | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as KeptForm : undefined;
  } catch { return undefined; }
}

export const isFresh = (form: KeptForm, now = Date.now()) => now - form.savedAt < KEEP_MS;

export function keepForm(person: string, form: KeptForm) {
  try { localStorage.setItem(formKey(person, form.path), JSON.stringify(form)); } catch { /* storage full or blocked */ }
}

export function keptForm(person: string, path: string): KeptForm | undefined {
  const form = read(formKey(person, path));
  return form && isFresh(form) ? form : undefined;
}

export function dropForm(person: string, path: string) { drop(formKey(person, path)); }

function drop(key: string) {
  const form = read(key);
  try { localStorage.removeItem(key); } catch { /* blocked */ }
  if (form) deleteDraftPhotos(form.photoIds).catch(() => undefined);
}

/** The unfinished form this person last typed in. Also removes forms that are too old. */
export function latestForm(person: string): KeptForm | undefined {
  let keys: string[] = [];
  try { keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)); } catch { /* blocked */ }
  let latest: KeptForm | undefined;
  for (const key of keys) {
    const form = read(key);
    if (!form || !isFresh(form)) { drop(key); continue; }
    if (key === formKey(person, form.path) && form.savedAt > (latest?.savedAt ?? 0)) latest = form;
  }
  return latest;
}
