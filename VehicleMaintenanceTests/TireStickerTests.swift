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

    @Test(arguments: [
        ["TIRE SIZE LT245/75R17", "FRT 55 PSI", "RR 80 PSI"],
        ["LT245/75 R 17", "FR: 380 KPA / 55 PSI  RR: 550 KPA / 80 PSI"],
        ["TIRE LT245/75R17", "COLD PRESSURE PSI", "F 55 R 80"],
        ["TIRE LT245/75R17 COLD PRESSURE (PSI)", "FRT. 55", "RR. 80"],
        ["LT245/75R17", "F: 55PSI R: 80PSI"],
        ["LT245/75R17", "F/R 55 PSI 80 PSI"],
        ["LT245/75R17", "F/R 55/80 PSI"],
        ["LT245/75R17", "AV/FRT 55 PSI", "AR/RR 80 PSI"],
    ]) func shortenedLabels(rows: [String]) {
        let sticker = TireSticker(rows: rows)
        #expect(sticker.size == "LT245/75R17")
        #expect(sticker.front.pressure == 55 && sticker.rear.pressure == 80 && sticker.spare.pressure == nil)
    }

    @Test func shortenedLabelsForWeightsAndSeatsAreNotPressures() {
        let sticker = TireSticker(rows: ["SEATING F 2 R 3", "GAWR FRT 4500 LB RR 6000 LB", "TIRE PSI", "FRT 245/75R17", "RR 245/75R17"])
        #expect(sticker.size == "245/75R17")
        #expect(sticker.front.pressure == nil && sticker.rear.pressure == nil)
        #expect(TireSticker(rows: ["RR 65/80 PSI"]).rear.pressure == nil)
        // One value for both.
        let both = TireSticker(rows: ["F/R 245/75R17 60 PSI"])
        #expect(both.front.pressure == 60 && both.rear.pressure == 60)
    }

    @Test func leavesUnclearValuesEmpty() {
        // 85 is a misread 35: the sticker's own kPa says so.
        #expect(TireSticker(rows: ["FRONT 245/65R17 240 KPA 85 PSI"]).front == .init(size: "245/65R17", pressure: nil))
        #expect(TireSticker(rows: ["FRONT 245/65R17 240 KPA"]).front.pressure == 35)
        // Two values under three headings could belong to any of them.
        #expect(TireSticker(rows: ["FRONT REAR SPARE", "35 PSI 60 PSI"]).isEmpty)
        #expect(TireSticker(rows: ["MADE IN USA", "TYPE: TRUCK"]).isEmpty)
    }

    /// Lays text out on a grid: 12 points a character, 40 a row, starting at each cell's x.
    private func sticker(_ rows: [[(x: CGFloat, text: String)]]) -> TireSticker {
        TireSticker(pieces: rows.enumerated().flatMap { row, cells in
            cells.map { cell -> TireSticker.Piece in
                let width = CGFloat(cell.text.count) * 12
                return TireSticker.Piece(text: cell.text, center: .init(x: cell.x + width / 2, y: CGFloat(row) * 40), height: 24, width: width)
            }
        })
    }

    @Test func columnsUnderHeadings() {
        // The unit is only in the row's name, and the sizes differ.
        let named = sticker([
            [(300, "FRONT"), (600, "REAR"), (900, "SPARE")],
            [(0, "TIRE SIZE"), (280, "LT245/75R17"), (580, "LT235/80R17"), (880, "T145/80D17")],
            [(0, "COLD PSI"), (320, "55"), (620, "80"), (920, "60")],
        ])
        #expect(named.front == .init(size: "LT245/75R17", pressure: 55))
        #expect(named.rear == .init(size: "LT235/80R17", pressure: 80))
        #expect(named.spare == .init(size: "T145/80D17", pressure: 60))

        // kPa and PSI on their own rows, no spare pressure, and one size centered across both columns.
        let spanning = sticker([
            [(0, "TIRE"), (300, "FRT"), (600, "RR")],
            [(410, "LT245/75R17E")],
            [(0, "KPA"), (300, "380"), (600, "550")],
            [(0, "PSI"), (300, "55"), (600, "80")],
        ])
        #expect(spanning.size == "LT245/75R17E")
        #expect(spanning.front.pressure == 55 && spanning.rear.pressure == 80 && spanning.spare == .init())

        // A missing cell stays empty instead of taking its neighbor's value.
        let missing = sticker([
            [(300, "FRONT"), (600, "REAR"), (900, "SPARE")],
            [(280, "245/65R17"), (580, "245/65R17")],
            [(290, "35 PSI"), (890, "60 PSI")],
        ])
        #expect(missing.front.pressure == 35 && missing.rear.pressure == nil && missing.spare == .init(size: nil, pressure: 60))
    }

    @Test func columnsThatOnlyFillInOneSideOrDisagree() {
        let frontOnly = sticker([[(300, "FRONT"), (600, "REAR")], [(300, "35 PSI")]])
        #expect(frontOnly.front.pressure == 35 && frontOnly.rear.pressure == nil)

        // The front's kPa doesn't match its PSI, so one of them was misread.
        let misread = sticker([
            [(300, "FRONT"), (600, "REAR")],
            [(0, "KPA"), (300, "380"), (600, "550")],
            [(0, "PSI"), (300, "85"), (600, "80")],
        ])
        #expect(misread.front.pressure == nil && misread.rear.pressure == 80)
    }

    @Test func columnsReadAsOnePiece() {
        // The camera sometimes joins a whole row together.
        let joined = sticker([
            [(300, "FRONT          REAR")],
            [(300, "LT245/75R17 LT235/80R17")],
            [(300, "55 PSI         80 PSI")],
        ])
        #expect(joined.front == .init(size: "LT245/75R17", pressure: 55))
        #expect(joined.rear == .init(size: "LT235/80R17", pressure: 80))
    }

    @Test func slashReadAsBar() {
        #expect(TireSticker.sizes(in: "LT245|75R17E") == ["LT245/75R17E"])
        #expect(TireSticker(rows: ["FRONT LT245|75 R 17 55 PSI", "REAR LT245/75 R 17 80 PSI"]).rear.pressure == 80)
    }

    @Test func tiltGoesByLongText() {
        #expect(TireSticker.tilt([(0, 73), (0, 76), (0, 111), (0, 139), (0.06, 1553), (0.058, 1158)]) == 0.058)
        #expect(TireSticker.tilt([]) == 0)
    }

    @Test func columnsWithOtherNumbersAround() {
        let label = sticker([
            [(0, "SEATING"), (300, "FRONT 2"), (600, "REAR 3")],
            [(0, "GVWR 14000 LB (6350 KG)")],
            [(300, "FRONT/AVANT"), (600, "REAR/ARRIÈRE")],
            [(0, "GAWR"), (300, "6000 LB"), (600, "9750 LB")],
            [(0, "TIRES"), (280, "LT275/70R18E 125/122S"), (580, "LT275/70R18E 125/122S")],
            [(0, "RIMS"), (300, "18X8.0J"), (600, "18X8.0J")],
            [(0, "PRESSURE"), (280, "450 KPA/65 PSI"), (580, "550 KPA/80 PSI")],
        ])
        #expect(label.size == "LT275/70R18E")
        #expect(label.front.pressure == 65 && label.rear.pressure == 80 && label.spare == .init())
    }

    @Test func rowsWithSeparateUnitColumns() {
        let table = sticker([
            [(300, "SIZE"), (600, "KPA"), (800, "PSI")],
            [(0, "FRONT"), (300, "LT245/75R17"), (600, "380"), (800, "55")],
            [(0, "REAR"), (300, "LT245/75R17"), (600, "550"), (800, "80")],
        ])
        #expect(table.size == "LT245/75R17")
        #expect(table.front.pressure == 55 && table.rear.pressure == 80)
    }

    @Test func putsPiecesBackInRows() {
        func piece(_ text: String, _ x: CGFloat, _ y: CGFloat) -> TireSticker.Piece { .init(text: text, center: .init(x: x, y: y), height: 20) }
        #expect(TireSticker.rows([
            piece("80 PSI", 300, 142), piece("FRONT", 10, 100), piece("65 PSI", 300, 97), piece("REAR", 10, 140),
        ]).map { $0.map(\.text) } == [["FRONT", "65 PSI"], ["REAR", "80 PSI"]])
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
