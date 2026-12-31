import { useEffect, useMemo, useRef, useState } from 'react';
import { doc, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { useParams } from 'react-router-dom';
import { docData } from '../data/convert';
import { P } from '../data/paths';
import {
  UNDO_DAYS, confirmRestore, hasStopped, isBusy, loadPreview, openPicked, photosInZip, restoreFiles, startRestore, undoRestore, type Restore,
} from '../data/restore';
import { friendlyError } from '../data/store';
import type { RestoreFile, RestoreItem, RestorePreview } from '../logic/restore';
import { Banner, Empty, Page, Row, Section, Spinner, ToggleRow, useFleet, useOnline, useSafeNavigate } from '../ui/kit';

// Settings > Data & Storage > Restore From a Copy. Website only, managers only.

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const time = (d?: Date) => d?.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) ?? 'Just now';

function outcome(r: Restore) {
  if (hasStopped(r)) return 'Stopped before it finished';
  if (isBusy(r)) return 'Working…';
  if (r.status === 'failed') return "Didn't work";
  if (r.status === 'ready') return 'Not put back yet';
  const parts = [r.added && `${r.added.toLocaleString()} put back`, r.replaced && `${r.replaced.toLocaleString()} replaced`].filter(Boolean);
  return parts.join(', ') || 'Nothing changed';
}

export function RestorePage() {
  const fleet = useFleet();
  const online = useOnline();
  const navigate = useSafeNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const [past, setPast] = useState<Restore[]>([]);
  useEffect(() => {
    if (!fleet.isManager) return;
    return onSnapshot(query(P.restores(fleet.fleetId), orderBy('requestedAt', 'desc'), limit(20)),
      (snapshot) => setPast(snapshot.docs.map((d) => docData<Restore>(d))), () => undefined);
  }, [fleet.fleetId, fleet.isManager]);

  async function pick(file?: File) {
    if (!file) return;
    setWorking(true);
    setError(undefined);
    try { navigate(`/settings/restore/${await startRestore(fleet, file)}`); } catch (e) { setError(friendlyError(e)); setWorking(false); }
  }

  if (!fleet.isManager) return <Page back title="Restore From a Copy" inlineTitle><Empty title="Only managers can restore records." /></Page>;
  return (
    <Page back title="Restore From a Copy" inlineTitle>
      <h1 className="page-title" style={{ fontSize: 26 }}>Restore From a Copy</h1>
      <Section header="How It Works" footer={online ? "Nothing changes until you've seen the list and tapped Put Back. Nothing in the app is ever deleted by this." : 'Needs a connection.'}>
        <div className="row"><span className="icon">1</span><span className="grow">Get a zip from Dropbox<div className="caption">Apps → your app's folder → {fleet.fleet?.name} → Daily Copies. Pick the last day everything was right. For older ones, use Monthly Copies.</div></span></div>
        <div className="row"><span className="icon">2</span><span className="grow">Choose it here<div className="caption">You'll see what's missing or different in the app since then.</div></span></div>
        <div className="row"><span className="icon">3</span><span className="grow">Pick what to put back<div className="caption">One problem, one truck or everything.</div></span></div>
        <div className="pad">
          <button className="btn" disabled={!online || working} onClick={() => input.current?.click()}>{working ? 'Sending the copy…' : 'Choose a Zip'}</button>
          <input ref={input} type="file" className="hidden-file" accept=".zip,.json,application/zip,application/json" aria-label="Copy"
            onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </Section>
      {error && <Banner color="red">{error}</Banner>}
      {past.length > 0 && (
        <Section header="Past Restores" footer="Every restore stays listed here, and managers get an alert when records are put back.">
          {past.map((r) => (
            <Row key={r.id} to={`/settings/restore/${r.id}`}>{r.fileName}<div className="caption">{time(r.requestedAt)} by {r.requestedByName} · {outcome(r)}</div></Row>
          ))}
        </Section>
      )}
    </Page>
  );
}

