import FirebaseFirestore
import Foundation
import MetricKit
import UIKit

/// Asks about a crash the next time the app is opened, and sends it if the person agrees.
///
/// iOS gives the app its own report of a crash (MetricKit), normally as soon as the app is opened
/// again. It's kept on this phone until the person taps Send or Not Now; nothing is sent without that.
/// iOS doesn't count a frozen screen or running out of memory as a crash, so there's also
/// Settings → Report an App Problem.
@MainActor
@Observable
final class CrashReporter {
    static let shared = CrashReporter()

    struct Crash: Codable, Identifiable, Equatable {
        var id: String
        var happenedAt: Date
        var appVersion: String
        var osVersion: String
        var device: String
        var summary: String
        var log: String?
    }

    /// Crashes the person hasn't been asked about yet, oldest first.
    private(set) var crashes: [Crash] = []
    /// Whether the question is on screen.
    var isAsking = false

    @ObservationIgnored private let listener = CrashListener()
    @ObservationIgnored private let fileURL: URL
    private static let maxKept = 3
    private static let keptFor: TimeInterval = 180 * 86_400

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        fileURL = support.appendingPathComponent("crashes.json")
        if let data = try? Data(contentsOf: fileURL), let saved = try? JSONDecoder().decode([Crash].self, from: data) {
            crashes = saved
        }
    }

    /// Starts listening. Called as the app launches, so a report isn't missed.
    func start() {
        MXMetricManager.shared.add(listener)
    }

    fileprivate func received(_ new: [Crash]) {
        guard !new.isEmpty else { return }
        crashes = Array((crashes + new).suffix(Self.maxKept))
        save()
        // Opened just now: ask straight away. Otherwise the next time the app comes to the front.
        if UIApplication.shared.applicationState == .active { askIfNeeded() }
    }

    /// Shows the question, unless something else is already open on top of the app.
    func askIfNeeded() {
        guard !crashes.isEmpty, !isAsking, !Self.somethingIsOpen else { return }
        isAsking = true
    }

    /// The person chose not to send it.
    func discard() {
        crashes = []
        save()
    }

    /// Saves the report to send. Firestore keeps it on the phone until there's signal.
    func send(note: String, uid: String, name: String) {
        let now = Date.now
        if crashes.isEmpty {
            write(id: UUID().uuidString, ["kind": "problem", "createdAt": now,
                                          "appVersion": Bundle.main.appVersion,
                                          "osVersion": "iOS \(UIDevice.current.systemVersion)",
                                          "device": Self.deviceModel], note: note, uid: uid, name: name)
        }
        for crash in crashes {
            var fields: [String: Any] = ["kind": "crash", "createdAt": crash.happenedAt, "appVersion": crash.appVersion,
                                         "osVersion": crash.osVersion, "device": crash.device, "summary": crash.summary]
            if let log = crash.log { fields["log"] = log }
            write(id: crash.id, fields, note: note, uid: uid, name: name)
        }
        discard()
        NoticeCenter.shared.show(ConnectivityMonitor.shared.isOnline ? "Thanks, sending your report"
                                 : "Thanks, your report will send when there's signal")
    }

    private func write(id: String, _ fields: [String: Any], note: String, uid: String, name: String) {
        var data = fields
        data["note"] = CrashLog.clipped(note, to: CrashLog.maxNoteLength)
        data["reportedBy"] = uid
        data["reportedByName"] = CrashLog.clipped(name, to: 200)
        data["receivedAt"] = FieldValue.serverTimestamp()
        data["expireAt"] = Date.now.addingTimeInterval(Self.keptFor)
        FS.crashReports.document(id).setData(data) { error in
            MainActor.assumeIsolated { ErrorCenter.shared.report(error, "Sending your app report") }
        }
    }

    private func save() {
        if crashes.isEmpty {
            try? FileManager.default.removeItem(at: fileURL)
        } else if let data = try? JSONEncoder().encode(crashes) {
            try? data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    private static var somethingIsOpen: Bool {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).contains { $0.isKeyWindow && $0.rootViewController?.presentedViewController != nil }
    }

    /// Such as "iPhone17,1".
    private static var deviceModel: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    #if DEBUG
    /// For screenshots: the simulator never gets real crash reports.
    func pretendCrash() {
        crashes = [Crash(id: UUID().uuidString, happenedAt: .now, appVersion: Bundle.main.appVersion,
                         osVersion: "iOS 27", device: "iPhone17,1", summary: "Example", log: "{}")]
        askIfNeeded()
    }
    #endif
}

/// Receives reports from iOS, on a background thread. This is the older of Apple's two ways to get
/// them: it works on every iOS version the app supports, and the new one has crashed on iOS 27.
private final class CrashListener: NSObject, MXMetricManagerSubscriber {
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        var crashes: [CrashReporter.Crash] = []
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                crashes.append(CrashReporter.Crash(
                    id: UUID().uuidString,
                    happenedAt: min(payload.timeStampEnd, .now),
                    appVersion: CrashLog.clipped("\(crash.applicationVersion) (\(crash.metaData.applicationBuildVersion))", to: 100),
                    osVersion: CrashLog.clipped(crash.metaData.osVersion, to: 100),
                    device: CrashLog.clipped(crash.metaData.deviceType, to: 100),
                    summary: CrashLog.clipped(Self.summary(of: crash), to: 1_000),
                    log: CrashLog.text(from: crash.jsonRepresentation())))
            }
        }
        let found = crashes
        Task { @MainActor in CrashReporter.shared.received(found) }
    }

    private static func summary(of crash: MXCrashDiagnostic) -> String {
        var parts: [String] = []
        if let reason = crash.exceptionReason { parts.append(reason.composedMessage) }
        if let reason = crash.terminationReason { parts.append(reason) }
        if let type = crash.exceptionType { parts.append("Exception type \(type)") }
        if let code = crash.exceptionCode { parts.append("code \(code)") }
        if let signal = crash.signal { parts.append("signal \(signal)") }
        return parts.isEmpty ? "No reason given" : parts.joined(separator: ", ")
    }
}
