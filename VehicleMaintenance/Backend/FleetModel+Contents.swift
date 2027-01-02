import FirebaseFirestore
import Foundation

extension FleetModel {
    // MARK: Truck contents

    /// People who can edit every truck's list, and the truck's lead, can change what's listed on a truck.
    func canEditContents(of vehicle: Vehicle?) -> Bool {
        guard let vehicle else { return false }
        return can(.editContents) || (canContribute && isTruckLead(of: vehicle))
    }

    /// The person a manager picked to look after this truck's contents list, if they're still in the fleet.
    /// Only available where the member list is loaded (managers); use `truckLeadName` for display.
    func truckLead(of vehicle: Vehicle?) -> Member? {
        vehicle?.contentsEditorUid.flatMap { member($0) }
    }

    /// The truck lead's name, from the member list if loaded or else as stored on the truck.
    func truckLeadName(of vehicle: Vehicle?) -> String? {
        guard let vehicle, vehicle.contentsEditorUid != nil else { return nil }
        if membersLoaded { return truckLead(of: vehicle)?.displayName }
        return vehicle.contentsEditorName
    }

    func isTruckLead(of vehicle: Vehicle?) -> Bool {
        vehicle?.contentsEditorUid != nil && vehicle?.contentsEditorUid == uid
    }

    /// Who can be picked as a truck's lead: drivers, plus whoever is lead now
    /// (in case they've since become a manager).
    func leadOptions(for vehicle: Vehicle) -> [Member] {
        var options = members.filter { $0.role == .driver && $0.level != .viewer }
        if let current = truckLead(of: vehicle), !options.contains(where: { $0.id == current.id }) {
            options.append(current)
        }
        return options
    }

    /// Managers pick the truck lead. A driver who can't see every vehicle is also
    /// given access to this one, so they can open the list they're responsible for.
    func setTruckLead(_ memberId: String?, vehicle vehicleId: String) {
        var fields: [AnyHashable: Any] = [:]
        if let memberId {
            fields["contentsEditorUid"] = memberId
            if let name = member(memberId)?.displayName {
                fields["contentsEditorName"] = name
            } else {
                fields["contentsEditorName"] = FieldValue.delete()
            }
        } else {
            fields["contentsEditorUid"] = FieldValue.delete()
            fields["contentsEditorName"] = FieldValue.delete()
        }
        if let memberId, let person = member(memberId), person.role != .manager, !person.seesAllVehicles {
            fields["assignedUids"] = FieldValue.arrayUnion([memberId])
        }
        let batch = FS.db.batch()
        batch.updateData(fields, forDocument: FS.vehicle(fleetId, vehicleId))
        commitInBackground(batch, "Changing truck lead")
    }

    // MARK: Kits

