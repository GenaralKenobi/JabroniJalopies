import FirebaseFirestore
import SwiftUI

/// One receipt. Managers check it, correct it and approve it; whoever scanned it can follow along.
struct ReceiptDetailView: View {
    let vehicleId: String
    let receiptId: String

    @Environment(FleetModel.self) private var fleet
    @State private var live: LiveDocument<ScannedReceipt>?

    var body: some View {
        Group {
            if let receipt = live?.value, let vehicle = fleet.vehicle(vehicleId) {
                if fleet.canReviewReceipts {
                    ReceiptReviewView(receipt: receipt, vehicle: vehicle)
                } else {
                    ReceiptStatusView(receipt: receipt, vehicleId: vehicleId)
                }
            } else if live?.exists == false || fleet.vehicle(vehicleId) == nil {
                ContentUnavailableView("Receipt Unavailable", systemImage: "doc.text",
                                       description: Text("It may have been deleted, or your access changed."))
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Receipt")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if live == nil { live = LiveDocument(FS.receipts(fleet.fleetId, vehicleId).document(receiptId)) }
        }
    }
}

/// What a driver sees after scanning one.
private struct ReceiptStatusView: View {
    let receipt: ScannedReceipt
    let vehicleId: String
    @Environment(FleetModel.self) private var fleet

    var body: some View {
        List {
            Section {
                ReceiptRow(receipt: receipt)
            } footer: {
                switch receipt.status {
                case .waiting, .reading: Text("This usually takes a minute or two. You can leave this screen.")
                case .needsReview: Text("A manager will check it.")
                case .failed: Text("\(receipt.error ?? "") The receipt is saved, and a manager can type in the details.")
                case .approved, .setAside: Text("A manager has dealt with this one.")
                case .deleted: Text("A manager deleted this one.")
                }
            }
            if receipt.status == .failed || receipt.isTakingTooLong() {
                Button("Try Again") { fleet.readAgain(receipt, vehicleId: vehicleId) }
            }
        }
    }
}

private struct ReceiptReviewView: View {
    let receipt: ScannedReceipt
    let vehicle: Vehicle

    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var draft: ReceiptDraft
    @State private var typingItIn = false
    @State private var confirmingSetAside = false
    @State private var confirmingDelete = false
    @State private var errorMessage: String?
    @State private var sameInvoice = false

    private var unit: DistanceUnit { vehicle.unit }
    private var vehicleId: String { vehicle.id ?? "" }

    init(receipt: ScannedReceipt, vehicle: Vehicle) {
        self.receipt = receipt
        self.vehicle = vehicle
        _draft = State(initialValue: ReceiptReview.draft(from: receipt.result, currentReading: vehicle.odometer))
    }

    private var isBeingRead: Bool { receipt.status == .waiting || receipt.status == .reading }
    private var showsForm: Bool { receipt.status != .approved && receipt.status != .deleted && (!isBeingRead || typingItIn) }
    private var canApprove: Bool { draft.hasWork }

    var body: some View {
        List {
            headerSection
            if !(receipt.flags ?? []).isEmpty || receipt.flagsChecked == false { flagsSection }
            if showsForm {
                detailsSection
                servicesSection
                decisionSection
            }
            if let lines = receipt.result?.lineItems, !lines.isEmpty {
                if hasJobs {
                    if !showsForm { jobsSection(lines) }
                    sharedSection(lines)
                } else {
                    linesSection(lines)
                }
            }
            if receipt.canBeDeleted {
                Section {
                    Button("Delete Receipt", role: .destructive) { confirmingDelete = true }
                }
            }
        }
        .readableWidth()
        .dismissesKeyboardOnScroll()
        .confirmationDialog("Set this receipt aside?", isPresented: $confirmingSetAside, titleVisibility: .visible) {
            Button("Set Aside") {
                fleet.setAside(receipt, vehicleId: vehicleId)
                dismiss()
            }
        } message: {
            Text("Nothing is added to the service history. The receipt stays in All Receipts, where you can still approve it.")
        }
        .confirmationDialog("Delete this receipt?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete Receipt", role: .destructive) {
                fleet.delete(receipt, vehicleId: vehicleId)
                dismiss()
            }
        } message: {
            Text(receipt.status == .approved
                ? "The services it added leave the history, with their costs. You can restore all of it for \(RecentlyDeleted.days) days from All Receipts. Reminders and mileage stay as they are."
                : "You can restore it for \(RecentlyDeleted.days) days from All Receipts.")
        }
        // Just read: fill in the form, unless someone is already typing the details in.
        .onChange(of: receipt.result) { _, result in
            if !typingItIn { draft = ReceiptReview.draft(from: result, currentReading: vehicle.odometer) }
        }
        .task(id: receipt.result?.invoiceNumber) { await lookForSameInvoice() }
    }

