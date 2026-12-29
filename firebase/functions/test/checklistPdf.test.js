const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { checklistPdf } = require('../checklistPdf');

const item = (title, extra = {}) => ({ id: title, title, requiresReading: false, readingLabel: '', unsafeIfFailed: false, ...extra });
const pages = async (bytes) => (await PDFDocument.load(bytes)).getPageCount();

test('a short checklist fits on one page and a long one carries on', async () => {
  assert.equal(await pages(await checklistPdf({ name: 'Morning', items: [item('Horn')] })), 1);
  assert.ok(await pages(await checklistPdf({ name: 'Morning', items: Array.from({ length: 40 }, (_, i) => item(`Item ${i}`)) })) > 1);
});

test('emoji, accents, very long words and missing fields do not break it', async () => {
  const bytes = await checklistPdf({
    name: 'Café 🚚 \u2265 80%', updatedAt: new Date(), schedule: { kind: 'monthly' },
    items: [item('x'.repeat(400), { details: ['\u6cb9 oil', '', 'Zażółć'], requiresReading: true, readingLabel: 'PSI', unsafeIfFailed: true, frequency: { kind: 'weekly' } }), { title: undefined }],
  }, ['Van 12']);
  assert.ok(bytes.length > 500);
  assert.equal(await pages(await checklistPdf({})), 1);
});
