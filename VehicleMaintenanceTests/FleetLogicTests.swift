import Foundation
import SwiftUI
import Testing
@testable import VehicleMaintenance

private let now = Date(timeIntervalSince1970: 1_800_000_000)
private let person = InspectionPlanner.Person(uid: "dan", name: "Dan")

private func sequentialIds() -> () -> String {
    var counter = 0
    return { counter += 1; return "id\(counter)" }
}

private func template(_ items: [ChecklistItem]) -> ChecklistTemplate {
    var checklist = ChecklistTemplate(name: "Morning", items: items, vehicleIds: [])
    checklist.id = "morning"
    return checklist
}

private let lights = ChecklistItem(id: "lights", title: "Lights", requiresReading: false, readingLabel: "", unsafeIfFailed: true)
private let tires = ChecklistItem(id: "tires", title: "Tire pressure", requiresReading: true, readingLabel: "PSI", unsafeIfFailed: false)
private let horn = ChecklistItem(id: "horn", title: "Horn", requiresReading: false, readingLabel: "", unsafeIfFailed: false)

private func openDefect(item: ChecklistItem, status: DefectStatus = .open, unsafe: Bool = false) -> Defect {
    var defect = Defect(itemId: item.id, title: item.title, details: "Broken", unsafe: unsafe, status: status,
                        reportedBy: "ana", reportedByName: "Ana", reportedAt: now.addingTimeInterval(-3600),
                        history: [], photos: [:])
    defect.id = "existing-\(item.id)"
    return defect
}

struct InspectionPlannerTests {
    @Test func requiresEveryItemAnswered() {
        let error = InspectionPlanner.validate(template: template([lights, horn]),
                                               answers: ["lights": ItemAnswer(verdict: .pass)],
                                               openDefectsByItem: [:])
        #expect(error == .unanswered(["Horn"]))
    }

    @Test func requiresNumberReadings() {
        let error = InspectionPlanner.validate(template: template([tires]),
                                               answers: ["tires": ItemAnswer(verdict: .pass, reading: "")],
                                               openDefectsByItem: [:])
        #expect(error == .missingReading(["Tire pressure"]))
    }

    @Test func requiresNoteWhenReportingExistingDefectFixed() {
        let existing = ["horn": openDefect(item: horn)]
        let missing = InspectionPlanner.validate(template: template([horn]),
                                                 answers: ["horn": ItemAnswer(verdict: .pass)],
                                                 openDefectsByItem: existing)
        #expect(missing == .missingFixNote(["Horn"]))
        let ok = InspectionPlanner.validate(template: template([horn]),
                                            answers: ["horn": ItemAnswer(verdict: .pass, note: "Works now")],
                                            openDefectsByItem: existing)
        #expect(ok == nil)
    }

    @Test func allPassingCreatesNoDefects() {
        let plan = InspectionPlanner.plan(
            template: template([lights, tires]),
            answers: ["lights": ItemAnswer(verdict: .pass), "tires": ItemAnswer(verdict: .pass, reading: "72")],
            openDefectsByItem: [:], person: person, odometer: 1000, now: now, makeId: sequentialIds())
        #expect(plan.newDefects.isEmpty)
        #expect(plan.defectUpdates.isEmpty)
        #expect(plan.inspection.failedCount == 0)
        #expect(plan.inspection.unsafe == false)
        #expect(plan.inspection.results.first { $0.itemId == "tires" }?.reading == 72)
        #expect(plan.recordCount == 1)
    }

    @Test func failedItemsGetTheDriversPriorityTag() {
        let plan = InspectionPlanner.plan(
            template: template([lights, tires]),
            answers: ["lights": ItemAnswer(verdict: .fail),
                      "tires": ItemAnswer(verdict: .fail, reading: "20", priority: .immediately)],
            openDefectsByItem: [:], person: person, odometer: 1000, now: now, makeId: sequentialIds())
        let lightsDefect = plan.newDefects.first { $0.defect.itemId == "lights" }?.defect
        let tiresDefect = plan.newDefects.first { $0.defect.itemId == "tires" }?.defect
        // Safety items are always unsafe, whatever was picked; others default to "fix soon".
        #expect(lightsDefect?.priority == (lights.unsafeIfFailed ? "unsafe" : "soon"))
        #expect(tiresDefect?.priority == (tires.unsafeIfFailed ? "unsafe" : "immediately"))
        #expect(tiresDefect?.unsafe == tires.unsafeIfFailed)
    }

    @Test func theUnsafeFlagAlwaysWinsForTheTag() {
        var defect = Defect(title: "x", details: "", unsafe: true, status: .open, reportedBy: "a", reportedByName: "A",
                            reportedAt: now, history: [], photos: [:])
        defect.priority = "whenever"
        #expect(defect.tag == .unsafe)
        defect.unsafe = false
        #expect(defect.tag == .whenever)
        defect.priority = nil
        #expect(defect.tag == nil)
        #expect(defect.urgencyRank == 2)
    }

    @Test func failingSafetyItemCreatesUnsafeDefectWithPendingPhotos() {
        let plan = InspectionPlanner.plan(
            template: template([lights, horn]),
            answers: ["lights": ItemAnswer(verdict: .fail, details: "Left headlight out", photoIds: ["p1"]),
                      "horn": ItemAnswer(verdict: .pass)],
            openDefectsByItem: [:], person: person, odometer: nil, now: now, makeId: sequentialIds())
        #expect(plan.newDefects.count == 1)
        let defect = plan.newDefects[0].defect
        #expect(defect.unsafe)
        #expect(defect.status == .open)
        #expect(defect.details == "Left headlight out")
        #expect(defect.inspectionId == plan.inspectionId)
        #expect(defect.photos["p1"]?.status == .pending)
        #expect(defect.history.first?.type == .reported)
        #expect(plan.unsafeItems == ["Lights"])
        #expect(plan.inspection.unsafe)
        #expect(plan.inspection.results.first { $0.itemId == "lights" }?.defectId == plan.newDefects[0].id)
    }

