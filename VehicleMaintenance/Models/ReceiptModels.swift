import FirebaseFirestore
import Foundation

enum ReceiptStatus: String, Codable {
    /// Uploaded; the server hasn't started on it.
    case waiting
    case reading
    /// Read, and waiting for a manager.
    case needsReview
    /// Couldn't be read. The PDF is kept, and the details can be typed in by hand.
    case failed
    case approved
    /// A manager decided not to record it.
    case setAside
    /// In Recently Deleted: can be put back for 30 days. The server keeps the services it added.
    case deleted

    /// Receipts that still need something to happen.
    static let open: [ReceiptStatus] = [.waiting, .reading, .needsReview, .failed]
}

/// fleets/{f}/vehicles/{v}/receipts/{id}: a scanned service receipt. The app saves the PDF and
/// this record; the server (firebase/receipts) reads the PDF and fills in `result` and `flags`.
struct ScannedReceipt: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    var createdBy: String
    var createdByName: String
    var createdAt: Date
    /// When reading was last asked for. Nil for a moment, until the server confirms it.
    var requestedAt: Date?
    var status: ReceiptStatus
    var fileId: String
    var pageCount: Int
    /// Why it couldn't be read, in plain words.
    var error: String?
    var result: ReceiptResult?
    var flags: [ReceiptFlag]?
    /// False if the check for double charges didn't finish.
    var flagsChecked: Bool?
    var reviewedByName: String?
    var reviewedAt: Date?
    /// What it was before it was deleted.
    var statusBefore: ReceiptStatus?
    var deletedByName: String?
    /// Nil for a moment, until the server confirms it.
    var deletedAt: Date?
}

/// What was read from the receipt. Anything that isn't on it, or can't be made out, is nil.
struct ReceiptResult: Codable, Hashable {
    var shopName: String?
    var invoiceNumber: String?
    /// "2026-12-28"
    var date: String?
    var odometer: Double?
    /// The truck as the receipt describes it.
    var vehicle: String?
    var lineItems: [ReceiptLine]?
    var subtotal: Double?
    var tax: Double?
    var total: Double?
    /// `ServiceType` values.
    var services: [String]?
    /// The lines sorted into the jobs the shop did. Nil on receipts read before that existed.
    var jobs: [ReceiptJob]?
}

/// One job on a receipt. Lines in no job, such as shop supplies, are for the whole visit.
struct ReceiptJob: Codable, Hashable {
    var title: String?
    /// `ServiceType` values.
    var services: [String]?
    /// Positions in `lineItems`.
    var lines: [Int]?
}

struct ReceiptLine: Codable, Hashable {
    var description: String?
    /// part, labor, fee, discount or other
    var category: String?
    var partNumber: String?
    var quantity: Double?
    var unitPrice: Double?
    var amount: Double?
}

/// Something that might have been charged twice.
struct ReceiptFlag: Codable, Hashable {
    var what: String
    /// Positions in `lineItems`.
    var lines: [Int]?
    var amounts: [Double]?
    /// "worthAsking" or "probablyFine"
    var verdict: String
    var reason: String?
    /// The words on the receipt it's based on.
    var evidence: String?

    var isWorthAsking: Bool { verdict != "probablyFine" }
}

extension ScannedReceipt {
    static func path(fleetId: String, vehicleId: String, receiptId: String, fileId: String) -> String {
        "fleets/\(fleetId)/vehicles/\(vehicleId)/receipts/\(receiptId)/\(fileId).pdf"
    }

    func pdfPath(fleetId: String, vehicleId: String) -> String {
        Self.path(fleetId: fleetId, vehicleId: vehicleId, receiptId: id ?? "", fileId: fileId)
    }

    var title: String {
        let shop = (result?.shopName ?? "").trimmed
        return shop.isEmpty ? "Receipt" : shop
    }

    /// Reading normally takes a minute or two. The security rules allow asking again after 10.
    func isTakingTooLong(now: Date = .now) -> Bool {
        guard status == .waiting || status == .reading, let requestedAt else { return false }
        return now.timeIntervalSince(requestedAt) > 11 * 60
    }

    /// Not while it's being read. The security rules say the same.
    var canBeDeleted: Bool { [.needsReview, .failed, .approved, .setAside].contains(status) }

    var worthAskingCount: Int { (flags ?? []).filter(\.isWorthAsking).count }
}
