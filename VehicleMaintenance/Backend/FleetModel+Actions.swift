import FirebaseFirestore
import FirebaseStorage
import Foundation

// All writes go to Firestore's local cache first and sync in the background,
// so every action here works offline unless it says otherwise.

extension FleetModel {
    // MARK: Fleet

    func renameFleet(_ name: String) {
        let batch = FS.db.batch()
        batch.updateData(["name": name.trimmed], forDocument: FS.fleet(fleetId))
        batch.setData(["fleetName": name.trimmed], forDocument: FS.memberships(uid).document(fleetId), merge: true)
        commitInBackground(batch, "Renaming fleet")
    }

    func setPhotosEnabled(_ enabled: Bool) {
        let batch = FS.db.batch()
        batch.updateData(["photosEnabled": enabled], forDocument: FS.fleet(fleetId))
        commitInBackground(batch, "Updating photo setting")
    }

    func setDistanceUnit(_ unit: DistanceUnit) {
        let batch = FS.db.batch()
        batch.updateData(["distanceUnit": unit.rawValue], forDocument: FS.fleet(fleetId))
        commitInBackground(batch, "Changing distance unit")
    }

    /// Checklist reminder for everyone in the fleet: time ("HH:mm") and weekdays
    /// (1 = Sunday … 7 = Saturday). A nil time turns it off.
    func setChecklistReminder(time: String?, days: [Int]) {
        let batch = FS.db.batch()
        if let time {
            batch.updateData(["checklistReminderTime": time, "checklistReminderDays": days.sorted()],
                             forDocument: FS.fleet(fleetId))
        } else {
            batch.updateData(["checklistReminderTime": FieldValue.delete()], forDocument: FS.fleet(fleetId))
        }
        commitInBackground(batch, "Updating checklist reminder")
    }

    /// Bumps the estimated record count. Written on its own (never in the same batch
    /// as a checklist) so a counter problem can never cause real records to be rejected.
    func bumpRecordCount(_ count: Int) {
        guard count != 0, canContribute else { return }
        FS.fleet(fleetId).updateData(["usage.recordCount": FieldValue.increment(Int64(count))]) { _ in
            // It's only an estimate; nothing to tell the user.
        }
    }

    // MARK: Vehicles

    /// Adds a vehicle (managers). Returns its id.
    @discardableResult
    func add(_ vehicle: Vehicle) throws -> String {
        let ref = FS.vehicles(fleetId).document()
        var vehicle = vehicle
        // A new truck has nothing open, so phones don't need to load anything to check.
        vehicle.summary = VehicleSummary(openDefects: 0, unsafeDefects: 0, pendingServices: 0, hasReminders: false)
        let batch = FS.db.batch()
        try batch.setData(from: vehicle, forDocument: ref)
        commitInBackground(batch, "Adding vehicle")
        return ref.documentID
    }

    /// Saves edits from the vehicle form. Only the form's fields are written, so
    /// changes made meanwhile by others (odometer, specs, driver assignments) are kept.
    func update(_ edited: Vehicle, from original: Vehicle) {
        guard let id = original.id else { return }
        var fields: [AnyHashable: Any] = [
            "name": edited.name,
            "make": edited.make,
            "model": edited.model,
            "year": edited.year,
            "vin": edited.vin,
            "licensePlate": edited.licensePlate,
        ]
        if let photo = edited.photo {
            fields["photo"] = photo
        } else {
            fields["photo"] = FieldValue.delete()
        }
        if let readingUnit = edited.readingUnit {
            fields["readingUnit"] = readingUnit
        } else {
            fields["readingUnit"] = FieldValue.delete()
        }
        if let contact = edited.serviceContact, !contact.isEmpty, let encoded = try? FS.encode(contact) {
            fields["serviceContact"] = encoded
        } else {
            fields["serviceContact"] = FieldValue.delete()
        }
        if edited.odometer != original.odometer {
            fields["odometer"] = edited.odometer
            fields["odometerUpdatedAt"] = FieldValue.serverTimestamp()
            fields["odometerUpdatedBy"] = uid
        }
        let batch = FS.db.batch()
        batch.updateData(fields, forDocument: FS.vehicle(fleetId, id))
        commitInBackground(batch, "Saving vehicle")
    }

    /// Moves a vehicle to Recently Deleted, with all of its records. Works offline.
    func delete(_ vehicle: Vehicle) {
        guard let id = vehicle.id else { return }
        let batch = FS.db.batch()
        batch.updateData([
            "deletedBy": uid,
            "deletedByName": myName,
            "deletedAt": FieldValue.serverTimestamp(),
        ], forDocument: FS.vehicle(fleetId, id))
        commitInBackground(batch, "Deleting \(vehicle.displayName)")
        NoticeCenter.shared.show("\(vehicle.displayName) moved to Recently Deleted") { [weak self] in
            self?.restore(vehicle)
        }
    }

