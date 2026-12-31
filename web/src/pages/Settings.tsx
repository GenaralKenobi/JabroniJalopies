import { useEffect, useRef, useState } from 'react';
import { Banner, Empty, Field, Page, Row, Section, ToggleRow, confirmAction, fromDateInput, toDateInput, useChanged, useFleet, useOnline, useSafeNavigate, useUnsavedChanges } from '../ui/kit';
import { Icon } from '../ui/icons';
import { session } from '../data/session';
import { friendlyError, notices } from '../data/store';
import { VehicleThumb } from './common';
import { photoQueue } from '../data/photos';
import { onSnapshot } from 'firebase/firestore';
import { connectDropbox, copyToDropboxNow, disconnectDropbox, dropboxLink, type DropboxStatus } from '../data/dropbox';
import { docData } from '../data/convert';
import { jokesOn, setJokesOn } from '../logic/jokes';
import { P } from '../data/paths';
import { makeFleetCopy, saveFile, type FleetCopy } from '../data/fleetCopy';
import { useObservable } from '../data/store';
import {
  deleteRecordsBefore, renameFleet, restoreVehicle, setChecklistReminder, setDistanceUnit, setPhotosEnabled, updateMyProfile,
} from '../data/actions';
import { BYTES_PER_RECORD, DATABASE_ALLOWANCE, PHOTO_ALLOWANCE, RESTORE_DAYS, addYears, dayAndTime, daysToRestore, formatBytes } from '../logic/logic';
import { vehicleName } from '../logic/model';
import { levelName } from '../logic/abilities';

const SUPPORT = 'https://genaralkenobi.github.io/JabroniJalopies/';

