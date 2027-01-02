import FirebaseFirestore
import SwiftUI

struct ReceiptRow: View {
    let receipt: ScannedReceipt
    var vehicleName: String?

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "doc.text")
                .foregroundStyle(Color.secondary)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                if let vehicleName {
                    Text(vehicleName).font(.caption.weight(.semibold)).foregroundStyle(Color.secondary)
                }
                Text(receipt.title).foregroundStyle(Color.primary)
                Text("Scanned by \(receipt.createdByName) \(Formatting.dayAndTime(receipt.createdAt))")
                    .font(.caption).foregroundStyle(Color.secondary)
                status.font(.caption.weight(.semibold))
            }
            Spacer(minLength: 8)
            if let total = receipt.result?.total {
                Text(Formatting.currency(total)).font(.callout.monospacedDigit()).foregroundStyle(Color.primary)
            }
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private var status: some View {
        switch receipt.status {
        case .waiting, .reading:
            Label(receipt.isTakingTooLong() ? "Taking longer than it should" : "Being read", systemImage: "hourglass").labelStyle(.tight)
                .foregroundStyle(receipt.isTakingTooLong() ? Color.warning : Color.blue)
        case .needsReview:
            let count = receipt.worthAskingCount
            Label(count == 0 ? "Ready to check" : "Ready to check, \(count) possible double charge\(count == 1 ? "" : "s")",
                  systemImage: count == 0 ? "checkmark.circle" : "exclamationmark.triangle.fill").labelStyle(.tight)
                .foregroundStyle(Color.warning)
        case .failed:
            Label("Couldn't be read. Try again or type it in.", systemImage: "exclamationmark.circle").labelStyle(.tight).foregroundStyle(Color.warning)
        case .approved:
            Label("Approved", systemImage: "checkmark.seal").labelStyle(.tight).foregroundStyle(.green)
        case .setAside:
            Label("Set aside", systemImage: "archivebox").labelStyle(.tight).foregroundStyle(Color.secondary)
        case .deleted:
            let days = RecentlyDeleted.daysLeft(deletedAt: receipt.deletedAt ?? .now)
            Text("Deleted by \(receipt.deletedByName ?? "a manager"), \(days == 0 ? "being erased soon" : "\(days) day\(days == 1 ? "" : "s") left")")
                .foregroundStyle(days <= 5 ? Color.warning : Color.secondary)
        }
    }
}

/// Receipts on a truck's page: ones still on this phone, then ones that need something, then Scan.
struct ReceiptsSection: View {
    let vehicleId: String
    let onScan: () -> Void

    @Environment(FleetModel.self) private var fleet
    @State private var queue = ReceiptUploadQueue.shared
    @State private var opened: ReceiptUploadQueue.Job?

    var body: some View {
        Section {
            if fleet.canContribute {
                Button(action: onScan) { Label("Scan a Receipt", systemImage: "doc.viewfinder") }
            }
            ForEach(queue.jobs(on: vehicleId, fleetId: fleet.fleetId)) { job in
                Button { opened = job } label: { waitingRow(job) }
            }
            ForEach(fleet.openReceipts[vehicleId] ?? []) { receipt in
                NavigationLink {
                    ReceiptDetailView(vehicleId: vehicleId, receiptId: receipt.id ?? "")
                } label: {
                    ReceiptRow(receipt: receipt)
                }
            }
            if fleet.can(.seeCosts) {
                NavigationLink("All Receipts") { ReceiptListView(vehicleId: vehicleId) }
            }
        } header: {
            Text("Receipts")
        }
        .sheet(item: $opened) { WaitingReceiptView(job: $0) }
    }

    private func waitingRow(_ job: ReceiptUploadQueue.Job) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "iphone").foregroundStyle(Color.secondary).frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text("Receipt, \(job.pageCount) page\(job.pageCount == 1 ? "" : "s")").foregroundStyle(Color.primary)
                Text("Scanned \(Formatting.dayAndTime(job.createdAt))").font(.caption).foregroundStyle(Color.secondary)
                Label(job.problem ?? "Saved on this phone, waiting to upload", systemImage: "arrow.up.circle").labelStyle(.tight)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(job.problem == nil ? Color.blue : Color.warning)
            }
        }
        .padding(.vertical, 2)
    }
}

/// A receipt that's still only on this phone.
private struct WaitingReceiptView: View {
    let job: ReceiptUploadQueue.Job
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingDelete = false

    var body: some View {
        NavigationStack {
            Group {
                if let data = ReceiptUploadQueue.shared.pdf(of: job) {
                    PDFViewer(data: data)
                } else {
                    ContentUnavailableView("File Missing", systemImage: "doc.questionmark",
                                           description: Text("Delete it here, then scan the receipt again."))
                }
            }
            .navigationTitle("Waiting to Upload")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .bottomBar) {
                    Button("Delete from This Phone", role: .destructive) { confirmingDelete = true }
                }
            }
            .confirmationDialog("Delete this receipt? It hasn't been uploaded, so this is the only copy.",
                                isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete Receipt", role: .destructive) {
                    ReceiptUploadQueue.shared.remove(job.id)
                    dismiss()
                }
            }
        }
    }
}

/// Every receipt for one truck (managers).
struct ReceiptListView: View {
    let vehicleId: String

    @Environment(FleetModel.self) private var fleet
    @State private var receipts: [ScannedReceipt]?
    @State private var listener: ListenerRegistration?
    @State private var searchText = ""

    private var filtered: [ScannedReceipt] {
        let query = searchText.trimmed
        guard !query.isEmpty else { return receipts ?? [] }
        return (receipts ?? []).filter { receipt in
            let lines = receipt.result?.lineItems ?? []
            let words: [String?] = [receipt.title, receipt.result?.invoiceNumber, receipt.createdByName]
                + lines.map(\.description) + lines.map(\.partNumber)
            return words.contains { $0?.localizedCaseInsensitiveContains(query) == true }
        }
    }

    var body: some View {
        let deleted = filtered.filter { $0.status == .deleted }
        List {
            ForEach(filtered.filter { $0.status != .deleted }) { row($0) }
            if !deleted.isEmpty {
                Section {
                    ForEach(deleted) { row($0) }
                } header: {
                    Text("Recently Deleted")
                } footer: {
                    Text("Open one to restore it, with the services it added. After \(RecentlyDeleted.days) days it's erased for good.")
                }
            }
        }
        .overlay {
            if receipts == nil {
                ProgressView()
            } else if filtered.isEmpty {
                if searchText.trimmed.isEmpty {
                    ContentUnavailableView("No Receipts", systemImage: "doc.text")
                } else {
                    ContentUnavailableView.search(text: searchText)
                }
            }
        }
        .searchable(text: $searchText, prompt: "Search shops, parts, invoices")
        .navigationTitle("Receipts")
        .onAppear {
            guard listener == nil else { return }
            let query = FS.receipts(fleet.fleetId, vehicleId).order(by: "createdAt", descending: true).limit(to: 200)
            listener = firestoreListen(query) { (items: [ScannedReceipt], _) in receipts = items }
        }
        .onDisappear {
            listener?.remove()
            listener = nil
        }
    }

    private func row(_ receipt: ScannedReceipt) -> some View {
        NavigationLink {
            ReceiptDetailView(vehicleId: vehicleId, receiptId: receipt.id ?? "")
        } label: {
            ReceiptRow(receipt: receipt)
        }
    }
}
