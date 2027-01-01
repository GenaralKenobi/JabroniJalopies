# Firebase setup

The app stores fleets, vehicles, checklists and defects in Firebase, Google's backend for mobile apps. You can do all of this setup in a web browser, and it takes about 15 minutes.

> **Status for Jabroni Jalopies:** steps 1–6 below are already done (project, iOS app and config file, sign-in, database, rules, and photos). This guide is kept for reference, for example if you ever set up a second project. What's left for you is in [YOUR_TODO.md](YOUR_TODO.md): restricting the API key and the budget alert.

You'll set up three things:

- **Authentication** — each person's email and password login.
- **Firestore** — the database. It keeps a copy of the data on each phone so the app works offline.
- **Cloud Storage** — defect photos. This one is optional and needs the pay-as-you-go plan.

## 1. Create the project ✅ done

1. Go to <https://console.firebase.google.com> and click **Create a project**.
2. Name it, for example `fleet-maintenance`.
3. **Turn off Google Analytics.** The app doesn't use it, and leaving it off keeps your privacy disclosures short.

## 2. Add the iOS app ✅ done

1. On the project overview, click **Add app**, then **iOS**.
2. Enter the bundle ID `com.generalkenobi.jabronijalopies`.
3. Download **GoogleService-Info.plist**. Skip the "Add Firebase SDK" and "Add initialization code" steps, because the project already includes them.
4. Add the file to this repository at `VehicleMaintenance/Resources/GoogleService-Info.plist`. On GitHub, open that folder, then click **Add file** → **Upload files**.

The file identifies your Firebase project. It doesn't grant access on its own (the security rules control access), so it's normal to keep it in the repository. If your repository is public, you can restrict the API key in Google Cloud to iOS apps with your bundle ID.

## 3. Turn on email sign-in ✅ done

1. Go to **Build** → **Authentication** → **Get started**.
2. Under **Sign-in method**, enable **Email/Password**. Leave "Email link" off.

## 4. Create the database ✅ done

1. Go to **Build** → **Firestore Database** → **Create database**.
2. Choose **Standard edition**.
3. For location, choose **us-central1 (Iowa)**. You can't change the location later, and photo storage is only free in a few US regions, including this one.
4. Choose **Start in production mode**. This blocks all access until the rules in the next step are deployed.

## 5. Deploy the security rules ✅ done

The rules control who can see and change what. They're in `firebase/firestore.rules`, and the tests in `firebase/tests/` check them. Pick one of these ways to deploy them.

### Option A: automatic (recommended)

GitHub deploys the rules and the automatic deletion settings, and redeploys whenever they change.

