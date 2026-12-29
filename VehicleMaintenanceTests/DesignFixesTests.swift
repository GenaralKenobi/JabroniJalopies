import Foundation
import Testing
@testable import VehicleMaintenance

private let now = Date(timeIntervalSince1970: 1_800_000_000)
private func daysAgo(_ days: Double) -> Date { now.addingTimeInterval(-days * 86_400) }

struct UnlikelyReadingTests {
    private func check(_ text: String, current: Int = 52_900, unit: DistanceUnit = .miles, last: Date? = daysAgo(1)) -> InspectionPlanner.ReadingCheck {
        InspectionPlanner.checkReading(text, current: current, unit: unit, lastReadingAt: last, now: now)
    }

    @Test func asksAboutADropOrAnExtraDigit() {
        #expect(check("53,010") == .ok(53_010))
        #expect(check("5,290") == .lower(current: 52_900))
        #expect(check("529,000") == .high(current: 52_900))
        #expect(check("") == .missing)
    }

    @Test func aTruckWithNoReadingYetAcceptsAny() {
        #expect(check("180,000", current: 0, last: nil) == .ok(180_000))
    }

    @Test func hourMetersAllowFarLess() {
        #expect(check("1,300", current: 1_200, unit: .hours) == .high(current: 1_200))
        #expect(check("1,208", current: 1_200, unit: .hours) == .ok(1_208))
    }

    @Test func theLongerSinceTheLastReadingTheMoreItMayHaveGrown() {
        let day = InspectionPlanner.believableIncrease(unit: .miles, lastReadingAt: daysAgo(1), now: now)
        let month = InspectionPlanner.believableIncrease(unit: .miles, lastReadingAt: daysAgo(30), now: now)
        #expect(day == 2_000)
        #expect(month == 22_500)
        #expect(InspectionPlanner.believableIncrease(unit: .miles, lastReadingAt: nil, now: now) == 50_000)
    }

    @Test func theQuestionIsOnlyForUnlikelyReadings() {
        #expect(InspectionPlanner.readingQuestion("529,000", check: check("529,000"), unit: .miles)?.contains("Is this right?") == true)
        #expect(InspectionPlanner.readingQuestion("53,010", check: check("53,010"), unit: .miles) == nil)
    }
}

struct SafetyDescriptionTests {
    private let brakes = ChecklistItem(id: "brakes", title: "Brakes", requiresReading: false, readingLabel: "", unsafeIfFailed: true)
    private let mirror = ChecklistItem(id: "mirror", title: "Mirror", requiresReading: false, readingLabel: "", unsafeIfFailed: false)

    @Test func safetyProblemsNeedADescription() {
        #expect(InspectionPlanner.needsDescription(brakes, answer: ItemAnswer(verdict: .fail), existing: nil))
        #expect(!InspectionPlanner.needsDescription(brakes, answer: ItemAnswer(verdict: .fail, details: "Pedal soft"), existing: nil))
        #expect(InspectionPlanner.needsDescription(mirror, answer: ItemAnswer(verdict: .fail, priority: .unsafe), existing: nil))
        #expect(!InspectionPlanner.needsDescription(mirror, answer: ItemAnswer(verdict: .fail), existing: nil))
    }

    @Test func submittingWithoutOneIsRefused() {
        let checklist = ChecklistTemplate(name: "Morning", items: [brakes], vehicleIds: [])
        let error = InspectionPlanner.validate(template: checklist, answers: ["brakes": ItemAnswer(verdict: .fail)], openDefectsByItem: [:])
        #expect(error == .missingDescription(["Brakes"]))
    }
}

struct FleetOrderTests {
    private func vehicle(_ id: String, lead: String? = nil) -> Vehicle {
        var vehicle = Vehicle.new()
        vehicle.id = id
        vehicle.contentsEditorUid = lead
        return vehicle
    }

    private func checklist(_ id: String, monthly: Bool = false, vehicleIds: [String] = []) -> ChecklistTemplate {
        var checklist = ChecklistTemplate(name: id, items: [], vehicleIds: vehicleIds)
        checklist.id = id
        if monthly { checklist.schedule = .everyMonths(1) }
        return checklist
    }

    @Test func yourTrucksAreTheLastCheckedThenTheOnesYouLead() {
        let vehicles = [vehicle("a", lead: "dan"), vehicle("b"), vehicle("c", lead: "dan"), vehicle("d")]
        #expect(FleetOrder.yourVehicles(vehicles, lastCheckedId: "d", uid: "dan").map(\.id) == ["d", "a"])
        #expect(FleetOrder.yourVehicles(vehicles, lastCheckedId: nil, uid: "rita").isEmpty)
    }

    @Test func startChecklistOpensTheEverydayOne() {
        #expect(FleetOrder.everydayChecklist([checklist("monthly", monthly: true), checklist("morning")])?.id == "morning")
        #expect(FleetOrder.everydayChecklist([checklist("morning"), checklist("chipper", vehicleIds: ["a"])])?.id == "chipper")
        #expect(FleetOrder.everydayChecklist([]) == nil)
    }

    @Test func deletedVehiclesCanBeRestoredForThirtyDays() {
        #expect(RecentlyDeleted.daysLeft(deletedAt: now, now: now) == 30)
        #expect(RecentlyDeleted.daysLeft(deletedAt: daysAgo(29.5), now: now) == 1)
        #expect(RecentlyDeleted.daysLeft(deletedAt: daysAgo(31), now: now) == 0)
    }
}
