// Damaging the demo fleet and putting it back, against the Firebase emulators.
// Needs the emulators running with the demo data. Run: npm run test:copy
process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ??= '127.0.0.1:9199';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { readFleet } = require('../dropboxCopy');
const { runRestore } = require('../restore');
const copy = require('../generated/fleetCopy');

initializeApp({ projectId: 'demo-maintenance', storageBucket: 'demo-maintenance.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();
const fleetId = 'demo-fleet';
const fleet = db.doc(`fleets/${fleetId}`);
const truck = fleet.collection('vehicles').doc('truck-3');

const records = async (id = fleetId) => copy.recordsJson(await readFleet(db, await db.doc(`fleets/${id}`).get()));
const fileOf = (f, id, name) => bucket.file(`fleets/${f}/restores/${id}/${name}.restore.json`);
let next = 0;
async function start(source, more = {}, f = fleetId) {
  const id = `restore${++next}`;
  if (source) await fileOf(f, id, 'source').save(source, { resumable: false });
  const ref = db.doc(`fleets/${f}/restores/${id}`);
  await ref.set({ status: 'checking', fileName: 'Day 28.zip', requestedBy: 'mia', requestedAt: Timestamp.now(), ...more });
  await runRestore({ db, bucket, fleetId: f, id });
  const data = (await ref.get()).data();
  const preview = data.status === 'ready' ? JSON.parse((await fileOf(f, id, 'preview').download())[0]) : undefined;
  return {
    id, data, preview,
    async putBack(choose, f2 = f) {
      await fileOf(f2, id, 'choice').save(JSON.stringify({ restore: preview.items.filter(choose).map((i) => i.id) }), { resumable: false });
      await ref.update({ status: 'confirmed', confirmedBy: 'mia', confirmedAt: Timestamp.now() });
      await runRestore({ db, bucket, fleetId: f2, id });
      return (await ref.get()).data();
    },
  };
}
/** The records without the marks a restore leaves. */
const unmarked = (json) => JSON.parse(json, (key, v) => (['restoredAt', 'restoredBy', 'restoreId', 'usage'].includes(key) ? undefined : v));

test('restoring from a copy', async (t) => {
  const defect = truck.collection('defects').doc('restore-test');
  const photo = `${defect.path}/photo-two.jpg`;
  await defect.set({
    title: 'Restore test', details: '', unsafe: false, status: 'open', reportedBy: 'driver-ana', reportedByName: 'Ana Lima',
    reportedAt: Timestamp.fromDate(new Date('2026-12-02T03:00:00Z')), history: [],
    photos: { 'photo-two': { status: 'uploaded', path: photo, addedBy: 'driver-ana', addedByName: 'Ana Lima', addedAt: Timestamp.now() } },
  });
  await truck.update({ photo: Buffer.from([0xff, 0xd8, 7]) });
  await truck.collection('receipts').doc('waiting-one').set({ status: 'waiting', fileId: 'f1', createdAt: Timestamp.now() });
  const good = await records();
  const before = JSON.parse(good);
  t.after(async () => {
    await defect.delete();
    await truck.collection('receipts').doc('waiting-one').delete();
    await db.recursiveDelete(fleet.collection('restores'));
    await db.recursiveDelete(db.doc('fleets/new-fleet'));
    await bucket.deleteFiles({ prefix: `fleets/${fleetId}/restores/` });
    await bucket.deleteFiles({ prefix: 'fleets/new-fleet/' });
  });

  await t.test('nothing to put back when nothing changed', async () => {
    const { data, preview } = await start(good);
    assert.equal(data.status, 'ready', data.error);
    assert.deepEqual(preview.items, []);
    assert.ok(preview.files.some((f) => f.path === photo), 'a photo whose file is gone is listed');
  });

  await t.test('a deleted truck comes back with everything on it, exactly as it was', async () => {
    const count = (await fleet.get()).get('usage.recordCount') ?? 0;
    await db.recursiveDelete(truck);
    const restore = await start(good);
    assert.ok(restore.preview.items.every((i) => i.state === 'missing' && i.id.startsWith('vehicles/truck-3')));
    // Choosing only what's on the truck brings the truck too.
    const done = await restore.putBack((i) => i.id !== 'vehicles/truck-3');
    assert.equal(done.status, 'done', done.error);
    assert.equal(done.added, restore.preview.items.length);
    assert.equal((await fleet.get()).get('usage.recordCount'), count + done.added);
    const now = unmarked(await records());
    const waiting = now.vehicles.flatMap((v) => v.receipts).find((r) => r.id === 'waiting-one');
    assert.equal(waiting.status, 'failed', "it isn't read (and charged for) again");
    waiting.status = 'waiting';
    assert.deepEqual(now, unmarked(good));
    const saved = await truck.get();
    assert.ok(Buffer.isBuffer(saved.get('photo')));
    assert.ok((await defect.get()).get('reportedAt') instanceof Timestamp);
    assert.ok((await defect.get()).get('restoredAt'), 'marked, so managers get no new-problem alert');
    const { files } = JSON.parse((await fileOf(fleetId, restore.id, 'preview').download())[0]);
    assert.ok(files.some((f) => f.path === photo));
  });

  await t.test('a changed record is replaced only when chosen, keeps its newer mileage, and can be undone', async () => {
    await truck.update({ licensePlate: 'VANDAL', odometer: 999_999 });
    await defect.update({ title: 'Vandalized' });
    const restore = await start(good);
    assert.deepEqual(restore.preview.items.map((i) => [i.id, i.state]).sort(), [['vehicles/truck-3', 'changed'], ['vehicles/truck-3/defects/restore-test', 'changed']]);
    assert.match(restore.preview.items.find((i) => i.id.endsWith('restore-test')).changes[0], /^Title: now “Vandalized”, was “Restore test”$/);
    const done = await restore.putBack((i) => i.id === 'vehicles/truck-3');
    assert.equal(done.replaced, 1);
    const plate = before.vehicles.find((v) => v.vehicle.id === 'truck-3').vehicle.licensePlate;
    assert.equal((await truck.get()).get('licensePlate'), plate);
    assert.equal((await truck.get()).get('odometer'), 999_999);
    assert.equal((await defect.get()).get('title'), 'Vandalized');

    const undo = await start(undefined, { undoOf: restore.id });
    assert.deepEqual(undo.preview.items.map((i) => [i.id, i.restoreId]), [['vehicles/truck-3', restore.id]]);
    assert.equal((await undo.putBack(() => true)).replaced, 1);
    assert.equal((await truck.get()).get('licensePlate'), 'VANDAL');
    await truck.update({ licensePlate: plate });
    await defect.update({ title: 'Restore test' });
  });

  await t.test('choices outside the list are ignored, and people are never let back in', async () => {
    const tampered = JSON.parse(good);
    tampered.members.push({ id: 'stranger', displayName: 'Stranger', role: 'manager' });
    const restore = await start(JSON.stringify(tampered));
    assert.deepEqual(restore.preview.people, ['Stranger']);
    restore.preview.items.push({ id: 'members/stranger' }, { id: '../../fleets/other/vehicles/x' });
    const done = await restore.putBack(() => true);
    assert.equal(done.added + done.replaced, 0);
    assert.equal((await fleet.collection('members').doc('stranger').get()).exists, false);
  });

  await t.test('a copy of another fleet only goes into an empty one, with its photos under the new fleet', async () => {
    const other = JSON.parse(good);
    other.fleet.id = 'old-fleet';
    const refused = await start(JSON.stringify(other));
    assert.equal(refused.data.status, 'failed');
    assert.match(refused.data.error, /another fleet/);

    await db.doc('fleets/new-fleet').set({ name: 'New', createdBy: 'mia' });
    const restore = await start(good, {}, 'new-fleet');
    const done = await restore.putBack(() => true);
    assert.equal(done.status, 'done', done.error);
    assert.equal((await db.collection('fleets/new-fleet/vehicles').get()).size, before.vehicles.length);
    const moved = await db.doc('fleets/new-fleet/vehicles/truck-3/defects/restore-test').get();
    assert.ok(moved.get('photos.photo-two.path').startsWith('fleets/new-fleet/'));
  });

  await t.test('a file that is not a copy is refused with a reason', async () => {
    for (const bad of ['{}', 'nonsense']) assert.match((await start(bad)).data.error, /Choose a zip/);
  });

  await t.test('the same event arriving twice does nothing the second time', async () => {
    const { id } = await start(good);
    assert.equal(await runRestore({ db, bucket, fleetId, id }), undefined);
    assert.equal((await db.doc(`fleets/${fleetId}/restores/${id}`).get()).get('status'), 'ready');
  });
});
