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

                Section("Vehicle") {
                    TextField("Unit number or nickname (e.g. Truck 12)", text: $draft.name)
                    TextField("Make (e.g. Ford)", text: $draft.make)
                        .textInputAutocapitalization(.words)
                    TextField("Model (e.g. Transit 250)", text: $draft.model)
                        .textInputAutocapitalization(.words)
                    Picker("Year", selection: $draft.year) {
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
                    TextField("VIN", text: $draft.vin)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                }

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
                        Text("Fluids, tires and pressures can be filled in from the vehicle's Specs page after saving.")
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
        vehicle.licensePlate = vehicle.licensePlate.trimmed.uppercased()
        vehicle.odometer = NumberParsing.int(odometerText) ?? original?.odometer ?? 0
        vehicle.serviceContact = ServiceContact.cleaned(name: shopName, phone: shopPhone, website: shopWebsite, address: shopAddress)
        if let original {
            fleet.update(vehicle, from: original)
            dismiss()
            return
        }
        do {
            try fleet.add(vehicle)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
