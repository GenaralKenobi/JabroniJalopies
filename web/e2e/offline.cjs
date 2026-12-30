// Checks the website with no signal: it opens, shows trucks never opened on that phone, keeps
// changes, photos and half-typed forms after being closed, deletes and restores a truck, and sends everything afterwards.
// Needs the emulators with the demo data, and the website built into dist-emulator with
// VITE_EMULATOR=1. It serves the website itself, so it can switch it off.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const DIST = path.join(__dirname, '../dist-emulator');
const OUT = path.join(__dirname, 'shots');
const PHOTO = path.join(__dirname, 'photo.jpg');
const STUCK = /:(9099|8080|9199)\/|sw\.js\?check/;
const PORT = 5174;
const BASE = `http://127.0.0.1:${PORT}`;
const FIRESTORE = 'http://127.0.0.1:8080/v1/projects/demo-maintenance/databases/(default)/documents/fleets/demo-fleet';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
fs.mkdirSync(OUT, { recursive: true });

/** Serves the build like Firebase Hosting does (unknown addresses get the home page). `updated` is a newer version. */
let updated = false;
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, BASE);
  let file = path.join(DIST, pathname);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  let body = fs.readFileSync(file);
  if (updated && file.endsWith('index.html')) body = body.toString().replace('<html', '<html data-updated="1"');
  if (updated && file.endsWith('sw.js')) body = body.toString().replace(/VERSION = '/, "VERSION = 'new-");
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(body);
});
const listen = () => new Promise((resolve) => { server.listen(PORT, '127.0.0.1', resolve); });
const shutDown = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });

let step = 'start';
const assert = (ok, message) => { if (!ok) throw new Error(message); };
async function until(what, check, seconds = 30) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await check()) return;
    await new Promise((r) => { setTimeout(r, 500); });
  }
  throw new Error(`Timed out: ${what}`);
}
async function serverDefect(title) {
  const res = await fetch(`${FIRESTORE}/vehicles/van-7/defects?pageSize=100`, { headers: { Authorization: 'Bearer owner' } });
  return ((await res.json()).documents ?? []).find((d) => d.fields.title.stringValue === title);
}
const photoStatus = (defect) => Object.values(defect?.fields.photos?.mapValue?.fields ?? {})[0]?.mapValue.fields.status.stringValue;
const photoShows = (page) => page.waitForFunction(() => {
  const img = document.querySelector('.photos img');
  return img && img.complete && img.naturalWidth > 0;
}, undefined, { timeout: 10_000 });

