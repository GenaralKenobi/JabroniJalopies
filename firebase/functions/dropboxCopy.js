// Copies a fleet's records, photos and receipts to a manager's Dropbox. In the app's own Dropbox folder:
//   {Fleet}/Read Me.txt
//   {Fleet}/Spreadsheets/*.csv            replaced each time (Dropbox keeps older versions for a while)
//   {Fleet}/Checklists/*.pdf              blank checklists to print; replaced each time
//   {Fleet}/Photos/{truck}/*.jpg          only new photos are sent; none are ever deleted
//   {Fleet}/Receipts/{truck}/*.pdf        the same for scanned receipts, whether or not they could be read.
//                                         They're named and filled with text so Dropbox can find them
//   {Fleet}/Daily Copies/Day 28.zip       the spreadsheets plus every field as JSON; replaced a month later
//   {Fleet}/Monthly Copies/2026-12.zip    the same, as of that month's last copy; kept for good
// The daily ones are there so that records someone deletes or spoils can still be found for a month,
// even though the next night's copy no longer has them.

const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const logger = require('firebase-functions/logger');
const copy = require('./generated/fleetCopy');
const dropbox = require('./dropbox');
const { searchablePdf } = require('./searchablePdf');
const { checklistPdf } = require('./checklistPdf');

const VEHICLE_PARTS = ['reminders', 'services', 'costs', 'inspections', 'defects', 'chains', 'chainLogs', 'checklistState', 'contents', 'receipts'];
const EQUIPMENT_PARTS = ['defects', 'lengthChanges'];
/** Longer than the function may run, so a "running" copy older than this has died. */
const LOCK_MS = 10 * 60_000;

const connectionRef = (db, fleetId) => db.doc(`fleets/${fleetId}/integrations/dropbox`);
const statusRef = (db, fleetId) => db.doc(`fleets/${fleetId}/backups/dropbox`);

/** Firestore values → the plain values the spreadsheets expect. */
function plain(value) {
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Uint8Array) return new Uint8Array(value); // not a Buffer, which turns itself into JSON
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, plain(v)]));
  }
  return value;
}
const record = (doc) => ({ ...plain(doc.data()), id: doc.id });
const readAll = async (query) => (await query.get()).docs.map(record);

async function readParts(ref, names) {
  const lists = await Promise.all(names.map((name) => readAll(ref.collection(name))));
  return Object.fromEntries(names.map((name, i) => [name, lists[i]]));
}

async function readFleet(db, fleetDoc) {
  const ref = fleetDoc.ref;
  const [members, contacts, invites, checklists, itemMoves, vehicles, equipment] = await Promise.all([
    readAll(ref.collection('members')), readAll(ref.collection('contacts')),
    readAll(db.collection('invites').where('fleetId', '==', ref.id)),
    readAll(ref.collection('checklists')), readAll(ref.collection('itemMoves')),
    readAll(ref.collection('vehicles')), readAll(ref.collection('equipment')),
  ]);
  vehicles.sort((a, b) => copy.vehicleName(a).localeCompare(copy.vehicleName(b), undefined, { numeric: true }));
  const data = { fleet: record(fleetDoc), members, contacts, invites, checklists, itemMoves, vehicles: [], equipment: [] };
  for (const vehicle of vehicles) data.vehicles.push({ vehicle, ...await readParts(ref.collection('vehicles').doc(vehicle.id), VEHICLE_PARTS) });
  for (const item of equipment) data.equipment.push({ equipment: item, ...await readParts(ref.collection('equipment').doc(item.id), EQUIPMENT_PARTS) });
  return data;
}

/** The fleet's folder in Dropbox. Kept from the first copy on, so renaming the fleet doesn't start a second one. */
async function folderFor(db, fleetDoc, status) {
  if (status.folder) return status.folder;
  const name = copy.safeFileName(fleetDoc.get('name') ?? '', 'Fleet');
  // Two fleets with the same name could be connected to one Dropbox; they mustn't overwrite each other.
  const same = await db.collection('fleets').where('name', '==', fleetDoc.get('name') ?? '').limit(2).get();
  return same.docs.some((d) => d.id !== fleetDoc.id) ? `/${name} (${fleetDoc.id.slice(0, 6)})` : `/${name}`;
}

/** Marks the copy as running, unless one already is. Returns the last status, or undefined if busy. */
async function begin(db, fleetId, now) {
  return db.runTransaction(async (tx) => {
    const status = (await tx.get(statusRef(db, fleetId))).data() ?? {};
    if (status.state === 'running' && now - status.startedAt.toMillis() < LOCK_MS) return undefined;
    tx.set(statusRef(db, fleetId), { state: 'running', startedAt: Timestamp.fromDate(now) }, { merge: true });
    return status;
  });
}