export function RestoreReviewPage() {
  const { restoreId = '' } = useParams();
  const fleet = useFleet();
  const [restore, setRestore] = useState<Restore | null>();
  const [preview, setPreview] = useState<RestorePreview>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!fleet.isManager) return;
    return onSnapshot(doc(P.restores(fleet.fleetId), restoreId),
      (snapshot) => setRestore(snapshot.exists() ? docData<Restore>(snapshot) : null), (e) => setError(friendlyError(e)));
  }, [fleet.fleetId, fleet.isManager, restoreId]);
  const hasList = restore?.status === 'ready' || restore?.status === 'done';
  useEffect(() => {
    if (!hasList) return;
    let current = true;
    setPreview(undefined);
    loadPreview(fleet.fleetId, restoreId).then((p) => { if (current) setPreview(p); }, () => {
      if (current) setError('The list of this restore is no longer available. Lists are kept for 30 days.');
    });
    return () => { current = false; };
  }, [hasList, restore?.status, fleet.fleetId, restoreId]);

  const stopped = !!restore && hasStopped(restore);
  return (
    <Page back="/settings/restore" title="Restore From a Copy" inlineTitle>
      {!fleet.isManager || restore === null ? <Empty title="This restore isn't available." />
        : !restore || (isBusy(restore) && !stopped) ? (
          error ? <Banner color="red">{error}</Banner> : (
            <div className="empty" style={{ paddingTop: 0 }}>
              <Spinner />
              <h2>{restore && ['confirmed', 'restoring'].includes(restore.status) ? 'Putting records back…' : 'Comparing the copy with the app…'}</h2>
              <p>This usually takes less than a minute. It carries on if you leave this page.</p>
            </div>
          )
        ) : (
          <>
            <h1 className="page-title" style={{ fontSize: 26, overflowWrap: 'anywhere' }}>{restore.fileName}</h1>
            <div className="page-subtitle">{time(restore.requestedAt)} by {restore.requestedByName}</div>
            {(stopped || restore.status === 'failed') && (
              <>
                <Banner color="red">{stopped ? 'This stopped before it finished. Choose the zip again to carry on; what was already put back stays.' : restore.error}</Banner>
                <Section><Row to="/settings/restore">Choose a Zip</Row></Section>
              </>
            )}
            {error && <Banner color="red">{error}</Banner>}
            {restore.status === 'ready' && !error && (preview ? <Choose restore={restore} preview={preview} /> : <Spinner />)}
            {restore.status === 'done' && <Done restore={restore} preview={preview} />}
          </>
        )}
    </Page>
  );
}

/** The truck or equipment document an item is kept under: vehicles/truck-3/defects/d1 → vehicles/truck-3. */
const parentOf = (id: string) => id.split('/').slice(0, 2).join('/');

