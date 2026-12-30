import Foundation

/// Which truck and checklist to put first, so the everyday path takes one tap.
enum FleetOrder {
    /// Up to two trucks for the top of the fleet list: the last one checked on this phone,
    /// then ones this person leads.
    static func yourVehicles(_ vehicles: [Vehicle], lastCheckedId: String?, uid: String) -> [Vehicle] {
        let last = vehicles.filter { $0.id != nil && $0.id == lastCheckedId }
        let led = vehicles.filter { $0.contentsEditorUid == uid && $0.id != lastCheckedId }
        return Array((last + led).prefix(2))
    }

    /// The checklist Start Checklist opens: this truck's everyday one. The rest are under Other Checklists.
    static func everydayChecklist(_ checklists: [ChecklistTemplate]) -> ChecklistTemplate? {
        let everyday = checklists.filter { !$0.isScheduled }
        return everyday.first { !$0.vehicleIds.isEmpty } ?? everyday.first ?? checklists.first
    }
}

/// Deleted vehicles can be restored for 30 days (the security rules enforce the same time).
enum RecentlyDeleted {
    static let days = 30

    /// Days left to restore something, counting today; 0 when time's up.
    static func daysLeft(deletedAt: Date, now: Date = .now) -> Int {
        max(0, Int((Double(days) - now.timeIntervalSince(deletedAt) / 86_400).rounded(.up)))
    }
}
