import SwiftUI

/// Managers' list of checklist templates.
struct ChecklistTemplatesView: View {
    @Environment(FleetModel.self) private var fleet
    @State private var editing: ChecklistTemplate?
    @State private var creating = false
    @State private var creatingFromTemplate = false

    var body: some View {
        List {
            Section {
                ForEach(fleet.checklists) { checklist in
                    Button { editing = checklist } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(checklist.name).foregroundStyle(Color.primary)
                            Text(summary(checklist)).font(.caption).foregroundStyle(Color.secondary)
                        }
                    }
                }
            } footer: {
                Text("Drivers pick a checklist from a vehicle's page. Each item is pass/fail, and can also ask for a number reading. Scheduled checklists (monthly or every N days) are due on each truck on their schedule.")
            }
            Section {
                Button { creating = true } label: { Label("New Checklist", systemImage: "plus") }
                Button { creatingFromTemplate = true } label: { Label("New from Morning Template", systemImage: "doc.on.doc") }
            } footer: {
                Text("The template has the general daily checks (tires, brakes, lights, fluids…). Pick the vehicles it's for, then reorder or remove items to suit them.")
            }
        }
        .navigationTitle("Checklists")
        .sheet(item: $editing) { ChecklistEditorView(checklist: $0) }
        .sheet(isPresented: $creating) { ChecklistEditorView(checklist: nil) }
        .sheet(isPresented: $creatingFromTemplate) {
            ChecklistEditorView(checklist: nil, startingFrom: ChecklistDefaults.morningChecklist())
        }
    }

    private func summary(_ checklist: ChecklistTemplate) -> String {
        let vehicles = checklist.vehicleIds.isEmpty ? "All vehicles" : "\(checklist.vehicleIds.count) vehicle\(checklist.vehicleIds.count == 1 ? "" : "s")"
        let safety = checklist.items.filter(\.unsafeIfFailed).count
        let repeating = checklist.items.filter { $0.frequency != nil }.count
        let schedule = ScheduledChecklists.label(for: checklist).map { $0 + " · " } ?? ""
        return schedule + "\(checklist.items.count) items · \(safety) safety" + (repeating > 0 ? " · \(repeating) weekly" : "") + " · \(vehicles)"
    }
}

struct ChecklistEditorView: View {
    let original: ChecklistTemplate?

    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot = EditSnapshot()
    @State private var draft: ChecklistTemplate
    /// Items stay one line each until tapped, so a long checklist can be read and reordered.
    @State private var openItemId: String?
    @State private var confirmingDelete = false
    @State private var errorMessage: String?

    init(checklist: ChecklistTemplate?, startingFrom template: ChecklistTemplate? = nil) {
        original = checklist
        let draft = checklist ?? template ?? ChecklistTemplate(name: "", items: [.new()], vehicleIds: [])
        _draft = State(initialValue: draft)
        _openItemId = State(initialValue: draft.items.count == 1 && draft.items[0].title.isEmpty ? draft.items[0].id : nil)
    }

    private var isValid: Bool {
        !draft.name.trimmed.isEmpty && !draft.items.isEmpty && draft.items.allSatisfy { !$0.title.trimmed.isEmpty }
            && (draft.readingInterval.map { $0 > 0 } ?? true)
    }

