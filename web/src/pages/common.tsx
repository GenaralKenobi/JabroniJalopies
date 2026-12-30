import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Banner, useFleet } from '../ui/kit';
import { deviceName } from '../ui/wide';
import { Icon, type IconName } from '../ui/icons';
import type { EquipmentAlert } from '../data/fleet';
import { photoQueue, photoUrl } from '../data/photos';
import { signal } from '../data/signal';
import { useObservable } from '../data/store';
import {
  conditionFromSummary, conditionOf, defectCounts, dueLabel, relativeTime, scheduleStatusText, type Condition, type DueStatus,
  type ScheduledDue, checklistScheduleLabel,
} from '../logic/logic';
import { equipmentName, defectStatusLabel, defectTag, isMinorDefect, priorityLabel, type Defect, type DefectPhoto, type Equipment, type Vehicle } from '../logic/model';

export function ConditionBadge({ condition }: { condition: Condition }) {
  if (condition === 'unsafe') return <span className="badge solid-red"><Icon name="unsafe" /> Unsafe to drive</span>;
  if (condition === 'attention') return <Badge color="orange"><Icon name="wrenchFill" /> Needs attention</Badge>;
  return <Badge color="green"><Icon name="checked" /> No open defects</Badge>;
}

export function DueBadge({ status }: { status: DueStatus }) {
  return <Badge color={status === 2 ? 'solid-orange' : status === 1 ? 'orange' : 'green'}><Icon name={status === 2 ? 'warning' : status === 1 ? 'clock' : 'checked'} /> {dueLabel(status)}</Badge>;
}

export const OverdueBadge = ({ count }: { count: number }) => count > 0 ? <Badge color="solid-orange"><Icon name="calendarOverdue" /> {count} overdue</Badge> : null;

/** Fleet list: a truck with a saw or rope that has a problem. */
export function EquipmentBadge({ alerts }: { alerts: EquipmentAlert[] }) {
  if (!alerts.length) return null;
  const doNotUse = alerts.some((a) => a.doNotUse);
  return (
    <Badge color={doNotUse ? 'red' : 'orange'}>
      <Icon name={doNotUse ? 'unsafe' : 'warning'} /> {alerts.length === 1 ? equipmentName(alerts[0].item) : `${alerts.length} equipment`}
      <span className="visually-hidden"> needs attention</span>
    </Badge>
  );
}

/** The strong warnings at the top of a truck's page. */
export function UnsafeBanner({ defects }: { defects: Defect[] }) {
  return (
    <div className="warning-banner unsafe" role="alert">
      <span className="head"><Icon name="unsafe" size={22} /> UNSAFE TO DRIVE</span>
      <span className="strong">Do not drive this vehicle until a manager clears it.</span>
      {defects.filter((d) => d.unsafe).map((d) => <span key={d.id}>• {d.title}</span>)}
    </div>
  );
}

export function EquipmentAlertBanners({ alerts }: { alerts: EquipmentAlert[] }) {
  return alerts.map((a) => (
    <Banner key={a.item.id} color={a.doNotUse ? 'red' : 'orange'} icon={a.doNotUse ? 'unsafe' : 'warning'}
      action={<Link to={`/equipment/${a.item.id}`}>View</Link>}>
      <b>{equipmentName(a.item)}</b>: {a.message}
    </Banner>
  ));
}

export function vehicleCondition(vehicle: Vehicle, openDefects: Defect[] | undefined): Condition {
  return openDefects ? conditionOf(openDefects) : conditionFromSummary(vehicle.summary);
}

export function VehicleThumb({ vehicle }: { vehicle: Vehicle }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!vehicle.photo?.length) { setUrl(undefined); return; }
    const objectUrl = URL.createObjectURL(new Blob([vehicle.photo as BlobPart], { type: 'image/jpeg' }));
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [vehicle.photo]);
  return url ? <img className="thumb" src={url} alt="" /> : <span className="thumb"><Icon name="carFill" size={28} /></span>;
}

export function DefectStatusBadge({ defect }: { defect: Defect }) {
  if (defect.status === 'closed') return <Badge color="gray">{defect.resolution === 'notDefect' ? 'Not a defect' : 'Repaired'}</Badge>;
  if (defect.status === 'reportedFixed') return <Badge color="blue">Reported fixed</Badge>;
  const tag = defectTag(defect);
  const minor = isMinorDefect(defect);
  if (!tag) return <Badge color={minor ? 'gray' : 'orange'}>{defectStatusLabel(defect.status)}</Badge>;
  return <Badge color={minor ? 'gray' : tag === 'soon' ? 'orange' : tag === 'immediately' ? 'solid-orange' : 'red'}>{tag === 'unsafe' ? 'Unsafe' : priorityLabel(tag)}</Badge>;
}

