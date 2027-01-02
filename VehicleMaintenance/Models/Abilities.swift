import Foundation

/// What someone is in a fleet. Stored as `role` (manager or driver, all that older app
/// versions understand) plus `kind`; owners are listed on the fleet itself.
/// The server enforces all of this (firebase/firestore.rules); the app only hides what won't work.
enum AccessLevel: String, CaseIterable, Identifiable {
    case owner, manager, mechanic, driver, viewer

    var id: String { rawValue }

    var displayName: String { rawValue.capitalized }

    var symbolName: String {
        switch self {
        case .owner: "key.fill"
        case .manager: "person.badge.key.fill"
        case .mechanic: "wrench.and.screwdriver.fill"
        case .driver: "person.fill"
        case .viewer: "eye.fill"
        }
    }

    var summary: String {
        switch self {
        case .owner: "Can do everything. Only owners can change roles, remove managers, delete records for good, and manage the Dropbox copy."
        case .manager: "Runs the fleet day to day: trucks, checklists, reminders, approvals, costs and inviting drivers."
        case .mechanic: "Closes problems, logs services without approval, and looks after specs, reminders, saws, ropes and chains. Usually doesn't see costs."
        case .driver: "Does checklists, reports problems, updates mileage, and logs services that wait for approval."
        case .viewer: "Can look at everything a driver sees, but can't change anything."
        }
    }

    /// What the rest of the app and older versions see.
    var role: FleetRole { self == .owner || self == .manager ? .manager : .driver }
    /// Only stored for the two kinds older versions don't know.
    var kind: String? { self == .mechanic || self == .viewer ? rawValue : nil }

    init(role: FleetRole, kind: String?) {
        switch (role, kind) {
        case (.manager, _): self = .manager
        case (.driver, "mechanic"): self = .mechanic
        case (.driver, "viewer"): self = .viewer
        case (.driver, _): self = .driver
        }
    }

    /// The abilities that come with it, before any switches.
    func includes(_ ability: Ability) -> Bool {
        switch self {
        case .owner, .manager: true
        case .mechanic: [.closeProblems, .logServices, .editTrucks, .editReminders, .editEquipment].contains(ability)
        case .driver, .viewer: false
        }
    }

    /// Owners always have every ability, and viewers never have any.
    var hasSwitches: Bool { self != .owner && self != .viewer }
}

/// Things an owner can switch on or off for one person. The names are stored in the
/// member's `can` map, so don't rename them.
enum Ability: String, CaseIterable, Identifiable {
    case closeProblems, logServices, approve, seeCosts, editTrucks, editReminders, editChecklists, editContents, editEquipment, invite

    var id: String { rawValue }

    var title: String {
        switch self {
        case .closeProblems: "Close Problems"
        case .logServices: "Log Services Without Approval"
        case .approve: "Approve Services and Receipts"
        case .seeCosts: "See Costs"
        case .editTrucks: "Edit Trucks and Specs"
        case .editReminders: "Edit Reminders"
        case .editChecklists: "Edit Checklists"
        case .editContents: "Edit What's on Every Truck"
        case .editEquipment: "Manage Saws, Ropes and Chains"
        case .invite: "Invite People"
        }
    }

    /// Shown under the title where the name alone could mislead.
    var note: String? {
        switch self {
        case .closeProblems: "Also priorities and \"being worked on\"."
        case .approve: "Receipts show prices, so they need See Costs too."
        case .editTrucks: "Only managers can add or delete trucks."
        case .editEquipment: "Includes approving rope length changes."
        case .invite: "Drivers and viewers only."
        default: nil
        }
    }
}

extension Member {
    /// Without knowing whether they're an owner (that's on the fleet): see `FleetModel.level(of:)`.
    var level: AccessLevel { AccessLevel(role: role, kind: kind) }

    func allows(_ ability: Ability) -> Bool {
        level != .viewer && (can?[ability.rawValue] ?? level.includes(ability))
    }
}

extension Invite {
    var level: AccessLevel { AccessLevel(role: role, kind: kind) }
}

extension Fleet {
    /// The people named as owners, or whoever created the fleet if nobody has been.
    var owners: [String] { ownerUids ?? [createdBy] }

    /// If the creator has left and nobody was named, every manager counts as an owner.
    func isOwner(_ member: Member, members: [Member]?) -> Bool {
        guard member.role == .manager, let id = member.id else { return false }
        if owners.contains(id) { return true }
        guard ownerUids == nil, let members else { return false }
        return !members.contains { $0.id == createdBy }
    }
}
