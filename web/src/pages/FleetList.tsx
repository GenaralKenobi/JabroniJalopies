import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Empty, OfflineBanner, Page, Section, Spinner, useFleet } from '../ui/kit';
import { ConditionBadge, DueBadge, OverdueBadge, VehicleThumb, vehicleCondition } from './common';
import { relativeTime, sameDay, reminderStatus, summaryReminderStatus, type DueStatus } from '../logic/logic';
import { moveNoticeTitle, vehicleName, yearMakeModel } from '../logic/model';
import { photoQueue } from '../data/photos';
import { justReported } from '../data/justReported';
import { useObservable } from '../data/store';

export function FleetListPage() {
  const fleet = useFleet();
  useObservable(photoQueue);
  const vehicles = fleet.sortedVehicles;
  return (
    <Page title={fleet.fleet?.name ?? 'Fleet'}
      actions={fleet.isManager ? <Link className="btn small secondary" to="/v/new">＋ Add Vehicle</Link> : undefined}>
      <OfflineBanner />
      <MovedItemsBanner />
      <JustReportedBanner />
      {vehicles.length > 0 && (
        <Section plain><Link className="btn" to="/report"><span aria-hidden>⚠︎ </span>Quick Defect</Link></Section>
      )}
      {photoQueue.pending.length > 0 && (
        <div className="banner blue">📷 {photoQueue.pending.length} photo{photoQueue.pending.length === 1 ? '' : 's'} waiting to upload. {photoQueue.lastError ?? ''}</div>
      )}
      {!fleet.vehiclesLoaded ? <Spinner /> : vehicles.length === 0 ? (
        <Empty icon="🚚" title="No Vehicles Yet">
          {fleet.isManager ? <p>Add your first vehicle to get started.</p> : <p>Your manager hasn't added any vehicles you can see yet.</p>}
        </Empty>
      ) : (
        <Section>
          {vehicles.map((v) => {
            const condition = vehicleCondition(v, fleet.openDefects[v.id]);
            const unit = fleet.unitOf(v);
            const loaded = fleet.reminders[v.id];
            const reminders = loaded ? Math.max(0, ...loaded.map((r) => reminderStatus(r, v.odometer, unit))) as DueStatus
              : summaryReminderStatus(v.summary, v.odometer, unit);
            const overdue = fleet.overdueCount(v.id);
            const lastAt = v.summary?.lastChecklistAt;
            const subtitle = v.name ? yearMakeModel(v) : '';
            return (
              <Link key={v.id} to={`/v/${v.id}`} className="row link">
                <VehicleThumb vehicle={v} />
                <span className="grow stack">
                  <span className="strong">{vehicleName(v)}</span>
                  {subtitle && <span className="subtitle">{subtitle}</span>}
                  <span className="badges">
                    {condition !== 'ok' && <ConditionBadge condition={condition} />}
                    {reminders != null && reminders > 0 && <DueBadge status={reminders} />}
                    <OverdueBadge count={overdue} />
                    {lastAt && sameDay(lastAt, new Date()) && <span className="caption green">✓ Checked today</span>}
                  </span>
                </span>
                <span className="chevron">›</span>
              </Link>
            );
          })}
        </Section>
      )}
    </Page>
  );
}

/** Confirms a Quick Defect report, with a link to the truck it went to. */
function JustReportedBanner() {
  const fleet = useFleet();
  const { report } = useObservable(justReported);
  const vehicle = report && fleet.vehicle(report.vehicleId);
  useEffect(() => {
    if (!report) return;
    const timer = setTimeout(() => justReported.clear(), 9000);
    return () => clearTimeout(timer);
  }, [report]);
  if (!vehicle) return null;
  return (
    <div role="status">
      <Banner color="green" action={<Link to={`/v/${vehicle.id}`}>View</Link>}>✓ Reported on {vehicleName(vehicle)}: {report.title}</Banner>
    </div>
  );
}

/**
 * Items moved between trucks since this person last looked (e.g. kits swapped the evening before),
 * shown when they open the website until they tap Got It.
 */
function MovedItemsBanner() {
  const fleet = useFleet();
  const moves = fleet.unseenMoves;
  if (!moves.length) return null;
  return (
    <div className="banner orange" style={{ display: 'block' }} role="status" aria-label="Items moved">
      <div className="strong" style={{ marginBottom: 6 }}>⇄ Items moved between trucks</div>
      {moves.map((m) => (
        <div key={m.id} style={{ marginBottom: 6 }}>
          <span className="strong">{moveNoticeTitle(m)}</span>: {m.fromVehicleName} → {m.toVehicleName}{m.toLocation ? ` (${m.toLocation})` : ''}
          <div className="caption">Moved by {m.movedByName}, {relativeTime(m.movedAt)}</div>
        </div>
      ))}
      <button className="btn small" onClick={() => fleet.markMovesSeen(moves)}>Got It</button>
    </div>
  );
}
