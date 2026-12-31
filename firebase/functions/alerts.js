// Builds the text of a defect alert. Kept free of Firebase so it can be tested on its own.

const MAX_BODY = 160;

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/**
 * @param {object} input
 * @param {string} input.fleetName
 * @param {string} input.vehicleName   the truck (for equipment: the truck it's on)
 * @param {string} [input.equipmentName] set for a chainsaw or rope
 * @param {object} input.defect        { title, details, unsafe, priority }
 * @param {string} input.reportedByName
 * @returns {{ title: string, body: string }}
 */
function buildAlert({ fleetName, vehicleName, equipmentName, defect, reportedByName }) {
  const truck = vehicleName || 'a vehicle';
  const unsafe = defect?.unsafe === true;
  // "Fix immediately" gets its own title; "fix soon", "fix whenever" and untagged ones are a new problem.
  const lead = defect?.priority === 'immediately' ? 'Fix immediately' : 'New problem';
  let title;
  if (equipmentName) {
    title = unsafe ? `DO NOT USE: ${equipmentName} (on ${truck})` : `${lead}: ${equipmentName} (on ${truck})`;
  } else {
    title = unsafe ? `UNSAFE TO DRIVE: ${truck}` : `${lead}: ${truck}`;
  }
  const what = clip(defect?.title || 'A problem was reported', 80);
  const details = clip(defect?.details, 60);
  const by = reportedByName ? `Reported by ${reportedByName}` : 'Reported';
  const parts = [what + (details && details !== what ? ` — ${details}` : ''), by];
  if (fleetName) parts.push(fleetName);
  return { title: clip(title, 80), body: clip(parts.join(' · '), MAX_BODY) };
}

/** Tells managers a scanned receipt is ready (or couldn't be read). No prices: it shows on the lock screen. */
function buildReceiptAlert({ vehicleName, receipt }) {
  const truck = vehicleName || 'a vehicle';
  if (receipt?.status === 'failed') {
    return { title: clip(`Receipt couldn't be read: ${truck}`, 80), body: 'Open the truck in the app to try again.' };
  }
  const worthAsking = (receipt?.flags ?? []).filter((flag) => flag.verdict === 'worthAsking').length;
  const parts = [clip(receipt?.result?.shopName || 'Service receipt', 60)];
  if (worthAsking) parts.push(worthAsking === 1 ? '1 charge worth asking about' : `${worthAsking} charges worth asking about`);
  return { title: clip(`Receipt ready to review: ${truck}`, 80), body: clip(parts.join(' · '), MAX_BODY) };
}

/** Tells the app's owner that someone sent in a crash or an app problem. */
function buildCrashAlert(report) {
  const title = report?.kind === 'crash' ? 'The app crashed' : 'App problem reported';
  const parts = [clip(report?.note, 90), `From ${clip(report?.reportedByName, 40) || 'someone'}`];
  if (report?.appVersion) parts.push(`version ${clip(report.appVersion, 20)}`);
  return { title, body: clip(parts.filter(Boolean).join(' · '), MAX_BODY) };
}

/** FCM errors that mean a token will never work again, so it can be forgotten. */
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

function isDeadTokenError(error) {
  return DEAD_TOKEN_CODES.has(error?.code);
}

/** Splits a list into groups of at most `size` (FCM accepts 500 tokens per request). */
function chunk(list, size = 500) {
  const groups = [];
  for (let i = 0; i < list.length; i += size) groups.push(list.slice(i, i + size));
  return groups;
}

module.exports = { buildAlert, buildReceiptAlert, buildCrashAlert, isDeadTokenError, chunk };
