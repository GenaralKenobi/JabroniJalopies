import SwiftUI

@main
struct VehicleMaintenanceApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var auth: AuthModel
    @Environment(\.scenePhase) private var scenePhase

    init() {
        FirebaseSetup.configure()
        _auth = State(initialValue: AuthModel())
        _ = ConnectivityMonitor.shared
        // Lists in sheets take their icon and checkmark color from UIKit, which is blue unless it's
        // set on the list itself; setting it on the window doesn't reach them.
        UICollectionView.appearance().tintColor = UIColor(Color.brand)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(auth)
                .environment(ErrorCenter.shared)
                .environment(ConnectivityMonitor.shared)
                .environment(PhotoUploadQueue.shared)
                .task {
                    #if DEBUG
                    await DemoSeeder.runIfRequested()
                    #endif
                    PhotoUploadQueue.shared.process()
                    ReceiptUploadQueue.shared.process()
                }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                PhotoUploadQueue.shared.process()
                ReceiptUploadQueue.shared.process()
                BackgroundSync.appDidBecomeActive()
            case .background:
                PhotoUploadQueue.shared.scheduleBackgroundRefresh()
                BackgroundSync.appDidEnterBackground()
            default: break
            }
        }
        .backgroundTask(.appRefresh(BackgroundSync.refreshId)) {
            await BackgroundSync.handleWake()
        }
    }
}
