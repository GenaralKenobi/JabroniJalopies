// Security rules tests. Run with `npm test` from the firebase/ directory
// (starts the Firestore and Storage emulators automatically).

import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  addDoc,
  deleteField,
  Timestamp,
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { ref, uploadBytes, getBytes, deleteObject } from 'firebase/storage';

const FLEET = 'fleet1';
const VEHICLE = 'truck1';
const RESTRICTED_VEHICLE = 'van2';

let env;

const verified = (email) => ({ email, email_verified: true });

function db(uid, token) {
  return env.authenticatedContext(uid, token).firestore();
}

function storage(uid, token) {
  return env.authenticatedContext(uid, token).storage();
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-maintenance',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 },
  });
});

after(async () => {
  await env.cleanup();
});

// Seeds: manager "mia", driver "dan" (sees all), restricted driver "rita"
// (only sees VEHICLE), and an outsider "olly".
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, `fleets/${FLEET}`), { name: 'Acme', createdBy: 'mia', usage: { photoBytes: 0 } });
    // Accounts the owner has allowed to create fleets.
    for (const uid of ['newbie', 'faker', 'leaky']) await setDoc(doc(d, `fleetCreators/${uid}`), { addedAt: new Date() });
    const member = (role, seesAll) => ({ role, seesAllVehicles: seesAll, displayName: role });
    await setDoc(doc(d, `fleets/${FLEET}/members/mia`), member('manager', true));
    await setDoc(doc(d, `fleets/${FLEET}/members/dan`), member('driver', true));
    await setDoc(doc(d, `fleets/${FLEET}/members/rita`), member('driver', false));
    for (const uid of ['mia', 'dan', 'rita']) {
      await setDoc(doc(d, `fleets/${FLEET}/contacts/${uid}`), { email: `${uid}@example.com`, phone: '555-0100' });
    }
    await setDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}`), {
      name: 'Truck 1', odometer: 1000, assignedUids: ['rita'], specSections: [],
    });
    await setDoc(doc(d, `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}`), {
      name: 'Van 2', odometer: 500, assignedUids: [], specSections: [],
    });
    await setDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/defects/d1`), {
      status: 'open', reportedBy: 'dan', history: [{ type: 'reported', by: 'dan' }], photos: {},
    });
  });
});

describe('app crash reports', () => {
  const report = (uid, extra = {}) => ({
    kind: 'crash', note: 'Taking a photo', reportedBy: uid, reportedByName: 'Dan', createdAt: new Date(),
    receivedAt: serverTimestamp(), expireAt: new Date(Date.now() + 180 * 86_400_000),
    appVersion: '1.3 (30.1)', osVersion: 'iOS 27.3', device: 'iPhone17,1', summary: 'Signal 5', log: '{}', ...extra,
  });

  it('anyone signed in can send one, as themselves', async () => {
    await assertSucceeds(setDoc(doc(db('dan'), 'crashReports/r1'), report('dan')));
    const { summary, log, ...plain } = report('olly', { kind: 'problem' });
    await assertSucceeds(setDoc(doc(db('olly'), 'crashReports/r2'), plain));
    await assertFails(setDoc(doc(db('dan'), 'crashReports/r3'), report('mia')));
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'crashReports/r4'), report('dan')));
  });

  it('rejects oversized or unexpected contents', async () => {
    await assertFails(setDoc(doc(db('dan'), 'crashReports/r1'), report('dan', { note: 'x'.repeat(2001) })));
    await assertFails(setDoc(doc(db('dan'), 'crashReports/r1'), report('dan', { log: 'x'.repeat(500_001) })));
    await assertFails(setDoc(doc(db('dan'), 'crashReports/r1'), report('dan', { extra: true })));
    await assertFails(setDoc(doc(db('dan'), 'crashReports/r1'), report('dan', { expireAt: new Date('2099-01-01') })));
  });

  it('only the owner reads them, and nobody changes them', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'appOwners/mia'), { addedAt: new Date() });
      await setDoc(doc(ctx.firestore(), 'crashReports/r1'), report('dan'));
    });
    await assertSucceeds(getDocs(collection(db('mia'), 'crashReports')));
    await assertFails(getDoc(doc(db('dan'), 'crashReports/r1')));
    await assertFails(getDocs(collection(db('dan'), 'crashReports')));
    await assertFails(updateDoc(doc(db('mia'), 'crashReports/r1'), { note: 'changed' }));
    await assertFails(deleteDoc(doc(db('mia'), 'crashReports/r1')));
    await assertSucceeds(getDoc(doc(db('dan'), 'appOwners/dan')));
    await assertFails(setDoc(doc(db('dan'), 'appOwners/dan'), { addedAt: new Date() }));
    await assertFails(getDoc(doc(db('dan'), 'appOwners/mia')));
  });
});

