const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, headerJson } = require('../dropbox');

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
/** Replaces fetch: each call is answered by the next reply. */
function replies(t, ...list) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ url: String(url), ...options }); return list.shift(); });
  return calls;
}

test('names with accents and dashes are escaped for the header', () => {
  assert.equal(headerJson({ path: '/Café — 1' }), '{"path":"/Caf\\u00e9 \\u2014 1"}');
});

test('a disconnected Dropbox gives a clear message', async (t) => {
  replies(t, json({ error: 'invalid_grant' }, 400));
  await assert.rejects(connect({ refreshToken: 'r', appKey: 'k' }), /Dropbox was disconnected/);
});

test('waits and tries again when Dropbox is busy, and lists every page', async (t) => {
  const calls = replies(t, json({ access_token: 'a' }), json({}, 429, { 'retry-after': '0.01' }),
    json({ entries: [{ '.tag': 'file', path_display: '/F/1.jpg' }, { '.tag': 'folder', path_display: '/F' }], has_more: true, cursor: 'c' }),
    json({ entries: [{ '.tag': 'file', path_display: '/F/2.jpg' }], has_more: false }));
  const client = await connect({ refreshToken: 'r', appKey: 'k' });
  assert.deepEqual(await client.list('/F'), ['/F/1.jpg', '/F/2.jpg']);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].headers.Authorization, 'Bearer a');
});

test('a folder that is not there yet is empty', async (t) => {
  replies(t, json({ access_token: 'a' }), json({ error_summary: 'path/not_found/..' }, 409));
  assert.deepEqual(await (await connect({ refreshToken: 'r', appKey: 'k' })).list('/F'), []);
});

test('a full Dropbox gives a clear message', async (t) => {
  replies(t, json({ access_token: 'a' }), json({ error_summary: 'path/insufficient_space/..' }, 409));
  await assert.rejects((await connect({ refreshToken: 'r', appKey: 'k' })).upload('/F/a.csv', 'x'), /Dropbox is full/);
});
