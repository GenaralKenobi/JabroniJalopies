import Foundation

enum ItemVerdict: String, Codable, Equatable {
    case pass
    case fail
}

/// What a driver entered for one checklist item.
struct ItemAnswer: Codable, Equatable {
    var verdict: ItemVerdict?
    /// Raw text of the number reading, if the item asks for one.
    var reading: String = ""
    /// Description of the problem (new defects).
    var details: String = ""
    /// Note when confirming or reporting an existing defect fixed.
    var note: String = ""
    /// Photos taken for this item, by photo id.
    var photoIds: [String] = []
    /// The tag for a new problem (failed items that aren't safety items). Defaults to "Fix soon".
    var priority: DefectPriority? = nil
}

/// Turns a completed checklist into the records to save: the inspection itself,
/// new defects, and updates to defects that were already open.
struct InspectionPlan {
    struct NewDefect {
        var id: String
        var defect: Defect
    }

    struct DefectUpdate {
        var defectId: String
        var event: DefectEvent
        /// Set when a driver reports an existing defect as fixed.
        var newStatus: DefectStatus?
        /// Photos added to an existing defect.
        var photoIds: [String]
    }

    var inspectionId: String
    var inspection: Inspection
    var newDefects: [NewDefect]
    var defectUpdates: [DefectUpdate]
    /// Titles of failed items that make the vehicle unsafe to drive.
    var unsafeItems: [String]

    var recordCount: Int { 1 + newDefects.count }
}

enum InspectionValidationError: Equatable, LocalizedError {
    case unanswered([String])
    case missingReading([String])
    case missingFixNote([String])
    case missingDescription([String])
    case nothingAnswered

    var errorDescription: String? {
        switch self {
        case .nothingAnswered: "Answer at least one item, or cancel the checklist."
        case .unanswered(let items): "Mark pass or fail for: \(items.joined(separator: ", "))."
        case .missingReading(let items): "Enter a number for: \(items.joined(separator: ", "))."
        case .missingFixNote(let items): "Add a note explaining why these look fixed: \(items.joined(separator: ", "))."
        case .missingDescription(let items): "Describe the problem for: \(items.joined(separator: ", "))."
        }
    }
}

enum InspectionPlanner {
    /// The odometer / hour-meter reading every checklist asks for.
    enum ReadingCheck: Equatable {
        case missing
        /// Lower than the vehicle's last reading: usually a typo, so the driver confirms it.
        case lower(current: Int)
        /// Far more than the vehicle could have covered since: probably an extra digit.
        case high(current: Int)
        case ok(Int)

        var isUnlikely: Bool {
            switch self {
            case .lower, .high: true
            case .missing, .ok: false
            }
        }
    }

    /// The most a reading could reasonably have gone up since the last one, however hard the
    /// vehicle was used. Anything past it is probably an extra digit.
    static func believableIncrease(unit: DistanceUnit, lastReadingAt: Date?, now: Date = .now) -> Int {
        let (least, perDay, most) = switch unit {
        case .hours: (50, 24, 5_000)
        case .kilometers: (3_000, 1_200, 80_000)
        case .miles: (2_000, 750, 50_000)
        }
        guard let lastReadingAt else { return most }
        let days = max(0, (now.timeIntervalSince(lastReadingAt) / 86_400).rounded(.up))
        return Int(min(Double(most), max(Double(least), Double(perDay) * days)))
    }

    /// "5,290 mi is 47,610 mi less than the last reading (52,900 mi). Is this right?" for an
    /// unlikely reading; nil for a fine one.
    static func readingQuestion(_ text: String, check: ReadingCheck, unit: DistanceUnit) -> String? {
        guard let value = NumberParsing.int(text) else { return nil }
        let current: Int, word: String
        switch check {
        case .lower(let last): (current, word) = (last, "less")
        case .high(let last): (current, word) = (last, "more")
        case .missing, .ok: return nil
        }
        return "\(Formatting.distance(value, unit: unit)) is \(Formatting.distance(abs(value - current), unit: unit)) \(word) than the last reading (\(Formatting.distance(current, unit: unit))). Is this right?"
    }