describe('fleets and members', () => {
  it('only lets allowed accounts create fleets', async () => {
    const d = db('olly', verified('olly@example.com'));
    const batch = writeBatch(d);
    batch.set(doc(d, 'fleets/f9'), { name: 'Mine', createdBy: 'olly' });
    batch.set(doc(d, 'fleets/f9/members/olly'), { role: 'manager', seesAllVehicles: true, displayName: 'O' });
    batch.set(doc(d, 'fleets/f9/contacts/olly'), { email: 'olly@example.com', phone: '' });
    await assertFails(batch.commit());
    // Managers of an existing fleet can't either.
    const m = db('mia', verified('mia@example.com'));
    const b2 = writeBatch(m);
    b2.set(doc(m, 'fleets/f8'), { name: 'Second', createdBy: 'mia' });
    b2.set(doc(m, 'fleets/f8/members/mia'), { role: 'manager', seesAllVehicles: true, displayName: 'M' });
    b2.set(doc(m, 'fleets/f8/contacts/mia'), { email: 'mia@example.com', phone: '' });
    await assertFails(b2.commit());
  });

  it('lets people check only their own fleet-creator status, and nobody add themselves', async () => {
    await assertSucceeds(getDoc(doc(db('newbie'), 'fleetCreators/newbie')));
    await assertSucceeds(getDoc(doc(db('olly'), 'fleetCreators/olly')));
    await assertFails(getDoc(doc(db('olly'), 'fleetCreators/newbie')));
    await assertFails(setDoc(doc(db('olly'), 'fleetCreators/olly'), { addedAt: new Date() }));
    await assertFails(updateDoc(doc(db('newbie'), 'fleetCreators/newbie'), { addedAt: new Date() }));
  });

  it('lets an allowed account create a fleet and become its manager in one batch', async () => {
    const d = db('newbie', verified('newbie@example.com'));
    const batch = writeBatch(d);
    batch.set(doc(d, 'fleets/f2'), { name: 'New', createdBy: 'newbie' });
    batch.set(doc(d, 'fleets/f2/members/newbie'), { role: 'manager', seesAllVehicles: true, displayName: 'N' });
    batch.set(doc(d, 'fleets/f2/contacts/newbie'), { email: 'newbie@example.com', phone: '' });
    await assertSucceeds(batch.commit());
  });

  it('requires the contact email to be the login email', async () => {
    const d = db('faker', verified('faker@example.com'));
    const batch = writeBatch(d);
    batch.set(doc(d, 'fleets/f3'), { name: 'New', createdBy: 'faker' });
    batch.set(doc(d, 'fleets/f3/members/faker'), { role: 'manager', seesAllVehicles: true, displayName: 'F' });
    batch.set(doc(d, 'fleets/f3/contacts/faker'), { email: 'boss@example.com', phone: '' });
    await assertFails(batch.commit());
  });

  it('keeps email and phone out of profiles the whole fleet can read', async () => {
    const d = db('leaky', verified('leaky@example.com'));
    const batch = writeBatch(d);
    batch.set(doc(d, 'fleets/f4'), { name: 'New', createdBy: 'leaky' });
    batch.set(doc(d, 'fleets/f4/members/leaky'), {
      role: 'manager', seesAllVehicles: true, displayName: 'L', phone: '555-0199',
    });
    await assertFails(batch.commit());
    await assertFails(updateDoc(doc(db('dan'), `fleets/${FLEET}/members/dan`), { phone: '555-0101' }));
  });

  it('shows contact details only to the person and managers', async () => {
    await assertSucceeds(getDoc(doc(db('dan'), `fleets/${FLEET}/contacts/dan`)));
    await assertFails(getDoc(doc(db('dan'), `fleets/${FLEET}/contacts/rita`)));
    await assertFails(getDocs(collection(db('dan'), `fleets/${FLEET}/contacts`)));
    await assertSucceeds(getDocs(collection(db('mia'), `fleets/${FLEET}/contacts`)));
    await assertSucceeds(updateDoc(doc(db('dan'), `fleets/${FLEET}/contacts/dan`), { phone: '555-0102' }));
    await assertFails(updateDoc(doc(db('dan'), `fleets/${FLEET}/contacts/dan`), { email: 'fake@example.com' }));
    await assertFails(updateDoc(doc(db('mia'), `fleets/${FLEET}/contacts/dan`), { phone: '000' }));
  });

  it('blocks making yourself manager of an existing fleet', async () => {
    await assertFails(setDoc(doc(db('olly'), `fleets/${FLEET}/members/olly`), {
      role: 'manager', seesAllVehicles: true,
    }));
  });

  it('hides fleet data from non-members', async () => {
    await assertFails(getDoc(doc(db('olly'), `fleets/${FLEET}`)));
    await assertFails(getDocs(collection(db('olly'), `fleets/${FLEET}/vehicles`)));
  });

  it('lets members edit their own profile but not their role', async () => {
    const d = db('dan');
    await assertSucceeds(updateDoc(doc(d, `fleets/${FLEET}/members/dan`), { displayName: 'Daniel' }));
    await assertFails(updateDoc(doc(d, `fleets/${FLEET}/members/dan`), { role: 'manager' }));
    await assertFails(updateDoc(doc(d, `fleets/${FLEET}/members/dan`), { seesAllVehicles: false }));
    await assertFails(updateDoc(doc(d, `fleets/${FLEET}/members/rita`), { displayName: 'x' }));
  });

  it('lets managers change roles and vehicle visibility', async () => {
    await assertSucceeds(updateDoc(doc(db('mia'), `fleets/${FLEET}/members/dan`), { seesAllVehicles: false }));
    await assertSucceeds(updateDoc(doc(db('mia'), `fleets/${FLEET}/members/dan`), { role: 'manager' }));
  });

  it('only lets members bump usage counters, managers rename', async () => {
    await assertSucceeds(updateDoc(doc(db('dan'), `fleets/${FLEET}`), { usage: { photoBytes: 10 } }));
    await assertFails(updateDoc(doc(db('dan'), `fleets/${FLEET}`), { name: 'Hacked' }));
    await assertSucceeds(updateDoc(doc(db('mia'), `fleets/${FLEET}`), { name: 'Acme Co' }));
  });
});

