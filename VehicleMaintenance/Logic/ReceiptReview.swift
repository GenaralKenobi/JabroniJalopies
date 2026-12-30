import Foundation

/// What a manager confirms about a receipt. Starts from what was read, and anything
/// that wasn't clear stays marked until they've checked it.
struct ReceiptDraft: Equatable {
    enum Field: Hashable { case date, reading, shop, total }

    var date: Date
    var reading: String
    var shop: String
    var total: String
    /// Routine services done on this visit. Each resets its reminder.
    var services: Set<ServiceType>
    /// Any other work, in a few words. Empty for none.
    var otherWork: String
    /// Details that weren't on the receipt or couldn't be made out.
    var unclear: Set<Field>
}

/// One service record to save from an approved receipt.
struct PlannedService: Equatable {
    var serviceType: ServiceType
    var title: String
    var cost: Double?
    var notes: String
}

enum ReceiptReview {
    static func draft(from result: ReceiptResult?, currentReading: Int, now: Date = .now, calendar: Calendar = .current) -> ReceiptDraft {
        var unclear: Set<ReceiptDraft.Field> = []

        var date = parseDate(result?.date, calendar: calendar)
        if let read = date, calendar.startOfDay(for: read) > now { date = nil }  // misread: it can't be in the future
        if date == nil { unclear.insert(.date) }

        let reading = result?.odometer.flatMap { $0 > 0 && $0 < 10_000_000 ? Int($0.rounded()) : nil }
        if reading == nil { unclear.insert(.reading) }

        let shop = (result?.shopName ?? "").trimmed
        if shop.isEmpty { unclear.insert(.shop) }
        if result?.total == nil { unclear.insert(.total) }

        let services = Set((result?.services ?? []).compactMap(ServiceType.init(rawValue:))).subtracting([.other])
        return ReceiptDraft(
            date: date ?? now,
            reading: String(reading ?? currentReading),
            shop: shop,
            total: result?.total.map(amountText) ?? "",
            services: services,
            otherWork: services.isEmpty ? mainWork(result) : "",
            unclear: unclear)
    }

    /// The receipt's biggest job, as a starting point when no routine service was found.
    private static func mainWork(_ result: ReceiptResult?) -> String {
        let lines = result?.lineItems ?? []
        let labor = lines.filter { $0.category == "labor" }
        let main = (labor.isEmpty ? lines.filter { $0.category == "part" } : labor).max { ($0.amount ?? 0) < ($1.amount ?? 0) }
        return String((main?.description ?? "").trimmed.prefix(80)).trimmed
    }

    static func parseDate(_ text: String?, calendar: Calendar = .current) -> Date? {
        let parts = (text ?? "").split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, parts[0] > 1990 else { return nil }
        let components = DateComponents(calendar: calendar, year: parts[0], month: parts[1], day: parts[2], hour: 12)
        return components.isValidDate ? components.date : nil
    }

    static func amountText(_ value: Double) -> String {
        value.formatted(.number.grouping(.never).precision(.fractionLength(2)))
    }

    /// Things about the details that look wrong, in plain words.
    static func warnings(result: ReceiptResult?, reading: Int?, currentReading: Int, unit: DistanceUnit) -> [String] {
        var warnings: [String] = []
        // A misread digit would move the truck's reading, and every reminder with it.
        let farAhead = unit == .hours ? 1_000 : 15_000
        if let reading, currentReading > 0, reading > currentReading + farAhead {
            warnings.append("The \(unit.readingName.lowercased()) is \(Formatting.distance(reading - currentReading, unit: unit)) more than this truck's last reading. Check it against the receipt.")
        }
        let lines = result?.lineItems ?? []
        let unpriced = lines.filter { $0.amount == nil }.count
        if unpriced > 0 {
            warnings.append(unpriced == 1 ? "One line's price wasn't clear." : "\(unpriced) lines' prices weren't clear.")
        } else if let total = result?.total, !lines.isEmpty {
            let sum = lines.compactMap(\.amount).reduce(0, +) + (result?.tax ?? 0)
            if abs(sum - total) > 1 {
                warnings.append("The lines and tax add up to \(Formatting.currency(sum)), but the total says \(Formatting.currency(total)).")
            }
        }
        return warnings
    }

    /// The records to save: one per service, so each resets its own reminder, plus one for other work.
    /// The receipt has one total, so it's saved once, never split or counted twice.
    static func services(for draft: ReceiptDraft, total: Double?, invoiceNumber: String?) -> [PlannedService] {
        let other = draft.otherWork.trimmed
        var kinds: [(ServiceType, String)] = ServiceType.allCases.filter { draft.services.contains($0) }.map { ($0, "") }
        if !other.isEmpty { kinds.insert((.other, other), at: 0) }

        let invoice = (invoiceNumber ?? "").trimmed
        let source = invoice.isEmpty ? "From a scanned receipt." : "From a scanned receipt, invoice \(invoice)."
        return kinds.enumerated().map { index, kind in
            var notes = source
            if kinds.count > 1, total != nil {
                notes += index == 0 ? " The cost is for the whole receipt."
                    : " The cost is on \(kinds[0].1.isEmpty ? kinds[0].0.displayName : kinds[0].1)."
            }
            return PlannedService(serviceType: kind.0, title: kind.1, cost: index == 0 ? total : nil, notes: notes)
        }
    }
}
