import { useEffect } from 'react';
import { createBrowserRouter, Link, matchPath, Navigate, NavLink, Route, RouterProvider, Routes, useLocation, useParams } from 'react-router-dom';
import { session } from './data/session';
import { saveOfflineCopy } from './data/offline';
import { signal } from './data/signal';
import { useObservable } from './data/store';
import type { FleetStore } from './data/fleet';
import { ErrorToast, LoadingScreen, NoticeBar } from './ui/kit';
import { Icon } from './ui/icons';
import { eraseExpiredVehicles } from './data/actions';
import { useReopenForm } from './ui/useKeptForm';
import { useWide } from './ui/wide';
import { isMinorDefect } from './logic/model';
import { SignInPage, VerifyEmailPage } from './pages/Auth';
import { FleetPickerPage } from './pages/Fleets';
import { FleetListPage, VehicleSideList } from './pages/FleetList';
import { VehiclePage } from './pages/Vehicle';
import { ChecklistPage } from './pages/Checklist';
import { DefectsPage, DefectDetailPage, ReportDefectPage } from './pages/Defects';
import { UpcomingPage, PlanChecklistPage } from './pages/Upcoming';
import { SettingsPage, ProfilePage, DeleteAccountPage, DataStoragePage, RecentlyDeletedPage } from './pages/Settings';
import { RestorePage, RestoreReviewPage } from './pages/Restore';
import { SpecsPage, SpecsEditPage } from './pages/Specs';
import { ContentsPage } from './pages/Contents';
import { VehicleFormPage } from './pages/VehicleForm';
import { ReminderFormPage, ServiceFormPage, ServiceReviewPage, HistoryPage, InspectionPage } from './pages/Records';
import { MembersPage, MemberPage, InvitePage } from './pages/Members';
import { ChecklistsAdminPage, ChecklistEditorPage } from './pages/ChecklistsAdmin';
import { PrintChecklistPage, PrintContentsPage } from './pages/Print';
import { EquipmentListPage, EquipmentPage, EquipmentFormPage } from './pages/Equipment';
import { ChainsPage, ChainTotalsPage } from './pages/Chains';

export function App() {
  useObservable(session);
  if (session.loading) return <LoadingScreen waitingFor={['sign-in']} />;
  return <RouterProvider router={router} />;
}

// One route that holds the whole website: this kind of router can ask before leaving a page with unsaved edits.
const router = createBrowserRouter([{ path: '*', element: <><ErrorToast /><Gate /></> }]);

function Gate() {
  useObservable(session); // the router keeps this element, so App re-rendering does not reach it
  if (!session.user) return <div className="app no-tabs"><SignInPage /></div>;
  if (session.needsEmailVerification) return <div className="app no-tabs"><VerifyEmailPage /></div>;
  if (!session.membershipsLoaded) return <LoadingScreen waitingFor={['your fleets']} />;
  if (!session.fleet) {
    return (
      <div className="app no-tabs">
        <Routes><Route path="*" element={<FleetPickerPage initial />} /></Routes>
      </div>
    );
  }
  return <Main key={session.fleet.fleetId} />;
}

/** Saves the fleet's records on the phone shortly after opening, when signal returns, and every hour. */
function useOfflineCopy(fleet: FleetStore) {
  const { ready } = fleet;
  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    let running = false;
    const save = async () => {
      if (running || !signal.online) return;
      running = true;
      await saveOfflineCopy(fleet, () => stopped).catch(() => undefined);
      running = false;
    };
    const first = setTimeout(save, 3000);
    const hourly = setInterval(save, 3600_000);
    const unsubscribe = signal.subscribe(save);
    return () => { stopped = true; clearTimeout(first); clearInterval(hourly); unsubscribe(); };
  }, [fleet, ready]);
}

/** The truck a page belongs to, so a computer can show the truck list beside it. */
function openVehicleId(path: string, fleet: FleetStore): string | undefined {
  const ofEquipment = (id = '') => fleet.vehicle(fleet.equipmentItem(id)?.vehicleId ?? '')?.id;
  const id = matchPath('/v/:id/*', path)?.params.id;
  if (id) return fleet.vehicle(id)?.id;
  const defect = matchPath('/defect/:kind/:id/*', path)?.params;
  if (defect) return defect.kind === 'equipment' ? ofEquipment(defect.id) : fleet.vehicle(defect.id ?? '')?.id;
  return ofEquipment(matchPath('/equipment/:id/*', path)?.params.id);
}

/** Starts fresh for each truck: on a computer you can go straight from one truck to another. */
const VehicleById = () => <VehiclePage key={useParams().vehicleId} />;

