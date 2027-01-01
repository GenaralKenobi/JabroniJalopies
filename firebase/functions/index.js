// Six jobs: instant defect alerts, telling managers a scanned receipt was read (../receipts reads
// them), deleting receipts, telling the app's owner about crash reports, and nightly copies to Dropbox
// and restoring from them (at the bottom).
//
// Instant defect alerts: when a defect is reported on a vehicle or a chainsaw/rope,
// send a push notification to the fleet's managers (except whoever reported it).
//
// Devices register themselves at users/{uid}/devices/{token} (see the app's
// PushRegistration). Only managers' phones register.

const { onDocumentCreated, onDocumentDeleted, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const { getStorage } = require('firebase-admin/storage');
const logger = require('firebase-functions/logger');
const { buildAlert, buildReceiptAlert, buildCrashAlert, isDeadTokenError, chunk } = require('./alerts');
const { connectionRef, copyFleet, disconnected, requestAll } = require('./dropboxCopy');
const { accept } = require('./crashReports');
const { eraseOld, settle } = require('./deletedReceipts');
const { runRestore } = require('./restore');

initializeApp();

const REGION = 'us-central1'; // keep next to the Firestore database

/** Every registered phone of these people. */
async function devicesOf(db, uids) {
  const snapshots = await Promise.all(uids.map((uid) => db.collection(`users/${uid}/devices`).get()));
  const devices = [];
  snapshots.forEach((snapshot, index) => {
    for (const doc of snapshot.docs) devices.push({ uid: uids[index], token: doc.get('token') || doc.id, ref: doc.ref });
  });
  return { devices, snapshots };
}

/** The registered devices of the fleet's managers, other than `excludeUid`. */
async function managerDevices(db, fleetId, excludeUid) {
  const managers = await db.collection(`fleets/${fleetId}/members`).where('role', '==', 'manager').get();
  const uids = managers.docs.map((doc) => doc.id).filter((uid) => uid !== excludeUid);
  const { devices, snapshots } = await devicesOf(db, uids);
  // Explains a missing alert: no other managers, or managers whose phones never registered.
  logger.info('Alert recipients', {
    fleetId,
    managers: managers.size,
    reporterIsManager: managers.docs.some((doc) => doc.id === excludeUid),
    phonesPerManager: Object.fromEntries(uids.map((uid, index) => [uid, snapshots[index].size])),
  });
  return devices;
}

async function send(devices, { title, body, data }) {
  if (devices.length === 0) {
    logger.warn('No registered manager phones to alert', { fleetId: data.fleetId });
    return;
  }
  for (const group of chunk(devices)) {
    const result = await getMessaging().sendEachForMulticast({
      tokens: group.map((device) => device.token),
      notification: { title, body },
      data,
      apns: { payload: { aps: { sound: 'default', 'thread-id': data.fleetId } } },
    });
    // Forget devices that can no longer receive anything (app deleted, signed out elsewhere…).
    const stale = [];
    result.responses.forEach((response, index) => {
      if (response.success) return;
      logger.error('Alert not delivered', {
        uid: group[index].uid,
        code: response.error?.code,
        reason: response.error?.message,
      });
      if (isDeadTokenError(response.error)) stale.push(group[index].ref.delete());
    });
    logger.info('Alerts sent', { fleetId: data.fleetId, delivered: result.successCount, failed: result.failureCount });
    await Promise.all(stale);
  }
}

exports.onVehicleDefect = onDocumentCreated(
  { document: 'fleets/{fleetId}/vehicles/{vehicleId}/defects/{defectId}', region: REGION },
  async (event) => {
    const { fleetId, vehicleId, defectId } = event.params;
    const defect = event.data?.data();
    if (!defect || defect.restoredAt) return; // put back from a copy, not a new problem
    const db = getFirestore();
    const [fleet, vehicle, devices] = await Promise.all([
      db.doc(`fleets/${fleetId}`).get(),
      db.doc(`fleets/${fleetId}/vehicles/${vehicleId}`).get(),
      managerDevices(db, fleetId, defect.reportedBy),
    ]);
    const { title, body } = buildAlert({
      fleetName: fleet.get('name'),
      vehicleName: vehicle.get('name') || [vehicle.get('make'), vehicle.get('model')].filter(Boolean).join(' '),
      defect,
      reportedByName: defect.reportedByName,
    });
    await send(devices, { title, body, data: { fleetId, vehicleId, defectId, kind: 'vehicleDefect' } });
  },
);

exports.onEquipmentDefect = onDocumentCreated(
  { document: 'fleets/{fleetId}/equipment/{equipmentId}/defects/{defectId}', region: REGION },
  async (event) => {
    const { fleetId, equipmentId, defectId } = event.params;
    const defect = event.data?.data();
    if (!defect || defect.restoredAt) return; // put back from a copy, not a new problem
    const db = getFirestore();
    const equipment = await db.doc(`fleets/${fleetId}/equipment/${equipmentId}`).get();
    const vehicleId = equipment.get('vehicleId');
    const [fleet, vehicle, devices] = await Promise.all([
      db.doc(`fleets/${fleetId}`).get(),
      vehicleId ? db.doc(`fleets/${fleetId}/vehicles/${vehicleId}`).get() : Promise.resolve(null),
      managerDevices(db, fleetId, defect.reportedBy),
    ]);
    const { title, body } = buildAlert({
      fleetName: fleet.get('name'),
      vehicleName: vehicle?.get('name') || 'a vehicle',
      equipmentName: equipment.get('name') || (equipment.get('type') === 'rope' ? 'A rope' : 'A chainsaw'),
      defect,
      reportedByName: defect.reportedByName,
    });
    await send(devices, { title, body, data: { fleetId, equipmentId, defectId, kind: 'equipmentDefect' } });
  },
);

// A scanned receipt finished being read (see ../receipts). Every manager is told, including the one
// who scanned it: reading takes a minute, or happens later if the phone had no signal.
exports.onReceiptRead = onDocumentUpdated(
  { document: 'fleets/{fleetId}/vehicles/{vehicleId}/receipts/{receiptId}', region: REGION },
  async (event) => {
    const { fleetId, vehicleId, receiptId } = event.params;
    const before = event.data?.before.data();
    const receipt = event.data?.after.data();
    if (before?.status !== 'reading' || !['needsReview', 'failed'].includes(receipt?.status)) return;
    const db = getFirestore();
    const [vehicle, devices] = await Promise.all([
      db.doc(`fleets/${fleetId}/vehicles/${vehicleId}`).get(),
      managerDevices(db, fleetId),
    ]);
    const { title, body } = buildReceiptAlert({
      vehicleName: vehicle.get('name') || [vehicle.get('make'), vehicle.get('model')].filter(Boolean).join(' '),
      receipt,
    });
    await send(devices, { title, body, data: { fleetId, vehicleId, receiptId, kind: 'receipt' } });
  },
);

// A manager deleted a receipt, or put one back: its services leave the truck's history, or return to it.
exports.onReceiptDeleted = onDocumentWritten(
  // Tried again if it fails, so a deleted receipt's costs don't stay in the history.
  { document: 'fleets/{fleetId}/vehicles/{vehicleId}/receipts/{receiptId}', region: REGION, retry: true },
  async (event) => {
    const after = event.data?.after.data();
    if (!after || (after.status === 'deleted' ? event.data.before.data()?.status === 'deleted' : !after.removed)) return;
    const services = await settle(getFirestore(), event.data.after.ref);
    logger.info('Receipt deleted or put back', { ...event.params, status: after.status, services });
  },
);

exports.nightlyReceiptErase = onSchedule(
  { schedule: '30 3 * * *', timeZone: 'America/New_York', region: REGION },
  async () => {
    logger.info('Receipts erased', { receipts: await eraseOld({ db: getFirestore(), bucket: getStorage().bucket() }) });
  },
);

// Someone sent in a crash or an app problem: tell the app's owner (appOwners), whichever fleet it came from.
exports.onCrashReport = onDocumentCreated(
  { document: 'crashReports/{reportId}', region: REGION, maxInstances: 5 },
  async (event) => {
    const report = event.data?.data();
    if (!report) return;
    const db = getFirestore();
    const { kept, alert } = await accept(db, event.data.ref, report.reportedBy);
    logger.info('App report received', { reportId: event.params.reportId, kept, alert });
    if (!alert) return;
    const owners = await db.collection('appOwners').get();
    const { devices } = await devicesOf(db, owners.docs.map((doc) => doc.id));
    const { title, body } = buildCrashAlert(report);
    await send(devices, { title, body, data: { fleetId: 'app', reportId: event.params.reportId, kind: 'crashReport' } });
  },
);

// ---------- Copies to Dropbox ----------
// A manager connects Dropbox on the website, which saves fleets/{id}/integrations/dropbox. Connecting,
// "Copy Now" and the nightly run all set its `requestedAt`, and that starts a copy (see dropboxCopy.js).

/** Tells every manager about a change to the copies, so nobody can stop the backups without the others knowing. */
async function tellManagers(db, fleetId, title, body) {
  const fleet = await db.doc(`fleets/${fleetId}`).get();
  if (!fleet.exists) return;
  await send(await managerDevices(db, fleetId), { title: `${title}: ${fleet.get('name') ?? 'your fleet'}`, body, data: { fleetId, kind: 'backup' } });
}

exports.onDropboxConnection = onDocumentWritten(
  { document: 'fleets/{fleetId}/integrations/dropbox', region: REGION, timeoutSeconds: 540, memory: '1GiB', concurrency: 1, maxInstances: 5 },
  async (event) => {
    const { fleetId } = event.params;
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    const db = getFirestore();
    if (!after) {
      if (!before) return;
      await disconnected({ db, fleetId, connection: before });
      await tellManagers(db, fleetId, 'Dropbox copies turned off', 'Someone disconnected Dropbox. Files already there are safe. Reconnect under Data & Storage on the website.');
      return;
    }
    if (before?.refreshToken !== after.refreshToken) {
      const person = await db.doc(`fleets/${fleetId}/members/${after.connectedBy}`).get();
      await tellManagers(db, fleetId, 'Dropbox copies turned on', `${person.get('displayName') ?? 'A manager'} connected their Dropbox. It gets all of the fleet's records every night.`);
    }
    if (before?.requestedAt && after.requestedAt?.isEqual(before.requestedAt)) return;
    await copyFleet({
      db, bucket: getStorage().bucket(), fleetId,
      onFailure: (message) => tellManagers(db, fleetId, 'Dropbox copy failed', message),
    });
  },
);

exports.nightlyDropboxCopies = onSchedule(
  { schedule: '30 2 * * *', timeZone: 'America/New_York', region: REGION },
  async () => {
    logger.info('Nightly Dropbox copies', { fleets: await requestAll(getFirestore()) });
  },
);

// ---------- Putting records back from a copy ----------
// Each step the manager takes on the website changes fleets/{id}/restores/{id} (see restore.js).
exports.onRestore = onDocumentWritten(
  { document: 'fleets/{fleetId}/restores/{restoreId}', region: REGION, timeoutSeconds: 540, memory: '1GiB', concurrency: 1, maxInstances: 5 },
  async (event) => {
    const { fleetId, restoreId } = event.params;
    const restore = event.data?.after.data();
    if (!['checking', 'confirmed'].includes(restore?.status)) return;
    const db = getFirestore();
    const result = await runRestore({ db, bucket: getStorage().bucket(), fleetId, id: restoreId });
    if (!result || !(result.added + result.replaced)) return;
    const person = await db.doc(`fleets/${fleetId}/members/${restore.confirmedBy}`).get();
    const parts = [result.added && `${result.added} missing`, result.replaced && `${result.replaced} changed`].filter(Boolean).join(' and ');
    await tellManagers(db, fleetId, 'Records restored', `${person.get('displayName') ?? 'A manager'} put back ${parts} records from a copy.`);
  },
);

// Deleting a fleet (from the app or the website) also ends its Dropbox connection.
exports.onFleetDeleted = onDocumentDeleted(
  { document: 'fleets/{fleetId}', region: REGION },
  async (event) => { await connectionRef(getFirestore(), event.params.fleetId).delete(); },
);
