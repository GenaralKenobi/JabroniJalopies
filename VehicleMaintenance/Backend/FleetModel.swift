import FirebaseFirestore
import Foundation

/// Live data for the fleet that's currently open. Firestore listeners keep it
/// up to date, and they keep working from the on-device cache when offline.
@MainActor
@Observable
final class FleetModel {
    let fleetId: String
    let uid: String
    let email: String

    private(set) var fleet: Fleet?
    /// This person's own profile in the fleet.
    private(set) var myMember: Member?
    /// Everyone in the fleet. Managers always load it; others only while a screen that
    /// needs it (Members) is open.
    private(set) var allMembers: [Member]?
    private(set) var vehicles: [Vehicle] = []
    /// Vehicles deleted in the last 30 days, newest first (managers can restore them).
    private(set) var deletedVehicles: [Vehicle] = []
    /// Vehicles whose 30 days are up, waiting to be erased.
    private(set) var expiredVehicles: [Vehicle] = []
    @ObservationIgnored var isErasing = false
    @ObservationIgnored var eraseTried: Set<String> = []
    /// The truck last checked on this phone, shown first in the fleet list.
    private(set) var lastCheckedVehicleId: String?
    private(set) var vehiclesLoaded = false
    private(set) var checklists: [ChecklistTemplate] = []
    /// Items moved between trucks in the last few days (see `unseenMoves`).
    private(set) var recentMoves: [ItemMove] = []
    private(set) var invites: [Invite] = []
    // Per-truck details, keyed by vehicle id. To keep reads (and cost) down, these are
    // only loaded when needed: for a truck whose page is open, for screens that list
    // them across the fleet while they're open, on managers' phones, or when the truck's
    // summary says there's something there (see `wantedFeeds`).
    private(set) var reminders: [String: [Reminder]] = [:]
    private(set) var openDefects: [String: [Defect]] = [:]
    private(set) var pendingServices: [String: [ServiceRecord]] = [:]
    /// Scanned receipts not dealt with yet: everyone's for managers, their own for drivers.
    private(set) var openReceipts: [String: [ScannedReceipt]] = [:]
    /// Chain sizes and counts, keyed by vehicle id.
    private(set) var chainInventories: [String: ChainInventory] = [:]
    /// When repeating checklist items were last done, keyed by vehicle id (from each truck's document).
    private(set) var checklistStates: [String: ChecklistState] = [:]
    /// Chainsaws and ropes on visible trucks (managers: all, including unassigned).
    private(set) var equipment: [Equipment] = []
    /// Open defects keyed by equipment id.
    private(set) var equipmentDefects: [String: [Defect]] = [:]
    /// Rope length reductions waiting for a manager, keyed by equipment id.
    private(set) var pendingLengthChanges: [String: [LengthChange]] = [:]
    /// Members' email and phone, keyed by uid. Managers get everyone's; others only their own.
    private(set) var contacts: [String: MemberContact] = [:]
    private var contactsListener: ListenerRegistration?
    private var contactsListenerIsManager: Bool?
    /// Whether receipts were asked for from everyone or only this person.
    private var receiptsForEveryone: Bool?

    private let onLostAccess: () -> Void
    private var baseListeners: [ListenerRegistration] = []
    private var vehicleListener: ListenerRegistration?
    private var vehicleQueryKey: String?
    private var inviteListener: ListenerRegistration?
    private var perVehicle: [String: [VehicleFeed: ListenerRegistration]] = [:]
    private var equipmentListeners: [String: ListenerRegistration] = [:]
    private var equipmentByQuery: [String: [Equipment]] = [:]
    private var perEquipment: [String: [EquipmentFeed: ListenerRegistration]] = [:]
    private var myMemberListener: ListenerRegistration?
    private var allMembersListener: ListenerRegistration?
    // What screens currently need (reference counts).
    @ObservationIgnored private var watchedVehicles: [String: Int] = [:]
    @ObservationIgnored private var watchedEquipment: [String: Int] = [:]
    @ObservationIgnored private var allRemindersWatchers = 0
    @ObservationIgnored private var allChainsWatchers = 0
    @ObservationIgnored private var memberListWatchers = 0

    enum VehicleFeed: Hashable { case defects, reminders, pendingServices, chains, receipts }
    enum EquipmentFeed: Hashable { case defects, lengthChanges }
    private var stopped = false
    private var verifyingAccess = false
    private var reconnects = 0
    private var lastSyncedFleetName: String?
    /// Batches schedule-alert updates while lots of truck data arrives at once.
    @ObservationIgnored var scheduleAlertTask: Task<Void, Never>?
    /// Batches updates to the open-defect photos kept on this phone.
    @ObservationIgnored var savedPhotosTask: Task<Void, Never>?

