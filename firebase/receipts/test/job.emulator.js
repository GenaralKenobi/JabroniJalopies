// The whole server job against the Firestore and Storage emulators, with a stand-in for Claude.
// Run from firebase/: npx firebase emulators:exec --only firestore,storage --project demo-maintenance 'npm --prefix receipts run test:emulator'

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ??= '127.0.0.1:9199';

const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { runReceipt, DAILY_LIMIT } = require('../job');
const { receipt, fakeClient, makePdf } = require('./fixtures');

initializeApp({ projectId: 'demo-maintenance', storageBucket: 'demo-maintenance.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();
const quiet = { info() {}, error() {} };
let count = 0;

async function scan({ fleetId = `f${Date.now()}-${++count}`, fileId = 'file-1', pdf = makePdf(2) } = {}) {
  const ids = { fleetId, vehicleId: 'v1', receiptId: `r${++count}` };
  const path = `fleets/${fleetId}/vehicles/v1/receipts/${ids.receiptId}`;
  if (pdf) await bucket.file(`${path}/${fileId}.pdf`).save(pdf, { contentType: 'application/pdf' });
  await db.doc(path).set({ status: 'waiting', createdBy: 'dan', fileId, pageCount: 2 });
  const run = (client, extra = {}) => runReceipt({ db, bucket, client, logger: quiet, ...ids, ...extra });
  return { fleetId, run, ref: db.doc(path), get: async () => (await db.doc(path).get()).data() };
}

test('a waiting receipt ends up ready to review, with each page of the PDF sent as a picture', async () => {
  const job = await scan();
  const client = fakeClient({ receipt: receipt() }, {}, {});
  await job.run(client);
  const saved = await job.get();
  assert.equal(saved.status, 'needsReview');
  assert.equal(saved.result.total, 520);
  assert.equal(saved.flags.length, 1);
  assert.equal(client.calls[0].messages[0].content.filter((c) => c.type === 'image').length, 2);
});

test('the same event delivered twice is read (and paid for) once', async () => {
  const job = await scan();
  const clients = [fakeClient({ receipt: receipt() }, {}, {}), fakeClient({ receipt: receipt() }, {}, {})];
  await Promise.all(clients.map((client) => job.run(client)));
  assert.deepEqual(clients.map((c) => c.calls.length).sort(), [0, 3]);
});

test('a missing or damaged PDF and an unavailable service fail in plain words, and can be tried again', async () => {
  const missing = await scan({ pdf: null });
  await missing.run(fakeClient());
  assert.match((await missing.get()).error, /didn't arrive/);
  const damaged = await scan({ pdf: Buffer.from('not a pdf') });
  await damaged.run(fakeClient());
  assert.match((await damaged.get()).error, /can't be opened/);
  assert.ok((await bucket.file(`${damaged.ref.path}/file-1.pdf`).exists())[0], 'the PDF is kept');

  const job = await scan();
  await job.run(fakeClient(Object.assign(new Error('sk-secret'), { status: 529 })));
  const failed = await job.get();
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Try again in a few minutes/);
  await job.ref.update({ status: 'waiting' });
  await job.run(fakeClient({ receipt: receipt() }, {}, {}));
  const done = await job.get();
  assert.equal(done.status, 'needsReview');
  assert.equal(done.error, undefined);
});

test('file names that point somewhere else are refused', async () => {
  const job = await scan({ fileId: '../other/f1', pdf: null });
  await job.run(fakeClient());
  assert.equal((await job.get()).status, 'failed');
});

test('a fleet stops at its daily limit and starts again the next day', async () => {
  const job = await scan();
  const now = new Date('2026-12-29T12:00:00Z');
  await db.doc(`receiptUsage/${job.fleetId}`).set({ day: '2026-12-29', count: DAILY_LIMIT });
  await job.run(fakeClient(), { now });
  assert.match((await job.get()).error, /limit/);
  await job.ref.update({ status: 'waiting' });
  await job.run(fakeClient({ receipt: receipt() }, {}, {}), { now: new Date('2026-12-30T12:00:00Z') });
  assert.equal((await job.get()).status, 'needsReview');
});

test("a receipt decided or deleted meanwhile isn't touched", async () => {
  const job = await scan();
  const client = fakeClient({ receipt: receipt() }, {}, {});
  const create = client.beta.messages.create;
  client.beta.messages.create = async (params) => { await job.ref.delete(); return create(params); };
  await job.run(client);
  assert.equal(await job.get(), undefined);
});
