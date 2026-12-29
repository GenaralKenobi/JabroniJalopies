import { deleteDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { usingEmulator } from './firebase';
import { P } from './paths';

// Connecting a manager's Dropbox for nightly copies. The manager allows access on Dropbox's own page
// and pastes the code it shows (this also works when the website is on the Home Screen). The website
// then saves the connection for the copy function (firebase/functions/dropboxCopy.js) and can't read it back.

/** The "App key" of the Dropbox app, from dropbox.com/developers/apps. Not a secret. Empty: Dropbox isn't offered. */
const APP_KEY = 'upi8mtbrrz2e1ur';

const appKey = APP_KEY || (usingEmulator ? 'demo-app-key' : '');
export const dropboxAvailable = appKey !== '';

export interface DropboxStatus {
  id: string;
  state: 'running' | 'ok' | 'error';
  startedAt?: Date;
  lastSuccessAt?: Date;
  folder?: string;
  connectedByName?: string;
  error?: string;
  records?: number;
  photos?: number;
  photosWaiting?: number;
  photosMissing?: number;
}

const VERIFIER_KEY = 'dropboxVerifier';
const NEEDED = ['files.content.write', 'files.metadata.read'];

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The Dropbox page where the manager allows access. */
export async function dropboxLink(): Promise<string> {
  // Kept until the code is entered: the phone may reload the website while Dropbox is open.
  let verifier = localStorage.getItem(VERIFIER_KEY);
  if (!verifier) {
    verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
    localStorage.setItem(VERIFIER_KEY, verifier);
  }
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
    client_id: appKey, response_type: 'code', token_access_type: 'offline', code_challenge: challenge, code_challenge_method: 'S256',
  })}`;
}

export async function connectDropbox(fleetId: string, uid: string, code: string) {
  const response = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: code.trim(), client_id: appKey, code_verifier: localStorage.getItem(VERIFIER_KEY) ?? '',
    }),
  });
  if (!response.ok) throw new Error("That code didn't work. Codes can be used once and expire quickly, so open Dropbox again for a new one.");
  const { refresh_token: refreshToken, scope = '' } = await response.json() as { refresh_token: string; scope?: string };
  const allowed = scope.split(' ');
  if (!NEEDED.every((s) => allowed.includes(s))) {
    throw new Error(`The Dropbox app is missing a permission (${NEEDED.filter((s) => !allowed.includes(s)).join(', ')}). Turn it on under Permissions in Dropbox's App Console, then connect again.`);
  }
  await setDoc(P.dropboxConnection(fleetId), {
    refreshToken, appKey, connectedBy: uid, requestedAt: serverTimestamp(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  localStorage.removeItem(VERIFIER_KEY);
}

export const copyToDropboxNow = (fleetId: string) => updateDoc(P.dropboxConnection(fleetId), { requestedAt: serverTimestamp() });
export const disconnectDropbox = (fleetId: string) => deleteDoc(P.dropboxConnection(fleetId));