export function SettingsPage() {
  const fleet = useFleet();
  const navigate = useSafeNavigate();
  useObservable(photoQueue);
  const [jokes, setJokes] = useState(jokesOn);
  const contact = fleet.contacts[fleet.uid];
  const usage = fleet.fleet?.usage ?? {};
  const usageLevel = Math.max((usage.photoBytes ?? 0) / PHOTO_ALLOWANCE, ((usage.recordCount ?? 0) * BYTES_PER_RECORD) / DATABASE_ALLOWANCE);
  const days = fleet.fleet?.checklistReminderDays;

  async function leave() {
    if (!confirmAction(`Leave ${fleet.fleet?.name ?? 'this fleet'}? Your past checklists stay in the fleet's records. It needs a connection.`)) return;
    try {
      await session.leave(fleet.fleetId);
      navigate('/');
    } catch (e) { window.alert((e as Error).message); }
  }

  return (
    <Page title="Settings">
      <Section header={`Your Profile in ${fleet.fleet?.name ?? 'This Fleet'}`}>
        <Row to="/settings/profile">
          {fleet.me?.displayName}
          <div className="caption">{levelName(fleet.myLevel)} · {contact?.email ?? fleet.email}</div>
        </Row>
      </Section>

      <Section header="Fleet">
        <Row value={fleet.fleet?.name}>Fleet</Row>
        <Row to="/settings/members" value={fleet.members.length}>Members</Row>
        <Row to="/settings/fleets">Switch or Join Fleet</Row>
        <Row className="destructive" onClick={leave} chevron={false}>Leave Fleet</Row>
      </Section>

      {(fleet.isManager || fleet.can('editChecklists') || fleet.can('editEquipment')) && (
        <Section header="Manage">
          {fleet.can('editChecklists') && <Row to="/settings/checklists" value={fleet.checklists.length}>Checklists</Row>}
          {(fleet.isManager || fleet.can('editEquipment')) && <>
            <Row to="/settings/equipment" value={fleet.equipment.length}>Chainsaws &amp; Ropes</Row>
            <Row to="/settings/chains">Chain Totals</Row>
          </>}
          {fleet.isManager && <>
            <ToggleRow label="Defect Photos" checked={fleet.photosEnabled} onChange={(v) => setPhotosEnabled(fleet, v)} />
            <Row to="/settings/deleted" value={fleet.deletedVehicles.length || undefined}>Recently Deleted</Row>
            <Row to="/settings/storage" value={usageLevel >= 0.8 ? <span className="orange"><Icon name="warning" /></span> : undefined}>Data &amp; Storage</Row>
            <Field label="Distance">
              <select value={fleet.fleetUnit} onChange={(e) => setDistanceUnit(fleet, e.target.value as 'mi' | 'km')}>
                <option value="mi">Miles</option><option value="km">Kilometers</option>
              </select>
            </Field>
            <Row onClick={() => {
              const name = window.prompt('Fleet name', fleet.fleet?.name ?? '');
              if (name?.trim()) renameFleet(fleet, name);
            }} chevron={false} className="accent">Rename Fleet</Row>
          </>}
        </Section>
      )}
      {fleet.isManager && (
        <Section header="Daily Checklist Reminder" footer="A notification on everyone's iPhone app at this time (the website can't send notifications). Leave the time empty to turn it off.">
          <Field label="Time">
            <input type="time" className="right" value={fleet.fleet?.checklistReminderTime ?? ''}
              onChange={(e) => setChecklistReminder(fleet, e.target.value || undefined, days ?? [1, 2, 3, 4, 5, 6, 7])} />
          </Field>
          {fleet.fleet?.checklistReminderTime && (
            <div className="inline-actions">
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((label, i) => {
                const day = i + 1;
                const on = !days || days.includes(day);
                return (
                  <button key={i} className={`btn small ${on ? '' : 'secondary'}`} aria-pressed={on} onClick={() => {
                    const current = days ?? [1, 2, 3, 4, 5, 6, 7];
                    const next = on ? current.filter((d) => d !== day) : [...current, day];
                    if (next.length) setChecklistReminder(fleet, fleet.fleet?.checklistReminderTime, next);
                  }}>{label}</button>
                );
              })}
            </div>
          )}
        </Section>
      )}

      <Section footer="Shows a joke when a checklist passes with nothing wrong, and when there are no open defects. This device only.">
        <ToggleRow label="Jokes" checked={jokes} onChange={(on) => { setJokesOn(on); setJokes(on); }} />
      </Section>

      <Section header="Account">
        <Row value={session.email}>Signed in as</Row>
        <Row onClick={() => window.open(SUPPORT, '_blank')} icon="help">Help &amp; Support</Row>
        <Row onClick={() => window.open(`${SUPPORT}privacy`, '_blank')} icon="hand">Privacy Policy</Row>
        <Row onClick={() => session.signOut()} chevron={false} className="accent">Sign Out</Row>
        <Row to="/settings/delete-account" className="destructive">Delete Account</Row>
      </Section>

      <Section header="About" footer="Jabroni Jalopies helps you record inspections and problems. It doesn't replace inspections required by law, or your company's safety procedures.">
        <Row value="Website">Jabroni Jalopies</Row>
        <Row onClick={() => window.open('/licenses.txt', '_blank')}>Open-Source Licenses</Row>
        <div className="row"><span className="caption">Made by Tailgate Labs</span></div>
      </Section>
    </Page>
  );
}

/** Trucks deleted in the last 30 days, with everything on them kept. */
export function RecentlyDeletedPage() {
  const fleet = useFleet();
  if (!fleet.isManager) return <Page back title="Recently Deleted"><Empty title="Managers only" /></Page>;
  return (
    <Page back title="Recently Deleted" inlineTitle>
      <h1 className="page-title" style={{ fontSize: 26 }}>Recently Deleted</h1>
      {fleet.deletedVehicles.length === 0 ? (
        <Empty icon="trash" title="Nothing Deleted">Deleted vehicles stay here for {RESTORE_DAYS} days, so they can be restored.</Empty>
      ) : (
        <Section footer={`Restoring brings back a vehicle's checklists, defects, photos and service history. After ${RESTORE_DAYS} days it's erased for good.`}>
          {fleet.deletedVehicles.map((v) => {
            const days = daysToRestore(v.deletedAt ?? new Date());
            return (
              <div className="row" key={v.id}>
                <VehicleThumb vehicle={v} />
                <span className="grow stack">
                  <span className="strong">{vehicleName(v)}</span>
                  <span className="caption">Deleted by {v.deletedByName ?? 'a manager'}{v.deletedAt ? `, ${dayAndTime(v.deletedAt)}` : ''}</span>
                  <span className={`caption ${days <= 5 ? 'orange' : ''}`}>{days === 0 ? 'Being erased soon' : `${days} day${days === 1 ? '' : 's'} left`}</span>
                </span>
                <button className="btn small secondary" disabled={!fleet.can('editTrucks')} onClick={() => {
                  restoreVehicle(fleet, v);
                  notices.show(`${vehicleName(v)} restored`);
                }}>Restore<span className="visually-hidden"> {vehicleName(v)}</span></button>
              </div>
            );
          })}
        </Section>
      )}
    </Page>
  );
}

