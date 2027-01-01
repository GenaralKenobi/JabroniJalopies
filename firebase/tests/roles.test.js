// Roles and single abilities: owner, manager, mechanic, driver, viewer.

import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
  collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage';

const F = 'fleets/f1';
const V = `${F}/vehicles/v1`;
let env;
const token = (uid) => ({ email: `${uid}@example.com`, email_verified: true });
const db = (uid) => env.authenticatedContext(uid, token(uid)).firestore();
const files = (uid) => env.authenticatedContext(uid, token(uid)).storage();
const at = (uid, path) => doc(db(uid), path);
const admin = (work) => env.withSecurityRulesDisabled((ctx) => work(ctx.firestore(), ctx.storage()));
const service = (uid, status) => ({ createdBy: uid, status, title: 'Oil change' });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-maintenance',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 },
  });
});
after(async () => { await env.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await admin(async (d) => {
    // No ownerUids: how every fleet starts. Olive created it.
    await setDoc(doc(d, F), { name: 'Acme', createdBy: 'olive', receiptScanning: true, usage: {} });
    const people = {
      olive: { role: 'manager' }, max: { role: 'manager' }, mel: { role: 'manager' },
      mick: { role: 'driver', kind: 'mechanic' }, dan: { role: 'driver' }, vera: { role: 'driver', kind: 'viewer' },
    };
    for (const [uid, m] of Object.entries(people)) {
      await setDoc(doc(d, `${F}/members/${uid}`), { displayName: uid, seesAllVehicles: true, ...m });
      await setDoc(doc(d, `${F}/contacts/${uid}`), { email: `${uid}@example.com`, phone: '' });
    }
    await setDoc(doc(d, V), { name: 'Truck 1', odometer: 1000, assignedUids: [], specSections: [], summary: { openDefects: 1 } });
    await setDoc(doc(d, `${F}/vehicles/v2`), { name: 'Truck 2', odometer: 5, assignedUids: [], specSections: [] });
    await setDoc(doc(d, `${V}/defects/d1`), { status: 'open', reportedBy: 'dan', history: [], photos: {} });
    await setDoc(doc(d, `${V}/services/done`), service('dan', 'approved'));
    await setDoc(doc(d, `${V}/services/waiting`), service('dan', 'pending'));
    await setDoc(doc(d, `${V}/services/mick`), service('mick', 'pending'));
    await setDoc(doc(d, `${V}/costs/done`), { amount: 90 });
    await setDoc(doc(d, `${V}/reminders/r1`), { title: 'Oil', lastServiceDate: new Date(0), lastServiceOdometer: 0 });
    await setDoc(doc(d, `${V}/receipts/x1`), { createdBy: 'dan', status: 'needsReview', result: {} });
    await setDoc(doc(d, `${V}/chains/inventory`), { sizes: [], changes: {} });
    await setDoc(doc(d, `${V}/contents/c1`), { name: 'Jack' });
    await setDoc(doc(d, `${F}/equipment/saw`), { type: 'chainsaw', vehicleId: 'v1', name: 'Saw' });
    await setDoc(doc(d, `${F}/equipment/rope`), { type: 'rope', vehicleId: 'v1', name: 'Rope', lengthFeet: 100 });
    await setDoc(doc(d, `${F}/equipment/rope/lengthChanges/l1`), { submittedBy: 'dan', status: 'pending', amountFeet: 5 });
    await setDoc(doc(d, `${F}/checklists/daily`), { name: 'Daily' });
  });
});

const setCan = (uid, can) => admin((d) => updateDoc(doc(d, `${F}/members/${uid}`), { can }));

