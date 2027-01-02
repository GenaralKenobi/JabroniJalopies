import {
  documentId, getDocFromServer, getDocsFromServer, limit, orderBy, query, waitForPendingWrites, where,
} from 'firebase/firestore';
import { fb } from './firebase';
import { P } from './paths';
import { savedPhotos } from './savedPhotos';
import { signal } from './signal';
import type { FleetStore } from './fleet';

// Makes the website usable with no signal:
// - /sw.js (sw/sw.js) keeps the website itself on the phone.
// - Firestore keeps every record it has loaded, and changes waiting to be sent (firebase.ts).
// - saveOfflineCopy, below, loads the records that are otherwise only loaded when a page is opened.

export function setUpOfflineCopy() {
  // Asks the browser not to clear the saved data when space runs short. It may say no.
  navigator.storage?.persist?.().catch(() => undefined);
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').then((registration) => {
    // A Home Screen website can stay open for days: look for updates when it's opened again.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => undefined);
    });
  }).catch(() => undefined);
}

// ---------- Changes waiting to be sent ----------

/** Resolves once everything changed on this phone so far has reached the server. */
export const whenSent = () => waitForPendingWrites(fb().db).catch(() => undefined);

/** Whether changes are still waiting to be sent, after giving them a moment to go. */
export function hasUnsentChanges(waitMs = 1500): Promise<boolean> {
  return Promise.race([
    whenSent().then(() => false),
    new Promise<boolean>((resolve) => { setTimeout(() => resolve(true), waitMs); }),
  ]);
}

// ---------- Records saved ahead of time ----------

const REFRESH_MS = 24 * 3600_000;
const key = (fleetId: string, id: string) => `offlineCopy.${fleetId}.${id}`;

function savedAt(fleetId: string, id: string): number {
  try { return Number(localStorage.getItem(key(fleetId, id)) ?? 0); } catch { return 0; }
}

/** Whether this truck's, saw's or rope's lists and recent history have been saved on this phone. */
export const hasOfflineCopy = (fleetId: string, id: string) => savedAt(fleetId, id) > 0;

/**
 * Saves each truck's lists and most recent history, plus photos of open problems for managers
 * (as the app does). Once a day per truck and only the newest records, because every record
 * loaded counts towards Firebase's free allowance. Stops at the first problem and carries on
 * the next time it's called.
 */
export async function saveOfflineCopy(s: FleetStore, stopped: () => boolean) {
  const f = s.fleetId;
  const isDue = (id: string) => Date.now() - savedAt(f, id) > REFRESH_MS;
  const done = (id: string) => { try { localStorage.setItem(key(f, id), String(Date.now())); } catch { /* storage full */ } };
  const canGoOn = () => !stopped() && signal.online;

  for (const { id: v } of s.sortedVehicles) {
    if (!canGoOn()) return;
    if (!isDue(v)) continue;
    const [services] = await Promise.all([
      getDocsFromServer(query(P.services(f, v), orderBy('date', 'desc'), limit(10))),
      getDocsFromServer(P.contents(f, v)),
      getDocsFromServer(query(P.inspections(f, v), orderBy('completedAt', 'desc'), limit(6))),
      getDocsFromServer(query(P.defects(f, v), orderBy('reportedAt', 'desc'), limit(10))),
      getDocFromServer(P.chainInventory(f, v)),
      getDocsFromServer(query(P.chainLogs(f, v), orderBy('loggedAt', 'desc'), limit(5))),
    ]);
    if (s.can('seeCosts') && !services.empty) {
      await getDocsFromServer(query(P.costs(f, v), where(documentId(), 'in', services.docs.map((d) => d.id))));
    }
    done(v);
  }
  for (const item of [...s.equipment]) {
    if (!canGoOn()) return;
    if (!isDue(item.id)) continue;
    await getDocsFromServer(query(P.equipmentDefects(f, item.id), orderBy('reportedAt', 'desc'), limit(5)));
    if (item.type === 'rope') {
      await getDocsFromServer(query(P.lengthChanges(f, item.id), orderBy('submittedAt', 'desc'), limit(5)));
    }
    done(item.id);
  }

  const paths = s.allOpenDefects.flatMap((e) => Object.values(e.defect.photos ?? {}).map((p) => p.path)).filter((p): p is string => !!p);
  savedPhotos.keep(paths);
  if (!s.isManager && !s.can('closeProblems')) return;
  for (const path of paths) {
    if (!canGoOn()) return;
    await savedPhotos.save(path);
  }
}
