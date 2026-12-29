// Puts invisible text into a scanned receipt, the way scanners' "searchable PDF" does, so Dropbox
// (and Finder, Files or any PDF reader) can find it by what it says.

const {
  PDFDocument, StandardFonts, TextRenderingMode, beginText, endText, popGraphicsState, pushGraphicsState,
  setFontAndSize, setTextMatrix, setTextRenderingMode, showText,
} = require('pdf-lib');
const logger = require('firebase-functions/logger');

const SIZE = 6;
/** The built-in font only has Western letters. Others lose their accents, or become spaces. */
const plainText = (text) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/[^\x20-\x7e\n]/g, ' ');

/** The PDF with `text` added, or the PDF as it was if it can't be changed. A receipt is never held back. */
async function searchablePdf(bytes, text) {
  try {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const font = await document.embedFont(StandardFonts.Helvetica);
    const page = document.getPage(0);
    const key = page.node.newFontDictionary('Search', font.ref);
    const { x, y, height } = page.getCropBox();
    const lines = plainText(text).split('\n');
    const step = Math.min(SIZE + 2, (height - 20) / lines.length);
    page.pushOperators(
      pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible), setFontAndSize(key, SIZE),
      ...lines.flatMap((line, i) => [setTextMatrix(1, 0, 0, 1, x + 10, y + height - 10 - (i + 1) * step), showText(font.encodeText(line))]),
      endText(), popGraphicsState(),
    );
    return Buffer.from(await document.save());
  } catch (error) {
    logger.warn('Receipt copied without searchable text', { reason: error.name });
    return bytes;
  }
}

module.exports = { searchablePdf };
