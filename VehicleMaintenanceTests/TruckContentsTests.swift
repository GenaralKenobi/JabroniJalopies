import Foundation
import Testing
@testable import VehicleMaintenance

private func item(_ name: String, _ location: String = "", quantity: Int? = nil, notes: String = "") -> TruckItem {
    TruckItem(name: name, quantity: quantity, location: location, notes: notes)
}

struct TruckContentsTests {
    @Test func groupsByLocationWithUnplacedItemsLast() {
        let groups = TruckContents.grouped([
            item("Wedges", "Left side box"),
            item("Rain gear"),
            item("First-aid kit", "Cab"),
            item("Bar oil", "left side box "),
            item("Cones", "Bed"),
        ])
        #expect(groups.map(\.title) == ["Bed", "Cab", "Left side box", "Other"])
        #expect(groups[2].items.map(\.name) == ["Bar oil", "Wedges"])
    }

    @Test func callsTheOnlyGroupItemsWhenNothingHasALocation() {
        let groups = TruckContents.grouped([item("Rain gear"), item("Cones")])
        #expect(groups.map(\.title) == ["Items"])
        #expect(groups[0].items.map(\.name) == ["Cones", "Rain gear"])
    }

    @Test func searchesNameLocationAndNotes() {
        let items = [
            item("Fire extinguisher", "Cab", notes: "Behind the driver seat"),
            item("Mix gas", "Left side box", notes: "Red cans"),
        ]
        #expect(TruckContents.filter(items, "driver").map(\.name) == ["Fire extinguisher"])
        #expect(TruckContents.filter(items, "left gas").map(\.name) == ["Mix gas"])
        #expect(TruckContents.filter(items, "  ").count == 2)
        #expect(TruckContents.grouped(items, matching: "cab").map(\.title) == ["Cab"])
    }

    @Test func listsDistinctLocations() {
        let items = [item("A", "Cab"), item("B", "cab"), item("C", " Bed "), item("D")]
        #expect(TruckContents.locations(items) == ["Bed", "Cab"])
    }

    @Test func copiesOnlyItemsTheTruckDoesNotHave() {
        let source = [item("Cones", "Bed", quantity: 6), item("Rakes", "Bed"), item("Cones", "Cab")]
        let target = [item("cones ", "bed", quantity: 2)]
        let missing = TruckContents.missing(from: source, in: target)
        #expect(missing.map { "\($0.name)@\($0.location)" } == ["Rakes@Bed", "Cones@Cab"])
    }

    @Test func kitsListWhatsInsideAndSearchFindsIt() {
        var kit = item("First-aid kit", "Cab")
        kit.parts = [KitPart.new("Gauze pads", quantity: 4), KitPart.new("Eyewash"), KitPart.new("  ")]
        #expect(TruckContents.partsText(kit.parts) == "Gauze pads ×4 · Eyewash")
        #expect(TruckContents.partsText(nil) == nil)
        #expect(TruckContents.filter([kit, item("Rope")], "eyewash").map(\.name) == ["First-aid kit"])
    }

    @Test func formatsQuantity() {
        #expect(TruckContents.quantityText(3) == "×3")
        #expect(TruckContents.quantityText(nil) == nil)
    }
}

struct ServiceContactTests {
    @Test func emptyFieldsAreDroppedAndAllEmptyIsNil() {
        #expect(ServiceContact.cleaned(name: "  ", phone: "", website: "", address: "\n") == nil)
        let contact = ServiceContact.cleaned(name: " Main Street Ford ", phone: "", website: "", address: "")
        #expect(contact?.name == "Main Street Ford")
        #expect(contact?.phone == nil)
    }

    @Test func linksForPhoneWebsiteAndAddress() {
        let contact = ServiceContact(name: nil, phone: "(555) 123-4567", website: "mainstreetford.com", address: "12 Main St, Springfield")
        #expect(contact.phoneURL?.absoluteString == "tel:5551234567")
        #expect(contact.websiteURL?.absoluteString == "https://mainstreetford.com")
        #expect(contact.mapsURL?.absoluteString.hasPrefix("https://maps.apple.com/?q=12%20Main%20St") == true)
        #expect(ServiceContact(name: nil, phone: "+1 555 123 4567", website: "http://x.com", address: nil).phoneURL?.absoluteString == "tel:+15551234567")
        #expect(ServiceContact(name: nil, phone: "call Bob", website: "not a site", address: nil).phoneURL == nil)
        #expect(ServiceContact(name: nil, phone: nil, website: "not a site", address: nil).websiteURL == nil)
    }
}

struct ItemMoveTests {
    private func move(_ name: String, by: String = "dan", hoursAgo: Double, to: String = "truck-3") -> ItemMove {
        ItemMove(itemName: name, fromVehicleId: "van-12", fromVehicleName: "Van 12", toVehicleId: to, toVehicleName: "Truck 3",
                 toLocation: "Cab", movedAt: Date.now.addingTimeInterval(-hoursAgo * 3600), movedBy: by, movedByName: "Dan")
    }

