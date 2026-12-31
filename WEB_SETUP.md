# The website (backup for the iPhone app)

The `web/` folder is Jabroni Jalopies as a website, laid out for iPhone Safari. It uses the same Firebase project, accounts, data and security rules as the app, so people sign in with the same email and password and see the same fleet. Use it if the app won't open, isn't installed yet, or someone is on an Android phone or a computer.

It's free: Firebase Hosting's free allowance (10 GB stored, about 10 GB of downloads a month) is far more than this needs.

## One-time setup (about 3 minutes, in a browser)

Hosting is already working: GitHub published the website to **https://jabroni-jalopies.web.app**. One step is left:

1. **Register the website with Firebase**, so it can connect to your project. Firebase → ⚙️ **Project settings** → **General** → **Your apps** → **Add app** → the web icon (`</>`). Nickname: `Jabroni Jalopies Web`. If it offers **Also set up Firebase Hosting**, tick it and pick the default site. Click **Register app**, then **Continue to console**. You don't need to copy the code it shows: the website reads these settings from Firebase Hosting automatically.

Until then, the website shows "Website not connected yet". After it, reload the page and sign in.

The website republishes itself whenever its code changes (the **website** job in **Deploy Firebase Rules**). If that job ever fails with a permission error, give the `github-deploy` service account the **Firebase Hosting Admin** role in Google Cloud → IAM.

## Using it

- Open **https://jabroni-jalopies.web.app** in Safari and sign in.
- **Add it to the Home Screen** (Share → Add to Home Screen) so it opens full screen like an app, with the Jalopies icon.
- Managers have everything they have in the app: vehicles, checklists, members and invites, reminders, service sign-off, defects, equipment, chains and storage clean-up.

## Keeping your own copy of the data

Managers can go to **Settings → Data & Storage → Your Own Copy** and tap **Make a Copy**, then **Save Copy**. On iPhone, choose **Save to Files** or **Dropbox** in the share sheet. On a computer it goes to Downloads. The zip has spreadsheets of every record, the photos of problems, and a `Read Me.txt` that explains the rest.

### Automatic copies to Dropbox

**One-time setup, in a browser:**

1. **Make the Dropbox app.** Go to [dropbox.com/developers/apps](https://www.dropbox.com/developers/apps) → **Create app** → **Scoped access** → **App folder** → name it (for example `Jabroni Jalopies Copies`; this becomes the folder's name in Dropbox).
2. On its **Permissions** tab, tick **files.metadata.read** and **files.content.write**, then **Submit**.
3. On its **Settings** tab, copy the **App key** and send it to Claude to put in `web/src/data/dropbox.ts`. It isn't a secret. Never share the **App secret**; it isn't used.
4. **Let GitHub set up the nightly run.** In Google Cloud console → **IAM**, give the `github-deploy` service account the **Cloud Scheduler Admin** role.

**Then, in the website:** Settings → Data & Storage → **Connect Dropbox**, allow it, and paste the code Dropbox shows. The first copy starts right away. A lot of photos can take several rounds, which run one after another.

The **Checklists** folder has a printable PDF of each checklist, laid out like the app's Print Checklist, for days when the app can't be used. Keep the folder available offline in Dropbox to open it without a signal.

The copying is done by the `onDropboxConnection` and `nightlyDropboxCopies` functions. If a copy fails, the reason shows on the same page.

### Putting something back from a copy

Managers, on the website, with signal: **Settings → Data & Storage → Restore From a Copy**.

1. In Dropbox, open **Daily Copies** (or **Monthly Copies** for older ones) and download the zip from the last day everything was right. The file's date in Dropbox says which night it's from. A zip from **Your Own Copy** works too.
2. Choose it. The website lists what's **missing** from the app (already picked) and what has **changed** since the copy (not picked, because most of that is everyday work). Pick one record, one truck or everything, then **Put Back**.
3. If photos or receipts are gone too, it says which. In Dropbox, download the truck's folder from **Photos** or **Receipts** and choose the zip it makes.

It never deletes anything. Replaced records can be put back to the newer version for 29 days (open the restore, **Undo Replaced Records**). Every restore stays listed with who did it, and managers get an alert. People aren't put back by a copy: invite them again.

**If the fleet itself is gone**, or the app has moved to a new Firebase project: make a new fleet, then restore the zip into it before adding any trucks. Everyone has to be invited again, and drivers given their trucks again.

The `onRestore` function does the work (`firebase/functions/restore.js`). The files it uses are deleted after 30 days.

### Photos

Photos in **Your Own Copy** need the storage bucket to allow the website to download them (`firebase/storage-cors.json`). **Deploy Firebase Rules** sets that up. If you use your own web address, add it to that file.

## What's different from the app

- **No notifications.** Instant defect alerts, reminders and the daily checklist reminder come through the iPhone app only.
- **Offline, changes send only while the website is open.** After it's been opened once with signal, the website opens and works without it, and changes and photos stay on the phone. Unlike the app, a website can't send in the background, so **open it again once there's signal**; a blue bar shows until everything has gone.
- **Use it from the Home Screen.** In regular Safari, the iPhone can clear a website's saved data, including unsent changes, after 7 days of using Safari without opening it. Sign in from the Home Screen icon: it keeps its own copy, separate from Safari's.
- **Calendar:** "Add to My Calendar" downloads a calendar event. On iPhone, tap **Add** on the screen that opens.
- A checklist saved for later on the website stays in that browser; it isn't shared with the app.

## Without signal

- **What's saved:** the website itself, every record that's been opened on that phone, and, once a day, each truck's lists and newest history (6 checklists, 10 problems, 10 services, 5 chain logs), without opening them.
- **Photos:** the ones viewed or added on that phone, up to 100 MB. Managers' phones also save photos of open problems ahead of time.
- **What needs signal:** signing in, deleting a truck or equipment, clearing out old records, leaving a fleet and deleting an account.
- **Updates:** a new version downloads in the background and appears once the website has been fully closed and opened again.
- **Someone who leaves:** remove them under Settings → Members. Their phone's saved copy is wiped the next time they open the website with signal.
- **How it works:** `web/sw/sw.js` (the website), `web/src/data/offline.ts` (records), `web/src/data/savedPhotos.ts` (photos) and `web/src/ui/useKeptForm.ts` (half-typed problem reports and service entries). Saving photos needs `firebase/storage-cors.json` on the storage bucket, which **Deploy Firebase Rules** applies.

## Optional

- **Your own address**, e.g. `app.tailgatelabs.com` (about $12 a year for the domain): Firebase → Hosting → **Add custom domain** and follow the steps.
- **Tighten the website's API key:** in Google Cloud → APIs & Services → Credentials, open the **Browser key (auto created by Firebase)** and under **Website restrictions** add `jabroni-jalopies.web.app/*` and `jabroni-jalopies.firebaseapp.com/*`. The key isn't a secret (every website using Firebase shows it); the security rules are what protect the data.

## Tests

Every change to `web/` runs **Website Build & Test** on GitHub: unit tests for the shared logic, a production build, and end-to-end tests where a manager and a newly invited driver do real tasks (checklists, problems with a photo, services, sign-offs, invites, equipment, chains) against the real security rules in the Firebase emulators. Then `web/e2e/offline.cjs` cuts the connection and checks that the website opens, shows records, keeps changes and sends them afterwards. Screenshots are attached to each run.
