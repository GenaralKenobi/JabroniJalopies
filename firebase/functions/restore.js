// Puts records from a copy ("All Records.json" in a daily or monthly zip) back into the app.
//
// 1. A manager picks the zip on the website. It uploads the records to fleets/{f}/restores/{id}/source.restore.json
//    and makes fleets/{f}/restores/{id} with status "checking".
// 2. This compares them with what's in the app and saves the list as preview.restore.json ("ready").
// 3. The manager chooses what to put back (choice.restore.json) and confirms ("confirmed").
// 4. This puts it back ("done"). The website then uploads any missing photos the manager has.
//
// It never deletes anything, and only replaces a record the manager ticked. Before replacing any, it saves
// everything as it was (before.restore.json), which a restore with `undoOf` puts back.
// The restores/{id} documents are the log of who restored what; only the server can change them afterwards.
// The files hold contact details and costs, so Storage deletes them after 30 days (storage-lifecycle.json).

const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const logger = require('firebase-functions/logger');
const copy = require('./generated/fleetCopy');
const { readFleet } = require('./dropboxCopy');

const fileOf = (bucket, fleetId, id, name) => bucket.file(`fleets/${fleetId}/restores/${id}/${name}.restore.json`);
const save = (file, text) => file.save(text, { contentType: 'application/json', resumable: false });

async function read(file) {
  try {
    return (await file.download())[0].toString('utf8');
  } catch (error) {
    if (error.code === 404) throw new copy.RestoreError('The copy has expired or never finished uploading. Choose the zip again.');
    throw error;
  }
}

/** The copy being restored and the fleet as it is now. */
async function load({ db, bucket, fleetId, id, undoOf }) {
  const source = undoOf ? fileOf(bucket, fleetId, undoOf, 'before') : fileOf(bucket, fleetId, id, 'source');
  let records = copy.parseCopy(await read(source));
  const fleetDoc = await db.doc(`fleets/${fleetId}`).get();
  const live = await readFleet(db, fleetDoc);
  if (records.fleet.id !== fleetId) {
    // Only for starting again after losing everything, not for mixing two companies' records.
    if (live.vehicles.length || live.equipment.length) {
      throw new copy.RestoreError(`This copy is from another fleet (${records.fleet.name || 'no name'}). Open that fleet to restore it, or a new one with no trucks yet.`);
    }
    records = copy.moveToFleet(records, fleetId);
  }
  return { records, live };
}

async function missingFiles(bucket, fleetId, records) {
  const [there] = await bucket.getFiles({ prefix: `fleets/${fleetId}/` });
  const paths = new Set(there.map((file) => file.name));
  return copy.missingFiles(records, (path) => paths.has(path));
}

async function check({ db, bucket, fleetId, id, restore }) {
  const { records, live } = await load({ db, bucket, fleetId, id, undoOf: restore.undoOf });
  const items = copy.compare(records, live);
  const files = await missingFiles(bucket, fleetId, records);
  const here = new Set(live.members.map((m) => m.id));
  const people = restore.undoOf ? [] : records.members.filter((m) => !here.has(m.id)).map((m) => m.displayName).filter(Boolean);
  await save(fileOf(bucket, fleetId, id, 'preview'), JSON.stringify({ items, files, people }));
  return {
    status: 'ready',
    missing: items.filter((i) => i.state === 'missing').length,
    changed: items.filter((i) => i.state === 'changed').length,
    files: files.length,
  };
}

/** Plain values → what Firestore stores. Truck pictures are text in the copy. */
function stored(id, data) {
  const out = { ...data };
  if (/^vehicles\/[^/]+$/.test(id) && typeof out.photo === 'string') out.photo = Buffer.from(out.photo, 'base64');
  return out;
}

