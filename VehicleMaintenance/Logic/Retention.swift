import Foundation

/// The date saved as `expireAt` on records. Nothing is erased at this date any more:
/// records are kept until the fleet deletes them. It's still saved because older app
/// versions can't read a record without it.
enum Retention {
    static let years = 5

    static func expiry(from date: Date, calendar: Calendar = .current) -> Date {
        calendar.date(byAdding: .year, value: years, to: date) ?? date.addingTimeInterval(5 * 365.25 * 86_400)
    }
}
