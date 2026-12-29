// A checklist as a PDF to print and fill in by hand, for when the app can't be used.
// The nightly Dropbox copy (dropboxCopy.js) puts one per checklist in {Fleet}/Checklists/.
// It follows the app's Print Checklist (PrintDocument.swift): the same title, numbering, text sizes
// and margins, plus Pass and Fail boxes, lines to write on and what makes a truck unsafe.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { detailLines, frequencyLabel } = require('./generated/fleetCopy');

const PAGE = [612, 792]; // US Letter, in points
const MARGIN = 54;
const WIDTH = PAGE[0] - MARGIN * 2;
const BOTTOM = MARGIN; // the page number goes below this
const BOXES = 104; // the Pass and Fail boxes, left of each item
const BLACK = rgb(0, 0, 0);
const GRAY = rgb(0.35, 0.35, 0.35);

/** The built-in fonts only cover Western European text. Swap what they can't show instead of failing. */
function printable(font, text) {
  const known = new Set(font.getCharacterSet());
  const swaps = { '\u2264': '<=', '\u2265': '>=', '\u2033': '"', '\u2032': "'", '\u2192': '->' };
  return [...String(text ?? '').replace(/\s+/g, ' ').trim()].map((c) => {
    if (known.has(c.codePointAt(0))) return c;
    const plain = swaps[c] ?? c.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    return [...plain].every((p) => known.has(p.codePointAt(0))) ? plain : '';
  }).join('');
}

/** Splits text into lines that fit, breaking very long words. */
function wrap(font, text, size, width) {
  const lines = [];
  let line = '';
  for (let word of printable(font, text).split(' ')) {
    while (font.widthOfTextAtSize(word, size) > width) {
      let fits = word.length - 1;
      while (fits > 1 && font.widthOfTextAtSize(word.slice(0, fits), size) > width) fits--;
      if (line) { lines.push(line); line = ''; }
      lines.push(word.slice(0, fits));
      word = word.slice(fits);
    }
    const longer = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(longer, size) <= width) line = longer;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

/** `truckNames` is which trucks it's for, or empty for all of them. */
async function checklistPdf(checklist, truckNames = []) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.setTitle(checklist.name || 'Checklist');
  let page = pdf.addPage(PAGE);
  let y = PAGE[1] - MARGIN;

  const text = (value, x, at, size, font = regular, color = BLACK) => page.drawText(value, { x, y: at, size, font, color });
  const line = (x1, x2, at) => page.drawLine({ start: { x: x1, y: at }, end: { x: x2, y: at }, thickness: 0.75, color: BLACK });
  /** A label followed by a line to write on. */
  const blank = (label, x, width, at, size = 11) => {
    text(label, x, at, size);
    line(x + regular.widthOfTextAtSize(label, size) + 5, x + width, at - 2);
  };

  const title = checklist.name?.trim() || 'Checklist';
  for (const part of wrap(bold, title, 30, WIDTH)) {
    y -= 28;
    text(part, MARGIN, y, 30, bold);
    page.drawLine({ start: { x: MARGIN, y: y - 5 }, end: { x: MARGIN + bold.widthOfTextAtSize(part, 30), y: y - 5 }, thickness: 2, color: BLACK });
    y -= 8;
  }
  const repeats = [checklist.schedule && frequencyLabel(checklist.schedule), checklist.readingInterval && `Every ${checklist.readingInterval} on the meter`];
  const about = [...repeats.filter(Boolean), `For ${truckNames.length ? truckNames.join(', ') : 'all trucks'}`].join('  |  ');
  y -= 4;
  for (const part of wrap(regular, about, 10, WIDTH)) { y -= 13; text(part, MARGIN, y, 10, regular, GRAY); }
  const half = (WIDTH - 24) / 2;
  y -= 30;
  blank('Truck', MARGIN, half, y);
  blank('Date and time', MARGIN + half + 24, half, y);
  y -= 26;
  blank('Done by', MARGIN, half, y);
  blank('Odometer or hours', MARGIN + half + 24, half, y);
  y -= 20;

  const left = MARGIN + BOXES;
  const width = WIDTH - BOXES;
  const items = (checklist.items ?? []).filter((i) => i.title?.trim());
  items.forEach((item, n) => {
    const repeats = item.frequency ? ` (${frequencyLabel(item.frequency)})` : '';
    const heading = wrap(bold, `${n + 1}. ${item.title.trim()}${repeats}`, 14, width);
    const unsafe = item.unsafeIfFailed ? wrap(regular, 'If this fails, the truck is unsafe to drive.', 10, width) : [];
    const bullets = detailLines(item).map((d) => wrap(regular, d, 12, width - 14));
    const reading = item.requiresReading ? wrap(regular, `${item.readingLabel?.trim() || 'Reading'}:`, 14, width - 120) : [];
    const height = heading.length * 17 + unsafe.length * 13 + bullets.flat().length * 15 + reading.length * 17 + (reading.length ? 7 : 0) + 24;
    if (y - height < BOTTOM) { page = pdf.addPage(PAGE); y = PAGE[1] - MARGIN; }

    ['Pass', 'Fail'].forEach((label, i) => {
      const x = MARGIN + i * 48;
      page.drawRectangle({ x, y: y - 14, width: 12, height: 12, borderWidth: 1, borderColor: BLACK });
      text(label, x + 16, y - 12, 10);
    });
    for (const part of heading) { text(part, left, y - 13, 14, bold); y -= 17; }
    for (const part of unsafe) { text(part, left, y - 10, 10, regular, GRAY); y -= 13; }
    for (const bullet of bullets) {
      bullet.forEach((part, i) => {
        if (i === 0) text('\u2022', left, y - 12, 12);
        text(part, left + 14, y - 12, 12);
        y -= 15;
      });
    }
    if (reading.length) y -= 7;
    reading.forEach((part, i) => {
      y -= 17;
      if (i === reading.length - 1) blank(part, left, regular.widthOfTextAtSize(part, 14) + 100, y, 14);
      else text(part, left, y, 14);
    });
    y -= 22;
    blank('Notes', left, width, y, 10);
    y -= 20;
  });

  const pages = pdf.getPages();
  const changed = checklist.updatedAt instanceof Date
    ? `Checklist last changed ${checklist.updatedAt.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}. ` : '';
  pages.forEach((p, i) => {
    p.drawText(`${changed}Enter this in the app when you can.`, { x: MARGIN, y: MARGIN - 8, size: 8.5, font: regular, color: GRAY });
    const number = `Page ${i + 1} of ${pages.length}`;
    p.drawText(number, { x: PAGE[0] - MARGIN - regular.widthOfTextAtSize(number, 8.5), y: MARGIN - 8, size: 8.5, font: regular, color: GRAY });
  });
  return Buffer.from(await pdf.save());
}

module.exports = { checklistPdf };
