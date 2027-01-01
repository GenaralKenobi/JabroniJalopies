// Limits on app reports, against the Firestore emulator. Run: npm run test:copy
process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { KEPT, accept } = require('../crashReports');

initializeApp({ projectId: 'demo-maintenance' });
const db = getFirestore();
const reports = db.collection('crashReports');
const fleet = db.doc('fleets/report-test');

async function send(uid) {
  const ref = reports.doc();
  await ref.set({ kind: 'problem', reportedBy: uid });
  return { ref, ...await accept(db, ref, uid) };
}
const fill = async (uid, count) => {
  const batch = db.batch();
  for (let i = 0; i < count; i++) batch.set(reports.doc(), { kind: 'problem', reportedBy: uid });
  await batch.commit();
};
const join = (uid) => db.doc(`users/${uid}/memberships/report-test`).set({ fleetName: 'Test' });

test('limits on app reports', async (t) => {
  await fleet.collection('members').doc('rt-dan').set({ role: 'driver' });
  await join('rt-dan');
  t.after(async () => {
    for (const uid of ['rt-dan', 'rt-olly', 'rt-left']) {
      for (const doc of (await reports.where('reportedBy', '==', uid).get()).docs) await doc.ref.delete();
      await db.recursiveDelete(db.doc(`users/${uid}`));
    }
    await db.recursiveDelete(fleet);
  });

  await t.test('someone in a fleet sets off an alert, until their limit', async () => {
    const first = await send('rt-dan');
    assert.deepEqual([first.kept, first.alert], [true, true]);
    await fill('rt-dan', KEPT.inFleet - 1);
    const extra = await send('rt-dan');
    assert.deepEqual([extra.kept, extra.alert], [false, false]);
    assert.equal((await extra.ref.get()).exists, false);
    assert.equal((await first.ref.get()).exists, true);
  });
  await t.test('someone in no fleet is kept without an alert, up to a lower limit', async () => {
    for (let i = 0; i < KEPT.noFleet; i++) {
      const sent = await send('rt-olly');
      assert.deepEqual([sent.kept, sent.alert], [true, false]);
    }
    const extra = await send('rt-olly');
    assert.equal(extra.kept, false);
    assert.equal((await extra.ref.get()).exists, false);
  });
  await t.test('a fleet they no longer belong to does not count', async () => {
    await join('rt-left');
    assert.equal((await send('rt-left')).alert, false);
  });
});
