import Foundation
import Testing
@testable import VehicleMaintenance

struct JokesTests {
    private func defaults() -> UserDefaults {
        let name = "JokesTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func showsEveryJokeBeforeRepeating() {
        let defaults = defaults()
        let shown = Jokes.all.map { _ in Jokes.next(defaults) }
        #expect(Set(shown).count == Jokes.all.count)
        #expect(Jokes.next(defaults) == shown[0])
    }

    @Test func theJokeOfTheDayLastsAllDayThenChanges() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York")!
        let morning = calendar.date(from: DateComponents(year: 2027, month: 1, day: 4, hour: 1))!
        let night = calendar.date(from: DateComponents(year: 2027, month: 1, day: 4, hour: 23))!
        let tomorrow = calendar.date(from: DateComponents(year: 2027, month: 1, day: 5, hour: 1))!
        #expect(Jokes.ofTheDay(morning, calendar: calendar) == Jokes.ofTheDay(night, calendar: calendar))
        #expect(Jokes.ofTheDay(morning, calendar: calendar) == Jokes.all[20822 % Jokes.all.count])
        #expect(Jokes.ofTheDay(morning, calendar: calendar) != Jokes.ofTheDay(tomorrow, calendar: calendar))
    }

    @Test func nothingIsAllClearUntilItsKnown() {
        #expect(!VehicleSummaries.nothingOpen(loaded: nil, count: nil))
        #expect(!VehicleSummaries.nothingOpen(loaded: nil, count: 2))
        #expect(!VehicleSummaries.nothingOpen(loaded: [], count: 1))
        #expect(VehicleSummaries.nothingOpen(loaded: nil, count: 0))
        #expect(VehicleSummaries.nothingOpen(loaded: [], count: nil))
    }

    @Test func onUntilTurnedOff() {
        let defaults = defaults()
        #expect(Jokes.isOn(defaults))
        defaults.set(false, forKey: Jokes.preferenceKey)
        #expect(!Jokes.isOn(defaults))
    }
}
