// A checklist as a PDF to print. The nightly Dropbox copy (dropboxCopy.js) puts one per checklist
// in {Fleet}/Checklists/. The layout is the app's Print Checklist, number for number
// (PrintDocument.swift): if that changes, change this too, and compare it with the PDF the app makes
// (the "Print sample" workflow puts it in its log).

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const fontkit = require('@pdf-lib/fontkit');
const { PDFDocument, rgb, setCharacterSpacing } = require('pdf-lib');
const { printChecklist } = require('./generated/fleetCopy');

const PAGE = { width: 612, height: 792 }; // US Letter, in points
const MARGIN = 54;
const WIDTH = PAGE.width - MARGIN * 2;
const TITLE = 30;
const ENTRY = 14;
const BULLET = 12;
const FOOTER = 9;
const DOT = 8; // Inter's bullet is bigger than the iPhone's
const ENTRY_GAP = 36;
const BULLET_INDENT = 18;
const BULLET_TEXT_INDENT = 32;
// The iPhone's system font: how tall a line is, and how far its baseline is from the top.
const LINE = 1.193;
const ASCENT = 0.952;

// Inter, the closest free font to the iPhone's, which Apple doesn't allow on a server.
// Cut down to Latin, Greek and Cyrillic letters and symbols (fonts/OFL.txt is its license).
const FONTS = ['Regular', 'Bold'].map((weight) => readFileSync(join(__dirname, 'fonts', `Inter-${weight}.ttf`)));

/** The font doesn't have every character. Swap what they can't show instead of failing. */
function printable(font, text) {
  const known = new Set(font.getCharacterSet());
  const swaps = { '\u2264': '<=', '\u2265': '>=', '\u2033': '"', '\u2032': "'", '\u2192': '->' };
  return [...String(text ?? '').replace(/\s+/g, ' ').trim()].map((c) => {
    if (known.has(c.codePointAt(0))) return c;
    const plain = swaps[c] ?? c.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    return [...plain].every((p) => known.has(p.codePointAt(0))) ? plain : '';
  }).join('');
}

// Extra space per letter, so lines are as long as they are in the iPhone's font (measured from a PDF
// the app made: the "Print sample" workflow).
const SPACING = { [TITLE]: -0.79, [ENTRY]: 0.05, [BULLET]: -0.04, [FOOTER]: 0.17, [DOT]: 0 };
const widthOf = (font, text, size) => font.widthOfTextAtSize(text, size) + text.length * SPACING[size];

/** Splits runs of [text, font] into lines of { text, font, x } that fit, breaking very long words. */
function layOut(runs, size, width) {
  const lines = [[]];
  let x = 0;
  const newLine = () => { lines.push([]); x = 0; };
  runs.forEach(([text, font], r) => {
    printable(font, text).split(' ').filter(Boolean).forEach((word, w) => {
      const gap = x ? widthOf(font, r && !w ? '   ' : ' ', size) : 0;
      if (x && x + gap + widthOf(font, word, size) > width) newLine();
      else x += gap;
      while (widthOf(font, word, size) > width) {
        let fits = word.length - 1;
        while (fits > 1 && widthOf(font, word.slice(0, fits), size) > width) fits--;
        lines.at(-1).push({ text: word.slice(0, fits), font, x });
        word = word.slice(fits);
        newLine();
      }
      const before = lines.at(-1).at(-1);
      if (w && before) before.text += ` ${word}`; // drawn together, so the spacing is even
      else lines.at(-1).push({ text: word, font, x });
      x += widthOf(font, word, size);
    });
  });
  return { lines, size, height: Math.ceil(lines.length * size * LINE) };
}

async function checklistPdf(checklist) {
  const doc = printChecklist({ name: checklist.name ?? '', items: (checklist.items ?? []).map((i) => ({ ...i, title: i.title ?? '', readingLabel: i.readingLabel ?? '' })) });
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [regular, bold] = await Promise.all(FONTS.map((font) => pdf.embedFont(font, { subset: true })));
  pdf.setTitle(doc.title);

  let page;
  let y; // down from the top of the page, as in the app
  const newPage = () => {
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = MARGIN;
    write(printable(regular, `${doc.title} \u00b7 Page ${pdf.getPageCount()}`),
      MARGIN, MARGIN / 2 + 6 - FOOTER * ASCENT, FOOTER, regular, rgb(0.5, 0.5, 0.5));
  };
  const write = (text, x, at, size, font, color) => {
    page.pushOperators(setCharacterSpacing(SPACING[size]));
    page.drawText(text, { x, y: at, size, font, color });
  };
  /** A line under the text that stops around letters that hang below it, as on the iPhone. */
  const underline = ({ text, font }, x, at, size) => {
    const line = (from, to) => { if (to > from) page.drawLine({ start: { x: from, y: at }, end: { x: to, y: at }, thickness: size * 0.095 }); };
    let from = x;
    for (let i = 0; i < text.length; i++) {
      if (!'gjpqyQ,;()[]{}|'.includes(text[i])) continue;
      line(from, x + widthOf(font, text.slice(0, i), size));
      from = x + widthOf(font, text.slice(0, i + 1), size);
    }
    line(from, x + widthOf(font, text, size));
  };
  const draw = ({ lines, size, height }, x, underlined = false) => {
    lines.forEach((words, i) => {
      const baseline = PAGE.height - y - i * size * LINE - size * ASCENT;
      for (const word of words) write(word.text, x + word.x, baseline, size, word.font);
      if (underlined) for (const word of words) underline(word, x + word.x, baseline - size * 0.145, size);
    });
    y += height;
  };

  newPage();
  draw(layOut([[doc.title, bold]], TITLE, WIDTH), MARGIN, true);
  y += 24;
  const top = y;

  for (const entry of doc.sections.flatMap((section) => section.entries)) {
    // One more underscore, because Inter's are narrower than the iPhone's.
    const title = layOut([[entry.title, bold], ...(entry.suffix ?? '').replace('________', '_________').split('   ').map((part) => [part, regular])], ENTRY, WIDTH);
    const bullets = entry.bullets.map((bullet) => layOut([[bullet, regular]], BULLET, WIDTH - BULLET_TEXT_INDENT));
    const needed = title.height + bullets.reduce((sum, bullet) => sum + 3 + bullet.height, 0);
    // Never split an item across pages.
    if (y + needed > PAGE.height - MARGIN && y > (pdf.getPageCount() === 1 ? top : MARGIN)) newPage();
    draw(title, MARGIN);
    for (const bullet of bullets) {
      y += 3;
      write('\u2022', MARGIN + BULLET_INDENT + 1.1, PAGE.height - y - BULLET * ASCENT + 1.3, DOT, regular);
      draw(bullet, MARGIN + BULLET_TEXT_INDENT);
    }
    y += ENTRY_GAP;
  }
  return Buffer.from(await pdf.save());
}

module.exports = { checklistPdf };
