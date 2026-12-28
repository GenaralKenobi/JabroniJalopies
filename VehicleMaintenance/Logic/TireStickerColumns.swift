import CoreGraphics
import Foundation

/// Stickers laid out as a table, with FRONT, REAR and SPARE as headings and the values underneath.
extension TireSticker {
    private struct Column {
        var position: Position
        var x: CGFloat
    }

    private struct Number {
        enum Unit { case psi, kpa, unknown }
        var value: Int
        var unit: Unit
        var x: CGFloat
    }

    static func columns(in rows: [[Piece]]) -> TireSticker {
        let everything = plain(rows.joined().map(\.text).joined(separator: " "))
        var sticker = TireSticker()
        for (index, row) in rows.enumerated() {
            guard let columns = headings(in: row) else { continue }
            var psi: [Position: Int] = [:], kpa: [Position: Int] = [:]
            // The table ends at the next front, rear or spare.
            for line in rows[(index + 1)...].prefix(10) {
                guard line.allSatisfy({ labels(in: plain($0.text)).isEmpty }) else { break }
                let (sizes, numbers) = values(in: line, hasPSI: everything.contains("PSI"), hasKPA: everything.contains("KPA"))
                for (position, size) in assign(sizes, to: columns) where sticker[position].size == nil { sticker[position].size = size }
                for (position, value) in assign(numbers.filter { $0.unit == .psi }.map { ($0.value, $0.x) }, to: columns) where psi[position] == nil {
                    psi[position] = value
                }
                for (position, value) in assign(numbers.filter { $0.unit == .kpa }.map { ($0.value, $0.x) }, to: columns) where kpa[position] == nil {
                    kpa[position] = value
                }
            }
            for column in columns where sticker[column.position].pressure == nil {
                let converted = kpa[column.position].map { Double($0) / 6.895 }
                if let value = psi[column.position] {
                    // The sticker's own kPa figure has to agree.
                    if let converted, abs(converted - Double(value)) > 2 { continue }
                    sticker[column.position].pressure = value
                } else if let converted, (15...130).contains(converted) {
                    sticker[column.position].pressure = Int(converted.rounded())
                }
            }
        }
        return sticker
    }

    /// The columns when a row is headings for at least two of front, rear and spare, and holds no values itself.
    private static func headings(in row: [Piece]) -> [Column]? {
        guard !row.contains(where: { $0.text.contains(where: \.isNumber) }) else { return nil }
        var places: [Position: [CGFloat]] = [:]
        for piece in row {
            let text = plain(piece.text)
            let found = labels(in: text)
            for (label, next) in zip(found, found.dropFirst()) where label.position != next.position {
                // "FRONT/REAR" is one label for both, not two columns.
                if text[label.range.upperBound..<next.range.lowerBound].contains(where: { "/&+".contains($0) }) { return nil }
            }
            for label in found { places[label.position, default: []].append(piece.x(of: label.range, in: text)) }
        }
        guard places.count >= 2 else { return nil }
        // "FRONT/AVANT" is two words for one column, so use the middle of them.
        return places.map { Column(position: $0.key, x: $0.value.reduce(0, +) / CGFloat($0.value.count)) }.sorted { $0.x < $1.x }
    }

    private static func values(in row: [Piece], hasPSI: Bool, hasKPA: Bool) -> (sizes: [(String, CGFloat)], numbers: [Number]) {
        var sizes: [(String, CGFloat)] = [], numbers: [Number] = []
        let isAboutSomethingElse = row.contains { plain($0.text).contains(#/\b(?:GAWR|GVWR|RIMS?|WHEELS?|JANTES?|LOAD|SPEED|INDEX|TORQUE|LBS?|KG)\b/#) }
        for piece in row {
            let original = plain(piece.text)
            for match in sizeMatches(in: original) { sizes.append((match.size, piece.x(of: match.range, in: original))) }
            // Load ratings such as 125/122S aren't pressures either.
            let text = withoutSizes(original).replacing(#/\b[0-9]{2,3}(?:/[0-9]{2,3})?[A-Z]\b/#) { String(repeating: " ", count: $0.output.count) }
            for match in text.matches(of: #/\b([0-9O]{2,3})(?:\s?(PSI|KPA|LB|KG|MM)|([A-Z0-9]|[.,][0-9]))?/#) {
                guard match.output.3 == nil, let value = Int(match.output.1.replacingOccurrences(of: "O", with: "0")) else { continue }
                let unit: Number.Unit
                switch match.output.2 {
                case "PSI"?: unit = .psi
                case "KPA"?: unit = .kpa
                case nil where !isAboutSomethingElse && hasPSI && (20...130).contains(value): unit = .psi
                case nil where !isAboutSomethingElse && hasKPA && (131...900).contains(value): unit = .kpa
                default: continue
                }
                if unit == .psi, !(15...130).contains(value) { continue }
                numbers.append(Number(value: value, unit: unit, x: piece.x(of: match.range, in: text)))
            }
        }
        return (sizes, numbers)
    }

    /// Gives each value to the column it's under. One that isn't clearly under any is left out.
    private static func assign<Value>(_ values: [(Value, CGFloat)], to columns: [Column]) -> [(Position, Value)] {
        let ordered = values.sorted { $0.1 < $1.1 }
        if ordered.count == columns.count { return zip(columns, ordered).map { ($0.position, $1.0) } }
        let spacing = zip(columns, columns.dropFirst()).map { $1.x - $0.x }.min() ?? 0
        // A single value centered between front and rear is for both.
        if ordered.count == 1, let value = ordered.first,
           let front = columns.first(where: { $0.position == .front }), let rear = columns.first(where: { $0.position == .rear }),
           abs(value.1 - (front.x + rear.x) / 2) < spacing * 0.2 {
            return [(.front, value.0), (.rear, value.0)]
        }
        return ordered.compactMap { value in
            guard let nearest = columns.min(by: { abs($0.x - value.1) < abs($1.x - value.1) }),
                  abs(nearest.x - value.1) < spacing * 0.4 else { return nil }
            return (nearest.position, value.0)
        }
    }
}

private extension TireSticker.Piece {
    /// Roughly where part of the text is, taking its letters as equally wide.
    func x(of range: Range<String.Index>, in text: String) -> CGFloat {
        let start = text.distance(from: text.startIndex, to: range.lowerBound)
        let end = text.distance(from: text.startIndex, to: range.upperBound)
        return center.x - width / 2 + width * CGFloat(start + end) / 2 / CGFloat(max(text.count, 1))
    }
}
