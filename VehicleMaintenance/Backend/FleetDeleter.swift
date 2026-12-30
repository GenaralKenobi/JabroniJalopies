import FirebaseFirestore
import FirebaseStorage
import Foundation

/// Client-side recursive deletes (Firestore doesn't cascade to subcollections).
enum FleetDeleter {
    /// Deletes every document in a query, in batches. Returns the number deleted.
    @discardableResult
    static func deleteAll(_ query: Query) async throws -> Int {
        var deleted = 0
        while true {
            let snapshot = try await query.limit(to: 300).getDocuments()
            if snapshot.documents.isEmpty { return deleted }
            let batch = FS.db.batch()
            snapshot.documents.forEach { batch.deleteDocument($0.reference) }
            try await batch.commit()
            deleted += snapshot.documents.count
        }
    }

    /// Deletes a vehicle with all of its records and photos.
    static func deleteVehicle(fleetId: String, vehicleId: String) async throws {
        try await deletePhotos(defects: FS.defects(fleetId, vehicleId))
        try await deleteReceiptFiles(fleetId: fleetId, vehicleId: vehicleId)
        for name in FS.vehicleSubcollections {
            try await deleteAll(FS.vehicle(fleetId, vehicleId).collection(name))
        }
        try await FS.vehicle(fleetId, vehicleId).delete()
    }

    /// Erases a vehicle deleted more than 30 days ago. The first step needs the server, which
    /// refuses if the 30 days aren't up or the vehicle was restored, so a phone with the wrong
    /// date can't erase anything early.
    static func eraseDeletedVehicle(fleetId: String, vehicleId: String) async throws {
        let reference = FS.vehicle(fleetId, vehicleId)
        _ = try await FS.db.runTransaction { transaction, errorPointer -> Any? in
            do {
                let vehicle = try transaction.getDocument(reference)
                guard vehicle.get("deletedBy") != nil else { throw AppError("Restored meanwhile.") }
                transaction.updateData(["eraseStartedAt": FieldValue.serverTimestamp()], forDocument: reference)
            } catch {
                errorPointer?.pointee = error as NSError
            }
            return nil
        }
        // The rules refuse the step above before the 30 days are up, but they reach the live fleet
        // later than a beta does. So check here too, with the server's two times rather than this
        // phone's clock, which can be wrong.
        let marked = try await reference.getDocument(source: .server)
        guard let deletedAt = (marked.get("deletedAt") as? Timestamp)?.dateValue(),
              let startedAt = (marked.get("eraseStartedAt") as? Timestamp)?.dateValue(),
              RecentlyDeleted.daysLeft(deletedAt: deletedAt, now: startedAt) == 0 else {
            if marked.exists { try await reference.updateData(["eraseStartedAt": FieldValue.delete()]) }
            return
        }
        try await deleteVehicle(fleetId: fleetId, vehicleId: vehicleId)
    }

    /// Deletes a chainsaw or rope with its defects, photos and length history.
    static func deleteEquipment(fleetId: String, equipmentId: String) async throws {
        try await deletePhotos(defects: FS.equipmentDefects(fleetId, equipmentId))
        for name in FS.equipmentSubcollections {
            try await deleteAll(FS.equipment(fleetId, equipmentId).collection(name))
        }
        try await FS.equipment(fleetId, equipmentId).delete()
    }

    /// Deletes all of a fleet's data except the fleet document and the caller's membership.
    static func deleteFleetData(fleetId: String) async throws {
        let vehicles = try await FS.vehicles(fleetId).getDocuments()
        for vehicle in vehicles.documents {
            try await deleteVehicle(fleetId: fleetId, vehicleId: vehicle.documentID)
        }
        let equipment = try await FS.equipmentCollection(fleetId).getDocuments()
        for item in equipment.documents {
            try await deleteEquipment(fleetId: fleetId, equipmentId: item.documentID)
        }
        try await deleteAll(FS.checklists(fleetId))
        try await deleteAll(FS.contacts(fleetId))
        try await deleteAll(FS.invites.whereField("fleetId", isEqualTo: fleetId))
        try await FS.fleet(fleetId).delete()
    }

    private static func deleteReceiptFiles(fleetId: String, vehicleId: String) async throws {
        let snapshot = try await FS.receipts(fleetId, vehicleId).getDocuments()
        for document in snapshot.documents {
            guard let fileId = document.get("fileId") as? String else { continue }
            let path = ScannedReceipt.path(fleetId: fleetId, vehicleId: vehicleId, receiptId: document.documentID, fileId: fileId)
            try? await Storage.storage().reference(withPath: path).delete()
        }
    }

    /// Deletes the uploaded photos for the defects in a query.
    static func deletePhotos(defects: Query) async throws {
        let snapshot = try await defects.getDocuments()
        for document in snapshot.documents {
            guard let defect = try? document.data(as: Defect.self) else { continue }
            for photo in defect.photos.values {
                guard let path = photo.path else { continue }
                try? await Storage.storage().reference(withPath: path).delete()
            }
        }
    }
}