describe('invites', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'invites/inv1'), {
        fleetId: FLEET, fleetName: 'Acme', email: 'new@example.com', role: 'driver',
        invitedBy: 'mia', status: 'pending',
      });
    });
  });

  it('lets managers invite, but not drivers', async () => {
    const invite = { fleetId: FLEET, fleetName: 'Acme', email: 'x@example.com', role: 'driver', invitedBy: 'mia', status: 'pending' };
    await assertSucceeds(setDoc(doc(db('mia'), 'invites/inv2'), invite));
    await assertFails(setDoc(doc(db('dan'), 'invites/inv3'), { ...invite, invitedBy: 'dan' }));
  });

  it('lets managers list their fleet invites', async () => {
    await assertSucceeds(getDocs(query(collection(db('mia'), 'invites'), where('fleetId', '==', FLEET))));
    await assertFails(getDocs(query(collection(db('dan'), 'invites'), where('fleetId', '==', FLEET))));
  });

  it('lets the invitee find their invite only with a verified email', async () => {
    const q = (d) => getDocs(query(collection(d, 'invites'), where('email', '==', 'new@example.com')));
    await assertSucceeds(q(db('newuser', verified('new@example.com'))));
    await assertFails(q(db('newuser', { email: 'new@example.com', email_verified: false })));
    await assertFails(q(db('other', verified('other@example.com'))));
  });

  it('lets the invitee join with the invited role only', async () => {
    const d = db('newuser', verified('new@example.com'));
    const asManager = writeBatch(d);
    asManager.set(doc(d, `fleets/${FLEET}/members/newuser`), { role: 'manager', seesAllVehicles: true, inviteId: 'inv1' });
    await assertFails(asManager.commit());

    const wrongEmail = writeBatch(d);
    wrongEmail.set(doc(d, `fleets/${FLEET}/members/newuser`), {
      role: 'driver', seesAllVehicles: true, inviteId: 'inv1', displayName: 'New',
    });
    wrongEmail.set(doc(d, `fleets/${FLEET}/contacts/newuser`), { email: 'someone-else@example.com', phone: '' });
    await assertFails(wrongEmail.commit());

    const batch = writeBatch(d);
    batch.set(doc(d, `fleets/${FLEET}/members/newuser`), {
      role: 'driver', seesAllVehicles: true, inviteId: 'inv1', displayName: 'New',
    });
    batch.set(doc(d, `fleets/${FLEET}/contacts/newuser`), { email: 'new@example.com', phone: '' });
    batch.update(doc(d, 'invites/inv1'), { status: 'accepted', acceptedBy: 'newuser', respondedAt: serverTimestamp() });
    batch.set(doc(d, `users/newuser/memberships/${FLEET}`), { fleetName: 'Acme' });
    await assertSucceeds(batch.commit());
  });

  it('does not let a different user use the invite', async () => {
    await assertFails(setDoc(doc(db('thief', verified('thief@example.com')), `fleets/${FLEET}/members/thief`), {
      role: 'driver', seesAllVehicles: true, inviteId: 'inv1',
    }));
  });
});

describe('vehicle visibility', () => {
  it('lets managers and see-all drivers list every vehicle', async () => {
    for (const uid of ['mia', 'dan']) {
      const snap = await assertSucceeds(getDocs(collection(db(uid), `fleets/${FLEET}/vehicles`)));
      if (snap.size !== 2) throw new Error(`${uid} saw ${snap.size} vehicles`);
    }
  });

  it('limits restricted drivers to assigned vehicles', async () => {
    const d = db('rita');
    await assertFails(getDocs(collection(d, `fleets/${FLEET}/vehicles`)));
    const snap = await assertSucceeds(getDocs(query(
      collection(d, `fleets/${FLEET}/vehicles`), where('assignedUids', 'array-contains', 'rita'))));
    if (snap.size !== 1) throw new Error(`rita saw ${snap.size} vehicles`);
    await assertSucceeds(getDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}`)));
    await assertFails(getDoc(doc(d, `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}`)));
    await assertFails(getDocs(collection(d, `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}/inspections`)));
  });

  it('lets drivers update the odometer but nothing else', async () => {
    const d = db('dan');
    await assertSucceeds(updateDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}`), { odometer: 1200, odometerUpdatedBy: 'dan' }));
    await assertFails(updateDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}`), { name: 'Mine' }));
    await assertFails(updateDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}`), { specSections: [{ title: 'x' }], odometer: 5 }));
    await assertFails(updateDoc(doc(db('rita'), `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}`), { odometer: 9 }));
  });
});