export function ProfilePage() {
  const fleet = useFleet();
  const navigate = useSafeNavigate();
  const [name, setName] = useState(fleet.me?.displayName ?? '');
  const [phone, setPhone] = useState(fleet.contacts[fleet.uid]?.phone ?? '');
  const saving = useUnsavedChanges(useChanged([name, phone]));
  return (
    <Page back title="Your Profile" inlineTitle>
      <h1 className="page-title" style={{ fontSize: 26 }}>Your Profile</h1>
      <Section footer="Your name is shown to the fleet. Your phone number and email are only visible to managers.">
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>
        <Field label="Phone"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" autoComplete="tel" /></Field>
      </Section>
      <Section plain><button className="btn" disabled={!name.trim()} onClick={() => { saving(); updateMyProfile(fleet, name, phone); navigate(-1); }}>Save</button></Section>
    </Page>
  );
}

export function DeleteAccountPage() {
  const [password, setPassword] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const online = useOnline();
  return (
    <Page back title="Delete Account" inlineTitle>
      <h1 className="page-title" style={{ fontSize: 26 }}>Delete Account</h1>
      <Section footer="This removes you from every fleet and deletes your login, profile and contact details. Checklists and reports you submitted stay in each fleet's records. If you're the only owner of a fleet with other members, make someone else an owner first. This can't be undone and needs a connection.">
        <Field><input type="password" placeholder="Your password" aria-label="Your password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      </Section>
      {error && <Banner color="red">{error}</Banner>}
      <Section plain>
        <button className="btn red" disabled={!password || working || !online} onClick={async () => {
          if (!confirmAction('Delete your account permanently?')) return;
          setWorking(true);
          setError(undefined);
          try { await photoQueue.clear(); await session.deleteAccount(password); } catch (e) { setError((e as Error).message); }
          setWorking(false);
        }}>{working ? 'Deleting…' : 'Delete My Account'}</button>
      </Section>
    </Page>
  );
}

