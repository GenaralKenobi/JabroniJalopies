import SwiftUI

/// Shows when the phone is offline, or photos or receipts are still waiting to upload.
struct SyncStatusBanner: View {
    @Environment(ConnectivityMonitor.self) private var connectivity
    @Environment(PhotoUploadQueue.self) private var photoQueue
    @State private var receiptQueue = ReceiptUploadQueue.shared

    private var error: String? { photoQueue.lastError ?? receiptQueue.firstProblem }

    var body: some View {
        if !connectivity.isOnline || waiting != nil {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Image(systemName: connectivity.isOnline ? "arrow.up.circle" : "wifi.slash")
                    Text(message)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                }
                if connectivity.isOnline, let error {
                    Text(error)
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Try Again") {
                        photoQueue.process()
                        receiptQueue.process()
                    }
                    .font(.caption.weight(.bold))
                    .buttonStyle(.bordered)
                    .tint(bannerColor == .warningFill ? Color.black : Color.white)
                }
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(bannerColor == .warningFill ? Color.black : .white)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(bannerColor, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.horizontal)
            .padding(.bottom, 4)
            .accessibilityElement(children: .combine)
        }
    }

    private var bannerColor: Color {
        if !connectivity.isOnline { return .gray }
        return error == nil ? .blue : .warningFill
    }

    /// "2 photos and 1 receipt", or nil if nothing is waiting.
    private var waiting: String? {
        let photos = photoQueue.pendingCount, receipts = receiptQueue.pendingCount
        let parts = [photos == 0 ? nil : photos == 1 ? "1 photo" : "\(photos) photos",
                     receipts == 0 ? nil : receipts == 1 ? "1 receipt" : "\(receipts) receipts"].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " and ")
    }

    private var message: String {
        if !connectivity.isOnline {
            return waiting.map { "Offline — changes and \($0) will sync later" } ?? "Offline — changes will sync when you're back online"
        }
        return "\(waiting ?? "Changes") waiting to upload"
    }
}

extension View {
    func syncStatusBanner() -> some View {
        safeAreaInset(edge: .top, spacing: 0) { SyncStatusBanner() }
    }
}
