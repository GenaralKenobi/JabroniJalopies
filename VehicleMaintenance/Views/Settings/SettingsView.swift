import SwiftUI
import UserNotifications

struct SettingsView: View {
    @Environment(AuthModel.self) private var auth
    @Environment(SessionModel.self) private var session
    @Environment(FleetModel.self) private var fleet
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(DistanceUnit.storageKey) private var unit: DistanceUnit = DistanceUnit.localeDefault

    @State private var notificationStatus: UNAuthorizationStatus = .notDetermined
    @State private var editingProfile = false
    @State private var renamingFleet = false
    @State private var fleetName = ""
    @State private var confirmingLeave = false
    @State private var errorMessage: String?
    @State private var path = NavigationPath()
    @State private var checkingSignOut = false
    @State private var confirmingSignOut = false
    @State private var signOutWarning: String?
    @AppStorage(PushRegistration.preferenceKey) private var pushAlerts = true
    @AppStorage(Jokes.preferenceKey) private var showsJokes = true
    @AppStorage(PushRegistration.problemKey) private var pushProblem: String?
    @Environment(ConnectivityMonitor.self) private var connectivity
    @Environment(PhotoUploadQueue.self) private var photoQueue
    @State private var photoCache = PhotoCache.shared
    @State private var receiptQueue = ReceiptUploadQueue.shared
    @State private var confirmingClearPhotos = false
    @State private var reportingProblem = false

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                Section {
                    if let me = fleet.me {
                        Button { editingProfile = true } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(me.displayName).foregroundStyle(Color.primary)
                                    Text("\(fleet.level(of: me).displayName) · \(session.email)").font(.caption).foregroundStyle(Color.secondary)
                                }
                                Spacer()
                                Text("Edit").foregroundStyle(.tint)
                            }
                        }
                    }
                } header: {
                    Text("Your Profile in \(fleet.fleet?.name ?? "This Fleet")")
                }

                fleetSection

                if fleet.isManager || fleet.can(.editChecklists) || fleet.can(.editEquipment) {
                    managerSection
                }

                fleetSettingsSection

                Section {
                    notificationRow
                    if fleet.isManager {
                        Toggle("Instant Defect Alerts", isOn: $pushAlerts)
                    }
                } header: {
                    Text("Notifications")
                } footer: {
                    if fleet.isManager {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Get a notification on this phone the moment a driver reports a problem. It needs notifications to be on for this app in iPhone Settings.")
                            if pushAlerts, let pushProblem {
                                Label(pushProblem, systemImage: "exclamationmark.triangle.fill")
                                    .foregroundStyle(Color.warning)
                            }
                        }
                    }
                }

                Section {
                    Toggle("Jokes", isOn: $showsJokes)
                } footer: {
                    Text("Shows a joke when a checklist passes with nothing wrong, and when there are no open defects. This phone only.")
                }

                Section {
                    LabeledContent("Saved photos",
                                   value: ByteCountFormatter.string(fromByteCount: Int64(photoCache.totalBytes), countStyle: .file))
                    Button("Clear Saved Photos") { confirmingClearPhotos = true }
                        .disabled(photoCache.totalBytes == 0)
                } header: {
                    Text("This Phone")
                } footer: {
                    Text("Defect photos are kept on this phone so you can see them without signal\(fleet.isManager ? "; photos of open problems download ahead of time" : ""). Up to \(ByteCountFormatter.string(fromByteCount: Int64(PhotoCache.limitBytes), countStyle: .file)); the oldest are removed first. Clearing them is safe: they download again when needed.")
                }

                Section("Account") {
                    LabeledContent("Signed in as", value: session.email)
                    Link(destination: AppLinks.support) {
                        Label("Help & Support", systemImage: "questionmark.circle")
                    }
                    Button { reportingProblem = true } label: {
                        Label("Report an App Problem", systemImage: "ladybug")
                    }
                    Link(destination: AppLinks.privacyPolicy) {
                        Label("Privacy Policy", systemImage: "hand.raised")
                    }
                    Button(checkingSignOut ? "Checking for unsynced changes…" : "Sign Out", action: beginSignOut)
                        .disabled(checkingSignOut)
                    NavigationLink("Delete Account") { DeleteAccountView() }
                        .foregroundStyle(.red)
                }

                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red)
                }

                Section {
                    LabeledContent("Jabroni Jalopies", value: Bundle.main.appVersion)
                    if session.isAppOwner {
                        NavigationLink("App Reports", value: "appreports")
                    }
                    NavigationLink("Open-Source Licenses") { AcknowledgementsView() }
                    Text("Made by Tailgate Labs")
                        .font(.footnote)
                        .foregroundStyle(Color.secondary)
                } header: {
                    Text("About")
                } footer: {
                    Text("Jabroni Jalopies helps you record inspections and problems. It doesn't replace inspections required by law, or your company's safety procedures.")
                }
            }
            .readableWidth()
            .navigationTitle("Settings")
            .syncStatusBanner()
            .task { await refreshNotificationStatus() }
            .onChange(of: pushAlerts) { _, on in
                Task {
                    if on { await PushRegistration.shared.enableIfWanted() } else { await PushRegistration.shared.disable() }
                    await refreshNotificationStatus()
                }
            }
            .onAppear(perform: openDemoScreenIfNeeded)
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await refreshNotificationStatus() } }
            }
            .navigationDestination(for: String.self) { screen in
                switch screen {
                case "members": MembersView()
                case "member": MemberDetailView(memberId: "mechanic-ray") // demo screenshots only
                case "storage": DataStorageView()
                case "deleted": RecentlyDeletedView()
                case "checklists": ChecklistTemplatesView()
                case "equipment": EquipmentListView()
                case "chains": ChainTotalsView()
                case "appreports": AppReportsView()
                default: EmptyView()
                }
            }
            .sheet(isPresented: $editingProfile) { ProfileEditView() }
            .sheet(isPresented: $reportingProblem) { SendAppReportView(isCrash: false) }
            .alert("Rename Fleet", isPresented: $renamingFleet) {
                TextField("Fleet name", text: $fleetName)
                Button("Save") { if !fleetName.trimmed.isEmpty { fleet.renameFleet(fleetName) } }
                Button("Cancel", role: .cancel) {}
            }
            .confirmationDialog("Leave \(fleet.fleet?.name ?? "this fleet")?", isPresented: $confirmingLeave,
                                titleVisibility: .visible) {
                Button("Leave Fleet", role: .destructive) {
                    guard connectivity.isOnline else {
                        errorMessage = "Leaving a fleet needs a connection."
                        return
                    }
                    Task {
                        do { try await session.leave(fleetId: fleet.fleetId) } catch { errorMessage = error.localizedDescription }
                    }
                }
            } message: {
                Text("Your past checklists and reports stay in the fleet's records.")
            }
            .confirmationDialog("Clear saved photos from this phone?", isPresented: $confirmingClearPhotos, titleVisibility: .visible) {
                Button("Clear Saved Photos", role: .destructive) { PhotoCache.shared.clear() }
            } message: {
                Text("Nothing is deleted from the fleet. Photos download again when you open them, which needs signal.")
            }
            .confirmationDialog("Sign out anyway?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                Button("Sign Out and Lose Them", role: .destructive) {
                    Task { await signOut() }
                }
            } message: {
                Text(signOutWarning ?? "")
            }
        }
    }

    /// Distance unit and the daily checklist reminder apply to everyone in the fleet.
    private var fleetSettingsSection: some View {
        Section {
            if fleet.isManager {
                Picker("Distance Unit", selection: Binding(
                    get: { unit },
                    set: { newUnit in
                        unit = newUnit
                        fleet.setDistanceUnit(newUnit)
                    }
                )) {
                    ForEach(DistanceUnit.fleetOptions) { Text($0.displayName).tag($0) }
                }
                Toggle("Checklist Reminder", isOn: Binding(
                    get: { fleet.fleet?.checklistReminderTime != nil },
                    set: { on in
                        fleet.setChecklistReminder(time: on ? (fleet.fleet?.checklistReminderTime ?? "06:30") : nil,
                                                   days: reminderDays)
                    }
                ))
                if let time = fleet.fleet?.checklistReminderTime, let parsed = ChecklistReminder.parse(time) {
                    DatePicker("Time", selection: Binding(
                        get: { Calendar.current.date(bySettingHour: parsed.hour, minute: parsed.minute, second: 0, of: .now) ?? .now },
                        set: { date in
                            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                            fleet.setChecklistReminder(time: ChecklistReminder.format(hour: parts.hour ?? 6, minute: parts.minute ?? 30),
                                                       days: reminderDays)
                        }
                    ), displayedComponents: .hourAndMinute)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Days")
                        WeekdayPicker(selected: reminderDays) { days in
                            // Unselecting every day turns the reminder off.
                            fleet.setChecklistReminder(time: days.isEmpty ? nil : time, days: days.isEmpty ? reminderDays : days)
                        }
                    }
                    .padding(.vertical, 4)
                }
            } else {
                LabeledContent("Distance Unit", value: unit.displayName)
                LabeledContent("Checklist Reminder", value: reminderDescription)
            }
        } header: {
            Text("Fleet Settings")
        } footer: {
            Text(fleet.isManager
                 ? "These apply to everyone in the fleet. Machines that run on hours are set per vehicle (Edit Vehicle → Reading). Changing units doesn't convert readings already entered. The reminder is a notification on each member's phone at that time on the selected days."
                 : "Set by your fleet's managers.")
        }
    }

    /// The days currently set (Monday–Friday if none have been chosen yet).
    private var reminderDays: [Int] {
        fleet.fleet?.checklistReminderDays ?? (fleet.fleet?.checklistReminderTime == nil ? ChecklistReminder.defaultDays
                                                : ChecklistReminder.weekdays)
    }

    private var reminderDescription: String {
        guard let parsed = ChecklistReminder.parse(fleet.fleet?.checklistReminderTime),
              let date = Calendar.current.date(bySettingHour: parsed.hour, minute: parsed.minute, second: 0, of: .now)
        else { return "Off" }
        return "\(ChecklistReminder.describe(fleet.fleet?.checklistReminderDays)) at \(date.formatted(date: .omitted, time: .shortened))"
    }

    // MARK: Sign out

    /// Signing out wipes this phone's copy of the fleet, so check for work that
    /// hasn't reached the server (checklists done offline, photos still uploading).
    private func beginSignOut() {
        checkingSignOut = true
        Task {
            let unsynced = await FirebaseSetup.hasUnsyncedChanges()
            checkingSignOut = false
            var problems: [String] = []
            if unsynced {
                problems.append("changes that haven't reached the server yet (such as checklists completed offline)")
            }
            if photoQueue.pendingCount > 0 {
                problems.append(photoQueue.pendingCount == 1 ? "1 photo still waiting to upload"
                                : "\(photoQueue.pendingCount) photos still waiting to upload")
            }
            if receiptQueue.pendingCount > 0 {
                problems.append(receiptQueue.pendingCount == 1 ? "1 receipt still waiting to upload"
                                : "\(receiptQueue.pendingCount) receipts still waiting to upload")
            }
            if problems.isEmpty {
                await signOut()
            } else {
                signOutWarning = "This phone has " + problems.joined(separator: " and ")
                    + ". Signing out now will lose them. Get a connection and give them a minute to sync first."
                confirmingSignOut = true
            }
        }
    }

    private func signOut() async {
        photoQueue.removeAll()
        receiptQueue.removeAll()
        PhotoCache.shared.clear()
        ChecklistDraftStore.shared.deleteAll()
        session.stop()
        await auth.signOut()
    }

    private var fleetSection: some View {
        Section("Fleet") {
            LabeledContent("Fleet", value: fleet.fleet?.name ?? "")
            NavigationLink(value: "members") {
                if fleet.membersLoaded {
                    LabeledContent("Members", value: "\(fleet.members.count)")
                } else {
                    Text("Members")
                }
            }
            NavigationLink("Switch or Join Fleet") { FleetPickerView() }
            Button("Leave Fleet", role: .destructive) { confirmingLeave = true }
        }
    }

    private var managerSection: some View {
        Section {
            if fleet.can(.editChecklists) {
                NavigationLink(value: "checklists") {
                    LabeledContent("Checklists", value: "\(fleet.checklists.count)")
                }
            }
            if fleet.isManager || fleet.can(.editEquipment) {
                NavigationLink(value: "equipment") {
                    LabeledContent("Chainsaws & Ropes", value: "\(fleet.equipment.count)")
                }
                NavigationLink(value: "chains") {
                    Text("Chain Totals")
                }
            }
            if fleet.isManager { managerRows }
        } header: {
            Text("Manage")
        } footer: {
            if fleet.isManager {
                Text("With Defect Photos on, people can attach photos when they report a problem. A deleted vehicle stays in Recently Deleted for \(RecentlyDeleted.days) days.\n\nScanned receipts are sent to Claude, an AI service from Anthropic, to be read. Someone approves each one before it counts.")
            }
        }
    }

    @ViewBuilder
    private var managerRows: some View {
        Toggle("Defect Photos", isOn: Binding(
            get: { fleet.photosEnabled },
            set: { fleet.setPhotosEnabled($0) }
        ))
        Toggle("Receipt Scanning", isOn: Binding(
            get: { fleet.receiptScanningEnabled },
            set: { fleet.setReceiptScanning($0) }
        ))
        NavigationLink(value: "deleted") {
            if fleet.deletedVehicles.isEmpty {
                Text("Recently Deleted")
            } else {
                LabeledContent("Recently Deleted", value: "\(fleet.deletedVehicles.count)")
            }
        }
        NavigationLink(value: "storage") {
            HStack {
                Text("Data & Storage")
                Spacer()
                if fleet.usage.level != .ok {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(fleet.usage.level == .critical ? Color.red : Color.warning)
                }
            }
        }
        Button("Rename Fleet") {
            fleetName = fleet.fleet?.name ?? ""
            renamingFleet = true
        }
    }

    @ViewBuilder
    private var notificationRow: some View {
        switch notificationStatus {
        case .authorized, .provisional, .ephemeral:
            Label("Notifications are on", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        case .denied:
            Button("Turn On Notifications in Settings") {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
        default:
            Button("Enable Notifications") {
                Task {
                    await ReminderNotifications.requestAuthorization()
                    await refreshNotificationStatus()
                }
            }
        }
    }

    private func refreshNotificationStatus() async {
        notificationStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func openDemoScreenIfNeeded() {
        if DemoConfig.screen == "appproblem" { reportingProblem = true }
        guard path.isEmpty, let screen = DemoConfig.screen, ["members", "member", "storage", "deleted", "checklists", "equipment", "chains", "appreports"].contains(screen) else { return }
        path.append(screen)
    }
}

/// A row of day buttons (S M T W T F S) for picking reminder days.
struct WeekdayPicker: View {
    let selected: [Int]
    let onChange: ([Int]) -> Void

    var body: some View {
        HStack(spacing: 6) {
            ForEach(ChecklistReminder.orderedDays, id: \.weekday) { day in
                let isOn = selected.contains(day.weekday)
                Button {
                    var days = Set(selected)
                    if isOn { days.remove(day.weekday) } else { days.insert(day.weekday) }
                    onChange(days.sorted())
                } label: {
                    Text(day.symbol)
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .foregroundStyle(isOn ? Color.white : Color.primary)
                        .background(isOn ? Color.brand : Color(.tertiarySystemFill), in: Circle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(Calendar.current.weekdaySymbols[day.weekday - 1])
                .accessibilityAddTraits(isOn ? .isSelected : [])
            }
        }
    }
}

enum AppLinks {
    /// Published from docs/ by GitHub Pages (see YOUR_TODO.md). The same URLs go in App Store Connect.
    static let site = "https://genaralkenobi.github.io/JabroniJalopies"
    static let privacyPolicy = URL(string: "\(site)/privacy")!
    static let support = URL(string: "\(site)/")!
}

struct ProfileEditView: View {
    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var profile = ProfileDraft()
    @State private var opened = ProfileDraft()

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ProfileFields(profile: $profile)
                } footer: {
                    Text("This profile is only used in \(fleet.fleet?.name ?? "this fleet"). Your name is shown to the fleet; your phone number is only visible to its managers.")
                }
            }
            .dismissesKeyboardOnScroll()
            .navigationTitle("Your Profile")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelEditButton(hasChanges: profile != opened) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        fleet.updateMyProfile(profile)
                        dismiss()
                    }
                    .disabled(!profile.isValid)
                        .tint(.brand)
                }
            }
            .onAppear {
                profile = ProfileDraft(displayName: fleet.me?.displayName ?? "", phone: fleet.contacts[fleet.uid]?.phone ?? "")
                opened = profile
            }
            .interactiveDismissDisabled(profile != opened)
        }
    }
}

