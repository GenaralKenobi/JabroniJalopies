import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect } from 'react';
import { Badge, Banner, Disclosure, Empty, Field, OfflineBanner, Page, Row, Section, Sheet, useChanged, useFleet, useSafeNavigate, useUnsavedChanges } from '../ui/kit';
import { Icon, type IconName } from '../ui/icons';
import { DefectIcon, DefectPhotoView, DefectRowContent, DefectStatusBadge, InProgressLine, Lightbox } from './common';
import {
  addDefectEvent, addDefectPhotos, closeDefect, reopenDefect, reportDefect, setDefectInProgress, setDefectInProgressNote, setDefectPriority,
} from '../data/actions';
import { docData } from '../data/convert';
import { jokeOfTheDay, jokesOn } from '../logic/jokes';
import { P } from '../data/paths';
import { processPhoto } from '../data/photos';
import { notices } from '../data/store';
import { useKeptForm } from '../ui/useKeptForm';
import { dayAndTime, defectCounts, formatCurrency, formatDistance, formatFeet, shortDate } from '../logic/logic';
import {
  DEFECT_PRIORITIES, defectEventLabel, defectTag, equipmentName, isOpen, priorityLabel, serviceTitle, vehicleName,
  type Defect, type DefectOwner, type DefectPriority,
} from '../logic/model';
import { reviewLengthChange } from '../data/actions';

interface Group { id: string; name: string; entries: { owner: DefectOwner; defect: Defect; equipmentName?: string }[] }

const counts = (group: Group) => defectCounts(group.entries.map((e) => e.defect));