    init(fleetId: String, uid: String, email: String, onLostAccess: @escaping () -> Void) {
        self.fleetId = fleetId
        self.uid = uid
        self.email = email
        self.onLostAccess = onLostAccess
        lastCheckedVehicleId = UserDefaults.standard.string(forKey: "lastTruck.\(fleetId).\(uid)")
        start()
    }

    func rememberTruck(_ vehicleId: String) {
        lastCheckedVehicleId = vehicleId
        UserDefaults.standard.set(vehicleId, forKey: "lastTruck.\(fleetId).\(uid)")
    }

    // MARK: Derived state

    var me: Member? { myMember }
    /// Everyone in the fleet if loaded; otherwise just this person.
    var members: [Member] { allMembers ?? (myMember.map { [$0] } ?? []) }
    var membersLoaded: Bool { allMembers != nil }
    var isManager: Bool { me?.role == .manager }
    var isOwner: Bool { myLevel == .owner }
    var myLevel: AccessLevel { me.map { level(of: $0) } ?? .driver }
    /// Everyone but viewers: checklists, problems, mileage and services for approval.
    var canContribute: Bool { myLevel != .viewer }
    func can(_ ability: Ability) -> Bool { me?.allows(ability) ?? false }
    var canEditCosts: Bool { can(.seeCosts) && (can(.approve) || can(.logServices)) }
    /// Receipts show prices.
    var canReviewReceipts: Bool { can(.seeCosts) && can(.approve) }
    /// People who deal with what others report load every truck's details, to keep the counts right.
    private var overseesFleet: Bool { isManager || can(.closeProblems) || can(.approve) || can(.editEquipment) }

    /// Doesn't need a manager's approval for services.
    var servicesCountImmediately: Bool { can(.logServices) || can(.approve) }

    /// Approvers can change any entry. Others only their own, until it's reviewed (or any time if it needed no approval).
    func canEdit(_ record: ServiceRecord) -> Bool {
        guard canContribute else { return false }
        return can(.approve) || (record.createdBy == uid && (can(.logServices) || record.status == .pending))
    }

    /// Service history is permanent, so only an owner can delete from it.
    func canDelete(_ record: ServiceRecord) -> Bool {
        isOwner || (canContribute && record.createdBy == uid && record.status == .pending)
    }

    func level(of member: Member) -> AccessLevel {
        fleet?.isOwner(member, members: allMembers) == true ? .owner : member.level
    }
    var myName: String { me?.displayName ?? email }
    var person: InspectionPlanner.Person { .init(uid: uid, name: myName) }
    var photosEnabled: Bool { fleet?.photosEnabled ?? false }
    var usage: UsageReport { UsageReport(usage: fleet?.usage) }

    var sortedVehicles: [Vehicle] {
        vehicles.sorted { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }
    }

    /// The trucks this person uses: only worth pulling out of the list when there are several.
    var yourVehicles: [Vehicle] {
        vehicles.count < 3 ? [] : FleetOrder.yourVehicles(sortedVehicles, lastCheckedId: lastCheckedVehicleId, uid: uid)
    }

    var managers: [Member] { members.filter { $0.role == .manager } }
    var owners: [Member] { members.filter { level(of: $0) == .owner } }

    func vehicle(_ id: String?) -> Vehicle? {
        guard let id else { return nil }
        return vehicles.first { $0.id == id }
    }

    func member(_ uid: String) -> Member? { members.first { $0.id == uid } }

    /// The unit a vehicle's reading is in: its own (e.g. hours) or the fleet's.
    func unit(of vehicle: Vehicle?) -> DistanceUnit { DistanceUnit.resolved(vehicle?.readingUnit) }

    func condition(of vehicleId: String?) -> VehicleCondition {
        guard let vehicleId else { return .ok }
        if let defects = openDefects[vehicleId] { return VehicleCondition(openDefects: defects) }
        return VehicleSummaries.condition(vehicle(vehicleId)?.summary)
    }

    func reminderStatus(of vehicle: Vehicle) -> DueStatus? {
        guard let id = vehicle.id else { return nil }
        if let items = reminders[id] {
            return items.isEmpty ? nil : items.map { $0.status(currentOdometer: vehicle.odometer, unit: vehicle.unit) }.max()
        }
        // Not loaded on this phone: use the truck's summary.
        return VehicleSummaries.reminderStatus(vehicle.summary, odometer: vehicle.odometer, unit: vehicle.unit)
    }

    func checklists(for vehicleId: String) -> [ChecklistTemplate] {
        checklists.filter { $0.applies(to: vehicleId) }
    }