function Main() {
  const fleet = useObservable(session.fleet!);
  const defectsBadge = fleet.allOpenDefects.filter((e) => !isMinorDefect(e.defect)).length + (fleet.can('approve') ? fleet.allPendingServices.length : 0)
    + (fleet.can('editEquipment') ? fleet.allPendingLengthChanges.length : 0);
  useOfflineCopy(fleet);
  // Trucks deleted over 30 days ago are erased by whichever owner opens the website or app next.
  const expired = fleet.expiredVehicles.length;
  useEffect(() => { if (fleet.isOwner && expired) eraseExpiredVehicles(fleet); }, [fleet, fleet.isOwner, expired]);
  useReopenForm(fleet);
  const wide = useWide();
  const { pathname } = useLocation();
  if (!fleet.ready) return <LoadingScreen waitingFor={fleet.waitingFor} />;
  const openId = wide ? openVehicleId(pathname, fleet) : undefined;
  return (
    <div className={`app${openId ? ' with-list' : ''}${pathname === '/' ? ' fleet-home' : ''}`}>
      {openId && <VehicleSideList openId={openId} />}
      <main>
      <Routes>
        <Route path="/" element={<FleetListPage />} />
        <Route path="/defects" element={<DefectsPage />} />
        <Route path="/upcoming" element={<UpcomingPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/settings/profile" element={<ProfilePage />} />
        <Route path="/settings/fleets" element={<FleetPickerPage />} />
        <Route path="/settings/delete-account" element={<DeleteAccountPage />} />
        <Route path="/settings/storage" element={<DataStoragePage />} />
        <Route path="/settings/restore" element={<RestorePage />} />
        <Route path="/settings/restore/:restoreId" element={<RestoreReviewPage />} />
        <Route path="/settings/members" element={<MembersPage />} />
        <Route path="/settings/members/:memberId" element={<MemberPage />} />
        <Route path="/settings/invite" element={<InvitePage />} />
        <Route path="/settings/checklists" element={<ChecklistsAdminPage />} />
        <Route path="/settings/checklists/:checklistId" element={<ChecklistEditorPage />} />
        <Route path="/settings/deleted" element={<RecentlyDeletedPage />} />
        <Route path="/settings/equipment" element={<EquipmentListPage />} />
        <Route path="/settings/chains" element={<ChainTotalsPage />} />
        <Route path="/v/new" element={<VehicleFormPage />} />
        <Route path="/v/:vehicleId" element={<VehicleById />} />
        <Route path="/v/:vehicleId/edit" element={<VehicleFormPage />} />
        <Route path="/v/:vehicleId/checklist/:checklistId" element={<ChecklistPage />} />
        <Route path="/v/:vehicleId/specs" element={<SpecsPage />} />
        <Route path="/v/:vehicleId/specs/edit" element={<SpecsEditPage />} />
        <Route path="/v/:vehicleId/contents" element={<ContentsPage />} />
        <Route path="/report" element={<ReportDefectPage key="quick" quick />} />
        <Route path="/v/:vehicleId/report" element={<ReportDefectPage />} />
        <Route path="/v/:vehicleId/reminders/:reminderId" element={<ReminderFormPage />} />
        <Route path="/v/:vehicleId/services/:serviceId" element={<ServiceFormPage />} />
        <Route path="/v/:vehicleId/services/:serviceId/review" element={<ServiceReviewPage />} />
        <Route path="/v/:vehicleId/history" element={<HistoryPage />} />
        <Route path="/v/:vehicleId/inspections/:inspectionId" element={<InspectionPage />} />
        <Route path="/v/:vehicleId/chains" element={<ChainsPage />} />
        <Route path="/v/:vehicleId/plan/:checklistId" element={<PlanChecklistPage />} />
        <Route path="/defect/:kind/:ownerId/:defectId" element={<DefectDetailPage />} />
        <Route path="/print/checklist/:checklistId" element={<PrintChecklistPage />} />
        <Route path="/print/contents/:vehicleId" element={<PrintContentsPage />} />
        <Route path="/equipment/new" element={<EquipmentFormPage />} />
        <Route path="/equipment/:equipmentId" element={<EquipmentPage />} />
        <Route path="/equipment/:equipmentId/edit" element={<EquipmentFormPage />} />
        <Route path="/equipment/:equipmentId/report" element={<ReportDefectPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </main>
      <NoticeBar />
      <nav className="tabbar" aria-label="Main">
        {wide && <div className="side-brand"><img src="/icon-192.png" alt="" /><span>{fleet.fleet?.name ?? 'Jabroni Jalopies'}</span></div>}
        {wide && <Link className="btn side-report" to="/report"><Icon name="warning" />Quick Defect</Link>}
        <NavLink to="/" end className={({ isActive }) => (isActive || openId ? 'active' : '')}><Icon name="carFill" size={24} />Fleet</NavLink>
        <NavLink to="/defects"><Icon name="warning" size={24} />Defects{defectsBadge > 0 && <span className="tab-badge">{defectsBadge}</span>}</NavLink>
        <NavLink to="/upcoming"><Icon name="calendar" size={24} />Upcoming</NavLink>
        <NavLink to="/settings"><Icon name="settings" size={24} />Settings</NavLink>
      </nav>
    </div>
  );
}
