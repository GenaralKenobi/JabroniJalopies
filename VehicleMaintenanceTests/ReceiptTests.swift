import Foundation
import PDFKit
import Testing
import UIKit
@testable import VehicleMaintenance

private let now = ReceiptReview.parseDate("2026-12-28")!

private func line(_ description: String, _ amount: Double?, _ category: String = "part") -> ReceiptLine {
    ReceiptLine(description: description, category: category, amount: amount)
}

struct ReceiptReviewTests {
    @Test func startsFromWhatWasRead() {
        let result = ReceiptResult(shopName: " Colonial Ford ", date: "2026-12-20", odometer: 41_250.4, total: 1289.9,
                                   services: ["oilChange", "other", "somethingNew"])
        let draft = ReceiptReview.draft(from: result, currentReading: 41_000, now: now)
        #expect(draft.date == ReceiptReview.parseDate("2026-12-20"))
        #expect(draft.reading == "41250")
        #expect(draft.shop == "Colonial Ford")
        #expect(NumberParsing.decimal(draft.total) == 1289.9)
        #expect(draft.services == [.oilChange])
        #expect(draft.otherWork.isEmpty)
        #expect(draft.unclear.isEmpty)
    }

    @Test func marksWhatCouldNotBeRead() {
        for result in [nil, ReceiptResult(date: "smudged", odometer: 0)] {
            let draft = ReceiptReview.draft(from: result, currentReading: 500, now: now)
            #expect(draft.unclear == [.date, .reading, .shop, .total])
            #expect(draft.date == now)
            #expect(draft.reading == "500")
        }
        let future = ReceiptReview.draft(from: ReceiptResult(date: "2028-12-20"), currentReading: 0, now: now)
        #expect(future.unclear.contains(.date))
        #expect(ReceiptReview.parseDate("2026-02-31") == nil)
    }

    @Test func suggestsTheBiggestJobWhenNoRoutineServiceWasFound() {
        let result = ReceiptResult(lineItems: [line("Water pump", 900), line("Diagnose leak", 100, "labor"), line("Replace water pump", 450, "labor")])
        #expect(ReceiptReview.draft(from: result, currentReading: 0, now: now).otherWork == "Replace water pump")
    }

    @Test func warnsAboutDetailsThatLookWrong() {
        let good = ReceiptResult(lineItems: [line("Oil", 50), line("Filter", 10)], tax: 3, total: 63.5)
        #expect(ReceiptReview.warnings(result: good, reading: 41_250, currentReading: 41_000, unit: .miles).isEmpty)
        let off = ReceiptResult(lineItems: [line("Oil", 50)], total: 90)
        #expect(ReceiptReview.warnings(result: off, reading: 412_500, currentReading: 41_000, unit: .miles).count == 2)
        let unpriced = ReceiptResult(lineItems: [line("Oil", nil)], total: 90)
        #expect(ReceiptReview.warnings(result: unpriced, reading: nil, currentReading: 0, unit: .miles) == ["One line's price wasn't clear."])
    }

    @Test func savesOneRecordPerServiceAndTheTotalOnce() {
        var draft = ReceiptReview.draft(from: ReceiptResult(services: ["tireRotation", "oilChange"]), currentReading: 0, now: now)
        var plan = ReceiptReview.services(for: draft, total: 200, invoiceNumber: "48213")
        #expect(plan.map(\.serviceType) == [.oilChange, .tireRotation])
        #expect(plan.map(\.cost) == [200, nil])
        #expect(plan[0].notes.contains("invoice 48213"))

        draft.otherWork = " Fixed the horn "
        plan = ReceiptReview.services(for: draft, total: 200, invoiceNumber: nil)
        #expect(plan.map(\.title) == ["Fixed the horn", "", ""])
        #expect(plan.map(\.cost) == [200, nil, nil])

        draft.otherWork = ""
        draft.services = []
        #expect(ReceiptReview.services(for: draft, total: 200, invoiceNumber: nil).isEmpty)
    }

    @Test func readingIsStuckOnlyAfterAWhile() {
        var receipt = ScannedReceipt(createdBy: "u", createdByName: "U", createdAt: now, requestedAt: now, status: .reading, fileId: "f", pageCount: 1)
        #expect(!receipt.isTakingTooLong(now: now.addingTimeInterval(300)))
        #expect(receipt.isTakingTooLong(now: now.addingTimeInterval(900)))
        receipt.status = .needsReview
        #expect(!receipt.isTakingTooLong(now: now.addingTimeInterval(900)))
    }
}

struct ReceiptPDFTests {
    private func photo(_ size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            ("Total 412.50" as NSString).draw(at: CGPoint(x: 100, y: 100), withAttributes: [.font: UIFont.systemFont(ofSize: 80)])
        }
    }

    @Test func severalPagesBecomeOneSmallPDF() throws {
        let pages = try [CGSize(width: 2400, height: 3200), CGSize(width: 3200, height: 2400)].map { try #require(ReceiptPDF.page(from: photo($0))) }
        let data = try #require(ReceiptPDF.make(pages))
        let document = try #require(PDFDocument(data: data))
        #expect(document.pageCount == 2)
        #expect(document.page(at: 0)?.bounds(for: .cropBox).height.rounded() == 792)
        #expect(document.page(at: 1)?.bounds(for: .cropBox).width.rounded() == 792)
        #expect(data.count < 2_000_000)
        // And it can be added again as an existing PDF.
        #expect(try ReceiptPDF.pages(fromPDF: data).count == 2)
    }

    @Test func aDamagedPDFIsExplained() {
        #expect(throws: AppError.self) { try ReceiptPDF.pages(fromPDF: Data("nope".utf8)) }
    }
}