    var kits: [TruckKit] {
        (fleet?.kits ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// Managers save a kit for the fleet. A kit with the same name is replaced.
    func saveKit(name: String, parts: [KitPart]) throws {
        let cleaned = parts.map { KitPart(id: $0.id, name: $0.name.trimmed, quantity: $0.quantity) }.filter { !$0.name.isEmpty }
        var kits = (fleet?.kits ?? []).filter { $0.name.localizedCaseInsensitiveCompare(name.trimmed) != .orderedSame }
        kits.append(TruckKit(id: UUID().uuidString, name: name.trimmed, parts: cleaned))
        let batch = FS.db.batch()
        batch.updateData(["kits": try FS.encode(kits)], forDocument: FS.fleet(fleetId))
        commitInBackground(batch, "Saving kit")
    }

    func deleteKit(_ kit: TruckKit) throws {
        let kits = (fleet?.kits ?? []).filter { $0.id != kit.id }
        let batch = FS.db.batch()
        batch.updateData(["kits": try FS.encode(kits)], forDocument: FS.fleet(fleetId))
        commitInBackground(batch, "Deleting kit")
    }

    func save(_ item: TruckItem, vehicle vehicleId: String) throws {
        var item = item
        item.name = item.name.trimmed
        let parts = (item.parts ?? []).map { KitPart(id: $0.id, name: $0.name.trimmed, quantity: $0.quantity) }.filter { !$0.name.isEmpty }
        item.parts = parts.isEmpty ? nil : parts
        item.location = item.location.trimmed
        item.notes = item.notes.trimmed
        item.updatedAt = .now
        item.updatedBy = uid
        item.updatedByName = myName
        let collection = FS.contents(fleetId, vehicleId)
        let ref = item.id.map { collection.document($0) } ?? collection.document()
        let batch = FS.db.batch()
        try batch.setData(from: item, forDocument: ref)
        commitInBackground(batch, "Saving \(item.name)")
    }

    func delete(_ item: TruckItem, vehicle vehicleId: String) {
        guard let id = item.id else { return }
        let batch = FS.db.batch()
        batch.deleteDocument(FS.contents(fleetId, vehicleId).document(id))
        commitInBackground(batch, "Removing \(item.name)")
    }

    // MARK: Moving items between trucks

    /// Trucks this person could move an item to (they must be able to edit both lists).
    func moveTargets(from vehicleId: String) -> [Vehicle] {
        sortedVehicles.filter { $0.id != vehicleId && canEditContents(of: $0) }
    }

    /// Moves an item (and everything inside it, for a kit) to another truck, and records the
    /// move so everyone who can see either truck is told the next time they open the app.
    /// `permanent` (managers): the item now belongs to the other truck, rather than being on loan.
    func move(_ item: TruckItem, from sourceId: String, to targetId: String, location: String, permanent: Bool = false) throws {
        guard let itemId = item.id, sourceId != targetId else { return }
        let fromName = vehicle(sourceId)?.displayName ?? "another truck"
        let toName = vehicle(targetId)?.displayName ?? "another truck"
        // Taking it back where it came from cancels the earlier notice for anyone who hadn't seen it.
        let undoing = permanent ? nil : ItemMoves.moveBeingUndone(itemId: itemId, itemName: item.name,
                                                                  from: sourceId, to: targetId, recent: recentMoves)
        let onLoan = undoing == nil && !permanent
        var moved = item
        moved.id = nil
        moved.location = location.trimmed
        moved.movedFromName = onLoan ? fromName : nil
        moved.movedFromVehicleId = onLoan ? sourceId : nil
        moved.movedAt = onLoan ? .now : nil
        moved.updatedAt = .now
        moved.updatedBy = uid
        moved.updatedByName = myName
        var record = ItemMove(itemName: item.name, fromVehicleId: sourceId, fromVehicleName: fromName,
                              toVehicleId: targetId, toVehicleName: toName,
                              toLocation: moved.location.isEmpty ? nil : moved.location,
                              movedAt: .now, movedBy: uid, movedByName: myName,
                              expireAt: Calendar.current.date(byAdding: .day, value: 30, to: .now))
        record.itemId = itemId
        record.returnsMoveId = undoing?.id
        record.returnsMoveAt = undoing?.movedAt
        record.permanent = permanent ? true : nil
        let batch = FS.db.batch()
        // The same id on the new truck, so a later move back is recognised.
        try batch.setData(from: moved, forDocument: FS.contents(fleetId, targetId).document(itemId))
        batch.deleteDocument(FS.contents(fleetId, sourceId).document(itemId))
        try batch.setData(from: record, forDocument: FS.itemMoves(fleetId).document())
        commitInBackground(batch, "Moving \(item.name)")
    }

    /// Managers: an item on loan here now belongs to this truck. Clears "On loan" and tells the crew.
    func makePermanent(_ item: TruckItem, vehicle vehicleId: String) throws {
        guard let itemId = item.id, let homeId = item.movedFromVehicleId else { return }
        let toName = vehicle(vehicleId)?.displayName ?? "this truck"
        var record = ItemMove(itemName: item.name, fromVehicleId: homeId, fromVehicleName: item.movedFromName ?? "another truck",
                              toVehicleId: vehicleId, toVehicleName: toName,
                              toLocation: item.location.isEmpty ? nil : item.location,
                              movedAt: .now, movedBy: uid, movedByName: myName,
                              expireAt: Calendar.current.date(byAdding: .day, value: 30, to: .now))
        record.itemId = itemId
        record.permanent = true
        let batch = FS.db.batch()
        batch.updateData(["movedFromName": FieldValue.delete(), "movedFromVehicleId": FieldValue.delete(),
                          "movedAt": FieldValue.delete(), "updatedAt": Date.now, "updatedBy": uid, "updatedByName": myName],
                         forDocument: FS.contents(fleetId, vehicleId).document(itemId))
        try batch.setData(from: record, forDocument: FS.itemMoves(fleetId).document())
        commitInBackground(batch, "Updating \(item.name)")
    }

    /// Moves this person hasn't been told about yet, on trucks they can see (not their own moves).
    var unseenMoves: [ItemMove] {
        ItemMoves.unseen(recentMoves, seenUpTo: ItemMoves.seenUpTo(fleetId: fleetId), me: uid,
                         canSee: { vehicle($0) != nil })
    }

    func markMovesSeen(_ moves: [ItemMove]) {
        guard let latest = moves.map(\.movedAt).max() else { return }
        ItemMoves.setSeenUpTo(latest, fleetId: fleetId)
    }

    /// Copies another truck's items that this truck doesn't already have. Returns how many were added.
    func copyContents(from sourceVehicleId: String, to vehicleId: String, existing: [TruckItem]) async throws -> Int {
        let snapshot = try await FS.contents(fleetId, sourceVehicleId).getDocuments()
        let source = snapshot.documents.compactMap { try? $0.data(as: TruckItem.self) }
        let toAdd = TruckContents.missing(from: source, in: existing)
        guard !toAdd.isEmpty else { return 0 }
        let collection = FS.contents(fleetId, vehicleId)
        // Firestore batches are limited to 500 writes.
        for chunk in stride(from: 0, to: toAdd.count, by: 450).map({ Array(toAdd[$0..<min($0 + 450, toAdd.count)]) }) {
            let batch = FS.db.batch()
            for var item in chunk {
                item.id = nil
                item.updatedAt = .now
                item.updatedBy = uid
                item.updatedByName = myName
                try batch.setData(from: item, forDocument: collection.document())
            }
            commitInBackground(batch, "Copying truck contents")
        }
        return toAdd.count
    }
}