(async () => {
  await listen();
  const browser = await chromium.launch();
  let page;
  const dialogs = [];

  async function phone() {
    const context = await browser.newContext({ ...devices['iPhone 15'] });
    await openWebsite(context);
    await page.getByLabel('Email').fill('mia.manager@demo.test');
    await page.getByRole('textbox', { name: 'Password' }).fill('demo-password');
    await page.locator('form button[type=submit]').click();
    await page.getByText('Van 12').first().waitFor();
    return context;
  }
  async function openWebsite(context, where = '/', homeScreen = false) {
    page = await context.newPage();
    // How an iPhone says the website was opened from the Home Screen.
    if (homeScreen) await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
    page.on('pageerror', (e) => { throw e; });
    await page.goto(BASE + where);
  }
  /** Sign-ins last an hour before they need renewing. */
  const makeSignInOld = () => page.evaluate(() => new Promise((resolve) => {
    const request = indexedDB.open('firebaseLocalStorageDb');
    request.onsuccess = () => {
      const tx = request.result.transaction('firebaseLocalStorage', 'readwrite');
      const store = tx.objectStore('firebaseLocalStorage');
      store.getAll().onsuccess = (e) => e.target.result.forEach((row) => {
        if (row.value?.stsTokenManager) { row.value.stsTokenManager.expirationTime = 1; store.put(row); }
      });
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  }));
  async function reportProblem(title) {
    await page.getByText('Van 7').first().click();
    await page.getByText('Report a Problem').click();
    await page.getByLabel('Problem').fill(title);
    await page.locator('input[type=file]').setInputFiles(PHOTO);
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Report Problem' }).click();
    await page.getByText(title).first().waitFor();
  }

  try {
    step = 'one phone reports a problem with a photo';
    const first = await phone();
    await page.goto(BASE + '/settings');
    const photos = page.getByRole('checkbox', { name: 'Defect Photos' });
    if (!(await photos.isChecked())) await photos.check();
    await page.goto(BASE + '/');
    await reportProblem('Cracked mirror');
    await until('the photo uploads', async () => photoStatus(await serverDefect('Cracked mirror')) === 'uploaded');
    await first.close();

    step = 'another phone saves everything ahead of time';
    const context = await phone();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.waitForFunction(() => localStorage.getItem('offlineCopy.demo-fleet.van-12') && localStorage.getItem('offlineCopy.demo-fleet.van-7'));
    await until('the photo is saved', () => page.evaluate(async () => {
      // Opening it before the website does would create it empty.
      if (!(await indexedDB.databases()).some((d) => d.name === 'jalopies-saved-photos')) return false;
      return new Promise((resolve) => {
        const request = indexedDB.open('jalopies-saved-photos');
        request.onsuccess = () => {
          const db = request.result;
          const count = db.transaction('photos').objectStore('photos').count();
          count.onsuccess = () => { db.close(); resolve(count.result > 0); };
        };
      });
    }));

    step = 'opens quickly when the signal is stuck';
    await makeSignInOld();
    await page.close();

    // Bars but no working internet, or an iPhone in Airplane Mode that says it's online: requests
    // get no answer at all.
    await context.route(STUCK, () => {});
    await openWebsite(context);
    await page.getByText('Van 12').first().waitFor({ timeout: 8_000 });
    assert(await page.evaluate(() => navigator.onLine), 'the browser should think it is online');
    await page.getByText("You're offline").first().waitFor({ timeout: 10_000 });
    await context.unroute(STUCK);
    await page.getByText("You're offline").first().waitFor({ state: 'hidden', timeout: 25_000 });
    await makeSignInOld();
    await page.close();

    step = 'opens with no signal, hours later';
    await context.setOffline(true);
    await shutDown();
    await openWebsite(context);
    await page.getByText('Van 12').first().waitFor({ timeout: 10_000 });
    await page.getByText("You're offline").first().waitFor();
    await page.screenshot({ path: `${OUT}/offline-open.png` });

    step = 'shows a truck never opened on this phone';
    await page.getByText('Van 12').first().click();
    await page.getByText("What's on the Truck").click();
    await page.getByText('Fire extinguisher').first().waitFor({ timeout: 10_000 });
    await page.screenshot({ path: `${OUT}/offline-contents.png` });
    await page.goBack();
    // The group remembers whether it was open.
    const history = page.getByRole('button', { name: /History, Costs & Details/ });
    if ((await history.getAttribute('aria-expanded')) === 'false') await history.click();
    await page.getByText('All Checklists').click();
    await page.locator('a[href*="/inspections/"]').first().click();
    await page.getByText('Results').waitFor();

    step = 'shows a saved photo';
    await page.goto(BASE + '/v/van-7');
    await page.getByText('Cracked mirror').first().click();
    await photoShows(page);
    await page.screenshot({ path: `${OUT}/offline-photo.png` });

    step = 'deletes a truck and restores it';
    await page.goto(BASE + '/v/van-7');
    await page.getByText('Delete Vehicle').click();
    await page.getByText('Van 7 moved to Recently Deleted').waitFor();
    await page.locator('a[href="/v/van-12"]').first().waitFor();
    await page.locator('a[href="/v/van-7"]').waitFor({ state: 'detached' });
    await page.waitForTimeout(500);
    await page.goto(BASE + '/settings/deleted');
    await page.getByRole('button', { name: 'Restore Van 7' }).click();
    await page.getByRole('button', { name: 'Restore Van 7' }).waitFor({ state: 'detached' });
    await page.waitForTimeout(500);
    await page.goto(BASE + '/');
    await page.getByText('Van 7').first().waitFor();

    step = 'keeps a problem and its photo after the website is closed';
    await reportProblem('Flat spare');
    await page.waitForTimeout(500);
    await page.close();
    await openWebsite(context, '/v/van-7');
    await page.getByText('Flat spare').first().click();
    await photoShows(page);
    assert(!(await serverDefect('Flat spare')), 'The problem reached the server while offline.');
    await page.close();

    step = 'reports a Quick Defect with no signal';
    await openWebsite(context);
    await page.getByRole('link', { name: 'Quick Defect' }).click();
    await page.getByLabel('Problem').fill('Horn dead');
    await page.getByLabel('Truck').selectOption({ label: 'Van 7' });
    // Closed half way: the note and the truck come back
    await page.waitForTimeout(500);
    await page.close();
    await openWebsite(context, '/', true);
    await until('the quick defect is filled in', async () => await page.getByLabel('Problem').inputValue() === 'Horn dead');
    assert((await page.getByLabel('Truck').locator('option:checked').innerText()) === 'Van 7', 'The truck was lost.');
    await page.getByRole('button', { name: 'Report Problem' }).click();
    await page.getByText('Reported on Van 7: Horn dead').waitFor();
    await page.waitForTimeout(500);
    assert(!(await serverDefect('Horn dead')), 'The quick defect reached the server while offline.');
    await page.close();

    step = 'reopens on a half-typed problem, with its photo';
    await openWebsite(context, '/v/van-7/report');
    await page.getByLabel('Problem').fill('Loose bumper');
    await page.getByLabel('Details').fill('Left side');
    await page.getByRole('radio').nth(1).check();
    await page.locator('input[type=file]').setInputFiles(PHOTO);
    await photoShows(page);
    await page.waitForTimeout(500);
    await page.close();
    await openWebsite(context, '/', true);
    await until('the form is filled in', async () => await page.getByLabel('Problem').inputValue() === 'Loose bumper');
    assert(await page.getByLabel('Details').inputValue() === 'Left side', 'The details were lost.');
    assert(await page.getByRole('radio').nth(1).isChecked(), 'The urgency was lost.');
    await photoShows(page);
    await page.screenshot({ path: `${OUT}/offline-half-typed.png` });

    step = 'sends the half-typed problem once, and forgets it';
    await page.getByRole('button', { name: 'Report Problem' }).click();
    await page.getByText('Van 12').first().waitFor();
    const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('form:')));
    assert(!(await kept()).length, 'The sent problem is still kept as half-typed.');
    await page.goto(BASE + '/v/van-7');
    await page.getByText('Loose bumper').first().waitFor();

    step = 'keeps a half-typed service entry through a reload';
    await page.getByText('Log a Service').click();
    await page.getByPlaceholder('Notes (optional)').fill('New filter');
    await page.locator('input[type=date]').fill('2026-01-15');
    await page.reload();
    await until('the service entry is filled in', async () => await page.getByPlaceholder('Notes (optional)').inputValue() === 'New filter');
    assert(await page.locator('input[type=date]').inputValue() === '2026-01-15', 'The date was lost.');

    step = 'going back discards a half-typed service entry';
    await page.goBack();
    await page.getByText('Log a Service').click();
    await page.getByPlaceholder('Notes (optional)').waitFor();
    assert(await page.getByPlaceholder('Notes (optional)').inputValue() === '', 'The discarded entry came back.');
    assert(!(await kept()).length, 'The discarded entry is still kept.');
    await page.close();

    step = 'sends everything when opened with signal';
    await listen();
    await context.setOffline(false);
    await openWebsite(context);
    await until('the problem and photo arrive', async () => photoStatus(await serverDefect('Flat spare')) === 'uploaded');
    await until('the quick defect arrives', async () => !!(await serverDefect('Horn dead')));
    await until('the half-typed problem and its photo arrive', async () => photoStatus(await serverDefect('Loose bumper')) === 'uploaded');
    await page.getByText(/^Sending /).waitFor({ state: 'detached' });

    step = 'updates itself';
    updated = true;
    const isNew = () => page.evaluate(() => document.documentElement.dataset.updated === '1');
    await until('the new version downloads', () => page.evaluate(() => navigator.serviceWorker.getRegistration()
      .then(async (r) => { await r.update(); return !!r.waiting; })));
    // The browser decides exactly when to switch, so it can take more than one opening.
    await until('the new version', async () => {
      await page.close();
      await new Promise((r) => { setTimeout(r, 1000); });
      await openWebsite(context);
      await page.getByText('Van 12').first().waitFor();
      return isNew();
    });

    step = 'wipes the saved copy of someone removed from the fleet';
    const admin = { headers: { Authorization: 'Bearer owner' } };
    const members = (await (await fetch(`${FIRESTORE}/members`, admin)).json()).documents;
    const mia = members.find((m) => m.fields.displayName.stringValue.startsWith('Mia'));
    await fetch(`http://127.0.0.1:8080/v1/${mia.name}`, { ...admin, method: 'DELETE' });
    await page.getByText('You no longer have access to that fleet.').waitFor();
    await until('the saved copy is gone', () => page.evaluate(async () => {
      if (localStorage.getItem('offlineCopy.demo-fleet.van-12')) return false;
      return new Promise((resolve) => {
        const request = indexedDB.open('jalopies-saved-photos');
        request.onsuccess = () => {
          const db = request.result;
          const count = db.transaction('photos').objectStore('photos').count();
          count.onsuccess = () => { db.close(); resolve(count.result === 0); };
        };
      });
    }).catch(() => false));
    await page.screenshot({ path: `${OUT}/offline-removed.png` });

    await browser.close();
    server.close();
    console.log('OFFLINE OK');
  } catch (e) {
    await page?.screenshot({ path: `${OUT}/offline-ERROR.png`, fullPage: true }).catch(() => undefined);
    console.error(`FAILED at: ${step}\n${e.message.split('\n').slice(0, 6).join('\n')}`);
    process.exit(1);
  }
})();