function useTimeZone(zone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    process.env.TZ = zone; // dates in the spreadsheets are in the manager's time (one copy runs at a time per instance)
  } catch { process.env.TZ = 'America/New_York'; }
}

/** Sends the photos or receipts (`kind` is their folder) that aren't in Dropbox yet, until `stopAt`. */
async function sendFiles({ client, bucket, folder, kind, files, stopAt, sentBefore }) {
  // Each file's name ends with its id, so it's recognised even if its truck was renamed or its receipt read later.
  const tag = (file) => copy.fileTag(file.id, file.name);
  const existing = new Map();
  for (const path of await client.list(`${folder}/${kind}`)) {
    const match = path.match(/ \([^()]{1,8}\)\.(jpg|pdf)$/i);
    if (match) existing.set(match[0], path);
  }
  const names = new Map();
  const listed = (file, path) => {
    const relative = path.slice(folder.length + 1);
    names.set(file.recordId, [...(names.get(file.recordId) ?? []), relative]);
  };
  const waiting = [];
  for (const file of files) {
    const there = existing.get(tag(file));
    // A receipt read, approved or corrected since the last copy is sent again with its new name and text.
    if (there && !(sentBefore && file.changedAt > sentBefore)) listed(file, there);
    else waiting.push(file);
  }
  let sent = 0;
  let missing = 0;
  const worker = async () => {
    while (waiting.length && Date.now() < stopAt) {
      const file = waiting.shift();
      let bytes;
      try {
        [bytes] = await bucket.file(file.path).download();
      } catch (error) {
        if (error.code !== 404) throw error;
        missing++;
        continue;
      }
      if (file.text) bytes = await searchablePdf(bytes, file.text);
      let path = `${folder}/${file.name.slice(0, -4)}${tag(file)}`;
      const there = existing.get(tag(file));
      if (there) {
        // Stays in the folder it's in, even if the truck was renamed.
        path = `${there.slice(0, there.lastIndexOf('/'))}${path.slice(path.lastIndexOf('/'))}`;
        if (path !== there && !(await client.move(there, path))) path = there;
      }
      await client.upload(path, bytes);
      listed(file, path);
      sent++;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { names, sent, missing, waiting: waiting.length };
}

/** A printable PDF of each checklist. */
async function sendChecklists({ client, folder, data }) {
  const trucks = new Map(data.vehicles.map(({ vehicle }) => [vehicle.id, copy.vehicleName(vehicle)]));
  const used = new Set();
  for (const checklist of [...data.checklists].sort((a, b) => a.id.localeCompare(b.id))) {
    const name = copy.safeFileName(checklist.name ?? '', 'Checklist');
    let file = name;
    for (let n = 2; used.has(file.toLowerCase()); n++) file = `${name} (${n})`;
    used.add(file.toLowerCase());
    const only = (checklist.vehicleIds ?? []).map((id) => trucks.get(id)).filter(Boolean);
    if (checklist.vehicleIds?.length && !only.length) continue; // only for trucks that are gone
    await client.upload(`${folder}/Checklists/${file}.pdf`, await checklistPdf(checklist));
  }
}

/**
 * Copies one fleet. If there are too many new files for one run, asks for another run to carry on.
 * `budgetMs` is how long it may spend sending them. `onFailure` is told when copies start failing.
 */
async function copyFleet({ db, bucket, fleetId, budgetMs = 6 * 60_000, onFailure = async () => {} }) {
  const started = Date.now();
  const now = new Date(started);
  const [fleetDoc, connectionDoc] = await db.getAll(db.doc(`fleets/${fleetId}`), connectionRef(db, fleetId));
  if (!fleetDoc.exists || !connectionDoc.exists) return;
  const connection = connectionDoc.data();
  const last = await begin(db, fleetId, now);
  if (!last) return;

  const finish = async (fields) => {
    // Disconnected while it ran: don't bring the status back.
    await db.runTransaction(async (tx) => {
      if ((await tx.get(connectionRef(db, fleetId))).exists) tx.set(statusRef(db, fleetId), fields, { merge: true });
      else tx.delete(statusRef(db, fleetId));
    });
  };

  try {
    // Someone who has left, or is no longer a manager, mustn't keep getting the fleet's data.
    const owner = await fleetDoc.ref.collection('members').doc(connection.connectedBy).get();
    if (owner.get('role') !== 'manager') {
      throw new dropbox.DropboxError("The person who connected Dropbox isn't a manager any more. Disconnect, then connect your own.");
    }
    const client = await dropbox.connect(connection);
    useTimeZone(connection.timeZone);
    const folder = await folderFor(db, fleetDoc, last);
    await statusRef(db, fleetId).set({ folder, connectedByName: owner.get('displayName') ?? '' }, { merge: true });

    const data = await readFleet(db, fleetDoc);
    // Members write photo paths, and this can read any file, so one pointing into another fleet is ignored.
    const photos = copy.photosToCopy(data).photos.filter((photo) => photo.path.startsWith(`fleets/${fleetId}/`));
    const stopAt = started + budgetMs;
    // One still being read gets a better name in a moment. If it's never read, it's copied a day later anyway.
    const beingRead = new Set(data.vehicles.flatMap((v) => v.receipts)
      .filter((r) => ['waiting', 'reading'].includes(r.status) && now - r.createdAt < 86_400_000).map((r) => r.id));
    const receiptFiles = copy.receiptsToCopy(data).filter((file) => !beingRead.has(file.id));
    // Receipts first: there are fewer, and they're the ones that matter to the books.
    const receipts = await sendFiles({ client, bucket, folder, kind: 'Receipts', files: receiptFiles, stopAt, sentBefore: last.receiptsSentAt?.toDate() });
    const result = await sendFiles({ client, bucket, folder, kind: 'Photos', files: photos, stopAt });

    const readme = copy.dropboxReadme(data.fleet.name, now);
    const zip = new copy.ZipBuilder(now);
    for (const [name, text] of Object.entries(copy.spreadsheets(data, new Map([...result.names, ...receipts.names])))) {
      await client.upload(`${folder}/Spreadsheets/${name}`, text);
      await zip.add(`Spreadsheets/${name}`, text);
    }
    await zip.add('All Records.json', copy.recordsJson(data));
    const everything = zip.finish();
    const two = (n) => String(n).padStart(2, '0');
    await client.upload(`${folder}/Daily Copies/Day ${two(now.getDate())}.zip`, everything);
    await client.upload(`${folder}/Monthly Copies/${now.getFullYear()}-${two(now.getMonth() + 1)}.zip`, everything);
    await client.upload(`${folder}/Read Me.txt`, readme);
    await sendChecklists({ client, folder, data }); // last, so a problem here can't cost the records

    await finish({
      ...(receipts.waiting ? {} : { receiptsSentAt: Timestamp.fromDate(now) }),
      state: 'ok', error: FieldValue.delete(), lastSuccessAt: Timestamp.now(), records: copy.countRecords(data),
      photos: photos.length - result.waiting - result.missing, photosWaiting: result.waiting + receipts.waiting, photosMissing: result.missing + receipts.missing,
    });
    logger.info('Dropbox copy done', { fleetId, photosSent: result.sent, receiptsSent: receipts.sent, waiting: result.waiting + receipts.waiting, seconds: Math.round((Date.now() - started) / 1000) });
    if (result.waiting + receipts.waiting && result.sent + receipts.sent) {
      // Fails if it was disconnected meanwhile, which is fine.
      await connectionRef(db, fleetId).update({ requestedAt: FieldValue.serverTimestamp() }).catch(() => undefined);
    }
  } catch (error) {
    logger.error('Dropbox copy failed', { fleetId, reason: error.message, cause: error.cause?.message });
    const message = error instanceof dropbox.DropboxError ? error.message : 'Something went wrong making the copy. It will try again tonight.';
    await finish({ state: 'error', error: message });
    if (last.state !== 'error') await onFailure(message); // once, not every night
  }
}

/** After disconnecting (or deleting the fleet): forget the status and end the connection at Dropbox. Files stay. */
async function disconnected({ db, fleetId, connection }) {
  await statusRef(db, fleetId).delete();
  try {
    await (await dropbox.connect(connection)).revoke();
  } catch (error) {
    logger.info('Dropbox connection was already ended', { fleetId, reason: error.message });
  }
}

/** Asks for a copy of every connected fleet. Each one then runs on its own. */
async function requestAll(db) {
  const fleets = await db.collection('fleets').listDocuments();
  if (!fleets.length) return 0;
  const connected = (await db.getAll(...fleets.map((f) => connectionRef(db, f.id)))).filter((d) => d.exists);
  await Promise.all(connected.map((d) => d.ref.update({ requestedAt: FieldValue.serverTimestamp() })));
  return connected.length;
}

module.exports = { copyFleet, readFleet, disconnected, requestAll, connectionRef };
