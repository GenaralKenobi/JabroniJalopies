// Deleting a receipt and putting it back, against the Firebase emulators. Run: npm run test:copy
process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ??= '127.0.0.1:9199';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { eraseOld, settle } = require('../deletedReceipts');

initializeApp({ projectId: 'demo-maintenance', storageBucket: 'demo-maintenance.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();
const truck = db.doc('fleets/receipt-delete-test/vehicles/t1');
const ref = truck.collection('receipts').doc('r1');
const daysAgo = (days) => Timestamp.fromMillis(Date.now() - days * 86_400_000);
const mark = (days) => ref.update({ status: 'deleted', statusBefore: 'approved', deletedBy: 'mia', deletedAt: daysAgo(days) });
const unmark = () => ref.update({ status: 'approved', statusBefore: FieldValue.delete(), deletedBy: FieldValue.delete(), deletedAt: FieldValue.delete() });
const ids = async (name) => (await truck.collection(name).get()).docs.map((d) => d.id);

test('deleting a receipt', async (t) => {
  const service = { title: 'Brakes', createdBy: 'mia', status: 'approved', date: daysAgo(3), expireAt: daysAgo(-900) };
  await Promise.all([
    ref.set({ status: 'approved', fileId: 'f1', reviewedBy: 'mia', serviceIds: ['a', 'b', 'gone', 'dans'] }),
    truck.collection('services').doc('dans').set({ ...service, createdBy: 'dan' }),
    truck.collection('services').doc('a').set(service),
    truck.collection('services').doc('b').set({ ...service, title: 'Oil' }),
    truck.collection('services').doc('other').set(service),
    truck.collection('costs').doc('a').set({ amount: 12.5 }),
  ]);
  t.after(() => db.recursiveDelete(truck));

  await t.test('takes out only its own services and costs, once', async () => {
    await mark(0);
    assert.equal(await settle(db, ref), 2);
    assert.equal(await settle(db, ref), 0);
    assert.deepEqual(await ids('services'), ['dans', 'other']);
    assert.deepEqual(await ids('costs'), []);
  });
  await t.test('putting it back restores them exactly, once', async () => {
    await unmark();
    assert.equal(await settle(db, ref), 2);
    assert.equal(await settle(db, ref), 0);
    assert.deepEqual((await truck.collection('services').doc('a').get()).data(), service);
    assert.deepEqual((await truck.collection('costs').doc('a').get()).data(), { amount: 12.5 });
    assert.deepEqual((await ref.get()).data(), { status: 'approved', fileId: 'f1', reviewedBy: 'mia', serviceIds: ['a', 'b', 'gone', 'dans'] });
  });
  await t.test('it is erased with its PDF after 30 days, not before', async () => {
    const pdf = bucket.file(`${ref.path}/f1.pdf`);
    await pdf.save('pdf', { resumable: false });
    await mark(29);
    await settle(db, ref);
    await eraseOld({ db, bucket });
    assert.ok((await ref.get()).exists);
    await ref.update({ deletedAt: daysAgo(31) });
    assert.equal(await eraseOld({ db, bucket }), 1);
    assert.equal((await ref.get()).exists, false);
    assert.equal((await pdf.exists())[0], false);
    assert.deepEqual(await ids('services'), ['dans', 'other']);
  });
});
