import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Chevron, Empty, OfflineBanner, Page, Section, Spinner, useFleet } from '../ui/kit';
import { Icon } from '../ui/icons';
import { ConditionBadge, DueBadge, EquipmentBadge, OverdueBadge, VehicleThumb, vehicleCondition } from './common';
import { formatDistance, relativeTime, sameDay, reminderStatus, summaryReminderStatus, type DueStatus } from '../logic/logic';
import { moveNoticeTitle, vehicleName, yearMakeModel, type Vehicle } from '../logic/model';
import { photoQueue } from '../data/photos';
import { useObservable } from '../data/store';

export function FleetListPage() {
  const fleet = useFleet();
  useObservable(photoQueue);
  const vehicles = fleet.sortedVehicles;
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const found = vehicles.filter((v) => matches(v, query));
  const yours = query ? [] : fleet.yourVehicles;
  const others = found.filter((v) => !yours.includes(v));
  return (
    <Page title={fleet.fleet?.name ?? 'Fleet'}
      actions={fleet.isManager && fleet.can('editTrucks') ? <Link className="btn small secondary" to="/v/new"><Icon name="add" /> Add Vehicle</Link> : undefined}>
      <OfflineBanner />
      <MovedItemsBanner />
      {vehicles.length > 1 && (
        <div className="search">
          <Icon name="search" size={18} />
          <input type="search" placeholder="Search vehicles" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search vehicles" />
        </div>
      )}
      {photoQueue.pending.length > 0 && (
        <Banner color="blue" icon="camera">{photoQueue.pending.length} photo{photoQueue.pending.length === 1 ? '' : 's'} waiting to upload. {photoQueue.lastError ?? ''}</Banner>
      )}
      {!fleet.vehiclesLoaded ? <Spinner /> : vehicles.length === 0 ? (
        <Empty icon="car" title="No Vehicles Yet">
          {fleet.isManager && fleet.can('editTrucks') ? <p>Add your first vehicle to get started.</p> : <p>Your manager hasn't added any vehicles you can see yet.</p>}
        </Empty>
      ) : (
        <>
          {yours.length > 0 && <Section header={yours.length === 1 ? 'Your Truck' : 'Your Trucks'}>{yours.map((v) => <VehicleRow key={v.id} vehicle={v} />)}</Section>}
          {others.length > 0 && <Section header={yours.length ? 'All Other Vehicles' : undefined}>{others.map((v) => <VehicleRow key={v.id} vehicle={v} />)}</Section>}
          {query && !found.length && <Empty icon="search" title="No Matches">No vehicle has “{search.trim()}” in its name, make, model or plate.</Empty>}
          {!query && fleet.canContribute && <Link className="btn floating" to="/report"><Icon name="warning" size={18} />Quick Defect</Link>}
        </>
      )}
    </Page>
  );
}

/** On a computer: the trucks beside the open one, to go from truck to truck without going back. */
export function VehicleSideList({ openId }: { openId: string }) {
  const fleet = useFleet();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const yours = fleet.yourVehicles;
  const found = [...yours, ...fleet.sortedVehicles.filter((v) => !yours.includes(v))].filter((v) => matches(v, query));
  // Each truck opens at the top of its page, with its row in view here.
  const list = useRef<HTMLElement>(null);
  const shown = useRef(openId);
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    if (shown.current !== openId) window.scrollTo(0, 0);
    shown.current = openId;
  }, [openId]);
  return (
    <nav ref={list} className="side-list" aria-label="Vehicles">
      <div className="search">
        <Icon name="search" size={18} />
        <input type="search" placeholder="Search vehicles" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search vehicles" />
      </div>
      {found.map((v) => <VehicleRow key={v.id} vehicle={v} open={v.id === openId} />)}
      {!found.length && <p className="caption" style={{ textAlign: 'center' }}>No matches</p>}
    </nav>
  );
}

const matches = (v: Vehicle, query: string) => [vehicleName(v), yearMakeModel(v), v.licensePlate].some((text) => text.toLowerCase().includes(query));

function VehicleRow({ vehicle: v, open }: { vehicle: Vehicle; open?: boolean }) {
  const fleet = useFleet();
  const condition = vehicleCondition(v, fleet.openDefects[v.id]);
  const unit = fleet.unitOf(v);
  const loaded = fleet.reminders[v.id];
  const reminders = loaded ? Math.max(0, ...loaded.map((r) => reminderStatus(r, v.odometer, unit))) as DueStatus
    : summaryReminderStatus(v.summary, v.odometer, unit);
  const lastAt = v.summary?.lastChecklistAt;
  return (
    <Link to={`/v/${v.id}`} className="row link" aria-current={open ? 'page' : undefined}>
      <VehicleThumb vehicle={v} />
      <span className="grow stack">
        <span className="strong">{vehicleName(v)}</span>
        <span className="subtitle">{[v.name ? yearMakeModel(v) : '', formatDistance(v.odometer, fleet.unitOf(v)).replace(' ', '\u00a0')].filter(Boolean).join(' · ')}</span>
        <span className="badges">
          {condition !== 'ok' && <ConditionBadge condition={condition} />}
          <EquipmentBadge alerts={fleet.equipmentAlerts(v.id)} />
          {reminders != null && reminders > 0 && <DueBadge status={reminders} />}
          <OverdueBadge count={fleet.overdueCount(v.id)} />
        </span>
        {fleet.checklistsFor(v.id).length > 0 && (lastAt && sameDay(lastAt, new Date())
          ? <span className="caption green"><Icon name="checked" /> Checked today</span>
          : <span className="caption"><Icon name="notChecked" /> Not checked today</span>)}
      </span>
      <Chevron />
    </Link>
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
      <div className="strong" style={{ marginBottom: 6 }}><Icon name="move" /> Items moved between trucks</div>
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