    /// Repeating items (weekly, monthly…) currently due on a truck, across its checklists.
    func dueRepeatingItems(on vehicleId: String, now: Date = .now) -> [ChecklistItem] {
        let lastDone = checklistStates[vehicleId]?.lastDone ?? [:]
        return checklists(for: vehicleId).flatMap(\.items).filter { item in
            item.frequency != nil && PeriodicSchedule.isDue(item.frequency, lastDone: lastDone[item.id], now: now)
        }
    }

    /// Open defects across visible trucks and their equipment, unsafe and newest first.
    var allOpenDefects: [DefectEntry] {
        let vehicleEntries = sortedVehicles.flatMap { vehicle in
            (openDefects[vehicle.id ?? ""] ?? []).map {
                DefectEntry(owner: .vehicle(vehicle.id ?? ""), context: vehicle.displayName, defect: $0)
            }
        }
        let equipmentEntries = equipment.flatMap { item in
            (equipmentDefects[item.id ?? ""] ?? []).map {
                DefectEntry(owner: .equipment(item.id ?? ""), context: context(for: .equipment(item.id ?? "")), defect: $0)
            }
        }
        return (vehicleEntries + equipmentEntries).sorted { lhs, rhs in
            if lhs.defect.urgencyRank != rhs.defect.urgencyRank { return lhs.defect.urgencyRank < rhs.defect.urgencyRank }
            return lhs.defect.reportedAt > rhs.defect.reportedAt
        }
    }

    /// The list of saws and ropes has arrived, so none with a problem is still missing.
    private var equipmentLoaded: Bool {
        !equipmentListeners.isEmpty && equipmentListeners.keys.allSatisfy { equipmentByQuery[$0] != nil }
    }

    /// Nothing open on this truck or the saws and ropes on it. False while that isn't known yet.
    func hasNoOpenDefects(on vehicle: Vehicle) -> Bool {
        let id = vehicle.id ?? ""
        return equipmentLoaded && VehicleSummaries.nothingOpen(loaded: openDefects[id], count: vehicle.summary?.openDefects)
            && equipment.allSatisfy { $0.vehicleId != id || hasNoOpenDefects(on: $0) }
    }

    private func hasNoOpenDefects(on item: Equipment) -> Bool {
        VehicleSummaries.nothingOpen(loaded: equipmentDefects[item.id ?? ""], count: item.summary?.openDefects)
    }

    /// Nothing open anywhere this person can see.
    var hasNoOpenDefects: Bool {
        !sortedVehicles.isEmpty && sortedVehicles.allSatisfy { hasNoOpenDefects(on: $0) } && equipment.allSatisfy { hasNoOpenDefects(on: $0) }
    }

    var allPendingServices: [(vehicle: Vehicle, record: ServiceRecord)] {
        sortedVehicles.flatMap { vehicle in
            (pendingServices[vehicle.id ?? ""] ?? []).map { (vehicle: vehicle, record: $0) }
        }
        .sorted { $0.record.date > $1.record.date }
    }

    // MARK: Equipment

    func equipment(_ id: String?) -> Equipment? {
        guard let id else { return nil }
        return equipment.first { $0.id == id }
    }

    func equipment(on vehicleId: String, type: EquipmentType? = nil) -> [Equipment] {
        equipment
            .filter { $0.vehicleId == vehicleId && (type == nil || $0.type == type) }
            .sorted { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }
    }

    /// Equipment whose truck no longer exists (managers can move it).
    var unassignedEquipment: [Equipment] {
        let vehicleIds = Set(vehicles.compactMap(\.id))
        return equipment.filter { !vehicleIds.contains($0.vehicleId) }
    }

    func condition(ofEquipment equipmentId: String?) -> VehicleCondition {
        guard let equipmentId else { return .ok }
        return VehicleCondition(openDefects: equipmentDefects[equipmentId] ?? [])
    }

    /// Equipment on a truck that needs attention: open defects (not minor ones) or a rope below its minimum length.
    func equipmentAlerts(on vehicleId: String) -> [EquipmentAlert] {
        equipment(on: vehicleId).compactMap { item in
            let defects = (equipmentDefects[item.id ?? ""] ?? []).filter { !$0.isMinor }
            guard !defects.isEmpty || item.isBelowMinimumLength else { return nil }
            return EquipmentAlert(equipment: item, defects: defects)
        }
    }

    var allPendingLengthChanges: [(equipment: Equipment, change: LengthChange)] {
        equipment.flatMap { item in
            (pendingLengthChanges[item.id ?? ""] ?? []).map { (equipment: item, change: $0) }
        }
        .sorted { $0.change.submittedAt > $1.change.submittedAt }
    }

    func context(for owner: DefectOwner) -> String {
        switch owner {
        case .vehicle(let id):
            return vehicle(id)?.displayName ?? "Vehicle"
        case .equipment(let id):
            guard let item = equipment(id) else { return "Equipment" }
            let truck = vehicle(item.vehicleId)?.displayName
            return [item.displayName, truck].compactMap { $0 }.joined(separator: " · ")
        }
    }

