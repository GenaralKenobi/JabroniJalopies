import {
  createUserWithEmailAndPassword, deleteUser, EmailAuthProvider, onAuthStateChanged, reauthenticateWithCredential,
  sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  arrayRemove, clearIndexedDbPersistence, deleteDoc, getDocFromServer, getDocs, getDocsFromServer, onSnapshot, query, serverTimestamp, terminate, updateDoc, where,
  writeBatch, type Unsubscribe,
} from 'firebase/firestore';
import { docData, toFirestore } from './convert';
import { fb, usingEmulator } from './firebase';
import { P } from './paths';
import { Observable, errors, inBackground, noteLoadingProblem } from './store';
import { FleetStore } from './fleet';
import { savedPhotos } from './savedPhotos';
import { hasUnsentChanges } from './offline';
import { photoQueue } from './photos';
import { clearDraftPhotos } from './draftPhotos';
import { signal } from './signal';
import { isOnlyOwner } from '../logic/abilities';
import type { Fleet, Invite, Member, Membership, Role } from '../logic/model';
import { deleteFleetData } from './deleter';
import { collection as _collection, doc as _doc } from 'firebase/firestore';
import { morningChecklist } from '../logic/defaults';
import { jokesOn, setJokesOn } from '../logic/jokes';

/** Sign-in state, the person's fleets and invites, and which fleet is open. Mirrors AuthModel + SessionModel. */
class Session extends Observable {
  user: User | null = null;
  loading = true;
  memberships: Membership[] = [];
  membershipsLoaded = false;
  invites: Invite[] = [];
  /** Only accounts the app's owner has allowed can create fleets; everyone else joins by invite. */
  canCreateFleets = false;
  fleet: FleetStore | undefined;

  private unsubscribes: Unsubscribe[] = [];
  private static selectedKey = 'selectedFleetId';

  start() {
    try {
      if (sessionStorage.getItem('lostAccess')) errors.show(LOST_ACCESS);
      sessionStorage.removeItem('lostAccess');
    } catch { /* storage unavailable */ }
    onAuthStateChanged(fb().auth, (user) => {
      const changedUser = user?.uid !== this.user?.uid;
      this.user = user;
      this.loading = false;
      if (changedUser) this.restart();
      // Photos left from last time can only upload once we know who's signed in.
      if (user) photoQueue.process();
      this.changed();
    });
  }

  get uid() { return this.user?.uid ?? ''; }
  get email() { return (this.user?.email ?? '').toLowerCase(); }
  get needsEmailVerification() { return !!this.user && !this.user.emailVerified && !usingEmulator; }

  private restartAttempt = 0;
  private restartTimer?: ReturnType<typeof setTimeout>;

  private restart(attempt = 0) {
    clearTimeout(this.restartTimer);
    this.restartAttempt = attempt;
    this.unsubscribes.forEach((u) => u());
    this.unsubscribes = [];
    this.fleet?.stop();
    this.fleet = undefined;
    this.memberships = [];
    this.membershipsLoaded = false;
    this.invites = [];
    this.canCreateFleets = false;
    const user = this.user;
    if (!user || this.needsEmailVerification) return;
    // Right after signing in, the database can get its first request before it has the new
    // sign-in and refuse it. Make sure the sign-in token is ready first, and retry if refused.
    // Don't wait long: on a bad signal, the records saved on this phone can show without it.
    const tokenReady = user.getIdToken().catch(() => undefined);
    const waitedEnough = new Promise((resolve) => { setTimeout(resolve, 500); });
    Promise.race([tokenReady, waitedEnough]).then(() => {
      if (this.user?.uid !== user.uid || this.restartAttempt !== attempt) return;
      this.listenToMemberships(user.uid, attempt);
    });
  }