    func restore(_ vehicle: Vehicle) {
        guard let id = vehicle.id else { return }
        let batch = FS.db.batch()
        batch.updateData([
            "deletedBy": FieldValue.delete(),
            "deletedByName": FieldValue.delete(),
            "deletedAt": FieldValue.delete(),
        ], forDocument: FS.vehicle(fleetId, id))
        commitInBackground(batch, "Restoring \(vehicle.displayName)")
    }

    /// Erases vehicles deleted over 30 days ago, on whichever owner's phone opens the app
    /// next with signal. Quiet: whatever isn't finished is tried again next time.
    func eraseExpiredVehicles() {
        guard isOwner, !isErasing, ConnectivityMonitor.shared.isOnline, !expiredVehicles.isEmpty else { return }
        isErasing = true
        // Once each while the app is open, so a refused one isn't tried over and over.
        let ids = expiredVehicles.compactMap(\.id).filter { eraseTried.insert($0).inserted }
        Task {
            for id in ids {
                try? await FleetDeleter.eraseDeletedVehicle(fleetId: fleetId, vehicleId: id)
            }
            isErasing = false
        }
    }

    /// Drivers and managers can record the odometer.
    func updateOdometer(of vehicle: Vehicle, to value: Int) {
        guard let id = vehicle.id else { return }
        let batch = FS.db.batch()
        batch.updateData([
            "odometer": value,
            "odometerUpdatedAt": FieldValue.serverTimestamp(),
            "odometerUpdatedBy": uid,
        ], forDocument: FS.vehicle(fleetId, id))
        commitInBackground(batch, "Updating odometer")
    }

    func updateSpecs(of vehicleId: String, to sections: [SpecSection]) throws {
        let batch = FS.db.batch()
        batch.updateData(["specSections": try FS.encode(sections)], forDocument: FS.vehicle(fleetId, vehicleId))
        commitInBackground(batch, "Saving specs")
    }

    // MARK: Members and visibility

    func updateMyProfile(_ profile: ProfileDraft) {
        let batch = FS.db.batch()
        batch.updateData([
            "displayName": profile.displayName.trimmed,
            "updatedAt": FieldValue.serverTimestamp(),
        ], forDocument: FS.members(fleetId).document(uid))
        // Email and phone live in the private contacts record (only you and managers can read it).
        batch.setData(["email": email, "phone": profile.phone.trimmed],
                      forDocument: FS.contacts(fleetId).document(uid), merge: true)
        commitInBackground(batch, "Saving profile")
    }

    /// Owners only. A new role starts with that role's usual abilities.
    func setLevel(_ level: AccessLevel, for member: Member) throws {
        guard let memberId = member.id, let fleet, level != self.level(of: member) else { return }
        let others = owners.compactMap(\.id).filter { $0 != memberId }
        if level != .owner, others.isEmpty, self.level(of: member) == .owner {
            throw AppError("A fleet needs at least one owner. Make someone else an owner first.")
        }
        let batch = FS.db.batch()
        batch.updateData([
            "role": level.role.rawValue,
            "kind": level.kind.map { $0 as Any } ?? FieldValue.delete(),
            "can": FieldValue.delete(),
        ], forDocument: FS.members(fleetId).document(memberId))
        let ownersAfter = level == .owner ? others + [memberId] : others
        if Set(ownersAfter) != Set(fleet.owners) {
            batch.updateData(["ownerUids": ownersAfter], forDocument: FS.fleet(fleetId))
        }
        commitInBackground(batch, "Changing role")
    }

    /// Owners only. Stores only what differs from the person's role, so the role stays the starting point.
    func setAbility(_ ability: Ability, _ on: Bool, for member: Member) {
        guard let memberId = member.id else { return }
        let batch = FS.db.batch()
        batch.updateData(["can.\(ability.rawValue)": on == member.level.includes(ability) ? FieldValue.delete() : on],
                         forDocument: FS.members(fleetId).document(memberId))
        commitInBackground(batch, "Changing what \(member.displayName) can do")
    }

    func resetAbilities(of member: Member) {
        guard let memberId = member.id else { return }
        let batch = FS.db.batch()
        batch.updateData(["can": FieldValue.delete()], forDocument: FS.members(fleetId).document(memberId))
        commitInBackground(batch, "Changing what \(member.displayName) can do")
    }

    /// Only owners hand out more than a driver or viewer can do. Owners are named after they've joined.
    var invitableLevels: [AccessLevel] {
        isOwner ? [.manager, .mechanic, .driver, .viewer] : [.driver, .viewer]
    }

