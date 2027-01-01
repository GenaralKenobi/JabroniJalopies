const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fieldOverrides } = require('../../firestore.indexes.json');
const lifecycle = require('../../storage-lifecycle.json');

const expiry = (on) => fieldOverrides.filter((f) => f.fieldPath === 'expireAt' && f.ttl === on).map((f) => f.collectionGroup).sort();

test('only crash reports and notices of moved items are erased automatically', () => {
  assert.deepEqual(expiry(true), ['crashReports', 'itemMoves']);
});

// Leaving these out of the file isn't enough: the Firebase CLI would also turn indexing of the field back on.
test('the old 5-year deletion is turned off for every kind of record', () => {
  assert.deepEqual(expiry(false), ['chainLogs', 'costs', 'defects', 'inspections', 'lengthChanges', 'receipts', 'services']);
});

test('photos and receipts are never erased by age, only the working files of a restore', () => {
  assert.deepEqual(lifecycle.rule.map((r) => r.condition), [{ age: 30, matchesSuffix: ['.restore.json'] }]);
});