export function DataStoragePage() {
  const fleet = useFleet();
  const online = useOnline();
  const [cutoff, setCutoff] = useState(addYears(new Date(), -3));
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<string>();
  const usage = fleet.fleet?.usage ?? {};
  const photoBytes = Math.max(0, usage.photoBytes ?? 0);
  const records = Math.max(0, usage.recordCount ?? 0);
  const dbBytes = records * BYTES_PER_RECORD;
  const photoFraction = photoBytes / PHOTO_ALLOWANCE;
  const dbFraction = dbBytes / DATABASE_ALLOWANCE;
  const worst = Math.max(photoFraction, dbFraction);
  const bar = (fraction: number) => (
    <div style={{ height: 6, background: 'var(--field)', borderRadius: 3, marginTop: 6 }}>
      <div style={{ width: `${Math.min(100, fraction * 100)}%`, height: '100%', borderRadius: 3, background: fraction >= 0.95 ? 'var(--red)' : fraction >= 0.8 ? 'var(--warning)' : 'var(--accent)' }} />
    </div>
  );
  return (
    <Page back title="Data & Storage" inlineTitle>
      <h1 className="page-title" style={{ fontSize: 26 }}>Data &amp; Storage</h1>
      {worst >= 0.8 && <Banner color={worst >= 0.95 ? 'red' : 'orange'}>{worst >= 0.95 ? 'Storage is nearly at the free allowance. Delete old records or expect small charges.' : 'Storage is over 80% of the free allowance. Consider deleting old records.'}</Banner>}
      <Section header="Usage" footer="Compared with Firebase's free allowances. Record size is an estimate.">
        <div className="pad"><div>Photos</div><div className="caption">{usage.photoCount ?? 0} photos · {formatBytes(photoBytes)} of {formatBytes(PHOTO_ALLOWANCE)}</div>{bar(photoFraction)}</div>
        <div className="pad"><div>Records</div><div className="caption">{records} records · about {formatBytes(dbBytes)} of {formatBytes(DATABASE_ALLOWANCE)}</div>{bar(dbFraction)}</div>
      </Section>
      <Section><div className="row"><span className="subtitle"><Icon name="history" /> Records are deleted automatically 5 years after they're created (defects: 5 years after they're closed).</span></div></Section>
      {fleet.isOwner && <DownloadCopySection photoBytes={photoBytes} />}
      {fleet.isOwner && <DropboxSection />}
      {fleet.isOwner && (
        <Section footer="Puts back records and photos that were deleted or changed by mistake, from a Dropbox copy or one you made here.">
          <Row to="/settings/restore">Restore From a Copy</Row>
        </Section>
      )}
      {fleet.isOwner && <Section header="Free Up Space" footer={online ? 'Deletes completed checklists, closed defects with their photos, reviewed service records, chain logs and reviewed rope changes from before this date. Open defects and anything awaiting approval are kept.' : 'Needs a connection.'}>
        <Field label="Delete before"><input type="date" className="right" max={toDateInput(new Date())} value={toDateInput(cutoff)} onChange={(e) => { const d = fromDateInput(e.target.value); if (d) setCutoff(d); }} /></Field>
        <Row className="destructive" chevron={false} disabled={working || !online} onClick={async () => {
          if (!confirmAction(`Permanently delete records from before ${cutoff.toLocaleDateString()}? This can't be undone.`)) return;
          setWorking(true);
          try {
            const total = await deleteRecordsBefore(fleet, cutoff);
            setResult(total ? `Deleted ${total} record${total === 1 ? '' : 's'}.` : 'Nothing to delete before that date.');
          } catch (e) { setResult(`Couldn't finish. ${friendlyError(e)}`); }
          setWorking(false);
        }}>{working ? 'Deleting…' : 'Delete Old Records'}</Row>
        {result && <div className="row"><span className="subtitle">{result}</span></div>}
      </Section>}
    </Page>
  );
}

/** "Download a Copy": every record and photo in the open fleet, as one zip the manager keeps. */
function DownloadCopySection({ photoBytes }: { photoBytes: number }) {
  const fleet = useFleet();
  const online = useOnline();
  const [photos, setPhotos] = useState(true);
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<string>();
  const [copy, setCopy] = useState<FleetCopy>();
  const running = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => running.current?.abort(), []);

  async function make() {
    const controller = new AbortController();
    running.current = controller;
    setCopy(undefined);
    setError(undefined);
    setProgress('Reading records…');
    try {
      const made = await makeFleetCopy(fleet.fleetId, photos, controller.signal, setProgress);
      setCopy(made);
    } catch (e) {
      if (!controller.signal.aborted) setError(`Couldn't make the copy. ${friendlyError(e)}`);
    }
    if (running.current === controller) setProgress(undefined);
  }

  const s = copy?.summary;
  const left = s && s.photosWanted ? s.missingPhotos + s.notUploaded : 0;
  return (
    <Section header="Your Own Copy" footer={online
      ? `Makes one zip file of everything in ${fleet.fleet?.name ?? 'this fleet'}: spreadsheets of every record, plus photos of problems. Keep it anywhere, such as Dropbox. It includes contact details and costs, so keep it private. Stay on this page until it's ready.${photos && photoBytes > 500_000_000 ? ' With this many photos, a computer on Wi-Fi works best.' : ''}`
      : 'Needs a connection.'}>
      <ToggleRow label="Include Photos" detail={photoBytes ? `About ${formatBytes(photoBytes)}` : undefined} checked={photos} disabled={!!progress}
        onChange={(v) => { setPhotos(v); setCopy(undefined); }} />
      {progress
        ? <Row className="accent" chevron={false} onClick={() => { running.current?.abort(); setProgress(undefined); }} value="Cancel">{progress}</Row>
        : <Row className="accent" chevron={false} disabled={!online} onClick={make}>{copy ? 'Make a New Copy' : 'Make a Copy'}</Row>}
      {copy && s && (
        <>
          <div className="row"><span className="subtitle">
            Ready: {s.records} records{s.photosWanted ? ` and ${s.photos} photo${s.photos === 1 ? '' : 's'}` : ''}, {formatBytes(copy.file.size)}.
            {left > 0 && ` ${left} photo${left === 1 ? '' : 's'} couldn't be included; Read Me.txt in the copy says why.`}
          </span></div>
          <div className="pad"><button className="btn" onClick={() => saveFile(copy.file)}>Save Copy</button></div>
        </>
      )}
      {error && <div className="row"><span className="subtitle">{error}</span></div>}
    </Section>
  );
}

