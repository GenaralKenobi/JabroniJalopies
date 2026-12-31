// Reads one receipt with Claude: read it, look for anything paid for twice, check each of those
// against the receipt, and meanwhile sort its lines into jobs. Kept free of Firebase so it can be tested on its own.

const { ReceiptError } = require('./errors');
const { MODEL, EFFORT, STEP_SCHEMA, JOBS_SCHEMA, extractPrompt, jobsPrompt, reviewPrompt, verifyPrompt } = require('./prompts');

// US dollars per million tokens for MODEL, for the cost in the logs only.
const PRICE = { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 };

function costOf(usage) {
  return ((usage.input_tokens ?? 0) * PRICE.input
    + (usage.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite
    + (usage.cache_read_input_tokens ?? 0) * PRICE.cacheRead
    + (usage.output_tokens ?? 0) * PRICE.output) / 1e6;
}

/** One request about the pages. The pages come first, so later steps reuse them from the cache. */
async function ask(client, pages, prompt, schema = STEP_SCHEMA) {
  const images = pages.map((data) => ({
    type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') },
  }));
  images[images.length - 1].cache_control = { type: 'ephemeral' };
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content: [...images, { type: 'text', text: prompt }] }],
  });
  if (response.stop_reason === 'max_tokens') throw new ReceiptError('This receipt is too long to read in one go. Try scanning it in two parts.');
  if (response.stop_reason !== 'end_turn') throw new ReceiptError("This receipt couldn't be read. Check that the pages are clear, then try again.");
  const text = response.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
  return { answer: JSON.parse(text), cost: costOf(response.usage) };
}

const normalize = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Lines that repeat exactly (same description, part number and price), found without Claude. */
function exactRepeats(receipt) {
  const groups = new Map();
  (receipt.line_items ?? []).forEach((item, index) => {
    if (!(item.amount > 0) || !normalize(item.description)) return;
    const key = [normalize(item.description), normalize(item.part_number), item.amount.toFixed(2)].join('|');
    groups.set(key, [...(groups.get(key) ?? []), index]);
  });
  return [...groups.values()].filter((lines) => lines.length > 1).map((lines) => {
    const { description, amount } = receipt.line_items[lines[0]];
    return {
      lines,
      amounts: lines.map(() => amount),
      what: `"${description}" is on the receipt ${lines.length} times at the same price`,
      evidence: description,
    };
  });
}

/** Claude's list, plus any exact repeats it didn't mention. */
function mergeCandidates(found, repeats) {
  const missed = repeats.filter((r) => !found.some((c) => r.lines.every((line) => c.lines.includes(line))));
  return [...found, ...missed];
}

/** Every candidate with its verdict. Nothing is dropped: the manager sees the "probably fine" ones too. */
function toFlags(receipt, candidates, checks) {
  const items = receipt.line_items ?? [];
  const flags = candidates.map((candidate, index) => {
    const check = checks.find((c) => c.candidate === index);
    const lines = [...new Set(candidate.lines)].filter((line) => line >= 0 && line < items.length);
    const amounts = lines.map((line) => items[line].amount).filter((amount) => amount != null);
    return {
      what: candidate.what,
      lines,
      amounts: amounts.length ? amounts : candidate.amounts,
      // Anything not cleared by the check stays worth asking about.
      verdict: check?.verdict === 'explained' ? 'probablyFine' : 'worthAsking',
      reason: check?.reason ?? '',
      evidence: check?.evidence || candidate.evidence,
    };
  });
  return flags.sort((a, b) => Number(a.verdict === 'probablyFine') - Number(b.verdict === 'probablyFine'));
}

/**
 * The jobs in the app's field names, made safe to add up: every line is in at most one job, and no
 * charged part or labor is left out. Lines in no job (fees, discounts) are for the whole visit.
 */
function toJobs(receipt, answered) {
  const items = receipt.line_items ?? [];
  const performed = new Set(receipt.services_performed ?? []);
  const free = new Set(items.keys());
  const jobs = [];
  for (const job of answered) {
    const lines = [...new Set(job.lines)].filter((line) => free.delete(line)).sort((a, b) => a - b);
    const services = [...new Set(job.services)].filter((service) => performed.delete(service));
    const title = String(job.title ?? '').trim();
    if (lines.length || services.length) jobs.push({ title, services, lines });
  }
  const missed = [...free].filter((line) => ['part', 'labor'].includes(items[line].category));
  const main = missed.filter((line) => items[line].category === 'labor')[0] ?? missed[0];
  if (missed.length) jobs.push({ title: String(items[main].description ?? '').trim() || 'Other work', services: [], lines: missed });
  // A service found on the receipt still gets into the history, and resets its reminder.
  for (const service of performed) jobs.push({ title: '', services: [service], lines: [] });
  return jobs;
}

/** The receipt in the app's field names. `jobs` is null if sorting the lines didn't finish. */
function toResult(receipt, jobs = null) {
  return {
    shopName: receipt.shop_name,
    invoiceNumber: receipt.invoice_number,
    date: receipt.date,
    odometer: receipt.odometer,
    vehicle: receipt.vehicle,
    lineItems: (receipt.line_items ?? []).map((item) => ({
      description: item.description,
      category: item.category,
      partNumber: item.part_number,
      quantity: item.quantity,
      unitPrice: item.unit_price,
      amount: item.amount,
    })),
    subtotal: receipt.subtotal,
    tax: receipt.tax,
    total: receipt.total,
    services: [...new Set(receipt.services_performed ?? [])],
    jobs,
  };
}

/**
 * @param {object} client  an Anthropic client
 * @param {Buffer[]} pages  the receipt's pages as JPEGs, in order
 * @param {(error: Error, step: string) => void} onStepError  told when only a later step failed
 * @returns {{ result: object, flags: object[], flagsChecked: boolean, cost: number }}
 */
async function readReceipt(client, pages, onStepError = () => {}) {
  const first = await ask(client, pages, extractPrompt());
  const receipt = first.answer.receipt;
  let cost = first.cost;
  if (!receipt || (!receipt.line_items.length && receipt.total == null)) {
    throw new ReceiptError("This doesn't look like a service receipt, or it's too blurry to read.");
  }

  // The receipt itself is already useful, so a failed check is reported rather than losing it.
  let candidates = exactRepeats(receipt);
  let checks = [];
  let flagsChecked = true;
  const sorting = receipt.line_items.length
    ? ask(client, pages, jobsPrompt(receipt), JOBS_SCHEMA).then(({ answer, cost: spent }) => {
      cost += spent;
      return toJobs(receipt, answer.jobs);
    }).catch((error) => { onStepError(error, 'jobs'); return null; })
    : Promise.resolve(null);
  try {
    const review = await ask(client, pages, reviewPrompt(receipt));
    cost += review.cost;
    candidates = mergeCandidates(review.answer.candidates, candidates);
    if (candidates.length) {
      const verify = await ask(client, pages, verifyPrompt(receipt, candidates));
      cost += verify.cost;
      checks = verify.answer.checks;
    }
  } catch (error) {
    flagsChecked = false;
    onStepError(error, 'double charges');
  }
  const jobs = await sorting;
  return { result: toResult(receipt, jobs), flags: toFlags(receipt, candidates, checks), flagsChecked, cost };
}

module.exports = { ReceiptError, readReceipt, exactRepeats, mergeCandidates, toFlags, toJobs, toResult };