    /// Owners can remove anyone; managers who can invite can remove anyone but other managers.
    func canRemove(_ member: Member) -> Bool {
        isOwner || (isManager && can(.invite) && member.role != .manager)
    }

    func setSeesAllVehicles(_ seesAll: Bool, for member: Member) {
        guard let memberId = member.id else { return }
        let batch = FS.db.batch()
        batch.updateData(["seesAllVehicles": seesAll], forDocument: FS.members(fleetId).document(memberId))
        commitInBackground(batch, "Changing vehicle access")
    }

    func setAssigned(_ assigned: Bool, member memberId: String, vehicle vehicleId: String) {
        let batch = FS.db.batch()
        batch.updateData([
            "assignedUids": assigned ? FieldValue.arrayUnion([memberId]) : FieldValue.arrayRemove([memberId]),
        ], forDocument: FS.vehicle(fleetId, vehicleId))
        commitInBackground(batch, "Changing vehicle assignment")
    }

    func remove(_ member: Member) throws {
        guard let memberId = member.id else { return }
        if member.role == .manager, managers.count <= 1 {
            throw AppError("A fleet needs at least one manager.")
        }
        let batch = FS.db.batch()
        if let named = fleet?.ownerUids, named.contains(memberId) {
            batch.updateData(["ownerUids": FieldValue.arrayRemove([memberId])], forDocument: FS.fleet(fleetId))
        }
        batch.deleteDocument(FS.contacts(fleetId).document(memberId))
        batch.deleteDocument(FS.members(fleetId).document(memberId))
        for vehicle in vehicles where vehicle.assignedUids.contains(memberId) || vehicle.contentsEditorUid == memberId {
            guard let vehicleId = vehicle.id else { continue }
            var fields: [AnyHashable: Any] = ["assignedUids": FieldValue.arrayRemove([memberId])]
            if vehicle.contentsEditorUid == memberId {
                fields["contentsEditorUid"] = FieldValue.delete()
                fields["contentsEditorName"] = FieldValue.delete()
            }
            batch.updateData(fields, forDocument: FS.vehicle(fleetId, vehicleId))
        }
        commitInBackground(batch, "Removing member")
    }

    // MARK: Invites

    func invite(email: String, level: AccessLevel) throws -> Invite {
        let normalized = email.trimmed.lowercased()
        guard normalized.contains("@"), normalized.contains(".") else { throw AppError("Enter a valid email address.") }
        if contacts.values.contains(where: { $0.email == normalized }) {
            throw AppError("\(normalized) is already in this fleet.")
        }
        if invites.contains(where: { $0.email == normalized }) {
            throw AppError("\(normalized) has already been invited.")
        }
        let invite = Invite(fleetId: fleetId, fleetName: fleet?.name ?? "", email: normalized, role: level.role,
                            kind: level.kind, invitedBy: uid, invitedByName: myName, status: .pending)
        let batch = FS.db.batch()
        try batch.setData(from: invite, forDocument: FS.invites.document())
        commitInBackground(batch, "Sending invite")
        return invite
    }

    func revoke(_ invite: Invite) {
        guard let id = invite.id else { return }
        let batch = FS.db.batch()
        batch.updateData(["status": InviteStatus.revoked.rawValue, "respondedAt": FieldValue.serverTimestamp()],
                         forDocument: FS.invites.document(id))
        commitInBackground(batch, "Revoking invite")
    }

    // MARK: Reminders (managers)

    func save(_ reminder: Reminder, vehicleId: String) throws {
        let ref = reminder.id.map { FS.reminders(fleetId, vehicleId).document($0) } ?? FS.reminders(fleetId, vehicleId).document()
        let batch = FS.db.batch()
        try batch.setData(from: reminder, forDocument: ref)
        commitInBackground(batch, "Saving reminder")
    }

    func delete(_ reminder: Reminder, vehicleId: String) {
        guard let id = reminder.id else { return }
        let batch = FS.db.batch()
        batch.deleteDocument(FS.reminders(fleetId, vehicleId).document(id))
        commitInBackground(batch, "Deleting reminder")
    }

    // MARK: Service records

