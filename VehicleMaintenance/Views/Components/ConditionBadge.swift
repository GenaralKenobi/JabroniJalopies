import SwiftUI

extension Color {
    // Each color has one job, so a red warning is never lost among other colors:
    // red for unsafe, do not use and failed; yellow for due, overdue and needs attention;
    // the brand orange for a screen's main button and what's selected; plain ink and gray for the rest.

    /// The app's orange, read straight from the asset catalog.
    static let brand = Color("AccentColor")
    /// Everyday buttons and links.
    static let ink = Color(uiColor: .label)
    /// Warning words and icons: a yellow that's dark enough to read on white, and bright on black.
    static let warning = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 1, green: 0.83, blue: 0.36, alpha: 1)
            : UIColor(red: 0.48, green: 0.32, blue: 0, alpha: 1)
    })
    /// Behind a warning, with black words on it.
    static let warningFill = Color(red: 1, green: 0.79, blue: 0.24)
}

extension Color {
    /// The pale background of a badge whose words are this color.
    var badgeFill: Color { self == .warning ? .warningFill.opacity(0.3) : opacity(0.15) }
}

extension VehicleCondition {
    var color: Color {
        switch self {
        case .ok: .green
        case .needsAttention: .warning
        case .outOfService: .red
        }
    }
}

/// "Unsafe to drive" / "Needs attention" pill for vehicles.
struct ConditionBadge: View {
    let condition: VehicleCondition
    var compact = false

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: condition.symbolName)
            Text(compact && condition == .outOfService ? "Unsafe" : condition.label)
                .lineLimit(1)
        }
        .font(.caption.weight(.semibold))
        .fixedSize()
        .accessibilityElement(children: .combine)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .foregroundStyle(condition == .outOfService ? Color.white : condition.color)
        .background(condition == .outOfService ? AnyShapeStyle(Color.red) : AnyShapeStyle(condition.color.badgeFill),
                    in: Capsule())
    }
}

/// The strong warning shown on vehicles with an unsafe defect.
struct UnsafeBanner: View {
    let defects: [Defect]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("UNSAFE TO DRIVE", systemImage: "exclamationmark.octagon.fill").labelStyle(.tight)
                .font(.headline.weight(.heavy))
            Text("Do not drive this vehicle until a manager clears it.")
                .font(.subheadline.weight(.semibold))
            ForEach(defects.filter(\.unsafe), id: \.id) { defect in
                Text("• \(defect.title)").font(.subheadline)
            }
        }
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color.red, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct DefectStatusBadge: View {
    let defect: Defect

    private var text: String {
        switch defect.status {
        case .open:
            switch defect.tag {
            case .unsafe: "Unsafe"
            case .some(let tag): tag.label()
            case nil: "Open"
            }
        case .reportedFixed: "Reported fixed"
        case .closed: defect.resolution?.label ?? "Closed"
        }
    }

    private var color: Color {
        switch defect.status {
        case .open: defect.isMinor ? .secondary : defect.tag.map(DefectPriority.color) ?? .warning
        case .reportedFixed: .blue
        case .closed: .green
        }
    }

    /// "Fix immediately" is stronger than "fix soon", but red is kept for unsafe.
    private var solid: Bool { defect.status == .open && !defect.isMinor && defect.tag == .immediately }

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .foregroundStyle(solid ? Color.black : color)
            .background(solid ? Color.warningFill : color.badgeFill, in: Capsule())
    }
}

extension DefectPriority {
    static func color(_ tag: DefectPriority) -> Color {
        switch tag {
        case .unsafe: .red
        case .immediately, .soon: .warning
        case .whenever: .secondary
        }
    }
}

/// "Being worked on", shown on open problems a manager has picked up.
struct InProgressLabel: View {
    let progress: DefectProgress

    var body: some View {
        Label {
            Text("Being worked on" + (progress.note.map { ": \($0)" } ?? ""))
        } icon: {
            Image(systemName: "hammer.fill")
        }
        .labelStyle(.tight)
        .font(.caption.weight(.semibold))
        .foregroundStyle(.blue)
    }
}
