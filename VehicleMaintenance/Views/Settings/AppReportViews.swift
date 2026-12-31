import FirebaseFirestore
import SwiftUI

/// "What were you doing?" after a crash, or a problem with the app itself from Settings.
struct SendAppReportView: View {
    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var reporter = CrashReporter.shared
    @State private var note = ""
    /// Fixed when the screen opens, so its wording doesn't change as it closes.
    let isCrash: Bool

    var body: some View {
        NavigationStack {
            Form {
                if isCrash {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Sorry, the app crashed").font(.title3.weight(.semibold))
                            Text("Send a report so it can be fixed.")
                                .foregroundStyle(Color.secondary)
                        }
                        .padding(.vertical, 4)
                    }
                }
                Section {
                    TextField(isCrash ? "What were you doing? (optional)" : "What went wrong, and what were you doing?",
                              text: $note, axis: .vertical)
                        .lineLimit(3...8)
                } footer: {
                    Text(isCrash
                         ? "Sends your name, your note and the iPhone's crash report to the people who make the app. Your fleet's managers don't see it. Without signal, it sends later."
                         : "This is for problems with the app itself. For a truck, use Quick Defect. Your report goes to the people who make the app, with your name, app version and iPhone model. Without signal, it sends later.")
                }
            }
            .dismissesKeyboardOnScroll()
            .navigationTitle(isCrash ? "App Crash" : "Report an App Problem")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if isCrash {
                        Button("Not Now") {
                            reporter.discard()
                            dismiss()
                        }
                    } else {
                        CancelEditButton(hasChanges: !note.trimmed.isEmpty) { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        reporter.send(note: note, uid: fleet.uid, name: fleet.me?.displayName ?? "")
                        dismiss()
                    }
                    .disabled(!isCrash && note.trimmed.isEmpty)
                    .tint(.brand)
                }
            }
            // Swiping away would leave it unclear whether anything was sent.
            .interactiveDismissDisabled(isCrash || !note.trimmed.isEmpty)
        }
        .presentationDetents(isCrash ? [.medium, .large] : [.large])
        // A half-height sheet is see-through on newer iPhones, which made this hard to read over the trucks.
        .presentationBackground(Color(.systemGroupedBackground))
    }
}

/// Reports people sent, for the app's owner only.
struct AppReportsView: View {
    @State private var reports: [AppReport]?
    @State private var problem: String?
    @State private var listener: ListenerRegistration?

    var body: some View {
        Group {
            if let reports, !reports.isEmpty {
                List(reports) { report in
                    NavigationLink { AppReportDetailView(report: report) } label: { row(report) }
                }
            } else if let problem {
                ContentUnavailableView("Couldn't Load Reports", systemImage: "exclamationmark.triangle", description: Text(problem))
            } else if reports != nil {
                ContentUnavailableView("No Reports", systemImage: "checkmark.circle",
                                       description: Text("Crashes and app problems people send show up here for 6 months."))
            } else {
                ProgressView()
            }
        }
        .navigationTitle("App Reports")
        .onAppear {
            guard listener == nil else { return }
            let query = FS.crashReports.order(by: "createdAt", descending: true).limit(to: 50)
            listener = firestoreListen(query, onError: { problem = ErrorCenter.friendly($0) }) { (items: [AppReport], _) in
                reports = items
            }
        }
        .onDisappear {
            listener?.remove()
            listener = nil
        }
    }

    private func row(_ report: AppReport) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(report.title).font(.headline)
            if !report.note.isEmpty { Text(report.note).font(.subheadline).lineLimit(2) }
            Text("\(report.reportedByName) · \(Formatting.dayAndTime(report.createdAt)) · \(report.appVersion)")
                .font(.caption)
                .foregroundStyle(Color.secondary)
        }
        .padding(.vertical, 2)
    }
}

struct AppReportDetailView: View {
    let report: AppReport
    @State private var file: URL?

    var body: some View {
        List {
            Section("Note") {
                Text(report.note.isEmpty ? "No note" : report.note)
                    .foregroundStyle(report.note.isEmpty ? Color.secondary : Color.primary)
            }
            Section {
                LabeledContent("From", value: report.reportedByName)
                LabeledContent("When", value: report.createdAt.formatted(date: .abbreviated, time: .shortened))
                LabeledContent("App version", value: report.appVersion)
                LabeledContent("iPhone", value: report.device)
                LabeledContent("iOS", value: report.osVersion)
            }
            if let summary = report.summary {
                Section("Why it crashed") { Text(summary).font(.footnote.monospaced()).textSelection(.enabled) }
            }
            if let file {
                Section {
                    ShareLink(item: file) { Label("Share Report", systemImage: "square.and.arrow.up") }
                } footer: {
                    Text(report.log == nil ? "A text file with everything above."
                         : "A text file with everything above and the iPhone's full crash report.")
                }
            }
        }
        .navigationTitle(report.title)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            guard file == nil else { return }
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("app-report-\(report.id ?? "new").txt")
            if (try? Data(report.fileText.utf8).write(to: url, options: .atomic)) != nil { file = url }
        }
    }
}