  private listenToMemberships(uid: string, attempt: number) {
    this.unsubscribes.push(onSnapshot(P.memberships(uid), (snapshot) => {
      this.memberships = snapshot.docs.map((d) => docData<Membership>(d))
        .sort((a, b) => a.fleetName.localeCompare(b.fleetName, undefined, { sensitivity: 'base' }));
      this.membershipsLoaded = true;
      this.restoreSelection();
      this.changed();
    }, (error) => {
      if ((error as { code?: string })?.code === 'permission-denied' && attempt < 4) {
        // Refresh the sign-in and try again shortly.
        this.user?.getIdToken(true).catch(() => undefined);
        this.restartTimer = setTimeout(() => this.restart(attempt + 1), 800 * (attempt + 1));
        return;
      }
      noteLoadingProblem('Loading your fleets', error);
      errors.report(error, 'Loading your fleets');
    }));
    const inviteQuery = query(P.invites(), where('email', '==', this.email), where('status', '==', 'pending'));
    this.unsubscribes.push(onSnapshot(inviteQuery, (snapshot) => {
      this.invites = snapshot.docs.map((d) => docData<Invite>(d));
      this.changed();
    }, () => { /* Invites need a confirmed email; nothing to show otherwise. */ }));
    this.unsubscribes.push(onSnapshot(_doc(fb().db, 'fleetCreators', uid), (snapshot) => {
      this.canCreateFleets = snapshot.exists();
      this.changed();
    }, () => { this.canCreateFleets = false; this.changed(); }));
  }

  private restoreSelection() {
    if (this.fleet) return;
    const saved = localStorage.getItem(Session.selectedKey);
    const target = this.memberships.find((m) => m.id === saved)?.id ?? this.memberships[0]?.id;
    if (target) this.select(target);
  }

  select(fleetId: string) {
    if (this.fleet?.fleetId === fleetId) return;
    this.fleet?.stop();
    this.fleet = new FleetStore(fleetId, this.uid, this.email, () => this.lostAccess(fleetId));
    try { localStorage.setItem(Session.selectedKey, fleetId); } catch { /* private browsing */ }
    this.changed();
  }

  private lostAccess(fleetId: string) {
    const tidied = deleteDoc(docRefMembership(this.uid, fleetId));
    inBackground(tidied, 'Tidying up');
    tidied.then(() => wipeAfterLosingAccess()).catch(() => undefined);
    if (this.fleet?.fleetId === fleetId) {
      this.fleet.stop();
      this.fleet = undefined;
      errors.show(LOST_ACCESS);
      const next = this.memberships.find((m) => m.id !== fleetId)?.id;
      if (next) this.select(next);
    }
    this.changed();
  }

  // ---------- Signing in ----------

  async signIn(email: string, password: string) {
    try { await signInWithEmailAndPassword(fb().auth, email.trim(), password); } catch (e) { throw friendlyAuth(e); }
  }

  async signUp(email: string, password: string) {
    try {
      const result = await createUserWithEmailAndPassword(fb().auth, email.trim(), password);
      await sendEmailVerification(result.user).catch(() => undefined);
    } catch (e) { throw friendlyAuth(e); }
  }

  async resendVerification() {
    if (!this.user) return;
    try { await sendEmailVerification(this.user); } catch (e) { throw friendlyAuth(e); }
  }

  /** Reloads the user and refreshes the token so the server sees the confirmed email. */
  async refresh() {
    const user = fb().auth.currentUser;
    if (!user) return;
    await user.reload().catch(() => undefined);
    await user.getIdToken(true).catch(() => undefined);
    this.user = fb().auth.currentUser;
    this.restart();
    this.changed();
  }

  async resetPassword(email: string) {
    try { await sendPasswordResetEmail(fb().auth, email.trim()); } catch (e) { throw friendlyAuth(e); }
  }

  /** Signs out (after a warning if work would be lost) and wipes this browser's copy of the fleet's data. */
  async signOut() {
    const unsent = [
      await hasUnsentChanges() && 'changes that haven\'t been sent',
      photoQueue.pending.length > 0 && `${photoQueue.pending.length} photo(s) waiting to upload`,
    ].filter(Boolean).join(' and ');
    if (unsent && !window.confirm(`This phone has ${unsent}. Signing out now will lose them. Sign out anyway?`)) return;
    if (!unsent && !await signal.check()
      && !window.confirm("You're offline, and signing back in needs signal. Sign out anyway?")) return;
    await photoQueue.clear();
    this.fleet?.stop();
    await firebaseSignOut(fb().auth).catch(() => undefined);
    await clearBrowserCopy();
  }

