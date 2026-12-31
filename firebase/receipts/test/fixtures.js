// Made-up receipts and a stand-in for Claude. Never put real receipts here: the repository is public.

const line = (description, amount, part = null, category = 'part') =>
  ({ description, category, part_number: part, quantity: 1, unit_price: amount, amount });

const receipt = (changes = {}) => ({
  shop_name: 'Main Street Truck & Auto', invoice_number: 'A-100', date: '2026-12-01', odometer: 118000, vehicle: '2019 Ram 3500',
  line_items: [line('Oil change', 80, null, 'labor'), line('Oil filter', 40, 'F1'),
    line('Diagnose outlet', 199.99, null, 'labor'), line('Diagnose outlet', 199.99, null, 'labor')],
  subtotal: 519.98, tax: 0.02, total: 520, services_performed: ['oilChange'], ...changes,
});

/**
 * Answers each request with the next of `answers`: a partial answer, an Error to throw, or { stop }.
 * Sorting into jobs runs alongside the others, so it's kept apart: set `jobs` to its answer or an Error.
 */
function fakeClient(...answers) {
  const calls = [];
  const client = { calls, jobCalls: [], jobs: [], beta: { messages: { create } } };
  async function create(params) {
    if (params.output_config.format.schema.properties.jobs) {
      client.jobCalls.push(structuredClone(params));
      if (client.jobs instanceof Error) throw client.jobs;
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ jobs: client.jobs }) }], usage: {} };
    }
    calls.push(structuredClone(params));
    const answer = answers[calls.length - 1];
    if (!answer) throw new Error('Unexpected request');
    if (answer instanceof Error) throw answer;
    const { stop = 'end_turn', ...rest } = answer;
    return {
      stop_reason: stop,
      content: [{ type: 'text', text: JSON.stringify({ receipt: null, candidates: [], checks: [], ...rest }) }],
      usage: { input_tokens: 1000, output_tokens: 1000 },
    };
  }
  return client;
}

/** A tiny PDF whose page number `n` (from 1) has a black square n points from the left. */
function makePdf(count, extra = '') {
  const objects = [`<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] >>`];
  for (let n = 1; n <= count; n++) {
    const drawing = `0 g ${n * 100} 700 50 50 re f`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${extra} /Contents ${2 + n * 2} 0 R >>`);
    objects.push(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`);
  }
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = text.length; text += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${text}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
}

const pages = [Buffer.from('page one'), Buffer.from('page two')];

module.exports = { line, receipt, fakeClient, makePdf, pages };
