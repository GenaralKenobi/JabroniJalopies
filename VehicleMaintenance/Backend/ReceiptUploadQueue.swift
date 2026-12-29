import FirebaseAuth
import FirebaseFirestore
import FirebaseStorage
import Foundation
import UIKit

/// Scanned receipts are saved on the phone first, then sent when there's signal: the PDF, then
/// its record, which tells the server to read it. The queue survives the app closing and the
/// phone restarting. A receipt only leaves the phone once the server has confirmed both, or when
/// the person deletes it themselves.
@MainActor
@Observable
final class ReceiptUploadQueue {
    static let shared = ReceiptUploadQueue()

    struct Job: Codable, Identifiable, Equatable {
        var id: String  // receipt id
        var fleetId: String
        var vehicleId: String
        var fileId: String
        var pageCount: Int
        var createdAt: Date
        var createdBy: String
        var createdByName: String
        /// The PDF has arrived, so only the record is left to save.
        var fileUploaded = false
        /// Why it couldn't be sent, if trying again on its own won't help.
        var problem: String?
    }

    private(set) var jobs: [Job] = []
    private(set) var isUploading = false

    private let directory: URL
    private var manifestURL: URL { directory.appendingPathComponent("jobs.json") }

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        directory = support.appendingPathComponent("PendingReceipts", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if let data = try? Data(contentsOf: manifestURL),
           let saved = try? JSONDecoder().decode([Job].self, from: data) {
            jobs = saved
        }
    }

    var pendingCount: Int { jobs.count }
    var firstProblem: String? { jobs.compactMap(\.problem).first }

    func jobs(on vehicleId: String, fleetId: String) -> [Job] {
        jobs.filter { $0.vehicleId == vehicleId && $0.fleetId == fleetId }.sorted { $0.createdAt > $1.createdAt }
    }

    func pdf(of job: Job) -> Data? { try? Data(contentsOf: fileURL(job)) }

