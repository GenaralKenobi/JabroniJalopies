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
        #expect(draft.jobs.map(\.services) == [[.oilChange]])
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

    @Test func savesTheTotalOnceWhenTheLinesWereNotSorted() {
        let result = ReceiptResult(invoiceNumber: "48213", services: ["tireRotation", "oilChange"])
        var draft = ReceiptReview.draft(from: result, currentReading: 0, now: now)
        var plan = ReceiptReview.services(for: draft, result: result, total: 200)
        #expect(plan.map(\.serviceType) == [.oilChange, .tireRotation])
        #expect(plan.map(\.cost) == [200, nil])
        #expect(plan[0].notes.contains("invoice 48213"))

        draft.otherWork = " Fixed the horn "
        plan = ReceiptReview.services(for: draft, result: nil, total: 200)
        #expect(plan.map(\.title) == ["Fixed the horn", "", ""])
        #expect(plan.map(\.cost) == [200, nil, nil])

        draft = ReceiptReview.draft(from: nil, currentReading: 0, now: now)
        #expect(!draft.hasWork)
        #expect(ReceiptReview.services(for: draft, result: nil, total: 200).isEmpty)
    }

    /// Oil change 100 (with a filter), water pump 300, shop supplies 20 and tax 13.33: 433.33 in all.
    private var sorted: ReceiptResult {
        var filter = line("Oil filter", 40)
        filter.partNumber = "FL-2051"
        filter.quantity = 2
        return ReceiptResult(
            lineItems: [line("Oil change", 60, "labor"), filter, line("Shop supplies", 20, "fee"), line("Water pump", 300)],
            tax: 13.33, total: 433.33, services: ["oilChange", "wipers"],
            jobs: [ReceiptJob(title: "Oil change", services: ["oilChange"], lines: [0, 1]),
                   ReceiptJob(title: "Replaced water pump", services: [], lines: [3]),
                   ReceiptJob(title: "", services: ["wipers"], lines: [])])
    }

    @Test func savesEveryJobWithItsOwnCost() {
        let draft = ReceiptReview.draft(from: sorted, currentReading: 0, now: now)
        #expect(draft.otherWork.isEmpty)
        let plan = ReceiptReview.services(for: draft, result: sorted, total: 433.33)
        #expect(plan.map(\.serviceType) == [.oilChange, .other, .wipers])
        #expect(plan.map(\.title) == ["", "Replaced water pump", ""])
        #expect(plan.map(\.cost) == [108.33, 325, nil])
        #expect(plan[0].notes.hasPrefix("Oil change; Oil filter ×2 (FL-2051)."))
        #expect(!plan.contains { $0.notes.contains("$") })
    }

    @Test func aJobLeftOutTakesItsCostWithIt() {
        var draft = ReceiptReview.draft(from: sorted, currentReading: 0, now: now)
        draft.jobs[1].included = false
        #expect(ReceiptReview.services(for: draft, result: sorted, total: 433.33).map(\.cost) == [108.33, nil])
        draft.jobs[0].included = false
        draft.jobs[2].included = false
        #expect(!draft.hasWork)
        draft.add(.brakes)
        #expect(draft.hasWork)
        #expect(Set(draft.jobs.map(\.id)).count == 4)
    }

    @Test func jobCostsAlwaysAddUpToTheTotal() {
        let lines = [line("A", 33.33), line("B", 33.33), line("C", 33.34), line("Core return", -25), line("Free check", 0), line("Smudged", nil)]
        let jobs = lines.indices.map { ReceiptDraft.Job(id: $0, lines: [$0, 99]) }
        for total in [75, 80.01, 60.5, 107.77] {
            let costs = ReceiptReview.costs(of: jobs, lines: lines, total: total)
            #expect(abs(costs.values.reduce(0, +) - total) < 0.001)
            #expect(costs[4] == 0)
        }
        #expect(ReceiptReview.costs(of: jobs, lines: lines, total: nil)[0] == 33.33)
        #expect(ReceiptReview.costs(of: [ReceiptDraft.Job(id: 0)], lines: lines, total: 50).isEmpty)
    }

    @Test func aJobWithSeveralServicesResetsEachReminder() {
        let result = ReceiptResult(lineItems: [line("The Works", 90, "labor")], total: 90, services: ["oilChange", "tireRotation"],
                                   jobs: [ReceiptJob(title: "The Works", services: ["tireRotation", "oilChange"], lines: [0])])
        let plan = ReceiptReview.services(for: ReceiptReview.draft(from: result, currentReading: 0, now: now), result: result, total: 90)
        #expect(plan.map(\.serviceType) == [.oilChange, .tireRotation])
        #expect(plan.map(\.cost) == [90, nil])
        #expect(plan[1].notes.hasSuffix("Its cost is on Oil Change."))
    }

    @Test func readingIsStuckOnlyAfterAWhile() {
        var receipt = ScannedReceipt(createdBy: "u", createdByName: "U", createdAt: now, requestedAt: now, status: .reading, fileId: "f", pageCount: 1)
        #expect(!receipt.isTakingTooLong(now: now.addingTimeInterval(300)))
        #expect(receipt.isTakingTooLong(now: now.addingTimeInterval(900)))
        receipt.status = .needsReview
        #expect(!receipt.isTakingTooLong(now: now.addingTimeInterval(900)))
    }
}

struct DeletedReceiptTests {
    /// The security rules refuse a receipt that's still being read, or already deleted.
    @Test func onlyAFinishedReceiptCanBeDeleted() {
        var receipt = ScannedReceipt(createdBy: "u", createdByName: "U", createdAt: now, status: .approved, fileId: "f", pageCount: 1)
        for status in [ReceiptStatus.needsReview, .failed, .approved, .setAside] {
            receipt.status = status
            #expect(receipt.canBeDeleted)
        }
        for status in [ReceiptStatus.waiting, .reading, .deleted] {
            receipt.status = status
            #expect(!receipt.canBeDeleted)
        }
    }

    @Test func aDeletedReceiptIsNotWaitingForAnyone() {
        #expect(!ReceiptStatus.open.contains(.deleted))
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