    var allReminders: [(vehicle: Vehicle, reminder: Reminder)] {
        sortedVehicles.flatMap { vehicle in
            (reminders[vehicle.id ?? ""] ?? []).map { (vehicle: vehicle, reminder: $0) }
        }
    }

    // MARK: Listeners

    private func start() {
        baseListeners.append(FS.fleet(fleetId).addSnapshotListener { [weak self] snapshot, error in
            MainActor.assumeIsolated {
                guard let self else { return }
                if let error { self.handleListenerError(error); return }
                guard let snapshot else { return }
                if !snapshot.exists && !snapshot.metadata.isFromCache {
                    self.lostAccess()
                    return
                }
                self.fleet = try? snapshot.data(as: Fleet.self)
                self.applyFleetSettings()
                self.checkUsageAlert()
            }
        })

        // This person's own profile: their role and what they can see.
        myMemberListener = FS.members(fleetId).document(uid).addSnapshotListener { [weak self] snapshot, error in
            MainActor.assumeIsolated {
                guard let self else { return }
                if let error { self.handleListenerError(error); return }
                guard let snapshot else { return }
                if !snapshot.exists && !snapshot.metadata.isFromCache {
                    self.lostAccess()
                    return
                }
                self.myMember = try? snapshot.data(as: Member.self)
                self.configureRoleDependentListeners()
                self.checkUsageAlert()
            }
        }

        let since = Calendar.current.date(byAdding: .day, value: -ItemMoves.noticeDays, to: .now) ?? .now
        let movesQuery = FS.itemMoves(fleetId).whereField("movedAt", isGreaterThan: since)
            .order(by: "movedAt", descending: true).limit(to: 50)
        baseListeners.append(firestoreListen(movesQuery) { [weak self] (items: [ItemMove], _) in
            self?.recentMoves = items
        })

        baseListeners.append(firestoreListen(FS.checklists(fleetId)) { [weak self] (items: [ChecklistTemplate], _) in
            self?.checklists = items.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            self?.scheduleAlertsSoon()
        })
    }

    func stop() {
        stopped = true
        removeAllListeners()
    }

    private func removeAllListeners() {
        baseListeners.forEach { $0.remove() }
        baseListeners.removeAll()
        myMemberListener?.remove()
        myMemberListener = nil
        allMembersListener?.remove()
        allMembersListener = nil
        vehicleListener?.remove()
        inviteListener?.remove()
        perVehicle.values.flatMap(\.values).forEach { $0.remove() }
        perVehicle.removeAll()
        equipmentListeners.values.forEach { $0.remove() }
        equipmentListeners.removeAll()
        perEquipment.values.flatMap(\.values).forEach { $0.remove() }
        perEquipment.removeAll()
        vehicleListener = nil
        vehicleQueryKey = nil
        inviteListener = nil
        contactsListener?.remove()
        contactsListener = nil
        contactsListenerIsManager = nil
        equipmentByQuery.removeAll()
    }

    private func handleListenerError(_ error: Error) {
        if error.isPermissionDenied {
            verifyAccess()
        } else {
            ErrorCenter.shared.report(error, "Syncing fleet")
        }
    }

