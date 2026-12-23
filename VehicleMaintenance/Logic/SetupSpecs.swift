import Foundation

/// The specs that can be filled in while setting a vehicle up, because a VIN doesn't include them.
/// (The website's copy is in web/src/logic/defaults.ts.)
enum SetupSpec: String, CaseIterable, Identifiable {
    case tireSize = "Tire size"
    case frontPressure = "Front pressure (cold, PSI)"
    case rearPressure = "Rear pressure (cold, PSI)"
    case sparePressure = "Spare pressure (PSI)"
    case engineOil = "Engine oil"
    case oilCapacity = "Oil capacity"

    var id: String { rawValue }
    var label: String { rawValue }
    /// Short enough for the form; the box itself says PSI.
    var title: String {
        switch self {
        case .frontPressure: "Front pressure"
        case .rearPressure: "Rear pressure"
        case .sparePressure: "Spare pressure"
        default: label
        }
    }

    var isPressure: Bool { [.frontPressure, .rearPressure, .sparePressure].contains(self) }

    private var sectionTitle: String { self == .engineOil || self == .oilCapacity ? "Fluids" : "Tires & Wheels" }

    private func matches(_ row: SpecRow) -> Bool { row.label.trimmed.caseInsensitiveCompare(label) == .orderedSame }

    static func values(in sections: [SpecSection]) -> [SetupSpec: String] {
        let rows = sections.flatMap(\.rows)
        return Dictionary(uniqueKeysWithValues: allCases.map { spec in (spec, rows.first(where: spec.matches)?.value ?? "") })
    }

    /// Writes only the values that changed on the form, so anything else someone edited meanwhile is kept.
    static func applying(_ values: [SetupSpec: String], changedFrom original: [SetupSpec: String],
                         to sections: [SpecSection], makeId: () -> String = { UUID().uuidString }) -> [SpecSection] {
        var sections = sections
        for spec in allCases {
            let value = (values[spec] ?? "").trimmed
            guard value != (original[spec] ?? "").trimmed else { continue }
            if let section = sections.firstIndex(where: { $0.rows.contains(where: spec.matches) }),
               let row = sections[section].rows.firstIndex(where: spec.matches) {
                sections[section].rows[row].value = value
                continue
            }
            let row = SpecRow(id: makeId(), label: spec.label, value: value)
            if let section = sections.firstIndex(where: { $0.title.trimmed.caseInsensitiveCompare(spec.sectionTitle) == .orderedSame }) {
                sections[section].rows.append(row)
            } else {
                sections.append(SpecSection(id: makeId(), title: spec.sectionTitle, rows: [row]))
            }
        }
        return sections
    }
}
