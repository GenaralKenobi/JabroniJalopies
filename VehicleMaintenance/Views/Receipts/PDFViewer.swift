import PDFKit
import SwiftUI

struct PDFViewer: UIViewRepresentable {
    let data: Data

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.document = PDFDocument(data: data)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {}
}

/// A receipt's PDF, from this phone if it's saved here, otherwise downloaded.
struct ReceiptPDFView: View {
    let path: String
    let title: String

    @State private var data: Data?
    @State private var file: URL?
    @State private var failed = false

    var body: some View {
        Group {
            if let data {
                PDFViewer(data: data).ignoresSafeArea(edges: .bottom)
            } else if failed {
                ContentUnavailableView {
                    Label("Can't Open the Receipt", systemImage: "doc.text")
                } description: {
                    Text("It isn't saved on this phone, and it couldn't be downloaded. Try again when you have signal.")
                } actions: {
                    Button("Try Again") { Task { await load() } }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let file {
                ToolbarItem(placement: .primaryAction) { ShareLink(item: file) }
            }
        }
        .task { await load() }
    }

    private func load() async {
        failed = false
        guard let loaded = await PhotoCache.shared.load(path) else {
            failed = true
            return
        }
        data = loaded
        let name = title.components(separatedBy: CharacterSet(charactersIn: "/\\:")).joined(separator: " ")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(name).pdf")
        try? loaded.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        file = url
    }
}