    /// The reading is required on the first checklist each week (Monday to Sunday) for a truck,
    /// like a weekly item, and always on checklists due by hours or miles.
    static func readingRequired(lastReadingAt: Date?, readingBasedChecklist: Bool, now: Date = .now,
                                calendar: Calendar = .current) -> Bool {
        readingBasedChecklist || PeriodicSchedule.isDue(ItemFrequency.weekly, lastDone: lastReadingAt, now: now, calendar: calendar)
    }

    static func checkReading(_ text: String, current: Int, unit: DistanceUnit = .miles,
                             lastReadingAt: Date? = nil, now: Date = .now) -> ReadingCheck {
        guard let value = NumberParsing.int(text) else { return .missing }
        if value < current { return .lower(current: current) }
        // A truck still at 0 has never had a real reading to compare with.
        if current > 0, value - current > believableIncrease(unit: unit, lastReadingAt: lastReadingAt, now: now) {
            return .high(current: current)
        }
        return .ok(value)
    }

    /// Failing a safety item (or tagging a problem unsafe) takes the truck off the road, so it
    /// has to say what's wrong.
    static func needsDescription(_ item: ChecklistItem, answer: ItemAnswer?, existing: Defect?) -> Bool {
        guard existing == nil, let answer, answer.verdict == .fail else { return false }
        return (item.unsafeIfFailed || answer.priority == .unsafe) && answer.details.trimmed.isEmpty
    }

    /// What an item still needs before the checklist can be submitted; nil when it's ready.
    static func problem(with item: ChecklistItem, answer: ItemAnswer?, existing: Defect?) -> String? {
        guard let answer, let verdict = answer.verdict else { return "Mark pass or fail." }
        if item.requiresReading && NumberParsing.decimal(answer.reading) == nil { return "Enter a number." }
        if existing != nil && verdict == .pass && answer.note.trimmed.isEmpty { return "Say why it looks fixed." }
        if needsDescription(item, answer: answer, existing: existing) {
            return "Describe the problem, so your manager knows why it isn't safe."
        }
        return nil
    }

    struct Person {
        var uid: String
        var name: String
    }

    /// Items a driver can pass in one tap: routine ones they haven't answered yet. Safety
    /// items, items that need a number, items with an open problem, and optional repeating
    /// items are left for a deliberate answer.
    static func bulkPassable(_ items: [ChecklistItem], answers: [String: ItemAnswer],
                             openDefectsByItem: [String: Defect]) -> [ChecklistItem] {
        items.filter { item in
            answers[item.id]?.verdict == nil
                && !item.unsafeIfFailed
                && !item.requiresReading
                && openDefectsByItem[item.id] == nil
                && !isOptional(item)
        }
    }

    /// Repeating (weekly, monthly, every N days) items are optional: a driver can skip one,
    /// and a skipped item isn't recorded as done, so it keeps appearing until someone does it.
    static func isOptional(_ item: ChecklistItem) -> Bool { item.frequency != nil }

    /// The items that go into the saved checklist: every required item, plus the repeating
    /// items the driver answered. Skipped repeating items are left out entirely.
    static func itemsToSubmit(_ items: [ChecklistItem], answers: [String: ItemAnswer]) -> [ChecklistItem] {
        items.filter { !isOptional($0) || answers[$0.id]?.verdict != nil }
    }

    /// Repeating items the driver left unanswered.
    static func skippedItems(_ items: [ChecklistItem], answers: [String: ItemAnswer]) -> [ChecklistItem] {
        items.filter { isOptional($0) && answers[$0.id]?.verdict == nil }
    }

    static func validate(
        template: ChecklistTemplate,
        answers: [String: ItemAnswer],
        openDefectsByItem: [String: Defect]
    ) -> InspectionValidationError? {
        if template.items.isEmpty { return .nothingAnswered }
        let unanswered = template.items.filter { answers[$0.id]?.verdict == nil }.map(\.title)
        if !unanswered.isEmpty { return .unanswered(unanswered) }

        let missingReading = template.items.filter {
            $0.requiresReading && NumberParsing.decimal(answers[$0.id]?.reading ?? "") == nil
        }.map(\.title)
        if !missingReading.isEmpty { return .missingReading(missingReading) }

        let missingNote = template.items.filter { item in
            openDefectsByItem[item.id] != nil
                && answers[item.id]?.verdict == .pass
                && (answers[item.id]?.note.trimmed.isEmpty ?? true)
        }.map(\.title)
        if !missingNote.isEmpty { return .missingFixNote(missingNote) }

        let missingDescription = template.items.filter {
            needsDescription($0, answer: answers[$0.id], existing: openDefectsByItem[$0.id])
        }.map(\.title)
        if !missingDescription.isEmpty { return .missingDescription(missingDescription) }

        return nil
    }