export function DefectsPage() {
  const fleet = useFleet();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const groups = new Map<string, Group>();
  for (const entry of fleet.allOpenDefects) {
    let truckId: string;
    let equipment: string | undefined;
    if (entry.owner.kind === 'vehicle') truckId = entry.owner.id;
    else {
      const item = fleet.equipmentItem(entry.owner.id);
      truckId = item && fleet.vehicle(item.vehicleId) ? item.vehicleId : 'none';
      equipment = item ? equipmentName(item) : 'Equipment';
    }
    if (!groups.has(truckId)) {
      const v = fleet.vehicle(truckId);
      groups.set(truckId, { id: truckId, name: truckId === 'none' ? 'Not on a truck' : v ? vehicleName(v) : 'Vehicle', entries: [] });
    }
    groups.get(truckId)!.entries.push({ owner: entry.owner, defect: entry.defect, equipmentName: equipment });
  }
  const sorted = [...groups.values()].sort((a, b) => {
    const ua = a.entries.some((e) => e.defect.unsafe), ub = b.entries.some((e) => e.defect.unsafe);
    if (ua !== ub) return ua ? -1 : 1;
    const fa = counts(a).flagged, fb = counts(b).flagged;
    if (fa !== fb) return fb - fa;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  const allOpen = sorted.length > 0 && sorted.every((g) => open.has(g.id));
  const pending = fleet.allPendingServices;
  const ropeChanges = fleet.allPendingLengthChanges;

  const approves = fleet.can('approve') || fleet.can('editEquipment');
  const approvals = (
    <>
      {ropeChanges.length > 0 && (
        <Section header={fleet.can('editEquipment') ? 'Needs Your Approval: Rope Lengths' : 'Rope Length Changes Awaiting Approval'}>
          {ropeChanges.map(({ item, change }) => (
            <div className="row" key={change.id}>
              <span className="grow stack">
                <span className="caption strong">{fleet.context({ kind: 'equipment', id: item.id })}</span>
                <span className="strong">−{formatFeet(change.amountFeet)}</span>
                {change.reason && <span className="subtitle">{change.reason}</span>}
                <span className="caption">{change.submittedByName} · {dayAndTime(change.submittedAt)}</span>
              </span>
              {fleet.can('editEquipment') && (
                <span className="stack" style={{ gap: 6 }}>
                  <button className="btn small green" onClick={() => reviewLengthChange(fleet, item, change, true)}>Approve</button>
                  <button className="btn small red" onClick={() => reviewLengthChange(fleet, item, change, false)}>Reject</button>
                </span>
              )}
            </div>
          ))}
        </Section>
      )}

      {pending.length > 0 && (
        <Section header={fleet.can('approve') ? 'Needs Your Approval: Services' : 'Services Awaiting Sign-Off'}>
          {pending.map(({ vehicle, record }) => (
            <Row key={record.id} to={fleet.can('approve') ? `/v/${vehicle.id}/services/${record.id}/review` : undefined}>
              <span className="caption strong">{vehicleName(vehicle)}</span>
              <div>{serviceTitle(record)}</div>
              <div className="caption">{shortDate(record.date)} · {formatDistance(record.odometer, fleet.unitOf(vehicle))}{record.shop ? ` · ${record.shop}` : ''}</div>
              <div className="caption orange"><Icon name="hourglass" /> Logged by {record.createdByName}{fleet.can('approve') ? ' — tap to review' : ''}</div>
            </Row>
          ))}
        </Section>
      )}
    </>
  );

  return (
    <Page title="Defects" actions={sorted.length ? <button className="btn plain" onClick={() => setOpen(allOpen ? new Set() : new Set(sorted.map((g) => g.id)))}>{allOpen ? 'Collapse All' : 'Expand All'}</button> : undefined}>
      <OfflineBanner />
      {approves && approvals}
      {sorted.length === 0 && <Section header="Open Defects"><Row className="muted" icon="ok">No open defects</Row></Section>}
      {fleet.hasNoOpenDefects && jokesOn() && <Section header="Joke of the Day"><Row icon="smile">{jokeOfTheDay()}</Row></Section>}
      {sorted.map((group, index) => {
        const { flagged, unsafe, summary } = counts(group);
        const isOpenGroup = open.has(group.id);
        return (
          <Section key={group.id} header={index === 0 ? 'Open Defects' : undefined}
            footer={index === sorted.length - 1 ? `Tap a truck to see its problems. ${fleet.can('closeProblems') ? "Close them once they're repaired." : "A manager or mechanic closes defects once they're repaired."}` : undefined}>
            <button className="row link" aria-expanded={isOpenGroup} onClick={() => { const next = new Set(open); if (isOpenGroup) next.delete(group.id); else next.add(group.id); setOpen(next); }}>
              <DefectIcon unsafe={!!unsafe} minor={!flagged} />
              <span className="grow stack">
                <span className="strong">{group.name}</span>
                <span className={`caption ${unsafe ? 'red' : flagged ? 'orange' : ''}`}>{summary}</span>
              </span>
              <Disclosure open={isOpenGroup} />
            </button>
            {isOpenGroup && group.entries.map(({ owner, defect, equipmentName: eq }) => (
              <Link key={defect.id} className="row link" to={`/defect/${owner.kind}/${owner.id}/${defect.id}`}>
                <span className="grow"><DefectRowContent defect={defect} context={eq} /></span>
              </Link>
            ))}
          </Section>
        );
      })}

      {!approves && approvals}
    </Page>
  );
}

// ---------- One defect ----------

type Step = 'confirmed' | 'reportedFixed' | 'repaired' | 'notDefect' | 'reopened';

/** Every change to a defect asks for a note first, as in the app; it's required where the reason matters. */
const STEPS: Record<Step, { title: string; noteRequired: boolean; footer?: string }> = {
  confirmed: { title: 'Still a Problem', noteRequired: false },
  reportedFixed: { title: 'Looks Fixed', noteRequired: true, footer: 'A manager or mechanic will review and close it.' },
  repaired: { title: 'Mark Repaired', noteRequired: false, footer: 'Closes the defect. Records are kept for 5 years.' },
  notDefect: { title: 'Not a Defect', noteRequired: true, footer: 'Closes the defect without a repair.' },
  reopened: { title: 'Reopen', noteRequired: false },
};

const EVENT_ICONS: Partial<Record<string, IconName>> = {
  reported: 'problem', confirmed: 'alert', reportedFixed: 'thumbsUp', repaired: 'repaired', notDefect: 'notDefect', reopened: 'undo', photoAdded: 'camera',
};

export function DefectDetailPage() {
  const { kind = 'vehicle', ownerId = '', defectId = '' } = useParams();
  const fleet = useFleet();
  const owner: DefectOwner = kind === 'equipment' ? { kind: 'equipment', id: ownerId } : { kind: 'vehicle', id: ownerId };
  const [defect, setDefect] = useState<Defect>();
  const [pendingSync, setPendingSync] = useState(false);
  const [missing, setMissing] = useState(false);
  const [step, setStep] = useState<Step>();
  const [note, setNote] = useState('');
  // The "being worked on" note, kept in step with what's saved (so it can be edited).
  const [workNote, setWorkNote] = useState('');
  const savedWorkNote = defect?.inProgress?.note ?? '';
  useEffect(() => setWorkNote(savedWorkNote), [savedWorkNote]);
  const [lightbox, setLightbox] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const collection = owner.kind === 'vehicle' ? P.defects(fleet.fleetId, owner.id) : P.equipmentDefects(fleet.fleetId, owner.id);
    return onSnapshot(doc(collection, defectId), { includeMetadataChanges: true }, (snapshot) => {
      if (!snapshot.exists()) { setMissing(true); return; }
      setDefect(docData<Defect>(snapshot));
      setPendingSync(snapshot.metadata.hasPendingWrites);
    }, () => setMissing(true));
  }, [fleet.fleetId, owner.kind, owner.id, defectId]);

  if (missing) return <Page back title="Defect"><Empty title="Defect not found">It may have been deleted.</Empty></Page>;
  if (!defect) return <Page back title="Defect">{null}</Page>;

  const context = fleet.context(owner);
  const photos = Object.entries(defect.photos ?? {}).sort((a, b) => a[1].addedAt.getTime() - b[1].addedAt.getTime());
  const canAct = isOpen(defect);

  function ask(next: Step) { setNote(''); setStep(next); }

  function finish() {
    if (!step || !defect) return;
    if (step === 'repaired' || step === 'notDefect') closeDefect(fleet, owner, defect, step, note);
    else if (step === 'reopened') reopenDefect(fleet, owner, defect, note);
    else addDefectEvent(fleet, owner, defect, step, note);
    setStep(undefined);
  }

  async function addPhotos(files: FileList | null) {
    if (!files?.length || !defect) return;
    const added: Record<string, Blob> = {};
    for (const file of Array.from(files).slice(0, 4)) added[crypto.randomUUID().toUpperCase()] = await processPhoto(file);
    addDefectPhotos(fleet, owner, defect, added);
  }

  const canAddPhotos = fleet.photosEnabled && fleet.canContribute;
  return (
    <Page back title={defect.title} inlineTitle>
      <OfflineBanner />
      <Section>
        <div className="pad stack" style={{ gap: 6 }}>
          <span className="caption strong">{context}</span>
          <span className="strong" style={{ fontSize: 22 }}>{defect.title}</span>
          <span className="badges"><DefectStatusBadge defect={defect} />{defect.unsafe && isOpen(defect) && <Badge color="red">{owner.kind === 'vehicle' ? 'Unsafe to drive' : 'Do not use'}</Badge>}</span>
          {defect.details && <span className="wrap">{defect.details}</span>}
          <span className="caption">Reported by {defect.reportedByName} {dayAndTime(defect.reportedAt)}</span>
          {defect.inProgress && isOpen(defect) && (
            <span className="stack"><InProgressLine defect={defect} /><span className="caption">{defect.inProgress.byName}, {dayAndTime(defect.inProgress.since)}</span></span>
          )}
          {pendingSync && <span className="caption blue"><Icon name="sync" /> Waiting to sync</span>}
        </div>
      </Section>

      {(photos.length > 0 || canAddPhotos) && (
        <Section header="Photos">
          {photos.length > 0 && <div className="photos">{photos.map(([id, photo]) => <DefectPhotoView key={id} photoId={id} photo={photo} onOpen={setLightbox} />)}</div>}
          {canAddPhotos && (
            <>
              <input ref={fileInput} className="hidden-file" type="file" accept="image/*" capture="environment" multiple
                onChange={(e) => { addPhotos(e.target.files); e.target.value = ''; }} />
              <Row className="accent" onClick={() => fileInput.current?.click()} icon="camera" chevron={false}>Add Photo</Row>
            </>
          )}
        </Section>
      )}

      {canAct && fleet.canContribute && (
        <Section footer={fleet.can('closeProblems') ? 'Closing removes it from the open list and clears the unsafe flag.' : "A manager or mechanic closes a defect once it's repaired."}>
          <Row className="accent" chevron={false} icon="alert" onClick={() => ask('confirmed')}>Still a Problem</Row>
          {defect.status === 'open' && <Row className="accent" chevron={false} icon="thumbsUp" onClick={() => ask('reportedFixed')}>Looks Fixed</Row>}
          {fleet.can('closeProblems') && (
            <>
              <Row className="done" chevron={false} icon="repaired" onClick={() => ask('repaired')}>Mark Repaired</Row>
              <Row className="accent" chevron={false} icon="notDefect" onClick={() => ask('notDefect')}>Not a Defect</Row>
              <Field label="Priority">
                <select value={defectTag(defect) ?? 'soon'} onChange={(e) => setDefectPriority(fleet, owner, defect, e.target.value as DefectPriority)}>
                  {DEFECT_PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p, owner.kind === 'equipment')}</option>)}
                </select>
              </Field>
              {defect.inProgress && <Row className="accent" chevron={false} icon="hammer" onClick={() => setDefectInProgress(fleet, owner, defect, false, '')}>No Longer Being Worked On</Row>}
            </>
          )}
        </Section>
      )}

      {canAct && fleet.can('closeProblems') && (
        <Section header="Being Worked On" footer="Everyone who can see this truck sees that it's being worked on, until it's closed. Return adds a new line.">
          <Field><textarea rows={3} placeholder='Note (optional), e.g. "Parts ordered, back Thursday"' value={workNote}
            onChange={(e) => setWorkNote(e.target.value)} aria-label="Being worked on note" /></Field>
          <div className="pad">
            <button className="btn" onClick={() => {
              if (defect.inProgress) setDefectInProgressNote(fleet, owner, defect, workNote);
              else setDefectInProgress(fleet, owner, defect, true, workNote);
            }}>{defect.inProgress ? 'Submit Note' : 'Submit: Mark Being Worked On'}</button>
          </div>
        </Section>
      )}
      {!canAct && fleet.can('closeProblems') && (
        <Section>
          <Row className="accent" chevron={false} icon="undo" onClick={() => ask('reopened')}>Reopen</Row>
        </Section>
      )}

      <Section header="History">
        {[...defect.history].reverse().map((event, i) => (
          <div className="row" key={i}>
            <span className="icon"><Icon name={EVENT_ICONS[event.type] ?? 'clock'} size={20} /></span>
            <span className="grow stack">
              <span>{defectEventLabel[event.type] ?? event.type}</span>
              {event.note && <span className="subtitle wrap">{event.note}</span>}
              <span className="caption">{event.byName} · {dayAndTime(event.at)}</span>
            </span>
          </div>
        ))}
      </Section>
      {step && (
        <Sheet title={STEPS[step].title} action="Save" disabled={STEPS[step].noteRequired && !note.trim()} onAction={finish} onClose={() => setStep(undefined)}>
          <Section footer={STEPS[step].footer}>
            <Field><textarea rows={3} autoFocus placeholder={STEPS[step].noteRequired ? 'Note (required)' : 'Note (optional)'} value={note}
              onChange={(e) => setNote(e.target.value)} aria-label="Note" /></Field>
          </Section>
        </Sheet>
      )}
      <Lightbox url={lightbox} onClose={() => setLightbox(undefined)} />
    </Page>
  );
}