    // MARK: Sections

    private var headerSection: some View {
        Section {
            LabeledContent("Vehicle", value: vehicle.displayName)
            if let printed = receipt.result?.vehicle, !printed.trimmed.isEmpty {
                LabeledContent("On the receipt", value: printed)
            }
            if let invoice = receipt.result?.invoiceNumber, !invoice.isEmpty {
                LabeledContent("Invoice", value: invoice)
            }
            NavigationLink {
                ReceiptPDFView(path: receipt.pdfPath(fleetId: fleet.fleetId, vehicleId: vehicleId), title: receipt.title)
            } label: {
                Label("View Receipt (\(receipt.pageCount) page\(receipt.pageCount == 1 ? "" : "s"))", systemImage: "doc.text.magnifyingglass")
            }
            statusRows
        } footer: {
            Text("Scanned by \(receipt.createdByName) \(Formatting.dayAndTime(receipt.createdAt)).")
        }
    }

    @ViewBuilder
    private var statusRows: some View {
        if sameInvoice {
            Label("Another receipt on this vehicle has the same invoice number. Check that it isn't already recorded.",
                  systemImage: "doc.on.doc")
                .foregroundStyle(Color.warning)
        }
        switch receipt.status {
        case .waiting, .reading:
            if receipt.isTakingTooLong() {
                Label("This is taking longer than it should.", systemImage: "clock.badge.exclamationmark").foregroundStyle(Color.warning)
                Button("Try Again") { fleet.readAgain(receipt, vehicleId: vehicleId) }
            } else {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Claude is reading it. This usually takes a minute or two.").foregroundStyle(Color.secondary)
                }
            }
            if !typingItIn { Button("Type It In Myself") { typingItIn = true } }
        case .failed:
            Label("\(receipt.error ?? "This receipt couldn't be read.") The receipt itself is saved. You can type in the details below.",
                  systemImage: "exclamationmark.circle")
                .foregroundStyle(Color.warning)
            Button("Try Reading It Again") { fleet.readAgain(receipt, vehicleId: vehicleId) }
        case .approved:
            Label(decision("Approved"), systemImage: "checkmark.seal.fill").foregroundStyle(.green)
        case .setAside:
            Label(decision("Set aside"), systemImage: "archivebox").foregroundStyle(Color.secondary)
        case .deleted:
            Label(deletion, systemImage: "trash").foregroundStyle(Color.secondary)
            Button("Restore Receipt") { fleet.restore(receipt, vehicleId: vehicleId) }
        case .needsReview:
            EmptyView()
        }
    }

    private var deletion: String {
        "Deleted by \(receipt.deletedByName ?? "a manager")\(receipt.deletedAt.map { " \(Formatting.dayAndTime($0))" } ?? "")"
    }

    private func decision(_ word: String) -> String {
        [word, receipt.reviewedByName.map { "by \($0)" }, receipt.reviewedAt.map { Formatting.dayAndTime($0) }]
            .compactMap { $0 }.joined(separator: " ")
    }

    private var flagsSection: some View {
        Section {
            ForEach(Array((receipt.flags ?? []).enumerated()), id: \.offset) { _, flag in
                VStack(alignment: .leading, spacing: 4) {
                    Label(flag.isWorthAsking ? "Worth asking" : "Probably fine",
                          systemImage: flag.isWorthAsking ? "exclamationmark.triangle.fill" : "checkmark.circle").labelStyle(.tight)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(flag.isWorthAsking ? Color.warning : Color.green)
                    Text(flag.what)
                    if let amounts = flag.amounts, !amounts.isEmpty {
                        Text(amounts.map(Formatting.currency).joined(separator: " and "))
                            .font(.subheadline.monospacedDigit())
                    }
                    if let reason = flag.reason, !reason.isEmpty {
                        Text(reason).font(.subheadline).foregroundStyle(Color.secondary)
                    }
                    if let evidence = flag.evidence, !evidence.isEmpty {
                        Text("On the receipt: \u{201C}\(evidence)\u{201D}").font(.caption).foregroundStyle(Color.secondary)
                    }
                }
                .padding(.vertical, 2)
            }
            if receipt.flagsChecked == false {
                Label("The check for double charges didn't finish, so look over the prices yourself.", systemImage: "exclamationmark.circle")
                    .foregroundStyle(Color.warning)
            }
        } header: {
            Text("Possible Double Charges")
        }
    }

    private var detailsSection: some View {
        let warnings = ReceiptReview.warnings(result: receipt.result, reading: NumberParsing.int(draft.reading),
                                              currentReading: vehicle.odometer, unit: unit)
        return Section {
            DatePicker("Date", selection: checked(.date, \.date), in: ...Date.now, displayedComponents: .date)
            checkNote(.date, "The date wasn't clear, so this is today.")
            HStack {
                Text(unit.readingName)
                TextField("0", text: checked(.reading, \.reading)).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                Text(unit.abbreviation).foregroundStyle(Color.secondary)
            }
            checkNote(.reading, "Not found on the receipt. This is the vehicle's last reading.")
            TextField("Shop or mechanic", text: checked(.shop, \.shop))
            checkNote(.shop, "The shop's name wasn't clear.")
            HStack {
                Text("Total")
                TextField("0.00", text: checked(.total, \.total)).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                Text(Formatting.currencyCode).foregroundStyle(Color.secondary)
            }
            checkNote(.total, "The total wasn't clear.")
            ForEach(warnings, id: \.self) { warning in
                Label(warning, systemImage: "exclamationmark.triangle").labelStyle(.tight).font(.footnote).foregroundStyle(Color.warning)
            }
        } header: {
            Text(receipt.result == nil ? "Type In the Details" : "Check the Details")
        }
    }

    /// Changing a detail counts as checking it.
    private func checked<Value: Equatable>(_ field: ReceiptDraft.Field, _ keyPath: WritableKeyPath<ReceiptDraft, Value>) -> Binding<Value> {
        Binding(get: { draft[keyPath: keyPath] },
                set: { value in
                    guard value != draft[keyPath: keyPath] else { return }
                    draft[keyPath: keyPath] = value
                    draft.unclear.remove(field)
                })
    }

    @ViewBuilder
    private func checkNote(_ field: ReceiptDraft.Field, _ text: String) -> some View {
        if draft.unclear.contains(field) {
            Label(text, systemImage: "eye").labelStyle(.tight).font(.footnote).foregroundStyle(Color.warning)
        }
    }

    /// Services that can still be added, with the ones this vehicle has reminders for first.
    private var addable: [ServiceType] {
        let used = Set(draft.jobs.flatMap(\.services))
        let left = ServiceType.allCases.filter { $0 != .other && !used.contains($0) }
        return left.filter(hasReminder) + left.filter { !hasReminder($0) }
    }

    private var servicesSection: some View {
        let lines = receipt.result?.lineItems ?? []
        let costs = ReceiptReview.costs(of: draft.jobs, lines: lines, total: NumberParsing.decimal(draft.total))
        return Section {
            ForEach($draft.jobs) { $job in
                jobRow($job, cost: costs[job.id])
                if !job.lines.isEmpty {
                    DisclosureGroup("Parts and Labor") { jobLines(job, lines: lines, cost: costs[job.id]) }
                        .font(.subheadline)
                }
            }
            Menu {
                ForEach(addable) { type in
                    Button { draft.add(type) } label: { Label(type.displayName, systemImage: type.symbolName) }
                }
            } label: {
                Label("Add Another Service", systemImage: "plus")
            }
            TextField("Other work, such as \u{201C}Replaced water pump\u{201D}", text: $draft.otherWork, axis: .vertical)
        } header: {
            Text("Work Done")
        } footer: {
            Text(costs.isEmpty ? "Each service is added to the history, and the total is counted once."
                : "Each job is added to the history with its own cost, including its share of tax and shop fees. Turn off any you don't want to add.")
        }
    }

    private func jobRow(_ job: Binding<ReceiptDraft.Job>, cost: Double?) -> some View {
        let value = job.wrappedValue
        let name = value.services.isEmpty ? value.title : value.services.map(\.displayName).joined(separator: ", ")
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                if value.services.isEmpty {
                    TextField("What was done", text: job.title, axis: .vertical)
                } else {
                    ForEach(value.services) { type in Label(type.displayName, systemImage: type.symbolName) }
                }
                if value.included, value.services.contains(where: hasReminder) {
                    Text("Resets its reminder").font(.caption).foregroundStyle(Color.secondary)
                }
                if let cost { Text(Formatting.currency(cost)).font(.subheadline.weight(.semibold).monospacedDigit()) }
            }
            .opacity(value.included ? 1 : 0.5)
            Spacer(minLength: 8)
            Toggle("Add \(name) to the history", isOn: job.included).labelsHidden()
        }
        .padding(.vertical, 2)
    }

    private func hasReminder(_ type: ServiceType) -> Bool {
        (fleet.reminders[vehicleId] ?? []).contains { $0.serviceType == type }
    }

    private var decisionSection: some View {
        Section {
            Button {
                do {
                    try fleet.approve(receipt, draft: draft, vehicle: vehicle)
                    dismiss()
                } catch {
                    errorMessage = error.localizedDescription
                }
            } label: {
                Label("Approve", systemImage: "checkmark.seal.fill").labelStyle(.tight).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(.green)
            .disabled(!canApprove)
            if receipt.status != .setAside {
                Button { confirmingSetAside = true } label: {
                    Label("Set Aside", systemImage: "archivebox").labelStyle(.tight).frame(maxWidth: .infinity)
                }
            }
        } footer: {
            if let errorMessage {
                Text(errorMessage).foregroundStyle(.red)
            } else if !canApprove {
                Text("Choose a service or describe the work to approve it.")
            }
        }
    }

    private var hasJobs: Bool { !(receipt.result?.jobs ?? []).isEmpty }

    /// Each job with its cost. Tapping one opens the parts and labor behind it.
    private func jobsSection(_ lines: [ReceiptLine]) -> some View {
        // From the receipt as it was read, so it doesn't change with what someone types.
        let jobs = ReceiptReview.draft(from: receipt.result, currentReading: vehicle.odometer).jobs
        let costs = ReceiptReview.costs(of: jobs, lines: lines, total: receipt.result?.total)
        return Section {
            ForEach(jobs) { job in
                if job.lines.isEmpty {
                    Text(jobName(job))
                } else {
                    DisclosureGroup {
                        jobLines(job, lines: lines, cost: costs[job.id])
                    } label: {
                        HStack(alignment: .firstTextBaseline) {
                            Text(jobName(job))
                            Spacer(minLength: 8)
                            if let cost = costs[job.id] { Text(Formatting.currency(cost)).monospacedDigit() }
                        }
                    }
                }
            }
        } header: {
            Text("Jobs on the Receipt")
        } footer: {
            Text("Tap a job to see its parts and labor. If a manager corrected anything, the service history has the corrected version.")
        }
    }

    private func jobName(_ job: ReceiptDraft.Job) -> String {
        if !job.title.isEmpty { return job.title }
        return job.services.isEmpty ? "Other work" : job.services.map(\.displayName).joined(separator: ", ")
    }

    @ViewBuilder
    private func jobLines(_ job: ReceiptDraft.Job, lines: [ReceiptLine], cost: Double?) -> some View {
        let own = job.lines.filter(lines.indices.contains).map { lines[$0] }
        ForEach(Array(own.enumerated()), id: \.offset) { _, line in lineRow(line) }
        if let cost {
            let share = cost - own.compactMap(\.amount).reduce(0, +)
            if abs(share) >= 0.005 {
                HStack {
                    Text("Share of tax and fees")
                    Spacer(minLength: 8)
                    Text(Formatting.currency(share)).monospacedDigit()
                }
                .font(.subheadline)
                .foregroundStyle(Color.secondary)
            }
        }
    }

    /// What isn't part of any one job, then the total.
    private func sharedSection(_ lines: [ReceiptLine]) -> some View {
        let used = Set((receipt.result?.jobs ?? []).flatMap { $0.lines ?? [] })
        let shared = lines.indices.filter { !used.contains($0) }.map { lines[$0] }
        return Section("Whole Visit") {
            ForEach(Array(shared.enumerated()), id: \.offset) { _, line in lineRow(line) }
            totalRows
        }
    }

    /// Receipts whose lines weren't sorted into jobs.
    private func linesSection(_ lines: [ReceiptLine]) -> some View {
        Section("Everything on the Receipt") {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in lineRow(line) }
            totalRows
        }
    }

    @ViewBuilder
    private var totalRows: some View {
        if let tax = receipt.result?.tax { LabeledContent("Tax", value: Formatting.currency(tax)) }
        if let total = receipt.result?.total { LabeledContent("Total", value: Formatting.currency(total)).font(.headline) }
    }

    private func lineRow(_ line: ReceiptLine) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                Text(line.description ?? "Couldn't read this line")
                let details = lineDetails(line)
                if !details.isEmpty { Text(details).font(.caption).foregroundStyle(Color.secondary) }
            }
            Spacer(minLength: 8)
            if let amount = line.amount {
                Text(Formatting.currency(amount)).monospacedDigit()
            } else {
                Text("Check").foregroundStyle(Color.warning)
            }
        }
        .font(.subheadline)
    }

    private func lineDetails(_ line: ReceiptLine) -> String {
        var parts: [String] = []
        if let number = line.partNumber, !number.isEmpty { parts.append(number) }
        if let quantity = line.quantity, quantity != 1 {
            parts.append("\(quantity.formatted()) × \(line.unitPrice.map(Formatting.currency) ?? "?")")
        }
        return parts.joined(separator: " · ")
    }

    private func lookForSameInvoice() async {
        guard receipt.status != .approved, let invoice = receipt.result?.invoiceNumber, !invoice.isEmpty else { return }
        let query = FS.receipts(fleet.fleetId, vehicleId).whereField("result.invoiceNumber", isEqualTo: invoice)
        guard let snapshot = try? await query.getDocuments() else { return }
        sameInvoice = snapshot.documents.contains { document in
            let status = (document.get("status") as? String).flatMap(ReceiptStatus.init)
            return document.documentID != receipt.id && status != .setAside && status != .deleted
        }
    }
}
