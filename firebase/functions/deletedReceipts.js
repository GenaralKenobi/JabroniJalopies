// Receipts a manager deleted. They stay in Recently Deleted for 30 days, like trucks.
//
// Deleting only marks the receipt (status "deleted"; statusBefore, deletedBy, deletedByName and deletedAt say the
// rest). This then takes the services it added out of the truck's history, with their costs, and keeps them in the
// receipt's `removed` field, which no app can change. Undoing it marks the receipt as it was, and this puts them back.

const { FieldValue, Timestamp } = require('firebase-admin/firestore');

/** As long as RecentlyDeleted.days in the app. */
const DAYS = 30;

/**
 * Makes the history match the receipt as it is now, whatever order events arrive in. Safe to repeat.
 * Resolves to how many services it took out or put back.
 */
function settle(db, ref) {
  const truck = ref.parent.parent;
  const service = (id) => truck.collection('services').doc(id);
  const cost = (id) => truck.collection('costs').doc(id);
  return db.runTransaction(async (tx) => {
    const receipt = await tx.get(ref);
    if (!receipt.exists) return 0;
    const removed = receipt.get('removed') ?? [];

    if (receipt.get('status') === 'deleted') {
      const ids = receipt.get('serviceIds') ?? [];
      if (!ids.length) return 0;
      const found = await tx.getAll(...ids.map(service), ...ids.map(cost));
      const taken = ids.flatMap((id, i) => {
        const [s, c] = [found[i], found[i + ids.length]];
        // Approving a receipt makes them in the approver's name. Anything else listed isn't this receipt's to remove.
        return s.exists && s.get('createdBy') === receipt.get('reviewedBy') ? [{ id, service: s.data(), ...(c.exists && { cost: c.data() }) }] : [];
      });
      if (!taken.length) return 0;
      const ours = new Set(taken.map((t) => t.id));
      tx.update(ref, { removed: [...removed.filter((r) => !ours.has(r.id)), ...taken] });
      for (const { id } of taken) { tx.delete(service(id)); tx.delete(cost(id)); }
      return taken.length;
    }

    if (!removed.length) return 0;
    // One that's already there was put back another way (from a Dropbox copy), so it stays as it is.
    const there = await tx.getAll(...removed.map((r) => service(r.id)));
    removed.forEach((r, i) => {
      if (there[i].exists) return;
      tx.set(service(r.id), r.service);
      if (r.cost) tx.set(cost(r.id), r.cost);
    });
    tx.update(ref, { removed: FieldValue.delete() });
    return there.filter((s) => !s.exists).length;
  });
}

/** Erases receipts deleted more than 30 days ago, with their PDFs. Copies already in Dropbox stay there. */
async function eraseOld({ db, bucket, now = new Date() }) {
  const cutoff = Timestamp.fromMillis(now.getTime() - DAYS * 86_400_000);
  const old = await db.collectionGroup('receipts').where('deletedAt', '<', cutoff).limit(500).get();
  let erased = 0;
  for (const { ref } of old.docs) {
    // Looked at again, in case someone is putting it back right now.
    const gone = await db.runTransaction(async (tx) => {
      const receipt = await tx.get(ref);
      if (receipt.get('status') !== 'deleted' || !(receipt.get('deletedAt') < cutoff)) return false;
      tx.delete(ref);
      return true;
    });
    if (!gone) continue;
    await bucket.deleteFiles({ prefix: `${ref.path}/` });
    erased++;
  }
  return erased;
}

module.exports = { settle, eraseOld };
