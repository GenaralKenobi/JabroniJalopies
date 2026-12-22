import Foundation

/// Checking VINs, and finding them in what the camera reads. (The website's copy is web/src/logic/vin.ts.)
enum VIN {
    static let length = 17

    private static let allowed = Set("ABCDEFGHJKLMNPRSTUVWXYZ0123456789")
    private static let values: [Character: Int] = [
        "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
        "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
        "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    ]
    private static let weights = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]

    /// Uppercase, without spaces, dashes or anything else that isn't a letter or number.
    static func normalized(_ text: String) -> String {
        String(text.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) })
    }

    /// 17 letters and numbers, never I, O or Q.
    static func isWellFormed(_ vin: String) -> Bool {
        vin.count == length && vin.allSatisfy { allowed.contains($0) }
    }

    /// The 9th character is worked out from the others, so most typos and misreads fail this.
    /// Vehicles sold in the US and Canada always pass it; ones from elsewhere may not.
    static func hasValidCheckDigit(_ vin: String) -> Bool {
        guard isWellFormed(vin) else { return false }
        let characters = Array(vin)
        let sum = zip(characters, weights).reduce(0) { total, pair in
            total + (pair.0.wholeNumberValue ?? values[pair.0] ?? 0) * pair.1
        }
        let remainder = sum % 11
        return characters[8] == (remainder == 10 ? "X" : Character(String(remainder)))
    }

    /// The VIN in a barcode. Some labels put an extra letter (usually I) in front, and QR codes hold other text too.
    static func fromBarcode(_ payload: String) -> String? {
        let text = normalized(payload)
        if isWellFormed(text) { return text }
        if text.count == length + 1, isWellFormed(String(text.dropFirst())) { return String(text.dropFirst()) }
        return words(in: payload).first(where: hasValidCheckDigit)
    }

    /// The VIN in printed text. Printing is easy to misread, so only one that passes the check digit counts.
    static func fromPrintedText(_ text: String) -> String? {
        for line in text.split(whereSeparator: \.isNewline) {
            var candidates = words(in: String(line))
            // Labels often space the VIN out in groups, or run "VIN" into it.
            let whole = normalized(String(line))
            candidates.append(whole)
            if whole.hasPrefix("VIN") { candidates.append(String(whole.dropFirst(3))) }
            for candidate in candidates {
                // VINs never contain these letters, so they're misread numbers.
                let fixed = String(candidate.map { character -> Character in
                    switch character {
                    case "I": "1"
                    case "O", "Q": "0"
                    default: character
                    }
                })
                if hasValidCheckDigit(fixed) { return fixed }
            }
        }
        return nil
    }

    private static func words(in text: String) -> [String] {
        text.uppercased().split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }.map(String.init)
    }
}