/// Vehicles deleted in the last 30 days, with everything on them kept.
struct RecentlyDeletedView: View {
    @Environment(FleetModel.self) private var fleet

    var body: some View {
        Group {
            if fleet.deletedVehicles.isEmpty {
                ContentUnavailableView("Nothing Deleted", systemImage: "trash",
                                       description: Text("Deleted vehicles stay here for \(RecentlyDeleted.days) days, so they can be restored."))
            } else {
                List {
                    Section {
                        ForEach(fleet.deletedVehicles) { vehicle in row(vehicle) }
                    } footer: {
                        Text("Restoring brings back a vehicle's checklists, defects, photos and service history. After \(RecentlyDeleted.days) days it's erased for good.")
                    }
                }
            }
        }
        .navigationTitle("Recently Deleted")
    }

    private func row(_ vehicle: Vehicle) -> some View {
        let days = RecentlyDeleted.daysLeft(deletedAt: vehicle.deletedAt ?? .now)
        return HStack(spacing: 12) {
            VehicleThumbnail(data: vehicle.photo)
            VStack(alignment: .leading, spacing: 2) {
                Text(vehicle.displayName).font(.headline)
                Text("Deleted by \(vehicle.deletedByName ?? "a manager")\(vehicle.deletedAt.map { ", \(Formatting.dayAndTime($0))" } ?? "")")
                    .font(.caption)
                    .foregroundStyle(Color.secondary)
                Text(days == 0 ? "Being erased soon" : "\(days) day\(days == 1 ? "" : "s") left")
                    .font(.caption)
                    .foregroundStyle(days <= 5 ? Color.warning : Color.secondary)
            }
            Spacer(minLength: 8)
            Button("Restore") {
                fleet.restore(vehicle)
                NoticeCenter.shared.show("\(vehicle.displayName) restored")
            }
            .disabled(!fleet.can(.editTrucks))
            .buttonStyle(.bordered)
            .accessibilityLabel("Restore \(vehicle.displayName)")
        }
        .padding(.vertical, 2)
    }
}

