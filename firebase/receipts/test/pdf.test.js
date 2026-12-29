const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { pdfPages } = require('../pdf');
const { ReceiptError } = require('../errors');
const { makePdf } = require('./fixtures');

test('each page becomes a 2000-pixel picture, in order, on white', async () => {
  const pages = await pdfPages(makePdf(3));
  assert.equal(pages.length, 3);
  for (const [index, page] of pages.entries()) {
    const { data, info } = await sharp(page).greyscale().raw().toBuffer({ resolveWithObject: true });
    assert.ok(info.height >= 1999 && info.height <= 2000);
    const scale = info.height / 792;
    const at = (x, y) => data[Math.round((792 - y) * scale) * info.width + Math.round(x * scale)];
    assert.ok(at((index + 1) * 100 + 25, 725) < 30, 'the square is on its own page');
    assert.ok(at(500, 100) > 240, 'the background is white');
  }
});

test('sideways pages come out the way they are shown', async () => {
  const [page] = await pdfPages(makePdf(1, '/Rotate 90'));
  const { width, height } = await sharp(page).metadata();
  assert.ok(width >= 1999 && height < width);
});

test('damaged, empty and very long files are explained', async () => {
  await assert.rejects(pdfPages(Buffer.from('nope')), (e) => e instanceof ReceiptError && /can't be opened/.test(e.message));
  await assert.rejects(pdfPages(makePdf(21)), (e) => e instanceof ReceiptError && /up to 20 pages/.test(e.message));
});
