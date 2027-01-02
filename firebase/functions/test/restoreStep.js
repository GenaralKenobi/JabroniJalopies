// For the website's end-to-end test, which has no functions running: does what onRestore would for one restore.
process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ??= '127.0.0.1:9199';
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { runRestore } = require('../restore');

initializeApp({ projectId: 'demo-maintenance', storageBucket: 'demo-maintenance.appspot.com' });
runRestore({ db: getFirestore(), bucket: getStorage().bucket(), fleetId: 'demo-fleet', id: process.argv[2] });
