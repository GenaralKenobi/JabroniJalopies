// Reads scanned service receipts with Claude (see job.js and reader.js).
//
// This is its own codebase, apart from ../functions, so the defect alerts still deploy when the
// Anthropic key isn't set up. The key lives in Google Secret Manager and never reaches the app.

const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const logger = require('firebase-functions/logger');
const { default: Anthropic } = require('@anthropic-ai/sdk');
const { runReceipt } = require('./job');

initializeApp();

const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');

exports.readReceipt = onDocumentWritten(
  {
    document: 'fleets/{fleetId}/vehicles/{vehicleId}/receipts/{receiptId}',
    region: 'us-central1', // keep next to the Firestore database
    secrets: [ANTHROPIC_API_KEY],
    timeoutSeconds: 540,
    memory: '1GiB',
    concurrency: 1,
    maxInstances: 5,
  },
  async (event) => {
    if (event.data?.after.data()?.status !== 'waiting') return;
    await runReceipt({
      db: getFirestore(),
      bucket: getStorage().bucket(),
      client: new Anthropic({ apiKey: ANTHROPIC_API_KEY.value().trim(), timeout: 150_000, maxRetries: 1 }),
      logger,
      ...event.params,
    });
  },
);
