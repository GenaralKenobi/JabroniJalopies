import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { getDraftPhoto, putDraftPhoto } from '../data/draftPhotos';
import { dropForm, keepForm, keptForm, latestForm } from '../data/keptForms';
import type { FleetStore } from '../data/fleet';

type Photos = Record<string, Blob>;
const personIn = (fleet: FleetStore) => `${fleet.uid}:${fleet.fleetId}`;

/**
 * Keeps what's typed into a form if the website is closed or reloaded part way through, and puts it
 * back when the form is opened again. Leaving the form for another page still discards it, as in
 * the app. `restore` gets only the values that had been changed. Call the returned function when saving.
 */
export function useKeptForm(fleet: FleetStore, values: Record<string, string>, restore: (saved: Record<string, string>) => void,
  photos?: { all: Photos; set: Dispatch<SetStateAction<Photos>> }): () => void {
  const [person] = useState(() => personIn(fleet));
  const [path] = useState(() => window.location.pathname);
  const [first] = useState(values);
  const [saved] = useState(() => keptForm(person, path));
  /** Photos from last time that are still being read. */
  const [loading, setLoading] = useState<string[]>(saved?.photoIds ?? []);
  const stored = useRef(new Set(saved?.photoIds));
  const restoring = useRef(!!saved);
  const done = useRef(false);

  useLayoutEffect(() => {
    if (!saved) return;
    restore(saved.values);
    if (!saved.photoIds.length) return;
    Promise.all(saved.photoIds.map(async (id) => [id, await getDraftPhoto(id).catch(() => undefined)] as const)).then((entries) => {
      const found = Object.fromEntries(entries.filter(([, blob]) => blob) as [string, Blob][]);
      photos?.set((now) => ({ ...found, ...now }));
      setLoading([]);
    });
    // Only when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changed = Object.fromEntries(Object.entries(values).filter(([name, value]) => value !== first[name]));
  const photoIds = [...new Set([...loading, ...Object.keys(photos?.all ?? {})])];
  const now = JSON.stringify([changed, photoIds]);

  useEffect(() => {
    // The first time, the saved values haven't been put back yet.
    if (restoring.current) { restoring.current = false; return; }
    if (done.current) return;
    for (const [id, blob] of Object.entries(photos?.all ?? {})) {
      if (stored.current.has(id)) continue;
      stored.current.add(id);
      putDraftPhoto(id, blob).catch(() => undefined);
    }
    if (Object.keys(changed).length || photoIds.length) keepForm(person, { path, values: changed, photoIds, savedAt: Date.now() });
    else dropForm(person, path);
    // `now` stands for everything that's kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  // Going to another page discards the form. Closing or reloading the website doesn't run this.
  useEffect(() => () => {
    if (window.location.pathname !== path) dropForm(person, path);
  }, [person, path]);

  return () => { done.current = true; dropForm(person, path); };
}

/**
 * When an iPhone closes a Home Screen website in the background, it reopens on the first page.
 * This goes back to the form that was being filled in. A browser tab reopens its own page.
 */
let opening = window.location.pathname === '/'
  && ((navigator as { standalone?: boolean }).standalone === true || window.matchMedia('(display-mode: standalone)').matches);

export function useReopenForm(fleet: FleetStore) {
  const navigate = useNavigate();
  const { ready } = fleet;
  useLayoutEffect(() => {
    if (!ready || !opening) return;
    opening = false;
    const form = latestForm(personIn(fleet));
    if (form && window.location.pathname === '/') navigate(form.path);
  }, [fleet, ready, navigate]);
}