describe('inspections and defects', () => {
  it('lets drivers submit an inspection with a new defect in one batch', async () => {
    const d = db('dan');
    const batch = writeBatch(d);
    batch.set(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/inspections/i1`), { performedBy: 'dan', results: [] });
    batch.set(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/defects/d2`), { reportedBy: 'dan', status: 'open', history: [] });
    await assertSucceeds(batch.commit());
  });

  it('records when repeating items were last done, for people who can see the truck', async () => {
    const path = (v) => `fleets/${FLEET}/vehicles/${v}/checklistState/periodic`;
    await assertSucceeds(setDoc(doc(db('rita'), path(VEHICLE)), { lastDone: { weekly1: new Date() } }, { merge: true }));
    await assertFails(setDoc(doc(db('rita'), path(RESTRICTED_VEHICLE)), { lastDone: { weekly1: new Date() } }, { merge: true }));
    await assertFails(deleteDoc(doc(db('dan'), path(VEHICLE))));
  });

  it('blocks inspections filed under someone else, and editing them later', async () => {
    const d = db('dan');
    await assertFails(setDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/inspections/i2`), { performedBy: 'mia' }));
    await assertSucceeds(setDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/inspections/i3`), { performedBy: 'dan' }));
    await assertFails(updateDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/inspections/i3`), { performedBy: 'dan', x: 1 }));
    await assertFails(deleteDoc(doc(d, `fleets/${FLEET}/vehicles/${VEHICLE}/inspections/i3`)));
    await assertSucceeds(deleteDoc(doc(db('mia'), `fleets/${FLEET}/vehicles/${VEHICLE}/inspections/i3`)));
  });

  it('lets drivers report a defect fixed but never close it', async () => {
    const d = db('dan');
    const path = `fleets/${FLEET}/vehicles/${VEHICLE}/defects/d1`;
    await assertSucceeds(updateDoc(doc(d, path), {
      status: 'reportedFixed', history: arrayUnion({ type: 'reportedFixed', by: 'dan', note: 'works now' }),
    }));
    await assertFails(updateDoc(doc(d, path), { status: 'closed' }));
    await assertSucceeds(updateDoc(doc(db('mia'), path), { status: 'closed', resolution: 'repaired' }));
    // Once closed, drivers cannot reopen it.
    await assertFails(updateDoc(doc(d, path), { status: 'open' }));
  });

  it('does not let drivers rewrite defect history', async () => {
    await assertFails(updateDoc(doc(db('dan'), `fleets/${FLEET}/vehicles/${VEHICLE}/defects/d1`), {
      history: [{ type: 'reported', by: 'someone-else' }],
    }));
  });

  it('lets a late photo attach even after the defect is closed', async () => {
    const path = `fleets/${FLEET}/vehicles/${VEHICLE}/defects/d1`;
    await assertSucceeds(updateDoc(doc(db('mia'), path), { status: 'closed' }));
    await assertSucceeds(updateDoc(doc(db('dan'), path), {
      'photos.p1': { status: 'uploaded', path: 'x.jpg', addedBy: 'dan' },
    }));
    await assertFails(updateDoc(doc(db('dan'), path), { 'photos.p2': { status: 'uploaded' }, status: 'open' }));
  });
});

describe('push notification tokens', () => {
  it('lets only the person manage their own device tokens', async () => {
    const mine = `users/mia/devices/token-abc`;
    await assertSucceeds(setDoc(doc(db('mia'), mine), { token: 'token-abc', platform: 'ios' }));
    await assertSucceeds(getDoc(doc(db('mia'), mine)));
    await assertSucceeds(deleteDoc(doc(db('mia'), mine)));
    await assertFails(setDoc(doc(db('dan'), mine), { token: 'token-abc', platform: 'ios' }));
    await assertFails(getDoc(doc(db('dan'), `users/mia/devices/anything`)));
    await assertFails(getDocs(collection(db('dan'), 'users/mia/devices')));
  });
});

describe('each person\'s own area', () => {
  it('holds only known, small details about their phones', async () => {
    const at = (token) => doc(db('mia'), `users/mia/devices/${token}`);
    const phone = { token: 'abc', platform: 'ios', appVersion: '1.3', updatedAt: serverTimestamp() };
    await assertSucceeds(setDoc(at('abc'), phone));
    await assertSucceeds(setDoc(at('abc'), phone)); // the app saves it again at every start
    await assertFails(setDoc(at('abc'), { ...phone, extra: 'x' }));
    await assertFails(setDoc(at('abc'), { ...phone, appVersion: 'x'.repeat(101) }));
    await assertFails(setDoc(at('other'), phone));
    await assertFails(setDoc(at('x'.repeat(1001)), { ...phone, token: 'x'.repeat(1001) }));
  });

  it('lists only fleets they belong to', async () => {
    const mine = (uid, fleet = FLEET) => doc(db(uid), `users/${uid}/memberships/${fleet}`);
    await assertSucceeds(setDoc(mine('dan'), { fleetName: 'Acme', joinedAt: serverTimestamp() }));
    await assertSucceeds(setDoc(mine('dan'), { fleetName: 'Acme 2' }, { merge: true }));
    await assertFails(setDoc(mine('dan'), { fleetName: 'Acme', extra: 'x' }));
    await assertFails(setDoc(mine('dan'), { fleetName: 'x'.repeat(1001) }));
    await assertFails(setDoc(mine('olly'), { fleetName: 'Acme' }));
    await assertFails(setDoc(mine('olly', 'made-up'), { fleetName: 'Mine' }));
    await assertFails(setDoc(doc(db('mia'), `users/dan/memberships/${FLEET}`), { fleetName: 'Acme' }));
  });

  it('can be tidied after losing access, and when deleting an account', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'users/olly/memberships/old'), { fleetName: 'Old' }));
    await assertSucceeds(getDocs(collection(db('olly'), 'users/olly/memberships')));
    await assertSucceeds(deleteDoc(doc(db('olly'), 'users/olly/memberships/old')));
    await assertSucceeds(deleteDoc(doc(db('olly'), 'users/olly')));
    await assertFails(setDoc(doc(db('olly'), 'users/olly'), { anything: 'x' }));
  });

  it('a new fleet is listed in the same step that creates it', async () => {
    const d = db('newbie', { email: 'newbie@example.com' });
    const batch = writeBatch(d);
    batch.set(doc(d, 'fleets/brandnew'), { name: 'New', createdBy: 'newbie' });
    batch.set(doc(d, 'fleets/brandnew/members/newbie'), { role: 'manager', displayName: 'N', seesAllVehicles: true });
    batch.set(doc(d, 'fleets/brandnew/contacts/newbie'), { email: 'newbie@example.com', phone: '' });
    batch.set(doc(d, 'users/newbie/memberships/brandnew'), { fleetName: 'New', joinedAt: serverTimestamp() });
    await assertSucceeds(batch.commit());
  });
});

describe('truck summaries', () => {
  const truck = `fleets/${FLEET}/vehicles/${VEHICLE}`;

  it('lets anyone who can see the truck update its summary and checklist state, nothing else', async () => {
    await assertSucceeds(updateDoc(doc(db('dan'), truck), { 'summary.openDefects': 2, 'summary.lastChecklistBy': 'Dan' }));
    await assertSucceeds(updateDoc(doc(db('rita'), truck), { 'checklistState.skips.item1': 1 }));
    await assertFails(updateDoc(doc(db('dan'), truck), { name: 'Renamed' }));
    await assertFails(updateDoc(doc(db('rita'), `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}`), { 'summary.openDefects': 0 }));
    await assertFails(updateDoc(doc(db('olly'), truck), { 'summary.openDefects': 0 }));
  });
});

describe('truck contents', () => {
  const contents = (vehicle = VEHICLE) => `fleets/${FLEET}/vehicles/${vehicle}/contents`;
  const makeLead = (uid, vehicle = VEHICLE) => env.withSecurityRulesDisabled((ctx) =>
    updateDoc(doc(ctx.firestore(), `fleets/${FLEET}/vehicles/${vehicle}`), { contentsEditorUid: uid }));
  const item = { name: 'First-aid kit', quantity: 1, location: 'Cab', notes: '' };

  it('lets everyone who can see the truck read its contents', async () => {
    await assertSucceeds(getDocs(collection(db('dan'), contents())));
    await assertSucceeds(getDocs(collection(db('rita'), contents())));
    await assertFails(getDocs(collection(db('rita'), contents(RESTRICTED_VEHICLE))));
    await assertFails(getDocs(collection(db('olly'), contents())));
  });

  it('lets managers edit contents, but not ordinary drivers', async () => {
    await assertSucceeds(setDoc(doc(db('mia'), `${contents()}/i1`), item));
    await assertFails(setDoc(doc(db('dan'), `${contents()}/i2`), item));
    await assertFails(updateDoc(doc(db('dan'), `${contents()}/i1`), { quantity: 0 }));
    await assertFails(deleteDoc(doc(db('dan'), `${contents()}/i1`)));
  });

  it('lets the truck lead edit that truck only', async () => {
    await makeLead('dan');
    await assertSucceeds(setDoc(doc(db('dan'), `${contents()}/i1`), item));
    await assertSucceeds(updateDoc(doc(db('dan'), `${contents()}/i1`), { quantity: 2 }));
    await assertSucceeds(deleteDoc(doc(db('dan'), `${contents()}/i1`)));
    await assertFails(setDoc(doc(db('dan'), `${contents(RESTRICTED_VEHICLE)}/i1`), item));
    await assertFails(setDoc(doc(db('rita'), `${contents()}/i3`), item));
  });

  it('does not let a truck lead who lost access keep editing', async () => {
    await makeLead('rita', RESTRICTED_VEHICLE);
    await assertFails(setDoc(doc(db('rita'), `${contents(RESTRICTED_VEHICLE)}/i1`), item));
  });

  it('lets only managers choose the truck lead', async () => {
    await makeLead('dan');
    await assertFails(updateDoc(doc(db('dan'), `fleets/${FLEET}/vehicles/${VEHICLE}`), { contentsEditorUid: 'rita' }));
    await assertFails(updateDoc(doc(db('rita'), `fleets/${FLEET}/vehicles/${VEHICLE}`), { contentsEditorUid: 'rita' }));
    await assertSucceeds(updateDoc(doc(db('mia'), `fleets/${FLEET}/vehicles/${VEHICLE}`), { contentsEditorUid: 'rita' }));
  });

  it('requires every item to have a name', async () => {
    await assertFails(setDoc(doc(db('mia'), `${contents()}/i1`), { ...item, name: '' }));
    await assertFails(setDoc(doc(db('mia'), `${contents()}/i1`), { quantity: 1 }));
  });
});

describe('moving items between trucks', () => {
  const moves = `fleets/${FLEET}/itemMoves`;
  const move = (by) => ({ itemName: 'First-aid kit', fromVehicleId: VEHICLE, fromVehicleName: 'Truck 1',
    toVehicleId: RESTRICTED_VEHICLE, toVehicleName: 'Van 2', movedAt: new Date(), movedBy: by, movedByName: by });

  it('lets managers record a move, and every member read it', async () => {
    await assertSucceeds(addDoc(collection(db('mia'), moves), move('mia')));
    await assertSucceeds(getDocs(collection(db('dan'), moves)));
    await assertFails(getDocs(collection(db('olly'), moves)));
  });

  it("doesn't let drivers record moves for trucks whose lists they can't edit, or in someone else's name", async () => {
    await assertFails(addDoc(collection(db('dan'), moves), move('dan')));
    await assertFails(addDoc(collection(db('dan'), moves), move('mia')));
    // A driver who leads both trucks can.
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const v of [VEHICLE, RESTRICTED_VEHICLE]) await updateDoc(doc(ctx.firestore(), `fleets/${FLEET}/vehicles/${v}`), { contentsEditorUid: 'dan' });
    });
    await assertSucceeds(addDoc(collection(db('dan'), moves), move('dan')));
  });

  it('lets only managers delete move records', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), moves, 'm1'), move('mia')));
    await assertFails(deleteDoc(doc(db('dan'), moves, 'm1')));
    await assertSucceeds(deleteDoc(doc(db('mia'), moves, 'm1')));
  });
});

describe('services and costs', () => {
  const service = `fleets/${FLEET}/vehicles/${VEHICLE}/services`;

  it('requires driver entries to start as pending', async () => {
    const d = db('dan');
    await assertSucceeds(setDoc(doc(d, `${service}/s1`), { status: 'pending', createdBy: 'dan' }));
    await assertFails(setDoc(doc(d, `${service}/s2`), { status: 'approved', createdBy: 'dan' }));
    await assertFails(updateDoc(doc(d, `${service}/s1`), { status: 'approved' }));
    await assertSucceeds(updateDoc(doc(db('mia'), `${service}/s1`), { status: 'approved', reviewedBy: 'mia' }));
    // Approved entries are locked for drivers.
    await assertFails(updateDoc(doc(d, `${service}/s1`), { notes: 'edit' }));
  });

  it('hides costs from drivers', async () => {
    const path = `fleets/${FLEET}/vehicles/${VEHICLE}/costs/s1`;
    await assertSucceeds(setDoc(doc(db('mia'), path), { amount: 79.99 }));
    await assertFails(getDoc(doc(db('dan'), path)));
    await assertFails(setDoc(doc(db('dan'), path), { amount: 1 }));
  });

  it('lets only managers manage checklists and reminders', async () => {
    await assertSucceeds(setDoc(doc(db('mia'), `fleets/${FLEET}/checklists/c1`), { name: 'Morning' }));
    await assertFails(setDoc(doc(db('dan'), `fleets/${FLEET}/checklists/c2`), { name: 'Mine' }));
    await assertSucceeds(getDoc(doc(db('dan'), `fleets/${FLEET}/checklists/c1`)));
    await assertFails(setDoc(doc(db('dan'), `fleets/${FLEET}/vehicles/${VEHICLE}/reminders/r1`), { title: 'x' }));
  });
});

describe('scanned receipts', () => {
  const receipts = `fleets/${FLEET}/vehicles/${VEHICLE}/receipts`;
  const scan = (uid, extra = {}) => ({ createdBy: uid, createdByName: uid, createdAt: serverTimestamp(),
    requestedAt: serverTimestamp(), status: 'waiting', fileId: 'file-1', pageCount: 2, expireAt: new Date(), ...extra });
  const admin = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
  const turnOn = () => assertSucceeds(updateDoc(doc(db('mia'), `fleets/${FLEET}`), { receiptScanning: true }));
  const seed = (id, data) => admin((d) => setDoc(doc(d, `${receipts}/${id}`),
    { createdBy: 'dan', status: 'needsReview', fileId: 'file-1', pageCount: 2, requestedAt: new Date(), result: { total: 500 }, ...data }));

  it('needs a manager to turn it on', async () => {
    await assertFails(setDoc(doc(db('dan'), `${receipts}/r1`), scan('dan')));
    await assertFails(updateDoc(doc(db('dan'), `fleets/${FLEET}`), { receiptScanning: true }));
    await turnOn();
    await assertSucceeds(setDoc(doc(db('dan'), `${receipts}/r1`), scan('dan')));
  });

  it('refuses forged results, other people\'s names, too many pages and unseen trucks', async () => {
    await turnOn();
    const d = db('dan');
    await assertFails(setDoc(doc(d, `${receipts}/r1`), scan('dan', { result: { total: 1 } })));
    await assertFails(setDoc(doc(d, `${receipts}/r1`), scan('dan', { status: 'approved' })));
    await assertFails(setDoc(doc(d, `${receipts}/r1`), scan('mia')));
    await assertFails(setDoc(doc(d, `${receipts}/r1`), scan('dan', { pageCount: 21 })));
    await assertFails(setDoc(doc(d, `${receipts}/r1`), scan('dan', { fileId: '../other' })));
    await assertFails(setDoc(doc(db('rita'), `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}/receipts/r1`), scan('rita')));
  });

  it('shows prices only to managers and whoever scanned it', async () => {
    await seed('r1', {});
    await assertSucceeds(getDoc(doc(db('mia'), `${receipts}/r1`)));
    await assertSucceeds(getDoc(doc(db('dan'), `${receipts}/r1`)));
    await assertFails(getDoc(doc(db('rita'), `${receipts}/r1`)));
    await assertSucceeds(getDocs(query(collection(db('rita'), receipts), where('createdBy', '==', 'rita'))));
    await assertFails(getDocs(collection(db('rita'), receipts)));
  });

  it('lets only managers decide, once, without changing what was read', async () => {
    await seed('r1', {});
    const decide = (uid, status, extra = {}) => updateDoc(doc(db(uid), `${receipts}/r1`),
      { status, reviewedBy: uid, reviewedByName: uid, reviewedAt: serverTimestamp(), ...extra });
    await assertFails(decide('dan', 'approved'));
    await assertFails(decide('mia', 'approved', { result: { total: 1 } }));
    await assertFails(decide('mia', 'approved', { reviewedBy: 'dan' }));
    await assertSucceeds(decide('mia', 'setAside'));
    await assertSucceeds(decide('mia', 'approved', { serviceIds: ['s1'] }));
    await assertFails(decide('mia', 'approved', { serviceIds: ['s2'] }));
    await assertFails(decide('mia', 'setAside'));
    await assertFails(deleteDoc(doc(db('dan'), `${receipts}/r1`)));
    // Typed in by hand after it couldn't be read, or without waiting for it to be.
    await seed('r2', { status: 'reading' });
    await assertSucceeds(updateDoc(doc(db('mia'), `${receipts}/r2`),
      { status: 'approved', reviewedBy: 'mia', reviewedByName: 'mia', reviewedAt: serverTimestamp(), serviceIds: ['s1'] }));
    await seed('r1', { status: 'failed' });
    await assertSucceeds(decide('mia', 'approved', { serviceIds: ['s1'] }));
  });

  it('allows trying again after a failure, or once a reading is stuck', async () => {
    await turnOn();
    const retry = (uid, id) => updateDoc(doc(db(uid), `${receipts}/${id}`), { status: 'waiting', requestedAt: serverTimestamp() });
    const old = new Date(Date.now() - 11 * 60_000);
    await seed('failed', { status: 'failed' });
    await seed('busy', { status: 'reading' });
    await seed('stuck', { status: 'reading', requestedAt: old });
    await seed('done', { status: 'approved', requestedAt: old });
    await assertFails(retry('rita', 'failed'));
    await assertSucceeds(retry('dan', 'failed'));
    await assertFails(retry('dan', 'busy'));
    await assertSucceeds(retry('mia', 'stuck'));
    await assertFails(retry('mia', 'done'));
  });

  it('lets a manager delete one honestly and put it back as it was, but not erase it or its marks', async () => {
    await seed('r1', { status: 'approved', serviceIds: ['s1'] });
    const at = (uid) => doc(db(uid), `${receipts}/r1`);
    const remove = (uid, extra = {}) => updateDoc(at(uid),
      { status: 'deleted', statusBefore: 'approved', deletedBy: uid, deletedByName: uid, deletedAt: serverTimestamp(), ...extra });
    const gone = { statusBefore: deleteField(), deletedBy: deleteField(), deletedByName: deleteField(), deletedAt: deleteField() };
    await assertFails(remove('dan'));
    await assertFails(remove('mia', { deletedBy: 'dan' }));
    await assertFails(remove('mia', { deletedAt: new Date(0) }));
    await assertFails(remove('mia', { statusBefore: 'failed' }));
    await assertFails(remove('mia', { serviceIds: ['s2'] }));
    await assertFails(remove('mia', { removed: [] }));
    await assertSucceeds(remove('mia'));
    await assertFails(remove('mia'));
    await assertFails(updateDoc(at('mia'), { deletedAt: new Date(0) }));
    await assertFails(updateDoc(at('mia'), { status: 'approved', reviewedBy: 'mia' }));
    await assertFails(updateDoc(at('mia'), { status: 'needsReview', ...gone }));
    await assertFails(updateDoc(at('dan'), { status: 'approved', ...gone }));
    await assertSucceeds(updateDoc(at('mia'), { status: 'approved', ...gone }));
    await seed('r2', { status: 'reading' });
    await assertFails(updateDoc(doc(db('mia'), `${receipts}/r2`),
      { status: 'deleted', statusBefore: 'reading', deletedBy: 'mia', deletedByName: 'mia', deletedAt: serverTimestamp() }));
  });

  it("keeps the daily count out of everyone's reach", async () => {
    await assertFails(getDoc(doc(db('mia'), `receiptUsage/${FLEET}`)));
    await assertFails(setDoc(doc(db('mia'), `receiptUsage/${FLEET}`), { count: 0 }));
  });

  it('lets people add a PDF, but only managers open it, and nobody replace it', async () => {
    const file = `${receipts}/r${Date.now()}/f1.pdf`;
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const meta = { contentType: 'application/pdf' };
    await assertSucceeds(uploadBytes(ref(storage('dan'), file), pdf, meta));
    await assertFails(uploadBytes(ref(storage('dan'), file), pdf, meta));
    await assertSucceeds(getBytes(ref(storage('mia'), file)));
    await assertFails(getBytes(ref(storage('dan'), file)));
    await assertFails(deleteObject(ref(storage('dan'), file)));
    await assertFails(uploadBytes(ref(storage('olly'), `${receipts}/r9/f1.pdf`), pdf, meta));
    await assertFails(uploadBytes(ref(storage('dan'), `${receipts}/r9/f2.pdf`), pdf, { contentType: 'image/jpeg' }));
  });
});

describe('defect photos (Storage)', () => {
  const path = `fleets/${FLEET}/vehicles/${VEHICLE}/defects/d1/p1.jpg`;
  const image = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const meta = { contentType: 'image/jpeg' };

  it('lets members who can see the vehicle upload and view photos', async () => {
    await assertSucceeds(uploadBytes(ref(storage('dan'), path), image, meta));
    await assertSucceeds(getBytes(ref(storage('rita'), path)));
    await assertFails(getBytes(ref(storage('olly'), path)));
  });

  it('rejects non-images and outsiders', async () => {
    await assertFails(uploadBytes(ref(storage('dan'), path), image, { contentType: 'text/plain' }));
    await assertFails(uploadBytes(ref(storage('olly'), path), image, meta));
    await assertFails(uploadBytes(
      ref(storage('rita'), `fleets/${FLEET}/vehicles/${RESTRICTED_VEHICLE}/defects/d9/p.jpg`), image, meta));
  });

  it('lets only managers delete photos', async () => {
    await assertSucceeds(uploadBytes(ref(storage('dan'), path), image, meta));
    await assertFails(deleteObject(ref(storage('dan'), path)));
    await assertSucceeds(deleteObject(ref(storage('mia'), path)));
  });
});

describe('recently deleted vehicles', () => {
  const truck = `fleets/${FLEET}/vehicles/${VEHICLE}`;
  const deletion = (uid) => ({ deletedBy: uid, deletedByName: 'Mia', deletedAt: serverTimestamp() });
  const deletedDaysAgo = (days) => env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), truck), {
    deletedBy: 'mia', deletedByName: 'Mia', deletedAt: Timestamp.fromMillis(Date.now() - days * 86400_000),
  }));

  it('lets managers delete and restore, and keeps the records', async () => {
    const d = db('mia');
    await assertSucceeds(updateDoc(doc(d, truck), deletion('mia')));
    await assertSucceeds(getDoc(doc(d, `${truck}/defects/d1`)));
    await assertSucceeds(updateDoc(doc(d, truck), { name: 'Still editable' }));
    await assertSucceeds(updateDoc(doc(d, truck), { deletedBy: deleteField(), deletedByName: deleteField(), deletedAt: deleteField() }));
  });

  it('refuses drivers', async () => {
    await assertFails(updateDoc(doc(db('dan'), truck), deletion('dan')));
    await deletedDaysAgo(1);
    await assertFails(updateDoc(doc(db('dan'), truck), { deletedBy: deleteField(), deletedByName: deleteField(), deletedAt: deleteField() }));
    await assertFails(updateDoc(doc(db('dan'), truck), { eraseStartedAt: serverTimestamp() }));
  });

  it("refuses blaming someone else and backdating", async () => {
    const d = db('mia');
    await assertFails(updateDoc(doc(d, truck), deletion('dan')));
    const old = Timestamp.fromMillis(Date.now() - 40 * 86400_000);
    await assertFails(updateDoc(doc(d, truck), { ...deletion('mia'), deletedAt: old }));
    await assertSucceeds(updateDoc(doc(d, truck), deletion('mia')));
    await assertFails(updateDoc(doc(d, truck), { deletedAt: old }));
    await assertFails(updateDoc(doc(d, truck), { deletedAt: old, eraseStartedAt: serverTimestamp() }));
  });

  it('starts erasing only after 30 days', async () => {
    const d = db('mia');
    await assertFails(updateDoc(doc(d, truck), { eraseStartedAt: serverTimestamp() }));
    await deletedDaysAgo(29);
    await assertFails(updateDoc(doc(d, truck), { eraseStartedAt: serverTimestamp() }));
    await deletedDaysAgo(31);
    await assertSucceeds(updateDoc(doc(d, truck), { eraseStartedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(d, truck), { eraseStartedAt: serverTimestamp() })); // tried again after losing signal
  });
});

describe('nightly Dropbox copy', () => {
  const path = `fleets/${FLEET}/integrations/dropbox`;
  const connection = (uid) => ({ refreshToken: 'secret', appKey: 'key', connectedBy: uid, timeZone: 'America/New_York', requestedAt: serverTimestamp() });

  it('lets managers connect, start a copy and disconnect, but never read the connection', async () => {
    const d = db('mia');
    await assertSucceeds(setDoc(doc(d, path), connection('mia')));
    await assertSucceeds(updateDoc(doc(d, path), { requestedAt: serverTimestamp() }));
    await assertFails(getDoc(doc(d, path)));
    await assertFails(getDocs(collection(d, `fleets/${FLEET}/integrations`)));
    await assertSucceeds(deleteDoc(doc(d, path)));
  });

  it('refuses drivers, outsiders and connecting in someone else\'s name', async () => {
    for (const uid of ['dan', 'olly']) {
      await assertFails(setDoc(doc(db(uid), path), connection(uid)));
      await assertFails(getDoc(doc(db(uid), `fleets/${FLEET}/backups/dropbox`)));
    }
    await assertFails(setDoc(doc(db('mia'), path), connection('dan')));
    await assertSucceeds(setDoc(doc(db('mia'), path), connection('mia')));
    await assertFails(updateDoc(doc(db('dan'), path), { requestedAt: serverTimestamp() }));
    await assertFails(deleteDoc(doc(db('dan'), path)));
  });

  it('shows managers how the last copy went, and only the server writes it', async () => {
    await assertSucceeds(getDoc(doc(db('mia'), `fleets/${FLEET}/backups/dropbox`)));
    await assertFails(setDoc(doc(db('mia'), `fleets/${FLEET}/backups/dropbox`), { state: 'ok' }));
  });
});

describe('restoring from a copy', () => {
  const path = `fleets/${FLEET}/restores/r1`;
  const restore = (uid, more = {}) => ({ status: 'checking', fileName: 'Day 28.zip', requestedBy: uid, requestedByName: 'x', requestedAt: serverTimestamp(), ...more });
  const confirm = (uid) => ({ status: 'confirmed', confirmedBy: uid, confirmedAt: serverTimestamp() });
  const setStatus = (status) => env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), path), { status }));

  it('lets a manager start one and confirm it once the server is ready, but never change the log', async () => {
    const d = db('mia');
    await assertSucceeds(setDoc(doc(d, path), restore('mia')));
    await assertFails(updateDoc(doc(d, path), confirm('mia')));
    await setStatus('ready');
    await assertFails(updateDoc(doc(d, path), { ...confirm('mia'), requestedByName: 'Someone else' }));
    await assertFails(updateDoc(doc(d, path), confirm('dan')));
    await assertSucceeds(updateDoc(doc(d, path), confirm('mia')));
    await setStatus('done');
    await assertFails(updateDoc(doc(d, path), confirm('mia')));
    await assertFails(deleteDoc(doc(d, path)));
  });

  it('refuses drivers, outsiders, someone else\'s name and skipping the check', async () => {
    for (const uid of ['dan', 'olly']) {
      await assertFails(setDoc(doc(db(uid), path), restore(uid)));
      await assertFails(getDoc(doc(db(uid), path)));
    }
    await assertFails(setDoc(doc(db('mia'), path), restore('dan')));
    await assertFails(setDoc(doc(db('mia'), path), restore('mia', { status: 'confirmed' })));
    await assertFails(setDoc(doc(db('mia'), path), restore('mia', { undoOf: '../../other/restores/x' })));
  });

  it('keeps the uploaded copy private: managers send it, and only the list can be read', async () => {
    const at = (uid, name) => ref(storage(uid), `${path}/${name}`);
    const json = new Uint8Array([123, 125]);
    const meta = { contentType: 'application/json' };
    await assertFails(uploadBytes(at('dan', 'source.restore.json'), json, meta));
    await assertSucceeds(uploadBytes(at('mia', 'source.restore.json'), json, meta));
    await assertFails(uploadBytes(at('mia', 'source.restore.json'), json, meta));
    await assertFails(getBytes(at('mia', 'source.restore.json')));
    await assertFails(uploadBytes(at('mia', 'before.restore.json'), json, meta));
    await assertFails(uploadBytes(at('mia', 'preview.restore.json'), json, meta));
    await env.withSecurityRulesDisabled((c) => uploadBytes(ref(c.storage(), `${path}/preview.restore.json`), json, meta));
    await assertSucceeds(getBytes(at('mia', 'preview.restore.json')));
    await assertFails(getBytes(at('dan', 'preview.restore.json')));
  });
});
