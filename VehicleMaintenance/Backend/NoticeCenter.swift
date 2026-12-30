import SwiftUI

/// A short confirmation at the bottom of the screen ("Marked repaired"), with Undo where the
/// change can be taken back.
@MainActor
@Observable
final class NoticeCenter {
    static let shared = NoticeCenter()

    struct Notice: Identifiable {
        let id = UUID()
        let message: String
        let undo: (@MainActor () -> Void)?
    }

    private(set) var notice: Notice?

    func show(_ message: String, undo: (@MainActor () -> Void)? = nil) {
        notice = Notice(message: message, undo: undo)
        AccessibilityNotification.Announcement(message).post()
    }

    func clear() { notice = nil }
}

private struct NoticeBar: ViewModifier {
    @State private var center = NoticeCenter.shared

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .bottom) {
                if let notice = center.notice {
                    HStack(spacing: 10) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.green)
                        Text(notice.message).lineLimit(2)
                        Spacer(minLength: 0)
                        if let undo = notice.undo {
                            Button("Undo") {
                                undo()
                                center.clear()
                            }
                            .fontWeight(.semibold)
                            .buttonStyle(.borderless)
                        }
                    }
                    .font(.subheadline)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(maxWidth: 480)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 64) // above the tab bar
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .id(notice.id)
                }
            }
            .animation(.snappy, value: center.notice?.id)
            .task(id: center.notice?.id) {
                guard let notice = center.notice else { return }
                try? await Task.sleep(for: .seconds(notice.undo == nil ? 5 : 10))
                if !Task.isCancelled, center.notice?.id == notice.id { center.clear() }
            }
    }
}

extension View {
    /// Shows `NoticeCenter` messages over this screen.
    func noticeBar() -> some View { modifier(NoticeBar()) }
}
