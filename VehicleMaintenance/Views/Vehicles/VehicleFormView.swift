import PhotosUI
import SwiftUI

struct VehicleFormView: View {
    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    private var unit: DistanceUnit { DistanceUnit.resolved(draft.readingUnit) }

    /// `nil` when adding a new vehicle.
    let original: Vehicle?

    @State private var snapshot = EditSnapshot()
    @State private var draft: Vehicle
    @State private var odometerText: String
    @State private var photoItem: PhotosPickerItem?
    @State private var showingCamera = false
    @State private var showingLibrary = false
    @State private var readingQuestion: String?
    @State private var errorMessage: String?
    @State private var showingVINScanner = false
    /// What the VIN database said about the VIN in the form.
    @State private var vinDetails: VINDetails?
    @State private var vinFill = VINFormFill()
    @State private var vinProblem: String?
    @State private var vinBeingLookedUp: String?
    @State private var vinTask: Task<Void, Never>?
    @State private var yearWasPicked = false
    @State private var setupSpecs: [SetupSpec: String]
    private let originalSetupSpecs: [SetupSpec: String]
    @State private var shopName: String
    @State private var shopPhone: String
    @State private var shopWebsite: String
    @State private var shopAddress: String

    private static let years: [Int] = {
        let current = Calendar.current.component(.year, from: .now)
        return Array((1950...(current + 1)).reversed())
    }()

    init(vehicle: Vehicle? = nil) {
        original = vehicle
        _draft = State(initialValue: vehicle ?? .new())
        originalSetupSpecs = SetupSpec.values(in: vehicle?.specSections ?? [])
        _setupSpecs = State(initialValue: originalSetupSpecs)
        _odometerText = State(initialValue: vehicle.map { String($0.odometer) } ?? "")
        let contact = vehicle?.serviceContact
        _shopName = State(initialValue: contact?.name ?? "")
        _shopPhone = State(initialValue: contact?.phone ?? "")
        _shopWebsite = State(initialValue: contact?.website ?? "")
        _shopAddress = State(initialValue: contact?.address ?? "")
    }

    private var isValid: Bool { !draft.make.trimmed.isEmpty || !draft.name.trimmed.isEmpty }

