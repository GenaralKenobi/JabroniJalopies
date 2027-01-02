import Foundation

/// Launch arguments used by CI to open specific screens for screenshots
/// (debug builds only), e.g. `-initialTab defects -demoScreen specs`.
enum DemoConfig {
    static var initialTab: MainTabView.Tab? {
        #if DEBUG
        return UserDefaults.standard.string(forKey: "initialTab").flatMap(MainTabView.Tab.init(rawValue:))
        #else
        return nil
        #endif
    }

    /// vehicle, specs, checklist, truckchains, equipment-detail, receipt, receiptjobs, receipts, members, member, storage, deleted, checklists, equipment, chains, newvehicle, quickdefect, checklistdone, nodefects, crash, appproblem, appreports
    static var screen: String? {
        #if DEBUG
        return UserDefaults.standard.string(forKey: "demoScreen")
        #else
        return nil
        #endif
    }
}
