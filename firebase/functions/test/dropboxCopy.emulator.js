// The whole copy against the Firebase emulators and a stand-in for Dropbox.
// Needs the emulators running with the demo data. Run: npm run test:copy
process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ??= '127.0.0.1:9199';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { connectionRef, copyFleet, disconnected, requestAll } = require('../dropboxCopy');

initializeApp({ projectId: 'demo-maintenance', storageBucket: 'demo-maintenance.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();
const fleetId = 'demo-fleet';
const status = async () => (await db.doc(`fleets/${fleetId}/backups/dropbox`).get()).data();
const defects = db.collection(`fleets/${fleetId}/vehicles/truck-3/defects`);

const files = new Map();
let uploads = [];
let revoked = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const { host, pathname } = new URL(url);
  if (!host.endsWith('dropboxapi.com')) return realFetch(url, options);
  if (pathname === '/oauth2/token') return Response.json({ access_token: 'token' });
  if (pathname === '/2/auth/token/revoke') { revoked++; return Response.json(null); }
  if (pathname === '/2/files/list_folder') {
    const { path } = JSON.parse(options.body);
    return Response.json({ entries: [...files.keys()].filter((f) => f.startsWith(`${path}/`)).map((f) => ({ '.tag': 'file', path_display: f })), has_more: false });
  }
  const { path } = JSON.parse(options.headers['Dropbox-API-Arg']);
  files.set(path, Buffer.from(await new Response(options.body).arrayBuffer()));
  uploads.push(path);
  return Response.json({});
};
const run = async (options) => { uploads = []; await copyFleet({ db, bucket, fleetId, ...options }); return status(); };
const photosSent = () => uploads.filter((f) => f.includes('/Photos/'));

test('copying a fleet to Dropbox', async (t) => {
  const manager = (await db.collection(`fleets/${fleetId}/members`).where('role', '==', 'manager').get()).docs[0].id;
  const connection = { refreshToken: 'r', appKey: 'k', connectedBy: manager, timeZone: 'America/New_York', requestedAt: Timestamp.now() };
  const photoPath = `fleets/${fleetId}/vehicles/truck-3/defects/copy-test/photo-one.jpg`;
  await bucket.file(photoPath).save(Buffer.from([0xff, 0xd8, 1]), { contentType: 'image/jpeg', resumable: false });
  const person = { addedBy: 'driver-ana', addedByName: 'Ana Lima', addedAt: Timestamp.now() };
  await defects.doc('copy-test').set({
    title: 'Copy test', details: '', unsafe: false, status: 'open', reportedBy: 'driver-ana', reportedByName: 'Ana Lima',
    reportedAt: Timestamp.fromDate(new Date('2026-12-02T03:00:00Z')), history: [],
    photos: { 'photo-one': { status: 'uploaded', path: photoPath, ...person }, gone: { status: 'uploaded', path: `${photoPath}.gone`, ...person } },
  });
  t.after(async () => {
    await Promise.all([defects.doc('copy-test').delete(), connectionRef(db, fleetId).delete(), db.doc(`fleets/${fleetId}/backups/dropbox`).delete()]);
    await bucket.file(photoPath).delete();
  });

  await t.test('does nothing until Dropbox is connected', async () => {
    assert.equal(await run(), undefined);
    assert.equal(uploads.length, 0);
  });

  await connectionRef(db, fleetId).set(connection);
  // Reported at 10 PM on December 1 in New York (already the 2nd in UTC).
  const photo = '/Acme Delivery/Photos/Truck 3/2026-12-01 Copy test (photo-on).jpg';

  await t.test('no time left for photos: sends the records and asks to carry on only after progress', async () => {
    const result = await run({ budgetMs: -1 });
    assert.equal(result.state, 'ok');
    assert.equal(photosSent().length, 0);
    assert.ok(result.photosWaiting >= 2);
    assert.ok((await connectionRef(db, fleetId).get()).get('requestedAt').isEqual(connection.requestedAt));
  });

  await t.test('sends spreadsheets, photos and the monthly zip', async () => {
    const result = await run();
    assert.equal(result.state, 'ok', result.error);
    assert.equal(result.photosWaiting, 0);
    assert.ok(result.photosMissing >= 1);
    assert.deepEqual([...files.get(photo)], [0xff, 0xd8, 1]);
    assert.match(files.get('/Acme Delivery/Spreadsheets/Problems.csv').toString(), /Photos\/Truck 3\/2026-12-01 Copy test \(photo-on\)\.jpg/);
    assert.match(files.get('/Acme Delivery/Spreadsheets/Service History.csv').toString(), /412\.5/);
    assert.ok(files.has('/Acme Delivery/Read Me.txt'));
    assert.equal(files.get('/Acme Delivery/Checklists/Morning Checklist.pdf').subarray(0, 5).toString(), '%PDF-');
    const zip = [...files.keys()].find((f) => /^\/Acme Delivery\/Monthly Copies\/\d{4}-\d\d\.zip$/.test(f));
    assert.equal(files.get(zip).readUInt32LE(0), 0x04034b50);
    const day = new Intl.DateTimeFormat('en-US', { day: '2-digit', timeZone: 'America/New_York' }).format(new Date());
    assert.ok(files.get(`/Acme Delivery/Daily Copies/Day ${day}.zip`)?.equals(files.get(zip)));
  });

  await t.test('the next night sends no photo twice, even if the truck was renamed', async () => {
    const truck = db.doc(`fleets/${fleetId}/vehicles/truck-3`);
    await truck.update({ name: 'Truck Three' });
    await run();
    await truck.update({ name: 'Truck 3' });
    assert.deepEqual(photosSent(), []);
    assert.ok(uploads.includes('/Acme Delivery/Spreadsheets/Trucks.csv'));
  });

  await t.test('a copy already running is left alone', async () => {
    await db.doc(`fleets/${fleetId}/backups/dropbox`).update({ state: 'running', startedAt: Timestamp.now() });
    await run();
    assert.equal(uploads.length, 0);
    await db.doc(`fleets/${fleetId}/backups/dropbox`).update({ state: 'ok' });
  });

  await t.test('stops if the person who connected is not a manager any more', async () => {
    await connectionRef(db, fleetId).update({ connectedBy: 'driver-ana' });
    const told = [];
    const onFailure = async (message) => { told.push(message); };
    const result = await run({ onFailure });
    assert.equal(uploads.length, 0);
    assert.match(result.error, /isn't a manager/);
    await run({ onFailure });
    assert.equal(told.length, 1, 'managers are told once, not every night');
    await connectionRef(db, fleetId).update({ connectedBy: manager });
  });

  await t.test('the nightly run asks every connected fleet for a copy', async () => {
    assert.equal(await requestAll(db), 1);
    assert.ok(!(await connectionRef(db, fleetId).get()).get('requestedAt').isEqual(connection.requestedAt));
  });

  await t.test('disconnecting ends the connection and clears the status', async () => {
    await connectionRef(db, fleetId).delete();
    await disconnected({ db, fleetId, connection });
    assert.equal(await status(), undefined);
    assert.equal(revoked, 1);
  });
});
