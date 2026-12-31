// Takes a scanned receipt from "waiting" to "needsReview" (or "failed").
//
// The app uploads the receipt as a PDF, then saves fleets/{f}/vehicles/{v}/receipts/{r} with status "waiting".
// Nothing counts toward the truck's history or reminders until a manager approves it in the app.

const { FieldValue } = require('firebase-admin/firestore');
const { pdfPages } = require('./pdf');
const { ReceiptError, readReceipt } = require('./reader');

/** Receipts read per fleet per day (UTC), so nobody can run up the bill. */
const DAILY_LIMIT = 40;
const MAX_BYTES = 20 * 1024 * 1024;
const FILE_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Marks the receipt as being read. Returns its data, or null if there's nothing to do: Google can
 * deliver the same event twice, and only the first may start (and pay for) a reading.
 */
function claim(db, ref, fleetId, now) {
  const usageRef = db.doc(`receiptUsage/${fleetId}`);
  const day = now.toISOString().slice(0, 10);
  return db.runTransaction(async (tx) => {
    const [receipt, usage] = await Promise.all([tx.get(ref), tx.get(usageRef)]);
    if (!receipt.exists || receipt.get('status') !== 'waiting') return null;
    const used = usage.get('day') === day ? usage.get('count') : 0;
    if (used >= DAILY_LIMIT) {
      tx.update(ref, { status: 'failed', error: `Your fleet has reached today's limit of ${DAILY_LIMIT} receipts. Try again tomorrow.` });
      return null;
    }
    tx.set(usageRef, { day, count: used + 1 });
    tx.update(ref, { status: 'reading', startedAt: FieldValue.serverTimestamp(), error: FieldValue.delete() });
    return receipt.data();
  });
}

async function loadPdf(bucket, folder, fileId) {
  const file = FILE_ID.test(fileId ?? '') ? bucket.file(`${folder}/${fileId}.pdf`) : null;
  if (!file || !(await file.exists())[0]) throw new ReceiptError("This receipt didn't arrive. Scan it again.");
  const [metadata] = await file.getMetadata();
  if (Number(metadata.size) > MAX_BYTES) throw new ReceiptError('This receipt is too large. Scan it in two parts.');
  return (await file.download())[0];
}

/** What to tell people about a failure. The PDF itself is kept whatever happens here. Details that only matter to us go in the log. */
function explain(error) {
  if (error instanceof ReceiptError) return error.message;
  if (error?.status === 401 || error?.status === 403) return "Receipt reading isn't set up correctly. Contact support.";
  return "The receipt reader isn't available right now. Try again in a few minutes.";
}

async function runReceipt({ db, bucket, client, logger, fleetId, vehicleId, receiptId, now = new Date() }) {
  const path = `fleets/${fleetId}/vehicles/${vehicleId}/receipts/${receiptId}`;
  const ref = db.doc(path);
  const receipt = await claim(db, ref, fleetId, now);
  if (!receipt) return;

  // Only ids, sizes and costs are logged: receipts hold names, addresses and prices.
  const where = { fleetId, vehicleId, receiptId };
  let update;
  try {
    const pages = await pdfPages(await loadPdf(bucket, path, receipt.fileId));
    const { result, flags, flagsChecked, cost } = await readReceipt(client, pages, (error, step) => {
      logger.error('Part of the reading failed', { ...where, step, status: error?.status, reason: error?.name });
    });
    logger.info('Receipt read', { ...where, pages: pages.length, lines: result.lineItems.length, flags: flags.length, costUsd: Number(cost.toFixed(4)) });
    update = { status: 'needsReview', result, flags, flagsChecked, readAt: FieldValue.serverTimestamp() };
  } catch (error) {
    logger.error('Receipt not read', { ...where, status: error?.status, reason: error?.name });
    update = { status: 'failed', error: explain(error) };
  }
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    // Deleted meanwhile, or already finished by a retry: leave it alone.
    if (current.exists && current.get('status') === 'reading') tx.update(ref, update);
  });
}

module.exports = { runReceipt, explain, DAILY_LIMIT };
