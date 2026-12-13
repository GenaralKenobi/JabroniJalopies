import Foundation

/// Telling the crew about items moved between trucks: each person sees each move once, the
/// next time they open the app, however long that is (move records are kept for 30 days).
enum ItemMoves {
    /// Moves are kept (and can be told about) for this long; a moved item shows
    /// "Moved here from …" on its truck's list for a week.
    static let noticeDays = 30
    static let movedLabelDays = 7

    static func unseen(_ moves: [ItemMove], seenUpTo: Date?, me: String, canSee: (String) -> Bool,
                       now: Date = .now) -> [ItemMove] {
        let cutoff = Calendar.current.date(byAdding: .day, value: -noticeDays, to: now) ?? now
        let seen = seenUpTo ?? .distantPast
        // A move that was undone (the item went back) isn't worth telling anyone about…
        let undone = Set(moves.compactMap(\.returnsMoveId))
        return moves
            .filter { $0.movedBy != me && $0.movedAt > cutoff && $0.movedAt > seen }
            .filter { !undone.contains($0.id ?? "") }
            // …and the move back only matters to people who were told about the first move.
            .filter { move in move.returnsMoveAt.map { $0 <= seen } ?? true }
            .filter { canSee($0.fromVehicleId) || canSee($0.toVehicleId) }
            .sorted { $0.movedAt < $1.movedAt }
    }

    /// "Moved here from Van 12 on Dec 11", for a week after the move.
    static func movedLabel(_ item: TruckItem, now: Date = .now) -> String? {
        guard let from = item.movedFromName, let at = item.movedAt,
              let limit = Calendar.current.date(byAdding: .day, value: movedLabelDays, to: at), now < limit else { return nil }
        return "Moved here from \(from) on \(at.formatted(.dateTime.month(.abbreviated).day()))"
    }

    /// The move that brought this item to `sourceId` from `targetId`, if moving it to `targetId` now
    /// would be taking it back (and that move hasn't already been undone).
    static func moveBeingUndone(itemId: String, itemName: String, from sourceId: String, to targetId: String,
                                recent: [ItemMove]) -> ItemMove? {
        let undone = Set(recent.compactMap(\.returnsMoveId))
        return recent
            .filter { ($0.itemId == itemId || ($0.itemId == nil && $0.itemName == itemName))
                && $0.toVehicleId == sourceId && $0.fromVehicleId == targetId && !$0.isMoveBack
                && !undone.contains($0.id ?? "") }
            .max { $0.movedAt < $1.movedAt }
    }

    // Remembered on this phone: the newest move this person has already been told about.
    private static func key(_ fleetId: String) -> String { "movesSeenUpTo.\(fleetId)" }
    static func seenUpTo(fleetId: String) -> Date? { UserDefaults.standard.object(forKey: key(fleetId)) as? Date }
    static func setSeenUpTo(_ date: Date, fleetId: String) {
        if let current = seenUpTo(fleetId: fleetId), current >= date { return }
        UserDefaults.standard.set(date, forKey: key(fleetId))
    }
}
