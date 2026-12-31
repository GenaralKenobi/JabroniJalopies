import Foundation

/// What a manager confirms about a receipt. Starts from what was read, and anything
/// that wasn't clear stays marked until they've checked it.
struct ReceiptDraft: Equatable {
    enum Field: Hashable { case date, reading, shop, total }

    /// One job to add to the history, unless the manager turns it off.
    struct Job: Equatable, Identifiable {
        var id: Int
        var title = ""
        /// Routine services it covers. Each resets its reminder. Empty for other work.
        var services: [ServiceType] = []
        /// Positions in the receipt's lines.
        var lines: [Int] = []
        var included = true
    }

    var date: Date
    var reading: String
    var shop: String
    var total: String
    var jobs: [Job]
    /// Any work that isn't in `jobs`, in a few words. Empty for none.
    var otherWork: String
    /// Details that weren't on the receipt or couldn't be made out.
    var unclear: Set<Field>

    var hasWork: Bool { jobs.contains(where: \.included) || !otherWork.trimmed.isEmpty }

    mutating func add(_ type: ServiceType) {
        jobs.append(Job(id: (jobs.map(\.id).max() ?? -1) + 1, services: [type]))
    }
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

        let jobs = Self.jobs(in: result)
        return ReceiptDraft(
            date: date ?? now,
            reading: String(reading ?? currentReading),
            shop: shop,
            total: result?.total.map(amountText) ?? "",
            jobs: jobs,
            otherWork: jobs.isEmpty ? mainWork(result) : "",
            unclear: unclear)
    }

    private static func jobs(in result: ReceiptResult?) -> [ReceiptDraft.Job] {
        func types(_ values: [String]?) -> [ServiceType] {
            let found = Set((values ?? []).compactMap(ServiceType.init(rawValue:)))
            return ServiceType.allCases.filter { $0 != .other && found.contains($0) }
        }
        if let jobs = result?.jobs, !jobs.isEmpty {
            return jobs.enumerated().map { index, job in
                ReceiptDraft.Job(id: index, title: (job.title ?? "").trimmed, services: types(job.services), lines: job.lines ?? [])
            }
        }
        return types(result?.services).enumerated().map { ReceiptDraft.Job(id: $0, services: [$1]) }
    }

    /// The receipt's biggest job, as a starting point when its lines weren't sorted into jobs.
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

    /// Each job's part of the receipt: its own lines, plus a share of whatever isn't in a job (tax, shop
    /// fees, discounts) in proportion. They add up to the total exactly. Empty if no job has a price.
    static func costs(of jobs: [ReceiptDraft.Job], lines: [ReceiptLine], total: Double?) -> [Int: Double] {
        let own: [Double] = jobs.map { job in
            job.lines.filter(lines.indices.contains).compactMap { lines[$0].amount }.reduce(0, +)
        }
        let priced = own.map { max($0, 0) }.reduce(0, +)
        guard priced > 0 else { return [:] }
        let shared = total.map { $0 - own.reduce(0, +) } ?? 0
        var cents: [Int] = own.map { amount in
            let share = shared * max(amount, 0) / priced
            return Int(((amount + share) * 100).rounded())
        }
        if let total, let largest = own.indices.max(by: { own[$0] < own[$1] }) {
            cents[largest] += Int((total * 100).rounded()) - cents.reduce(0, +)
        }
        return Dictionary(uniqueKeysWithValues: zip(jobs.map(\.id), cents.map { Double($0) / 100 }))
    }

    /// What a job's lines were, without prices, because drivers can read a service's notes.
    static func itemsText(_ job: ReceiptDraft.Job, lines: [ReceiptLine]) -> String {
        job.lines.compactMap { index -> String? in
            guard lines.indices.contains(index) else { return nil }
            let line = lines[index]
            var text = (line.description ?? "").trimmed
            guard !text.isEmpty else { return nil }
            if line.category != "labor", let quantity = line.quantity, quantity != 1 { text += " ×\(quantity.formatted())" }
            if let number = line.partNumber?.trimmed, !number.isEmpty { text += " (\(number))" }
            return text
        }
        .joined(separator: "; ")
    }

    /// The records to save: one per job, with its own cost. A job that covers several services gets a
    /// record for each, so each resets its own reminder, and its cost is only on the first.
    static func services(for draft: ReceiptDraft, result: ReceiptResult?, total: Double?) -> [PlannedService] {
        let lines = result?.lineItems ?? []
        let costs = Self.costs(of: draft.jobs, lines: lines, total: total)
        let invoice = (result?.invoiceNumber ?? "").trimmed
        let source = invoice.isEmpty ? "From a scanned receipt." : "From a scanned receipt, invoice \(invoice)."

        var jobs = draft.jobs.filter(\.included)
        let other = draft.otherWork.trimmed
        if !other.isEmpty { jobs.insert(ReceiptDraft.Job(id: -1, title: other), at: 0) }

        var planned: [PlannedService] = []
        for job in jobs {
            let items = itemsText(job, lines: lines)
            for (index, type) in (job.services.isEmpty ? [.other] : job.services).enumerated() {
                var notes = items.isEmpty ? source : "\(items).\n\(source)"
                if index > 0 { notes += " Its cost is on \(job.services[0].displayName)." }
                let title = type == .other ? (job.title.trimmed.isEmpty ? "Other work" : job.title.trimmed) : ""
                let cost = index == 0 ? costs[job.id].flatMap { $0 == 0 ? nil : $0 } : nil
                planned.append(PlannedService(serviceType: type, title: title, cost: cost, notes: notes))
            }
        }
        // Nothing to split the total by, so it's saved once, on the first.
        if costs.isEmpty, let total, !planned.isEmpty {
            planned[0].cost = total
            if planned.count > 1 {
                let first = planned[0].title.isEmpty ? planned[0].serviceType.displayName : planned[0].title
                for index in planned.indices {
                    planned[index].notes += index == 0 ? " The cost is for the whole receipt." : " The cost is on \(first)."
                }
            }
        }
        return planned
    }
}
