const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PDFDocument } = require('pdf-lib');
const { checklistPdf } = require('../checklistPdf');

const item = (title, extra = {}) => ({ id: title, title, requiresReading: false, readingLabel: '', unsafeIfFailed: false, ...extra });
const pages = async (bytes) => (await PDFDocument.load(bytes)).getPageCount();

test('a short checklist fits on one page and a long one carries on', async () => {
  assert.equal(await pages(await checklistPdf({ name: 'Morning', items: [item('Horn')] })), 1);
  assert.ok(await pages(await checklistPdf({ name: 'Morning', items: Array.from({ length: 40 }, (_, i) => item(`Item ${i}`)) })) > 1);
});

test('the layout numbers are the ones the app prints with', () => {
  const app = readFileSync(`${__dirname}/../../../VehicleMaintenance/Logic/PrintDocument.swift`, 'utf8');
  const pdf = readFileSync(`${__dirname}/../checklistPdf.js`, 'utf8');
  for (const [inApp, inPdf] of [
    ['static let margin: CGFloat = 54', 'const MARGIN = 54;'],
    ['ofSize: 30, weight: .bold', 'const TITLE = 30;'],
    ['entryFont = UIFont.systemFont(ofSize: 14, weight: .bold)', 'const ENTRY = 14;'],
    ['bulletFont = UIFont.systemFont(ofSize: 12)', 'const BULLET = 12;'],
    ['footerFont = UIFont.systemFont(ofSize: 9)', 'const FOOTER = 9;'],
    ['columns: 1, entrySpacing: 36', 'const ENTRY_GAP = 36;'],
    ['bulletIndent: CGFloat = 18', 'const BULLET_INDENT = 18;'],
    ['bulletTextIndent: CGFloat = 32', 'const BULLET_TEXT_INDENT = 32;'],
  ]) {
    assert.ok(app.includes(inApp), `the app no longer has: ${inApp}`);
    assert.ok(pdf.includes(inPdf), `the PDF no longer has: ${inPdf}`);
  }
});

test('emoji, accents, very long words and missing fields do not break it', async () => {
  const bytes = await checklistPdf({
    name: 'Café 🚚 \u2265 80%', updatedAt: new Date(), schedule: { kind: 'monthly' },
    items: [item('x'.repeat(400), { details: ['\u6cb9 oil', '', 'Zażółć'], requiresReading: true, readingLabel: 'PSI', unsafeIfFailed: true, frequency: { kind: 'weekly' } }), { title: undefined }],
  });
  assert.ok(bytes.length > 500);
  assert.equal(await pages(await checklistPdf({})), 1);
});
