import CoreGraphics
import Foundation

/// The tire size and pressures on a door-frame sticker.
struct TireSticker: Equatable {
    struct Tire: Equatable {
        var size: String?
        /// Cold pressure in PSI.
        var pressure: Int?
    }

    var front = Tire()
    var rear = Tire()
    var spare = Tire()

    var isEmpty: Bool { self == TireSticker() }

    /// "LT245/75R17", or both when the front and rear differ.
    var size: String? {
        guard let front = front.size, let rear = rear.size, front != rear else { return front.size ?? rear.size }
        return "\(front) front, \(rear) rear"
    }

    /// A piece of text the camera read, with where it was on the picture (y grows downward).
    struct Piece {
        var text: String
        var center: CGPoint
        var height: CGFloat
        var width: CGFloat = 0
    }

    /// How far the photo is tilted, going by the slope of each piece of text. Longer text counts for more,
    /// since short text such as "55" often comes back as level when it isn't.
    static func tilt(_ slopes: [(angle: CGFloat, width: CGFloat)]) -> CGFloat {
        let half = slopes.reduce(0) { $0 + $1.width } / 2
        var passed: CGFloat = 0
        for slope in slopes.sorted(by: { $0.angle < $1.angle }) {
            passed += slope.width
            if passed >= half { return slope.angle }
        }
        return 0
    }

    /// Puts the pieces back into the sticker's rows, left to right, since each row belongs to one tire.
    static func rows(_ pieces: [Piece]) -> [[Piece]] {
        var rows: [[Piece]] = []
        for piece in pieces.sorted(by: { $0.center.y < $1.center.y }) {
            if let last = rows.last?.last, abs(piece.center.y - last.center.y) < min(piece.height, last.height) * 0.6 {
                rows[rows.count - 1].append(piece)
            } else {
                rows.append([piece])
            }
        }
        return rows.map { row in row.sorted { $0.center.x < $1.center.x } }
    }

    enum Position: CaseIterable { case front, rear, spare }

    /// Reads values written beside their labels, and values in columns under them.
    init(pieces: [Piece]) {
        let rows = Self.rows(pieces)
        self.init(rows: rows.map { $0.map(\.text).joined(separator: " ") })
        let columns = Self.columns(in: rows)
        // Columns know which cells are empty, so when they hold any sizes or pressures, take all of those from them.
        if Position.allCases.contains(where: { columns[$0].size != nil }) {
            for position in Position.allCases { self[position].size = columns[position].size }
        }
        if Position.allCases.contains(where: { columns[$0].pressure != nil }) {
            for position in Position.allCases { self[position].pressure = columns[position].pressure }
        }
    }

    /// Finds the values after each front, rear and spare label. Anything unclear is left empty rather than guessed.
    init(rows: [String]) {
        let text = Self.plain(rows.joined(separator: "\n"))
        let labels = Self.labels(in: text)

        // Labels with no number between them go together: "FRONT AVANT", "F/R", or column headings "FRONT REAR SPARE".
        var groups: [(positions: [Position], start: String.Index)] = []
        for label in labels {
            if let last = groups.last, !text[last.start..<label.range.lowerBound].contains(where: \.isNumber) {
                if !last.positions.contains(label.position) { groups[groups.count - 1].positions.append(label.position) }
                groups[groups.count - 1].start = label.range.upperBound
            } else {
                groups.append((positions: [label.position], start: label.range.upperBound))
            }
        }

        // Some stickers say PSI once, in a heading, and then only "F 55  R 80".
        let hasPSIHeading = text.contains("PSI")
        for group in groups {
            let end = labels.first { $0.range.lowerBound >= group.start }?.range.lowerBound ?? text.endIndex
            let values = String(text[group.start..<end])
            let sizes = Self.spread(Self.sizes(in: values), over: group.positions)
            var found = Self.pressures(in: values)
            // "REAR 65/80 PSI" gives two pressures for one label, so it's unclear which applies.
            if group.positions.count == 1, Self.pairedPressures(in: values) != nil { found = [nil] }
            if found.isEmpty, hasPSIHeading, group.positions.count == 1 { found = Self.bareNumber(in: Self.withoutSizes(values)) }
            let pressures = Self.spread(found, over: group.positions)
            for (index, position) in group.positions.enumerated() {
                var tire = self[position]
                tire.size = tire.size ?? sizes[index]
                tire.pressure = tire.pressure ?? pressures[index]
                self[position] = tire
            }
        }
        // No labels were readable, but the size was.
        if front.size == nil, rear.size == nil, spare.size == nil { front.size = Self.sizes(in: text).first ?? nil }
    }

    /// Capitals without accents.
    static func plain(_ text: String) -> String {
        text.folding(options: .diacriticInsensitive, locale: Locale(identifier: "en_US_POSIX")).uppercased()
    }

