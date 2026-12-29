// A small Dropbox client: just what the nightly copy needs.
// The connection is made with PKCE, so there is no app secret; the refresh token and app key are enough.

const API = 'https://api.dropboxapi.com';
const CONTENT = 'https://content.dropboxapi.com';
const MAX_UPLOAD = 150_000_000; // Dropbox's limit for a single upload
const TIMEOUT_MS = 60_000;

/** A problem worth showing to the manager as it is. */
class DropboxError extends Error {}

/** Header values must be plain ASCII, so other characters are written as \uXXXX. */
const headerJson = (value) => JSON.stringify(value)
  .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tries again (up to 4 times) when Dropbox is busy or the network drops. */
async function send(url, options) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      if (attempt === 4) throw new DropboxError("Couldn't reach Dropbox.", { cause: error });
      await wait(1000 * attempt);
      continue;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      const seconds = Number(response.headers.get('retry-after')) || attempt;
      await response.body?.cancel();
      await wait(Math.min(seconds, 30) * 1000);
      continue;
    }
    return response;
  }
}

async function fail(response, doing) {
  const text = await response.text();
  let summary = '';
  try { summary = JSON.parse(text).error_summary ?? ''; } catch { /* not JSON */ }
  if (summary.includes('insufficient_space')) throw new DropboxError('Your Dropbox is full. Free up space, then tap Copy Now.');
  if (response.status === 401) throw new DropboxError('Dropbox refused the connection. Disconnect, then connect it again.');
  throw new DropboxError(`Dropbox refused ${doing} (${response.status}${summary ? `: ${summary.slice(0, 80)}` : ''}).`);
}

async function connect({ refreshToken, appKey }) {
  const response = await send(`${API}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey }),
  });
  if (response.status === 400 || response.status === 401) {
    await response.body?.cancel();
    throw new DropboxError('Dropbox was disconnected. Disconnect here, then connect it again.');
  }
  if (!response.ok) await fail(response, 'the connection');
  const { access_token: token } = await response.json();
  const authorization = `Bearer ${token}`;

  const call = (path, body) => send(`${API}/2/${path}`, {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  return {
    /** Every file under a folder, as paths. Empty if the folder doesn't exist yet. */
    async list(folder) {
      const files = [];
      let response = await call('files/list_folder', { path: folder, recursive: true, limit: 2000 });
      for (;;) {
        if (response.status === 409) {
          const text = await response.clone().text();
          if (text.includes('not_found')) return [];
        }
        if (!response.ok) await fail(response, 'listing files');
        const page = await response.json();
        for (const entry of page.entries) if (entry['.tag'] === 'file') files.push(entry.path_display);
        if (!page.has_more) return files;
        response = await call('files/list_folder/continue', { cursor: page.cursor });
      }
    },
    /** Saves a file, replacing the one that's there. Dropbox makes any folders needed. */
    async upload(path, content) {
      const body = typeof content === 'string' ? Buffer.from(content) : content;
      const size = body.size ?? body.length;
      if (size > MAX_UPLOAD) throw new DropboxError(`${path.split('/').pop()} is too big to send to Dropbox.`);
      const response = await send(`${CONTENT}/2/files/upload`, {
        method: 'POST',
        headers: {
          Authorization: authorization, 'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': headerJson({ path, mode: 'overwrite', mute: true }),
        },
        body,
      });
      if (!response.ok) await fail(response, 'a file');
      await response.body?.cancel();
    },
    /** Renames a file. False if it isn't there any more, or the new name is taken. */
    async move(from, to) {
      const response = await call('files/move_v2', { from_path: from, to_path: to });
      if (response.status === 409) { await response.body?.cancel(); return false; }
      if (!response.ok) await fail(response, 'renaming a file');
      await response.body?.cancel();
      return true;
    },
    /** Ends the connection on Dropbox's side too. */
    async revoke() {
      const response = await send(`${API}/2/auth/token/revoke`, { method: 'POST', headers: { Authorization: authorization } });
      await response.body?.cancel();
    },
  };
}

module.exports = { connect, DropboxError, headerJson };
