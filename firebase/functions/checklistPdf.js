// A checklist as a PDF to print. The nightly Dropbox copy (dropboxCopy.js) puts one per checklist
// in {Fleet}/Checklists/. The layout is the app's Print Checklist, number for number
// (PrintDocument.swift): if that changes, change this too.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { printChecklist } = require('./generated/fleetCopy');

const PAGE = { width: 612, height: 792 }; // US Letter, in points
const MARGIN = 54;
const WIDTH = PAGE.width - MARGIN * 2;
const TITLE = 30;
const ENTRY = 14;
const BULLET = 12;
const FOOTER = 9;
const ENTRY_GAP = 36;
const BULLET_INDENT = 18;
const BULLET_TEXT_INDENT = 32;
// The iPhone's system font: how tall a line is, and how far its baseline is from the top.
const LINE = 1.193;
const ASCENT = 0.952;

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

/** Splits runs of [text, font] into lines of { text, font, x } that fit, breaking very long words. */
function layOut(runs, size, width) {
  const lines = [[]];
  let x = 0;
  const newLine = () => { lines.push([]); x = 0; };
  runs.forEach(([text, font], r) => {
    printable(font, text).split(' ').filter(Boolean).forEach((word, w) => {
      const gap = x ? font.widthOfTextAtSize(r && !w ? '   ' : ' ', size) : 0;
      if (x && x + gap + font.widthOfTextAtSize(word, size) > width) newLine();
      else x += gap;
      while (font.widthOfTextAtSize(word, size) > width) {
        let fits = word.length - 1;
        while (fits > 1 && font.widthOfTextAtSize(word.slice(0, fits), size) > width) fits--;
        lines.at(-1).push({ text: word.slice(0, fits), font, x });
        word = word.slice(fits);
        newLine();
      }
      const before = lines.at(-1).at(-1);
      if (w && before) before.text += ` ${word}`; // drawn together, so the spacing is even
      else lines.at(-1).push({ text: word, font, x });
      x += font.widthOfTextAtSize(word, size);
    });
  });
  return { lines, size, height: Math.ceil(lines.length * size * LINE) };
}

async function checklistPdf(checklist) {
  const doc = printChecklist({ name: checklist.name ?? '', items: (checklist.items ?? []).map((i) => ({ ...i, title: i.title ?? '', readingLabel: i.readingLabel ?? '' })) });
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.setTitle(doc.title);

  let page;
  let y; // down from the top of the page, as in the app
  const newPage = () => {
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = MARGIN;
    page.drawText(printable(regular, `${doc.title} \u00b7 Page ${pdf.getPageCount()}`), {
      x: MARGIN, y: MARGIN / 2 + 6 - FOOTER * ASCENT, size: FOOTER, font: regular, color: rgb(0.5, 0.5, 0.5),
    });
  };
  const draw = ({ lines, size, height }, x, underlined = false) => {
    lines.forEach((words, i) => {
      const baseline = PAGE.height - y - i * size * LINE - size * ASCENT;
      for (const word of words) page.drawText(word.text, { x: x + word.x, y: baseline, size, font: word.font });
      const last = words.at(-1);
      if (underlined && last) {
        const end = x + last.x + last.font.widthOfTextAtSize(last.text, size);
        page.drawLine({ start: { x, y: baseline - size * 0.12 }, end: { x: end, y: baseline - size * 0.12 }, thickness: size * 0.07 });
      }
    });
    y += height;
  };

  newPage();
  draw(layOut([[doc.title, bold]], TITLE, WIDTH), MARGIN, true);
  y += 24;
  const top = y;

  for (const entry of doc.sections.flatMap((section) => section.entries)) {
    const title = layOut([[entry.title, bold], ...(entry.suffix ?? '').split('   ').map((part) => [part, regular])], ENTRY, WIDTH);
    const bullets = entry.bullets.map((bullet) => layOut([[bullet, regular]], BULLET, WIDTH - BULLET_TEXT_INDENT));
    const needed = title.height + bullets.reduce((sum, bullet) => sum + 3 + bullet.height, 0);
    // Never split an item across pages.
    if (y + needed > PAGE.height - MARGIN && y > (pdf.getPageCount() === 1 ? top : MARGIN)) newPage();
    draw(title, MARGIN);
    for (const bullet of bullets) {
      y += 3;
      page.drawText('\u2022', { x: MARGIN + BULLET_INDENT, y: PAGE.height - y - BULLET * ASCENT, size: BULLET, font: regular });
      draw(bullet, MARGIN + BULLET_TEXT_INDENT);
    }
    y += ENTRY_GAP;
  }
  return Buffer.from(await pdf.save());
}

module.exports = { checklistPdf };