/** "Do not use" or "2 problems" for a saw or rope; nothing when only minor problems are open. */
export function EquipmentProblemBadge({ item }: { item: Equipment }) {
  const fleet = useFleet();
  const { flagged, unsafe } = defectCounts(fleet.equipmentDefects[item.id] ?? []);
  if (unsafe || (item.summary?.unsafeDefects ?? 0) > 0) return <Badge color="red">Do not use</Badge>;
  return flagged ? <Badge color="orange">{flagged} problem{flagged === 1 ? '' : 's'}</Badge> : null;
}

export function InProgressLine({ defect }: { defect: Defect }) {
  if (defect.status === 'closed' || !defect.inProgress) return null;
  return <span className="caption blue strong wrap"><Icon name="hammer" /> Being worked on{defect.inProgress.note ? `: ${defect.inProgress.note}` : ''}</span>;
}

/** Red for unsafe, orange for a problem, gray for a minor or closed one. */
export function DefectIcon({ unsafe, minor, closed }: { unsafe: boolean; minor: boolean; closed?: boolean }) {
  const [name, color]: [IconName, string] = closed ? ['checked', 'gray'] : unsafe ? ['unsafe', 'red'] : minor ? ['clock', 'gray'] : ['warning', 'orange'];
  return <span className={`icon ${color}`}><Icon name={name} size={22} /></span>;
}

export function DefectRowContent({ defect, context }: { defect: Defect; context?: string }) {
  const photoCount = Object.keys(defect.photos ?? {}).length;
  return (
    <span style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      <DefectIcon unsafe={defect.unsafe} minor={isMinorDefect(defect)} closed={defect.status === 'closed'} />
      <span className="grow stack">
        {context && <span className="caption strong">{context}</span>}
        <span>{defect.title}</span>
        {defect.details && <span className="subtitle" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{defect.details}</span>}
        <span className="caption">{defect.reportedByName} · {relativeTime(defect.reportedAt)}{photoCount ? <> · <Icon name="camera" /> {photoCount}</> : null}</span>
        <InProgressLine defect={defect} />
      </span>
      <DefectStatusBadge defect={defect} />
    </span>
  );
}

export function ScheduledRowContent({ entry, vehicleName }: { entry: ScheduledDue; vehicleName?: string }) {
  const label = checklistScheduleLabel(entry.checklist, entry.dueReading != null ? entry.unit : undefined);
  const firstWord = label?.split(' ')[0] ?? '';
  const title = label && !entry.checklist.name.toLowerCase().includes(firstWord.toLowerCase())
    ? `${entry.checklist.name} · ${label}` : entry.checklist.name;
  const color = entry.status === 2 ? 'orange' : entry.status === 1 && !entry.plannedFor ? 'orange' : 'muted';
  return (
    <span className="stack">
      {vehicleName && <span className="strong">{vehicleName}</span>}
      <span>{title}</span>
      <span className={`caption ${color}`}><Icon name={entry.status === 2 ? 'warning' : entry.plannedFor ? 'calendarDone' : 'calendar'} /> {scheduleStatusText(entry)}</span>
    </span>
  );
}

/** A defect photo: this device's copy while it uploads, then the uploaded one. */
export function DefectPhotoView({ photoId, photo, onOpen }: { photoId: string; photo: DefectPhoto; onOpen: (url: string) => void }) {
  useObservable(photoQueue);
  const local = photoQueue.localUrl(photoId);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!photo.path) return;
    let cancelled = false;
    photoUrl(photo.path).then((u) => { if (!cancelled) setUrl(u); }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [photo.path]);
  const shown = url ?? local;
  if (shown) {
    return (
      <button type="button" className="photo" onClick={() => onOpen(shown)} aria-label="Open photo" style={{ border: 0, padding: 0 }}>
        <img src={shown} alt="Defect photo" />
        {!url && local && <span className="tag">Uploading</span>}
      </button>
    );
  }
  if (photo.status === 'pending') {
    const stale = Date.now() - photo.addedAt.getTime() > 24 * 3600_000;
    return <div className="photo">{stale ? `Photo never arrived — ask ${photo.addedByName}` : `Photo pending from ${photo.addedByName}'s phone`}</div>;
  }
  return <div className="photo">{!failed ? 'Loading…' : signal.online ? "Can't load photo" : `Not saved on this ${deviceName()} yet. Needs signal.`}</div>;
}

export function Lightbox({ url, onClose }: { url?: string; onClose: () => void }) {
  if (!url) return null;
  return <div className="lightbox" onClick={onClose} role="dialog" aria-label="Photo"><img src={url} alt="Defect photo" /></div>;
}

/** Asked when a new reading dropped or jumped too far to be likely. */
export function ReadingQuestion({ question, onYes }: { question: string; onYes: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, []);
  return (
    <div role="alert" ref={box}>
      <Banner color="red" icon="alert">{question}<div style={{ marginTop: 10 }}><button className="btn small secondary" onClick={onYes}>Yes, It's Right: Save</button></div></Banner>
    </div>
  );
}
