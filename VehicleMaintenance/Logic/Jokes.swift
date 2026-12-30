import Foundation

/// The jokes shown when there's nothing wrong: after a checklist passes and on an empty Defects tab.
/// Never next to a problem or a safety warning. They're built in, so they work without signal.
/// The website has the same list in `web/src/logic/jokes.ts` (a website test compares the two).
enum Jokes {
    static let all = [
        // Well-known ones
        "Chuck Norris doesn't do push-ups. He pushes the Earth down.",
        "Chuck Norris counted to infinity. Twice.",
        "Chuck Norris can divide by zero.",
        "Chuck Norris doesn't turn the lights on. He turns the dark off.",
        "Chuck Norris doesn't wear a watch. He decides what time it is.",
        "Chuck Norris can slam a revolving door.",
        "Chuck Norris can hear sign language.",
        "Chuck Norris can unscramble an egg.",
        "Chuck Norris can start a fire by rubbing two ice cubes together.",
        "The boogeyman checks his closet for Chuck Norris.",
        "Chuck Norris won a staring contest with the sun.",
        "Chuck Norris won Connect Four in three moves.",
        "Chuck Norris can build a snowman out of rain.",
        "Chuck Norris makes onions cry.",
        "Chuck Norris's keyboard has no Ctrl key. He's always in control.",
        "Chuck Norris once kicked a horse in the chin. Its descendants are called giraffes.",
        "Chuck Norris doesn't read books. He stares them down until he gets the information he wants.",
        "Chuck Norris can kill two stones with one bird.",
        "Chuck Norris can cut a hot knife with butter.",
        "When Chuck Norris was born, he drove his mom home from the hospital.",
        "A police officer once pulled Chuck Norris over. The officer left with a warning.",
        "Chuck Norris can do a wheelie on a unicycle.",
        "Chuck Norris's calendar goes straight from March 31 to April 2. Nobody fools Chuck Norris.",
        // Written for the crew
        "Chuck Norris doesn't check the oil. The oil checks in with him.",
        "Chuck Norris's truck has no check engine light. It wouldn't dare.",
        "Chuck Norris doesn't rotate his tires. He holds the tires still and rotates the truck.",
        "Chuck Norris has never needed a jump start. Batteries charge when he walks by.",
        "Potholes fill themselves in when they hear Chuck Norris coming.",
        "Chuck Norris's spare tire retired. It had nothing to do.",
        "Chuck Norris's chainsaw doesn't need gas. It runs on fear.",
        "Chuck Norris doesn't cut down trees. He asks them to lie down.",
        "Chuck Norris still has every 10 mm socket he ever bought.",
        "Bolts don't need nuts when Chuck Norris puts them on. They're too afraid to come off.",
        "Traffic cones move the whole jobsite so Chuck Norris can drive straight through.",
        "Chuck Norris's odometer doesn't count miles. It counts victories.",
        "Chuck Norris backs up a trailer by telling it where to go.",
        "Chuck Norris doesn't use GPS. Roads go where he's going.",
        "When Chuck Norris changes the oil, it comes out cleaner.",
        "Chuck Norris blew up a flat tire with one breath. The other three went up a size.",
        "Chuck Norris doesn't pay for gas. The pump tips him.",
        "Deer look both ways for Chuck Norris.",
        "Red lights turn green when they see Chuck Norris coming.",
        "Chuck Norris never backs up. The world moves forward.",
        "Rust has never touched Chuck Norris's truck. It knows better.",
        "Mud washes itself off Chuck Norris's truck.",
        "Chuck Norris doesn't grind stumps. He stares at them until they turn back into acorns.",
        "Chuck Norris fed a whole oak into the chipper. The chipper asked to go home early.",
        "Ropes untangle themselves when Chuck Norris picks them up.",
        "Chuck Norris's coffee stays hot all day. It's scared to cool off.",
        "When Chuck Norris honks, the whole highway apologizes.",
    ]

    /// `@AppStorage` key: whether this phone shows jokes (on by default).
    static let preferenceKey = "showJokes"
    private static let positionKey = "jokePosition"

    static func isOn(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: preferenceKey) as? Bool ?? true
    }

    /// The same joke all day, a different one tomorrow. The website shows the same one.
    static func ofTheDay(_ date: Date = .now, calendar: Calendar = .current) -> String {
        // Count whole days by the date on the phone's calendar, so it changes at midnight here.
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        let today = utc.date(from: calendar.dateComponents([.year, .month, .day], from: date)) ?? date
        return all[Int(today.timeIntervalSince1970 / 86_400) % all.count]
    }

    /// Goes through the whole list before repeating. Each phone starts at a random place.
    static func next(_ defaults: UserDefaults = .standard) -> String {
        let position = defaults.object(forKey: positionKey) as? Int ?? Int.random(in: all.indices)
        defaults.set((position + 1) % all.count, forKey: positionKey)
        return all[abs(position) % all.count]
    }
}