    /// Entries from people who don't need approval count immediately; others wait for sign-off.
    func logService(_ draft: ServiceRecord, cost: Double?, vehicle: Vehicle) throws {
        guard let vehicleId = vehicle.id else { return }
        var record = draft
        let ref = record.id.map { FS.services(fleetId, vehicleId).document($0) } ?? FS.services(fleetId, vehicleId).document()
        let isNew = record.id == nil
        if isNew {
            record.createdBy = uid
            record.createdByName = myName
            record.status = servicesCountImmediately ? .approved : .pending
            if servicesCountImmediately {
                record.reviewedBy = uid
                record.reviewedByName = myName
                record.reviewedAt = .now
            }
        }
        record.expireAt = Retention.expiry(from: record.date)

        let batch = FS.db.batch()
        try batch.setData(from: record, forDocument: ref)
        if canEditCosts {
            let costRef = FS.costs(fleetId, vehicleId).document(ref.documentID)
            if let cost {
                try batch.setData(from: ServiceCost(amount: cost, expireAt: record.expireAt), forDocument: costRef)
            } else if !isNew {
                // The manager cleared the cost.
                batch.deleteDocument(costRef)
            }
        }
        if record.status == .approved {
            applyApprovedService(record, vehicle: vehicle, in: batch)
        }
        commitInBackground(batch, "Saving service record")
        if isNew {
            bumpRecordCount(1)
            if record.status == .pending { adjustSummary(of: .vehicle(vehicleId), ["pendingServices": 1]) }
        }
    }

    func approve(_ record: ServiceRecord, vehicle: Vehicle, cost: Double?, note: String) throws {
        guard let vehicleId = vehicle.id, let id = record.id else { return }
        var approved = record
        approved.status = .approved
        approved.reviewedBy = uid
        approved.reviewedByName = myName
        approved.reviewedAt = .now
        approved.reviewNote = note.trimmed.isEmpty ? nil : note.trimmed

        let batch = FS.db.batch()
        try batch.setData(from: approved, forDocument: FS.services(fleetId, vehicleId).document(id))
        if let cost {
            try batch.setData(from: ServiceCost(amount: cost, expireAt: record.expireAt),
                              forDocument: FS.costs(fleetId, vehicleId).document(id))
        }
        applyApprovedService(approved, vehicle: vehicle, in: batch)
        commitInBackground(batch, "Approving service")
        if record.status == .pending { adjustSummary(of: .vehicle(vehicleId), ["pendingServices": -1]) }
    }

    func reject(_ record: ServiceRecord, vehicleId: String, note: String) {
        guard let id = record.id else { return }
        let batch = FS.db.batch()
        batch.updateData([
            "status": ServiceStatus.rejected.rawValue,
            "reviewedBy": uid,
            "reviewedByName": myName,
            "reviewedAt": FieldValue.serverTimestamp(),
            "reviewNote": note.trimmed,
        ], forDocument: FS.services(fleetId, vehicleId).document(id))
        commitInBackground(batch, "Rejecting service")
        if record.status == .pending { adjustSummary(of: .vehicle(vehicleId), ["pendingServices": -1]) }
    }

    func delete(_ record: ServiceRecord, vehicleId: String) {
        guard let id = record.id else { return }
        let batch = FS.db.batch()
        batch.deleteDocument(FS.services(fleetId, vehicleId).document(id))
        if isOwner || canEditCosts {
            batch.deleteDocument(FS.costs(fleetId, vehicleId).document(id))
        }
        commitInBackground(batch, "Deleting service record")
        if record.status == .pending { adjustSummary(of: .vehicle(vehicleId), ["pendingServices": -1]) }
    }

    /// An approved service resets matching reminders and advances the odometer.
    func applyApprovedService(_ record: ServiceRecord, vehicle: Vehicle, in batch: WriteBatch) {
        guard let vehicleId = vehicle.id else { return }
        let calendar = Calendar.current
        for reminder in reminders[vehicleId] ?? []
        where reminder.matches(serviceType: record.serviceType, title: record.title)
            && calendar.startOfDay(for: record.date) >= calendar.startOfDay(for: reminder.lastServiceDate) {
            guard let reminderId = reminder.id else { continue }
            batch.updateData([
                "lastServiceDate": record.date,
                "lastServiceOdometer": record.odometer,
            ], forDocument: FS.reminders(fleetId, vehicleId).document(reminderId))
        }
        if record.odometer > vehicle.odometer {
            batch.updateData([
                "odometer": record.odometer,
                "odometerUpdatedAt": FieldValue.serverTimestamp(),
                "odometerUpdatedBy": uid,
            ], forDocument: FS.vehicle(fleetId, vehicleId))
        }
    }

    // MARK: Checklists (managers)

    func save(_ checklist: ChecklistTemplate) throws {
        var updated = checklist
        updated.updatedAt = .now
        let ref = checklist.id.map { FS.checklists(fleetId).document($0) } ?? FS.checklists(fleetId).document()
        let batch = FS.db.batch()
        try batch.setData(from: updated, forDocument: ref)
        commitInBackground(batch, "Saving checklist")
    }