    @Test func peopleAreToldOnceAboutOtherPeoplesRecentMoves() {
        let moves = [move("First-aid kit", hoursAgo: 14), move("Chainsaw", by: "me", hoursAgo: 10),
                     move("A week ago", hoursAgo: 24 * 7), move("Spill kit", hoursAgo: 2), move("Too old", hoursAgo: 24 * 31)]
        // Told even if they haven't opened the app for days (records are kept 30 days).
        let unseen = ItemMoves.unseen(moves, seenUpTo: nil, me: "me", canSee: { _ in true })
        #expect(unseen.map(\.itemName) == ["A week ago", "First-aid kit", "Spill kit"])
        // After seeing the first one, only newer moves are left.
        let later = ItemMoves.unseen(moves, seenUpTo: moves[0].movedAt, me: "me", canSee: { _ in true })
        #expect(later.map(\.itemName) == ["Spill kit"])
    }

    @Test func onlyMovesOnTrucksYouCanSee() {
        let moves = [move("Hidden", hoursAgo: 1)]
        #expect(ItemMoves.unseen(moves, seenUpTo: nil, me: "me", canSee: { _ in false }).isEmpty)
        #expect(ItemMoves.unseen(moves, seenUpTo: nil, me: "me", canSee: { $0 == "truck-3" }).count == 1)
    }

    @Test func onLoanLabelStaysUntilMovedBackOrMadePermanent() {
        var item = TruckItem.new()
        item.name = "First-aid kit"
        item.movedFromName = "Van 12"
        item.movedFromVehicleId = "van-12"
        item.movedAt = Date.now.addingTimeInterval(-20 * 86400)
        #expect(ItemMoves.movedLabel(item)?.hasPrefix("On loan from Van 12 since ") == true)
        item.movedFromVehicleId = nil
        #expect(ItemMoves.movedLabel(item) == nil)
        #expect(move("Kit", hoursAgo: 1).summary == "Kit: Van 12 → Truck 3 (Cab)")
    }
}

struct MoveBackTests {
    private func move(_ id: String, from: String, to: String, hoursAgo: Double, returns: ItemMove? = nil) -> ItemMove {
        var m = ItemMove(itemName: "Spill kit", fromVehicleId: from, fromVehicleName: from, toVehicleId: to, toVehicleName: to,
                         toLocation: nil, movedAt: Date.now.addingTimeInterval(-hoursAgo * 3600), movedBy: "dan", movedByName: "Dan")
        m.id = id
        m.itemId = "kit-1"
        m.returnsMoveId = returns?.id
        m.returnsMoveAt = returns?.movedAt
        return m
    }

    @Test func movingBackIsRecognised() {
        let out = move("m1", from: "van-12", to: "car-2", hoursAgo: 5)
        #expect(ItemMoves.moveBeingUndone(itemId: "kit-1", itemName: "Spill kit", from: "car-2", to: "van-12", recent: [out])?.id == "m1")
        // Moving it on to a third truck isn't a move back.
        #expect(ItemMoves.moveBeingUndone(itemId: "kit-1", itemName: "Spill kit", from: "car-2", to: "truck-3", recent: [out]) == nil)
    }

    @Test func peopleWhoHadntSeenTheMoveHearNothing() {
        let out = move("m1", from: "van-12", to: "car-2", hoursAgo: 5)
        let back = move("m2", from: "car-2", to: "van-12", hoursAgo: 1, returns: out)
        #expect(ItemMoves.unseen([back, out], seenUpTo: nil, me: "me", canSee: { _ in true }).isEmpty)
    }

    @Test func peopleWhoSawTheMoveAreToldItWentBack() {
        let out = move("m1", from: "van-12", to: "car-2", hoursAgo: 5)
        let back = move("m2", from: "car-2", to: "van-12", hoursAgo: 1, returns: out)
        let told = ItemMoves.unseen([back, out], seenUpTo: out.movedAt, me: "me", canSee: { _ in true })
        #expect(told.map(\.id) == ["m2"])
        #expect(told.first?.isMoveBack == true)
    }
}


struct PermanentMoveTests {
    @Test func permanentMovesAreNotUndoneByMovingBackAndSayWhereTheyBelong() {
        var out = ItemMove(itemName: "Spill kit", fromVehicleId: "van-12", fromVehicleName: "Van 12", toVehicleId: "car-2",
                           toVehicleName: "Car 2", toLocation: nil, movedAt: .now, movedBy: "mia", movedByName: "Mia")
        out.id = "m1"
        out.itemId = "kit-1"
        out.permanent = true
        #expect(ItemMoves.moveBeingUndone(itemId: "kit-1", itemName: "Spill kit", from: "car-2", to: "van-12", recent: [out]) == nil)
        #expect(out.noticeTitle == "Spill kit (now belongs to Car 2)")
    }

    @Test func aLoanMadePermanentIsToldAboutOnce() {
        var loan = ItemMove(itemName: "Spill kit", fromVehicleId: "van-12", fromVehicleName: "Van 12", toVehicleId: "car-2",
                            toVehicleName: "Car 2", toLocation: nil, movedAt: Date.now.addingTimeInterval(-3600), movedBy: "mia", movedByName: "Mia")
        loan.id = "m1"
        loan.itemId = "kit-1"
        var belongs = loan
        belongs.id = "m2"
        belongs.movedAt = .now
        belongs.permanent = true
        let told = ItemMoves.unseen([belongs, loan], seenUpTo: nil, me: "dan", canSee: { _ in true })
        #expect(told.map(\.id) == ["m2"])
    }
}