    /// Saves a receipt on this phone and starts sending it. Throws if it couldn't be saved, so the
    /// screen can keep the pages.
    func enqueue(_ pdf: Data, pageCount: Int, fleetId: String, vehicleId: String, uid: String, name: String) throws {
        let job = Job(id: UUID().uuidString, fleetId: fleetId, vehicleId: vehicleId, fileId: UUID().uuidString,
                      pageCount: pageCount, createdAt: .now, createdBy: uid, createdByName: name)
        try pdf.write(to: fileURL(job), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        jobs.append(job)
        do {
            try saveManifest()
        } catch {
            jobs.removeAll { $0.id == job.id }
            try? FileManager.default.removeItem(at: fileURL(job))
            throw error
        }
        process()
    }

    /// Sends whatever is waiting. Safe to call often.
    func process() {
        guard canStart else { return }
        isUploading = true
        Task {
            await uploadAll()
            isUploading = false
        }
    }

    /// Called when iOS wakes the app in the background.
    func processInBackground() async {
        guard canStart else { return }
        isUploading = true
        await uploadAll()
        isUploading = false
    }

    private var canStart: Bool {
        !isUploading && !jobs.isEmpty && FirebaseSetup.isConfigured && Auth.auth().currentUser != nil
    }

    private func uploadAll() async {
        let backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Receipt upload")
        defer { UIApplication.shared.endBackgroundTask(backgroundTask) }

        var tried: Set<String> = []
        // Looked up each time, so a receipt scanned meanwhile is sent too.
        while let job = jobs.first(where: { !tried.contains($0.id) && $0.createdBy == Auth.auth().currentUser?.uid }) {
            tried.insert(job.id)
            do {
                try await upload(job.id)
            } catch {
                let denied = error.isPermissionDenied || Self.isStorageDenied(error)
                update(job.id) { $0.problem = denied ? Self.deniedMessage : (error as? AppError)?.message ?? PhotoUploadQueue.explain(error) }
                // No signal isn't a problem with the receipt.
                if !ConnectivityMonitor.shared.isOnline {
                    update(job.id) { $0.problem = nil }
                    return
                }
            }
        }
    }

    private static let deniedMessage = "This receipt is safe on this phone, but it couldn't be sent. Receipt scanning may be turned off, or your access to this truck may have changed. Ask your manager."

    private static func isStorageDenied(_ error: Error) -> Bool {
        let nsError = error as NSError
        return nsError.domain == StorageErrorDomain && nsError.code == StorageErrorCode.unauthorized.rawValue
    }

    private func upload(_ id: String) async throws {
        guard let job = jobs.first(where: { $0.id == id }) else { return }
        guard let pdf = self.pdf(of: job) else {
            throw AppError("This receipt's file is missing from this phone. Delete it here, then scan it again.")
        }
        let record = FS.receipts(job.fleetId, job.vehicleId).document(id)

        if !job.fileUploaded {
            do {
                try await uploadFile(pdf, job: job)
            } catch where Self.isStorageDenied(error) {
                // A file can't be replaced. If an earlier try did arrive but the phone never heard
                // back, a new name gets past that.
                update(id) { $0.fileId = UUID().uuidString }
                guard let renamed = jobs.first(where: { $0.id == id }) else { return }
                try await uploadFile(pdf, job: renamed)
            }
            update(id) { $0.fileUploaded = true }
            // Counts toward the fleet's storage use (an estimate; failures don't matter).
            FS.fleet(job.fleetId).updateData(["usage.photoBytes": FieldValue.increment(Int64(pdf.count))]) { _ in }
        }

        guard let ready = jobs.first(where: { $0.id == id }) else { return }
        do {
            // Waits for the server, so the receipt stays on this phone until it's really there.
            try await record.setData([
                "createdBy": ready.createdBy,
                "createdByName": ready.createdByName,
                "createdAt": ready.createdAt,
                "requestedAt": FieldValue.serverTimestamp(),
                "status": ReceiptStatus.waiting.rawValue,
                "fileId": ready.fileId,
                "pageCount": ready.pageCount,
                "expireAt": Retention.expiry(from: ready.createdAt),
            ])
        } catch where error.isPermissionDenied {
            // Refused because it's already there: the app closed before hearing back last time.
            guard let saved = try? await record.getDocument(source: .server), saved.exists else { throw error }
        }
        // Kept so managers can open it here without signal.
        PhotoCache.shared.store(pdf, for: ScannedReceipt.path(fleetId: ready.fleetId, vehicleId: ready.vehicleId,
                                                             receiptId: id, fileId: ready.fileId))
        remove(id)
    }

    private func uploadFile(_ pdf: Data, job: Job) async throws {
        let metadata = StorageMetadata()
        metadata.contentType = "application/pdf"
        let path = ScannedReceipt.path(fleetId: job.fleetId, vehicleId: job.vehicleId, receiptId: job.id, fileId: job.fileId)
        _ = try await Storage.storage().reference(withPath: path).putDataAsync(pdf, metadata: metadata)
    }

    /// Deletes one waiting receipt from this phone (only when the person asks).
    func remove(_ id: String) {
        guard let job = jobs.first(where: { $0.id == id }) else { return }
        jobs.removeAll { $0.id == id }
        try? saveManifest()
        try? FileManager.default.removeItem(at: fileURL(job))
    }

    /// Discards every waiting receipt (signing out, after a warning).
    func removeAll() {
        for job in jobs { remove(job.id) }
    }

    private func update(_ id: String, _ change: (inout Job) -> Void) {
        guard let index = jobs.firstIndex(where: { $0.id == id }) else { return }
        change(&jobs[index])
        try? saveManifest()
    }

    private func fileURL(_ job: Job) -> URL { directory.appendingPathComponent("\(job.id).pdf") }

    private func saveManifest() throws {
        try JSONEncoder().encode(jobs)
            .write(to: manifestURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
