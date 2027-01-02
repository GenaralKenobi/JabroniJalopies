import SwiftUI

/// Routes between setup, sign-in, email verification, fleet selection and the main app.
struct RootView: View {
    @Environment(AuthModel.self) private var auth
    @Environment(ErrorCenter.self) private var errors
    @State private var session: SessionModel?

    private var sessionKey: String {
        guard let uid = auth.uid, !auth.needsEmailVerification else { return "" }
        return uid
    }

    var body: some View {
        Group {
            if !FirebaseSetup.isConfigured {
                SetupNeededView()
            } else if auth.isLoading {
                ProgressView()
            } else if !auth.isSignedIn {
                SignInView()
            } else if auth.needsEmailVerification {
                VerifyEmailView()
            } else if let session {
                SessionRootView()
                    .environment(session)
            } else {
                ProgressView()
            }
        }
        // Everyday buttons are plain; a screen's main button and the selected tab ask for the brand orange.
        .tint(.ink)
        .listItemTint(Color.secondary)
        .toggleStyle(SwitchToggleStyle(tint: .green))
        .background(KeyboardDismissOnTap())
        .onChange(of: sessionKey, initial: true) { _, key in
            session?.stop()
            if !key.isEmpty, let email = auth.email {
                session = SessionModel(uid: key, email: email)
            } else {
                session = nil
            }
        }
        .alert("Couldn't Sync", isPresented: Binding(
            get: { errors.message != nil },
            set: { if !$0 { errors.message = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(errors.message ?? "")
        }
    }
}

struct SessionRootView: View {
    @Environment(SessionModel.self) private var session

    var body: some View {
        if let fleet = session.fleetModel {
            MainTabView()
                .environment(fleet)
                .id(fleet.fleetId)
        } else if !session.membershipsLoaded {
            ProgressView("Loading your fleets…")
        } else {
            NavigationStack {
                FleetPickerView(isInitialSetup: true)
            }
        }
    }
}

struct MainTabView: View {
    @Environment(FleetModel.self) private var fleet
    @Environment(\.scenePhase) private var scenePhase

    @State private var selectedTab: Tab = DemoConfig.initialTab ?? .fleet
    /// Items moved between trucks since this person last looked, shown when the app opens.
    @State private var moveNotice: [ItemMove] = []
    @State private var openedAt = Date.now
    @State private var crashReporter = CrashReporter.shared

    enum Tab: String {
        case fleet, defects, upcoming, settings
    }

    var body: some View {
        TabView(selection: $selectedTab) {
            VehicleListView()
                .tint(.ink)
                .tabItem { Label("Fleet", systemImage: "car.2.fill") }
                .tag(Tab.fleet)

            DefectsTabView()
                .tint(.ink)
                .tabItem { Label("Defects", systemImage: "exclamationmark.triangle.fill") }
                .badge(defectBadge)
                .tag(Tab.defects)

            UpcomingView()
                .tint(.ink)
                .tabItem { Label("Upcoming", systemImage: "calendar.badge.clock") }
                .tag(Tab.upcoming)

            SettingsView()
                .tint(.ink)
                .tabItem { Label("Settings", systemImage: "gearshape") }
                .tag(Tab.settings)
        }
        .tint(.brand)
        .noticeBar()
        // Told once, when the app opens (or comes back to the front), not while someone's working.
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active {
                openedAt = .now
                checkMoves()
                #if DEBUG
                if DemoConfig.screen == "crash" { crashReporter.pretendCrash() }
                #endif
                // One question at a time: after "Items Moved", if that's showing.
                if fleet.unseenMoves.isEmpty { crashReporter.askIfNeeded() }
            }
        }
        .onChange(of: fleet.recentMoves) { _, _ in
            if Date.now.timeIntervalSince(openedAt) < 20 { checkMoves() }
        }
        .sheet(isPresented: Binding(get: { !moveNotice.isEmpty }, set: { if !$0 { dismissMoves() } }),
               onDismiss: { crashReporter.askIfNeeded() }) {
            MovedItemsNotice(moves: moveNotice) { dismissMoves() }
        }
        .sheet(isPresented: $crashReporter.isAsking, onDismiss: checkMoves) {
            SendAppReportView(isCrash: true)
        }
    }

    private func checkMoves() {
        guard !crashReporter.isAsking else { return }
        let unseen = fleet.unseenMoves
        if !unseen.isEmpty { moveNotice = unseen }
    }

    private func dismissMoves() {
        fleet.markMovesSeen(moveNotice)
        moveNotice = []
    }

    private var defectBadge: Int {
        fleet.allOpenDefects.filter { !$0.defect.isMinor }.count
            + (fleet.can(.approve) ? fleet.allPendingServices.count : 0)
            + (fleet.can(.editEquipment) ? fleet.allPendingLengthChanges.count : 0)
            + fleet.receiptsToReview.count
    }
}


/// "Items moved between trucks": shown once to each person when they open the app.
struct MovedItemsNotice: View {
    let moves: [ItemMove]
    let onDone: () -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(moves) { move in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(move.noticeTitle).font(.headline)
                            Label {
                                Text("\(move.fromVehicleName) → \(move.toVehicleName)\((move.toLocation ?? "").isEmpty ? "" : " (\(move.toLocation!))")")
                            } icon: {
                                Image(systemName: "arrow.left.arrow.right")
                            }
                            .foregroundStyle(Color.secondary)
                            Text("Moved by \(move.movedByName), \(move.movedAt.formatted(.relative(presentation: .named)))")
                                .font(.caption)
                                .foregroundStyle(Color.secondary)
                        }
                        .padding(.vertical, 2)
                    }
                } footer: {
                    Text("Check the trucks you're using today have what you need.")
                }
            }
            .navigationTitle("Items Moved")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Got It") { onDone() }.tint(.brand) }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled()
    }
}
