import Foundation

/// Telling the crew about items moved between trucks: each person sees each move once,
/// the next time they open the app, for a few days after it happens.
enum ItemMoves {
    /// How long after a move people are told about it, and how long a moved item shows
    /// "Moved here from …" on its truck's list.
    static let noticeDays = 3
    static let movedLabelDays = 7

    static func unseen(_ moves: [ItemMove], seenUpTo: Date?, me: String, canSee: (String) -> Bool,
                       now: Date = .now) -> [ItemMove] {
        let cutoff = Calendar.current.date(byAdding: .day, value: -noticeDays, to: now) ?? now
        return moves
            .filter { $0.movedBy != me && $0.movedAt > cutoff && $0.movedAt > (seenUpTo ?? .distantPast) }
            .filter { canSee($0.fromVehicleId) || canSee($0.toVehicleId) }
            .sorted { $0.movedAt < $1.movedAt }
    }

    /// "Moved here from Van 12 on Dec 11", for a week after the move.
    static func movedLabel(_ item: TruckItem, now: Date = .now) -> String? {
        guard let from = item.movedFromName, let at = item.movedAt,
              let limit = Calendar.current.date(byAdding: .day, value: movedLabelDays, to: at), now < limit else { return nil }
        return "Moved here from \(from) on \(at.formatted(.dateTime.month(.abbreviated).day()))"
    }

    // Remembered on this phone: the newest move this person has already been told about.
    private static func key(_ fleetId: String) -> String { "movesSeenUpTo.\(fleetId)" }
    static func seenUpTo(fleetId: String) -> Date? { UserDefaults.standard.object(forKey: key(fleetId)) as? Date }
    static func setSeenUpTo(_ date: Date, fleetId: String) {
        if let current = seenUpTo(fleetId: fleetId), current >= date { return }
        UserDefaults.standard.set(date, forKey: key(fleetId))
    }
}