function Choose({ restore, preview }: { restore: Restore; preview: RestorePreview }) {
  const fleet = useFleet();
  const online = useOnline();
  const { items, files, people } = preview;
  const [chosen, setChosen] = useState(() => new Set(items
    // Undoing starts with the records that restore replaced.
    .filter((i) => (restore.undoOf ? i.restoreId === restore.undoOf : i.state === 'missing')).map((i) => i.id)));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  // Asked on the page, not with window.confirm: some browsers inside other apps never show that, and the button would seem dead.
  const [asking, setAsking] = useState(false);
  const missing = useMemo(() => new Map(items.filter((i) => i.state === 'missing').map((i) => [i.id, i])), [items]);
  // A missing truck comes back with anything that belongs to it.
  const needed = useMemo(() => new Set([...chosen].filter((id) => parentOf(id) !== id && missing.has(parentOf(id))).map(parentOf)), [chosen, missing]);
  const all = new Set([...chosen, ...needed]);
  const replacing = items.filter((i) => i.state === 'changed' && all.has(i.id)).length;

  const set = (ids: string[], on: boolean) => {
    setAsking(false);
    setChosen((before) => {
      const next = new Set(before);
      for (const id of ids) if (on) next.add(id); else next.delete(id);
      return next;
    });
  };

  async function putBack() {
    setAsking(false);
    setWorking(true);
    setError(undefined);
    try { await confirmRestore(fleet, restore.id, [...all]); } catch (e) { setError(friendlyError(e)); setWorking(false); }
  }

  const groups = (state: RestoreItem['state']) => {
    const owners = new Map<string, RestoreItem[]>();
    for (const item of items) if (item.state === state) {
      // Two trucks can have the same name, so they're told apart by where they're kept.
      const key = item.id.startsWith('checklists/') ? 'checklists' : parentOf(item.id);
      owners.set(key, [...(owners.get(key) ?? []), item]);
    }
    return [...owners];
  };
  const sections = (state: RestoreItem['state']) => groups(state).map(([key, list]) => (
    <Group key={key} items={list} chosen={all} needed={needed} onChange={set} />
  ));

  if (!items.length && !files.length) {
    return <Empty icon="✓" title="Nothing to put back"><p>Everything in this copy is still in the app, just as it was.</p></Empty>;
  }
  return (
    <>
      {missing.size > 0 && (
        <>
          <div className="section-header">Missing from the app ({missing.size.toLocaleString()})</div>
          {sections('missing')}
        </>
      )}
      {items.length > 0 && !missing.size && !restore.undoOf && <Banner color="blue">Nothing in this copy is missing from the app. Some records are different now.</Banner>}
      {items.length > missing.size && (
        <>
          <div className="section-header">Changed since the copy ({(items.length - missing.size).toLocaleString()})</div>
          <div className="section-footer" style={{ margin: '0 16px 10px' }}>Most of these are everyday work. Only turn on what should go back to how it was.</div>
          {sections('changed')}
        </>
      )}
      {!items.length && <Banner color="blue">Every record is still in the app, but {count(files.length, 'photo or receipt is', 'photos and receipts are')} missing.</Banner>}
      {people.length > 0 && (
        <Section footer="People aren't put back by a copy, so nobody gets in without a manager knowing.">
          <Row to="/settings/invite">Invite people again<div className="caption">No longer in the fleet: {people.join(', ')}</div></Row>
        </Section>
      )}
      {error && <Banner color="red">{error}</Banner>}
      {asking ? (
        <>
          <Banner color="orange">{count(replacing, 'record')} in the app will be replaced with the older version from the copy. You can undo this for {UNDO_DAYS} days.</Banner>
          <div className="btn-row" style={{ margin: '0 16px 22px' }}>
            <button className="btn secondary" onClick={() => setAsking(false)}>Cancel</button>
            <button className="btn" disabled={!online} onClick={putBack}>Replace</button>
          </div>
        </>
      ) : (
        <Section plain footer={!online ? 'Needs a connection.' : items.length > 0 && !all.size ? 'Turn on what should go back.' : items.length > 0 && files.length > 0 ? 'Missing photos and receipts come next.' : undefined}>
          <button className="btn" disabled={working || !online || (items.length > 0 && !all.size)} onClick={() => (replacing ? setAsking(true) : void putBack())}>
            {working ? 'Starting…' : !items.length ? 'Continue to Photos' : all.size ? `Put Back ${count(all.size, 'Record')}` : 'Nothing Chosen'}
          </button>
        </Section>
      )}
    </>
  );
}

/** One truck's (or saw's) items, with a switch for all of them. */
function Group({ items, chosen, needed, onChange }: {
  items: RestoreItem[]; chosen: Set<string>; needed: Set<string>; onChange: (ids: string[], on: boolean) => void;
}) {
  const [open, setOpen] = useState(items.length <= 5);
  const on = items.filter((i) => chosen.has(i.id)).length;
  if (items.length === 1) {
    const [item] = items;
    return (
      <Section>
        <ToggleRow label={<span className="strong">{item.owner}</span>} checked={chosen.has(item.id)}
          detail={<><div className="wrap" style={{ color: 'var(--text)' }}>{item.label}</div>{item.changes?.map((c) => <div key={c} className="wrap">{c}</div>)}</>}
          onChange={(v) => onChange([item.id], v)} />
      </Section>
    );
  }
  return (
    <Section>
      <ToggleRow label={<span className="strong">{items[0].owner}</span>} detail={`${on} of ${items.length} chosen`} checked={on === items.length}
        onChange={(v) => onChange(items.map((i) => i.id), v)} />
      {open ? items.map((item) => (
        <ToggleRow key={item.id} label={<span className="wrap">{item.label}</span>} checked={chosen.has(item.id)} disabled={needed.has(item.id)}
          detail={needed.has(item.id) ? 'Needed for its records below' : item.changes?.map((c) => <div key={c} className="wrap">{c}</div>)}
          onChange={(v) => onChange([item.id], v)} />
      )) : <Row className="accent" chevron={false} onClick={() => setOpen(true)}>Show All {items.length}</Row>}
    </Section>
  );
}