    @Test func passingAnOpenDefectReportsItFixedButNeverCloses() {
        let existing = ["horn": openDefect(item: horn)]
        let plan = InspectionPlanner.plan(
            template: template([horn]),
            answers: ["horn": ItemAnswer(verdict: .pass, note: "Works now")],
            openDefectsByItem: existing, person: person, odometer: nil, now: now, makeId: sequentialIds())
        #expect(plan.newDefects.isEmpty)
        #expect(plan.defectUpdates.count == 1)
        #expect(plan.defectUpdates[0].newStatus == .reportedFixed)
        #expect(plan.defectUpdates[0].event.type == .reportedFixed)
        #expect(plan.defectUpdates[0].event.note == "Works now")
    }

    @Test func failingAnOpenDefectConfirmsInsteadOfDuplicating() {
        let existing = ["lights": openDefect(item: lights, status: .reportedFixed, unsafe: true)]
        let plan = InspectionPlanner.plan(
            template: template([lights]),
            answers: ["lights": ItemAnswer(verdict: .fail)],
            openDefectsByItem: existing, person: person, odometer: nil, now: now, makeId: sequentialIds())
        #expect(plan.newDefects.isEmpty)
        #expect(plan.defectUpdates[0].event.type == .confirmed)
        // A "reported fixed" defect that's still broken goes back to open.
        #expect(plan.defectUpdates[0].newStatus == .open)
        #expect(plan.unsafeItems == ["Lights"])
    }

    @Test func inspectionsExpireAfterFiveYears() {
        let plan = InspectionPlanner.plan(
            template: template([horn]), answers: ["horn": ItemAnswer(verdict: .pass)],
            openDefectsByItem: [:], person: person, odometer: nil, now: now, makeId: sequentialIds())
        let years = Calendar.current.dateComponents([.year], from: now, to: plan.inspection.expireAt).year
        #expect(years == 5)
    }
}

struct VehicleConditionTests {
    @Test func reflectsWorstOpenDefect() {
        #expect(VehicleCondition(openDefects: []) == .ok)
        #expect(VehicleCondition(openDefects: [openDefect(item: horn)]) == .needsAttention)
        #expect(VehicleCondition(openDefects: [openDefect(item: horn), openDefect(item: lights, unsafe: true)]) == .outOfService)
        #expect(VehicleCondition(openDefects: [openDefect(item: lights, status: .closed, unsafe: true)]) == .ok)
    }
}

struct UsageReportTests {
    @Test func levelsFollowTheWorstAllowance() {
        #expect(UsageReport(usage: nil).level == .ok)
        #expect(UsageReport(usage: FleetUsage(photoBytes: 4_100_000_000, photoCount: 1, recordCount: 0)).level == .warning)
        #expect(UsageReport(usage: FleetUsage(photoBytes: 0, photoCount: 0, recordCount: 260_000)).level == .critical)
        // Negative counters (e.g. after a purge race) clamp to zero.
        #expect(UsageReport(usage: FleetUsage(photoBytes: -5, photoCount: -1, recordCount: -3)).photoBytes == 0)
    }
}

struct SpecDefaultsTests {
    @Test func startsWithFluidsTiresAndParts() {
        let sections = SpecDefaults.sections(makeId: sequentialIds())
        #expect(sections.map(\.title) == ["Fluids", "Tires & Wheels", "Parts & Capacities"])
        #expect(sections[1].rows.contains { $0.label == "Front pressure (cold, PSI)" })
        #expect(SpecDefaults.filled(sections).isEmpty)
    }

    @Test func quickViewHidesEmptyRows() {
        var sections = SpecDefaults.sections(makeId: sequentialIds())
        sections[1].rows[0].value = "LT235/65R16C"
        let filled = SpecDefaults.filled(sections)
        #expect(filled.count == 1)
        #expect(filled[0].rows.map(\.label) == ["Tire size"])
        #expect(SpecDefaults.emptyRowCount(sections) == SpecDefaults.emptyRowCount(SpecDefaults.sections()) - 1)
    }
}

struct ChecklistTests {
    @Test func appliesToAllVehiclesWhenUnassigned() {
        var checklist = ChecklistDefaults.morningChecklist(makeId: sequentialIds())
        #expect(checklist.applies(to: "van"))
        checklist.vehicleIds = ["truck"]
        #expect(!checklist.applies(to: "van"))
        #expect(checklist.applies(to: "truck"))
    }

    @Test func starterChecklistHasSafetyItemsAndAReading() {
        let checklist = ChecklistDefaults.morningChecklist()
        #expect(checklist.items.contains { $0.unsafeIfFailed })
        #expect(checklist.items.contains { $0.requiresReading && $0.readingLabel == "PSI" })
    }

    @Test func commonItemsSkipOnesAlreadyOnTheChecklist() {
        let all = ChecklistDefaults.morningChecklist().items
        #expect(ChecklistDefaults.commonItems(notIn: []).count == all.count)
        var existing = all[0]
        existing.title = " TIRES — inflation and tread "
        let left = ChecklistDefaults.commonItems(notIn: [existing])
        #expect(left.count == all.count - 1)
        #expect(!left.contains { $0.title == all[0].title })
    }
}

struct ReminderTests {
    @Test func matchesByTypeAndCustomTitle() {
        let oil = Reminder(serviceType: .oilChange, title: "Synthetic oil", intervalDistance: 5000, intervalMonths: 6,
                           lastServiceDate: now, lastServiceOdometer: 0, notificationsEnabled: true)
        #expect(oil.matches(serviceType: .oilChange, title: ""))
        #expect(!oil.matches(serviceType: .brakes, title: ""))
        let other = Reminder(serviceType: .other, title: "DOT inspection", intervalDistance: nil, intervalMonths: 12,
                             lastServiceDate: now, lastServiceOdometer: 0, notificationsEnabled: true)
        #expect(other.matches(serviceType: .other, title: "dot inspection"))
        #expect(!other.matches(serviceType: .other, title: "Wash"))
    }
}

