import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Banner, Chevron, Disclosure, Empty, Field, OfflineBanner, Page, Row, Section, Sheet, confirmAction, useFleet,
} from '../ui/kit';
import { Icon } from '../ui/icons';
import {
  ConditionBadge, DefectRowContent, DueBadge, EquipmentAlertBanners, EquipmentProblemBadge, ScheduledRowContent, UnsafeBanner, VehicleThumb, vehicleCondition,
} from './common';
import { RECENT_INSPECTIONS, useChainInventory, useVehicleRecords } from '../data/records';
import { removeVehicle, restoreVehicle, setTruckLead, updateOdometer } from '../data/actions';
import { loadDraftSummary } from './Checklist';
import {
  dayAndTime, formatCurrency, formatDistance, mediumDate, reminderNextDate, reminderNextOdometer,
  reminderStatus, shortDate, chainCount, sortedChainSizes, chainLabel, mapsHref, phoneHref, websiteHref,
  RESTORE_DAYS, SKIP_LIMIT, checkReading, dueDescription, everydayChecklist, readingQuestion, sameDay, scheduleStatusText,
} from '../logic/logic';
import {
  equipmentName, isOpen, readingName, reminderTitle, serviceTitle, vehicleName, yearMakeModel, type ChecklistTemplate, type Vehicle,
} from '../logic/model';
import { notices } from '../data/store';

