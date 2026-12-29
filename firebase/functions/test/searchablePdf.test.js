const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { searchablePdf } = require('../searchablePdf');

const hasPdftotext = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

async function scan() {
  const document = await PDFDocument.create();
  document.addPage([612, 792]);
  document.addPage([612, 792]);
  return Buffer.from(await document.save());
}

test('the words can be found in the finished PDF', { skip: !hasPdftotext && 'needs pdftotext' }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'receipt.pdf');
  const many = Array.from({ length: 150 }, (_, i) => `Part number ZX-${i}`);
  fs.writeFileSync(file, await searchablePdf(await scan(), ['Truck 3 Ford F-550', 'Café Söhne’s Garage — Invoice 175095', ...many, 'Total 412.50'].join('\n')));
  const text = execFileSync('pdftotext', ['-layout', file, '-']).toString();
  for (const words of ['Truck 3 Ford F-550', "Cafe Sohne's Garage - Invoice 175095", 'ZX-0', 'ZX-149', 'Total 412.50']) assert.ok(text.includes(words), words);
});

test('the pages stay, and a file that is not a readable PDF is copied as it is', async () => {
  assert.equal((await PDFDocument.load(await searchablePdf(await scan(), 'x'))).getPageCount(), 2);
  const damaged = Buffer.from('%PDF');
  assert.equal(await searchablePdf(damaged, 'x'), damaged);
});