struct ChainTests {
    @Test func sizeKeysAreFirestoreSafe() {
        #expect(ChainSize(inches: 18).key == "in18")
        #expect(ChainSize(inches: 18.5).key == "in18_5")
        #expect(ChainSize(inches: 16).label == "16\"")
    }

    @Test func parsesTypedSizes() {
        #expect(ChainSizeParser.parse("22, 16 18\"").map(\.inches) == [16, 18, 22])
        #expect(ChainSizeParser.parse("16, 16, abc, -4").map(\.inches) == [16])
    }

    @Test func logItemsReportTheirEffectOnTheCount() {
        let used = ChainLogItem(sizeKey: "in16", inches: 16, dull: 3, discarded: 1, added: 0, adjustment: 0)
        #expect(used.countChange == -4)
        let added = ChainLogItem(sizeKey: "in16", inches: 16, dull: 0, discarded: 0, added: 5, adjustment: 0)
        #expect(added.countChange == 5)
        let correction = ChainLogItem(sizeKey: "in16", inches: 16, dull: 0, discarded: 0, added: 0, adjustment: -2)
        #expect(correction.countChange == -2)
    }

    @Test func countsCanGoBelowZero() {
        let inventory = ChainInventory(sizes: [ChainSize(inches: 16)], counts: ["in16": -2])
        #expect(inventory.hasNegativeCount)
        #expect(inventory.count(ChainSize(inches: 16)) == -2)
        #expect(!ChainInventory(sizes: [ChainSize(inches: 16)], counts: ["in16": 0]).hasNegativeCount)
    }

    @Test func countIsTheManagersCountPlusLaterLogs() {
        let s16 = ChainSize(inches: 16)
        let counted = Date(timeIntervalSince1970: 1_800_000_000)
        let inventory = ChainInventory(sizes: [s16], counts: ["in16": 10], correctedAt: counted, changes: [
            // Made before the manager counted (arrived late): left out.
            "early": ChainChange(at: counted.addingTimeInterval(-3600), d: ["in16": 6]),
            // Made after: added on top, whatever order they arrived in.
            "late1": ChainChange(at: counted.addingTimeInterval(600), d: ["in16": -3]),
            "late2": ChainChange(at: counted.addingTimeInterval(1200), d: ["in16": 2]),
        ])
        #expect(inventory.count(s16) == 9)
    }

    @Test func beforeAnyCountEveryLogCounts() {
        let s16 = ChainSize(inches: 16)
        let inventory = ChainInventory(sizes: [s16], counts: [:], changes: [
            "a": ChainChange(at: .now, d: ["in16": 5]),
            "b": ChainChange(at: .now, d: ["in16": -7]),
        ])
        #expect(inventory.count(s16) == -2)
        #expect(inventory.hasNegativeCount)
    }

    @Test func managerCountsAreRecordedInTheLog() {
        let item = ChainLogItem(sizeKey: "in16", inches: 16, dull: 0, discarded: 0, added: 0, adjustment: -2, counted: 4)
        let log = ChainLog(kind: .correction, items: [item], loggedBy: "mia", loggedByName: "Mia",
                           loggedAt: .now, expireAt: .now)
        #expect(log.summary == "16\": 4 (-2)")
        let confirmed = ChainLogItem(sizeKey: "in18", inches: 18, dull: 0, discarded: 0, added: 0, adjustment: 0, counted: 6)
        #expect(ChainLog(kind: .correction, items: [confirmed], loggedBy: "mia", loggedByName: "Mia",
                         loggedAt: .now, expireAt: .now).summary == "18\": 6")
    }

    @Test func fleetTotalsCombineTrucksAndPeriod() {
        let s16 = ChainSize(inches: 16), s18 = ChainSize(inches: 18)
        let truckA = ChainInventory(sizes: [s16, s18], counts: ["in16": 6, "in18": 4])
        let truckB = ChainInventory(sizes: [s16], counts: ["in16": -1])
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func log(_ daysAgo: Double, _ items: [ChainLogItem]) -> ChainLog {
            ChainLog(kind: .usedBox, items: items, loggedBy: "dan", loggedByName: "Dan",
                     loggedAt: now.addingTimeInterval(-daysAgo * 86_400), expireAt: now)
        }
        let logs = [
            log(1, [ChainLogItem(sizeKey: "in16", inches: 16, dull: 2, discarded: 1, added: 0, adjustment: 0)]),
            log(40, [ChainLogItem(sizeKey: "in18", inches: 18, dull: 5, discarded: 0, added: 0, adjustment: 0)]),
        ]
        let totals = ChainTotals.make(inventories: [truckA, truckB], logs: logs, since: now.addingTimeInterval(-7 * 86_400))
        #expect(totals.rows.map(\.inches) == [16, 18])
        #expect(totals.rows[0].onTrucks == 5)  // a count below zero (adds still syncing) counts as it is
        #expect(totals.rows[0].dull == 2)
        #expect(totals.rows[0].discarded == 1)
        #expect(totals.rows[1].dull == 0)      // outside the period
    }
}

struct EquipmentTests {
    @Test func ropeBelowMinimumLength() {
        var rope = Equipment.new(.rope, vehicleId: "t1")
        rope.lengthFeet = 90
        rope.minLengthFeet = 100
        #expect(rope.isBelowMinimumLength)
        rope.lengthFeet = 120
        #expect(!rope.isBelowMinimumLength)
        var saw = Equipment.new(.chainsaw, vehicleId: "t1")
        saw.minLengthFeet = 100
        #expect(!saw.isBelowMinimumLength)
    }