1. In the [Google Cloud console](https://console.cloud.google.com/iam-admin/serviceaccounts), select your Firebase project.
2. Click **Create service account**, name it `github-deploy`, and give it the **Firebase Admin** role. Add **Storage Admin** too if you'll use photos.
3. Open the new account, go to **Keys** → **Add key** → **JSON**, and download the file.
4. In this GitHub repository, go to **Settings** → **Secrets and variables** → **Actions**:
   - On the **Secrets** tab, add `FIREBASE_SERVICE_ACCOUNT` and paste the whole JSON file as its value.
   - On the **Variables** tab, add `FIREBASE_PROJECT_ID` with your project ID (shown in Firebase under ⚙️ → **Project settings**).
5. Go to **Actions** → **Deploy Firebase Rules** → **Run workflow**.

### Option B: by hand

1. Go to **Firestore Database** → **Rules**, paste the contents of `firebase/firestore.rules`, and click **Publish**.
2. Go to **Firestore Database** → **Time-to-live (TTL)**. Create one policy for each of these collection groups, all using the field `expireAt`:
   - `crashReports` (erased after 6 months)
   - `itemMoves` (notices that an item moved to another truck, erased after 30 days)

   Don't add one for any other collection. Older records there carry an `expireAt` date 5 years after they were made, so a policy would erase them. They're kept until the fleet deletes them.

## 6. Optional: defect photos ✅ done

Photos need Cloud Storage. New projects can only use Cloud Storage on the **Blaze** (pay-as-you-go) plan, which requires a credit card.

Blaze includes the same free allowances as the free plan, plus about 5 GB of photo storage at no cost. A small fleet usually pays $0.

1. Click **Upgrade** (bottom left in Firebase) and choose **Blaze**.
2. **Set a budget alert right away.** In the [Google Cloud Billing console](https://console.cloud.google.com/billing), go to **Budgets & alerts** → **Create budget**. Set an amount such as $5 and email alerts at 50%, 90% and 100%.
3. Go to **Build** → **Storage** → **Get started**. Choose **us-central1** and production mode.
4. Copy the bucket name shown at the top, for example `fleet-maintenance.firebasestorage.app`.
5. Deploy the photo settings:
   - **If you used Option A:** add a GitHub variable `FIREBASE_STORAGE_BUCKET` with the bucket name and re-run **Deploy Firebase Rules**. This deploys `storage.rules` and a rule that deletes the temporary files of a restore after 30 days. Photos are kept.
   - **If you used Option B:** paste `firebase/storage.rules` into **Storage** → **Rules**. Then, in the Google Cloud console, open the bucket's **Lifecycle** tab and add a rule to delete objects older than 30 days whose name ends in `.restore.json`.
6. In the app, a manager turns on **Settings** → **Defect Photos**.

7. **Let Storage read the member list.** The photo permissions check the fleet's member list in the database, and Google requires a separate permission for that. Without it every upload fails with "permission denied" (error `-13021`).
   - Easiest: in **Storage** → **Rules**, add a blank line and click **Publish**. If a box about cross-service access appears, accept it.
   - Or in Google Cloud console → **IAM**, tick **Include Google-provided role grants**, find the account ending `@gcp-sa-firebasestorage.iam.gserviceaccount.com`, and give it the **Firebase Rules Firestore Service Agent** role.

If photo uploads fail, download `GoogleService-Info.plist` again after enabling Storage and replace the old one, so it includes the bucket.

## 7. Instant defect alerts for managers ✅

When a driver reports a problem, a small Cloud Function sends a push notification to the fleet's managers. It's free in practice at this size (the free tier is 2 million function runs a month, and notifications cost nothing), and needs the Blaze plan from step 6.

**One-time setup, in a browser:**

1. **Turn on Push Notifications for the app's ID.** In [Apple Developer](https://developer.apple.com/account/resources/identifiers/list) → Identifiers, open `com.generalkenobi.jabronijalopies`, tick **Push Notifications**, and **Save**.
2. **Create an Apple push key.** In Apple Developer → Keys, click **+**, name it `Push`, tick **Apple Push Notifications service (APNs)**, then click **Configure** on that row and choose **Sandbox & Production** and **Team Scoped (All Topics)** (without this, Apple says "This service must have environment and type configured"). Click **Save**, then **Continue** and **Register**. **Download** the `.p8` file (Apple only lets you do this once) and write down the **Key ID**. Your **Team ID** is the same one you used for TestFlight.
3. **Give the key to Firebase.** In Firebase → ⚙️ **Project settings** → **Cloud Messaging** → **Apple app configuration**, under **APNs Authentication Key** there are two rows: **development** and **production**. Click **Upload** on **both** and use the same `.p8` file, Key ID and Team ID each time. TestFlight and App Store builds use the **production** one; without it, alerts fail with "Invalid APNs credential" (`messaging/third-party-auth-error` in the logs).
4. **Let GitHub deploy functions.** In Google Cloud console → **IAM**, find the `github-deploy` service account and add these roles: **Cloud Functions Admin**, **Service Account User**, **Service Usage Admin**, **Artifact Registry Administrator** and **Cloud Scheduler Admin** (for the nightly Dropbox copies).
5. **Deploy.** Go to GitHub → Actions → **Deploy Firebase Rules** → **Run workflow**. The **functions** job deploys the alert function. The first time it can take 5–10 minutes. If it fails with a message about "Eventarc" or a service agent, wait 5 minutes and run it again; Google is still setting up the new service.
6. **Get a new TestFlight build** (Actions → TestFlight). Managers are asked for notification permission the first time they open it, and can turn the alerts on or off under **Settings → Notifications → Instant Defect Alerts**.

Only managers' phones register for alerts, and the person who reported the problem isn't notified about their own report.

## 8. Receipt scanning

Someone scans a receipt into a PDF, and a Cloud Function has Claude (Anthropic's AI service) read it. A manager checks and approves it in the app. In our test on real receipts it cost about 3 to 5 cents per receipt, billed by Anthropic. The function reads at most 40 receipts per fleet per day.

**One-time setup, in a browser:**

1. **Get an Anthropic API key.** In the [Claude Console](https://platform.claude.com/settings/keys), create a key and add some credit. Set a monthly spend limit there too.
2. **Give it to GitHub.** In this repository: **Settings** → **Secrets and variables** → **Actions** → **New repository secret**, named `ANTHROPIC_API_KEY`. Never put the key in a file, an issue or a chat.
3. **Put it in Google too, and let GitHub manage only that one secret.** Open [Secret Manager](https://console.cloud.google.com/security/secret-manager) for this project and create a secret named `ANTHROPIC_API_KEY` with the same key. Open it, and under **Permissions** → **Grant access**, give the `github-deploy` service account the **Secret Manager Admin** role. Don't add that role on the **IAM** page: there it would cover every secret in the project.
4. **Deploy.** GitHub → Actions → **Deploy Firebase Rules** → **Run workflow**. The **receipts** job deploys the function and lets it use the key.
5. In the app, a manager turns on **Settings** → **Receipt Scanning**.

Until step 2 is done, the receipts job is skipped and everything else deploys as usual. To change the key, update the GitHub secret and run the workflow again; it updates Google's copy.

## What happens when free limits are reached

**On the free (Spark) plan:**
- You get 1 GiB of stored data, 50,000 reads a day and 20,000 writes a day.
- If the fleet goes over a daily limit, syncing stops until the next day. Over the storage limit, writes are rejected until data is deleted. Phones keep working offline in the meantime.
- Nothing is ever charged.
- **Reads add up.** Each time someone opens the app after a while away, it re-reads the fleet's trucks (about 1–2 reads per truck for drivers; managers' phones read more because they keep every truck's defects and reminders current). With 25 trucks and 25 people opening the app a few times a day, you're well under 50,000 reads for drivers, and managers use more.
- **Recommendation:** use Blaze with a budget alert. The free allowance is the same, and going over costs about 6 cents per 100,000 reads.

**On Blaze:**
- Usage over the free allowances is billed. It's usually cents, at about $0.026 per GB of photos per month.

The app keeps a running estimate under **Settings** → **Data & Storage**:
- At 80% of the free allowance, it shows a warning banner.
- Managers also get a notification on their phone.
- From that screen, a manager can delete records older than any date.
- Otherwise records are kept for good.

The budget alert from step 6 is your backstop: it emails you if real charges ever start.

## Testing locally (developers only, optional)

You don't need this section. GitHub runs the same tests on every push.

The `firebase/` folder runs everything against local emulators, so you don't need a real project:

```bash
cd firebase && npm install && npm test
```

To see the app with demo data on a Mac:

1. Run `npm run emulators` in one terminal.
2. Run `node scripts/seed-demo.mjs` in another.
3. Launch the app from Xcode with the arguments `-useEmulator YES -demoSeed YES`.