export function VehiclePage() {
  const { vehicleId = '' } = useParams();
  const fleet = useFleet();
  const navigate = useNavigate();
  const vehicle = fleet.vehicle(vehicleId);
  const records = useVehicleRecords(fleet.fleetId, vehicleId, fleet.can('seeCosts'), RECENT_INSPECTIONS);
  const chains = useChainInventory(fleet.fleetId, vehicleId);
  const [picking, setPicking] = useState(false);
  const [showAllServices, setShowAllServices] = useState(false);
  const [odometerOpen, setOdometerOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(() => { try { return localStorage.getItem('showTruckHistory') === 'true'; } catch { return false; } });

  if (!vehicle) {
    return <Page back="/" title="Vehicle">{fleet.vehiclesLoaded ? <Empty icon="car" title="Vehicle not found">It may have been deleted, or you no longer have access.</Empty> : null}</Page>;
  }
  const unit = fleet.unitOf(vehicle);
  const openDefects = (fleet.openDefects[vehicleId] ?? records.defects.items.filter(isOpen));
  const condition = vehicleCondition(vehicle, fleet.openDefects[vehicleId]);
  const checklists = fleet.checklistsFor(vehicleId);
  const canPlan = fleet.can('editReminders');
  const scheduled = fleet.scheduledChecklists(vehicleId).filter((e) => canPlan || e.status === 2);
  const skippedTooOften = fleet.itemsSkippedTooOften(vehicleId);
  const dueItems = fleet.dueRepeatingItems(vehicleId);
  const reminders = [...(fleet.reminders[vehicleId] ?? [])].sort((a, b) => reminderStatus(b, vehicle.odometer, unit) - reminderStatus(a, vehicle.odometer, unit));
  const equipment = fleet.equipmentOn(vehicleId);
  // A checklist already under way comes first, then the truck's everyday one. Any others are a tap away.
  const everyday = everydayChecklist(checklists);
  const inProgress = [everyday, ...checklists].find((c) => c && loadDraftSummary(fleet.fleetId, vehicleId, c.id));
  const primary = inProgress ?? everyday;
  const primaryDraft = primary && loadDraftSummary(fleet.fleetId, vehicleId, primary.id);
  const others = checklists.filter((c) => c !== primary);
  const weeklyItems = dueItems.filter((i) => primary?.items.includes(i)).length;
  const overdueScheduled = scheduled.filter((e) => e.status === 2);
  const lastAt = vehicle.summary?.lastChecklistAt;
  const checkedToday = !!lastAt && sameDay(lastAt, new Date());
  const services = records.services.items;
  const pendingServices = services.filter((s) => s.status === 'pending').length;
  const leadName = fleet.truckLeadName(vehicle);

  function start(checklist: ChecklistTemplate) {
    if (condition === 'unsafe' && !confirmAction('This vehicle is marked unsafe to drive. Continue the checklist anyway?')) return;
    navigate(`/v/${vehicleId}/checklist/${checklist.id}`);
  }

  function toggleHistory() {
    try { localStorage.setItem('showTruckHistory', String(!showHistory)); } catch { /* storage unavailable */ }
    setShowHistory(!showHistory);
  }

  function deleteIt() {
    const deleted = vehicle!;
    if (!confirmAction(`Delete ${vehicleName(deleted)}? It moves to Recently Deleted with all its records. A manager can restore it for ${RESTORE_DAYS} days from Settings → Recently Deleted; after that it's erased for good.`)) return;
    removeVehicle(fleet, deleted);
    navigate('/');
    notices.show(`${vehicleName(deleted)} moved to Recently Deleted`, () => restoreVehicle(fleet, deleted));
  }

  const totalSpent = services.filter((s) => s.status === 'approved').reduce((sum, s) => sum + (records.costs[s.id] ?? 0), 0);
  const thisYear = new Date().getFullYear();
  const spentThisYear = services.filter((s) => s.status === 'approved' && s.date.getFullYear() === thisYear)
    .reduce((sum, s) => sum + (records.costs[s.id] ?? 0), 0);

  return (
    <Page back="/" title={vehicleName(vehicle)} inlineTitle
      actions={fleet.can('editTrucks') ? <Link className="btn plain" to={`/v/${vehicleId}/edit`}>Edit</Link> : undefined}>
      <OfflineBanner />
      <Section>
        <div className="row">
          <VehicleThumb vehicle={vehicle} />
          <span className="grow stack">
            <h1 className="strong" style={{ fontSize: 22, margin: 0 }}>{vehicleName(vehicle)}</h1>
            {vehicle.name && <span className="subtitle">{yearMakeModel(vehicle)}</span>}
            {condition !== 'unsafe' && <span className="badges"><ConditionBadge condition={condition} /></span>}
          </span>
        </div>
      </Section>

      {condition === 'unsafe' && <UnsafeBanner defects={openDefects} />}
      <EquipmentAlertBanners alerts={fleet.equipmentAlerts(vehicleId)} />
      {(overdueScheduled.length > 0 || skippedTooOften.length > 0) && (
        <div className="warning-banner overdue">
          <span className="head"><Icon name="calendarOverdue" size={22} /> Overdue on This Truck</span>
          {overdueScheduled.map((e) => <span key={e.checklist.id}>• {e.checklist.name}, due {e.dueReading == null ? '' : 'at '}{dueDescription(e)}</span>)}
          {skippedTooOften.map((i) => <span key={i.id}>• {i.title}, skipped on {SKIP_LIMIT}+ checklists in a row</span>)}
          <span style={{ fontSize: 13 }}>Please get these done.{fleet.canContribute && ' Start the checklist below.'}</span>
        </div>
      )}

      <div className="columns"><div>
      <Section footer={leadName ? `Truck lead: ${leadName}` : undefined}>
        {fleet.canContribute && <>
        {!primary ? (
          <Row className="muted" icon="checklist">{fleet.can('editChecklists') ? 'Create a checklist in Settings → Checklists' : 'No checklist assigned to this vehicle'}</Row>
        ) : (
          <div className="pad">
            <button className="btn" onClick={() => start(primary)}>
              <Icon name="checklist" /> {primaryDraft ? 'Continue Checklist' : 'Start Checklist'}
            </button>
            <div className="caption" style={{ textAlign: 'center', marginTop: 6 }}>
              {primary.name}{primaryDraft
                ? `: ${primaryDraft.checkedIds.length} checked, saved ${dayAndTime(new Date(primaryDraft.savedAt))}`
                : weeklyItems > 0 && ` · includes ${weeklyItems} weekly item${weeklyItems === 1 ? '' : 's'}`}
            </div>
          </div>
        )}
        {others.length > 0 && (
          <button type="button" className="row link" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            <span className="icon"><Icon name="list" size={22} /></span><span className="grow">Other Checklists</span>
            <span className="value">{others.length}</span><Disclosure open={picking} />
          </button>
        )}
        {picking && others.map((c) => {
          const entry = fleet.scheduledChecklists(vehicleId).find((e) => e.checklist.id === c.id);
          const draft = loadDraftSummary(fleet.fleetId, vehicleId, c.id);
          return (
            <button type="button" key={c.id} className="row link" style={{ paddingLeft: 56 }} onClick={() => start(c)}>
              <span className="grow">
                {c.name}
                {draft ? <div className="caption">In progress, {draft.checkedIds.length} checked</div>
                  : entry && <div className={`caption ${entry.status === 2 ? 'orange' : ''}`}>{scheduleStatusText(entry)}</div>}
              </span>
              <Chevron />
            </button>
          );
        })}
        </>}
        <Row className={checkedToday ? 'done' : 'muted'} icon={checkedToday ? 'checked' : 'clock'} chevron={false}>
          <span style={{ fontSize: 14 }}>{lastAt
            ? `Last checklist ${dayAndTime(lastAt)}${vehicle.summary?.lastChecklistBy ? ` by ${vehicle.summary.lastChecklistBy}` : ''}`
            : 'No checklist completed yet'}</span>
        </Row>
        {!fleet.canContribute ? (
          <Row icon={unit === 'hr' ? 'clock' : 'gauge'} value={formatDistance(vehicle.odometer, unit)} chevron={false}>{readingName(unit)}</Row>
        ) : <>
        <Row to={`/v/${vehicleId}/report`} icon="problem">Report a Problem</Row>
        <Row to={`/v/${vehicleId}/services/new`} icon="wrench">Log a Service</Row>
        <Row onClick={() => setOdometerOpen(true)} icon={unit === 'hr' ? 'clock' : 'gauge'} value={formatDistance(vehicle.odometer, unit)} chevron={false}>
          Update {readingName(unit)}
        </Row>
        </>}
      </Section>

      <Section>
        <Row to={`/v/${vehicleId}/specs`} icon="clipboard">Fluids, Tires &amp; Pressures</Row>
        <Row to={`/v/${vehicleId}/contents`} icon="package">What's on the Truck</Row>
        {fleet.isManager && (
          <div className="row">
            <span className="icon"><Icon name="key" size={22} /></span><span>Truck Lead</span>
            <select style={{ marginLeft: 'auto' }} aria-label="Truck lead" value={vehicle.contentsEditorUid ?? ''}
              onChange={(e) => setTruckLead(fleet, vehicleId, e.target.value || undefined)}>
              <option value="">None</option>
              {fleet.leadOptions(vehicle).map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}
            </select>
          </div>
        )}
      </Section>

      {scheduled.length > 0 && (
        <Section header="Scheduled Checklists" footer={canPlan ? 'Plan a day for each; drivers see one only if it becomes overdue.' : undefined}>
          {scheduled.map((entry) => (
            <div className="row" key={entry.checklist.id}>
              <span className="grow"><ScheduledRowContent entry={entry} /></span>
              {canPlan && <Link className="btn small secondary" to={`/v/${vehicleId}/plan/${entry.checklist.id}`}>{entry.plannedFor ? 'Change' : 'Plan'}</Link>}
            </div>
          ))}
        </Section>
      )}

      <Section header="Open Defects">
        {openDefects.length === 0 && !fleet.openDefects[vehicleId] && !records.defects.loaded ? <Loading /> : openDefects.length === 0 ? <Row className="muted" icon="ok">No open defects</Row>
          : openDefects.map((d) => (
            <Link key={d.id} className="row link" to={`/defect/vehicle/${vehicleId}/${d.id}`}>
              <span className="grow"><DefectRowContent defect={d} /></span>
            </Link>
          ))}
        {records.defects.items.some((d) => !isOpen(d)) && <Row to={`/v/${vehicleId}/history?tab=defects`} icon="archive">Closed Defects</Row>}
      </Section>

      </div><div>
      <Section header="Chains">
        {chains.inventory && chains.inventory.sizes.length > 0 ? (
          <>
            {sortedChainSizes(chains.inventory).map((size) => {
              const count = chainCount(chains.inventory!, size);
              return <Row key={size.key} value={<span className={count < 0 ? 'red strong' : 'strong'}>{count}</span>}>{chainLabel(size.inches)} chains</Row>;
            })}
            <Row to={`/v/${vehicleId}/chains`} icon="link">{fleet.canContribute ? 'Log Chains' : 'Chain History'}</Row>
          </>
        ) : !chains.loaded ? <Loading /> : fleet.can('editEquipment') ? <Row to={`/v/${vehicleId}/chains`} icon="link">Set Up Chain Tracking</Row>
          : <Row><span className="muted">No chain tracking on this truck</span></Row>}
      </Section>

      <Section header="Chainsaws & Ropes">
        {equipment.length === 0 && <Row><span className="muted">None on this truck</span></Row>}
        {equipment.map((item) => {
          return (
            <Row key={item.id} to={`/equipment/${item.id}`} icon={item.type === 'chainsaw' ? 'chainsaw' : 'rope'}>
              {equipmentName(item)}
              <div className="badges"><EquipmentProblemBadge item={item} /></div>
            </Row>
          );
        })}
        {fleet.can('editEquipment') && <Row to={`/equipment/new?vehicle=${vehicleId}`} icon="add">Add Chainsaw or Rope</Row>}
      </Section>

      <Section header="Maintenance">
        {reminders.length === 0 && (!fleet.reminders[vehicleId] ? <Loading /> : canPlan
          ? <Row to={`/v/${vehicleId}/reminders/new`} icon="bell">Add a maintenance reminder</Row>
          : <Row><span className="muted">No maintenance reminders</span></Row>)}
        {reminders.map((r) => {
          const status = reminderStatus(r, vehicle.odometer, unit);
          const parts: string[] = [];
          const dueOdo = reminderNextOdometer(r);
          if (dueOdo != null) {
            const left = dueOdo - vehicle.odometer;
            parts.push(`${formatDistance(dueOdo, unit)} (${left >= 0 ? `${left.toLocaleString()} left` : `${(-left).toLocaleString()} over`})`);
          }
          const dueDate = reminderNextDate(r);
          if (dueDate) parts.push(mediumDate(dueDate));
          const content = (
            <>
              <span className="grow stack"><span>{reminderTitle(r)}</span><span className="caption">{parts.length ? `Next: ${parts.join(' · ')}` : 'No interval set'}</span></span>
              {status > 0 && <DueBadge status={status} />}
            </>
          );
          return canPlan
            ? <Link key={r.id} className="row link" to={`/v/${vehicleId}/reminders/${r.id}`}>{content}</Link>
            : <div key={r.id} className="row">{content}</div>;
        })}
        {canPlan && reminders.length > 0 && <Row to={`/v/${vehicleId}/reminders/new`} icon="add">Add Reminder</Row>}
      </Section>

      {vehicle.serviceContact && Object.values(vehicle.serviceContact).some(Boolean) && (
        <Section header="Service Shop or Dealer">
          {vehicle.serviceContact.name && <Row icon="wrench" chevron={false}>{vehicle.serviceContact.name}</Row>}
          {vehicle.serviceContact.phone && (phoneHref(vehicle.serviceContact.phone)
            ? <a className="row link accent" href={phoneHref(vehicle.serviceContact.phone)}><span className="icon"><Icon name="phone" size={22} /></span><span className="grow">{vehicle.serviceContact.phone}</span></a>
            : <Row icon="phone" chevron={false}>{vehicle.serviceContact.phone}</Row>)}
          {vehicle.serviceContact.website && (websiteHref(vehicle.serviceContact.website)
            ? <a className="row link accent" href={websiteHref(vehicle.serviceContact.website)} target="_blank" rel="noopener noreferrer"><span className="icon"><Icon name="website" size={22} /></span><span className="grow">{vehicle.serviceContact.website}</span></a>
            : <Row icon="website" chevron={false}>{vehicle.serviceContact.website}</Row>)}
          {vehicle.serviceContact.address && (
            <a className="row link accent" href={mapsHref(vehicle.serviceContact.address)} target="_blank" rel="noopener noreferrer"><span className="icon"><Icon name="map" size={22} /></span><span className="grow wrap">{vehicle.serviceContact.address}</span></a>
          )}
        </Section>
      )}

      <Section footer={showHistory ? undefined : 'Past checklists, service records, plate and VIN.'}>
        <button type="button" className="row link" aria-expanded={showHistory} onClick={toggleHistory}>
          <span className="icon"><Icon name="history" size={22} /></span>
          <span className="grow stack">
            <span className="strong">{fleet.can('seeCosts') ? 'History, Costs & Details' : 'History & Details'}</span>
            {pendingServices > 0 && <span className="caption orange">{pendingServices} service{pendingServices === 1 ? '' : 's'} waiting for sign-off</span>}
          </span>
          <Disclosure open={showHistory} />
        </button>
      </Section>
      {showHistory && <>
      <Section header="Recent Checklists">
        {records.inspections.items.length === 0 && (!records.inspections.loaded ? <Loading /> : <Row><span className="muted">No checklists yet</span></Row>)}
        {records.inspections.items.slice(0, 5).map((i) => (
          <Row key={i.id} to={`/v/${vehicleId}/inspections/${i.id}`}>
            {i.checklistName}
            <div className="caption">
              {i.performedByName} · {dayAndTime(i.completedAt)} · {i.failedCount === 0 ? 'All passed' : `${i.failedCount} failed`}
              {records.inspections.pending.has(i.id) ? ' · waiting to sync' : ''}
            </div>
          </Row>
        ))}
        {records.inspections.items.length > 5 && <Row to={`/v/${vehicleId}/history`}>All Checklists</Row>}
      </Section>

      <Section header="Service History">
        {services.length === 0 && (!records.services.loaded ? <Loading /> : <Row><span className="muted">No services logged</span></Row>)}
        {(showAllServices ? services : services.slice(0, 5)).map((s) => {
          const canEdit = fleet.canEditService(s);
          const reviewable = fleet.can('approve') && s.status === 'pending';
          const cost = records.costs[s.id];
          return (
            <Row key={s.id} to={reviewable ? `/v/${vehicleId}/services/${s.id}/review` : canEdit ? `/v/${vehicleId}/services/${s.id}` : undefined}
              value={cost != null ? formatCurrency(cost) : undefined}>
              {serviceTitle(s)}
              <div className="caption">{shortDate(s.date)} · {formatDistance(s.odometer, unit)}{s.shop ? ` · ${s.shop}` : ''}</div>
              {s.status === 'pending' && <div className="caption orange"><Icon name="hourglass" /> Logged by {s.createdByName}{reviewable ? ' — tap to review' : ' — waiting for sign-off'}</div>}
              {s.status === 'rejected' && <div className="caption red">Not approved{s.reviewNote ? `: ${s.reviewNote}` : ''}</div>}
            </Row>
          );
        })}
        {services.length > 5 && !showAllServices && <Row onClick={() => setShowAllServices(true)}>Show All ({services.length})</Row>}
      </Section>

      {fleet.can('seeCosts') && services.length > 0 && (
        <Section header="Costs">
          <Row value={records.costsLoaded ? formatCurrency(spentThisYear) : '…'}>This year</Row>
          <Row value={records.costsLoaded ? formatCurrency(totalSpent) : '…'}>All time</Row>
        </Section>
      )}

      <Section header="Details">
        {vehicle.licensePlate && <Row value={vehicle.licensePlate}>License plate</Row>}
        {vehicle.vin && <Row value={<span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14 }}>{vehicle.vin}</span>}>VIN</Row>}
        <Row value={readingName(unit) === 'Hour meter' ? 'Hours' : unit === 'km' ? 'Kilometers' : 'Miles'}>Reading</Row>
      </Section>

      </>}

      {fleet.can('editTrucks') && (
        <Section>
          <Row to={`/v/${vehicleId}/edit`} icon="edit">Edit Vehicle</Row>
          {fleet.isManager && <Row className="destructive" onClick={deleteIt} chevron={false} icon="trash">Delete Vehicle</Row>}
        </Section>
      )}
      </div></div>
      {odometerOpen && <OdometerSheet vehicle={vehicle} onClose={() => setOdometerOpen(false)} />}
    </Page>
  );
}