    @Test func defectOwnersPointAtTheRightPhotoPaths() {
        #expect(DefectOwner.equipment("saw1").photoPath(fleetId: "f", defectId: "d", photoId: "p")
                == "fleets/f/equipment/saw1/defects/d/p.jpg")
        #expect(DefectOwner.vehicle("v1").photoPath(fleetId: "f", defectId: "d", photoId: "p")
                == "fleets/f/vehicles/v1/defects/d/p.jpg")
    }
}

struct ChecklistReminderTests {
    @Test func parsesAndFormatsReminderTimes() {
        #expect(ChecklistReminder.parse("06:30")?.hour == 6)
        #expect(ChecklistReminder.parse("06:30")?.minute == 30)
        #expect(ChecklistReminder.parse("24:00") == nil)
        #expect(ChecklistReminder.parse("6") == nil)
        #expect(ChecklistReminder.parse(nil) == nil)
        #expect(ChecklistReminder.format(hour: 6, minute: 5) == "06:05")
    }

    @Test func describesReminderDays() {
        #expect(ChecklistReminder.describe(nil) == "Every day")
        #expect(ChecklistReminder.describe([1, 2, 3, 4, 5, 6, 7]) == "Every day")
        #expect(ChecklistReminder.describe([2, 3, 4, 5, 6]) == "Weekdays")
        #expect(ChecklistReminder.describe([7, 1]) == "Weekends")
        #expect(ChecklistReminder.orderedDays.count == 7)
    }
}

struct CurrencyTests {
    @Test func costsAreAlwaysUSDollars() {
        #expect(Formatting.currencyCode == "USD")
    }
}

struct PeriodicScheduleTests {
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    private func day(_ y: Int, _ m: Int, _ d: Int, hour: Int = 9) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: hour))!
    }

    @Test func everyTimeItemsAndNeverDoneItemsAreDue() {
        #expect(PeriodicSchedule.isDue(nil, lastDone: day(2026, 6, 1), now: day(2026, 6, 1), calendar: calendar))
        #expect(PeriodicSchedule.isDue(.weekly, lastDone: nil, now: day(2026, 6, 1), calendar: calendar))
    }

    // June 1, 2026 is a Monday.
    @Test func weeklyResetsEveryMonday() {
        let monday = day(2026, 6, 1, hour: 16)
        #expect(!PeriodicSchedule.isDue(.weekly, lastDone: monday, now: day(2026, 6, 7, hour: 23), calendar: calendar))
        #expect(PeriodicSchedule.isDue(.weekly, lastDone: monday, now: day(2026, 6, 8, hour: 0), calendar: calendar))

        // Done on Saturday: due again two days later, on Monday, not seven days later.
        let saturday = day(2026, 6, 6)
        #expect(PeriodicSchedule.nextDue(.weekly, lastDone: saturday, calendar: calendar) == day(2026, 6, 8, hour: 0))
        // Done on Sunday: still counts for the week that started the Monday before.
        #expect(PeriodicSchedule.nextDue(.weekly, lastDone: day(2026, 6, 7), calendar: calendar) == day(2026, 6, 8, hour: 0))
    }

    @Test func weeksStartOnMondayWhateverTheRegion() {
        var sundayFirst = calendar
        sundayFirst.firstWeekday = 1
        #expect(PeriodicSchedule.nextDue(.weekly, lastDone: day(2026, 6, 7), calendar: sundayFirst) == day(2026, 6, 8, hour: 0))
        // Across a year boundary: Wednesday Dec 30, 2026 -> Monday Jan 4, 2027.
        #expect(PeriodicSchedule.nextDue(.weekly, lastDone: day(2026, 12, 30), calendar: calendar) == day(2027, 1, 4, hour: 0))
    }

    @Test func monthlyResetsOnTheFirst() {
        #expect(PeriodicSchedule.nextDue(.monthly, lastDone: day(2026, 1, 31), calendar: calendar) == day(2026, 2, 1, hour: 0))
        #expect(PeriodicSchedule.nextDue(.monthly, lastDone: day(2026, 1, 1), calendar: calendar) == day(2026, 2, 1, hour: 0))
        #expect(PeriodicSchedule.nextDue(.monthly, lastDone: day(2026, 12, 15), calendar: calendar) == day(2027, 1, 1, hour: 0))
        #expect(!PeriodicSchedule.isDue(.monthly, lastDone: day(2026, 3, 2), now: day(2026, 3, 31, hour: 23), calendar: calendar))
    }

    @Test func customIntervalsCountFromWhenLastDone() {
        #expect(PeriodicSchedule.nextDue(.every(14), lastDone: day(2026, 6, 1), calendar: calendar) == day(2026, 6, 15, hour: 0))
        #expect(ItemFrequency.every(14).label == "Every 14 days")
        #expect(ItemFrequency.every(0).days == 1)
    }
}

struct OptionalRepeatingItemTests {
    private var weekly: ChecklistItem {
        var item = ChecklistItem(id: "grease", title: "Grease fittings", requiresReading: false, readingLabel: "", unsafeIfFailed: false)
        item.frequency = .weekly
        return item
    }