    static func plan(
        template: ChecklistTemplate,
        answers: [String: ItemAnswer],
        openDefectsByItem: [String: Defect],
        person: Person,
        odometer: Int?,
        now: Date = .now,
        makeId: () -> String = { UUID().uuidString }
    ) -> InspectionPlan {
        var results: [InspectionResult] = []
        var newDefects: [InspectionPlan.NewDefect] = []
        var updates: [InspectionPlan.DefectUpdate] = []
        var unsafeItems: [String] = []
        let inspectionId = makeId()

        for item in template.items {
            let answer = answers[item.id] ?? ItemAnswer()
            let passed = answer.verdict == .pass
            var result = InspectionResult(
                itemId: item.id, title: item.title, passed: passed,
                reading: item.requiresReading ? NumberParsing.decimal(answer.reading) : nil,
                readingLabel: item.requiresReading ? item.readingLabel : nil,
                note: nil, defectId: nil)

            if let existing = openDefectsByItem[item.id], let existingId = existing.id {
                // The item already has an open defect: confirm it or report it fixed.
                result.defectId = existingId
                let note = answer.note.trimmed.isEmpty ? nil : answer.note.trimmed
                result.note = note
                if passed {
                    updates.append(.init(
                        defectId: existingId,
                        event: DefectEvent(type: .reportedFixed, by: person.uid, byName: person.name, at: now, note: note),
                        newStatus: .reportedFixed, photoIds: answer.photoIds))
                } else {
                    updates.append(.init(
                        defectId: existingId,
                        event: DefectEvent(type: .confirmed, by: person.uid, byName: person.name, at: now, note: note),
                        newStatus: existing.status == .reportedFixed ? .open : nil,
                        photoIds: answer.photoIds))
                    if existing.unsafe || item.unsafeIfFailed { unsafeItems.append(item.title) }
                }
            } else if !passed {
                let defectId = makeId()
                let details = answer.details.trimmed
                result.defectId = defectId
                result.note = details.isEmpty ? nil : details
                var photos: [String: DefectPhoto] = [:]
                for photoId in answer.photoIds {
                    photos[photoId] = DefectPhoto(status: .pending, path: nil, addedBy: person.uid,
                                                  addedByName: person.name, addedAt: now, byteCount: nil)
                }
                // Safety items are always "unsafe to drive"; others take the driver's tag.
                let priority: DefectPriority = item.unsafeIfFailed ? .unsafe : (answer.priority ?? .soon)
                var defect = Defect(
                    itemId: item.id, title: item.title, details: details, unsafe: priority == .unsafe,
                    status: .open, resolution: nil, reportedBy: person.uid, reportedByName: person.name,
                    reportedAt: now, inspectionId: inspectionId, closedAt: nil, closedBy: nil, closedByName: nil,
                    history: [DefectEvent(type: .reported, by: person.uid, byName: person.name, at: now,
                                          note: details.isEmpty ? nil : details)],
                    photos: photos, expireAt: nil, updatedAt: now)
                defect.priority = priority.rawValue
                newDefects.append(.init(id: defectId, defect: defect))
                if priority == .unsafe { unsafeItems.append(item.title) }
            }
            results.append(result)
        }

        let inspection = Inspection(
            checklistId: template.id ?? "", checklistName: template.name,
            performedBy: person.uid, performedByName: person.name, completedAt: now,
            odometer: odometer, results: results,
            failedCount: results.filter { !$0.passed }.count,
            unsafe: !unsafeItems.isEmpty, expireAt: Retention.expiry(from: now))

        return InspectionPlan(inspectionId: inspectionId, inspection: inspection, newDefects: newDefects,
                              defectUpdates: updates, unsafeItems: unsafeItems)
    }
}
