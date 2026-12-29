import SwiftUI

/// Cancel for editing screens: asks first when there's something to lose.
struct CancelEditButton: View {
    let hasChanges: Bool
    var title = "Cancel"
    let discard: () -> Void
    @State private var confirming = false

    var body: some View {
        Button(title) {
            if hasChanges { confirming = true } else { discard() }
        }
        .confirmationDialog("Discard your changes?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Discard Changes", role: .destructive, action: discard)
            Button("Keep Editing", role: .cancel) {}
        } message: {
            Text("They haven't been saved.")
        }
    }
}

/// Remembers what a form held when it opened, to tell whether anything was changed.
struct EditSnapshot {
    private(set) var opened: [AnyHashable]?

    /// Call when the form appears (later calls are ignored).
    mutating func open(_ values: [AnyHashable]) {
        if opened == nil { opened = values }
    }

    /// Everything was saved: start comparing from here.
    mutating func reset(to values: [AnyHashable]) { opened = values }

    func differs(from values: [AnyHashable]) -> Bool { opened.map { $0 != values } ?? false }
}

extension View {
    /// Notes the form's values when it opens, and stops a swipe down from throwing away edits.
    func protectsEdits(_ values: [AnyHashable], since snapshot: Binding<EditSnapshot>) -> some View {
        onAppear { snapshot.wrappedValue.open(values) }
            .interactiveDismissDisabled(snapshot.wrappedValue.differs(from: values))
    }

    /// "Is this right?" for a reading that dropped or jumped too far to be likely.
    func checksReading(_ question: Binding<String?>, onConfirm: @escaping () -> Void) -> some View {
        alert("Check the Reading", isPresented: Binding(
            get: { question.wrappedValue != nil },
            set: { if !$0 { question.wrappedValue = nil } }
        )) {
            Button("Yes, It's Right", action: onConfirm)
            Button("Change It", role: .cancel) {}
        } message: {
            Text(question.wrappedValue ?? "")
        }
    }
}