    @Test func repeatingItemsCanBeSkippedButEveryTimeItemsCannot() {
        let items = [horn, weekly]
        let answers = ["horn": ItemAnswer(verdict: .pass)]
        #expect(InspectionPlanner.itemsToSubmit(items, answers: answers).map(\.id) == ["horn"])
        #expect(InspectionPlanner.skippedItems(items, answers: answers).map(\.id) == ["grease"])
        #expect(InspectionPlanner.validate(template: template(InspectionPlanner.itemsToSubmit(items, answers: answers)),
                                           answers: answers, openDefectsByItem: [:]) == nil)

        let none: [String: ItemAnswer] = [:]
        #expect(InspectionPlanner.validate(template: template(InspectionPlanner.itemsToSubmit(items, answers: none)),
                                           answers: none, openDefectsByItem: [:]) == .unanswered(["Horn"]))
    }

    @Test func answeredRepeatingItemsAreSavedAndChecked() {
        let answers = ["horn": ItemAnswer(verdict: .pass), "grease": ItemAnswer(verdict: .fail)]
        let submitted = InspectionPlanner.itemsToSubmit([horn, weekly], answers: answers)
        #expect(submitted.map(\.id) == ["horn", "grease"])
        let plan = InspectionPlanner.plan(template: template(submitted), answers: answers, openDefectsByItem: [:],
                                          person: person, odometer: nil, now: now, makeId: sequentialIds())
        #expect(plan.newDefects.count == 1)
    }

    @Test func aChecklistWithEverythingSkippedCannotBeSubmitted() {
        let submitted = InspectionPlanner.itemsToSubmit([weekly], answers: [:])
        #expect(InspectionPlanner.validate(template: template(submitted), answers: [:], openDefectsByItem: [:]) == .nothingAnswered)
    }
}

struct ScheduledChecklistTests {
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    private func day(_ y: Int, _ m: Int, _ d: Int, hour: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: hour))!
    }

    private func checklist(_ schedule: ItemFrequency?, firstDue: Date? = nil) -> ChecklistTemplate {
        var checklist = ChecklistTemplate(name: "Monthly Service", items: [horn], vehicleIds: [],
                                          schedule: schedule, firstDue: firstDue)
        checklist.id = "monthly"
        return checklist
    }

    private func truck(plans: [String: ChecklistPlan]? = nil) -> Vehicle {
        var vehicle = Vehicle.new()
        vehicle.id = "van-12"
        vehicle.checklistPlans = plans
        return vehicle
    }

    @Test func monthlyIsDueOneMonthAfterItWasLastDone() {
        #expect(ScheduledChecklists.dueDate(schedule: .monthly, firstDue: nil, lastDone: day(2026, 11, 10, hour: 15),
                                            calendar: calendar) == day(2026, 12, 10))
        #expect(ScheduledChecklists.dueDate(schedule: .every(14), firstDue: nil, lastDone: day(2026, 11, 10, hour: 15),
                                            calendar: calendar) == day(2026, 11, 24))
    }

    @Test func everyFewMonthsIsDueThatManyMonthsAfterItWasLastDone() {
        #expect(ScheduledChecklists.dueDate(schedule: .everyMonths(3), firstDue: nil, lastDone: day(2026, 11, 10, hour: 15),
                                            calendar: calendar) == day(2027, 2, 10))
        #expect(ItemFrequency.everyMonths(3).label == "Every 3 months")
        #expect(ItemFrequency.everyMonths(1) == .monthly)
    }

    @Test func neverDoneUsesTheFirstDueDate() {
        #expect(ScheduledChecklists.dueDate(schedule: .monthly, firstDue: day(2026, 12, 1, hour: 13), lastDone: nil,
                                            calendar: calendar) == day(2026, 12, 1))
        #expect(ScheduledChecklists.dueDate(schedule: .monthly, firstDue: nil, lastDone: nil, calendar: calendar) == nil)
    }

    @Test func managersAreAlertedTwoWeeksAheadAndDriversWhenOverdue() {
        let due = day(2026, 12, 10)
        #expect(ScheduledChecklists.alertDate(due: due, calendar: calendar) == day(2026, 11, 26))
        #expect(ScheduledChecklists.status(due: due, now: day(2026, 11, 25, hour: 23), calendar: calendar) == .later)
        #expect(ScheduledChecklists.status(due: due, now: day(2026, 11, 26, hour: 9), calendar: calendar) == .dueSoon)
        #expect(ScheduledChecklists.status(due: due, now: day(2026, 12, 9, hour: 23), calendar: calendar) == .dueSoon)
        #expect(ScheduledChecklists.status(due: due, now: day(2026, 12, 10, hour: 1), calendar: calendar) == .overdue)
    }

    @Test func aPlanOnlyAppliesToTheDueDateItWasMadeFor() {
        let state = ChecklistState(checklistLastDone: ["monthly": day(2026, 11, 10, hour: 15)])
        let current = ChecklistPlan(date: day(2026, 12, 4), forDue: day(2026, 12, 10))
        let entry = ScheduledChecklists.entry(for: checklist(.monthly), vehicle: truck(plans: ["monthly": current]),
                                              state: state, now: day(2026, 11, 30), calendar: calendar)
        #expect(entry?.plannedFor == day(2026, 12, 4))
        #expect(entry?.status == .dueSoon)

        let old = ChecklistPlan(date: day(2026, 11, 8), forDue: day(2026, 11, 10))
        let afterDone = ScheduledChecklists.entry(for: checklist(.monthly), vehicle: truck(plans: ["monthly": old]),
                                                  state: state, now: day(2026, 11, 30), calendar: calendar)
        #expect(afterDone?.plannedFor == nil)
    }

    @Test func everydayChecklistsAreNotScheduled() {
        #expect(ScheduledChecklists.entry(for: checklist(nil), vehicle: truck(), state: nil) == nil)
    }

    @Test func threeSkipsInARowIsOverdue() {
        #expect(!ScheduledChecklists.isSkippedTooOften(nil))
        #expect(!ScheduledChecklists.isSkippedTooOften(2))
        #expect(ScheduledChecklists.isSkippedTooOften(3))
    }

    @Test func oldStateDocumentsStillDecode() throws {
        let json = #"{"lastDone": {}}"#.data(using: .utf8)!
        let decoder = JSONDecoder()
        let state = try decoder.decode(ChecklistState.self, from: json)
        #expect(state.skips.isEmpty && state.checklistLastDone.isEmpty)
    }

    @Test func labels() {
        #expect(ScheduledChecklists.scheduleLabel(.monthly) == "Monthly")
        #expect(ScheduledChecklists.scheduleLabel(.every(14)) == "Every 14 days")
    }
}

