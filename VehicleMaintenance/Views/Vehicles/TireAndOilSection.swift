import PhotosUI
import SwiftUI

/// Tire and oil details on the vehicle form: read off the door sticker, or typed.
struct TireAndOilSection: View {
    @Binding var values: [SetupSpec: String]

    @State private var showingCamera = false
    @State private var showingLibrary = false
    @State private var photoItem: PhotosPickerItem?
    @State private var isReading = false
    @State private var message: String?
    @State private var foundSomething = false

    var body: some View {
        Section {
            Menu {
                if CameraPicker.isAvailable {
                    Button { showingCamera = true } label: { Label("Take Photo", systemImage: "camera") }
                }
                Button { showingLibrary = true } label: { Label("Choose from Library", systemImage: "photo.on.rectangle") }
            } label: {
                Label("Scan Door Sticker", systemImage: "text.viewfinder")
            }
            .disabled(isReading)
            .fullScreenCover(isPresented: $showingCamera) {
                CameraPicker { image in read { image } }
                    .ignoresSafeArea()
            }
            .photosPicker(isPresented: $showingLibrary, selection: $photoItem, matching: .images)
            .onChange(of: photoItem) { _, item in
                guard let item else { return }
                photoItem = nil
                read { try await item.loadTransferable(type: Data.self).flatMap(UIImage.init(data:)) }
            }

            if isReading {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Reading the sticker…").foregroundStyle(Color.secondary)
                }
            } else if let message {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(foundSomething ? Color.warning : Color.red)
            }

            ForEach(SetupSpec.allCases) { spec in
                LabeledContent(spec.title) {
                    TextField(placeholder(for: spec), text: Binding(
                        get: { values[spec] ?? "" },
                        set: { values[spec] = $0 }
                    ))
                    .multilineTextAlignment(.trailing)
                    .keyboardType(spec.isPressure ? .numbersAndPunctuation : .default)
                    .autocorrectionDisabled()
                    .accessibilityLabel(spec.label)
                }
            }
        } header: {
            Text("Tires and Oil")
        } footer: {
            Text("The tire sticker is on the driver's door frame. The phone reads it and doesn't keep the photo. Oil type and capacity are in the owner's manual.")
        }
    }

    private func placeholder(for spec: SetupSpec) -> String {
        switch spec {
        case .tireSize: "e.g. LT245/75R17"
        case .engineOil: "e.g. 5W-30"
        case .oilCapacity: "e.g. 6 qt"
        default: "PSI when cold"
        }
    }

    private func read(_ load: @escaping () async throws -> UIImage?) {
        isReading = true
        message = nil
        Task {
            defer { isReading = false }
            do {
                guard let image = try await load() else { throw AppError("Couldn't open that photo. Try another one.") }
                fill(from: try await TireStickerReader.read(image))
            } catch {
                foundSomething = false
                message = error.localizedDescription
            }
        }
    }

    private func fill(from sticker: TireSticker) {
        foundSomething = !sticker.isEmpty
        guard foundSomething else {
            message = "Couldn't find tire details in that photo. Get close, hold the phone level and avoid glare, or type them in."
            return
        }
        let found: [(SetupSpec, String?)] = [
            (.tireSize, sticker.size),
            (.frontPressure, sticker.front.pressure.map(String.init)),
            (.rearPressure, sticker.rear.pressure.map(String.init)),
            (.sparePressure, sticker.spare.pressure.map(String.init)),
        ]
        for case let (spec, value?) in found { values[spec] = value }
        let missing = found.filter { $0.1 == nil }.map(\.0.title)
        message = "Check these against the sticker before saving."
            + (missing.isEmpty ? "" : " Not found: \(missing.joined(separator: ", ")).")
    }
}
