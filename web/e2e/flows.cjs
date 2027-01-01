// End-to-end check of the website against the Firebase emulators and the real security rules:
// a manager and a newly invited driver do real tasks, and the run fails if any save is rejected.
// Needs: emulators running with the demo data (firebase/scripts/seed-demo.mjs) and the website
// served at BASE, built with VITE_EMULATOR=1. Screenshots go to e2e/shots.
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const FIRESTORE = 'http://127.0.0.1:8080/v1/projects/demo-maintenance/databases/(default)/documents/fleets/demo-fleet';
const OUT = __dirname + '/shots';
require('fs').mkdirSync(OUT, { recursive: true });
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';

async function emulatorUser(email, password) {
  let r = await fetch(`${AUTH}/accounts:signUp?key=demo-key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  let body = await r.json();
  if (!r.ok) {
    r = await fetch(`${AUTH}/accounts:signInWithPassword?key=demo-key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    body = await r.json();
  }
  await fetch(`${AUTH}/accounts:update`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ localId: body.localId, emailVerified: true }) });
}

(async () => {
  const browser = await chromium.launch();
  const failures = []; global.__failures = failures;
  let step = '';
  async function session(email, password, run, device = devices['iPhone 15']) {
    const context = await browser.newContext({ ...device });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', (e) => failures.push(`[${step}] pageerror: ${e.message}`));
    page.dialogs = [];
    page.on('dialog', (d) => {
      page.dialogs.push(d.message());
      if (page.keepEditing) d.dismiss(); else d.accept();
    });
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|apis.google/.test(m.text())) failures.push(`[${step}] console: ${m.text().slice(0, 200)}`); });
    const check = async (name) => {
      step = name;
      await page.waitForTimeout(1800);
      const text = await page.locator('body').innerText();
      const m = text.match(/[^\n]*didn't work[^\n]*/);
      if (m) failures.push(`[${name}] ${m[0]}`);
      await page.screenshot({ path: `${OUT}/flow-${name}.png` });
    };
    await page.goto(BASE + '/');
    await page.getByLabel('Email').fill(email);
    await page.getByRole('textbox', { name: 'Password' }).fill(password);
    await page.locator('form button[type=submit]').click();
    await page.waitForTimeout(3000);
    try { await run(page, check); } catch (e) { await page.screenshot({ path: `${OUT}/flow-ERROR.png`, fullPage: true }); throw e; }
    await context.close();
  }

  // ---------- Manager ----------
  await session('mia.manager@demo.test', 'demo-password', async (page, check) => {
    // Checklist on Car 2 (single morning checklist? pick from list)
    await page.getByText('Car 2').first().click();
    await page.getByRole('button', { name: /Start Checklist/ }).click();
    await page.waitForTimeout(500);
    if (!page.url().includes('/checklist/')) await page.getByRole('button', { name: /Morning Checklist/ }).first().click();
    await check('checklist-open');
    // Fail the tire pressure (with a reading and description), pass everything else.
    const card = (title) => page.locator('div.pad', { has: page.locator('span.strong', { hasText: title }) }).first();
    await page.waitForSelector('.verdicts');
    // A double tap passes one item, not the one that slides up under the finger.
    const itemsLeft = () => page.locator('.verdicts').count();
    const before = await itemsLeft();
    const spot = await page.locator('.verdicts button.pass').first().boundingBox();
    for (let i = 0; i < 2; i++) { await page.touchscreen.tap(spot.x + 30, spot.y + 15); await page.waitForTimeout(150); }
    if ((await itemsLeft()) !== before - 1) failures.push(`[double-tap] ${before - (await itemsLeft())} items were answered by one double tap.`);
    await page.waitForTimeout(400);
    const pressure = card('Lowest tire pressure');
    await pressure.getByPlaceholder('Enter number').fill('20');
    await pressure.getByRole('button', { name: /Fail/ }).click();
    await pressure.getByPlaceholder('Describe the problem').fill('Rear left low');
    for (let i = 0; i < 30; i++) {
      const pass = page.locator('.verdicts button.pass:not(.on)').first();
      if (!(await pass.count())) break;
      await pass.click();
      await page.waitForTimeout(450); // quicker taps are ignored as double taps
    }
    await page.screenshot({ path: `${OUT}/flow-checklist-filled.png`, fullPage: true });
    // Undo one answer: Submit has to jump to it and say what's missing.
    if (!(await page.locator('.verdicts').count())) await page.getByText(/Checked Items \(/).click();
    // The reading is needed once a week per truck: if it's required here, submitting without it must be refused.
    if ((await page.locator('input[aria-label="Reading"]').getAttribute('placeholder')) === 'Required') {
      await page.getByRole('button', { name: /Submit Checklist/ }).click();
      if (!(await page.getByText(/Enter today's odometer reading/).count())) failures.push('[reading] Submitting without a required reading was not refused.');
    }
    await page.locator('input[aria-label="Reading"]').fill('53,010');
    await pressure.getByPlaceholder('Enter number').fill('');
    await page.getByRole('button', { name: /Submit Checklist/ }).click();
    const missing = page.locator('.needs-attention', { hasText: 'Lowest tire pressure' });
    await missing.getByText('Enter a number.').waitFor();
    await page.waitForTimeout(700);
    const box = await missing.boundingBox();
    if (box.y < 0 || box.y > page.viewportSize().height - 100) failures.push(`[missing] The item that needs a number is off screen (y ${Math.round(box.y)}).`);
    await page.screenshot({ path: `${OUT}/flow-checklist-missing.png` });
    await pressure.getByPlaceholder('Enter number').fill('20');
    await page.getByRole('button', { name: /Submit Checklist/ }).click();
    await check('checklist-submitted');
    if (!(await page.getByText(/Checklist saved\.[^]*Chuck Norris/).count())) failures.push('[jokes] no joke after a clean checklist');
    await page.getByRole('button', { name: 'OK' }).click();

    // Report and close a problem
    await page.goto(BASE + '/');
    await page.getByText('Car 2').first().click();
    await page.getByText('Report a Problem').click();
    await page.getByLabel('Problem').fill('Check engine light');
    await page.getByRole('radio', { name: 'Fix immediately' }).check();
    await page.getByRole('button', { name: 'Report Problem' }).click();
    await page.getByText('Reported: Check engine light').waitFor();
    await check('report-problem');
    await page.getByText('Check engine light').first().click();
    await page.getByLabel('Being worked on note').fill('Parts ordered');
    await page.getByRole('button', { name: 'Submit: Mark Being Worked On' }).click();
    await page.getByText('Being worked on: Parts ordered').waitFor();
    await check('in-progress');
    // Edit the note: the box shows the saved note, and Submit saves the change
    await page.getByLabel('Being worked on note').fill('Parts ordered\nBack Thursday');
    await page.getByRole('button', { name: 'Submit Note' }).click();
    await page.getByText(/Being worked on: Parts ordered\s+Back Thursday/).waitFor();
    await check('in-progress-edit');
    // "Fix immediately" counts as a defect even while it's being worked on; "Fix soon" stops counting.
    const defectUrl = page.url();
    const tabCount = async () => Number(await page.locator('.tab-badge').first().innerText());
    const countBefore = await tabCount();
    await page.locator('select', { hasText: 'Fix whenever' }).selectOption({ label: 'Fix soon' });
    await page.waitForTimeout(500);
    if ((await tabCount()) !== countBefore - 1) failures.push(`[minor] Defects tab shows ${await tabCount()}, expected ${countBefore - 1}.`);
    await page.goto(BASE + '/defects');
    const carGroup = page.locator('button.row', { hasText: 'Car 2' });
    await carGroup.getByText(/1 being worked on/).waitFor();
    await carGroup.click();
    await check('defects-minor');
    await page.goto(defectUrl);
    // Closing asks for a note first, and can be undone for a few seconds.
    await page.getByText('Mark Repaired').click();
    await page.getByRole('dialog').getByLabel('Note').fill('New sensor');
    await check('close-defect-sheet');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByText('Closed', { exact: false }).first().waitFor();
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByText('Mark Repaired').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Reopen' }).waitFor();
    await check('close-defect');

    // A mistyped odometer is asked about before it's saved.
    await page.goto(BASE + '/v/car-2');
    await page.getByText('Update Odometer').click();
    await page.getByRole('dialog').getByLabel('Reading now').fill('530,200');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('dialog').getByText(/530,200/).waitFor();
    await check('odometer-question');
    await page.getByRole('dialog').getByLabel('Reading now').fill('53,020');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByText('53,020 mi').first().waitFor();

    // Leaving a form with unsaved changes asks first; saying no keeps them.
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Make', { exact: true }).fill('Changed');
    page.keepEditing = true; page.dialogs.length = 0;
    await page.getByRole('button', { name: 'Back' }).click();
    await page.waitForTimeout(500);
    if (page.dialogs.length !== 1 || (await page.getByLabel('Make', { exact: true }).inputValue()) !== 'Changed') failures.push(`[unsaved] Back lost the changes or asked ${page.dialogs.length} times.`);
    page.keepEditing = false;
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByText('Update Odometer').waitFor();
    if (await page.getByText('Changed').count()) failures.push('[unsaved] Discarded changes were saved.');

    // Delete a truck, undo it, delete it again, and restore it from Recently Deleted with its records.
    for (const undo of [true, false]) {
      await page.goto(BASE + '/v/car-2');
      await page.getByText('Delete Vehicle').click();
      await page.getByText('Car 2 moved to Recently Deleted').waitFor();
      await page.locator('a[href="/v/van-12"]').first().waitFor();
      await page.locator('a[href="/v/car-2"]').waitFor({ state: 'detached' });
      await page.waitForTimeout(500);
      if (undo) { await page.getByRole('button', { name: 'Undo' }).click(); await page.locator('a[href="/v/car-2"]').first().waitFor(); }
    }
    await page.goto(BASE + '/settings/deleted');
    await page.getByText('30 days left').waitFor();
    await check('recently-deleted');
    await page.getByRole('button', { name: 'Restore Car 2' }).click();
    await page.getByText('Nothing Deleted').waitFor();
    await page.goto(BASE + '/v/car-2');
    await page.getByText('History, Costs & Details').click();
    await page.getByText('Recent Checklists').waitFor();
    await page.locator('a[href^="/v/car-2/inspections/"]').first().waitFor();
    await check('restored');

    // Find a truck by typing
    await page.goto(BASE + '/');
    await page.getByRole('searchbox').fill('van 1');
    await page.getByText('Car 2').first().waitFor({ state: 'detached' });
    await page.getByText('Van 12').first().waitFor();
    await check('search');

    // The truck's service shop: fill in some of the fields, then call it from the truck's page
    await page.goto(BASE + '/');
    await page.getByText('Car 2').first().click();
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Shop name').fill('Main Street Ford');
    await page.getByLabel('Shop phone').fill('(555) 123-4567');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.locator('a[href="tel:5551234567"]').waitFor();
    await check('service-shop');

    // Log a service with a cost; add a reminder
    await page.goto(BASE + '/');
    await page.getByText('Car 2').first().click();
    const carUrl = page.url();
    await page.getByText('Log a Service').click();
    await page.locator('input[placeholder="$0.00"]').fill('49.95');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('log-service');
    await page.goto(carUrl + '/reminders/new');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('add-reminder');

    // Approve Dan's pending service from the Defects tab
    await page.goto(BASE + '/defects');
    await page.getByText('Wiper Blades').first().click();
    await page.getByRole('button', { name: 'Approve' }).click();
    await check('approve-service');

    // Plan Van 12's monthly service
    await page.goto(BASE + '/upcoming');
    await page.getByRole('button', { name: 'Expand All' }).click();
    // Hour meters warn 60 hours ahead: with 198 to go, the chipper's oil change isn't due soon
    const chipperOil = page.locator('div.row', { hasText: '1,430 hr' });
    await chipperOil.waitFor(); // each truck's reminders load after its row appears
    if (/due soon/i.test(await chipperOil.innerText())) failures.push('[hours-reminder] due soon with 198 hours to go');
    await chipperOil.scrollIntoViewIfNeeded();
    await check('hours-reminder');
    await page.getByRole('link', { name: 'Plan' }).first().click();
    await page.getByRole('checkbox').uncheck();
    await page.getByRole('button', { name: 'Save' }).click();
    await check('plan-checklist');

    // Edit a checklist template
    await page.goto(BASE + '/settings/checklists');
    await page.getByText('Belts & Filters').click();
    await page.getByRole('button', { name: 'Add Item', exact: true }).click();
    await page.locator('input[aria-label="Item 4"]').fill('Hoses');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('edit-checklist');
    // Details under a checklist item, then print the checklist (saved as a PDF to check page breaks)
    await page.goto(BASE + '/settings/checklists/morning');
    await check('edit-checklist-collapsed');
    for (const [item, lines] of [[1, ['Not cracked', 'Adjusted correctly', 'Clear to see through']], [3, ['Pedal firm', 'Parking brake holds on a slope']]]) {
      await page.getByRole('button', { name: new RegExp(`^Edit item ${item}:`) }).click();
      for (const [d, text] of lines.entries()) {
        await page.getByLabel(`Add detail to item ${item}`, { exact: true }).click();
        await page.getByLabel(`Item ${item} detail ${d + 1}`, { exact: true }).fill(text);
      }
    }
    await page.getByText('Print Checklist').click();
    await page.locator('.print-page').getByText('Clear to see through').waitFor();
    await page.emulateMedia({ media: 'print' });
    await page.pdf({ path: `${OUT}/print-checklist.pdf`, format: 'Letter' });
    await page.emulateMedia({ media: 'screen' });
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Save' }).click();
    await check('checklist-details');
    await page.goto(BASE + '/v/van-12/contents');
    await page.getByText('Print List').click();
    await page.locator('.print-page').waitFor();
    await page.emulateMedia({ media: 'print' });
    await page.pdf({ path: `${OUT}/print-contents.pdf`, format: 'Letter' });
    await page.emulateMedia({ media: 'screen' });
    // New checklist from the morning template: remove an item, add it back from the common items, move it up
    await page.goto(BASE + '/settings/checklists');
    await page.getByText('New from Morning Template').click();
    await page.getByLabel('Checklist name').fill('Chipper Truck Daily');
    await page.getByRole('button', { name: /^Edit item 1:/ }).click();
    await page.getByRole('button', { name: 'Remove Item' }).click();
    await page.getByLabel('Add common item').selectOption('Tires — inflation and tread');
    await page.getByRole('button', { name: /^Move .* up$/ }).last().click();
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Chipper Truck Daily').waitFor();
    await check('checklist-from-template');

    // Invite someone
    await page.goto(BASE + '/settings/invite');
    await page.getByPlaceholder('Email address').fill('new.driver@demo.test');
    await page.getByRole('button', { name: 'Send Invite' }).click();
    await check('invite');

    // Chains: used box on Van 12
    await page.goto(BASE + '/');
    await page.getByText('Van 12').first().click();
    await page.getByText('Log Chains').click();
    await page.locator('input[aria-label="dull-in16"]').fill('2');
    await page.getByRole('button', { name: 'Log Used Box' }).click();
    await check('chains-used-box');
    await page.getByRole('button', { name: 'Count' }).click();
    await page.locator('input[aria-label="count-in18"]').fill('8');
    await page.getByRole('button', { name: 'Save Count' }).click();
    await check('chains-count');

    // Truck contents
    await page.goBack();
    await page.getByText("What's on the Truck").click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByLabel('Item').fill('Fire blanket');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('contents-add');
    // A kit: a first-aid kit with what's inside, saved for other trucks, then added from the kit
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByLabel('Item', { exact: true }).fill('First aid kit');
    await page.getByText('Add Item Inside').click();
    await page.getByLabel('Inside item').nth(0).fill('Gauze pads');
    await page.getByLabel('Inside quantity').nth(0).fill('4');
    await page.getByText('Add Item Inside').click();
    await page.getByLabel('Inside item').nth(1).fill('Eyewash');
    await page.getByText('Save as a Kit for Other Trucks').click();
    await page.getByText('Saved as a Kit').waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Gauze pads ×4 · Eyewash').first().waitFor();
    await page.getByLabel('Add from kit').selectOption({ label: 'First aid kit' });
    await page.getByLabel('Inside item').nth(1).waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('text=Gauze pads ×4 · Eyewash').nth(2).waitFor();
    await check('contents-kit');
    // Change the truck lead from the vehicle page, then put it back
    await page.goBack();
    await page.getByLabel('Truck lead').selectOption('');
    await page.getByText("What's on the Truck").click();
    await page.getByText('Lead: Dan Okafor').waitFor({ state: 'detached' });
    await page.goBack();
    await page.getByLabel('Truck lead').selectOption({ label: 'Dan Okafor' });
    await page.getByText("What's on the Truck").click();
    await page.getByText('Lead: Dan Okafor').waitFor();
    await check('truck-lead');
    // The vehicle page loads only the newest checklists; the full list and one checklist load on their own pages
    await page.goBack();
    // The group remembers whether it was open.
    const history = page.getByRole('button', { name: /History, Costs & Details/ });
    if ((await history.getAttribute('aria-expanded')) === 'false') await history.click();
    await page.getByText('All Checklists').click();
    await page.waitForFunction(() => document.querySelectorAll('a[href*="/inspections/"]').length >= 6);
    await page.locator('a[href*="/inspections/"]').last().click();
    await page.getByText('Results').waitFor();
    await check('checklist-history');
    // Move a kit to another truck: it leaves Van 12, arrives on Car 2, and says where it came from
    await page.goto(BASE + '/v/van-12/contents');
    await page.getByText('Spill kit').first().click();
    await page.getByLabel('Move to truck').selectOption({ label: 'Car 2' });
    await page.getByLabel('Where on that truck').fill('Cab');
    await page.getByText('Move Spill kit').click();
    await page.getByText('Spill kit').waitFor({ state: 'detached' });
    await page.goto(BASE + '/v/car-2/contents');
    await page.getByText(/On loan from Van 12/).waitFor();
    await check('item-moved');
    // A manager says it now belongs to Car 2: no longer on loan, and the crew is told
    await page.getByText('Spill kit').first().click();
    await page.getByText('It Now Belongs to Car 2').click();
    await page.getByText(/On loan from Van 12/).waitFor({ state: 'detached' });
    await page.waitForTimeout(1500);
    await check('item-belongs');
    // Move another item over and straight back: nobody who hadn't seen it is told about either move
    await page.goto(BASE + '/v/van-12/contents');
    await page.getByText('Rain gear').first().click();
    await page.getByLabel('Move to truck').selectOption({ label: 'Car 2' });
    await page.getByText('Move Rain gear').click();
    await page.getByText('Rain gear').waitFor({ state: 'detached' });
    await page.waitForTimeout(1500);
    await page.goto(BASE + '/v/car-2/contents');
    await page.getByText('Rain gear').first().click();
    await page.getByText(/Move Back to Van 12/).click();
    await page.getByText('Rain gear').waitFor({ state: 'detached' });
    await page.waitForTimeout(1500);
    await page.goto(BASE + '/v/van-12/contents');
    await page.getByText('Rain gear').first().waitFor();
    await check('item-moved-back');

    // Equipment: add a rope, cut it, approve
    await page.goto(BASE + '/equipment/new');
    await page.getByRole('button', { name: 'Rope' }).click();
    await page.locator('input[placeholder="e.g. Rigging rope A"]').fill('Test Rope');
    await page.locator('.field', { hasText: 'Length' }).first().locator('input').fill('150');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('equipment-add');
    await page.locator('input[placeholder="e.g. 12"]').fill('10');
    await page.getByText('Submit Length Change').click();
    await check('length-change');
    await page.getByRole('button', { name: 'Approve' }).first().click();
    await check('length-approve');

    // Vehicle: add one
    await page.goto(BASE + '/v/new');
    await page.locator('.field', { hasText: 'Name' }).first().locator('input').fill('Truck 99');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('vehicle-add');

    // Chain tracking on a brand-new truck: set sizes, log chains added, and the count must show.
    await page.waitForURL(/\/v\/[^/]+$/);
    await page.goto(page.url() + '/chains');
    await page.getByLabel('Chain sizes').fill('18, 20');
    await page.getByText('Save Sizes').click();
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Added' }).click();
    await page.locator('input[aria-label="add-in18"]').fill('6');
    await page.getByRole('button', { name: 'Log Chains Added' }).click();
    await check('chains-new-truck');
    const onTruck = await page.locator('section', { hasText: 'On the Truck' }).first().innerText().catch(() => '');
    if (!/18"[\s\S]*6/.test(onTruck)) failures.push(`[chains-new-truck] Expected 6 18" chains, saw: ${onTruck.replace(/\s+/g, ' ').slice(0, 120)}`);
    await page.goto(BASE + '/settings/storage');
    await check('storage');

    // A problem with a photo: the photo must reach Cloud Storage and attach to the defect.
    await page.goto(BASE + '/settings');
    const photos = page.getByRole('checkbox', { name: 'Defect Photos' });
    if (!(await photos.isChecked())) await photos.check();
    await page.goto(BASE + '/');
    await page.getByText('Van 7').first().click();
    await page.getByText('Report a Problem').click();
    await page.getByLabel('Problem').fill('Dent in rear door');
    await page.locator('input[type=file]').setInputFiles(require('path').join(__dirname, 'photo.jpg'));
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Report Problem' }).click();
    let uploaded = false;
    for (let i = 0; i < 30 && !uploaded; i++) {
      await page.waitForTimeout(1000);
      const res = await fetch(`${FIRESTORE}/vehicles/van-7/defects`, { headers: { Authorization: 'Bearer owner' } });
      const docs = (await res.json()).documents ?? [];
      const defect = docs.find((d) => d.fields.title.stringValue === 'Dent in rear door');
      const photo = defect && Object.values(defect.fields.photos?.mapValue?.fields ?? {})[0];
      uploaded = photo?.mapValue?.fields?.status?.stringValue === 'uploaded';
    }
    if (!uploaded) failures.push('[photo] The defect photo never finished uploading.');
    await page.getByText('Dent in rear door').first().click();
    await check('photo-defect');

    // A manager's own copy of everything: one zip with spreadsheets, that photo and the full records.
    await page.goto(BASE + '/settings/storage');
    await page.getByRole('button', { name: 'Make a Copy' }).click();
    await page.getByText(/^Ready: /).waitFor({ timeout: 60000 });
    await check('fleet-copy');
    // Phones that can share files get the share sheet; the test browser downloads instead.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save Copy' }).click()]);
    const zip = `${OUT}/fleet-copy.zip`;
    await download.saveAs(zip);
    const unzip = (...args) => require('child_process').execFileSync('unzip', args, { maxBuffer: 1e9 });
    unzip('-tq', zip); // throws if any checksum is wrong
    const expectIn = (file, text) => {
      if (!unzip('-p', zip, file).toString('utf8').includes(text)) failures.push(`[fleet-copy] ${file} doesn't mention "${text}".`);
    };
    if (!/^Acme Delivery copy \d{4}-\d\d-\d\d\.zip$/.test(download.suggestedFilename())) failures.push(`[fleet-copy] named ${download.suggestedFilename()}`);
    expectIn('Spreadsheets/Trucks.csv', 'Truck 99');
    expectIn('Spreadsheets/Service History.csv', '412.5');
    expectIn('Spreadsheets/Problems.csv', 'Dent in rear door (');
    expectIn('Spreadsheets/Truck Contents.csv', 'Gauze pads x4; Eyewash');
    expectIn('Spreadsheets/Members.csv', 'dan@demo.test');
    expectIn('All Records.json', 'new.driver@demo.test');
    const jpg = unzip('-p', zip, 'Photos/Van 7/*Dent in rear door (*.jpg');
    if (jpg[0] !== 0xff || jpg[1] !== 0xd8) failures.push('[fleet-copy] the photo in the copy is not a JPEG.');
    const receipt = unzip('-p', zip, 'Receipts/Van 12/*Main Street Truck*Van 12 (*.pdf');
    if (!receipt.toString('latin1').startsWith('%PDF')) failures.push('[fleet-copy] the scanned receipt is missing from the copy.');

    // Someone deletes that problem with its photo, and spoils a truck's plate. The copy puts them back.
    const owner = { headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' } };
    const van7 = async () => (await (await fetch(`${FIRESTORE}/vehicles/van-7`, owner)).json()).fields;
    const dent = async () => ((await (await fetch(`${FIRESTORE}/vehicles/van-7/defects`, owner)).json()).documents ?? []).find((d) => d.fields.title.stringValue === 'Dent in rear door');
    const plate = (await van7()).licensePlate;
    const lost = await dent();
    const photoPath = Object.values(lost.fields.photos.mapValue.fields)[0].mapValue.fields.path.stringValue;
    const photoUrl = `http://127.0.0.1:9199/v0/b/demo-maintenance.appspot.com/o/${encodeURIComponent(photoPath)}`;
    await fetch(photoUrl, { method: 'DELETE', ...owner });
    await fetch(`http://127.0.0.1:8080/v1/${lost.name}`, { method: 'DELETE', ...owner });
    await fetch(`${FIRESTORE}/vehicles/van-7?updateMask.fieldPaths=licensePlate`, { method: 'PATCH', ...owner, body: JSON.stringify({ fields: { licensePlate: { stringValue: 'SPOILED' } } }) });
    // The functions aren't running here, so take the server's next step by hand.
    const serverStep = () => require('child_process').execFileSync('node', ['test/restoreStep.js', page.url().split('/').pop()], { cwd: `${__dirname}/../../firebase/functions` });
    // Browsers inside other apps answer pop-up questions with "no" without showing them. Restoring must work there too.
    await page.evaluate(() => {
      window.confirm = () => false;
      // For later: a live connection that has gone quiet, as on a phone that was in another app for a moment.
      const { read } = ReadableStreamDefaultReader.prototype;
      ReadableStreamDefaultReader.prototype.read = function (...args) {
        return read.apply(this, args).then((chunk) => (window.__quiet ? new Promise(() => {}) : chunk));
      };
    });
    await page.getByRole('link', { name: 'Restore From a Copy' }).click();
    await check('restore');
    await page.getByLabel('Copy', { exact: true }).setInputFiles(zip);
    await page.getByText('Comparing the copy').waitFor({ timeout: 30000 });
    serverStep();
    await page.getByText(/^Missing from the app \(1\)/).waitFor();
    await page.getByText('License plate: now “SPOILED”').waitFor();
    if (await page.getByLabel(/The truck and its specs/).isChecked()) failures.push('[restore] a changed record was chosen without asking.');
    await page.getByLabel(/The truck and its specs/).check();
    await check('restore-choose');
    await page.screenshot({ path: `${OUT}/flow-restore-choose-full.png`, fullPage: true });
    await page.getByRole('button', { name: 'Put Back 2 Records' }).click();
    await page.getByText('1 record in the app will be replaced').waitFor();
    await page.getByRole('button', { name: 'Replace', exact: true }).scrollIntoViewIfNeeded();
    await check('restore-confirm');
    await page.getByRole('button', { name: 'Replace', exact: true }).click();
    await page.getByText('Putting records back').waitFor();
    await page.waitForTimeout(1000); // the confirmation has been sent
    await page.evaluate(() => { window.__quiet = true; });
    serverStep();
    await page.getByText('All photos and receipts are back.').waitFor({ timeout: 30000 });
    await check('restore-done');
    if (!(await dent())) failures.push('[restore] the deleted problem did not come back.');
    if (!(await fetch(photoUrl, owner)).ok) failures.push('[restore] its photo did not come back.');
    if ((await van7()).licensePlate.stringValue !== plate.stringValue) failures.push('[restore] the license plate did not go back.');
    await page.goto(BASE + '/settings/storage');
    require('fs').unlinkSync(zip);

    // Connect Dropbox (its sign-in is faked): the connection is saved where nobody can read it back, and the status shows.
    await page.route('https://api.dropboxapi.com/oauth2/token', (route) => route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { refresh_token: 'demo-refresh', scope: 'account_info.read files.content.write files.metadata.read' },
    }));
    await page.getByRole('button', { name: 'Connect Dropbox' }).click();
    const allow = await page.getByRole('link', { name: /Open Dropbox/ }).getAttribute('href');
    if (!/^https:\/\/www\.dropbox\.com\/oauth2\/authorize\?.*token_access_type=offline&code_challenge=[\w-]{43}&/.test(allow)) failures.push(`[dropbox] link: ${allow}`);
    await page.getByPlaceholder('Paste it here').fill('demo-code');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByText(/^Connected\. The first copy starts/).waitFor();
    const admin = { headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' } };
    const saved = await (await fetch(`${FIRESTORE}/integrations/dropbox`, admin)).json();
    if (saved.fields?.refreshToken?.stringValue !== 'demo-refresh') failures.push('[dropbox] the connection was not saved.');
    // The copy function isn't running here, so write the status it would.
    await fetch(`${FIRESTORE}/backups/dropbox`, { method: 'PATCH', ...admin, body: JSON.stringify({ fields: {
      state: { stringValue: 'ok' }, folder: { stringValue: '/Acme Delivery' }, connectedByName: { stringValue: 'Mia Rodriguez' },
      lastSuccessAt: { timestampValue: new Date().toISOString() }, records: { integerValue: '95' }, photos: { integerValue: '1' },
    } }) });
    await page.getByText(/95 records, 1 photo\./).waitFor();
    await page.getByRole('button', { name: 'Copy Now' }).click();
    await page.getByText('Starting a copy…').waitFor();
    await page.getByRole('button', { name: 'Copy Now' }).scrollIntoViewIfNeeded();
    await check('dropbox');
    await page.getByRole('button', { name: 'Disconnect Dropbox' }).click();
    await page.waitForTimeout(1000);
    if ((await fetch(`${FIRESTORE}/integrations/dropbox`, admin)).status !== 404) failures.push('[dropbox] disconnecting left the connection behind.');
    await fetch(`${FIRESTORE}/backups/dropbox`, { method: 'DELETE', ...admin });
  });

  // ---------- A new driver accepts the seeded invite ----------
  await emulatorUser('sam.new@demo.test', 'sam-password');
  await session('sam.new@demo.test', 'sam-password', async (page, check) => {
    await check('driver-invites');
    await page.getByRole('button', { name: 'Join' }).click();
    await page.getByLabel('Your name').fill('Sam New');
    await page.getByRole('button', { name: 'Join' }).click();
    await page.waitForTimeout(3000);
    await check('driver-joined');
    // The driver is told about the move when they open the app, once
    await page.getByText('Items moved between trucks').waitFor();
    if ((await page.locator('[aria-label="Items moved"]').getByText(/Spill kit/).count()) !== 1) failures.push('[move-notice] the spill kit should be listed once');
    if (!(await page.getByText('Spill kit (now belongs to Car 2)').count())) failures.push('[move-notice] "now belongs to" is not listed');
    if (await page.locator('[aria-label="Items moved"]').getByText(/Rain gear/).count()) failures.push('[move-notice] an item moved back was still listed');
    await check('move-notice');
    await page.getByRole('button', { name: 'Got It' }).click();
    await page.getByText('Items moved between trucks').waitFor({ state: 'detached' });
    await page.getByText('Van 7').first().click();
    // Van 7 has a checklist of its own, so Start Checklist opens that one. The morning one is under Other Checklists.
    await page.getByText('Other Checklists').click();
    await page.getByText('Morning Checklist', { exact: true }).last().click();
    await page.waitForSelector('.verdicts');
    // The lines under an item are always in view, and nothing can hide them
    await page.getByText('Clear to see through').waitFor();
    if (await page.getByRole('button', { name: /What to Check/ }).count()) failures.push('[details] can still be hidden');
    await check('driver-details');
    for (const input of await page.getByPlaceholder('Enter number').all()) await input.fill('35');
    for (let i = 0; i < 30; i++) {
      const pass = page.locator('.verdicts button.pass:not(.on)').first();
      if (!(await pass.count())) break;
      await pass.click();
      await page.waitForTimeout(450); // quicker taps are ignored as double taps
    }
    for (const why of await page.getByPlaceholder(/Why does it look fixed/).all()) await why.fill('Replaced');
    await page.locator('input[aria-label="Reading"]').fill('999,999');
    await page.getByRole('button', { name: /Submit Checklist/ }).click();
    await page.getByRole('button', { name: /Yes, It's Right/ }).waitFor();
    await check('driver-reading-question');
    await page.getByRole('button', { name: /Yes, It's Right/ }).click();
    await check('driver-checklist');
    // No jokes while something is open: Van 7 still has its dent, and the Defects tab lists it.
    if (await page.getByText(/Chuck Norris/).count()) failures.push('[jokes] shown on a truck with an open problem');
    await page.getByRole('button', { name: 'OK' }).click();
    await page.goto(BASE + '/defects');
    await page.locator('button.row', { hasText: 'Van 7' }).waitFor();
    if (await page.getByText('Joke of the Day').count()) failures.push('[jokes] shown next to open defects');
    await page.goto(BASE + '/settings');
    await page.getByLabel('Jokes').uncheck();
    await page.reload();
    await page.getByLabel('Jokes').waitFor();
    if (await page.getByLabel('Jokes').isChecked()) failures.push('[jokes] turning them off was not remembered');
    await check('jokes-off');
    await page.goto(BASE + '/v/van-7');
    await page.getByText('Report a Problem').click();
    await page.getByLabel('Problem').fill('Door won\'t lock');
    await page.getByRole('button', { name: 'Report Problem' }).click();
    await page.getByText("Reported to your manager: Door won't lock").waitFor();
    await check('driver-report');
    // Quick Defect from the home screen: the problem first, then the truck, which is never guessed.
    await page.goto(BASE + '/');
    await page.getByRole('link', { name: 'Quick Defect' }).waitFor();
    await check('quick-defect-home');
    await page.getByRole('link', { name: 'Quick Defect' }).click();
    await page.getByLabel('Problem').fill('Wiper torn');
    await page.getByLabel('Details').fill('Driver side, streaks badly');
    if (await page.getByRole('button', { name: 'Report Problem' }).isEnabled()) failures.push('[quick-defect] could be reported without choosing a truck');
    await page.getByLabel('Truck').selectOption({ label: 'Van 12' });
    await check('quick-defect-form');
    await page.getByRole('button', { name: 'Report Problem' }).click();
    await page.getByText('Reported on Van 12: Wiper torn').waitFor();
    await check('quick-defect-reported');
    const quick = await (await fetch(`${FIRESTORE}/vehicles/van-12/defects?pageSize=100`, { headers: { Authorization: 'Bearer owner' } })).json();
    if (!(quick.documents ?? []).some((d) => d.fields.title.stringValue === 'Wiper torn')) failures.push('[quick-defect] not saved on Van 12');
    await page.goto(BASE + '/v/van-7');
    await page.getByText('Log a Service').click();
    await page.getByRole('button', { name: 'Save' }).click();
    await check('driver-service');
    await page.goto(BASE + '/settings/profile');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('driver-profile');
  });

  // ---------- Roles: the owner makes that driver a mechanic, then a viewer ----------
  const samIsNow = async (page, role) => {
    await page.goto(BASE + '/settings/members');
    await page.getByRole('link', { name: /Sam/ }).click();
    await page.getByLabel('Role').selectOption(role);
  };
  await session('mia.manager@demo.test', 'demo-password', async (page, check) => {
    await samIsNow(page, 'mechanic');
    if (await page.getByLabel('See Costs', { exact: true }).isChecked()) failures.push('[roles] a mechanic starts out seeing costs');
    await page.getByLabel('Edit Checklists').click();
    await page.getByRole('button', { name: 'Reset to Usual for a Mechanic' }).waitFor();
    await page.screenshot({ path: `${OUT}/roles-member.png`, fullPage: true });
    await page.goto(BASE + '/settings/members');
    await page.getByText('Customized').first().waitFor();
    await check('roles-members');
    // The only owner can't step down and leave nobody in charge.
    await page.getByRole('link', { name: /\(you\)/ }).click();
    await page.getByLabel('Role').selectOption('manager');
    await page.getByText('A fleet needs at least one owner.').waitFor();
    if (await page.getByLabel('Role').inputValue() !== 'owner') failures.push('[roles] the only owner stepped down');
  });
  await session('sam.new@demo.test', 'sam-password', async (page, check) => {
    await page.goto(BASE + '/v/van-7/services/new');
    await page.getByLabel('Shop').fill('Our own shop');
    if (await page.getByText('A manager will review this').count() || await page.getByLabel('Cost').count()) failures.push('[roles] the mechanic\'s service form is the driver\'s, or shows costs');
    await page.getByRole('button', { name: 'Save' }).click();
    await check('roles-mechanic-service');
    const logged = (await (await fetch(`${FIRESTORE}/vehicles/van-7/services?pageSize=100`, { headers: { Authorization: 'Bearer owner' } })).json()).documents
      .find((d) => d.fields.shop?.stringValue === 'Our own shop');
    if (logged?.fields.status.stringValue !== 'approved') failures.push('[roles] the mechanic\'s service did not count straight away');
    await page.goto(BASE + '/v/van-7');
    await page.getByRole('link', { name: /Door won't lock/ }).click();
    await page.getByRole('button', { name: 'Mark Repaired' }).click();
    await page.getByRole('dialog').getByLabel('Note').fill('New latch');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await check('roles-mechanic-closed');
    await page.goto(BASE + '/settings');
    await page.getByRole('link', { name: 'Checklists' }).waitFor();
    if (await page.getByText('Rename Fleet').count()) failures.push('[roles] the mechanic sees fleet settings');
    await check('roles-mechanic-settings');
  });
  await session('mia.manager@demo.test', 'demo-password', async (page, check) => {
    await samIsNow(page, 'viewer');
    await page.getByText(/can't change anything/).waitFor();
    if (await page.getByLabel('Close Problems').count()) failures.push('[roles] a viewer has switches');
    await check('roles-viewer');
  });
  await session('sam.new@demo.test', 'sam-password', async (page, check) => {
    await page.getByText('Van 7').first().waitFor();
    if (await page.getByRole('link', { name: 'Quick Defect' }).count()) failures.push('[roles] a viewer can report from the home screen');
    await page.goto(BASE + '/v/van-7');
    await page.getByText("What's on the Truck").waitFor();
    for (const name of ['Start Checklist', 'Continue Checklist', 'Report a Problem', 'Log a Service', 'Edit']) {
      if (await page.getByText(name, { exact: true }).count()) failures.push(`[roles] a viewer is offered "${name}"`);
    }
    await check('roles-viewer-truck');
  });

  // ---------- On a computer: side menu, and the truck list beside the open truck ----------
  await session('mia.manager@demo.test', 'demo-password', async (page, check) => {
    const list = page.getByRole('navigation', { name: 'Vehicles' });
    if (await list.count()) failures.push('[computer] the side list shows with no truck open');
    await page.getByRole('main').getByText('Van 12').click();
    await list.getByText('Truck 3').waitFor();
    await page.getByRole('button', { name: 'Other Checklists' }).click();
    await page.mouse.move(900, 500); await page.mouse.wheel(0, 900);
    await list.getByText('Truck 3').click();
    await page.getByRole('heading', { name: 'Truck 3', level: 1 }).waitFor();
    if (await page.locator('[aria-expanded="true"]').count()) failures.push('[computer] what was open on one truck stayed open on the next');
    await page.waitForTimeout(300);
    if (await page.evaluate(() => scrollY) > 0) failures.push('[computer] the next truck opened part way down');
    await check('computer-truck');
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Changed');
    page.keepEditing = true; page.dialogs.length = 0;
    await list.getByText('Van 7').click();
    await page.waitForTimeout(300);
    if (!page.dialogs.some((m) => m.includes('Discard')) || !page.url().endsWith('/edit')) failures.push('[computer] unsaved edits were lost by choosing another truck');
    page.keepEditing = false;
    await list.getByLabel('Search vehicles').fill('chip');
    if (await list.getByRole('link').count() !== 1) failures.push('[computer] side list search');
    await list.getByText('Chipper 1').click();
    await page.getByRole('heading', { name: 'Chipper 1', level: 1 }).waitFor();
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForTimeout(300);
    if (await list.count()) failures.push('[computer] the side list shows in a narrow window');
  }, { viewport: { width: 1440, height: 900 } });

  await browser.close();
  console.log(failures.length ? 'FAILURES:\n' + failures.join('\n') : 'ALL FLOWS OK');
})().catch((e) => { console.error('FAILURES SO FAR:\n' + (global.__failures||[]).join('\n')); console.error('SCRIPT ERROR', e.message.split('\n').slice(0, 6).join('\n')); process.exit(1); });
