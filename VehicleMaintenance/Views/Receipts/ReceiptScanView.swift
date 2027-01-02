import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import VisionKit

/// Turns a paper receipt (or an existing PDF) into one PDF and saves it. Works without signal.
struct ReceiptScanView: View {
    let vehicle: Vehicle

    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    /// Each person agrees once on their phone, because the receipt goes to an outside AI service.
    @AppStorage("receiptScanningAgreed") private var agreed = false

    @State private var pages: [ReceiptPDF.Page] = []
    @State private var showingScanner = false
    @State private var showingFiles = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var isWorking = false
    @State private var errorMessage: String?
    @State private var confirmingDiscard = false
    @State private var saved = false

    var body: some View {
        NavigationStack {
            Group {
                if saved {
                    savedMessage
                } else if !fleet.receiptScanningEnabled && !fleet.isManager {
                    ContentUnavailableView("Receipt Scanning Is Off", systemImage: "doc.viewfinder",
                                           description: Text("A manager can turn it on in Settings."))
                } else if !fleet.receiptScanningEnabled || !agreed {
                    introduction
                } else {
                    composer
                }
            }
            .navigationTitle("Scan a Receipt")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !saved {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            if pages.isEmpty { dismiss() } else { confirmingDiscard = true }
                        }
                    }
                }
                if !saved, !pages.isEmpty {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save", action: save).disabled(isWorking)
                            .tint(.brand)
                    }
                }
            }
            .confirmationDialog("Discard this receipt?", isPresented: $confirmingDiscard, titleVisibility: .visible) {
                Button("Discard", role: .destructive) { dismiss() }
            }
        }
        .interactiveDismissDisabled(!pages.isEmpty && !saved)
    }

    // MARK: First time

    private var introduction: some View {
        List {
            Section {
                Label("Scan every page, or add a PDF you already have.", systemImage: "doc.viewfinder")
                Label("Claude reads the shop, date, work and prices, and points out anything that looks charged twice.", systemImage: "text.magnifyingglass")
                Label("A manager checks it before it counts toward service history and reminders.", systemImage: "checkmark.seal")
            } footer: {
                Text("The whole receipt, including any names and addresses on it, is sent to Claude, an AI service from Anthropic, to be read. The PDF is stored with your fleet's records, and only managers and people allowed to see costs can open it.")
            }
            Section {
                Button {
                    if !fleet.receiptScanningEnabled { fleet.setReceiptScanning(true) }
                    agreed = true
                } label: {
                    Text(fleet.receiptScanningEnabled ? "Continue" : "Turn On for the Fleet and Continue")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(.brand)
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
            }
        }
    }

    // MARK: Pages

    private var room: Int { ReceiptPDF.maxPages - pages.count }

    private var composer: some View {
        List {
            if !pages.isEmpty {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 12) {
                            ForEach(Array(pages.enumerated()), id: \.element.id) { index, page in
                                pageThumbnail(page, number: index + 1)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                } header: {
                    Text(pages.count == 1 ? "1 Page" : "\(pages.count) Pages")
                } footer: {
                    Text("All the pages are saved as one PDF. Check that you can read the prices.")
                }
            }
            Section {
                if VNDocumentCameraViewController.isSupported {
                    Button { showingScanner = true } label: {
                        Label(pages.isEmpty ? "Scan Paper Receipt" : "Scan More Pages", systemImage: "doc.viewfinder")
                            .font(.headline)
                    }
                }
                Button { showingFiles = true } label: { Label("Add a PDF", systemImage: "doc.richtext") }
                PhotosPicker(selection: $photoItems, maxSelectionCount: max(room, 1), matching: .images) {
                    Label("Choose Photos", systemImage: "photo.on.rectangle")
                }
            } header: {
                Text(vehicle.displayName)
            } footer: {
                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red)
                } else if pages.isEmpty {
                    Text("Lay the receipt flat in good light. The scanner finds the edges and takes each page by itself.")
                }
            }
            .disabled(isWorking || room <= 0)
            if isWorking {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Getting the pages ready…").foregroundStyle(Color.secondary)
                }
            }
        }
        .fullScreenCover(isPresented: $showingScanner) {
            DocumentScanner { add($0) }.ignoresSafeArea()
        }
        .fileImporter(isPresented: $showingFiles, allowedContentTypes: [.pdf], allowsMultipleSelection: true, onCompletion: addFiles)
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            isWorking = true
            Task {
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
                       let page = ReceiptPDF.page(from: image) {
                        add([page])
                    } else {
                        errorMessage = "A photo couldn't be opened. It may still be downloading from iCloud."
                    }
                }
                photoItems = []
                isWorking = false
            }
        }
    }

    private func pageThumbnail(_ page: ReceiptPDF.Page, number: Int) -> some View {
        VStack(spacing: 4) {
            Image(uiImage: page.thumbnail)
                .resizable()
                .scaledToFit()
                .frame(width: 110, height: 150)
                .background(Color(.secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(alignment: .topTrailing) {
                    Button {
                        pages.removeAll { $0.id == page.id }
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title2)
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(.white, .black.opacity(0.6))
                    }
                    .buttonStyle(.borderless)
                    .padding(4)
                    .accessibilityLabel("Remove page \(number)")
                }
            Text("Page \(number)").font(.caption).foregroundStyle(Color.secondary)
        }
    }

    private func add(_ new: [ReceiptPDF.Page]) {
        errorMessage = nil
        pages.append(contentsOf: new.prefix(max(room, 0)))
        if new.count > 0, pages.count == ReceiptPDF.maxPages {
            errorMessage = "A receipt can have up to \(ReceiptPDF.maxPages) pages. Save this one, then scan the rest as a second receipt."
        }
    }

    private func addFiles(_ result: Result<[URL], Error>) {
        do {
            for url in try result.get() {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                add(try ReceiptPDF.pages(fromPDF: Data(contentsOf: url)))
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    // MARK: Saving

    private func save() {
        guard let vehicleId = vehicle.id else { return }
        isWorking = true
        errorMessage = nil
        Task {
            await Task.yield()  // lets the progress row show first
            defer { isWorking = false }
            guard let pdf = ReceiptPDF.make(pages) else {
                errorMessage = "These pages are too large to save as one receipt. Remove a few, save, then scan the rest as a second receipt."
                return
            }
            do {
                try ReceiptUploadQueue.shared.enqueue(pdf, pageCount: pages.count, fleetId: fleet.fleetId, vehicleId: vehicleId,
                                                      uid: fleet.uid, name: fleet.myName)
                saved = true
            } catch {
                errorMessage = "The receipt couldn't be saved on this phone. It may be out of space. \(error.localizedDescription)"
            }
        }
    }

    private var savedMessage: some View {
        ContentUnavailableView {
            Label("Receipt Saved", systemImage: "checkmark.circle.fill")
        } description: {
            Text(ConnectivityMonitor.shared.isOnline
                 ? "Claude is about to read it, which takes a minute or two. \(fleet.canReviewReceipts ? "You'll" : "A manager will") be told when it's ready to check. You can keep using the app."
                 : "You're offline, so it's safe on this phone and will be sent as soon as there's signal. There's nothing else you need to do.")
        } actions: {
            Button("Done") { dismiss() }
                .buttonStyle(.borderedProminent)
                .tint(.brand)
            Button("Scan Another") {
                pages = []
                saved = false
            }
        }
    }
}

/// Apple's document scanner: finds the edges, straightens each page and takes several in a row.
private struct DocumentScanner: UIViewControllerRepresentable {
    var onPages: ([ReceiptPDF.Page]) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let controller = VNDocumentCameraViewController()
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    @MainActor
    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let parent: DocumentScanner
        init(_ parent: DocumentScanner) { self.parent = parent }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            let pages = (0..<min(scan.pageCount, ReceiptPDF.maxPages)).compactMap { index in
                autoreleasepool { ReceiptPDF.page(from: scan.imageOfPage(at: index)) }
            }
            parent.onPages(pages)
            parent.dismiss()
        }

        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
            parent.dismiss()
        }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
            ErrorCenter.shared.message = "The scanner stopped working. \(error.localizedDescription)"
            parent.dismiss()
        }
    }
}
