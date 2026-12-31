const test = require('node:test');
const assert = require('node:assert/strict');
const { ReceiptError, readReceipt, exactRepeats, mergeCandidates, toJobs } = require('../reader');
const { reviewPrompt } = require('../prompts');
const { line, receipt, fakeClient, pages } = require('./fixtures');

test('reads, reviews and checks, keeping every item with its verdict', async () => {
  const client = fakeClient(
    { receipt: receipt() },
    { candidates: [
      { lines: [0, 1], amounts: [80, 40], what: 'Filter may be in the oil change', evidence: 'includes filter' },
      { lines: [2, 3], amounts: [199.99, 199.99], what: 'Same diagnosis twice', evidence: 'diag outlet' },
    ] },
    { checks: [
      { candidate: 0, verdict: 'explained', reason: 'The package price is the labor.', evidence: 'labor' },
      { candidate: 1, verdict: 'possible_double_charge', reason: 'Nothing sets them apart.', evidence: 'outlet dead' },
    ] },
  );
  const read = await readReceipt(client, pages);
  assert.equal(read.result.shopName, 'Main Street Truck & Auto');
  assert.deepEqual(read.result.services, ['oilChange']);
  assert.deepEqual(read.flags.map((f) => f.verdict), ['worthAsking', 'probablyFine']);
  assert.deepEqual(read.flags[0].amounts, [199.99, 199.99]);
  assert.equal(read.flagsChecked, true);
  assert.equal(client.calls.length, 3);
});

test('sends the same pages and format each time, so later steps use the cache', async () => {
  const client = fakeClient({ receipt: receipt() }, {}, {});
  await readReceipt(client, pages);
  const [first, second] = client.calls;
  assert.equal(first.model, 'claude-sonnet-5-5');
  assert.deepEqual(first.messages[0].content.slice(0, 2), second.messages[0].content.slice(0, 2));
  assert.deepEqual(first.output_config, second.output_config);
  assert.ok(first.messages[0].content[1].cache_control);
});

test('finds exact repeats without Claude, and still has them checked', async () => {
  const items = [line('Shop rag', 5, 'R1'), line('SHOP RAG.', 5, 'r1'), line('Shop rag', 6, 'R1'), line('Inspection', 0), line('Inspection', 0)];
  assert.deepEqual(exactRepeats({ line_items: items }).map((r) => r.lines), [[0, 1]]);
  const client = fakeClient({ receipt: receipt({ line_items: items }) }, {}, {});
  const read = await readReceipt(client, pages);
  assert.equal(client.calls.length, 3);
  assert.deepEqual(read.flags.map((f) => [f.lines, f.verdict]), [[[0, 1], 'worthAsking']]);
});

test("doesn't list an exact repeat twice when Claude already did", () => {
  const repeat = { lines: [0, 1] };
  assert.equal(mergeCandidates([{ lines: [0, 1, 4] }], [repeat]).length, 1);
  assert.equal(mergeCandidates([{ lines: [0, 4] }], [repeat]).length, 2);
});

test('skips the check when there is nothing to check', async () => {
  const client = fakeClient({ receipt: receipt({ line_items: [line('Oil change', 80)] }) }, {});
  const read = await readReceipt(client, pages);
  assert.equal(client.calls.length, 2);
  assert.deepEqual(read.flags, []);
});

test('keeps what was read when the double-charge check fails, and says so', async () => {
  const errors = [];
  const client = fakeClient({ receipt: receipt() }, new Error('overloaded'));
  const read = await readReceipt(client, pages, (e) => errors.push(e));
  assert.equal(read.flagsChecked, false);
  assert.equal(read.result.total, 520);
  // The exact repeat found in code is still shown.
  assert.deepEqual(read.flags.map((f) => f.lines), [[2, 3]]);
  assert.equal(errors.length, 1);
});

test('refuses something that is not a receipt, and unfinished answers', async () => {
  await assert.rejects(readReceipt(fakeClient({ receipt: receipt({ line_items: [], total: null }) }), pages), ReceiptError);
  await assert.rejects(readReceipt(fakeClient({ receipt: null }), pages), ReceiptError);
  for (const stop of ['max_tokens', 'refusal']) {
    await assert.rejects(readReceipt(fakeClient({ stop }), pages), ReceiptError);
  }
});

test('text on a receipt is never treated as part of the instructions template', () => {
  assert.ok(reviewPrompt({ line_items: [line('Oil {schema} {lines}', 5)] }).includes('0. Oil {schema} {lines} | part - '));
});

test('sorts the lines into jobs, without changing the other requests', async () => {
  const client = fakeClient({ receipt: receipt() }, {}, {});
  client.jobs = [{ title: 'Oil change', services: ['oilChange'], lines: [0, 1] }, { title: 'Checked a dead outlet', services: [], lines: [2, 3] }];
  const read = await readReceipt(client, pages);
  assert.deepEqual(read.result.jobs, client.jobs);
  assert.equal(client.calls.length, 3);
  assert.equal(client.jobCalls.length, 1);
  assert.match(client.jobCalls[0].messages[0].content.at(-1).text, /done on this visit: oilChange/);
});

test('every line is counted once, and no part, labor or service goes missing', () => {
  const read = receipt({ services_performed: ['oilChange', 'wipers'],
    line_items: [line('Oil change', 80, null, 'labor'), line('Belt', 30), line('Fit belt', 50, null, 'labor'), line('Supplies', 5, null, 'fee')] });
  assert.deepEqual(toJobs(read, [
    { title: ' Oil change ', services: ['oilChange', 'brakes'], lines: [0, 0, 9, -1] },
    { title: 'Again', services: ['oilChange'], lines: [0] },
  ]), [
    { title: 'Oil change', services: ['oilChange'], lines: [0] },
    { title: 'Fit belt', services: [], lines: [1, 2] },
    { title: '', services: ['wipers'], lines: [] },
  ]);
});

test('a receipt is still read when sorting it into jobs fails', async () => {
  const steps = [];
  const client = fakeClient({ receipt: receipt() }, {}, {});
  client.jobs = new Error('overloaded');
  const read = await readReceipt(client, pages, (_, step) => steps.push(step));
  assert.equal(read.result.jobs, null);
  assert.equal(read.result.total, 520);
  assert.equal(read.flagsChecked, true);
  assert.deepEqual(steps, ['jobs']);
});
