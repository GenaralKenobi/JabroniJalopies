import PhotosUI
import SwiftUI

/// A driver completing a checklist. Works fully offline: everything is saved
/// to the phone on submit and uploads when there's signal.
///
/// Answered items move into a collapsible "Checked Items" section, and progress is saved
/// on the phone as you go, so a checklist can be finished later.
struct InspectionFormView: View {
    let vehicle: Vehicle
    let checklist: ChecklistTemplate

    @Environment(FleetModel.self) private var fleet
    @Environment(ConnectivityMonitor.self) private var connectivity
    @Environment(\.dismiss) private var dismiss
    private var unit: DistanceUnit { vehicle.unit }

    @State private var answers: [String: ItemAnswer] = [:]
    @State private var photos: [String: Data] = [:]
    @State private var odometerText: String
    @State private var validationMessage: String?
    @State private var photoPromptItemId: String?
    @State private var cameraItemId: IdentifiedString?
    @State private var libraryItemId: String?
    @State private var libraryItems: [PhotosPickerItem] = []
    @State private var outcome: Outcome?
    @State private var confirmingCancel = false
    /// Repeating items that aren't due yet but the driver chose to do now.
    @State private var doingEarly: Set<String> = []
    /// Guards against a double tap saving the checklist twice.
    @State private var submitted = false
    /// Counts taps of "pass routine items", to trigger a haptic.
    @State private var bulkPassCount = 0
    /// Items moved into "Checked Items".
    @State private var checkedIds: Set<String> = []
    @State private var showingChecked = false
    /// When the saved progress this checklist continues from was saved (nil for a fresh one).
    @State private var resumedFrom: Date?
    @State private var didLoadDraft = false
    /// A reading that dropped or jumped too far, waiting for the driver to say it's right.
    @State private var askingReading: String?
    /// What Submit found missing (an item's id, or `readingRow`): outlined until it's fixed.
    @State private var attention: String?
    @State private var scrollRequest: ScrollRequest?
    /// When an item last moved to "Checked Items". The next item slides up under the finger,
    /// so a tap right after is the second half of a double tap, not an answer.
    @State private var lastMoveAt = Date.distantPast

    private static let doubleTapWindow: TimeInterval = 0.4
    private static let readingRow = "reading"

    private struct ScrollRequest: Equatable {
        let id = UUID()
        let target: String
    }

    /// This week's reading hasn't been recorded for this truck yet (or the checklist is due by reading).
    private var readingRequired: Bool {
        InspectionPlanner.readingRequired(lastReadingAt: vehicle.odometerUpdatedAt,
                                          readingBasedChecklist: checklist.readingInterval != nil)
    }

    struct IdentifiedString: Identifiable { let id: String }

    struct Outcome {
        var title: String
        var message: String
    }

    init(vehicle: Vehicle, checklist: ChecklistTemplate) {
        self.vehicle = vehicle
        self.checklist = checklist
        // Empty on purpose: every checklist records today's reading.
        _odometerText = State(initialValue: "")
    }

    private var draftKey: String {
        ChecklistDraftStore.key(fleetId: fleet.fleetId, vehicleId: vehicle.id ?? "", checklistId: checklist.id ?? "")
    }

    /// Answered with everything it needs (a number, or a note for a fixed problem).
    private func isComplete(_ item: ChecklistItem) -> Bool {
        InspectionPlanner.problem(with: item, answer: answers[item.id], existing: openDefectsByItem[item.id]) == nil
    }

    private func needsAttention(_ item: ChecklistItem) -> Bool { attention == item.id && !isComplete(item) }

    private var readingCheck: InspectionPlanner.ReadingCheck {
        InspectionPlanner.checkReading(odometerText, current: vehicle.odometer, unit: unit, lastReadingAt: vehicle.odometerUpdatedAt)
    }

    /// "Is this right?", while the driver still has the reading Submit asked about.
    private var readingQuestion: String? {
        guard askingReading == odometerText else { return nil }
        return InspectionPlanner.readingQuestion(odometerText, check: readingCheck, unit: unit)
    }