describe('owners', () => {
  it('are the only ones who change roles and abilities', async () => {
    await assertSucceeds(updateDoc(at('olive', `${F}/members/dan`), { kind: 'mechanic', can: { seeCosts: true } }));
    await assertSucceeds(updateDoc(at('olive', `${F}/members/mel`), { role: 'driver' }));
    await assertFails(updateDoc(at('olive', `${F}/members/dan`), { kind: 'boss' }));
    await assertFails(updateDoc(at('max', `${F}/members/dan`), { role: 'manager' }));
    await assertFails(updateDoc(at('max', `${F}/members/dan`), { can: { approve: true } }));
    await assertFails(updateDoc(at('max', `${F}/members/max`), { can: { seeCosts: true } }));
    await assertFails(updateDoc(at('mick', `${F}/members/mick`), { can: { seeCosts: true } }));
    await assertFails(updateDoc(at('vera', `${F}/members/vera`), { kind: 'driver' }));
    await assertSucceeds(updateDoc(at('max', `${F}/members/dan`), { seesAllVehicles: false }));
  });

  it('are the only ones who share or hand over ownership', async () => {
    await assertFails(updateDoc(at('max', F), { ownerUids: ['max'] }));
    await assertFails(updateDoc(at('max', F), { createdBy: 'max' }));
    await assertFails(updateDoc(at('olive', F), { ownerUids: [] }));
    await assertSucceeds(updateDoc(at('max', F), { name: 'Acme 2', distanceUnit: 'km' }));
    await assertSucceeds(updateDoc(at('olive', F), { ownerUids: ['olive', 'max'] }));
    await assertSucceeds(updateDoc(at('max', `${F}/members/dan`), { kind: 'mechanic' }));
    // Handed over completely: the creator is an ordinary manager now.
    await assertSucceeds(updateDoc(at('max', F), { ownerUids: ['max'] }));
    await assertFails(updateDoc(at('olive', `${F}/members/dan`), { kind: 'viewer' }));
  });

  it('remove managers; managers only remove the others', async () => {
    await assertFails(deleteDoc(at('max', `${F}/members/mel`)));
    await assertFails(deleteDoc(at('max', `${F}/members/olive`)));
    await assertFails(deleteDoc(at('mick', `${F}/members/dan`)));
    for (const [by, who] of [['max', 'dan'], ['olive', 'mel']]) {
      const d = db(by);
      const batch = writeBatch(d);
      batch.delete(doc(d, `${F}/contacts/${who}`));
      batch.delete(doc(d, `${F}/members/${who}`));
      batch.update(doc(d, V), { assignedUids: [] });
      await assertSucceeds(batch.commit());
    }
  });

  it("can't leave while still named as one, so a fleet always has an owner", async () => {
    await assertSucceeds(updateDoc(at('olive', F), { ownerUids: ['olive', 'max'] }));
    await assertFails(deleteDoc(at('olive', `${F}/members/olive`)));
    const d = db('olive');
    const batch = writeBatch(d);
    batch.update(doc(d, F), { ownerUids: ['max'] });
    batch.delete(doc(d, `${F}/members/olive`));
    await assertSucceeds(batch.commit());
  });

  it('fall back to the managers when the creator has gone and nobody was named', async () => {
    await admin((d) => deleteDoc(doc(d, `${F}/members/olive`)));
    await assertSucceeds(updateDoc(at('max', F), { ownerUids: ['max'] }));
    await assertFails(updateDoc(at('mel', `${F}/members/dan`), { kind: 'viewer' }));
  });

  it('are the only ones who delete records for good', async () => {
    const paths = [`${V}/services/done`, `${V}/defects/d1`, `${V}/receipts/x1`, `${F}/equipment/rope/lengthChanges/l1`,
      `${F}/equipment/saw`, `${F}/vehicles/v2`];
    for (const path of paths) {
      for (const uid of ['max', 'mick', 'dan', 'vera']) await assertFails(deleteDoc(at(uid, path)));
      await assertSucceeds(deleteDoc(at('olive', path)));
    }
    await assertFails(deleteDoc(at('max', F)));
  });

  it('look after the Dropbox copy and restoring', async () => {
    const link = (uid) => ({ refreshToken: 't', appKey: 'k', connectedBy: uid, timeZone: 'UTC', requestedAt: serverTimestamp() });
    const restore = (uid) => ({ status: 'checking', fileName: 'a.zip', requestedBy: uid, requestedByName: uid, requestedAt: serverTimestamp() });
    await assertSucceeds(setDoc(at('olive', `${F}/integrations/dropbox`), link('olive')));
    await assertFails(deleteDoc(at('max', `${F}/integrations/dropbox`)));
    await assertFails(setDoc(at('max', `${F}/restores/r1`), restore('max')));
    await assertSucceeds(setDoc(at('olive', `${F}/restores/r1`), restore('olive')));
  });
});

describe('managers', () => {
  it('move trucks to Recently Deleted, and lose whatever an owner switches off', async () => {
    const mark = (uid) => ({ deletedBy: uid, deletedByName: uid, deletedAt: serverTimestamp() });
    await assertSucceeds(updateDoc(at('max', `${F}/vehicles/v2`), mark('max')));
    await setCan('max', { editTrucks: false, seeCosts: false, editChecklists: false });
    await assertFails(updateDoc(at('max', V), mark('max')));
    await assertFails(updateDoc(at('max', V), { name: 'X' }));
    await assertFails(setDoc(at('max', `${F}/vehicles/v3`), { name: 'New', odometer: 0 }));
    await assertFails(getDocs(collection(db('max'), `${V}/costs`)));
    await assertFails(getDoc(at('max', `${V}/receipts/x1`)));
    await assertFails(updateDoc(at('max', `${F}/checklists/daily`), { name: 'X' }));
    await assertSucceeds(updateDoc(at('max', V), { odometer: 1100, contentsEditorUid: 'dan' }));
    await assertSucceeds(updateDoc(at('max', V), { 'checklistPlans.daily': { byName: 'max' } }));
    await assertSucceeds(updateDoc(at('max', `${V}/services/waiting`), { status: 'approved' }));
  });
});