/** Nightly copies to a manager's Dropbox. The copying itself happens on the server, not in this browser. */
function DropboxSection() {
  const fleet = useFleet();
  const online = useOnline();
  const [status, setStatus] = useState<DropboxStatus>();
  const [loaded, setLoaded] = useState(false);
  const [link, setLink] = useState<string>();
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<string>();
  useEffect(() => onSnapshot(P.dropboxStatus(fleet.fleetId), (snapshot) => {
    setStatus(snapshot.exists() ? docData<DropboxStatus>(snapshot) : undefined);
    if (snapshot.exists()) setMessage(undefined);
    setLoaded(true);
  }, () => setLoaded(false)), [fleet.fleetId]);

  async function run(action: () => Promise<unknown>, done?: string) {
    setWorking(true);
    setMessage(undefined);
    try { await action(); setMessage(done); } catch (e) { setMessage(friendlyError(e)); }
    setWorking(false);
  }

  if (!loaded) return null;
  // A copy that stopped without finishing leaves "running" behind; the server allows itself 10 minutes.
  const running = status?.state === 'running' && Date.now() - (status.startedAt?.getTime() ?? 0) < 10 * 60_000;
  const time = (d: Date) => d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <Section header="Automatic Dropbox Copy" footer={status
      ? `Copies every night to Dropbox${status.folder ? `, in Apps → your app's folder → ${status.folder.slice(1)}` : ''}. Daily copies go back a month, in case something is deleted by mistake.`
      : 'Copies all of this fleet\'s records and new photos of problems to your Dropbox every night. It can only see its own folder there. The copy includes contact details and costs.'}>
      {status ? (
        <>
          <div className="row"><span className="subtitle">
            {running ? 'Copying now…' : status.lastSuccessAt ? `Last copy: ${time(status.lastSuccessAt)}. ${status.records ?? 0} records, ${status.photos ?? 0} photo${status.photos === 1 ? '' : 's'}.` : 'No copy finished yet.'}
            {!!status.photosWaiting && ` ${status.photosWaiting} photos still to send.`}
            {status.connectedByName && ` Connected by ${status.connectedByName}.`}
          </span></div>
          {!running && status.state === 'error' && status.error && <div className="row"><span className="subtitle"><Icon name="warning" /> {status.error}</span></div>}
          <Row className="accent" chevron={false} disabled={working || running || !online} onClick={() => run(() => copyToDropboxNow(fleet.fleetId), 'Starting a copy…')}>Copy Now</Row>
          <Row className="destructive" chevron={false} disabled={working || !online} onClick={() => {
            if (confirmAction('Stop copying to Dropbox? Files already there stay, and the other managers are told.')) run(() => disconnectDropbox(fleet.fleetId));
          }}>Disconnect Dropbox</Row>
        </>
      ) : link ? (
        <>
          <div className="row"><a className="accent" href={link} target="_blank" rel="noreferrer">1. Open Dropbox, tap Allow and copy the code</a></div>
          <Field label="2. Code"><input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste it here" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} /></Field>
          <div className="pad"><button className="btn" disabled={!code.trim() || working || !online} onClick={() => run(async () => {
            await connectDropbox(fleet.fleetId, fleet.uid, code);
            setCode('');
            setLink(undefined);
          }, 'Connected. The first copy starts in a minute or so.')}>{working ? 'Connecting…' : 'Connect'}</button></div>
        </>
      ) : (
        <Row className="accent" chevron={false} disabled={working || !online} onClick={() => run(async () => setLink(await dropboxLink()))}>Connect Dropbox</Row>
      )}
      {message && <div className="row"><span className="subtitle">{message}</span></div>}
    </Section>
  );
}
