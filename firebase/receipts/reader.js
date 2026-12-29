// Reads one receipt with Claude in three steps: read it, look for anything paid for twice, then
// check each of those against the receipt. Kept free of Firebase so it can be tested on its own.

const { ReceiptError } = require('./errors');
const { MODEL, EFFORT, STEP_SCHEMA, extractPrompt, reviewPrompt, verifyPrompt } = require('./prompts');

// US dollars per million tokens for MODEL, for the cost in the logs only.
const PRICE = { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 };

function costOf(usage) {
  return ((usage.input_tokens ?? 0) * PRICE.input
    + (usage.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite
    + (usage.cache_read_input_tokens ?? 0) * PRICE.cacheRead
    + (usage.output_tokens ?? 0) * PRICE.output) / 1e6;
}

/** One request about the pages. The pages come first, so later steps reuse them from the cache. */
async function ask(client, pages, prompt) {
  const images = pages.map((data) => ({
    type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') },
  }));
  images[images.length - 1].cache_control = { type: 'ephemeral' };
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema: STEP_SCHEMA } },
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

/** The receipt in the app's field names. */
function toResult(receipt) {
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
  };
}

/**
 * @param {object} client  an Anthropic client
 * @param {Buffer[]} pages  the receipt's pages as JPEGs, in order
 * @param {(error: Error) => void} onCheckError  told when only the double-charge check failed
 * @returns {{ result: object, flags: object[], flagsChecked: boolean, cost: number }}
 */
async function readReceipt(client, pages, onCheckError = () => {}) {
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
    onCheckError(error);
  }
  return { result: toResult(receipt), flags: toFlags(receipt, candidates, checks), flagsChecked, cost };
}

module.exports = { ReceiptError, readReceipt, exactRepeats, mergeCandidates, toFlags, toResult };