    private var values: [AnyHashable] { [draft] }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Checklist name (e.g. Morning Checklist)", text: $draft.name)
                }

                scheduleSection

                Section {
                    ForEach(draft.items) { item in
                        VStack(alignment: .leading, spacing: 8) {
                            itemLine(item)
                            if openItemId == item.id {
                                ChecklistItemEditor(item: elementBinding($draft.items, item), showsRepeat: !draft.isScheduled)
                            }
                        }
                    }
                    .onDelete { draft.items.remove(atOffsets: $0) }
                    .onMove { draft.items.move(fromOffsets: $0, toOffset: $1) }
                    Button {
                        let item = ChecklistItem.new()
                        draft.items.append(item)
                        openItemId = item.id
                    } label: {
                        Label("Add Item", systemImage: "plus")
                    }
                    let common = ChecklistDefaults.commonItems(notIn: draft.items)
                    if !common.isEmpty {
                        Menu {
                            ForEach(common) { item in
                                Button(item.title) { draft.items.append(item) }
                            }
                        } label: {
                            Label("Add Common Item", systemImage: "text.badge.plus")
                        }
                    }
                } header: {
                    Text("Items")
                } footer: {
                    if draft.isScheduled {
                        Text("Every item is pass/fail. Turn on \"Record a number\" to also ask for a reading. Safety items mark the vehicle unsafe to drive when they fail.")
                    } else {
                        Text("Every item is pass/fail. Turn on \"Record a number\" to also ask for a reading. Safety items mark the vehicle unsafe to drive when they fail. Weekly items appear once each week (Monday to Sunday) until they're done; drivers can skip one, and after \(ScheduledChecklists.skipLimit) skips in a row it's marked Overdue and managers are alerted. For monthly or every-N-days work, make a separate checklist and set its Schedule.")
                    }
                }

                Section {
                    Toggle("Allow Quick Pass", isOn: Binding(
                        get: { draft.allowsQuickPass == true },
                        set: { draft.allowsQuickPass = $0 ? true : nil }
                    ))
                } footer: {
                    Text(draft.allowsQuickPass == true
                         ? "Drivers see a \"Pass Routine Items\" button that passes every routine item they haven't answered in one tap. Safety items, items that need a number and items with an open problem still need their own answer."
                         : "Off: drivers answer every item one by one. Turn on to give them a button that passes all routine items in one tap.")
                }

                Section {
                    Toggle("All Vehicles", isOn: Binding(
                        get: { draft.vehicleIds.isEmpty },
                        set: { all in draft.vehicleIds = all ? [] : fleet.sortedVehicles.compactMap(\.id) }
                    ))
                    if !draft.vehicleIds.isEmpty {
                        ForEach(fleet.sortedVehicles) { vehicle in
                            let id = vehicle.id ?? ""
                            let selected = draft.vehicleIds.contains(id)
                            Button {
                                if selected {
                                    draft.vehicleIds.removeAll { $0 == id }
                                    if draft.vehicleIds.isEmpty { draft.vehicleIds = [id] }
                                } else {
                                    draft.vehicleIds.append(id)
                                }
                            } label: {
                                HStack {
                                    Text(vehicle.displayName).foregroundStyle(Color.primary)
                                    Spacer()
                                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(selected ? Color.brand : .secondary)
                                }
                            }
                        }
                    }
                } header: {
                    Text("Used For")
                }

                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red)
                }

                Section {
                    Button {
                        printPDF(PrintDocument.checklist(draft).pdfData(), jobName: draft.name.isEmpty ? "Checklist" : draft.name)
                    } label: {
                        Label("Print Checklist", systemImage: "printer")
                    }
                    .disabled(draft.items.allSatisfy { $0.title.trimmed.isEmpty })
                } footer: {
                    Text("Each item prints in bold with its details as bullet points underneath. Items are never split across pages.")
                }

                if original != nil {
                    Section {
                        Button("Delete Checklist", role: .destructive) { confirmingDelete = true }
                    } footer: {
                        Text("Completed checklists stay in each vehicle's history.")
                    }
                }
            }
            .navigationTitle(original == nil ? "New Checklist" : "Edit Checklist")
            .navigationBarTitleDisplayMode(.inline)
            .protectsEdits(values, since: $snapshot)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    CancelEditButton(hasChanges: snapshot.differs(from: values)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).disabled(!isValid).tint(.brand) }
                ToolbarItem(placement: .bottomBar) { EditButton() }
            }
            .confirmationDialog("Delete this checklist?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    if let original { fleet.delete(original) }
                    dismiss()
                }
            }
        }
    }

    private func itemLine(_ item: ChecklistItem) -> some View {
        let isOpen = openItemId == item.id
        return Button {
            withAnimation(.snappy) { openItemId = isOpen ? nil : item.id }
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title.trimmed.isEmpty ? "New item" : item.title)
                        .foregroundStyle(item.title.trimmed.isEmpty ? Color.secondary : Color.primary)
                    let notes = itemNotes(item)
                    if !notes.isEmpty {
                        Text(notes)
                            .font(.caption)
                            .foregroundStyle(Color.secondary)
                    }
                    if !isOpen, !item.detailLines.isEmpty {
                        ChecklistDetailLines(lines: item.detailLines)
                            .font(.caption)
                            .foregroundStyle(Color.secondary)
                    }
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.secondary)
                    .rotationEffect(.degrees(isOpen ? 90 : 0))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityHint(isOpen ? "Closes the item" : "Opens the item to edit it")
    }

    /// "Safety item · Records PSI · Weekly"
    private func itemNotes(_ item: ChecklistItem) -> String {
        var notes: [String] = []
        if item.unsafeIfFailed { notes.append("Safety item") }
        if item.requiresReading { notes.append(item.readingLabel.trimmed.isEmpty ? "Records a number" : "Records \(item.readingLabel.trimmed)") }
        if !draft.isScheduled, let frequency = item.frequency { notes.append(frequency.label) }
        return notes.joined(separator: " · ")
    }

    @ViewBuilder
    private var scheduleSection: some View {
        Section {
            Picker("Schedule", selection: Binding(
                get: { draft.readingInterval != nil ? ScheduleChoice.reading : ScheduleChoice(draft.schedule) },
                set: { choice in
                    if choice == .reading {
                        draft.schedule = nil
                        draft.firstDue = nil
                        draft.readingInterval = draft.readingInterval ?? 250
                        return
                    }
                    draft.readingInterval = nil
                    draft.schedule = choice.frequency(days: draft.schedule?.days ?? 30, months: draft.schedule?.months ?? 1)
                    if draft.schedule != nil, draft.firstDue == nil {
                        draft.firstDue = Calendar.current.date(byAdding: .day, value: ScheduledChecklists.alertLeadDays, to: .now)
                    }
                }
            )) {
                ForEach(ScheduleChoice.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            if draft.schedule?.kind == .monthly {
                Stepper(draft.schedule?.monthCount == 1 ? "Every month" : "Every \(draft.schedule?.monthCount ?? 1) months",
                        value: Binding(get: { draft.schedule?.monthCount ?? 1 }, set: { draft.schedule = .everyMonths($0) }),
                        in: 1...24)
            }
            if draft.schedule?.kind == .days {
                Stepper("Every \(draft.schedule?.days ?? 30) days",
                        value: Binding(get: { draft.schedule?.days ?? 30 }, set: { draft.schedule = .every($0) }),
                        in: 1...730)
            }
            if draft.readingInterval != nil {
                TextField("Every … (e.g. 250 hours or 5,000 miles)", text: Binding(
                    get: { draft.readingInterval.flatMap { $0 > 0 ? String($0) : nil } ?? "" },
                    set: { draft.readingInterval = NumberParsing.int($0) ?? 0 }
                ))
                .keyboardType(.numberPad)
            }
            if draft.schedule != nil {
                DatePicker("First due", selection: Binding(
                    get: { draft.firstDue ?? .now },
                    set: { draft.firstDue = $0 }
                ), displayedComponents: .date)
            }
        } header: {
            Text("Schedule")
        } footer: {
            if let interval = draft.readingInterval {
                Text("Each vehicle needs this checklist every \(interval.formatted()) of its own reading (hours, miles or kilometres, whichever that vehicle uses), counted from the reading when it was last done there. A vehicle that has never done it is due at the next multiple of \(interval.formatted()). Managers are alerted \(ScheduledChecklists.alertMargin(interval: max(interval, 1), unit: .hours).formatted()) hours before it's due, or \(ScheduledChecklists.alertMargin(interval: max(interval, 1), unit: .miles).formatted()) miles or kilometres before, and can plan a day; once the reading passes it, drivers see it marked Overdue. Choose vehicles that use the same unit under Used For.")
            } else if let schedule = draft.schedule {
                Text("Each truck needs this checklist \(schedule.kind == .monthly ? (schedule.monthCount == 1 ? "every month" : "every \(schedule.monthCount) months") : "every \(schedule.days ?? 1) days"), counted from when it was last done on that truck. Trucks that haven't done it yet are due on the first due date. Managers are alerted \(ScheduledChecklists.alertLeadDays) days before it's due and can plan a day for it. If it isn't done by the due date, drivers see it marked Overdue.")
            } else {
                Text("Drivers can do this checklist any time, such as every morning.")
            }
        }
    }

    private func save() {
        var checklist = draft
        checklist.name = checklist.name.trimmed
        if checklist.schedule == nil { checklist.firstDue = nil }
        checklist.items = checklist.items.map { item in
            var item = item
            if checklist.isScheduled { item.frequency = nil }
            item.title = item.title.trimmed
            item.readingLabel = item.requiresReading ? item.readingLabel.trimmed : ""
            item.details = item.detailLines.isEmpty ? nil : item.detailLines
            return item
        }
        do {
            try fleet.save(checklist)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct ChecklistItemEditor: View {
    @Binding var item: ChecklistItem
    var showsRepeat = true

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("Item (e.g. Brake lights)", text: $item.title)
                .font(.body.weight(.medium))
            ForEach(Array((item.details ?? []).enumerated()), id: \.offset) { index, _ in
                HStack(spacing: 6) {
                    Text("•").foregroundStyle(Color.secondary)
                    TextField("What to check (e.g. Not cracked)", text: Binding(
                        get: { (item.details ?? []).indices.contains(index) ? item.details![index] : "" },
                        set: { value in
                            guard var details = item.details, details.indices.contains(index) else { return }
                            details[index] = value
                            item.details = details
                        }))
                        .font(.subheadline)
                    Button {
                        guard var details = item.details, details.indices.contains(index) else { return }
                        details.remove(at: index)
                        item.details = details.isEmpty ? nil : details
                    } label: {
                        Image(systemName: "minus.circle.fill").foregroundStyle(.red)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Remove detail")
                }
                .padding(.leading, 12)
            }
            Button {
                item.details = (item.details ?? []) + [""]
            } label: {
                Label("Add Detail", systemImage: "plus")
                    .font(.subheadline)
            }
            .buttonStyle(.borderless)
            Toggle("Record a number", isOn: $item.requiresReading)
                .font(.subheadline)
            if item.requiresReading {
                TextField("Unit (e.g. PSI, mi, %)", text: $item.readingLabel)
                    .font(.subheadline)
                    .textInputAutocapitalization(.never)
            }
            if showsRepeat {
                Picker("Repeat", selection: Binding(
                    get: { RepeatChoice(item.frequency) },
                    set: { item.frequency = $0.frequency(days: item.frequency?.days ?? 14) }
                )) {
                    ForEach(RepeatChoice.options(current: item.frequency), id: \.self) { Text($0.label).tag($0) }
                }
                .font(.subheadline)
                if let kind = item.frequency?.kind, kind != .weekly {
                    Text("Monthly and every-N-days items now belong in a scheduled checklist. This item still works as before.")
                        .font(.caption)
                        .foregroundStyle(Color.secondary)
                }
            }
            if showsRepeat, item.frequency?.kind == .days {
                Stepper("Every \(item.frequency?.days ?? 14) days",
                        value: Binding(get: { item.frequency?.days ?? 14 },
                                       set: { item.frequency = .every($0) }),
                        in: 1...365)
                    .font(.subheadline)
            }
            Toggle(isOn: $item.unsafeIfFailed) {
                Label("Unsafe to drive if failed", systemImage: "exclamationmark.octagon")
                    .foregroundStyle(Color.primary)
            }
            .font(.subheadline)
        }
        .padding(.vertical, 4)
    }
}

/// The Repeat options shown in the checklist editor.
private enum RepeatChoice: CaseIterable {
    case everyTime, weekly, monthly, days

    /// New items repeat every checklist or weekly. Older monthly / every-N-days items keep their option.
    static func options(current: ItemFrequency?) -> [RepeatChoice] {
        let choice = RepeatChoice(current)
        return [.everyTime, .weekly] + ([.monthly, .days].contains(choice) ? [choice] : [])
    }

    init(_ frequency: ItemFrequency?) {
        switch frequency?.kind {
        case nil: self = .everyTime
        case .weekly: self = .weekly
        case .monthly: self = .monthly
        case .days: self = .days
        }
    }

    var label: String {
        switch self {
        case .everyTime: "Every checklist"
        case .weekly: "Weekly"
        case .monthly: "Monthly"
        case .days: "Every … days"
        }
    }

    func frequency(days: Int) -> ItemFrequency? {
        switch self {
        case .everyTime: nil
        case .weekly: .weekly
        case .monthly: .monthly
        case .days: .every(days)
        }
    }
}

/// The Schedule options for a whole checklist.
private enum ScheduleChoice: CaseIterable {
    case anyTime, monthly, days, reading

    init(_ schedule: ItemFrequency?) {
        switch schedule?.kind {
        case nil: self = .anyTime
        case .monthly: self = .monthly
        case .days, .weekly: self = .days
        }
    }

    var label: String {
        switch self {
        case .anyTime: "Any time (e.g. every morning)"
        case .monthly: "Every … months"
        case .days: "Every … days"
        case .reading: "Every … hours / miles"
        }
    }

    func frequency(days: Int, months: Int) -> ItemFrequency? {
        switch self {
        case .anyTime, .reading: nil
        case .monthly: .everyMonths(months)
        case .days: .every(days)
        }
    }
}