const Loading = () => <Row className="muted">Loading…</Row>;

/** Asks for the current reading, and checks one that dropped or jumped too far before saving it. */
function OdometerSheet({ vehicle, onClose }: { vehicle: Vehicle; onClose: () => void }) {
  const fleet = useFleet();
  const unit = fleet.unitOf(vehicle);
  const [text, setText] = useState('');
  const [asked, setAsked] = useState<string>();
  const check = checkReading(text, vehicle.odometer, unit, vehicle.odometerUpdatedAt);
  const question = asked === text ? readingQuestion(check, unit) : undefined;
  function save() {
    if (check.kind === 'missing') return;
    if (check.kind !== 'ok' && asked !== text) { setAsked(text); return; }
    updateOdometer(fleet, vehicle, check.value);
    onClose();
  }
  return (
    <Sheet title={`Update ${readingName(unit)}`} action={question ? 'Yes, Save' : 'Save'} disabled={check.kind === 'missing'} onAction={save} onClose={onClose}>
      <Section footer={question ? undefined : `Last: ${formatDistance(vehicle.odometer, unit)}${vehicle.odometerUpdatedAt ? `, ${dayAndTime(vehicle.odometerUpdatedAt)}` : ''}.`}>
        <Field label="Reading now">
          <input inputMode="numeric" className="right" autoFocus value={text} placeholder={vehicle.odometer.toLocaleString()} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
          <span className="unit">{unit}</span>
        </Field>
      </Section>
      {question && <div role="alert"><Banner color="red" icon="alert">{question}</Banner></div>}
    </Sheet>
  );
}