  async reauthenticate(password: string) {
    const user = fb().auth.currentUser;
    if (!user?.email) throw new Error('Not signed in.');
    try {
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
    } catch (e) { throw friendlyAuth(e); }
  }

  // ---------- Creating and joining fleets ----------

  createFleet(name: string, profile: { displayName: string; phone: string }, distanceUnit: string): string {
    const fleetRef = updateRefs.newFleet();
    const fleetId = fleetRef.id;
    const trimmed = name.trim();
    const batch = writeBatch(fb().db);
    batch.set(fleetRef, {
      name: trimmed, createdBy: this.uid, createdAt: serverTimestamp(), photosEnabled: false,
      usage: { photoBytes: 0, photoCount: 0, recordCount: 0 }, distanceUnit,
    });
    batch.set(updateRefs.member(fleetId, this.uid), {
      role: 'manager', displayName: profile.displayName.trim(), seesAllVehicles: true, joinedAt: serverTimestamp(),
    });
    batch.set(updateRefs.contact(fleetId, this.uid), { email: this.email, phone: profile.phone.trim() });
    batch.set(docRefMembership(this.uid, fleetId), { fleetName: trimmed, joinedAt: serverTimestamp() });
    inBackground(batch.commit(), 'Creating fleet');

    // A starter checklist, written after the manager membership exists.
    const starter = writeBatch(fb().db);
    starter.set(updateRefs.newChecklist(fleetId), toFirestore(morningChecklist()));
    inBackground(starter.commit(), 'Creating starter checklist');
    this.fleet?.stop();
    this.fleet = undefined;
    this.select(fleetId);
    return fleetId;
  }

  accept(invite: Invite, profile: { displayName: string; phone: string }) {
    const batch = writeBatch(fb().db);
    const member: Omit<Member, 'id' | 'joinedAt'> & { joinedAt: unknown } = {
      role: invite.role, displayName: profile.displayName.trim(), seesAllVehicles: true, inviteId: invite.id,
      ...(invite.kind ? { kind: invite.kind } : {}),
      joinedAt: serverTimestamp(),
    };
    batch.set(updateRefs.member(invite.fleetId, this.uid), member);
    batch.set(updateRefs.contact(invite.fleetId, this.uid), { email: this.email, phone: profile.phone.trim() });
    batch.update(updateRefs.invite(invite.id), { status: 'accepted', acceptedBy: this.uid, respondedAt: serverTimestamp() });
    batch.set(docRefMembership(this.uid, invite.fleetId), { fleetName: invite.fleetName, joinedAt: serverTimestamp() });
    inBackground(batch.commit(), `Joining ${invite.fleetName}`);
    this.select(invite.fleetId);
  }

  decline(invite: Invite) {
    inBackground(updateDoc(updateRefs.invite(invite.id), { status: 'declined', respondedAt: serverTimestamp() }),
      'Declining invite');
  }

  /** Leaves a fleet. Past inspections stay in the fleet's records. Needs a connection. */
  async leave(fleetId: string) {
    const members = (await getDocsFromServer(P.members(fleetId))).docs.map((d) => docData<Member>(d));
    const fleet = docData<Fleet>(await getDocFromServer(P.fleet(fleetId)));
    if (isOnlyOwner(this.uid, fleet, members)) {
      throw new Error("You're the only owner. Make someone else an owner before leaving.");
    }
    if (members.length === 1) await deleteFleetData(fleetId);
    const batch = writeBatch(fb().db);
    if (members.length > 1 && fleet.ownerUids?.includes(this.uid)) batch.update(P.fleet(fleetId), { ownerUids: arrayRemove(this.uid) });
    batch.delete(updateRefs.contact(fleetId, this.uid));
    batch.delete(updateRefs.member(fleetId, this.uid));
    batch.delete(docRefMembership(this.uid, fleetId));
    await batch.commit();
    if (this.fleet?.fleetId === fleetId) {
      this.fleet.stop();
      this.fleet = undefined;
      try { localStorage.removeItem(Session.selectedKey); } catch { /* ignore */ }
      this.changed();
    }
  }

