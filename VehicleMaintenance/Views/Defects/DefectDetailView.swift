import SwiftUI

struct DefectDetailView: View {
    let owner: DefectOwner
    let defectId: String

    @Environment(FleetModel.self) private var fleet
    @State private var document: LiveDocument<Defect>?
    @State private var action: DefectEventType?
    @State private var note = ""
    @State private var newPhotoIds: [String] = []
    @State private var newPhotos: [String: Data] = [:]
    @State private var errorMessage: String?
    @State private var workingSheet = false
    @State private var workingNote = ""
    @State private var editingWorkingNote = false

    var body: some View {
        Group {
            if let defect = document?.value {
                content(defect)
            } else if document?.exists == false {
                ContentUnavailableView("Defect Not Found", systemImage: "questionmark.circle",
                                       description: Text("It may have been deleted."))
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Defect")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if document == nil {
                document = LiveDocument(owner.defects(fleetId: fleet.fleetId).document(defectId))
            }
        }
    }

    private func content(_ defect: Defect) -> some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(defect.title).font(.title3.bold())
                        Spacer()
                        DefectStatusBadge(defect: defect)
                    }
                    Text(fleet.context(for: owner)).foregroundStyle(Color.secondary)
                    if defect.unsafe && defect.isOpen {
                        Label(isEquipment ? "Do not use" : "Unsafe to drive", systemImage: "exclamationmark.octagon.fill").labelStyle(.tight)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(.red)
                    }
                    if !defect.details.isEmpty {
                        Text(defect.details)
                    }
                    if defect.isOpen, let progress = defect.inProgress {
                        VStack(alignment: .leading, spacing: 2) {
                            InProgressLabel(progress: progress)
                            Text("\(progress.byName), \(progress.since.formatted(date: .abbreviated, time: .shortened))")
                                .font(.caption).foregroundStyle(Color.secondary)
                            if fleet.can(.closeProblems) {
                                Button("Edit Note") { editWorkingNote(defect) }
                                    .font(.caption.weight(.semibold))
                                    .buttonStyle(.borderless)
                            }
                        }
                    }
                }
                .padding(.vertical, 4)

                LabeledContent("Reported by", value: defect.reportedByName)
                LabeledContent("Reported", value: defect.reportedAt.formatted(date: .abbreviated, time: .shortened))
                if let received = defect.receivedAt, received.timeIntervalSince(defect.reportedAt) > 10 * 60 {
                    LabeledContent("Reached server", value: received.formatted(date: .abbreviated, time: .shortened))
                    Text("Reported offline and uploaded later.")
                        .font(.caption).foregroundStyle(Color.secondary)
                }
                if document?.hasPendingWrites == true {
                    Label("Changes waiting to sync", systemImage: "arrow.triangle.2.circlepath").labelStyle(.tight)
                        .font(.caption).foregroundStyle(.blue)
                }
            }

            photosSection(defect)
            if fleet.canContribute { actionsSection(defect) }

            Section("History") {
                ForEach(Array(defect.history.enumerated().reversed()), id: \.offset) { _, event in
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: event.type.symbolName)
                            .foregroundStyle(Color.secondary)
                            .frame(width: 24)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(event.type.label).font(.subheadline.weight(.semibold))
                            Text("\(event.byName) · \(event.at.formatted(date: .abbreviated, time: .shortened))")
                                .font(.caption).foregroundStyle(Color.secondary)
                            if let note = event.note {
                                Text(note).font(.subheadline)
                            }
                        }
                    }
                }
            }
        }
        .sheet(item: Binding(
            get: { action.map { ActionBox(type: $0) } },
            set: { action = $0?.type }
        )) { box in
            noteSheet(for: box.type, defect: defect)
        }
        .sheet(isPresented: $workingSheet) {
            NavigationStack {
                Form {
                    Section {
                        // Return adds a new line; the Submit button below saves.
                        TextField("Note (optional), e.g. Parts ordered, back Thursday", text: $workingNote, axis: .vertical)
                            .lineLimit(3...8)
                    } footer: {
                        Text("Everyone who can see this truck sees that it's being worked on, until it's closed.")
                    }
                    Section {
                        Button {
                            do {
                                if editingWorkingNote {
                                    fleet.setInProgressNote(workingNote, on: defect, owner: owner)
                                } else {
                                    try fleet.setInProgress(true, note: workingNote, on: defect, owner: owner)
                                }
                                errorMessage = nil
                            } catch {
                                errorMessage = error.localizedDescription
                            }
                            workingSheet = false
                            workingNote = ""
                        } label: {
                            Text("Submit").fontWeight(.semibold).frame(maxWidth: .infinity)
                        }
                    }
                }
                .navigationTitle(editingWorkingNote ? "Edit Note" : "Being Worked On")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { workingSheet = false; workingNote = "" }
                    }
                }
            }
            .presentationDetents([.medium, .large])
        }
    }

    private func editWorkingNote(_ defect: Defect) {
        editingWorkingNote = true
        workingNote = defect.inProgress?.note ?? ""
        workingSheet = true
    }

    private var isEquipment: Bool {
        if case .equipment = owner { return true }
        return false
    }

    private struct ActionBox: Identifiable {
        let type: DefectEventType
        var id: String { type.rawValue }
    }

    @ViewBuilder
    private func photosSection(_ defect: Defect) -> some View {
        let photos = defect.sortedPhotos
        let canAdd = fleet.photosEnabled && fleet.canContribute
        if !photos.isEmpty || canAdd {
            Section {
                if !photos.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(photos, id: \.id) { entry in
                                DefectPhotoView(photoId: entry.id, photo: entry.photo)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
                if canAdd {
                    PhotoAttachmentControls(photoIds: $newPhotoIds, photos: $newPhotos)
                    if !newPhotoIds.isEmpty {
                        Button("Add \(newPhotoIds.count) Photo\(newPhotoIds.count == 1 ? "" : "s")") {
                            do {
                                try fleet.addPhotos(newPhotos, to: defect, owner: owner)
                                newPhotoIds = []
                                newPhotos = [:]
                            } catch {
                                errorMessage = error.localizedDescription
                            }
                        }
                    }
                }
            } header: {
                Text("Photos")
            } footer: {
                if defect.stalePhotoCount() > 0 {
                    Text("Some photos were taken over a day ago and never uploaded. Ask the person who took them to open the app with a connection.")
                }
            }
        }
    }

    @ViewBuilder
    private func actionsSection(_ defect: Defect) -> some View {
        Section {
            if defect.isOpen {
                Button { action = .confirmed } label: {
                    Label("Still a Problem", systemImage: "exclamationmark.2")
                }
                if defect.status == .open {
                    Button { action = .reportedFixed } label: {
                        Label("Looks Fixed", systemImage: "hand.thumbsup")
                    }
                }
                if fleet.can(.closeProblems) {
                    Button { action = .repaired } label: {
                        Label("Mark Repaired", systemImage: "checkmark.seal.fill")
                    }
                    .tint(.green)
                    Button { action = .notDefect } label: {
                        Label("Not a Defect", systemImage: "xmark.seal")
                    }
                    // Managers can change the tag either way (e.g. something flagged unsafe by
                    // mistake, or a problem that turns out to be dangerous).
                    Picker(selection: Binding(
                        get: { defect.tag ?? .soon },
                        set: { fleet.setPriority($0, on: defect, owner: owner) }
                    )) {
                        ForEach(DefectPriority.allCases) { tag in
                            Label(tag.label(equipment: isEquipment), systemImage: tag.symbolName).tag(tag)
                        }
                    } label: {
                        Label("Priority", systemImage: "flag")
                    }
                    if defect.inProgress == nil {
                        Button { editingWorkingNote = false; workingNote = ""; workingSheet = true } label: {
                            Label("Mark Being Worked On", systemImage: "hammer")
                        }
                    } else {
                        Button { editWorkingNote(defect) } label: {
                            Label("Edit Being Worked On Note", systemImage: "pencil")
                        }
                        Button {
                            try? fleet.setInProgress(false, note: "", on: defect, owner: owner)
                        } label: {
                            Label("No Longer Being Worked On", systemImage: "hammer")
                        }
                    }
                }
            } else if fleet.can(.closeProblems) {
                Button { action = .reopened } label: {
                    Label("Reopen", systemImage: "arrow.uturn.backward")
                }
            }
            if let errorMessage {
                Text(errorMessage).foregroundStyle(.red)
            }
        } footer: {
            if defect.isOpen && !fleet.can(.closeProblems) {
                Text("A manager or mechanic closes a defect once it's repaired.")
            }
        }
    }

    private func noteSheet(for type: DefectEventType, defect: Defect) -> some View {
        let noteRequired = type == .reportedFixed || type == .notDefect
        return NavigationStack {
            Form {
                Section {
                    TextField(noteRequired ? "Note (required)" : "Note (optional)", text: $note, axis: .vertical)
                        .lineLimit(3...6)
                } footer: {
                    switch type {
                    case .reportedFixed: Text("A manager or mechanic will review and close it.")
                    case .repaired: Text("Closes the defect. Records are kept for 5 years.")
                    case .notDefect: Text("Closes the defect without a repair.")
                    default: EmptyView()
                    }
                }
            }
            .navigationTitle(type.label)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { action = nil; note = "" }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { perform(type, on: defect) }
                        .disabled(noteRequired && note.trimmed.isEmpty)
                        .tint(.brand)
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func perform(_ type: DefectEventType, on defect: Defect) {
        do {
            switch type {
            case .repaired: try fleet.close(defect, owner: owner, resolution: .repaired, note: note)
            case .notDefect: try fleet.close(defect, owner: owner, resolution: .notDefect, note: note)
            case .reopened: try fleet.reopen(defect, owner: owner, note: note)
            default: try fleet.addEvent(type, note: note, to: defect, owner: owner)
            }
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
        action = nil
        note = ""
    }
}

/// Report a problem on a truck (outside a checklist) or on a chainsaw or rope.
struct ReportDefectView: View {
    /// Nil for the home screen's Quick Defect button: describe the problem first, then pick the truck.
    let owner: DefectOwner?
    /// Whether this person may mark it unsafe / do not use.
    var allowUnsafe = true
    var unsafeLabel = "Unsafe to drive"

    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var pickedVehicleId = ""
    @State private var title = ""
    @State private var details = ""
    @State private var priority: DefectPriority = .soon
    @State private var photoIds: [String] = []
    @State private var photos: [String: Data] = [:]
    @State private var errorMessage: String?

    /// Never guesses between trucks: only a fleet with a single truck has it filled in.
    private var quickVehicleId: String {
        let ids = fleet.sortedVehicles.compactMap(\.id)
        if ids.count == 1 { return ids[0] }
        return ids.contains(pickedVehicleId) ? pickedVehicleId : ""
    }

    private var hasChanges: Bool { !title.trimmed.isEmpty || !details.trimmed.isEmpty || !photoIds.isEmpty }

    private var reportOwner: DefectOwner? {
        owner ?? (quickVehicleId.isEmpty ? nil : .vehicle(quickVehicleId))
    }

    private var placeholder: String {
        switch owner {
        case nil, .vehicle: return "What's wrong? (e.g. Cracked windshield)"
        case .equipment(let id):
            return fleet.equipment(id)?.type == .rope
                ? "What's wrong? (e.g. Glazed section near the eye)"
                : "What's wrong? (e.g. Chain brake sticks)"
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let owner {
                        LabeledContent("For", value: fleet.context(for: owner))
                    }
                    TextField(placeholder, text: $title)
                    TextField("Details", text: $details, axis: .vertical)
                        .lineLimit(3...6)
                    if owner == nil {
                        Picker("Truck", selection: Binding(get: { quickVehicleId }, set: { pickedVehicleId = $0 })) {
                            if quickVehicleId.isEmpty {
                                Text("Choose a truck").tag("")
                            }
                            ForEach(fleet.sortedVehicles) { vehicle in
                                Text(vehicle.displayName).tag(vehicle.id ?? "")
                            }
                        }
                        .pickerStyle(.menu)
                    }
                } footer: {
                    if owner == nil, reportOwner == nil, !title.trimmed.isEmpty {
                        Text("Choose a truck to report this.")
                    }
                }
                Section {
                    Picker(selection: $priority) {
                        ForEach(DefectPriority.allCases.filter { allowUnsafe || $0 != .unsafe }) { tag in
                            Label {
                                Text(tag.label(equipment: unsafeLabel != "Unsafe to drive"))
                            } icon: {
                                Image(systemName: tag.symbolName).foregroundStyle(DefectPriority.color(tag))
                            }
                                .tag(tag)
                        }
                    } label: {
                        Label("Priority", systemImage: "flag")
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } header: {
                    Text("How urgent is it?")
                } footer: {
                    if priority == .unsafe {
                        Text("Everyone will see a red \"\(unsafeLabel)\" warning until a manager clears it.")
                            .foregroundStyle(.red)
                    } else if !allowUnsafe {
                        Text("Only a manager can mark a rope \"\(unsafeLabel)\".")
                    }
                }
                if fleet.photosEnabled {
                    Section {
                        PhotoAttachmentControls(photoIds: $photoIds, photos: $photos)
                    } header: {
                        Text("Photos (optional)")
                    } footer: {
                        Text("The problem is reported right away. Photos upload when there's signal.")
                    }
                }
                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red)
                }
            }
            .tint(Color.ink)
            .listItemTint(Color.secondary)
            .navigationTitle(owner == nil ? "Quick Defect" : "Report a Problem")
            .navigationBarTitleDisplayMode(.inline)
            // A swipe down mustn't throw away what's been typed.
            .interactiveDismissDisabled(hasChanges)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelEditButton(hasChanges: hasChanges) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Report") {
                        guard let reportOwner else { return }
                        do {
                            try fleet.reportDefect(owner: reportOwner, title: title, details: details,
                                                   priority: allowUnsafe || priority != .unsafe ? priority : .immediately,
                                                   photos: photos.filter { photoIds.contains($0.key) })
                            if owner == nil {
                                NoticeCenter.shared.show("Reported on \(fleet.context(for: reportOwner)): \(title.trimmed)")
                            } else {
                                NoticeCenter.shared.show("\(fleet.isManager ? "Reported" : "Reported to your manager"): \(title.trimmed)")
                            }
                            dismiss()
                        } catch {
                            errorMessage = error.localizedDescription
                        }
                    }
                    .disabled(title.trimmed.isEmpty || reportOwner == nil)
                        .tint(.brand)
                }
            }
        }
    }
}
