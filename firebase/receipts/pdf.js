// Turns a receipt PDF into page pictures for Claude: JPEGs up to 2000 pixels on the long side, which
// is what the receipt comparison was measured with.

const sharp = require('sharp');
const { ReceiptError } = require('./errors');

const MAX_PAGES = 20;
const LONG_SIDE = 2000;

let library;
const pdfium = () => (library ??= import('@hyzyla/pdfium').then(({ PDFiumLibrary }) => PDFiumLibrary.init()));

/** @returns {Promise<Buffer[]>} one JPEG per page, in order */
async function pdfPages(data) {
  const lib = await pdfium();
  let document;
  try {
    document = await lib.loadDocument(data);
  } catch {
    throw new ReceiptError("This PDF can't be opened. It may be damaged or protected with a password.");
  }
  try {
    const count = document.getPageCount();
    if (!count) throw new ReceiptError('This PDF has no pages.');
    if (count > MAX_PAGES) throw new ReceiptError(`Receipts can have up to ${MAX_PAGES} pages. Scan this one in parts.`);
    const pages = [];
    for (const page of document.pages()) {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const image = await page.render({
        scale: LONG_SIDE / Math.max(originalWidth, originalHeight),
        render: ({ data: pixels, width: w, height: h }) =>
          sharp(pixels, { raw: { width: w, height: h, channels: 4 } }).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer(),
      });
      page.close();
      pages.push(Buffer.from(image.data));
    }
    return pages;
  } finally {
    document.destroy();
  }
}

module.exports = { pdfPages, MAX_PAGES };
