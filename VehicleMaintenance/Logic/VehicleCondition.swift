import Foundation

/// Overall state of a vehicle based on its open defects.
enum VehicleCondition: Int, Comparable {
    case ok = 0
    case needsAttention = 1
    case outOfService = 2

    static func < (lhs: VehicleCondition, rhs: VehicleCondition) -> Bool { lhs.rawValue < rhs.rawValue }

    init(openDefects: [Defect]) {
        let open = openDefects.filter(\.isOpen)
        if open.contains(where: \.unsafe) {
            self = .outOfService
        } else if open.contains(where: { !$0.isMinor }) {
            // Minor problems (fix whenever, or fix soon and being worked on) don't flag the truck.
            self = .needsAttention
        } else {
            self = .ok
        }
    }

    var label: String {
        switch self {
        case .ok: "No open defects"
        case .needsAttention: "Needs attention"
        case .outOfService: "Unsafe to drive"
        }
    }

    var symbolName: String {
        switch self {
        case .ok: "checkmark.circle.fill"
        case .needsAttention: "wrench.adjustable.fill"
        case .outOfService: "exclamationmark.octagon.fill"
        }
    }
}

/// Counts for a group of open defects. Minor ones are listed separately, not counted as problems.
struct DefectCounts: Equatable {
    /// Problems that need attention.
    var flagged = 0
    var unsafe = 0
    var whenever = 0
    /// "Fix soon" problems being worked on.
    var beingWorkedOn = 0

    init(_ defects: [Defect]) {
        for defect in defects where defect.isOpen {
            if defect.unsafe { unsafe += 1 }
            if !defect.isMinor {
                flagged += 1
            } else if defect.tag == .whenever {
                whenever += 1
            } else {
                beingWorkedOn += 1
            }
        }
    }

    /// e.g. "2 problems · 1 unsafe · 1 being worked on · 3 fix whenever".
    var summary: String {
        var parts: [String] = []
        if flagged > 0 { parts.append(flagged == 1 ? "1 problem" : "\(flagged) problems") }
        if unsafe > 0 { parts.append("\(unsafe) unsafe") }
        if beingWorkedOn > 0 { parts.append("\(beingWorkedOn) being worked on") }
        if whenever > 0 { parts.append("\(whenever) fix whenever") }
        return parts.joined(separator: " · ")
    }
}
