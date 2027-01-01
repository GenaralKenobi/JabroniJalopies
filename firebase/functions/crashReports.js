// Crash and app problem reports. Anyone signed in may send one, even before joining a fleet, because that's when
// signing up can go wrong. This limits how many are kept from one person, and only people in a fleet set off an alert.

/** Reports kept from one person at a time (each is erased after 6 months). */
const KEPT = { inFleet: 50, noFleet: 5 };

/** Whether this person really is in a fleet. Their own list could be out of date, so the fleet is checked too. */
async function inAnyFleet(db, uid) {
  const mine = await db.collection(`users/${uid}/memberships`).limit(20).get();
  if (mine.empty) return false;
  const members = await db.getAll(...mine.docs.map((doc) => db.doc(`fleets/${doc.id}/members/${uid}`)));
  return members.some((doc) => doc.exists);
}

/** Erases the report if this person already has enough kept. Resolves to { kept, alert }. */
async function accept(db, ref, uid) {
  const [member, sent] = await Promise.all([
    inAnyFleet(db, uid),
    db.collection('crashReports').where('reportedBy', '==', uid).count().get(),
  ]);
  const kept = sent.data().count <= (member ? KEPT.inFleet : KEPT.noFleet);
  if (!kept) await ref.delete();
  return { kept, alert: kept && member };
}

module.exports = { KEPT, accept };