  /** Removes the person from every fleet, deletes their data and their login. Needs a connection. */
  async deleteAccount(password: string) {
    await this.reauthenticate(password);
    for (const membership of this.memberships) {
      const members = (await getDocsFromServer(P.members(membership.id))).docs.map((d) => docData<Member>(d));
      const fleet = docData<Fleet>(await getDocFromServer(P.fleet(membership.id)));
      if (isOnlyOwner(this.uid, fleet, members)) {
        throw new Error(`You're the only owner of ${membership.fleetName}. Make someone else an owner first.`);
      }
    }
    for (const membership of [...this.memberships]) await this.leave(membership.id);
    for (const device of (await getDocs(P.devices(this.uid))).docs) await deleteDoc(device.ref);
    await deleteDoc(P.user(this.uid)).catch(() => undefined);
    const user = fb().auth.currentUser;
    if (user) await deleteUser(user);
    await clearBrowserCopy();
  }
}

const updateRefs = {
  newFleet: () => _doc(P.fleets()),
  member: (f: string, uid: string) => _doc(P.members(f), uid),
  contact: (f: string, uid: string) => _doc(P.contacts(f), uid),
  invite: (id: string) => _doc(P.invites(), id),
  newChecklist: (f: string) => _doc(_collection(fb().db, 'fleets', f, 'checklists')),
};

const docRefMembership = (uid: string, fleetId: string) => _doc(P.memberships(uid), fleetId);

const LOST_ACCESS = 'You no longer have access to that fleet.';

/**
 * Someone removed from a fleet shouldn't keep its records and photos on their phone. The saved copy
 * can't be cleared for one fleet only, so any other fleets download again. Skipped if other work is
 * still waiting to be sent.
 */
async function wipeAfterLosingAccess() {
  if (photoQueue.pending.length || await hasUnsentChanges()) return;
  try { sessionStorage.setItem('lostAccess', '1'); } catch { /* storage unavailable */ }
  await clearBrowserCopy();
}

async function clearBrowserCopy() {
  try {
    await terminate(fb().db);
    await clearIndexedDbPersistence(fb().db);
  } catch { /* not fatal */ }
  await savedPhotos.clear();
  await clearDraftPhotos().catch(() => undefined);
  const jokes = jokesOn();
  try { localStorage.clear(); } catch { /* ignore */ }
  setJokesOn(jokes);
  window.location.replace(window.location.pathname.startsWith('/') ? '/' : window.location.pathname);
}

export function friendlyAuth(error: unknown): Error {
  const code = (error as { code?: string })?.code ?? '';
  const message = (() => {
    switch (code) {
      case 'auth/wrong-password': case 'auth/invalid-credential': case 'auth/user-not-found':
        return "That email and password don't match. New here? Tap Create Account. Forgot your password? Tap Forgot password.";
      case 'auth/user-disabled':
        return "This account has been turned off. Contact tailgatelabshr@icloud.com if you think that's a mistake.";
      case 'auth/operation-not-allowed':
        return "Email sign-in isn't turned on for this app yet. Contact tailgatelabshr@icloud.com.";
      case 'auth/email-already-in-use': return 'An account with that email already exists. Try signing in.';
      case 'auth/invalid-email': return "That doesn't look like a valid email address.";
      case 'auth/weak-password': return 'Use a password with at least 6 characters.';
      case 'auth/network-request-failed': return 'No connection. Signing in needs internet.';
      case 'auth/too-many-requests': return 'Too many attempts. Wait a few minutes and try again.';
      case 'auth/requires-recent-login': return 'For security, enter your password again.';
      default: return (error as Error)?.message ?? 'Something went wrong.';
    }
  })();
  return new Error(message);
}

export const session = new Session();
export type { Role };