struct VehicleSummaryTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func reminder(lastDaysAgo: Double, months: Int?, lastOdometer: Int, distance: Int?) -> Reminder {
        Reminder(serviceType: .oilChange, title: "", intervalDistance: distance, intervalMonths: months,
                 lastServiceDate: now.addingTimeInterval(-lastDaysAgo * 86_400), lastServiceOdometer: lastOdometer,
                 notificationsEnabled: true)
    }

    @Test func summaryGivesTheSameBadgeAsCheckingEveryReminder() {
        let reminders = [
            reminder(lastDaysAgo: 170, months: 6, lastOdometer: 10_000, distance: 50_000),  // date due soon
            reminder(lastDaysAgo: 10, months: 12, lastOdometer: 50_000, distance: 5_000),   // odometer overdue
        ]
        let odometer = 55_200
        let expected = reminders.map { $0.status(currentOdometer: odometer, unit: .miles, now: now) }.max()
        var summary = VehicleSummary()
        for (key, value) in VehicleSummaries.reminderChanges(reminders, current: nil) {
            switch key {
            case "summary.nextDueDate": summary.nextDueDate = value as? Date
            case "summary.nextDueOdometer": summary.nextDueOdometer = value as? Int
            case "summary.hasReminders": summary.hasReminders = value as? Bool
            default: break
            }
        }
        #expect(VehicleSummaries.reminderStatus(summary, odometer: odometer, unit: .miles, now: now) == expected)
        #expect(expected == .overdue)
    }

    @Test func noRemindersMeansNoBadge() {
        #expect(VehicleSummaries.reminderStatus(nil, odometer: 0, unit: .miles) == nil)
        #expect(VehicleSummaries.reminderStatus(VehicleSummary(hasReminders: false), odometer: 0, unit: .miles) == nil)
    }

    @Test func conditionFromSummary() {
        #expect(VehicleSummaries.condition(nil) == .ok)
        #expect(VehicleSummaries.condition(VehicleSummary(openDefects: 2, unsafeDefects: 0)) == .needsAttention)
        #expect(VehicleSummaries.condition(VehicleSummary(openDefects: 2, unsafeDefects: 1)) == .outOfService)
        // Only "fix whenever" problems: no flag.
        #expect(VehicleSummaries.condition(VehicleSummary(openDefects: 2, unsafeDefects: 0, minorDefects: 2)) == .ok)
        #expect(VehicleSummaries.condition(VehicleSummary(openDefects: 2, unsafeDefects: 0, minorDefects: 1)) == .needsAttention)
    }

    @Test func fixWheneverProblemsDontFlagTheTruck() {
        var whenever = openDefect(item: horn)
        whenever.priority = DefectPriority.whenever.rawValue
        #expect(whenever.isMinor)
        #expect(VehicleCondition(openDefects: [whenever]) == .ok)
        #expect(VehicleCondition(openDefects: [whenever, openDefect(item: lights)]) == .needsAttention)
        var unsafeWhenever = whenever
        unsafeWhenever.unsafe = true
        #expect(!unsafeWhenever.isMinor)
        #expect(VehicleCondition(openDefects: [unsafeWhenever]) == .outOfService)
        let changes = VehicleSummaries.defectChanges([whenever], openDefects: 1, unsafeDefects: 0, countMinor: true, minorDefects: nil)
        #expect(changes["summary.minorDefects"] as? Int == 1)
        #expect(VehicleSummaries.defectChanges([whenever], openDefects: 1, unsafeDefects: 0, countMinor: true, minorDefects: 1).isEmpty)
        #expect(VehicleSummaries.defectChanges([whenever], openDefects: 1, unsafeDefects: 0).isEmpty)
    }

    @Test func fixSoonProblemsBeingWorkedOnAreMinor() {
        var soon = openDefect(item: horn)
        soon.priority = DefectPriority.soon.rawValue
        #expect(!soon.isMinor)
        var working = soon
        working.inProgress = DefectProgress(since: .now, by: "m", byName: "Manager", note: nil)
        #expect(working.isMinor)
        #expect(VehicleCondition(openDefects: [working]) == .ok)
        #expect(VehicleCondition(openDefects: [working, soon]) == .needsAttention)
        #expect(soon.urgencyRank < working.urgencyRank)
        // Problems from before tags existed count as "fix soon".
        var untagged = working
        untagged.priority = nil
        #expect(untagged.isMinor)
        // More urgent problems still count while they're being worked on.
        var immediately = working
        immediately.priority = DefectPriority.immediately.rawValue
        #expect(!immediately.isMinor)
        var unsafe = working
        unsafe.unsafe = true
        #expect(!unsafe.isMinor)
        var whenever = soon
        whenever.priority = DefectPriority.whenever.rawValue
        #expect(DefectCounts([soon, unsafe, working, whenever, whenever]).summary
            == "2 problems · 1 unsafe · 1 being worked on · 2 fix whenever")
        #expect(DefectCounts([whenever]).summary == "1 fix whenever")
        #expect(DefectCounts([whenever]).flagged == 0)
    }

    @Test func onlyDriftedValuesAreRewritten() {
        let defects = [openDefect(item: horn), openDefect(item: lights, unsafe: true)]
        #expect(VehicleSummaries.defectChanges(defects, openDefects: 2, unsafeDefects: 1).isEmpty)
        let fixed = VehicleSummaries.defectChanges(defects, openDefects: 0, unsafeDefects: 1)
        #expect(fixed.count == 1)
        #expect(fixed["summary.openDefects"] as? Int == 2)
        let unchanged = VehicleSummaries.reminderChanges([], current: VehicleSummary(hasReminders: false))
        #expect(unchanged.isEmpty)
    }
}

struct ReadingScheduleTests {
    private func hoursChecklist(interval: Int = 250) -> ChecklistTemplate {
        var checklist = ChecklistTemplate(name: "250-Hour Service", items: [horn], vehicleIds: [], readingInterval: interval)
        checklist.id = "hours250"
        return checklist
    }