    /// A permission error can be temporary: right after creating or joining a fleet,
    /// the server may not have the new membership yet. Wait for this phone's pending
    /// writes, then check the membership on the server before giving up on the fleet.
    private func verifyAccess() {
        guard !verifyingAccess, !stopped else { return }
        verifyingAccess = true
        FS.db.waitForPendingWrites { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.stopped else { return }
                FS.members(self.fleetId).document(self.uid).getDocument(source: .server) { snapshot, error in
                    MainActor.assumeIsolated {
                        guard !self.stopped else { return }
                        self.verifyingAccess = false
                        if let snapshot, snapshot.exists {
                            // Still a member: reconnect everything (a few times at most, so an
                            // unexpected server problem can't cause an endless reconnect loop).
                            guard self.reconnects < 3 else {
                                ErrorCenter.shared.message = "Some fleet data couldn't sync. Close and reopen the app to try again."
                                return
                            }
                            self.reconnects += 1
                            self.removeAllListeners()
                            self.start()
                        } else if error == nil || error?.isPermissionDenied == true {
                            self.lostAccess()
                        }
                        // Network errors: keep working from the cache and try again later.
                    }
                }
            }
        }
    }

    private func lostAccess() {
        guard !stopped else { return }
        stop()
        onLostAccess()
    }

    /// The vehicle query depends on the person's role and visibility.
    private func configureRoleDependentListeners() {
        guard let me else { return }
        let seesAll = me.role == .manager || me.seesAllVehicles
        let key = seesAll ? "all" : "assigned"
        if key != vehicleQueryKey {
            vehicleQueryKey = key
            vehicleListener?.remove()
            let query: Query = seesAll
                ? FS.vehicles(fleetId)
                : FS.vehicles(fleetId).whereField("assignedUids", arrayContains: uid)
            vehicleListener = firestoreListen(query, onError: { [weak self] in self?.handleListenerError($0) }) {
                [weak self] (items: [Vehicle], _) in
                guard let self else { return }
                vehicles = items.filter { $0.deletedBy == nil }
                let deleted = items.filter { $0.deletedBy != nil }
                deletedVehicles = deleted.filter { $0.eraseStartedAt == nil }
                    .sorted { ($0.deletedAt ?? .distantFuture) > ($1.deletedAt ?? .distantFuture) }
                expiredVehicles = deleted.filter { $0.deletedAt.map { RecentlyDeleted.daysLeft(deletedAt: $0) == 0 } ?? false }
                eraseExpiredVehicles()
                var states: [String: ChecklistState] = [:]
                for vehicle in vehicles { if let id = vehicle.id { states[id] = vehicle.checklistState ?? ChecklistState() } }
                checklistStates = states
                vehiclesLoaded = true
                updatePerVehicleListeners()
                scheduleAlertsSoon()
                updateEquipmentListeners()
            }
            equipmentListeners.values.forEach { $0.remove() }
            equipmentListeners.removeAll()
            equipmentByQuery.removeAll()
            updateEquipmentListeners()
        }

        // Contact details: managers see everyone's, others only their own.
        if contactsListenerIsManager != (me.role == .manager) {
            contactsListenerIsManager = me.role == .manager
            contactsListener?.remove()
            contacts = [:]
            if me.role == .manager {
                contactsListener = firestoreListen(FS.contacts(fleetId)) { [weak self] (items: [MemberContact], _) in
                    var map: [String: MemberContact] = [:]
                    for item in items { if let id = item.id { map[id] = item } }
                    self?.contacts = map
                }
            } else {
                let myUid = self.uid
                contactsListener = FS.contacts(fleetId).document(myUid).addSnapshotListener { [weak self] snapshot, _ in
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        if let contact = try? snapshot?.data(as: MemberContact.self) {
                            self.contacts = [myUid: contact]
                        }
                    }
                }
            }
        }

        updateMemberListListener()
        // Which receipts can be asked for depends on seeing costs, so ask again if that changes.
        if receiptsForEveryone != can(.seeCosts) {
            receiptsForEveryone = can(.seeCosts)
            for vehicleId in Array(perVehicle.keys) {
                perVehicle[vehicleId]?.removeValue(forKey: .receipts)?.remove()
                clear(.receipts, vehicleId: vehicleId)
            }
        }
        // What's loaded per truck depends on the role (managers load more).
        updatePerVehicleListeners()
        updatePerEquipmentListeners()

        // Managers' phones get instant defect alerts (the person can turn this off in Settings).
        if me.role == .manager {
            Task { await PushRegistration.shared.enableIfWanted() }
        }

        if can(.invite), inviteListener == nil {
            let query = FS.invites
                .whereField("fleetId", isEqualTo: fleetId)
                .whereField("status", isEqualTo: InviteStatus.pending.rawValue)
            inviteListener = firestoreListen(query) { [weak self] (items: [Invite], _) in
                self?.invites = items.sorted { $0.email < $1.email }
            }
        } else if !can(.invite) {
            inviteListener?.remove()
            inviteListener = nil
            invites = []
        }
        if me.role != .manager {
            // Maintenance reminder and schedule notifications are for managers only.
            ReminderNotifications.sync([], prefix: fleetId)
            ScheduleAlerts.sync(fleetId: fleetId, alerts: [])
        }
    }

    /// Members who see the whole fleet listen to all equipment; restricted drivers
    /// listen per assigned truck (the security rules require that query shape).
    private func updateEquipmentListeners() {
        guard let me else { return }
        let seesAll = me.role == .manager || me.seesAllVehicles
        let wanted: Set<String> = seesAll ? ["*"] : Set(vehicles.compactMap(\.id))
        for key in Set(equipmentListeners.keys).subtracting(wanted) {
            equipmentListeners[key]?.remove()
            equipmentListeners[key] = nil
            equipmentByQuery[key] = nil
        }
        for key in wanted.subtracting(equipmentListeners.keys) {
            let query: Query = key == "*"
                ? FS.equipmentCollection(fleetId)
                : FS.equipmentCollection(fleetId).whereField("vehicleId", isEqualTo: key)
            equipmentListeners[key] = firestoreListen(query) { [weak self] (items: [Equipment], _) in
                guard let self else { return }
                equipmentByQuery[key] = items
                equipment = equipmentByQuery.values.flatMap { $0 }
                updatePerEquipmentListeners()
            }
        }
        equipment = equipmentByQuery.filter { wanted.contains($0.key) }.values.flatMap { $0 }
        updatePerEquipmentListeners()
    }

    // MARK: Loading details only when needed

    // How long details stay loaded after a screen closes. Moving between a truck's page and
    // its sub-screens (or between tabs) would otherwise tear the listeners down and rebuild
    // them each time, which flashes empty sections and re-reads data.
    private static let releaseDelay: Duration = .seconds(20)

    private func releaseLater(_ action: @escaping @MainActor (FleetModel) -> Void) {
        Task { [weak self] in
            try? await Task.sleep(for: Self.releaseDelay)
            guard let self, !self.stopped else { return }
            action(self)
        }
    }

    /// A screen showing this truck's details is open (call `unwatch` when it closes).
    func watch(vehicle vehicleId: String) {
        watchedVehicles[vehicleId, default: 0] += 1
        updatePerVehicleListeners()
    }

    func unwatch(vehicle vehicleId: String) {
        releaseLater { model in
            model.watchedVehicles[vehicleId] = max(0, (model.watchedVehicles[vehicleId] ?? 0) - 1)
            model.updatePerVehicleListeners()
        }
    }

    func watch(equipment equipmentId: String) {
        watchedEquipment[equipmentId, default: 0] += 1
        updatePerEquipmentListeners()
    }

    func unwatch(equipment equipmentId: String) {
        releaseLater { model in
            model.watchedEquipment[equipmentId] = max(0, (model.watchedEquipment[equipmentId] ?? 0) - 1)
            model.updatePerEquipmentListeners()
        }
    }

    /// The Upcoming tab is open: load every visible truck's reminders.
    func watchAllReminders(_ on: Bool) {
        if on {
            allRemindersWatchers += 1
            updatePerVehicleListeners()
        } else {
            releaseLater { model in
                model.allRemindersWatchers = max(0, model.allRemindersWatchers - 1)
                model.updatePerVehicleListeners()
            }
        }
    }

    /// Fleet chain totals are open: load every truck's chain counts.
    func watchAllChains(_ on: Bool) {
        if on {
            allChainsWatchers += 1
            updatePerVehicleListeners()
        } else {
            releaseLater { model in
                model.allChainsWatchers = max(0, model.allChainsWatchers - 1)
                model.updatePerVehicleListeners()
            }
        }
    }

    /// The Members screen is open: load the whole member list (managers always have it).
    func watchMemberList(_ on: Bool) {
        if on {
            memberListWatchers += 1
            updateMemberListListener()
        } else {
            releaseLater { model in
                model.memberListWatchers = max(0, model.memberListWatchers - 1)
                model.updateMemberListListener()
            }
        }
    }

    private func updateMemberListListener() {
        guard !stopped else { return }
        let wanted = isManager || memberListWatchers > 0
        if wanted, allMembersListener == nil {
            allMembersListener = firestoreListen(FS.members(fleetId)) { [weak self] (items: [Member], _) in
                self?.allMembers = items.sorted { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
            }
        } else if !wanted, let listener = allMembersListener {
            listener.remove()
            allMembersListener = nil
            allMembers = nil
        }
    }

    /// Which details to load for a truck. Managers load defects, reminders and pending
    /// services for every truck (their phones also keep the summaries right); drivers
    /// rely on each truck's summary and load details only when they're needed.
    private func wantedFeeds(for vehicle: Vehicle) -> Set<VehicleFeed> {
        guard let id = vehicle.id else { return [] }
        let watched = (watchedVehicles[id] ?? 0) > 0
        var feeds: Set<VehicleFeed> = []
        // A missing summary means "unknown", so load to find out.
        if watched || overseesFleet || (vehicle.summary?.openDefects ?? 1) != 0 { feeds.insert(.defects) }
        if watched || isManager || allRemindersWatchers > 0 { feeds.insert(.reminders) }
        if watched || overseesFleet { feeds.formUnion([.pendingServices, .receipts]) }
        if watched || allChainsWatchers > 0 { feeds.insert(.chains) }
        return feeds
    }

    private func updatePerVehicleListeners() {
        guard !stopped else { return }
        var byId: [String: Vehicle] = [:]
        for vehicle in vehicles { if let id = vehicle.id { byId[id] = vehicle } }
        for (vehicleId, feeds) in perVehicle {
            let wanted = byId[vehicleId].map(wantedFeeds) ?? []
            for (feed, listener) in feeds where !wanted.contains(feed) {
                listener.remove()
                perVehicle[vehicleId]?[feed] = nil
                clear(feed, vehicleId: vehicleId)
            }
            if perVehicle[vehicleId]?.isEmpty == true { perVehicle[vehicleId] = nil }
        }
        for (vehicleId, vehicle) in byId {
            for feed in wantedFeeds(for: vehicle) where perVehicle[vehicleId]?[feed] == nil {
                perVehicle[vehicleId, default: [:]][feed] = start(feed, vehicleId: vehicleId)
            }
        }
    }

    private func clear(_ feed: VehicleFeed, vehicleId: String) {
        switch feed {
        case .defects: openDefects[vehicleId] = nil
        case .reminders: reminders[vehicleId] = nil
        case .pendingServices: pendingServices[vehicleId] = nil
        case .chains: chainInventories[vehicleId] = nil
        case .receipts: openReceipts[vehicleId] = nil
        }
    }

    private func start(_ feed: VehicleFeed, vehicleId: String) -> ListenerRegistration {
        switch feed {
        case .defects:
            let query = FS.defects(fleetId, vehicleId)
                .whereField("status", in: [DefectStatus.open.rawValue, DefectStatus.reportedFixed.rawValue])
            return firestoreListen(query, includeMetadataChanges: true) { [weak self] (items: [Defect], snapshot) in
                guard let self else { return }
                openDefects[vehicleId] = items.sorted { $0.reportedAt > $1.reportedAt }
                refreshSavedPhotosSoon()
                if snapshot.isServerConfirmed { reconcileDefectSummary(vehicleId: vehicleId, defects: items) }
            }
        case .reminders:
            return firestoreListen(FS.reminders(fleetId, vehicleId), includeMetadataChanges: true) { [weak self] (items: [Reminder], snapshot) in
                guard let self else { return }
                reminders[vehicleId] = items.sorted { ($0.nextDueDate ?? .distantFuture) < ($1.nextDueDate ?? .distantFuture) }
                syncReminderNotifications()
                scheduleAlertsSoon()
                if snapshot.isServerConfirmed { reconcileReminderSummary(vehicleId: vehicleId, reminders: items) }
            }
        case .pendingServices:
            let query = FS.services(fleetId, vehicleId).whereField("status", isEqualTo: ServiceStatus.pending.rawValue)
            return firestoreListen(query, includeMetadataChanges: true) { [weak self] (items: [ServiceRecord], snapshot) in
                guard let self else { return }
                pendingServices[vehicleId] = items
                if snapshot.isServerConfirmed { reconcilePendingSummary(vehicleId: vehicleId, count: items.count) }
            }
        case .chains:
            return FS.chainInventory(fleetId, vehicleId).addSnapshotListener { [weak self] snapshot, _ in
                MainActor.assumeIsolated {
                    self?.chainInventories[vehicleId] = try? snapshot?.data(as: ChainInventory.self)
                }
            }
        case .receipts:
            var query = FS.receipts(fleetId, vehicleId).whereField("status", in: ReceiptStatus.open.map(\.rawValue))
            // Receipts show prices, so without seeing costs people can ask only for their own.
            if !can(.seeCosts) { query = query.whereField("createdBy", isEqualTo: uid) }
            return firestoreListen(query) { [weak self] (items: [ScannedReceipt], _) in
                guard let self else { return }
                openReceipts[vehicleId] = items.sorted { $0.createdAt > $1.createdAt }
                refreshSavedPhotosSoon()
            }
        }
    }

    private func wantedFeeds(for item: Equipment) -> Set<EquipmentFeed> {
        guard let id = item.id else { return [] }
        let watched = (watchedEquipment[id] ?? 0) > 0
        var feeds: Set<EquipmentFeed> = []
        if watched || overseesFleet || (item.summary?.openDefects ?? 1) != 0 { feeds.insert(.defects) }
        if item.type == .rope, watched || overseesFleet { feeds.insert(.lengthChanges) }
        return feeds
    }

    private func updatePerEquipmentListeners() {
        guard !stopped else { return }
        var byId: [String: Equipment] = [:]
        for item in equipment { if let id = item.id { byId[id] = item } }
        for (equipmentId, feeds) in perEquipment {
            let wanted = byId[equipmentId].map(wantedFeeds) ?? []
            for (feed, listener) in feeds where !wanted.contains(feed) {
                listener.remove()
                perEquipment[equipmentId]?[feed] = nil
                switch feed {
                case .defects: equipmentDefects[equipmentId] = nil
                case .lengthChanges: pendingLengthChanges[equipmentId] = nil
                }
            }
            if perEquipment[equipmentId]?.isEmpty == true { perEquipment[equipmentId] = nil }
        }
        for (equipmentId, item) in byId {
            for feed in wantedFeeds(for: item) where perEquipment[equipmentId]?[feed] == nil {
                perEquipment[equipmentId, default: [:]][feed] = start(feed, equipmentId: equipmentId)
            }
        }
    }

    private func start(_ feed: EquipmentFeed, equipmentId: String) -> ListenerRegistration {
        switch feed {
        case .defects:
            let query = FS.equipmentDefects(fleetId, equipmentId)
                .whereField("status", in: [DefectStatus.open.rawValue, DefectStatus.reportedFixed.rawValue])
            return firestoreListen(query, includeMetadataChanges: true) { [weak self] (items: [Defect], snapshot) in
                guard let self else { return }
                equipmentDefects[equipmentId] = items.sorted { $0.reportedAt > $1.reportedAt }
                refreshSavedPhotosSoon()
                if snapshot.isServerConfirmed { reconcileEquipmentDefectSummary(equipmentId: equipmentId, defects: items) }
            }
        case .lengthChanges:
            let query = FS.lengthChanges(fleetId, equipmentId).whereField("status", isEqualTo: ReviewStatus.pending.rawValue)
            return firestoreListen(query, includeMetadataChanges: true) { [weak self] (items: [LengthChange], snapshot) in
                guard let self else { return }
                pendingLengthChanges[equipmentId] = items.sorted { $0.submittedAt < $1.submittedAt }
                if snapshot.isServerConfirmed { reconcileLengthChangeSummary(equipmentId: equipmentId, count: items.count) }
            }
        }
    }

    // MARK: Notifications

    private func syncReminderNotifications() {
        guard isManager else { return }
        let entries = allReminders.compactMap { entry -> ReminderNotifications.Entry? in
            guard let vehicleId = entry.vehicle.id, let reminderId = entry.reminder.id else { return nil }
            return .init(id: "\(fleetId)-\(vehicleId)-\(reminderId)", vehicleName: entry.vehicle.displayName,
                         reminder: entry.reminder)
        }
        ReminderNotifications.sync(entries, prefix: fleetId)
    }

    /// Applies fleet-wide settings on this phone: distance unit, daily checklist
    /// reminder, and the fleet's name in this person's fleet list.
    private func applyFleetSettings() {
        guard let fleet else { return }
        if let unit = fleet.distanceUnit, DistanceUnit(rawValue: unit) != nil,
           UserDefaults.standard.string(forKey: DistanceUnit.storageKey) != unit {
            UserDefaults.standard.set(unit, forKey: DistanceUnit.storageKey)
        }
        ChecklistReminder.sync(fleetId: fleetId, fleetName: fleet.name, time: fleet.checklistReminderTime,
                               days: fleet.checklistReminderDays)
        if lastSyncedFleetName != fleet.name {
            lastSyncedFleetName = fleet.name
            FS.memberships(uid).document(fleetId).setData(["fleetName": fleet.name], merge: true)
        }
    }

    private func checkUsageAlert() {
        guard isManager, let fleet else { return }
        UsageAlerts.check(UsageReport(usage: fleet.usage), fleetId: fleetId, fleetName: fleet.name)
    }
}

