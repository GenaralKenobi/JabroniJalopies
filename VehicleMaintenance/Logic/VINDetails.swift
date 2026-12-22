import Foundation

/// What a VIN says about a vehicle. (The website's copy is web/src/logic/vin.ts.)
struct VINDetails: Equatable {
    struct Spec: Equatable {
        var label: String
        var value: String
    }

    var vin: String
    var year: Int?
    var make: String
    var model: String
    var specs: [Spec]

    static let sectionTitle = "Vehicle Details"

    /// "2021 Ford Transit"
    var title: String {
        [year.map(String.init) ?? "", make, model].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Reads one result from NHTSA's DecodeVinValues; nil when it doesn't recognise the VIN.
    init?(vin: String, result: [String: String]) {
        func field(_ name: String) -> String {
            let value = (result[name] ?? "").trimmed
            return value.caseInsensitiveCompare("Not Applicable") == .orderedSame ? "" : value
        }
        let make = Self.tidyMake(field("Make"))
        guard !make.isEmpty else { return nil }
        self.vin = vin
        self.make = make
        model = field("Model")
        year = Int(field("ModelYear")).flatMap { $0 > 1900 ? $0 : nil }

        var specs: [Spec] = []
        func add(_ label: String, _ value: String) {
            if !value.isEmpty { specs.append(Spec(label: label, value: value)) }
        }
        add("Series", field("Series"))
        add("Trim", field("Trim"))
        add("Body style", field("BodyClass"))
        add("Cab", field("BodyCabType"))
        add("Engine", Self.engine(liters: field("DisplacementL"), layout: field("EngineConfiguration"),
                                  cylinders: field("EngineCylinders"), model: field("EngineModel")))
        add("Fuel type", [field("FuelTypePrimary"), field("FuelTypeSecondary")].filter { !$0.isEmpty }.joined(separator: " / "))
        let speeds = field("TransmissionSpeeds")
        add("Transmission", [speeds.isEmpty ? "" : "\(speeds)-speed", field("TransmissionStyle")]
            .filter { !$0.isEmpty }.joined(separator: " "))
        add("Drive type", field("DriveType").components(separatedBy: "/")[0]) // "4WD/4-Wheel Drive/4x4"
        add("Brake system", field("BrakeSystemType"))
        add("GVWR", Self.weight(from: field("GVWR"), to: field("GVWR_to")))
        self.specs = specs
    }

    /// Fills these into a truck's specs. Values someone already entered are never changed.
    func filling(_ sections: [SpecSection], makeId: () -> String = { UUID().uuidString }) -> [SpecSection] {
        func matches(_ a: String, _ b: String) -> Bool { a.trimmed.caseInsensitiveCompare(b) == .orderedSame }
        var sections = sections
        var newRows: [SpecRow] = []
        for spec in specs {
            var found = false
            for s in sections.indices {
                for r in sections[s].rows.indices where matches(sections[s].rows[r].label, spec.label) {
                    // Only the first field with this name is filled in.
                    if !found, sections[s].rows[r].value.trimmed.isEmpty { sections[s].rows[r].value = spec.value }
                    found = true
                }
            }
            if !found { newRows.append(SpecRow(id: makeId(), label: spec.label, value: spec.value)) }
        }
        guard !newRows.isEmpty else { return sections }
        if let index = sections.firstIndex(where: { matches($0.title, Self.sectionTitle) }) {
            sections[index].rows += newRows
        } else {
            sections.insert(SpecSection(id: makeId(), title: Self.sectionTitle, rows: newRows), at: 0)
        }
        return sections
    }

    // MARK: Tidying NHTSA's wording

    /// "MERCEDES-BENZ" → "Mercedes-Benz", but "GMC" and "BMW" stay as they are.
    static func tidyMake(_ make: String) -> String {
        if ["RAM", "KIA", "MINI", "FIAT"].contains(make.uppercased()) || make.count > 3 { return make.capitalized }
        return make
    }

    /// "3.5L V6 EcoBoost"
    static func engine(liters: String, layout: String, cylinders: String, model: String) -> String {
        var parts: [String] = []
        if let value = Double(liters), value > 0 {
            parts.append(String(format: "%.1fL", locale: Locale(identifier: "en_US_POSIX"), value))
        }
        if !cylinders.isEmpty {
            switch layout.lowercased() {
            case "v-shaped": parts.append("V\(cylinders)")
            case "in-line": parts.append("Inline-\(cylinders)")
            default: parts.append("\(cylinders)-cylinder")
            }
        }
        let size = parts.joined(separator: " ")
        // Some makers repeat the size in the engine's name.
        if model.hasPrefix(size) { return model }
        return model.isEmpty ? size : "\(size) \(model)"
    }

    /// NHTSA gives a weight class, sometimes as a from–to pair, with kilograms in brackets that are left out here.
    static func weight(from: String, to: String) -> String {
        func pounds(_ text: String) -> String {
            text.replacingOccurrences(of: #"\s*\([^)]*kg[^)]*\)"#, with: "", options: .regularExpression).trimmed
        }
        let low = pounds(from), high = pounds(to)
        return high.isEmpty || high == low ? low : low.isEmpty ? high : "\(low) to \(high)"
    }
}

/// Puts a VIN's year, make and model into the vehicle form, and can take them back out when the VIN changes.
/// Anything typed by hand stays.
struct VINFormFill: Equatable {
    private var year: Int?
    private var make: String?
    private var model: String?

    /// - Parameter yearIsDefault: the form's year is just the starting value, not one somebody picked.
    static func apply(_ details: VINDetails, to vehicle: inout Vehicle, yearIsDefault: Bool) -> VINFormFill {
        var fill = VINFormFill()
        if yearIsDefault, let year = details.year {
            vehicle.year = year
            fill.year = year
        }
        if vehicle.make.trimmed.isEmpty {
            vehicle.make = details.make
            fill.make = details.make
        }
        if vehicle.model.trimmed.isEmpty, !details.model.isEmpty {
            vehicle.model = details.model
            fill.model = details.model
        }
        return fill
    }

    /// Removes what was filled in, unless it's been edited since.
    func undo(in vehicle: inout Vehicle, defaultYear: Int) {
        if let year, vehicle.year == year { vehicle.year = defaultYear }
        if let make, vehicle.make == make { vehicle.make = "" }
        if let model, vehicle.model == model { vehicle.model = "" }
    }
}