struct DataStorageView: View {
    @Environment(FleetModel.self) private var fleet
    @Environment(ConnectivityMonitor.self) private var connectivity

    @State private var cutoff = Calendar.current.date(byAdding: .year, value: -3, to: .now) ?? .now
    @State private var confirmingPurge = false
    @State private var isPurging = false
    @State private var resultMessage: String?

    var body: some View {
        let report = fleet.usage
        Form {
            if report.level != .ok {
                Section {
                    Label(report.summary, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(report.level == .critical ? Color.red : Color.warning)
                }
            }

            Section {
                usageRow(title: "Photos",
                         detail: "\(report.photoCount) photos · \(bytes(report.photoBytes)) of \(bytes(UsageReport.photoAllowanceBytes))",
                         fraction: report.photoFraction)
                usageRow(title: "Records",
                         detail: "\(report.recordCount) records · about \(bytes(report.estimatedDatabaseBytes)) of \(bytes(UsageReport.databaseAllowanceBytes))",
                         fraction: report.databaseFraction)
            } header: {
                Text("Usage")
            } footer: {
                Text("Compared with Firebase's free allowances. Record size is an estimate. You'll also get a notification if storage passes 80%. Whoever set up the app's Google account can also turn on an email alert there.")
            }

            Section {
                Label("Records are deleted automatically 5 years after they're created (defects: 5 years after they're closed).",
                      systemImage: "clock.arrow.circlepath")
                    .font(.subheadline)
            }

            if fleet.isOwner {
                Section {
                    DatePicker("Delete records before", selection: $cutoff, in: ...Date.now, displayedComponents: .date)
                    Button(role: .destructive) {
                        confirmingPurge = true
                    } label: {
                        if isPurging {
                            HStack { ProgressView(); Text("Deleting…") }
                        } else {
                            Text("Delete Old Records")
                        }
                    }
                    .disabled(isPurging || !connectivity.isOnline)
                    if let resultMessage {
                        Text(resultMessage).font(.subheadline)
                    }
                } header: {
                    Text("Free Up Space")
                } footer: {
                    Text(connectivity.isOnline
                         ? "Deletes completed checklists, closed defects with their photos, reviewed service records, chain logs and reviewed rope changes from before this date. Open defects and anything awaiting approval are kept."
                         : "Needs a connection.")
                }
            }
        }
        .navigationTitle("Data & Storage")
        .confirmationDialog("Permanently delete records from before \(cutoff.formatted(date: .abbreviated, time: .omitted))?",
                            isPresented: $confirmingPurge, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { purge() }
        } message: {
            Text("This can't be undone.")
        }
    }

    private func usageRow(title: String, detail: String, fraction: Double) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                Spacer()
                Text(fraction.formatted(.percent.precision(.fractionLength(0))))
                    .foregroundStyle(Color.secondary)
            }
            ProgressView(value: min(fraction, 1))
                .tint(fraction >= UsageReport.criticalFraction ? Color.red : fraction >= UsageReport.warningFraction ? Color.warning : Color.brand)
            Text(detail).font(.caption).foregroundStyle(Color.secondary)
        }
        .padding(.vertical, 4)
    }

    private func bytes(_ count: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: count, countStyle: .file)
    }

    private func purge() {
        isPurging = true
        resultMessage = nil
        Task {
            do {
                let summary = try await fleet.purgeRecords(before: cutoff)
                resultMessage = "Deleted \(summary.inspections) checklists, \(summary.defects) defects (\(summary.photos) photos), \(summary.services) service records, \(summary.chainLogs) chain logs and \(summary.lengthChanges) rope changes."
            } catch {
                resultMessage = "Couldn't finish: \(ErrorCenter.friendly(error))"
            }
            isPurging = false
        }
    }
}

