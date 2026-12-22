import AVFoundation
import SwiftUI
import VisionKit

/// Reads a VIN with the camera, from the door-jamb barcode or the printed number.
/// The reading happens on the phone; no picture is saved or sent anywhere.
struct VINScannerView: View {
    var onVIN: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?

    /// False on the simulator and on devices without a suitable camera.
    static var isSupported: Bool { DataScannerViewController.isSupported }

    var body: some View {
        NavigationStack {
            Group {
                if let problem {
                    ContentUnavailableView {
                        Label("Can't Use the Camera", systemImage: "camera")
                    } description: {
                        Text(problem)
                    } actions: {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            Link("Open Settings", destination: url)
                        }
                    }
                } else {
                    VINScanner(onVIN: { vin in
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                        onVIN(vin)
                        dismiss()
                    }, onProblem: { problem = $0 })
                    .ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .bottom) {
                        Text("Point at the barcode or number on the driver's door frame, or the number at the bottom of the windshield.")
                            .font(.callout)
                            .multilineTextAlignment(.center)
                            .padding()
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                            .padding()
                    }
                }
            }
            .navigationTitle("Scan VIN")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }
}

private struct VINScanner: UIViewControllerRepresentable {
    var onVIN: (String) -> Void
    var onProblem: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [
                .barcode(symbologies: [.code39, .code128, .dataMatrix, .qr]),
                .text(languages: ["en-US"]),
            ],
            qualityLevel: .accurate,
            recognizesMultipleItems: true,
            isHighFrameRateTrackingEnabled: false,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.parent = self
        context.coordinator.start(scanner)
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var parent: VINScanner
        private var started = false
        private var finished = false
        private var sightings: [String: Int] = [:]

        init(_ parent: VINScanner) { self.parent = parent }

        func start(_ scanner: DataScannerViewController) {
            guard !started else { return }
            started = true
            Task {
                // Asks the first time; after that it returns the earlier answer.
                guard await AVCaptureDevice.requestAccess(for: .video) else {
                    parent.onProblem("Allow camera access in Settings to scan a VIN, or type it in.")
                    return
                }
                do {
                    try scanner.startScanning()
                } catch {
                    parent.onProblem("The camera isn't available right now. Try again, or type the VIN in.")
                }
            }
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            read(addedItems)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            read(updatedItems)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
            read([item], tapped: true)
        }

        func dataScanner(_ dataScanner: DataScannerViewController,
                         becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            parent.onProblem("The camera isn't available right now. Try again, or type the VIN in.")
        }

        private func read(_ items: [RecognizedItem], tapped: Bool = false) {
            for item in items {
                switch item {
                case .barcode(let barcode):
                    if let vin = barcode.payloadStringValue.flatMap(VIN.fromBarcode) { finish(vin) }
                case .text(let text):
                    guard let vin = VIN.fromPrintedText(text.transcript) else { continue }
                    // About 1 in 11 misreads still passes the check digit, so printing has to read the same twice.
                    sightings[vin, default: 0] += 1
                    if tapped || sightings[vin, default: 0] >= 2 { finish(vin) }
                @unknown default:
                    continue
                }
            }
        }

        private func finish(_ vin: String) {
            guard !finished else { return }
            finished = true
            parent.onVIN(vin)
        }
    }
}