    private var totalCount: Int { requiredItems.count + (readingRequired ? 1 : 0) }
    private var doneCount: Int {
        requiredItems.filter(isComplete).count + (readingRequired && NumberParsing.int(odometerText) != nil ? 1 : 0)
    }

    private var itemsToCheck: [ChecklistItem] { activeItems.filter { !checkedIds.contains($0.id) } }
    private var checkedItems: [ChecklistItem] { activeItems.filter { checkedIds.contains($0.id) } }

    /// Moves answered items into "Checked Items": a plain pass right away; anything that
    /// needs typing (a problem's description, a number, a note) once the person moves on
    /// to another item, or taps Done.
    private func moveAnsweredItems(old: [String: ItemAnswer], new: [String: ItemAnswer]) {
        let changed = Set(new.keys.filter { old[$0]?.verdict != new[$0]?.verdict && new[$0]?.verdict != nil })
        guard !changed.isEmpty else { return }
        var moved = checkedIds
        for item in activeItems where !moved.contains(item.id) && isComplete(item) {
            let simplePass = new[item.id]?.verdict == .pass && !item.requiresReading && openDefectsByItem[item.id] == nil
            if !changed.contains(item.id) || simplePass { moved.insert(item.id) }
        }
        if moved != checkedIds {
            lastMoveAt = .now
            withAnimation(.snappy) { checkedIds = moved }
        }
    }

    // MARK: Saved progress

    private func loadDraft() {
        guard !didLoadDraft else { return }
        didLoadDraft = true
        guard let saved = ChecklistDraftStore.shared.load(draftKey) else { return }
        answers = saved.draft.answers
        photos = saved.photos
        odometerText = saved.draft.odometerText
        doingEarly = saved.draft.doingEarly
        checkedIds = saved.draft.checkedIds
        resumedFrom = saved.draft.savedAt
    }

    private func saveDraft() {
        guard didLoadDraft, !submitted else { return }
        if answers.isEmpty {
            ChecklistDraftStore.shared.delete(draftKey)
            return
        }
        let photoIds = answers.values.flatMap(\.photoIds)
        let draft = ChecklistDraft(answers: answers, odometerText: odometerText, doingEarly: doingEarly,
                                   checkedIds: checkedIds, photoIds: photoIds, savedAt: .now)
        ChecklistDraftStore.shared.save(draft, photos: photos.filter { photoIds.contains($0.key) }, key: draftKey)
    }

    /// The most recent open defect for each checklist item on this vehicle.
    private var openDefectsByItem: [String: Defect] {
        var map: [String: Defect] = [:]
        for defect in (fleet.openDefects[vehicle.id ?? ""] ?? []).sorted(by: { $0.reportedAt < $1.reportedAt }) {
            if let itemId = defect.itemId { map[itemId] = defect }
        }
        return map
    }

    private var lastDone: [String: Date] { fleet.checklistStates[vehicle.id ?? ""]?.lastDone ?? [:] }
    private var skips: [String: Int] { fleet.checklistStates[vehicle.id ?? ""]?.skips ?? [:] }

    /// For a scheduled (monthly / every N days) checklist: where it stands on this truck.
    private var scheduledEntry: ScheduledDue? {
        guard checklist.isScheduled, let vehicleId = vehicle.id else { return nil }
        return fleet.scheduledChecklists(on: vehicleId).first { $0.checklistId == checklist.id }
    }

    /// Items to answer now: every-time items, repeating items that are due (or have an open
    /// defect), and anything the driver chose to do early.
    private var activeItems: [ChecklistItem] {
        let defects = openDefectsByItem
        return checklist.items.filter { item in
            PeriodicSchedule.isDue(item.frequency, lastDone: lastDone[item.id])
                || defects[item.id] != nil
                || doingEarly.contains(item.id)
        }
    }

    private var notDueItems: [ChecklistItem] {
        let active = Set(activeItems.map(\.id))
        return checklist.items.filter { !active.contains($0.id) }
    }