    private func chipper(reading: Int, plans: [String: ChecklistPlan]? = nil) -> Vehicle {
        var vehicle = Vehicle.new()
        vehicle.id = "chipper-1"
        vehicle.odometer = reading
        vehicle.readingUnit = "hr"
        vehicle.checklistPlans = plans
        return vehicle
    }

    @Test func dueAnIntervalAfterTheLastReading() {
        #expect(ScheduledChecklists.dueReading(interval: 250, lastReading: 1_000, current: 1_100) == 1_250)
        // Done a bit late: counted from when it was actually done.
        #expect(ScheduledChecklists.dueReading(interval: 250, lastReading: 1_262, current: 1_300) == 1_512)
    }

    @Test func neverDoneIsDueAtTheNextMultiple() {
        #expect(ScheduledChecklists.dueReading(interval: 250, lastReading: nil, current: 1_180) == 1_250)
        #expect(ScheduledChecklists.dueReading(interval: 250, lastReading: nil, current: 0) == 250)
        #expect(ScheduledChecklists.dueReading(interval: 250, lastReading: nil, current: 1_250) == 1_250)
    }

    @Test func managersAreAlerted60HoursAhead() {
        #expect(ScheduledChecklists.alertMargin(interval: 250, unit: .hours) == 60)
        #expect(ScheduledChecklists.readingStatus(due: 1_250, interval: 250, current: 1_189, unit: .hours) == .later)
        #expect(ScheduledChecklists.readingStatus(due: 1_250, interval: 250, current: 1_190, unit: .hours) == .dueSoon)
        #expect(ScheduledChecklists.readingStatus(due: 1_250, interval: 250, current: 1_250, unit: .hours) == .overdue)
        // A 50-hour service isn't due soon the moment it's done.
        #expect(ScheduledChecklists.readingStatus(due: 1_050, interval: 50, current: 1_000, unit: .hours) == .later)
        #expect(ScheduledChecklists.readingStatus(due: 1_050, interval: 50, current: 1_025, unit: .hours) == .dueSoon)
    }

    @Test func managersAreAlertedWithinATenthOfTheMiles() {
        #expect(ScheduledChecklists.alertMargin(interval: 5, unit: .miles) == 1)
        #expect(ScheduledChecklists.readingStatus(due: 45_000, interval: 5_000, current: 44_499, unit: .miles) == .later)
        #expect(ScheduledChecklists.readingStatus(due: 45_000, interval: 5_000, current: 44_500, unit: .miles) == .dueSoon)
    }

    @Test func remindersOnAnHourMeter() {
        func reminder(every hours: Int, notify: Bool = true) -> Reminder {
            Reminder(serviceType: .oilChange, title: "", intervalDistance: hours, intervalMonths: nil,
                     lastServiceDate: .now, lastServiceOdometer: 1_000, notificationsEnabled: notify)
        }
        let oil = reminder(every: 250)
        #expect(oil.status(currentOdometer: 1_000, unit: .hours) == .ok)
        #expect(oil.status(currentOdometer: 1_189, unit: .hours) == .ok)
        #expect(oil.status(currentOdometer: 1_190, unit: .hours) == .dueSoon)
        #expect(oil.status(currentOdometer: 1_250, unit: .hours) == .overdue)
        // Miles still count as due soon 500 ahead.
        #expect(oil.status(currentOdometer: 1_000, unit: .miles) == .dueSoon)
        #expect(reminder(every: 50).status(currentOdometer: 1_000, unit: .hours) == .ok)
        // The notification goes out at the same point.
        #expect(oil.hoursAlertReading(currentHours: 1_189) == nil)
        #expect(oil.hoursAlertReading(currentHours: 1_190) == 1_250)
        #expect(reminder(every: 250, notify: false).hoursAlertReading(currentHours: 1_190) == nil)
        // The fleet list's badge agrees when only the summary is loaded.
        let summary = VehicleSummary(nextDueOdometer: 1_250, hasReminders: true)
        #expect(VehicleSummaries.reminderStatus(summary, odometer: 1_189, unit: .hours) == .ok)
        #expect(VehicleSummaries.reminderStatus(summary, odometer: 1_190, unit: .hours) == .dueSoon)
    }

    @Test func entryUsesTheVehiclesOwnUnitAndReading() {
        let state = ChecklistState(checklistLastReading: ["hours250": 1_000])
        let entry = ScheduledChecklists.entry(for: hoursChecklist(), vehicle: chipper(reading: 1_232), state: state)
        #expect(entry?.dueReading == 1_250)
        #expect(entry?.due == nil)
        #expect(entry?.status == .dueSoon)
        #expect(entry?.unit == .hours)
        #expect(entry.map(ScheduledChecklists.statusText) == "Due at 1,250 hr (18 hr to go)")
    }

    @Test func overdueOnceTheReadingPassesAndPlansFollowTheDueReading() {
        let state = ChecklistState(checklistLastReading: ["hours250": 1_000])
        let plan = ChecklistPlan(date: .now, forReading: 1_250, byName: "Mia")
        let overdue = ScheduledChecklists.entry(for: hoursChecklist(), vehicle: chipper(reading: 1_262, plans: ["hours250": plan]), state: state)
        #expect(overdue?.status == .overdue)
        #expect(overdue?.plannedFor != nil)
        #expect(overdue.map(ScheduledChecklists.statusText) == "Overdue since 1,250 hr (now 1,262 hr)")
        // After it's done at 1,262 the next due reading is 1,512, so the old plan no longer applies.
        let done = ChecklistState(checklistLastReading: ["hours250": 1_262])
        let next = ScheduledChecklists.entry(for: hoursChecklist(), vehicle: chipper(reading: 1_270, plans: ["hours250": plan]), state: done)
        #expect(next?.dueReading == 1_512)
        #expect(next?.plannedFor == nil)
    }

