import FirebaseFirestore
import Foundation

extension FleetModel {
    var receiptScanningEnabled: Bool { fleet?.receiptScanning ?? false }

    func setReceiptScanning(_ enabled: Bool) {
        let batch = FS.db.batch()
        batch.updateData(["receiptScanning": enabled], forDocument: FS.fleet(fleetId))
        commitInBackground(batch, "Updating receipt scanning")
    }

    /// Receipts this person can act on now, newest first.
    var receiptsToReview: [(vehicle: Vehicle, receipt: ScannedReceipt)] {
        guard canReviewReceipts else { return [] }
        return sortedVehicles.flatMap { vehicle in
            (openReceipts[vehicle.id ?? ""] ?? [])
                .filter { $0.status == .needsReview || $0.status == .failed || $0.isTakingTooLong() }
                .map { (vehicle: vehicle, receipt: $0) }
        }
        .sorted { $0.receipt.createdAt > $1.receipt.createdAt }
    }

    /// Asks the server to read a receipt again.
    func readAgain(_ receipt: ScannedReceipt, vehicleId: String) {
        guard let id = receipt.id else { return }
        let batch = FS.db.batch()
        batch.updateData(["status": ReceiptStatus.waiting.rawValue, "requestedAt": FieldValue.serverTimestamp()],
                         forDocument: FS.receipts(fleetId, vehicleId).document(id))
        commitInBackground(batch, "Reading the receipt again")
    }

    /// Saves a receipt's services as approved, which resets their reminders, and closes the receipt.
    /// All or nothing, so a receipt another manager already handled can't be recorded twice.
    func approve(_ receipt: ScannedReceipt, draft: ReceiptDraft, vehicle: Vehicle) throws {
        guard let vehicleId = vehicle.id, let receiptId = receipt.id else { return }
        let planned = ReceiptReview.services(for: draft, result: receipt.result, total: NumberParsing.decimal(draft.total))
        guard !planned.isEmpty else { throw AppError("Choose a service, or describe the work.") }

        let batch = FS.db.batch()
        var serviceIds: [String] = []
        for service in planned {
            let ref = FS.services(fleetId, vehicleId).document()
            let record = ServiceRecord(
                date: draft.date, odometer: NumberParsing.int(draft.reading) ?? vehicle.odometer,
                serviceType: service.serviceType, title: service.title, shop: draft.shop.trimmed, notes: service.notes,
                status: .approved, createdBy: uid, createdByName: myName,
                reviewedBy: uid, reviewedByName: myName, reviewedAt: .now, expireAt: Retention.expiry(from: draft.date))
            try batch.setData(from: record, forDocument: ref)
            if let cost = service.cost {
                try batch.setData(from: ServiceCost(amount: cost, expireAt: record.expireAt),
                                  forDocument: FS.costs(fleetId, vehicleId).document(ref.documentID))
            }
            applyApprovedService(record, vehicle: vehicle, in: batch)
            serviceIds.append(ref.documentID)
        }
        decide(.approved, receiptId: receiptId, vehicleId: vehicleId, extra: ["serviceIds": serviceIds], in: batch)
        commitInBackground(batch, "Approving the receipt")
        bumpRecordCount(planned.count)
    }

    /// The receipt a service in the history came from. Looks on this phone first, so it can work without signal.
    func receipt(forService serviceId: String, vehicleId: String) async -> ScannedReceipt? {
        let query = FS.receipts(fleetId, vehicleId).whereField("serviceIds", arrayContains: serviceId)
        for source in [FirestoreSource.cache, .default] {
            if let found = try? await query.getDocuments(source: source).documents.first {
                return try? found.data(as: ScannedReceipt.self)
            }
        }
        return nil
    }

    /// Closes a receipt without recording anything. It stays in the truck's receipts.
    func setAside(_ receipt: ScannedReceipt, vehicleId: String) {
        guard let id = receipt.id else { return }
        let batch = FS.db.batch()
        decide(.setAside, receiptId: id, vehicleId: vehicleId, extra: [:], in: batch)
        commitInBackground(batch, "Setting the receipt aside")
    }

    /// Moves a receipt to Recently Deleted. The server then takes the services it added out of the
    /// history, with their costs (functions/deletedReceipts.js). Works offline.
    func delete(_ receipt: ScannedReceipt, vehicleId: String) {
        guard let id = receipt.id, receipt.canBeDeleted else { return }
        let batch = FS.db.batch()
        batch.updateData([
            "status": ReceiptStatus.deleted.rawValue,
            "statusBefore": receipt.status.rawValue,
            "deletedBy": uid,
            "deletedByName": myName,
            "deletedAt": FieldValue.serverTimestamp(),
        ], forDocument: FS.receipts(fleetId, vehicleId).document(id))
        commitInBackground(batch, "Deleting the receipt")
        let waits = receipt.status == .approved && !ConnectivityMonitor.shared.isOnline
        NoticeCenter.shared.show(waits ? "Receipt deleted. Its services go when there's signal." : "Receipt moved to Recently Deleted") { [weak self] in
            self?.restore(receiptId: id, to: receipt.status, vehicleId: vehicleId)
        }
    }

    /// Puts a deleted receipt back as it was. The server puts its services back in the history.
    func restore(_ receipt: ScannedReceipt, vehicleId: String) {
        guard let id = receipt.id, let status = receipt.statusBefore else { return }
        restore(receiptId: id, to: status, vehicleId: vehicleId)
        NoticeCenter.shared.show("Receipt restored")
    }

    private func restore(receiptId: String, to status: ReceiptStatus, vehicleId: String) {
        let batch = FS.db.batch()
        batch.updateData([
            "status": status.rawValue,
            "statusBefore": FieldValue.delete(),
            "deletedBy": FieldValue.delete(),
            "deletedByName": FieldValue.delete(),
            "deletedAt": FieldValue.delete(),
        ], forDocument: FS.receipts(fleetId, vehicleId).document(receiptId))
        commitInBackground(batch, "Restoring the receipt")
    }

    private func decide(_ status: ReceiptStatus, receiptId: String, vehicleId: String, extra: [String: Any], in batch: WriteBatch) {
        var fields: [String: Any] = [
            "status": status.rawValue,
            "reviewedBy": uid,
            "reviewedByName": myName,
            "reviewedAt": FieldValue.serverTimestamp(),
        ]
        fields.merge(extra) { _, new in new }
        batch.updateData(fields, forDocument: FS.receipts(fleetId, vehicleId).document(receiptId))
    }
}