    func delete(_ checklist: ChecklistTemplate) {
        guard let id = checklist.id else { return }
        let batch = FS.db.batch()
        batch.deleteDocument(FS.checklists(fleetId).document(id))
        commitInBackground(batch, "Deleting checklist")
    }

    // MARK: Inspections and defects

    /// Saves a completed checklist. The text records are written in one batch so
    /// a problem is flagged as soon as any signal is available; photos are queued
    /// separately and attach whenever they finish uploading.
    func submit(_ plan: InspectionPlan, vehicle: Vehicle, odometer: Int?, photos: [String: Data],
                repeatingItemIds: [String] = [], skippedItemIds: [String] = [],
                scheduledChecklistId: String? = nil, correctsReading: Bool = false) throws {
        guard let vehicleId = vehicle.id else { return }

        // 1. The checklist and any new defects, together. These are new documents the
        //    driver is always allowed to create, so this write can't be rejected by
        //    anything that changed while the phone was offline.
        let records = FS.db.batch()
        try records.setData(from: plan.inspection, forDocument: FS.inspections(fleetId, vehicleId).document(plan.inspectionId))
        for newDefect in plan.newDefects {
            try records.setData(from: newDefect.defect, forDocument: FS.defects(fleetId, vehicleId).document(newDefect.id))
        }
        commitInBackground(records, "Saving checklist")

        // 2. Updates to existing defects, each on its own: a manager may have closed one
        //    while this phone was offline, and that must not lose the checklist above.
        for update in plan.defectUpdates {
            var fields: [AnyHashable: Any] = [
                "history": FieldValue.arrayUnion([try FS.encode(update.event)]),
                "updatedAt": Date.now,
            ]
            if let status = update.newStatus {
                fields["status"] = status.rawValue
            }
            for photoId in update.photoIds {
                fields["photos.\(photoId)"] = try FS.encode(pendingPhoto())
            }
            let defectTitle = plan.inspection.results.first { $0.defectId == update.defectId }?.title ?? "a defect"
            FS.defects(fleetId, vehicleId).document(update.defectId).updateData(fields) { error in
                MainActor.assumeIsolated {
                    guard let error else { return }
                    if error.isPermissionDenied {
                        ErrorCenter.shared.message = "Your checklist was saved, but \"\(defectTitle)\" had already been closed by a manager. If the problem is still there, report it again."
                    } else {
                        ErrorCenter.shared.report(error, "Updating \(defectTitle)")
                    }
                }
            }
        }

        // 3. The truck's own document: when this checklist was done (for the fleet list),
        //    new defects in its summary, and schedule state. Repeating items count as done
        //    whether they passed or failed (a failure becomes a defect); skipped ones add to
        //    their skip count; a scheduled checklist records when it was done on this truck.
        let completedAt = plan.inspection.completedAt
        var fields: [AnyHashable: Any] = [
            FieldPath(["summary", "lastChecklistAt"]): completedAt,
            FieldPath(["summary", "lastChecklistBy"]): plan.inspection.performedByName,
        ]
        if !plan.newDefects.isEmpty {
            fields[FieldPath(["summary", "openDefects"])] = FieldValue.increment(Int64(plan.newDefects.count))
            let unsafe = plan.newDefects.filter(\.defect.unsafe).count
            if unsafe > 0 { fields[FieldPath(["summary", "unsafeDefects"])] = FieldValue.increment(Int64(unsafe)) }
            let minor = plan.newDefects.filter(\.defect.isMinor).count
            if minor > 0 { fields[FieldPath(["summary", "minorDefects"])] = FieldValue.increment(Int64(minor)) }
        }
        for itemId in repeatingItemIds {
            fields[FieldPath(["checklistState", "lastDone", itemId])] = completedAt
            fields[FieldPath(["checklistState", "skips", itemId])] = 0
        }
        for itemId in skippedItemIds {
            fields[FieldPath(["checklistState", "skips", itemId])] = FieldValue.increment(Int64(1))
        }
        if let scheduledChecklistId {
            fields[FieldPath(["checklistState", "checklistLastDone", scheduledChecklistId])] = completedAt
            // For hour / mile based checklists: the reading it was done at.
            fields[FieldPath(["checklistState", "checklistLastReading", scheduledChecklistId])] = max(odometer ?? 0, vehicle.odometer)
        }
        let truck = FS.db.batch()
        truck.updateData(fields, forDocument: FS.vehicle(fleetId, vehicleId))
        commitInBackground(truck, "Saving checklist schedule")

        // 4. Odometer: a higher or unchanged reading (an unchanged one still counts as this week's
        //    reading), or a lower one the driver confirmed (fixing an earlier typo).
        if let odometer, odometer >= vehicle.odometer || correctsReading {
            updateOdometer(of: vehicle, to: odometer)
        }

        rememberTruck(vehicleId)
        bumpRecordCount(plan.recordCount)
        enqueuePhotos(photos, plan: plan, vehicleId: vehicleId)
    }