    @Test func unitsAndLabels() {
        #expect(DistanceUnit.hours.readingName == "Hour meter")
        #expect(DistanceUnit.miles.readingName == "Odometer")
        #expect(!DistanceUnit.fleetOptions.contains(.hours))
        #expect(DistanceUnit.resolved("hr") == .hours)
        #expect(ScheduledChecklists.label(for: hoursChecklist(), unit: .hours) == "Every 250 hr")
        #expect(ChecklistTemplate(name: "Morning", items: [horn], vehicleIds: []).isScheduled == false)
        #expect(hoursChecklist().isScheduled)
    }

    @Test func oldStateAndChecklistsStillDecode() throws {
        let state = try JSONDecoder().decode(ChecklistState.self, from: Data(#"{"lastDone": {}}"#.utf8))
        #expect(state.checklistLastReading.isEmpty)
    }
}

struct BulkPassTests {
    private var weekly: ChecklistItem {
        var item = ChecklistItem(id: "grease", title: "Grease", requiresReading: false, readingLabel: "", unsafeIfFailed: false)
        item.frequency = .weekly
        return item
    }

    @Test func onlyRoutineUnansweredItemsCanBePassedInOneTap() {
        let items = [horn, lights, tires, weekly]           // routine, safety, needs a number, optional weekly
        #expect(InspectionPlanner.bulkPassable(items, answers: [:], openDefectsByItem: [:]).map(\.id) == ["horn"])
    }

    @Test func answeredItemsAndItemsWithOpenProblemsAreLeftAlone() {
        let mirrors = ChecklistItem(id: "mirrors", title: "Mirrors", requiresReading: false, readingLabel: "", unsafeIfFailed: false)
        let items = [horn, mirrors]
        let answers = ["horn": ItemAnswer(verdict: .fail)]
        #expect(InspectionPlanner.bulkPassable(items, answers: answers, openDefectsByItem: [:]).map(\.id) == ["mirrors"])
        #expect(InspectionPlanner.bulkPassable(items, answers: [:], openDefectsByItem: ["mirrors": openDefect(item: mirrors)]).map(\.id) == ["horn"])
    }
}

struct ElementBindingTests {
    private struct Row: Identifiable, Equatable {
        var id: String
        var on: Bool
    }

    @Test func readsAndWritesByIdNotPosition() {
        var rows = [Row(id: "a", on: false), Row(id: "b", on: false)]
        let array = Binding(get: { rows }, set: { rows = $0 })
        let b = elementBinding(array, rows[1])
        rows.insert(Row(id: "new", on: false), at: 0)      // "b" is now at a different position
        b.wrappedValue.on = true
        #expect(rows.first { $0.id == "b" }?.on == true)
        #expect(rows.first { $0.id == "a" }?.on == false)
    }

    @Test func aDeletedElementDoesNotCrash() {
        var rows = [Row(id: "a", on: true)]
        let array = Binding(get: { rows }, set: { rows = $0 })
        let binding = elementBinding(array, rows[0])
        rows.removeAll()
        #expect(binding.wrappedValue == Row(id: "a", on: true))   // last known value
        binding.wrappedValue.on = false                          // ignored
        #expect(rows.isEmpty)
    }
}

struct AccessTests {
    private func member(_ id: String, _ role: FleetRole, kind: String? = nil, can: [String: Bool]? = nil) -> Member {
        var member = Member(role: role, displayName: id, seesAllVehicles: true, kind: kind, can: can)
        member.id = id
        return member
    }

    @Test func rolesComeWithTheirAbilities() {
        #expect(Ability.allCases.allSatisfy { member("a", .manager).allows($0) })
        #expect(Ability.allCases.allSatisfy { !member("a", .driver).allows($0) })
        let mechanic = member("a", .driver, kind: "mechanic")
        #expect(mechanic.allows(.closeProblems) && mechanic.allows(.logServices) && !mechanic.allows(.seeCosts) && !mechanic.allows(.invite))
        // A role from a newer version of the app gets no more than a driver.
        #expect(member("a", .driver, kind: "somethingNew").level == .driver)
        #expect(member("a", .manager, kind: "mechanic").level == .manager)
    }

    @Test func switchesChangeOneAbility() {
        let manager = member("a", .manager, can: ["seeCosts": false])
        #expect(!manager.allows(.seeCosts) && manager.allows(.approve))
        let driver = member("a", .driver, can: ["closeProblems": true])
        #expect(driver.allows(.closeProblems) && !driver.allows(.approve))
        #expect(!member("a", .driver, kind: "viewer", can: ["editTrucks": true]).allows(.editTrucks))
    }

    @Test func ownersAreNamedOrTheCreator() {
        let boss = member("boss", .manager), second = member("second", .manager), driver = member("dan", .driver)
        var fleet = Fleet(name: "Acme", createdBy: "boss")
        #expect(fleet.isOwner(boss, members: [boss, second]) && !fleet.isOwner(second, members: [boss, second]))
        // The creator has left and nobody was named: managers stand in.
        #expect(fleet.isOwner(second, members: [second, driver]) && !fleet.isOwner(driver, members: [second, driver]))
        #expect(!fleet.isOwner(second, members: nil))
        fleet.ownerUids = ["second"]
        #expect(!fleet.isOwner(boss, members: [boss, second]) && fleet.isOwner(second, members: [boss, second]))
    }

    @Test @MainActor func theLastOwnerCantLeaveOthersBehind() {
        let boss = member("boss", .manager), second = member("second", .manager)
        let fleet = Fleet(name: "Acme", createdBy: "boss")
        #expect(SessionModel.isOnlyOwner("boss", of: fleet, members: [boss, second]))
        #expect(!SessionModel.isOnlyOwner("second", of: fleet, members: [boss, second]))
        #expect(!SessionModel.isOnlyOwner("boss", of: fleet, members: [boss]))
    }
}
