import CoreGraphics
import Testing
@testable import VehicleMaintenance

struct TireStickerTests {
    @Test func passengerSticker() {
        let sticker = TireSticker(rows: [
            "TIRE AND LOADING INFORMATION",
            "SEATING CAPACITY TOTAL 5 FRONT 2 REAR 3",
            "The combined weight of occupants and cargo should never exceed 500 kg or 1102 lbs.",
            "TIRE SIZE COLD TIRE PRESSURE",
            "FRONT P265/7OR17 240 kPa, 35 PSI",
            "REAR P265/70R17 240 kPa, 35 PSI",
            "SPARE T145/80D17 420 kPa, 60 PSI",
            "SEE OWNER'S MANUAL FOR ADDITIONAL INFORMATION",
        ])
        #expect(sticker.size == "P265/70R17")
        #expect(sticker.front.pressure == 35 && sticker.rear.pressure == 35)
        #expect(sticker.spare == .init(size: "T145/80D17", pressure: 60))
    }

    @Test func truckLabelThatWrapsLines() {
        let sticker = TireSticker(rows: [
            "GVWR 14000 LB (6350 KG)",
            "GAWR FRONT 6000 LB (2722 KG) WITH", "LT275/70R18E TIRES 18x8.0J RIMS AT 65 PSI COLD",
            "GAWR REAR 9750 LB (4423 KG) WITH", "LT235/80R17E TIRES 17x6.0 RIMS AT 80 PSI COLD DUAL",
        ])
        #expect(sticker.size == "LT275/70R18E front, LT235/80R17E rear")
        #expect(sticker.front.pressure == 65 && sticker.rear.pressure == 80 && sticker.spare.pressure == nil)
    }

    @Test func bilingualLabelsAndColumns() {
        let bilingual = TireSticker(rows: ["FRONT / AVANT 225/70R19.5 100 PSI", "REAR / ARRIÈRE 225/70R19.5 95 PSI"])
        #expect(bilingual.size == "225/70R19.5")
        #expect(bilingual.front.pressure == 100 && bilingual.rear.pressure == 95)

        let columns = TireSticker(rows: ["TIRE FRONT REAR SPARE", "SIZE 245/65R17 245/65R17 T165/80D17", "35 PSI 38 PSI 60 PSI"])
        #expect(columns.rear == .init(size: "245/65R17", pressure: 38))
        #expect(columns.spare == .init(size: "T165/80D17", pressure: 60))
    }

    @Test func leavesUnclearValuesEmpty() {
        // 85 is a misread 35: the sticker's own kPa says so.
        #expect(TireSticker(rows: ["FRONT 245/65R17 240 KPA 85 PSI"]).front == .init(size: "245/65R17", pressure: nil))
        #expect(TireSticker(rows: ["FRONT 245/65R17 240 KPA"]).front.pressure == 35)
        // Two values under three headings could belong to any of them.
        #expect(TireSticker(rows: ["FRONT REAR SPARE", "35 PSI 60 PSI"]).isEmpty)
        #expect(TireSticker(rows: ["MADE IN USA", "TYPE: TRUCK"]).isEmpty)
    }

    @Test func putsPiecesBackInRows() {
        func piece(_ text: String, _ x: CGFloat, _ y: CGFloat) -> TireSticker.Piece { .init(text: text, center: .init(x: x, y: y), height: 20) }
        #expect(TireSticker.rows([
            piece("80 PSI", 300, 142), piece("FRONT", 10, 100), piece("65 PSI", 300, 97), piece("REAR", 10, 140),
        ]) == ["FRONT 65 PSI", "REAR 80 PSI"])
    }

    @Test func savesOnlyWhatChangedOnTheForm() {
        let sections = SpecDefaults.sections().filter { $0.title != "Fluids" }
        let before = SetupSpec.values(in: sections)
        var first = before, second = before
        first[.rearPressure] = "80"
        second[.tireSize] = " LT245/75R17 "
        second[.oilCapacity] = "6 qt"
        let latest = SetupSpec.applying(first, changedFrom: before, to: sections)
        let after = SetupSpec.applying(second, changedFrom: before, to: latest)
        let values = SetupSpec.values(in: after)
        #expect(values[.tireSize] == "LT245/75R17" && values[.rearPressure] == "80" && values[.oilCapacity] == "6 qt")
        #expect(after.last?.title == "Fluids")
        #expect(SetupSpec.applying(before, changedFrom: before, to: sections) == sections)
    }
}
