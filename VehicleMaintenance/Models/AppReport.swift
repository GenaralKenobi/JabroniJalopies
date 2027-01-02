import FirebaseFirestore
import Foundation

/// crashReports/{id}: a crash, or a problem with the app itself, that someone chose to send.
/// Only the app's owner can read these.
struct AppReport: Codable, Identifiable, Hashable {
    @DocumentID var id: String?
    /// "crash" or "problem".
    var kind: String
    var note: String
    var reportedByName: String
    var createdAt: Date
    var appVersion: String
    var osVersion: String
    var device: String
    var summary: String?
    /// The iPhone's own crash report (JSON).
    var log: String?

    var isCrash: Bool { kind == "crash" }
    var title: String { isCrash ? "App crashed" : "App problem" }

    /// Everything in one text file, for sharing with whoever fixes it.
    var fileText: String {
        var lines = ["Jabroni Jalopies: \(title)", "When: \(createdAt.formatted(.iso8601))", "From: \(reportedByName)",
                     "App version: \(appVersion)", "Device: \(device), \(osVersion)",
                     "Note: \(note.isEmpty ? "(none)" : note)"]
        if let summary { lines.append("Why: \(summary)") }
        if let log { lines.append("\nCrash report from the iPhone:\n\(log)") }
        return lines.joined(separator: "\n")
    }
}
