import SwiftUI

struct VehicleDetailView: View {
    let vehicleId: String

    @Environment(FleetModel.self) private var fleet
    private var unit: DistanceUnit { fleet.unit(of: fleet.vehicle(vehicleId)) }

    @State private var records: VehicleRecordsModel?
    @State private var showingEdit = false
    @State private var showingChecklistPicker = false
    @State private var activeChecklist: ChecklistTemplate?
    @State private var confirmingUnsafeStart: ChecklistTemplate?
    @State private var showingReportProblem = false
    @State private var showingLogService = false
    @State private var showingScanReceipt = false
    @State private var demoReceipt = false
    @State private var editingService: ServiceRecord?
    @State private var reviewingService: ServiceRecord?
    @State private var showingAddReminder = false
    @State private var editingReminder: Reminder?
    @State private var calendarReminder: ReminderCalendarItem?
    @State private var showingOdometerPrompt = false
    @State private var odometerText = ""
    @State private var confirmingDelete = false
    @State private var didOpenDemoScreen = false
    @State private var demoSpecs = false
    @State private var demoContents = false
    @State private var planning: ScheduledDue?
    @State private var addingEquipment: Equipment?
    @State private var demoChains = false
    @State private var demoEquipmentId: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let vehicle = fleet.vehicle(vehicleId) {
            content(vehicle)
        } else {
            ContentUnavailableView("Vehicle Unavailable", systemImage: "car",
                                   description: Text("It may have been deleted or your access changed."))
        }
    }

    private func content(_ vehicle: Vehicle) -> some View {
        let openDefects = fleet.openDefects[vehicleId] ?? []
        let condition = VehicleCondition(openDefects: openDefects)
        let checklists = fleet.checklists(for: vehicleId)

        return List {
            headerSection(vehicle, condition: condition, openDefects: openDefects)
            actionsSection(vehicle, checklists: checklists, condition: condition)

            Section {
                NavigationLink {
                    SpecsView(vehicleId: vehicleId)
                } label: {
                    Label("Fluids, Tires & Pressures", systemImage: "list.bullet.rectangle.portrait")
                }
                NavigationLink {
                    TruckContentsView(vehicleId: vehicleId)
                } label: {
                    Label("What's on the Truck", systemImage: "shippingbox")
                }
            } footer: {
                if let leadName = fleet.truckLeadName(of: vehicle) {
                    Text(fleet.isTruckLead(of: vehicle)
                         ? "You're this truck's lead: you can update what's on it."
                         : "Truck lead: \(leadName)")
                }
            }

            scheduledSection(vehicle, condition: condition)
            defectsSection(openDefects)
            chainsSection
            equipmentSection
            remindersSection(vehicle)
            inspectionsSection
            servicesSection(vehicle)
            ReceiptsSection(vehicleId: vehicleId) { showingScanReceipt = true }
            if fleet.isManager, let records, !records.approvedServices.isEmpty {
                costSection(records)
            }
            if let contact = vehicle.serviceContact, !contact.isEmpty {
                serviceContactSection(contact)
            }
            detailsSection(vehicle)
        }
        .readableWidth()
        .navigationTitle(vehicle.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .syncStatusBanner()
        .toolbar { ToolbarItem(placement: .primaryAction) { menu(vehicle) } }
        .onAppear { fleet.watch(vehicle: vehicleId) }
        .onDisappear { fleet.unwatch(vehicle: vehicleId) }
        .task {
            if records == nil {
                records = VehicleRecordsModel(fleetId: fleet.fleetId, vehicleId: vehicleId, includeCosts: fleet.isManager)
            }
            openDemoScreenIfNeeded(checklists: checklists)
        }
        .navigationDestination(isPresented: $demoSpecs) { SpecsView(vehicleId: vehicleId) }
        .navigationDestination(isPresented: $demoContents) { TruckContentsView(vehicleId: vehicleId) }
        .navigationDestination(isPresented: $demoChains) { ChainsView(vehicleId: vehicleId) }
        .navigationDestination(item: $demoEquipmentId) { EquipmentDetailView(equipmentId: $0) }
        .sheet(isPresented: $showingEdit) { VehicleFormView(vehicle: vehicle) }
        .sheet(item: $planning) { PlanChecklistView(entry: $0, vehicleName: vehicle.displayName) }
        .sheet(item: $addingEquipment) { EquipmentFormView(item: $0) }
        .sheet(isPresented: $showingReportProblem) { ReportDefectView(owner: .vehicle(vehicleId)) }
        .sheet(isPresented: $showingScanReceipt) { ReceiptScanView(vehicle: vehicle) }
        .navigationDestination(isPresented: $demoReceipt) { ReceiptDetailView(vehicleId: vehicleId, receiptId: "demo-receipt") }
        .sheet(isPresented: $showingLogService) { ServiceRecordFormView(vehicle: vehicle) }
        .sheet(item: $editingService) { ServiceRecordFormView(vehicle: vehicle, record: $0, cost: records?.cost(of: $0)) }
        .sheet(item: $reviewingService) { ServiceReviewView(vehicle: vehicle, record: $0) }
        .sheet(isPresented: $showingAddReminder) { ReminderFormView(vehicle: vehicle) }
        .sheet(item: $editingReminder) { ReminderFormView(vehicle: vehicle, reminder: $0) }
        .reminderCalendarSheet($calendarReminder)
        .fullScreenCover(item: $activeChecklist) { checklist in
            InspectionFormView(vehicle: vehicle, checklist: checklist)
        }
        .confirmationDialog("Choose a Checklist", isPresented: $showingChecklistPicker, titleVisibility: .visible) {
            ForEach(checklists) { checklist in
                Button(pickerLabel(checklist)) { start(checklist, condition: condition) }
            }
        }
        .alert("This Vehicle Is Marked Unsafe to Drive", isPresented: Binding(
            get: { confirmingUnsafeStart != nil },
            set: { if !$0 { confirmingUnsafeStart = nil } }
        )) {
            Button("Continue Checklist") {
                activeChecklist = confirmingUnsafeStart
                confirmingUnsafeStart = nil
            }
            Button("Cancel", role: .cancel) { confirmingUnsafeStart = nil }
        } message: {
            Text("Open safety defects: \(openDefects.filter(\.unsafe).map(\.title).joined(separator: ", ")).\n\nDo not drive it until a manager clears these.")
        }
        .alert("Update \(unit.readingName)", isPresented: $showingOdometerPrompt) {
            TextField("Odometer", text: $odometerText).keyboardType(.numberPad)
            Button("Save") {
                if let value = NumberParsing.int(odometerText) { fleet.updateOdometer(of: vehicle, to: value) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Enter the current reading in \(unit.displayName.lowercased()).")
        }
        .confirmationDialog("Delete \(vehicle.displayName)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete Vehicle and All Records", role: .destructive) {
                guard ConnectivityMonitor.shared.isOnline else {
                    ErrorCenter.shared.message = "Deleting a vehicle needs a connection. Try again when you have signal."
                    return
                }
                Task {
                    do {
                        try await fleet.delete(vehicle)
                        dismiss()
                    } catch {
                        ErrorCenter.shared.report(error, "Deleting vehicle (needs a connection)")
                    }
                }
            }
        } message: {
            Text("This permanently deletes its checklists, defects, photos, chain records, receipts and service history. Chainsaws and ropes on it are kept; move them to another truck from Settings → Chainsaws & Ropes.")
        }
    }

    // MARK: Sections

    private func headerSection(_ vehicle: Vehicle, condition: VehicleCondition, openDefects: [Defect]) -> some View {
        Section {
            VStack(spacing: 12) {
                if let data = vehicle.photo, let image = UIImage(data: data) {
                    Color.clear
                        .frame(height: 170)
                        .overlay { Image(uiImage: image).resizable().scaledToFill() }
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                VStack(spacing: 4) {
                    Text(vehicle.displayName).font(.title2.bold()).multilineTextAlignment(.center)
                    if !vehicle.subtitle.isEmpty { Text(vehicle.subtitle).foregroundStyle(Color.secondary) }
                }
                if condition == .outOfService {
                    UnsafeBanner(defects: openDefects)
                } else {
                    ConditionBadge(condition: condition)
                }
                let alerts = fleet.equipmentAlerts(on: vehicleId)
                if !alerts.isEmpty {
                    EquipmentAlertBanner(alerts: alerts)
                }
                let overdueScheduled = fleet.scheduledChecklists(on: vehicleId).filter { $0.status == .overdue }
                let overdueItems = fleet.itemsSkippedTooOften(on: vehicleId)
                if !overdueScheduled.isEmpty || !overdueItems.isEmpty {
                    OverdueBanner(scheduled: overdueScheduled, items: overdueItems)
                }
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 8, trailing: 0))
        }
    }

    private func actionsSection(_ vehicle: Vehicle, checklists: [ChecklistTemplate], condition: VehicleCondition) -> some View {
        Section {
            if checklists.isEmpty {
                Label(fleet.isManager ? "Create a checklist in Settings → Checklists" : "No checklist assigned to this vehicle",
                      systemImage: "checklist")
                    .foregroundStyle(Color.secondary)
            } else {
                Button {
                    if checklists.count == 1, let only = checklists.first {
                        start(only, condition: condition)
                    } else {
                        showingChecklistPicker = true
                    }
                } label: {
                    VStack(spacing: 2) {
                        let saved = checklists.compactMap { checklist in draft(checklist).map { (checklist, $0) } }
                        Label(saved.isEmpty ? "Start Checklist" : "Continue Checklist", systemImage: "checklist.checked")
                            .font(.headline)
                        let due = fleet.dueRepeatingItems(on: vehicleId)
                        if let first = saved.first {
                            Text("\(first.0.name): \(first.1.checkedIds.count) checked, saved \(Formatting.dayAndTime(first.1.savedAt))")
                                .font(.caption)
                        } else if !due.isEmpty {
                            Text(due.count == 1 ? "Includes 1 weekly item" : "Includes \(due.count) weekly items")
                                .font(.caption)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                if let lastAt = vehicle.summary?.lastChecklistAt {
                    Label("Last checklist \(Formatting.dayAndTime(lastAt))" + (vehicle.summary?.lastChecklistBy.map { " by \($0)" } ?? ""),
                          systemImage: Calendar.current.isDateInToday(lastAt) ? "checkmark.circle.fill" : "clock")
                        .font(.footnote)
                        .foregroundStyle(Calendar.current.isDateInToday(lastAt) ? Color.green : Color.secondary)
                } else {
                    Label("No checklist completed yet", systemImage: "clock")
                        .font(.footnote)
                        .foregroundStyle(Color.secondary)
                }
            }
            Button {
                showingReportProblem = true
            } label: {
                Label("Report a Problem", systemImage: "exclamationmark.bubble")
            }
            Button(action: promptForOdometer) {
                LabeledContent {
                    Text(Formatting.distance(vehicle.odometer, unit: unit))
                } label: {
                    Label("Update \(unit.readingName)", systemImage: unit == .hours ? "clock" : "speedometer")
                }
            }
        }
    }

    @ViewBuilder
    private func defectsSection(_ openDefects: [Defect]) -> some View {
        Section {
            if openDefects.isEmpty {
                Label("No open defects", systemImage: "checkmark.circle")
                    .foregroundStyle(Color.secondary)
            } else {
                ForEach(openDefects) { defect in
                    NavigationLink {
                        DefectDetailView(owner: .vehicle(vehicleId), defectId: defect.id ?? "")
                    } label: {
                        DefectRow(defect: defect, unsynced: records?.unsyncedDefectIds.contains(defect.id ?? "") ?? false)
                    }
                }
            }
            if let records, records.defects.contains(where: { $0.status == .closed }) {
                NavigationLink("Closed Defects") {
                    DefectHistoryView(owner: .vehicle(vehicleId), defects: records.defects)
                }
            }
        } header: {
            Text("Open Defects")
        }
    }

    /// Monthly / every-N-days checklists. Managers see all of them and can plan a day;
    /// drivers see the ones that are overdue (they can start any of them from Start Checklist).
    @ViewBuilder
    private func scheduledSection(_ vehicle: Vehicle, condition: VehicleCondition) -> some View {
        let all = fleet.scheduledChecklists(on: vehicleId)
        let shown = fleet.isManager ? all : all.filter { $0.status == .overdue }
        if !shown.isEmpty {
            Section {
                ForEach(shown) { entry in
                    HStack {
                        Button {
                            start(entry.checklist, condition: condition)
                        } label: {
                            ScheduledChecklistRow(entry: entry)
                        }
                        .buttonStyle(.plain)
                        if fleet.isManager {
                            Button(entry.plannedFor == nil ? "Plan" : "Change") { planning = entry }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                        }
                    }
                }
            } header: {
                Text(fleet.isManager ? "Scheduled Checklists" : "Overdue Checklists")
            } footer: {
                Text(fleet.isManager
                     ? "You're alerted \(ScheduledChecklists.alertLeadDays) days before each is due. Drivers see one only if it becomes overdue. Tap one to start it."
                     : "Tap one to start it.")
            }
        }
    }

    /// Progress saved on this phone for a checklist on this truck, if any.
    private func draft(_ checklist: ChecklistTemplate) -> ChecklistDraft? {
        ChecklistDraftStore.shared.summary(
            ChecklistDraftStore.key(fleetId: fleet.fleetId, vehicleId: vehicleId, checklistId: checklist.id ?? ""))
    }

    private func pickerLabel(_ checklist: ChecklistTemplate) -> String {
        if let draft = draft(checklist) {
            return "\(checklist.name) (in progress, \(draft.checkedIds.count) checked)"
        }
        guard checklist.isScheduled,
              let entry = fleet.scheduledChecklists(on: vehicleId).first(where: { $0.checklistId == checklist.id }) else {
            return checklist.name
        }
        return entry.status == .overdue ? "\(checklist.name) (overdue)" : "\(checklist.name) (\(ScheduledChecklists.statusText(entry).lowercased()))"
    }

    @ViewBuilder
    private var chainsSection: some View {
        let inventory = fleet.chainInventories[vehicleId]
        if let inventory, !inventory.sizes.isEmpty {
            Section {
                ChainSummaryRows(inventory: inventory)
                NavigationLink {
                    ChainsView(vehicleId: vehicleId)
                } label: {
                    Label("Log Chains", systemImage: "link")
                }
            } header: {
                Text("Chains")
            }
        } else if fleet.isManager {
            Section("Chains") {
                NavigationLink {
                    ChainsView(vehicleId: vehicleId)
                } label: {
                    Label("Set Up Chain Tracking", systemImage: "link")
                }
            }
        }
    }

    @ViewBuilder
    private var equipmentSection: some View {
        let items = fleet.equipment(on: vehicleId)
        if !items.isEmpty || fleet.isManager {
            Section {
                ForEach(items) { item in
                    NavigationLink {
                        EquipmentDetailView(equipmentId: item.id ?? "")
                    } label: {
                        EquipmentRow(item: item)
                    }
                }
                if fleet.isManager {
                    Menu {
                        ForEach(EquipmentType.allCases) { type in
                            Button {
                                addingEquipment = .new(type, vehicleId: vehicleId)
                            } label: {
                                Label("Add \(type.displayName)", systemImage: type.symbolName)
                            }
                        }
                    } label: {
                        Label("Add Chainsaw or Rope", systemImage: "plus")
                    }
                }
            } header: {
                Text("Chainsaws & Ropes")
            } footer: {
                if !items.isEmpty {
                    Text("Tap a saw or rope to report a problem\(items.contains { $0.type == .rope } ? " or submit a rope length change" : "").")
                }
            }
        }
    }

    private func remindersSection(_ vehicle: Vehicle) -> some View {
        let items = (fleet.reminders[vehicleId] ?? []).sorted {
            $0.status(currentOdometer: vehicle.odometer, unit: vehicle.unit) > $1.status(currentOdometer: vehicle.odometer, unit: vehicle.unit)
        }
        return Section {
            if items.isEmpty {
                if fleet.isManager {
                    Button { showingAddReminder = true } label: {
                        Label("Add a maintenance reminder", systemImage: "bell.badge")
                    }
                } else {
                    Text("No maintenance reminders").foregroundStyle(Color.secondary)
                }
            } else {
                ForEach(items) { reminder in
                    Group {
                        if fleet.isManager {
                            Button { editingReminder = reminder } label: {
                                ReminderRow(reminder: reminder, vehicle: vehicle)
                            }
                        } else {
                            ReminderRow(reminder: reminder, vehicle: vehicle)
                        }
                    }
                    .addToCalendarActions(ReminderCalendarItem(reminder: reminder, vehicle: vehicle),
                                          selection: $calendarReminder)
                }
                if fleet.isManager {
                    Button { showingAddReminder = true } label: {
                        Label("Add Reminder", systemImage: "plus")
                    }
                }
            }
        } header: {
            Text("Maintenance")
        } footer: {
            if !items.isEmpty {
                Text("Swipe left on a reminder, or touch and hold it, to add it to your calendar.")
            }
        }
    }

    @ViewBuilder
    private var inspectionsSection: some View {
        Section {
            if let records {
                if records.inspections.isEmpty {
                    Text("No checklists completed yet").foregroundStyle(Color.secondary)
                } else {
                    ForEach(records.inspections.prefix(5)) { inspection in
                        NavigationLink {
                            InspectionDetailView(vehicleId: vehicleId, inspection: inspection)
                        } label: {
                            InspectionRow(inspection: inspection,
                                          unsynced: records.unsyncedInspectionIds.contains(inspection.id ?? ""))
                        }
                    }
                    if records.inspections.count > 5 {
                        NavigationLink("All Checklists") {
                            InspectionListView(vehicleId: vehicleId, records: records)
                        }
                    }
                }
            } else {
                ProgressView()
            }
        } header: {
            Text("Recent Checklists")
        }
    }

    @ViewBuilder
    private func servicesSection(_ vehicle: Vehicle) -> some View {
        let pending = fleet.pendingServices[vehicleId] ?? []
        Section {
            ForEach(pending) { record in
                Button {
                    if fleet.isManager {
                        reviewingService = record
                    } else if record.createdBy == fleet.uid {
                        editingService = record
                    }
                } label: {
                    ServiceRecordRow(record: record, cost: nil, showsReviewHint: fleet.isManager, unit: vehicle.unit)
                }
            }
            if let records {
                ForEach(records.services.filter { $0.status != .pending }.prefix(5)) { record in
                    Button {
                        if fleet.isManager { editingService = record }
                    } label: {
                        ServiceRecordRow(record: record, cost: fleet.isManager ? records.cost(of: record) : nil, unit: vehicle.unit)
                    }
                    .disabled(!fleet.isManager)
                }
                if !records.services.isEmpty {
                    NavigationLink("All Service History") {
                        ServiceHistoryView(vehicle: vehicle, records: records)
                    }
                }
            }
            Button { showingLogService = true } label: {
                Label("Log a Service", systemImage: "wrench.and.screwdriver")
            }
        } header: {
            Text("Service History")
        } footer: {
            if !fleet.isManager {
                Text("Services you log are reviewed by a manager before they count.")
            }
        }
    }

    private func costSection(_ records: VehicleRecordsModel) -> some View {
        Section("Costs (Managers Only)") {
            LabeledContent("Total Spent", value: Formatting.currency(records.totalSpent))
            LabeledContent("This Year", value: Formatting.currency(records.spent(inYearOf: .now)))
            CostChartView(monthlyTotals: records.monthlyCosts)
                .frame(height: 170)
                .padding(.vertical, 8)
        }
    }

    private func serviceContactSection(_ contact: ServiceContact) -> some View {
        Section("Service Shop or Dealer") {
            if let name = contact.name {
                Label(name, systemImage: "wrench.and.screwdriver")
            }
            if let phone = contact.phone {
                if let url = contact.phoneURL {
                    Link(destination: url) { Label(phone, systemImage: "phone") }
                } else {
                    Label(phone, systemImage: "phone")
                }
            }
            if let website = contact.website {
                if let url = contact.websiteURL {
                    Link(destination: url) { Label(website, systemImage: "safari") }
                } else {
                    Label(website, systemImage: "safari")
                }
            }
            if let address = contact.address {
                if let url = contact.mapsURL {
                    Link(destination: url) { Label(address, systemImage: "map") }
                } else {
                    Label(address, systemImage: "map")
                }
            }
        }
    }

    private func detailsSection(_ vehicle: Vehicle) -> some View {
        Section("Details") {
            if !vehicle.licensePlate.isEmpty { LabeledContent("License Plate", value: vehicle.licensePlate) }
            if !vehicle.vin.isEmpty {
                LabeledContent("VIN") {
                    Text(vehicle.vin).font(.footnote.monospaced()).textSelection(.enabled)
                }
            }
            if fleet.isManager {
                let assigned = fleet.members.filter { vehicle.assignedUids.contains($0.id ?? "") }
                LabeledContent("Assigned Drivers",
                               value: assigned.isEmpty ? "None" : assigned.map(\.displayName).joined(separator: ", "))
                if let vehicleId = vehicle.id {
                    Picker("Truck Lead", selection: Binding(
                        get: { fleet.truckLead(of: vehicle)?.id ?? "" },
                        set: { fleet.setTruckLead($0.isEmpty ? nil : $0, vehicle: vehicleId) }
                    )) {
                        Text("None").tag("")
                        ForEach(fleet.leadOptions(for: vehicle)) { member in
                            Text(member.displayName).tag(member.id ?? "")
                        }
                    }
                }
            }
        }
    }

    private func menu(_ vehicle: Vehicle) -> some View {
        Menu {
            Button { showingLogService = true } label: { Label("Log Service", systemImage: "wrench.and.screwdriver") }
            Button { showingScanReceipt = true } label: { Label("Scan a Receipt", systemImage: "doc.viewfinder") }
            Button { showingReportProblem = true } label: { Label("Report a Problem", systemImage: "exclamationmark.bubble") }
            Button(action: promptForOdometer) { Label("Update \(unit.readingName)", systemImage: unit == .hours ? "clock" : "speedometer") }
            if let records, !records.services.isEmpty {
                ShareLink(item: ServiceHistoryExport(records: records.services, costs: records.costs,
                                                     includeCosts: fleet.isManager, unit: unit),
                          preview: SharePreview("\(vehicle.displayName) Service History")) {
                    Label("Export Service History", systemImage: "square.and.arrow.up")
                }
            }
            if fleet.isManager {
                Divider()
                Button { showingEdit = true } label: { Label("Edit Vehicle", systemImage: "pencil") }
                Button(role: .destructive) { confirmingDelete = true } label: { Label("Delete Vehicle", systemImage: "trash") }
            }
        } label: {
            Label("Actions", systemImage: "ellipsis.circle")
        }
    }

    // MARK: Actions

    private func start(_ checklist: ChecklistTemplate, condition: VehicleCondition) {
        if condition == .outOfService {
            confirmingUnsafeStart = checklist
        } else {
            activeChecklist = checklist
        }
    }

    private func promptForOdometer() {
        odometerText = String(fleet.vehicle(vehicleId)?.odometer ?? 0)
        showingOdometerPrompt = true
    }

    private func openDemoScreenIfNeeded(checklists: [ChecklistTemplate]) {
        guard !didOpenDemoScreen, let screen = DemoConfig.screen else { return }
        didOpenDemoScreen = true
        switch screen {
        case "specs": demoSpecs = true
        case "contents": demoContents = true
        case "checklist": activeChecklist = checklists.first
        case "receipt": demoReceipt = true
        case "truckchains": demoChains = true
        case "equipment-detail":
            demoEquipmentId = fleet.equipment(on: vehicleId, type: .rope).first?.id ?? fleet.equipment(on: vehicleId).first?.id
        default: break
        }
    }
}