    private func enqueuePhotos(_ photos: [String: Data], plan: InspectionPlan, vehicleId: String) {
        var defectForPhoto: [String: String] = [:]
        for newDefect in plan.newDefects {
            newDefect.defect.photos.keys.forEach { defectForPhoto[$0] = newDefect.id }
        }
        for update in plan.defectUpdates {
            update.photoIds.forEach { defectForPhoto[$0] = update.defectId }
        }
        for (photoId, data) in photos {
            guard let defectId = defectForPhoto[photoId] else { continue }
            PhotoUploadQueue.shared.enqueue(data: data, photoId: photoId, fleetId: fleetId,
                                            owner: .vehicle(vehicleId), defectId: defectId)
        }
    }

    func pendingPhoto() -> DefectPhoto {
        DefectPhoto(status: .pending, path: nil, addedBy: uid, addedByName: myName, addedAt: .now, byteCount: nil)
    }

    /// Reports a problem outside of a checklist, on a truck or a piece of equipment.
    func reportDefect(owner: DefectOwner, title: String, details: String, priority: DefectPriority, photos: [String: Data]) throws {
        let ref = owner.defects(fleetId: fleetId).document()
        let now = Date.now
        let unsafe = priority == .unsafe
        var photoEntries: [String: DefectPhoto] = [:]
        photos.keys.forEach { photoEntries[$0] = pendingPhoto() }
        var defect = Defect(
            itemId: nil, title: title.trimmed, details: details.trimmed, unsafe: unsafe, status: .open,
            reportedBy: uid, reportedByName: myName, reportedAt: now,
            history: [DefectEvent(type: .reported, by: uid, byName: myName, at: now,
                                  note: details.trimmed.isEmpty ? nil : details.trimmed)],
            photos: photoEntries, updatedAt: now)
        defect.priority = priority.rawValue
        let batch = FS.db.batch()
        try batch.setData(from: defect, forDocument: ref)
        commitInBackground(batch, "Reporting problem")
        adjustSummary(of: owner, ["openDefects": 1, "unsafeDefects": unsafe ? 1 : 0, "minorDefects": priority == .whenever ? 1 : 0])
        bumpRecordCount(1)
        for (photoId, data) in photos {
            PhotoUploadQueue.shared.enqueue(data: data, photoId: photoId, fleetId: fleetId,
                                            owner: owner, defectId: ref.documentID)
        }
    }