describe('mechanics', () => {
  it('close problems, log services without approval and look after specs, reminders and chains', async () => {
    await assertSucceeds(updateDoc(at('mick', `${V}/defects/d1`), { status: 'closed', closedBy: 'mick' }));
    const d = db('mick');
    const batch = writeBatch(d);
    batch.set(doc(d, `${V}/services/s1`), service('mick', 'approved'));
    batch.update(doc(d, `${V}/reminders/r1`), { lastServiceDate: new Date(), lastServiceOdometer: 1200 });
    batch.update(doc(d, V), { odometer: 1200, odometerUpdatedBy: 'mick' });
    await assertSucceeds(batch.commit());
    await assertSucceeds(updateDoc(at('mick', `${V}/services/s1`), { notes: 'Filter too' }));
    await assertSucceeds(updateDoc(at('mick', V), { specSections: [{ title: 'Oil' }] }));
    await assertSucceeds(updateDoc(at('mick', `${V}/reminders/r1`), { title: 'Oil and filter' }));
    await assertSucceeds(updateDoc(at('mick', `${V}/chains/inventory`), { sizes: [{ inches: 18 }] }));
    const rope = writeBatch(d);
    rope.update(doc(d, `${F}/equipment/rope/lengthChanges/l1`), { status: 'approved' });
    rope.update(doc(d, `${F}/equipment/rope`), { lengthFeet: 95 });
    await assertSucceeds(rope.commit());
  });

  it("don't see costs, approve others' work, manage people or add and delete trucks", async () => {
    await assertFails(getDoc(at('mick', `${V}/costs/done`)));
    await assertFails(setDoc(at('mick', `${V}/costs/s1`), { amount: 1 }));
    await assertFails(getDoc(at('mick', `${V}/receipts/x1`)));
    await assertFails(updateDoc(at('mick', `${V}/services/waiting`), { status: 'approved' }));
    await assertFails(updateDoc(at('mick', `${V}/services/done`), { notes: 'x' }));
    await assertFails(setDoc(at('mick', `${V}/services/s2`), service('dan', 'approved')));
    await assertFails(getDoc(at('mick', `${F}/contacts/dan`)));
    await assertFails(updateDoc(at('mick', V), { assignedUids: ['mick'] }));
    await assertFails(updateDoc(at('mick', V), { deletedBy: 'mick', deletedByName: 'mick', deletedAt: serverTimestamp() }));
    await assertFails(setDoc(at('mick', `${F}/vehicles/v3`), { name: 'New', odometer: 0 }));
    await assertFails(updateDoc(at('mick', `${F}/checklists/daily`), { name: 'x' }));
    await assertFails(updateDoc(at('mick', F), { name: 'x' }));
  });

  it('only on trucks they can see', async () => {
    await admin((d) => updateDoc(doc(d, `${F}/members/mick`), { seesAllVehicles: false }));
    await assertFails(updateDoc(at('mick', V), { specSections: [] }));
    await assertFails(updateDoc(at('mick', `${V}/reminders/r1`), { title: 'x' }));
    await assertFails(updateDoc(at('mick', `${F}/equipment/saw`), { name: 'x' }));
  });
});

describe('switches on a driver', () => {
  it('each open only their own thing', async () => {
    const tries = {
      closeProblems: () => updateDoc(at('dan', `${V}/defects/d1`), { status: 'closed' }),
      logServices: () => setDoc(at('dan', `${V}/services/mine`), service('dan', 'approved')),
      approve: () => updateDoc(at('dan', `${V}/services/mick`), { status: 'approved' }),
      seeCosts: () => getDoc(at('dan', `${V}/costs/done`)),
      editTrucks: () => updateDoc(at('dan', V), { name: 'Truck One' }),
      editReminders: () => updateDoc(at('dan', `${V}/reminders/r1`), { title: 'x' }),
      editChecklists: () => updateDoc(at('dan', `${F}/checklists/daily`), { name: 'x' }),
      editContents: () => updateDoc(at('dan', `${V}/contents/c1`), { name: 'x' }),
      editEquipment: () => updateDoc(at('dan', `${F}/equipment/saw`), { name: 'x' }),
      invite: () => getDocs(query(collection(db('dan'), 'invites'), where('fleetId', '==', 'f1'))),
    };
    for (const [name, attempt] of Object.entries(tries)) {
      const others = Object.fromEntries(Object.keys(tries).map((key) => [key, key !== name]));
      // Whoever approves other people's services doesn't need approval for their own.
      if (name === 'logServices') others.approve = false;
      await setCan('dan', others);
      await assertFails(attempt());
      await setCan('dan', { [name]: true });
      await assertSucceeds(attempt());
    }
  });
});