function Done({ restore, preview }: { restore: Restore; preview?: RestorePreview }) {
  const fleet = useFleet();
  const online = useOnline();
  const navigate = useSafeNavigate();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const canUndo = !!restore.replaced && !!restore.doneAt && Date.now() - restore.doneAt.getTime() < UNDO_DAYS * 86_400_000;
  const total = (restore.added ?? 0) + (restore.replaced ?? 0);
  return (
    <>
      <Banner color={restore.failed ? 'orange' : 'green'}>
        {total ? `Done. ${[restore.added && `${count(restore.added, 'missing record is', 'missing records are')} back`, restore.replaced && `${count(restore.replaced, 'record')} replaced with the older version`].filter(Boolean).join(', ')}.` : 'No records needed putting back.'}
        {!!restore.failed && ` ${count(restore.failed, 'record')} couldn't be saved. Choose the zip again to try those.`}
      </Banner>
      {!!preview?.files.length && <Photos restoreId={restore.id} files={preview.files} />}
      {canUndo && (
        <Section footer="Shows the records this replaced, so you can put the newer versions back. Records it added stay.">
          <Row className="accent" chevron={false} disabled={working || !online} onClick={async () => {
            setWorking(true);
            try { navigate(`/settings/restore/${await undoRestore(fleet, restore)}`); } catch (e) { setError(friendlyError(e)); }
            setWorking(false);
          }}>Undo Replaced Records</Row>
        </Section>
      )}
      {error && <Banner color="red">{error}</Banner>}
    </>
  );
}

/** Photos and receipts whose files are gone. They go straight from the chosen zip or files into the app. */
function Photos({ restoreId, files }: { restoreId: string; files: RestoreFile[] }) {
  const fleet = useFleet();
  const online = useOnline();
  const input = useRef<HTMLInputElement>(null);
  const [back, setBack] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<string>();
  const [message, setMessage] = useState<string>();
  const left = files.filter((f) => !back.has(f.path));

  async function run(picked: () => Promise<{ name: string; read(): Promise<Blob> }[]>, quiet = false) {
    setProgress('Looking for them…');
    setMessage(undefined);
    try {
      const done = await restoreFiles(fleet.fleetId, left, await picked(), (n, of) => setProgress(`Uploading ${n} of ${of}…`));
      setBack((before) => new Set([...before, ...done]));
      if (done.length) setMessage(`${count(done.length, 'file is', 'files are')} back.`);
      else if (!quiet) setMessage('None of the missing ones were in there. Check that you chose the right truck\'s folder.');
    } catch (e) { setMessage(friendlyError(e)); }
    setProgress(undefined);
  }
  // A copy made with photos already has them.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !photosInZip(restoreId).length) return;
    started.current = true;
    void run(async () => photosInZip(restoreId), true);
  });

  const photos = left.filter((f) => f.type === 'image/jpeg').length;
  const receipts = left.length - photos;
  const what = [photos && count(photos, 'photo'), receipts && count(receipts, 'receipt')].filter(Boolean).join(' and ');
  return (
    <Section header="Photos and Receipts" footer={left.length > 0 ? `In Dropbox, download the truck's folder from ${[photos && 'Photos', receipts && 'Receipts'].filter(Boolean).join(' or ')}, then choose the zip it makes, or single files. Only the missing ones are used.` : undefined}>
      <div className="row"><span className="grow">{left.length ? `${what} still missing` : 'All photos and receipts are back.'}{message && left.length > 0 && <div className="caption">{message}</div>}</span></div>
      {left.length > 0 && (
        <>
          {left.slice(0, 5).map((f) => <div className="row" key={f.path}><span className="caption wrap">{f.name}</span></div>)}
          {left.length > 5 && <div className="row"><span className="caption">and {left.length - 5} more</span></div>}
          <Row className="accent" chevron={false} disabled={!!progress || !online} onClick={() => input.current?.click()}>{progress ?? 'Choose Files'}</Row>
          <input ref={input} type="file" multiple className="hidden-file" accept=".zip,.jpg,.jpeg,.pdf,application/zip,image/jpeg,application/pdf" aria-label="Photos"
            onChange={(e) => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; if (picked.length) void run(() => openPicked(picked)); }} />
        </>
      )}
    </Section>
  );
}