async function apply({ db, bucket, fleetId, id, restore }) {
  const choice = JSON.parse(await read(fileOf(bucket, fleetId, id, 'choice')));
  const chosen = new Set(Array.isArray(choice?.restore) ? choice.restore : []);
  const { records, live } = await load({ db, bucket, fleetId, id, undoOf: restore.undoOf });
  // Compared again, in case something changed since the manager looked.
  const items = copy.compare(records, live);
  const missing = new Set(items.filter((i) => i.state === 'missing').map((i) => i.id));
  // A record can't be seen without its truck, so the truck comes back with it.
  for (const item of [...chosen]) {
    const owner = String(item).split('/').slice(0, 2).join('/');
    if (missing.has(owner)) chosen.add(owner);
  }
  const wanted = new Map(items.filter((i) => chosen.has(i.id)).map((i) => [i.id, i.state]));
  if ([...wanted.values()].includes('changed')) await save(fileOf(bucket, fleetId, id, 'before'), copy.recordsJson(live));

  const now = new Map(copy.restorable(live).map((r) => [r.id, r.data]));
  const stamp = { restoredAt: Timestamp.now(), restoredBy: restore.confirmedBy, restoreId: id };
  let added = 0;
  let replaced = 0;
  let failed = 0;
  const writer = db.bulkWriter();
  // Already there: someone put it back in the meantime, so theirs stays.
  writer.onWriteError((error) => error.code !== 6 && error.failedAttempts < 5);
  // Trucks first (their ids are shorter), so nothing is left without one if this stops halfway.
  const rows = copy.restorable(records).filter((r) => wanted.has(r.id)).sort((a, b) => a.id.split('/').length - b.id.split('/').length);
  let depth = 0;
  for (const row of rows) {
    if (row.id.split('/').length !== depth) { depth = row.id.split('/').length; await writer.flush(); }
    const ref = db.doc(`fleets/${fleetId}/${row.id}`);
    const isNew = wanted.get(row.id) === 'missing';
    const data = { ...stored(row.id, copy.restoredData(row, isNew ? undefined : now.get(row.id))), ...stamp };
    (isNew ? writer.create(ref, data) : writer.set(ref, data)).then(
      () => { if (isNew) added++; else replaced++; },
      (error) => { if (error.code !== 6) { failed++; logger.error('Record not restored', { fleetId, id, code: error.code }); } },
    );
  }
  await writer.close();
  if (added) await db.doc(`fleets/${fleetId}`).update({ 'usage.recordCount': FieldValue.increment(added) });
  // Only the photos of records that are in the app now are worth asking the manager for.
  const files = (await missingFiles(bucket, fleetId, records)).filter((f) => now.has(f.recordId) || wanted.has(f.recordId));
  await save(fileOf(bucket, fleetId, id, 'preview'), JSON.stringify({ items: [], files, people: [] }));
  return { status: 'done', added, replaced, failed, doneAt: Timestamp.now() };
}

/** Carries on with a restore after the website asks for the next step. Returns the result of a finished one. */
async function runRestore({ db, bucket, fleetId, id }) {
  const ref = db.doc(`fleets/${fleetId}/restores/${id}`);
  // Taken in a transaction, because the same event can arrive twice.
  const restore = await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!['checking', 'confirmed'].includes(data?.status)) return undefined;
    tx.update(ref, { status: data.status === 'checking' ? 'comparing' : 'restoring' });
    return data;
  });
  if (!restore) return undefined;
  try {
    const result = await (restore.status === 'checking' ? check : apply)({ db, bucket, fleetId, id, restore });
    await ref.update(result);
    logger.info('Restore', { fleetId, id, ...result });
    return result.status === 'done' ? result : undefined;
  } catch (error) {
    logger.error('Restore failed', { fleetId, id, reason: error.message });
    await ref.update({
      status: 'failed',
      error: error instanceof copy.RestoreError ? error.message : 'Something went wrong. Nothing was deleted. Choose the zip again to carry on.',
    });
    return undefined;
  }
}

module.exports = { runRestore };
