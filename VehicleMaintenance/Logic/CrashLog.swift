import Foundation

/// Gets the iPhone's crash report small enough to send, without breaking it.
enum CrashLog {
    /// The server refuses anything longer.
    static let maxLength = 500_000
    static let maxNoteLength = 2_000

    /// The report as text. When it's too long, only the thread that crashed is kept; if that's
    /// still too long, nothing is, because half a report can't be read.
    static func text(from report: Data, limit: Int = maxLength) -> String? {
        if report.count <= limit { return String(data: report, encoding: .utf8) }
        guard var root = (try? JSONSerialization.jsonObject(with: report)) as? [String: Any],
              var tree = root["callStackTree"] as? [String: Any],
              let stacks = tree["callStacks"] as? [[String: Any]] else { return nil }
        tree["callStacks"] = stacks.filter { $0["threadAttributed"] as? Bool == true }
        root["callStackTree"] = tree
        guard let smaller = try? JSONSerialization.data(withJSONObject: root), smaller.count <= limit else { return nil }
        return String(data: smaller, encoding: .utf8)
    }

    /// Cuts text to what the server accepts, which counts characters differently from Swift.
    static func clipped(_ text: String, to limit: Int) -> String {
        var clipped = String.UnicodeScalarView()
        clipped.append(contentsOf: text.trimmed.unicodeScalars.prefix(limit))
        return String(clipped)
    }
}