describe('viewers', () => {
  it('see everything a driver sees and change nothing, whatever the switches say', async () => {
    await setCan('vera', { closeProblems: true, editTrucks: true, seeCosts: true });
    await assertSucceeds(getDocs(collection(db('vera'), `${F}/vehicles`)));
    await assertSucceeds(getDoc(at('vera', `${V}/defects/d1`)));
    await assertFails(getDoc(at('vera', `${V}/costs/done`)));
    await assertFails(updateDoc(at('vera', V), { odometer: 2000 }));
    await assertFails(updateDoc(at('vera', V), { name: 'x' }));
    await assertFails(setDoc(at('vera', `${V}/defects/d2`), { status: 'open', reportedBy: 'vera' }));
    await assertFails(updateDoc(at('vera', `${V}/defects/d1`), { status: 'closed' }));
    await assertFails(setDoc(at('vera', `${V}/inspections/i1`), { performedBy: 'vera' }));
    await assertFails(setDoc(at('vera', `${V}/services/s1`), service('vera', 'pending')));
    await assertFails(updateDoc(at('vera', F), { usage: { recordCount: 1 } }));
    await admin((d) => updateDoc(doc(d, V), { contentsEditorUid: 'vera' }));
    await assertFails(updateDoc(at('vera', `${V}/contents/c1`), { name: 'x' }));
    await assertSucceeds(updateDoc(at('vera', `${F}/members/vera`), { displayName: 'Vera V' }));
  });
});

describe('inviting', () => {
  const invite = (uid, extra) => ({ fleetId: 'f1', fleetName: 'Acme', email: 'new@example.com', invitedBy: uid, invitedByName: uid, status: 'pending', role: 'driver', ...extra });
  it('lets managers bring in drivers and viewers, and owners anyone', async () => {
    await assertSucceeds(setDoc(at('max', 'invites/a'), invite('max', {})));
    await assertSucceeds(setDoc(at('max', 'invites/b'), invite('max', { kind: 'viewer' })));
    await assertFails(setDoc(at('max', 'invites/c'), invite('max', { kind: 'mechanic' })));
    await assertFails(setDoc(at('max', 'invites/c'), invite('max', { role: 'manager' })));
    await assertSucceeds(setDoc(at('olive', 'invites/c'), invite('olive', { kind: 'mechanic' })));
    await assertSucceeds(setDoc(at('olive', 'invites/d'), invite('olive', { role: 'manager' })));
    await assertFails(setDoc(at('mick', 'invites/e'), invite('mick', {})));
  });

  it('gives people the kind they were invited as, never more', async () => {
    await admin(async (d) => {
      await setDoc(doc(d, 'invites/v'), invite('olive', { kind: 'viewer' }));
      await setDoc(doc(d, 'invites/m'), invite('olive', { kind: 'mechanic' }));
    });
    const join = (inviteId, extra) => setDoc(at('new', `${F}/members/new`), { displayName: 'N', role: 'driver', seesAllVehicles: true, inviteId, ...extra });
    await assertFails(join('v', {}));
    await assertFails(join('v', { kind: 'mechanic' }));
    await assertFails(join('m', { kind: 'mechanic', can: { seeCosts: true } }));
    await assertSucceeds(join('v', { kind: 'viewer' }));
    await admin((d) => deleteDoc(doc(d, `${F}/members/new`)));
    await assertSucceeds(join('m', {})); // an app version from before mechanics
    await admin((d) => deleteDoc(doc(d, `${F}/members/new`)));
    await assertSucceeds(join('m', { kind: 'mechanic' }));
  });
});

describe('files (Storage)', () => {
  const jpg = { contentType: 'image/jpeg' };
  const photo = 'fleets/f1/vehicles/v1/defects/d1/p1.jpg';
  const receipt = 'fleets/f1/vehicles/v1/receipts/x1/a.pdf';
  it('follow the same roles', async () => {
    await admin(async (_, s) => {
      await uploadBytes(ref(s, photo), new Uint8Array([1]), jpg);
      await uploadBytes(ref(s, receipt), new Uint8Array([1]), { contentType: 'application/pdf' });
    });
    await assertFails(uploadBytes(ref(files('vera'), 'fleets/f1/vehicles/v1/defects/d1/p2.jpg'), new Uint8Array([1]), jpg));
    await assertSucceeds(getBytes(ref(files('vera'), photo)));
    await assertFails(getBytes(ref(files('mick'), receipt)));
    await assertSucceeds(getBytes(ref(files('max'), receipt)));
    await setCan('mick', { seeCosts: true });
    await assertSucceeds(getBytes(ref(files('mick'), receipt)));
    await assertFails(deleteObject(ref(files('max'), photo)));
    await assertSucceeds(deleteObject(ref(files('olive'), photo)));
  });
});