    /// Front, rear and spare, written out or shortened (FRT, RR, F, R, SPR), in English, French or Spanish.
    static func labels(in text: String) -> [(position: Position, range: Range<String.Index>)] {
        let words = text.matches(of: #/\b(?:(FRONT|FRNT|FRT|FR|F|AVANT|AV|DELANTER[AO]S?)|(REAR|RER|RR|R|ARRIERE|ARR|AR|TRASER[AO]S?|TRAS)|(SPARE|SPR|SECOURS|REFACCION|REPUESTO))\b/#)
        return words.compactMap { match in
            // In "245/75 R 17" the R belongs to the tire size.
            if match.output.0 == "R", text[..<match.range.lowerBound].contains(#/[0-9O]{3}\s?[/|]\s?[0-9O]{2}\s?$/#) { return nil }
            let position: Position = match.output.1 != nil ? .front : match.output.2 != nil ? .rear : .spare
            return (position, match.range)
        }
    }

    /// The number straight after a label, when it has no unit of its own.
    private static func bareNumber(in text: String) -> [Int?] {
        // "380 55" under KPA and PSI headings: the two agree, so it's clear which is which.
        if let match = text.prefixMatch(of: #/[\s:=.\-]*([0-9O]{2,3})[\s/]+([0-9O]{2,3})\b/#) {
            let pair = [match.output.1, match.output.2].compactMap { Int($0.replacingOccurrences(of: "O", with: "0")) }.sorted()
            if pair.count == 2, (20...130).contains(pair[0]), abs(Double(pair[1]) / 6.895 - Double(pair[0])) <= 2 { return [pair[0]] }
        }
        guard let match = text.prefixMatch(of: #/[\s:=.\-]*([0-9O]{2,3})\b(?!\s?(?:/|X|LB|KG|KPA|R\b))/#),
              let value = Int(match.output.1.replacingOccurrences(of: "O", with: "0")), (20...130).contains(value) else { return [] }
        return [value]
    }

    init() {}

    subscript(position: Position) -> Tire {
        get {
            switch position {
            case .front: front
            case .rear: rear
            case .spare: spare
            }
        }
        set {
            switch position {
            case .front: front = newValue
            case .rear: rear = newValue
            case .spare: spare = newValue
            }
        }
    }

    /// Matches values to the labels they follow.
    private static func spread<Value>(_ values: [Value?], over positions: [Position]) -> [Value?] {
        if positions.count == 1 { return [values.first ?? nil] }
        if values.count == positions.count { return values }
        // "FRONT/REAR 265/70R17 35 PSI" is one value for both.
        if values.count == 1, positions == [.front, .rear] { return [values[0], values[0]] }
        return positions.map { _ in nil }
    }

    static func sizes(in text: String) -> [String?] { sizeMatches(in: text).map(\.size) }

    /// The same text with spaces in place of the tire sizes, so their numbers aren't taken for pressures.
    static func withoutSizes(_ text: String) -> String {
        var result = "", position = text.startIndex
        for match in sizeMatches(in: text) {
            result += text[position..<match.range.lowerBound]
            result += String(repeating: " ", count: text[match.range].count)
            position = match.range.upperBound
        }
        return result + text[position...]
    }

    static func sizeMatches(in text: String) -> [(size: String, range: Range<String.Index>)] {
        // P265/70R17, LT245/75R17E, T125/70D16, 225/70R19.5, 11R22.5. The camera often reads 0 as O, and sometimes / as |.
        text.matches(of: #/(?:(LT|ST|P|T)\s?)?([0-9O]{3})\s?[/|]\s?([0-9O]{2})\s?(ZR|R|D|B)\s?([0-9O]{2}(?:\.5)?)(LT|[C-H]\b)?|\b([0-9]{1,2}(?:\.[0-9]{2})?R[0-9]{2}\.5)/#)
            .map { match in
                let output = match.output
                if let short = output.7 { return (String(short), match.range) }
                func digits(_ part: Substring?) -> String { (part ?? "").replacingOccurrences(of: "O", with: "0") }
                let size = "\(output.1 ?? "")\(digits(output.2))/\(digits(output.3))\(output.4 ?? "")\(digits(output.5))\(output.6 ?? "")"
                return (size, match.range)
            }
    }

    /// "55/80 PSI": two pressures sharing one unit.
    private static func pairedPressures(in text: String) -> [Int]? {
        guard let match = text.firstMatch(of: #/\b([0-9O]{2,3})\s?/\s?([0-9O]{2,3})\s?PSI/#) else { return nil }
        let pair = [match.output.1, match.output.2].compactMap { Int($0.replacingOccurrences(of: "O", with: "0")) }
        return pair.count == 2 && pair.allSatisfy { (15...130).contains($0) } ? pair : nil
    }

    /// Pressures in PSI; nil for one that's out of range, or that the sticker's own kPa figure contradicts.
    static func pressures(in text: String) -> [Int?] {
        if let pair = pairedPressures(in: text) { return pair }
        func numbers(_ matches: [Substring]) -> [Int] { matches.compactMap { Int($0.replacingOccurrences(of: "O", with: "0")) } }
        let psi = numbers(text.matches(of: #/\b([0-9O]{2,3})\s?PSI/#).map(\.output.1))
        let kpa = numbers(text.matches(of: #/\b([0-9O]{3})\s?KPA/#).map(\.output.1)).map { Double($0) / 6.895 }
        let values: [Int?]
        if psi.isEmpty {
            values = kpa.map { Int($0.rounded()) }
        } else if psi.count == kpa.count {
            values = zip(psi, kpa).map { abs(Double($0) - $1) <= 2 ? $0 : nil }
        } else {
            values = psi
        }
        return values.map { value in value.flatMap { (15...130).contains($0) ? $0 : nil } }
    }
}