// ---------- Reporting a problem (truck or equipment) ----------

/** `quick` is the home screen's Quick Defect button: describe the problem first, then pick the truck. */
export function ReportDefectPage({ quick = false }: { quick?: boolean }) {
  const { vehicleId, equipmentId } = useParams();
  const fleet = useFleet();
  const navigate = useSafeNavigate();
  const vehicles = fleet.sortedVehicles;
  const [pickedId, setPickedId] = useState('');
  // Never guess between trucks: only a fleet with a single truck has it filled in.
  const quickId = vehicles.length === 1 ? vehicles[0].id : vehicles.find((v) => v.id === pickedId)?.id ?? '';
  const owner: DefectOwner = equipmentId ? { kind: 'equipment', id: equipmentId } : { kind: 'vehicle', id: quick ? quickId : vehicleId ?? '' };
  const equipment = equipmentId ? fleet.equipmentItem(equipmentId) : undefined;
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [priority, setPriority] = useState<DefectPriority>('soon');
  const [photos, setPhotos] = useState<Record<string, Blob>>({});
  const [error, setError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const saving = useUnsavedChanges(useChanged([title, details, pickedId, Object.keys(photos).length]));
  const closes = fleet.can('closeProblems');
  const unsafeAllowed = owner.kind === 'vehicle' || closes || equipment?.type !== 'rope';
  const sent = useKeptForm(fleet, { title, details, priority, truck: pickedId }, (saved) => {
    if (saved.title != null) setTitle(saved.title);
    if (saved.details != null) setDetails(saved.details);
    if (saved.priority != null) setPriority(saved.priority as DefectPriority);
    if (saved.truck != null) setPickedId(saved.truck);
  }, { all: photos, set: setPhotos });

  async function addPhotos(files: FileList | null) {
    if (!files?.length) return;
    const added: Record<string, Blob> = {};
    for (const file of Array.from(files).slice(0, 4)) {
      try { added[crypto.randomUUID().toUpperCase()] = await processPhoto(file); } catch (e) { setError((e as Error).message); }
    }
    setPhotos((p) => ({ ...p, ...added }));
  }

  return (
    <Page title={quick ? 'Quick Defect' : 'Report a Problem'} inlineTitle back>
      <h1 className="page-title" style={{ fontSize: 26 }}>{quick ? 'Quick Defect' : 'Report a Problem'}</h1>
      {!quick && <div className="page-subtitle">{fleet.context(owner)}</div>}
      <OfflineBanner />
      <Section>
        <Field><input placeholder="What's wrong? (e.g. Cracked windshield)" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Problem" /></Field>
        <Field><textarea rows={3} placeholder="Details (optional)" value={details} onChange={(e) => setDetails(e.target.value)} aria-label="Details" /></Field>
        {quick && (
          <Field label="Truck">
            <select value={quickId} onChange={(e) => setPickedId(e.target.value)} aria-label="Truck">
              {!quickId && <option value="">Choose a truck…</option>}
              {vehicles.map((v) => <option key={v.id} value={v.id}>{vehicleName(v)}</option>)}
            </select>
          </Field>
        )}
      </Section>
      <Section header="How urgent is it?" footer={priority === 'unsafe'
        ? (owner.kind === 'vehicle' ? 'Marks the vehicle UNSAFE TO DRIVE until a manager or mechanic clears it.' : 'Marks it DO NOT USE until a manager or mechanic clears it.')
        : !unsafeAllowed ? 'Only a manager or mechanic can mark a rope "do not use".' : undefined}>
        {DEFECT_PRIORITIES.filter((p) => unsafeAllowed || p !== 'unsafe').map((p) => (
          <label key={p} className="row" style={{ cursor: 'pointer' }}>
            <input type="radio" name="priority" checked={priority === p} onChange={() => setPriority(p)} />
            <span className={`grow ${p === 'unsafe' ? 'red strong' : ''}`}>{priorityLabel(p, owner.kind === 'equipment')}</span>
          </label>
        ))}
      </Section>
      {fleet.photosEnabled && (
        <Section header="Photos" footer="Optional. The problem is reported right away; photos upload when there's signal.">
          {Object.keys(photos).length > 0 && (
            <div className="photos">{Object.entries(photos).map(([id, blob]) => <PreviewImage key={id} blob={blob} />)}</div>
          )}
          <input ref={fileInput} className="hidden-file" type="file" accept="image/*" capture="environment" multiple
            onChange={(e) => { addPhotos(e.target.files); e.target.value = ''; }} />
          <Row className="accent" icon="camera" chevron={false} onClick={() => fileInput.current?.click()}>Add Photo</Row>
        </Section>
      )}
      {error && <Banner color="red">{error}</Banner>}
      <Section plain>
        <button className="btn" disabled={!title.trim() || !owner.id} onClick={() => {
          reportDefect(fleet, owner, title, details, priority, photos);
          sent();
          saving();
          if (quick) notices.show(`Reported on ${fleet.context(owner)}: ${title.trim()}`);
          else notices.show(closes ? `Reported: ${title.trim()}` : `Reported to your manager: ${title.trim()}`);
          navigate(-1);
        }}>Report Problem</button>
        {quick && title.trim() && !owner.id && <div className="section-footer" style={{ textAlign: 'center' }}>Choose a truck to report this.</div>}
      </Section>
    </Page>
  );
}

function PreviewImage({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => { const u = URL.createObjectURL(blob); setUrl(u); return () => URL.revokeObjectURL(u); }, [blob]);
  return <div className="photo">{url && <img src={url} alt="Problem photo" />}</div>;
}

export { formatCurrency };
