import Foundation
import Testing
@testable import VehicleMaintenance

struct VINTests {
    /// The standard check-digit example; its check digit is X.
    private let vin = "1M8GDM9AXKP042788"

    @Test func checkDigit() {
        #expect(VIN.hasValidCheckDigit(vin))
        #expect(VIN.hasValidCheckDigit("11111111111111111"))
        #expect(!VIN.hasValidCheckDigit("1M8GDM9AXKP042789"))
        #expect(!VIN.isWellFormed("1M8GDM9AXKPO42788"))
        #expect(VIN.normalized(" 1m8-gdm9axkp042788 ") == vin)
    }

    @Test func barcodes() {
        #expect(VIN.fromBarcode(vin) == vin)
        #expect(VIN.fromBarcode("I" + vin) == vin)
        #expect(VIN.fromBarcode("https://example.com/?vin=\(vin)&x=1") == vin)
        // A barcode is read reliably, so a VIN from outside the US counts even without a check digit.
        #expect(VIN.fromBarcode("WVWZZZ1JZXW000001") == "WVWZZZ1JZXW000001")
        #expect(VIN.fromBarcode("0123456789") == nil)
    }

    @Test func printedText() {
        #expect(VIN.fromPrintedText("VIN: \(vin)") == vin)
        #expect(VIN.fromPrintedText("MADE IN USA\nVIN\(vin)\nTYPE: TRUCK") == vin)
        #expect(VIN.fromPrintedText("1M8 GDM9AX KP042788") == vin)
        // The zero misread as the letter O.
        #expect(VIN.fromPrintedText("1M8GDM9AXKPO42788") == vin)
        #expect(VIN.fromPrintedText("1M8GDM9AXKP042789") == nil)
        #expect(VIN.fromPrintedText("GVWR 9000 LB") == nil)
    }

    private func details(_ changes: [String: String] = [:]) throws -> VINDetails? {
        let result = [
            "Make": "FORD", "Model": "Transit", "ModelYear": "2021", "Series": "T-250", "Trim": "", "BodyClass": "Van",
            "DisplacementL": "3.5", "EngineConfiguration": "V-Shaped", "EngineCylinders": "6",
            "FuelTypePrimary": "Gasoline", "TransmissionSpeeds": "10", "TransmissionStyle": "Automatic",
            "DriveType": "Not Applicable", "GVWR": "Class 2H: 9,001 - 10,000 lb (4,082 - 4,536 kg)",
        ].merging(changes) { $1 }
        let data = try JSONSerialization.data(withJSONObject: ["Count": 1, "Results": [result]] as [String: Any])
        return try VINLookup.parse(data, vin: vin)
    }

    @Test func readsTheDatabaseAnswer() throws {
        let found = try #require(try details())
        #expect(found.title == "2021 Ford Transit")
        #expect(found.specs == [
            .init(label: "Series", value: "T-250"), .init(label: "Body style", value: "Van"),
            .init(label: "Engine", value: "3.5L V6"), .init(label: "Fuel type", value: "Gasoline"),
            .init(label: "Transmission", value: "10-speed Automatic"),
            .init(label: "GVWR", value: "Class 2H: 9,001 - 10,000 lb"),
        ])
        #expect(try details(["Make": "MERCEDES-BENZ"])?.make == "Mercedes-Benz")
        #expect(try details(["Make": "GMC"])?.make == "GMC")
        #expect(try details(["Make": ""]) == nil)
        #expect(throws: AppError.self) { try VINLookup.parse(Data("<html>".utf8), vin: vin) }
    }

    @Test func tidiesWordingRealVehiclesComeBackWith() throws {
        let specs = try #require(try details(["EngineModel": "3.5L V6 Cyclone", "DriveType": "4WD/4-Wheel Drive/4x4",
                                              "GVWR": "Class 1: 6,000 lb or less (2,722 kg or less)"])).specs
        func value(_ label: String) -> String? { specs.first { $0.label == label }?.value }
        #expect(value("Engine") == "3.5L V6 Cyclone")
        #expect(value("Drive type") == "4WD")
        #expect(value("GVWR") == "Class 1: 6,000 lb or less")
    }

    @Test func fillsOnlyEmptySpecs() throws {
        let found = try #require(try details())
        var sections = SpecDefaults.sections()
        let row = try #require(sections[0].rows.firstIndex { $0.label == "Fuel type" })
        sections[0].rows[row].value = "E85"
        let filled = found.filling(sections)
        func value(_ label: String) -> String? { filled.flatMap(\.rows).first { $0.label == label }?.value }
        #expect(value("Fuel type") == "E85")
        #expect(value("GVWR") == "Class 2H: 9,001 - 10,000 lb")
        #expect(filled.first?.title == VINDetails.sectionTitle)
        #expect(value("Engine") == "3.5L V6")
        #expect(found.filling(filled) == filled)
    }

    @Test func correctedVINTakesBackOnlyWhatItFilledIn() throws {
        let found = try #require(try details())
        var vehicle = Vehicle.new()
        vehicle.year = 2026
        vehicle.model = "Transit 250"
        let fill = VINFormFill.apply(found, to: &vehicle, yearIsDefault: true)
        #expect(vehicle.yearMakeModel == "2021 Ford Transit 250")
        fill.undo(in: &vehicle, defaultYear: 2026)
        #expect(vehicle.yearMakeModel == "2026 Transit 250")
    }
}