    /// Driver actions on an open defect.
    func addEvent(_ type: DefectEventType, note: String, to defect: Defect, owner: DefectOwner) throws {
        guard let defectId = defect.id else { return }
        let event = DefectEvent(type: type, by: uid, byName: myName, at: .now, note: note.trimmed.isEmpty ? nil : note.trimmed)
        var fields: [AnyHashable: Any] = [
            "history": FieldValue.arrayUnion([try FS.encode(event)]),
            "updatedAt": Date.now,
        ]
        switch type {
        case .reportedFixed:
            fields["status"] = DefectStatus.reportedFixed.rawValue
        case .confirmed where defect.status == .reportedFixed:
            fields["status"] = DefectStatus.open.rawValue
        default:
            break
        }
        let batch = FS.db.batch()
        batch.updateData(fields, forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Updating defect")
    }

    /// Managers close a defect as repaired or not a defect.
    func close(_ defect: Defect, owner: DefectOwner, resolution: DefectResolution, note: String) throws {
        guard let defectId = defect.id else { return }
        let now = Date.now
        let event = DefectEvent(type: resolution == .repaired ? .repaired : .notDefect, by: uid, byName: myName,
                                at: now, note: note.trimmed.isEmpty ? nil : note.trimmed)
        let batch = FS.db.batch()
        batch.updateData([
            "status": DefectStatus.closed.rawValue,
            "resolution": resolution.rawValue,
            "closedAt": now,
            "closedBy": uid,
            "closedByName": myName,
            "expireAt": Retention.expiry(from: now),
            "updatedAt": now,
            "inProgress": FieldValue.delete(),
            "history": FieldValue.arrayUnion([try FS.encode(event)]),
        ], forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Closing defect")
        if defect.isOpen {
            adjustSummary(of: owner, ["openDefects": -1, "unsafeDefects": defect.unsafe ? -1 : 0, "minorDefects": defect.isMinor ? -1 : 0])
            let encodedEvent = try FS.encode(event)
            NoticeCenter.shared.show(resolution == .repaired ? "Marked repaired" : "Marked not a defect") { [weak self] in
                self?.undoClose(defect, owner: owner, event: encodedEvent)
            }
        }
    }

    /// Puts a defect back exactly as it was, as if it had never been closed.
    private func undoClose(_ defect: Defect, owner: DefectOwner, event: Any) {
        guard let defectId = defect.id else { return }
        var fields: [AnyHashable: Any] = [
            "status": defect.status.rawValue,
            "resolution": FieldValue.delete(),
            "closedAt": FieldValue.delete(),
            "closedBy": FieldValue.delete(),
            "closedByName": FieldValue.delete(),
            "updatedAt": Date.now,
            "history": FieldValue.arrayRemove([event]),
        ]
        if let expireAt = defect.expireAt { fields["expireAt"] = expireAt } else { fields["expireAt"] = FieldValue.delete() }
        if let progress = defect.inProgress, let encoded = try? FS.encode(progress) { fields["inProgress"] = encoded }
        let batch = FS.db.batch()
        batch.updateData(fields, forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Undoing")
        adjustSummary(of: owner, ["openDefects": 1, "unsafeDefects": defect.unsafe ? 1 : 0, "minorDefects": defect.isMinor ? 1 : 0])
    }

    func reopen(_ defect: Defect, owner: DefectOwner, note: String) throws {
        guard let defectId = defect.id else { return }
        let event = DefectEvent(type: .reopened, by: uid, byName: myName, at: .now, note: note.trimmed.isEmpty ? nil : note.trimmed)
        let batch = FS.db.batch()
        batch.updateData([
            "status": DefectStatus.open.rawValue,
            "resolution": FieldValue.delete(),
            "closedAt": FieldValue.delete(),
            "closedBy": FieldValue.delete(),
            "closedByName": FieldValue.delete(),
            "expireAt": FieldValue.delete(),
            "updatedAt": Date.now,
            "history": FieldValue.arrayUnion([try FS.encode(event)]),
        ], forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Reopening defect")
        if !defect.isOpen {
            adjustSummary(of: owner, ["openDefects": 1, "unsafeDefects": defect.unsafe ? 1 : 0, "minorDefects": defect.isMinor ? 1 : 0])
        }
    }

    /// Managers change a problem's tag. Moving to or from "unsafe" also sets the unsafe flag
    /// (which drives the warnings and the fleet list) and the truck's summary.
    func setPriority(_ priority: DefectPriority, on defect: Defect, owner: DefectOwner) {
        guard let defectId = defect.id else { return }
        let unsafe = priority == .unsafe
        let batch = FS.db.batch()
        batch.updateData(["priority": priority.rawValue, "unsafe": unsafe, "updatedAt": Date.now],
                         forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Changing priority")
        if defect.isOpen {
            var after = defect
            after.priority = priority.rawValue
            after.unsafe = unsafe
            let minorChange = (after.isMinor ? 1 : 0) - (defect.isMinor ? 1 : 0)
            adjustSummary(of: owner, ["unsafeDefects": defect.unsafe != unsafe ? (unsafe ? 1 : -1) : 0, "minorDefects": minorChange])
        }
    }

    /// Managers note that a problem is being worked on (or clear it).
    func setInProgress(_ working: Bool, note: String, on defect: Defect, owner: DefectOwner) throws {
        guard let defectId = defect.id else { return }
        var after = defect
        after.inProgress = working
            ? DefectProgress(since: .now, by: uid, byName: myName, note: note.trimmed.isEmpty ? nil : note.trimmed)
            : nil
        let value: Any = if let progress = after.inProgress { try FS.encode(progress) } else { FieldValue.delete() }
        let batch = FS.db.batch()
        batch.updateData(["inProgress": value, "updatedAt": Date.now],
                         forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, working ? "Marking as being worked on" : "Updating defect")
        if defect.isOpen {
            adjustSummary(of: owner, ["minorDefects": (after.isMinor ? 1 : 0) - (defect.isMinor ? 1 : 0)])
        }
    }

    /// Changes the "being worked on" note, keeping who marked it and when.
    func setInProgressNote(_ note: String, on defect: Defect, owner: DefectOwner) {
        guard let defectId = defect.id, defect.inProgress != nil else { return }
        let trimmed = note.trimmed
        let batch = FS.db.batch()
        batch.updateData(["inProgress.note": trimmed.isEmpty ? FieldValue.delete() : trimmed, "updatedAt": Date.now],
                         forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Updating note")
    }

    /// Managers can mark an equipment defect "do not use" (or clear it) after it's reported.
    func setUnsafe(_ unsafe: Bool, on defect: Defect, owner: DefectOwner) {
        guard let defectId = defect.id else { return }
        let batch = FS.db.batch()
        batch.updateData(["unsafe": unsafe, "updatedAt": Date.now],
                         forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Updating defect")
        if defect.isOpen, defect.unsafe != unsafe {
            var after = defect
            after.unsafe = unsafe
            adjustSummary(of: owner, ["unsafeDefects": unsafe ? 1 : -1,
                                      "minorDefects": (after.isMinor ? 1 : 0) - (defect.isMinor ? 1 : 0)])
        }
    }

    func addPhotos(_ photos: [String: Data], to defect: Defect, owner: DefectOwner) throws {
        guard let defectId = defect.id, !photos.isEmpty else { return }
        var fields: [AnyHashable: Any] = ["updatedAt": Date.now]
        for photoId in photos.keys {
            fields["photos.\(photoId)"] = try FS.encode(pendingPhoto())
        }
        let batch = FS.db.batch()
        batch.updateData(fields, forDocument: owner.defects(fleetId: fleetId).document(defectId))
        commitInBackground(batch, "Adding photo")
        for (photoId, data) in photos {
            PhotoUploadQueue.shared.enqueue(data: data, photoId: photoId, fleetId: fleetId,
                                            owner: owner, defectId: defectId)
        }
    }

    // MARK: Data cleanup (owners, needs a connection)

    struct PurgeSummary {
        var inspections = 0
        var defects = 0
        var services = 0
        var photos = 0
        var chainLogs = 0
        var lengthChanges = 0
        var total: Int { inspections + defects + services + chainLogs + lengthChanges }
    }

    /// Deletes inspections, closed defects (with photos) and reviewed service
    /// records dated before `cutoff`, across every vehicle in the fleet.
    func purgeRecords(before cutoff: Date) async throws -> PurgeSummary {
        var summary = PurgeSummary()
        var freedPhotoBytes: Int64 = 0
        let vehicleIds = try await FS.vehicles(fleetId).getDocuments().documents.map(\.documentID)

        for vehicleId in vehicleIds {
            summary.inspections += try await FleetDeleter.deleteAll(
                FS.inspections(fleetId, vehicleId).whereField("completedAt", isLessThan: cutoff))

            let oldDefects = try await FS.defects(fleetId, vehicleId)
                .whereField("closedAt", isLessThan: cutoff).getDocuments()
            for document in oldDefects.documents {
                if let defect = try? document.data(as: Defect.self) {
                    for photo in defect.photos.values {
                        guard let path = photo.path else { continue }
                        try? await Storage.storage().reference(withPath: path).delete()
                        summary.photos += 1
                        freedPhotoBytes += Int64(photo.byteCount ?? 0)
                    }
                }
                try await document.reference.delete()
                summary.defects += 1
            }

            let oldServices = try await FS.services(fleetId, vehicleId)
                .whereField("date", isLessThan: cutoff).getDocuments()
            for document in oldServices.documents {
                guard (try? document.data(as: ServiceRecord.self))?.status != .pending else { continue }
                let batch = FS.db.batch()
                batch.deleteDocument(document.reference)
                batch.deleteDocument(FS.costs(fleetId, vehicleId).document(document.documentID))
                try await batch.commit()
                summary.services += 1
            }
        }

        for vehicleId in vehicleIds {
            summary.chainLogs += try await FleetDeleter.deleteAll(
                FS.chainLogs(fleetId, vehicleId).whereField("loggedAt", isLessThan: cutoff))
        }

        let equipmentIds = try await FS.equipmentCollection(fleetId).getDocuments().documents.map(\.documentID)
        for equipmentId in equipmentIds {
            let oldDefects = try await FS.equipmentDefects(fleetId, equipmentId)
                .whereField("closedAt", isLessThan: cutoff).getDocuments()
            for document in oldDefects.documents {
                if let defect = try? document.data(as: Defect.self) {
                    for photo in defect.photos.values {
                        guard let path = photo.path else { continue }
                        try? await Storage.storage().reference(withPath: path).delete()
                        summary.photos += 1
                        freedPhotoBytes += Int64(photo.byteCount ?? 0)
                    }
                }
                try await document.reference.delete()
                summary.defects += 1
            }
            let oldChanges = try await FS.lengthChanges(fleetId, equipmentId)
                .whereField("submittedAt", isLessThan: cutoff).getDocuments()
            for document in oldChanges.documents
            where (try? document.data(as: LengthChange.self))?.status != .pending {
                try await document.reference.delete()
                summary.lengthChanges += 1
            }
        }

        try await FS.fleet(fleetId).updateData([
            "usage.recordCount": FieldValue.increment(Int64(-summary.total)),
            "usage.photoBytes": FieldValue.increment(-freedPhotoBytes),
            "usage.photoCount": FieldValue.increment(Int64(-summary.photos)),
        ])
        return summary
    }
}
