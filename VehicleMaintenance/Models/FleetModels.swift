import FirebaseFirestore
import Foundation

enum FleetRole: String, Codable, CaseIterable, Identifiable {
    case manager
    case driver

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .manager: "Manager"
        case .driver: "Driver"
        }
    }
}

/// fleets/{fleetId}
struct Fleet: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    var name: String
    var createdBy: String
    @ServerTimestamp var createdAt: Date?
    /// Defect photos need Cloud Storage, which requires Firebase's pay-as-you-go plan.
    var photosEnabled: Bool?
    /// Managers turn this on. Receipts are read by Claude, an AI service from Anthropic.
    var receiptScanning: Bool?
    var usage: FleetUsage?
    /// "mi" or "km". Fleet-wide so everyone enters odometer readings in the same unit.
    var distanceUnit: String?
    /// "HH:mm" local time for the checklist reminder on everyone's phone; nil = off.
    var checklistReminderTime: String?
    /// Days the reminder goes out (Calendar weekdays, 1 = Sunday … 7 = Saturday). nil = every day.
    var checklistReminderDays: [Int]?
    /// Who owns the fleet. Missing until ownership is first shared: then it's `createdBy`.
    var ownerUids: [String]?
    /// Kits managers saved (e.g. "First-aid kit" with what's in it), to add to any truck.
    var kits: [TruckKit]?
}

struct FleetUsage: Codable, Hashable {
    var photoBytes: Int64?
    var photoCount: Int64?
    /// Inspections, defects and service records created (used to estimate database size).
    var recordCount: Int64?
}

/// fleets/{fleetId}/members/{uid} — a person's profile and role within one fleet.
struct Member: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    var role: FleetRole
    var displayName: String
    /// When false, the member only sees vehicles whose `assignedUids` include them.
    var seesAllVehicles: Bool
    var inviteId: String?
    /// "mechanic" or "viewer" for drivers who are one; see `AccessLevel`.
    var kind: String?
    /// Abilities an owner switched on or off for this person; see `Ability`.
    var can: [String: Bool]?
    @ServerTimestamp var joinedAt: Date?
}

/// fleets/{fleetId}/contacts/{uid} — a member's email and phone. Kept apart from the
/// member profile so only the member and the fleet's managers can read it.
struct MemberContact: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    var email: String
    var phone: String
}

/// users/{uid}/memberships/{fleetId} — lets a user list the fleets they belong to.
struct Membership: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    var fleetName: String
    @ServerTimestamp var joinedAt: Date?
}

enum InviteStatus: String, Codable {
    case pending, accepted, declined, revoked
}

/// invites/{inviteId}
struct Invite: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    var fleetId: String
    var fleetName: String
    /// Always lowercased.
    var email: String
    var role: FleetRole
    /// "mechanic" or "viewer"; see `AccessLevel`.
    var kind: String?
    var invitedBy: String
    var invitedByName: String
    @ServerTimestamp var createdAt: Date?
    var status: InviteStatus
}

/// The details a person enters when creating or joining a fleet.
struct ProfileDraft: Equatable {
    var displayName: String = ""
    var phone: String = ""

    var isValid: Bool { !displayName.trimmed.isEmpty }
}