struct DeleteAccountView: View {
    @Environment(AuthModel.self) private var auth
    @Environment(SessionModel.self) private var session
    @Environment(ConnectivityMonitor.self) private var connectivity

    @State private var password = ""
    @State private var isDeleting = false
    @State private var errorMessage: String?
    @State private var confirming = false

    var body: some View {
        Form {
            Section {
                Text("Deleting your account removes your login, your profiles, and your membership in every fleet. Checklists and reports you submitted stay in each fleet's records, labelled with your name, until they're deleted under the fleet's retention policy.")
                    .font(.subheadline)
                Text("If you're the only manager of a fleet with other members, make someone else a manager first. If you're the only member, the fleet and all its data are deleted.")
                    .font(.subheadline)
                    .foregroundStyle(Color.secondary)
            }
            Section {
                SecureField("Password", text: $password)
                    .textContentType(.password)
            } footer: {
                Text("Enter your password to confirm. Needs a connection.")
            }
            if let errorMessage {
                Text(errorMessage).foregroundStyle(.red)
            }
            Section {
                Button(role: .destructive) {
                    confirming = true
                } label: {
                    if isDeleting { ProgressView() } else { Text("Delete My Account") }
                }
                .disabled(password.isEmpty || isDeleting || !connectivity.isOnline)
            }
        }
        .navigationTitle("Delete Account")
        .confirmationDialog("Delete your account permanently?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Delete Account", role: .destructive) { delete() }
        }
    }

    private func delete() {
        isDeleting = true
        errorMessage = nil
        Task {
            do {
                try await auth.reauthenticate(password: password)
                try await session.deleteAllUserData()
                PhotoUploadQueue.shared.removeAll()
                ReceiptUploadQueue.shared.removeAll()
                PhotoCache.shared.clear()
                ChecklistDraftStore.shared.deleteAll()
                try await auth.deleteAuthUser()
            } catch {
                errorMessage = error.localizedDescription
            }
            isDeleting = false
        }
    }
}