    private var requiredItems: [ChecklistItem] { activeItems.filter { !InspectionPlanner.isOptional($0) } }
    /// Due repeating items left unanswered (not ones opened early, which aren't due anyway).
    private var skippedItems: [ChecklistItem] {
        InspectionPlanner.skippedItems(activeItems, answers: answers)
            .filter { PeriodicSchedule.isDue($0.frequency, lastDone: lastDone[$0.id]) }
    }

    /// What gets validated and saved: required items plus the repeating items that were answered.
    private var checklistToSubmit: ChecklistTemplate {
        var copy = checklist
        copy.items = InspectionPlanner.itemsToSubmit(activeItems, answers: answers)
        return copy
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            Form {
                headerSection
                    // Saved progress: load once, then save after every change.
                    .onAppear(perform: loadDraft)
                    .onChange(of: answers) { old, new in
                        moveAnsweredItems(old: old, new: new)
                        saveDraft()
                    }
                    .onChange(of: checkedIds) { _, _ in saveDraft() }
                    .onChange(of: doingEarly) { _, _ in saveDraft() }
                    .onChange(of: odometerText) { _, _ in saveDraft() }
                quickPassSection
                itemSections
                notDueSection
                if let validationMessage {
                    Section {
                        Label(validationMessage, systemImage: "exclamationmark.circle")
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    Button {
                        submit()
                    } label: {
                        Text("Submit Checklist (\(doneCount)/\(totalCount))")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.brand)
                    .disabled(submitted)
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                } footer: {
                    let skipped = skippedItems.count
                    if skipped > 0 {
                        Text("\(skipped) repeating item\(skipped == 1 ? "" : "s") not done. \(skipped == 1 ? "It stays" : "They stay") due and will show on the next checklist for this truck until someone does \(skipped == 1 ? "it" : "them").")
                    }
                }
            }
            .scrollDismissesKeyboard(.immediately)
            .sensoryFeedback(.success, trigger: bulkPassCount)
            .dismissesKeyboardOnScroll()
            .safeAreaInset(edge: .top, spacing: 0) { progressBar }
            .onChange(of: scrollRequest) { _, request in
                guard let request else { return }
                Task {
                    // Lets "Checked Items" open first, when that's where the item is.
                    try? await Task.sleep(for: .milliseconds(300))
                    withAnimation { proxy.scrollTo(request.target, anchor: .center) }
                }
            }
            }
            .navigationTitle(checklist.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        if answers.isEmpty { dismiss() } else { confirmingCancel = true }
                    }
                }
            }
            .confirmationDialog("Finish this checklist later?", isPresented: $confirmingCancel, titleVisibility: .visible) {
                Button("Save for Later") {
                    saveDraft()
                    dismiss()
                }
                Button("Discard Checklist", role: .destructive) {
                    ChecklistDraftStore.shared.delete(draftKey)
                    submitted = true
                    dismiss()
                }
            } message: {
                Text("Saved checklists stay on this phone until you submit them. Nothing is sent to your manager until then.")
            }

            .confirmationDialog("Add a photo of the problem?", isPresented: Binding(
                get: { photoPromptItemId != nil },
                set: { if !$0 { photoPromptItemId = nil } }
            ), titleVisibility: .visible) {
                if CameraPicker.isAvailable {
                    Button("Take Photo") {
                        cameraItemId = photoPromptItemId.map(IdentifiedString.init)
                        photoPromptItemId = nil
                    }
                }
                Button("Choose from Library") {
                    libraryItemId = photoPromptItemId
                    photoPromptItemId = nil
                }
                Button("Not Now", role: .cancel) { photoPromptItemId = nil }
            } message: {
                Text("Optional. The problem is reported right away; photos upload when there's signal.")
            }
            .fullScreenCover(item: $cameraItemId) { target in
                CameraPicker { image in addPhoto(image, to: target.id) }
                    .ignoresSafeArea()
            }
            .photosPicker(isPresented: Binding(
                get: { libraryItemId != nil },
                set: { if !$0 { libraryItemId = nil } }
            ), selection: $libraryItems, maxSelectionCount: 4, matching: .images)
            .onChange(of: libraryItems) { _, items in
                guard !items.isEmpty, let itemId = libraryItemId ?? lastFailedItemId else { return }
                Task {
                    for item in items {
                        if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) {
                            addPhoto(image, to: itemId)
                        }
                    }
                    libraryItems = []
                    libraryItemId = nil
                }
            }
            .onAppear {
                if DemoConfig.screen == "checklistdone" {
                    outcome = Outcome(title: "All Good", message: "Checklist saved.\n\n\(Jokes.ofTheDay())")
                }
            }
            .alert(outcome?.title ?? "", isPresented: Binding(
                get: { outcome != nil },
                set: { if !$0 { outcome = nil; dismiss() } }
            )) {
                // Closing the alert runs the binding above, which closes the form once.
                Button("OK") {}
            } message: {
                Text(outcome?.message ?? "")
            }
        }
        .interactiveDismissDisabled(!answers.isEmpty)
    }


    /// Always in view, so it's clear how much is left.
    private var progressBar: some View {
        let done = doneCount, total = totalCount
        return VStack(spacing: 6) {
            HStack {
                Text(done == total ? "Ready to submit" : "\(done) of \(total) done")
                Spacer()
                if done < total { Text("\(total - done) to go") }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(Color.secondary)
            ProgressView(value: Double(done), total: Double(max(total, 1)))
                .tint(done == total ? Color.green : Color.brand)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(.bar)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Checklist progress: \(done) of \(total) done")
    }

    private var headerSection: some View {
        let missing = attention == Self.readingRow && readingCheck == .missing && readingRequired
        return Section {
            LabeledContent("Vehicle", value: vehicle.displayName)
            HStack {
                Text(unit.readingName)
                TextField(readingRequired ? "Required" : "Optional", text: $odometerText)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                Text(unit.abbreviation).foregroundStyle(Color.secondary)
            }
            .id(Self.readingRow)
            .listRowBackground(missing || readingQuestion != nil ? Color.warningFill.opacity(0.3) : nil)
            if missing {
                Label("Enter today's reading.", systemImage: "exclamationmark.circle.fill").labelStyle(.tight)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.red)
            }
            if let readingQuestion {
                VStack(alignment: .leading, spacing: 10) {
                    Label(readingQuestion, systemImage: "exclamationmark.circle.fill").labelStyle(.tight)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.red)
                    Button("Yes, It's Right: Submit") { submit(readingConfirmed: true) }
                        .buttonStyle(.bordered)
                }
                .padding(.vertical, 4)
            }
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(readingRequired ? "This week's reading is needed." : "Optional: this week's reading is already in.") Last: \(Formatting.distance(vehicle.odometer, unit: unit))\(vehicle.odometerUpdatedAt.map { ", \(Formatting.dayAndTime($0))" } ?? "").")
                if let entry = scheduledEntry, let label = ScheduledChecklists.label(for: checklist, unit: vehicle.unit) {
                    Label("\(label) checklist · \(ScheduledChecklists.statusText(entry))",
                          systemImage: entry.status == .overdue ? "exclamationmark.triangle.fill" : "calendar")
                        .foregroundStyle(entry.status == .overdue ? Color.warning : Color.secondary)
                }
                if !connectivity.isOnline {
                    Label("You're offline. Your checklist will be saved on this phone and sent when you have signal.",
                          systemImage: "wifi.slash")
                }
            }
        }

    }

    @ViewBuilder
    private var quickPassSection: some View {
        let bulk = checklist.allowsQuickPass == true
            ? InspectionPlanner.bulkPassable(activeItems, answers: answers, openDefectsByItem: openDefectsByItem)
            : []
        if bulk.count > 1 {
            Section {
                Button {
                    for item in bulk { answers[item.id, default: ItemAnswer()].verdict = .pass }
                    bulkPassCount += 1
                } label: {
                    Label("Pass \(bulk.count) Routine Items", systemImage: "checkmark.circle").labelStyle(.tight)
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(.green)
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
            } footer: {
                Text("Safety items, items that need a number, and items with an open problem stay for you to answer. You can still change any answer.")
            }
        }

    }

    @ViewBuilder
    private var itemSections: some View {
        if let resumedFrom {
            Section {
                Label("Continuing from \(Formatting.dayAndTime(resumedFrom)). \(checkedIds.count) checked, \(itemsToCheck.count) to go.",
                      systemImage: "clock.arrow.circlepath")
                    .font(.subheadline)
                    .foregroundStyle(Color.secondary)
            }
        }

        if itemsToCheck.isEmpty && !checkedItems.isEmpty {
            Section {
                Label("Every item is checked. Look over the checked items if you like, then submit.",
                      systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
            }
        }

        ForEach(itemsToCheck) { item in
            Section {
                itemCard(item)
                    .id(item.id)
                    .listRowBackground(needsAttention(item) ? Color.warningFill.opacity(0.3) : nil)
                if isComplete(item) {
                    Button {
                        withAnimation(.snappy) { _ = checkedIds.insert(item.id) }
                    } label: {
                        Label("Done: Move to Checked Items", systemImage: "checkmark.circle").labelStyle(.tight)
                            .frame(maxWidth: .infinity)
                    }
                }
            }
        }

        if !checkedItems.isEmpty {
            Section {
                Button {
                    withAnimation(.snappy) { showingChecked.toggle() }
                } label: {
                    HStack {
                        Label("Checked Items (\(checkedItems.count))", systemImage: "checkmark.circle.fill")
                            .font(.headline)
                            .foregroundStyle(Color.primary)
                        Spacer()
                        let failed = checkedItems.filter { answers[$0.id]?.verdict == .fail }.count
                        if failed > 0 {
                            Text("\(failed) failed").font(.caption.weight(.semibold)).foregroundStyle(.red)
                        }
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Color.secondary)
                            .rotationEffect(.degrees(showingChecked ? 90 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } footer: {
                if !showingChecked {
                    Text("Tap to see or change what's been checked.")
                }
            }
            if showingChecked {
                ForEach(checkedItems) { item in
                    Section {
                        itemCard(item)
                            .id(item.id)
                            .listRowBackground(needsAttention(item) ? Color.warningFill.opacity(0.3) : nil)
                        Button("Move Back to To Check") {
                            withAnimation(.snappy) { _ = checkedIds.remove(item.id) }
                        }
                        .font(.subheadline)
                        .frame(maxWidth: .infinity)
                    }
                }
            }
        }

    }

    @ViewBuilder
    private var notDueSection: some View {
        if !notDueItems.isEmpty {
            Section {
                ForEach(notDueItems) { item in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title)
                            if let frequency = item.frequency,
                               let next = PeriodicSchedule.nextDue(frequency, lastDone: lastDone[item.id]) {
                                Text("\(frequency.label) · next due \(next.formatted(date: .abbreviated, time: .omitted))")
                                    .font(.caption).foregroundStyle(Color.secondary)
                            }
                        }
                        Spacer()
                        Button("Do Now") { doingEarly.insert(item.id) }
                            .buttonStyle(.bordered)
                    }
                }
            } header: {
                Text("Not Due Yet")
            } footer: {
                Text("These repeat weekly, monthly or on a schedule, and were done recently on this truck.")
            }
        }

    }

    @State private var lastFailedItemId: String?

    private func itemCard(_ item: ChecklistItem) -> some View {
        ItemCard(item: item,
                 lastDone: lastDone[item.id],
                 skips: skips[item.id] ?? 0,
                 existingDefect: openDefectsByItem[item.id],
                 answer: binding(for: item.id),
                 photos: $photos,
                 photosEnabled: fleet.photosEnabled,
                 problem: needsAttention(item)
                     ? InspectionPlanner.problem(with: item, answer: answers[item.id], existing: openDefectsByItem[item.id]) : nil,
                 acceptsTap: { Date.now.timeIntervalSince(lastMoveAt) > Self.doubleTapWindow },
                 onFail: { promptForPhoto(item) })
    }

    private func binding(for itemId: String) -> Binding<ItemAnswer> {
        Binding(
            get: { answers[itemId] ?? ItemAnswer() },
            set: { answers[itemId] = $0 }
        )
    }

    private func promptForPhoto(_ item: ChecklistItem) {
        lastFailedItemId = item.id
        guard fleet.photosEnabled, (answers[item.id]?.photoIds.isEmpty ?? true) else { return }
        photoPromptItemId = item.id
    }

    private func addPhoto(_ image: UIImage, to itemId: String) {
        guard let data = ImageProcessing.defectPhotoJPEG(image) else { return }
        let photoId = UUID().uuidString
        photos[photoId] = data
        var answer = answers[itemId] ?? ItemAnswer()
        answer.photoIds.append(photoId)
        answers[itemId] = answer
    }

    /// Scrolls to what's missing and marks it red.
    private func show(_ target: String) {
        attention = target
        if checkedIds.contains(target) { showingChecked = true }
        scrollRequest = ScrollRequest(target: target)
    }

    private func submit(readingConfirmed: Bool = false) {
        guard !submitted else { return }
        let existing = openDefectsByItem
        let checklist = checklistToSubmit
        let skipped = skippedItems
        // The odometer (or hour meter): required once a week per truck, optional otherwise.
        var correctsReading = false
        let reading = readingCheck
        switch reading {
        case .missing where !readingRequired:
            break
        case .missing:
            validationMessage = "Enter today's \(unit.readingName.lowercased()) reading at the top (last: \(Formatting.distance(vehicle.odometer, unit: unit)))."
            show(Self.readingRow)
            return
        case .lower, .high:
            guard readingConfirmed else {
                askingReading = odometerText
                validationMessage = nil
                show(Self.readingRow)
                return
            }
            if case .lower = reading { correctsReading = true }
        case .ok:
            break
        }
        if let error = InspectionPlanner.validate(template: checklist, answers: answers, openDefectsByItem: existing) {
            validationMessage = error.localizedDescription
            if let missing = checklist.items.first(where: { !isComplete($0) }) { show(missing.id) }
            return
        }
        validationMessage = nil
        let plan = InspectionPlanner.plan(template: checklist, answers: answers, openDefectsByItem: existing,
                                          person: fleet.person, odometer: NumberParsing.int(odometerText))

        // Only send photos attached to defects (a passing item's photos are dropped).
        var usedPhotoIds = Set(plan.newDefects.flatMap { $0.defect.photos.keys })
        plan.defectUpdates.forEach { usedPhotoIds.formUnion($0.photoIds) }
        let usedPhotos = photos.filter { usedPhotoIds.contains($0.key) }

        do {
            try fleet.submit(plan, vehicle: vehicle, odometer: NumberParsing.int(odometerText), photos: usedPhotos,
                             repeatingItemIds: checklist.items.filter { $0.frequency != nil }.map(\.id),
                             skippedItemIds: skipped.map(\.id),
                             scheduledChecklistId: checklist.isScheduled ? checklist.id : nil,
                             correctsReading: correctsReading)
            submitted = true
            ChecklistDraftStore.shared.delete(draftKey)
        } catch {
            validationMessage = error.localizedDescription
            return
        }

        let offlineNote = connectivity.isOnline ? "" : "\n\nSaved on this phone. It will be sent automatically when you have signal."
        let photoNote = (usedPhotos.isEmpty ? "" : "\n\nPhotos will upload in the background.")
            + (skipped.isEmpty ? "" : "\n\nNot done yet (still due): \(skipped.map(\.title).joined(separator: ", ")).")
        if !plan.unsafeItems.isEmpty {
            outcome = Outcome(
                title: "⚠️ Do Not Drive This Vehicle",
                message: "Safety items failed: \(plan.unsafeItems.joined(separator: ", ")).\n\nThe vehicle is now marked UNSAFE TO DRIVE until a manager clears it.\(offlineNote)\(photoNote)")
        } else if plan.inspection.failedCount > 0 {
            let count = plan.inspection.failedCount
            outcome = Outcome(
                title: "Checklist Saved",
                message: "\(count) problem\(count == 1 ? "" : "s") reported to your manager.\(offlineNote)\(photoNote)")
        } else {
            // Only when there's nothing at all to act on.
            let joke = Jokes.isOn() && skipped.isEmpty && fleet.hasNoOpenDefects(on: vehicle) ? "\n\n\(Jokes.next())" : ""
            outcome = Outcome(title: "All Good", message: "Checklist saved.\(offlineNote)\(photoNote)\(joke)")
        }
    }
}

/// One checklist item: pass/fail (or still-a-problem/looks-fixed for an open
/// defect), an optional number reading, a description and photos.
private struct ItemCard: View {
    let item: ChecklistItem
    let lastDone: Date?
    let skips: Int
    let existingDefect: Defect?
    @Binding var answer: ItemAnswer
    @Binding var photos: [String: Data]
    let photosEnabled: Bool
    /// What's still missing, after Submit pointed at this item.
    let problem: String?
    /// False right after another item moved away (see `lastMoveAt`).
    let acceptsTap: () -> Bool
    let onFail: () -> Void

    private func scheduleText(_ frequency: ItemFrequency) -> String {
        guard let lastDone else { return "Not done on this truck yet" }
        let done = "Last done on this truck \(lastDone.formatted(date: .abbreviated, time: .omitted))"
        if let due = PeriodicSchedule.nextDue(frequency, lastDone: lastDone), due <= .now {
            return "\(done) · due since \(due.formatted(date: .abbreviated, time: .omitted))"
        }
        return done
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle.fill").labelStyle(.tight)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.red)
            }
            HStack(alignment: .firstTextBaseline) {
                Text(item.title).font(.headline)
                Spacer()
                if let frequency = item.frequency {
                    Text(frequency.label)
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .foregroundStyle(Color.secondary)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }
                if ScheduledChecklists.isSkippedTooOften(skips),
                   let frequency = item.frequency, PeriodicSchedule.isDue(frequency, lastDone: lastDone) {
                    Text("Overdue")
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .foregroundStyle(.black)
                        .background(Color.warningFill, in: Capsule())
                }
                if item.unsafeIfFailed {
                    Text("Safety")
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .foregroundStyle(Color.secondary)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }
            }

            if let frequency = item.frequency {
                VStack(alignment: .leading, spacing: 2) {
                    Text(scheduleText(frequency))
                        .foregroundStyle(Color.secondary)
                    if ScheduledChecklists.isSkippedTooOften(skips) && PeriodicSchedule.isDue(frequency, lastDone: lastDone) {
                        Text("Skipped on the last \(skips) checklists. Please do it today.")
                            .foregroundStyle(Color.warning)
                    } else {
                        Text(PeriodicSchedule.isDue(frequency, lastDone: lastDone)
                             ? "Optional. If you skip it, it stays due until someone does it."
                             : "Optional.")
                            .foregroundStyle(Color.secondary)
                    }
                }
                .font(.caption)
            }

            // Always in view, with no way to hide them: a hidden line gets forgotten.
            if !item.detailLines.isEmpty {
                ChecklistDetailLines(lines: item.detailLines)
                    .font(.subheadline)
                    .foregroundStyle(Color.secondary)
            }

            if let existingDefect {
                existingDefectBanner(existingDefect)
            }

            HStack(spacing: 10) {
                verdictButton(existingDefect == nil ? "Pass" : "Looks Fixed", symbol: "checkmark", verdict: .pass, color: .green)
                verdictButton(existingDefect == nil ? "Fail" : "Still a Problem", symbol: "xmark", verdict: .fail, color: .red)
            }
            .sensoryFeedback(trigger: answer.verdict) { _, new in verdictFeedback(new) }

            if item.requiresReading {
                HStack {
                    Text("Reading")
                    TextField("Enter number", text: $answer.reading)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                    if !item.readingLabel.isEmpty {
                        Text(item.readingLabel).foregroundStyle(Color.secondary)
                    }
                }
                .padding(10)
                .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 8))
            }

            failureDetails
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder
    private var failureDetails: some View {
        if existingDefect == nil, answer.verdict == .fail {
            if item.unsafeIfFailed {
                Label("This will mark the vehicle UNSAFE TO DRIVE.", systemImage: "exclamationmark.octagon.fill").labelStyle(.tight)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.red)
            } else {
                // Safety items are always "unsafe to drive"; the driver tags everything else.
                Picker(selection: Binding(
                    get: { answer.priority ?? .soon },
                    set: { answer.priority = $0 }
                )) {
                    ForEach(DefectPriority.allCases) { tag in
                        Text(tag.label()).tag(tag)
                    }
                } label: {
                    Label("Priority", systemImage: "flag")
                }
                .pickerStyle(.menu)
                if answer.priority == .unsafe {
                    Label("This will mark the vehicle UNSAFE TO DRIVE.", systemImage: "exclamationmark.octagon.fill").labelStyle(.tight)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.red)
                }
            }
            TextField(item.unsafeIfFailed || answer.priority == .unsafe ? "Describe the problem (required)" : "Describe the problem",
                      text: $answer.details, axis: .vertical)
                .lineLimit(2...5)
            if photosEnabled {
                PhotoAttachmentControls(photoIds: $answer.photoIds, photos: $photos)
            }
        } else if existingDefect != nil, answer.verdict == .pass {
            TextField("Why does it look fixed? (required)", text: $answer.note, axis: .vertical)
                .lineLimit(2...4)
            Text("A manager will confirm before the defect is closed.")
                .font(.caption)
                .foregroundStyle(Color.secondary)
        } else if existingDefect != nil, answer.verdict == .fail {
            TextField("Add a note (optional)", text: $answer.note, axis: .vertical)
                .lineLimit(1...4)
            if photosEnabled {
                PhotoAttachmentControls(photoIds: $answer.photoIds, photos: $photos)
            }
        }
    }

    private func existingDefectBanner(_ defect: Defect) -> some View {
        let color: Color = defect.unsafe ? .red : defect.isMinor ? .secondary : .warning
        return VStack(alignment: .leading, spacing: 4) {
            Label(defect.status == .reportedFixed ? "Defect reported fixed — awaiting manager" : "Open defect",
                  systemImage: "exclamationmark.triangle.fill").labelStyle(.tight)
                .font(.subheadline.weight(.semibold))
            if !defect.details.isEmpty {
                Text(defect.details).font(.subheadline)
            }
            Text("\(defect.reportedByName), \(defect.reportedAt.formatted(.relative(presentation: .named)))")
                .font(.caption)
                .foregroundStyle(Color.secondary)
        }
        .foregroundStyle(color)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(color.badgeFill, in: RoundedRectangle(cornerRadius: 8))
    }

    private func verdictFeedback(_ new: ItemVerdict?) -> SensoryFeedback? {
        switch new {
        case .pass: .selection
        case .fail: .warning
        case nil: nil
        }
    }

    /// Gray until it's chosen, so green and red on a checklist always mean an answer.
    private func verdictButton(_ title: String, symbol: String, verdict: ItemVerdict, color: Color) -> some View {
        let selected = answer.verdict == verdict
        return Button {
            guard answer.verdict != nil || acceptsTap() else { return }
            answer.verdict = verdict
            if verdict == .fail, existingDefect == nil {
                onFail()
            }
        } label: {
            Label(title, systemImage: symbol).labelStyle(.tight)
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .foregroundStyle(selected ? Color.white : .ink)
                .background(selected ? color : Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.borderless)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The smaller lines under a checklist item, like "Not cracked" under Mirrors.
struct ChecklistDetailLines: View {
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("•")
                        .accessibilityHidden(true)
                    Text(line)
                }
            }
        }
        .padding(.leading, 12)
    }
}