    private var values: [AnyHashable] { [draft, odometerText, setupSpecs, shopName, shopPhone, shopWebsite, shopAddress] }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 16) {
                        VehicleThumbnail(data: draft.photo, size: 72)
                        VStack(alignment: .leading, spacing: 10) {
                            Menu {
                                if CameraPicker.isAvailable {
                                    Button { showingCamera = true } label: {
                                        Label("Take Photo", systemImage: "camera")
                                    }
                                }
                                Button { showingLibrary = true } label: {
                                    Label("Choose from Library", systemImage: "photo.on.rectangle")
                                }
                            } label: {
                                Text(draft.photo == nil ? "Add Photo" : "Change Photo")
                            }
                            if draft.photo != nil {
                                Button("Remove Photo", role: .destructive) {
                                    draft.photo = nil
                                    photoItem = nil
                                }
                            }
                        }
                        .buttonStyle(.borderless)
                    }
                }

                vinSection

                Section("Vehicle") {
                    TextField("Unit number or nickname (e.g. Truck 12)", text: $draft.name)
                    TextField("Make (e.g. Ford)", text: $draft.make)
                        .textInputAutocapitalization(.words)
                    TextField("Model (e.g. Transit 250)", text: $draft.model)
                        .textInputAutocapitalization(.words)
                    Picker("Year", selection: Binding(
                        get: { draft.year },
                        set: { draft.year = $0; yearWasPicked = true }
                    )) {
                        ForEach(Self.years, id: \.self) { Text(String($0)).tag($0) }
                    }
                }

                Section("Details") {
                    HStack {
                        TextField("Current \(unit.readingName.lowercased())", text: $odometerText)
                            .keyboardType(.numberPad)
                        Text(unit.abbreviation).foregroundStyle(Color.secondary)
                    }
                    Picker("Reading", selection: Binding(
                        get: { DistanceUnit.resolved(draft.readingUnit) },
                        set: { draft.readingUnit = $0.rawValue }
                    )) {
                        ForEach(DistanceUnit.allCases) { Text($0.displayName).tag($0) }
                    }
                    TextField("License plate", text: $draft.licensePlate)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                }

                TireAndOilSection(values: $setupSpecs)

                Section {
                    TextField("Name (e.g. Main Street Ford)", text: $shopName)
                        .textContentType(.organizationName)
                    TextField("Phone", text: $shopPhone)
                        .keyboardType(.phonePad)
                        .textContentType(.telephoneNumber)
                    TextField("Website", text: $shopWebsite)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Address", text: $shopAddress, axis: .vertical)
                        .textContentType(.fullStreetAddress)
                        .lineLimit(1...3)
                } header: {
                    Text("Service Shop or Dealer")
                } footer: {
                    Text("Who services this truck. Fill in whatever you have; everyone who can see the truck can call or look it up.")
                }

                if original == nil {
                    Section {
                        Text("Other fluids, filters and torque can be filled in from the vehicle's Specs page after saving.")
                            .font(.footnote)
                            .foregroundStyle(Color.secondary)
                    }
                }

                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red)
                }
            }
            .dismissesKeyboardOnScroll()
            .navigationTitle(original == nil ? "New Vehicle" : "Edit Vehicle")
            .navigationBarTitleDisplayMode(.inline)
            .protectsEdits(values, since: $snapshot)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    CancelEditButton(hasChanges: snapshot.differs(from: values)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { save() }.disabled(!isValid)
                        .tint(.brand)
                }
            }
            .checksReading($readingQuestion) { save(readingConfirmed: true) }
            .fullScreenCover(isPresented: $showingCamera) {
                CameraPicker { image in
                    if let data = image.jpegData(compressionQuality: 1) {
                        draft.photo = ImageProcessing.downscaledJPEG(data, maxDimension: 600, quality: 0.6)
                    }
                }
                .ignoresSafeArea()
            }
            .fullScreenCover(isPresented: $showingVINScanner) {
                VINScannerView { vin in
                    draft.vin = vin
                    lookUpVIN()
                }
            }
            .onChange(of: draft.vin) { _, text in vinChanged(to: VIN.normalized(text)) }
            .onDisappear { vinTask?.cancel() }
            .photosPicker(isPresented: $showingLibrary, selection: $photoItem, matching: .images)
            .onChange(of: photoItem) { _, item in
                guard let item else { return }
                Task {
                    if let data = try? await item.loadTransferable(type: Data.self) {
                        // Small enough to store with the vehicle record (works offline, no extra storage).
                        draft.photo = ImageProcessing.downscaledJPEG(data, maxDimension: 600, quality: 0.6)
                    }
                }
            }
        }
    }

    // MARK: VIN

    private var vinSection: some View {
        Section {
            if VINScannerView.isSupported {
                Button { showingVINScanner = true } label: {
                    Label("Scan VIN", systemImage: "barcode.viewfinder")
                }
            }
            TextField("VIN", text: $draft.vin)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            let vin = VIN.normalized(draft.vin)
            if vinBeingLookedUp != nil {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Looking up the VIN…").foregroundStyle(Color.secondary)
                }
            } else if let vinDetails {
                VStack(alignment: .leading, spacing: 4) {
                    Label(vinDetails.title, systemImage: "checkmark.circle.fill").labelStyle(.tight)
                        .font(.headline)
                        .foregroundStyle(.green)
                    ForEach(vinDetails.specs, id: \.label) { spec in
                        LabeledContent(spec.label, value: spec.value).font(.footnote)
                    }
                }
            } else if VIN.isWellFormed(vin) {
                Button("Fill In Details from VIN", action: lookUpVIN)
            }
            if VIN.isWellFormed(vin), !VIN.hasValidCheckDigit(vin) {
                Text("This VIN may have a typo: its check digit doesn't match. Compare it with the one on the vehicle.")
                    .font(.footnote)
                    .foregroundStyle(Color.warning)
            }
            if let vinProblem {
                Text(vinProblem).font(.footnote).foregroundStyle(.red)
            }
        } header: {
            Text("VIN")
        } footer: {
            Text(vinDetails == nil
                 ? "Fills in the year, make, model, engine and more. The VIN is looked up in the US government's free vehicle database (NHTSA)."
                 : "These are added to the vehicle's Specs page when you save. Anything already filled in stays as it is.")
        }
    }

    private func vinChanged(to vin: String) {
        guard vin != vinDetails?.vin, vin != vinBeingLookedUp else { return }
        clearVINDetails()
        if VIN.hasValidCheckDigit(vin) { lookUpVIN() }
    }

    /// Takes out what the previous VIN filled in, so a corrected VIN starts fresh.
    private func clearVINDetails() {
        vinTask?.cancel()
        vinBeingLookedUp = nil
        vinProblem = nil
        vinDetails = nil
        vinFill.undo(in: &draft, defaultYear: Vehicle.new().year)
        vinFill = VINFormFill()
    }

    private func lookUpVIN() {
        let vin = VIN.normalized(draft.vin)
        guard VIN.isWellFormed(vin), vin != vinBeingLookedUp, vin != vinDetails?.vin else { return }
        clearVINDetails()
        vinBeingLookedUp = vin
        vinTask = Task {
            do {
                let details = try await VINLookup.details(for: vin)
                guard !Task.isCancelled else { return }
                vinDetails = details
                vinFill = VINFormFill.apply(details, to: &draft, yearIsDefault: original == nil && !yearWasPicked)
            } catch {
                guard !Task.isCancelled else { return }
                vinProblem = error.localizedDescription
            }
            vinBeingLookedUp = nil
        }
    }

    /// The truck's specs with what the form and the VIN add.
    private func specs(from sections: [SpecSection], details: VINDetails?) -> [SpecSection] {
        let entered = SetupSpec.applying(setupSpecs, changedFrom: originalSetupSpecs, to: sections)
        return details?.filling(entered) ?? entered
    }

    private func save(readingConfirmed: Bool = false) {
        if let original, !readingConfirmed, odometerText != String(original.odometer) {
            let check = InspectionPlanner.checkReading(odometerText, current: original.odometer, unit: unit,
                                                       lastReadingAt: original.odometerUpdatedAt)
            if let question = InspectionPlanner.readingQuestion(odometerText, check: check, unit: unit) {
                readingQuestion = question
                return
            }
        }
        var vehicle = draft
        vehicle.name = vehicle.name.trimmed
        vehicle.make = vehicle.make.trimmed
        vehicle.model = vehicle.model.trimmed
        vehicle.vin = vehicle.vin.trimmed.uppercased()
        let details = vinDetails?.vin == VIN.normalized(vehicle.vin) ? vinDetails : nil
        vehicle.licensePlate = vehicle.licensePlate.trimmed.uppercased()
        vehicle.odometer = NumberParsing.int(odometerText) ?? original?.odometer ?? 0
        vehicle.serviceContact = ServiceContact.cleaned(name: shopName, phone: shopPhone, website: shopWebsite, address: shopAddress)
        if let original {
            fleet.update(vehicle, from: original)
            // Start from the latest specs, in case someone changed them while this was open.
            let current = fleet.vehicle(original.id)?.specSections ?? original.specSections
            let updated = specs(from: current, details: details)
            if let id = original.id, updated != current {
                do {
                    try fleet.updateSpecs(of: id, to: updated)
                } catch {
                    errorMessage = error.localizedDescription
                    return
                }
            }
            dismiss()
            return
        }
        vehicle.specSections = specs(from: vehicle.specSections, details: details)
        do {
            try fleet.add(vehicle)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