/// A defect on a truck or a piece of equipment, with a label for lists.
struct DefectEntry: Identifiable {
    var owner: DefectOwner
    var context: String
    var defect: Defect
    var id: String { defect.id ?? UUID().uuidString }
}

struct EquipmentAlert: Identifiable {
    var equipment: Equipment
    var defects: [Defect]
    var id: String { equipment.id ?? "" }

    var isDoNotUse: Bool { defects.contains(where: \.unsafe) }

    var message: String {
        var parts: [String] = []
        if isDoNotUse {
            parts.append("DO NOT USE")
        }
        let titles = defects.map(\.title)
        if !titles.isEmpty { parts.append(titles.joined(separator: ", ")) }
        if equipment.isBelowMinimumLength, let minimum = equipment.minLengthFeet {
            parts.append("shorter than the \(Formatting.feet(minimum)) minimum")
        }
        return parts.joined(separator: " — ")
    }
}

// MARK: Photos kept for offline viewing

extension FleetModel {
    /// Open defects' photos are kept on the phone; managers' phones also download
    /// new ones ahead of time so they can be seen without signal.
    func refreshSavedPhotosSoon() {
        savedPhotosTask?.cancel()
        savedPhotosTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let self else { return }
            let defects = Array(openDefects.values.joined()) + Array(equipmentDefects.values.joined())
            var paths = Set(defects.flatMap { defect in
                defect.photos.values.compactMap { $0.status == .uploaded ? $0.path : nil }
            })
            if canReviewReceipts {
                // Receipts to review too, so they can be approved without signal.
                for (vehicleId, receipts) in openReceipts {
                    paths.formUnion(receipts.map { $0.pdfPath(fleetId: self.fleetId, vehicleId: vehicleId) })
                }
            }
            PhotoCache.shared.keepOpenDefectPhotos(paths, download: overseesFleet)
        }
    }
}
