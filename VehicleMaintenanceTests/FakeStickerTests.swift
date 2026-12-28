import Testing
import UIKit
@testable import VehicleMaintenance

@Suite(.serialized) struct FakeStickerTests {
    @Test(arguments: [0, 0.06, -0.08] as [CGFloat]) func threeColumns(tilt: CGFloat) async throws {
        let s = try await TireStickerReader.read(FakeSticker.image(tilt: tilt))
        Issue.record("DUMP tilt \(tilt) \(TireStickerReader.lastDump) END front \(String(describing: s.front)) rear \(String(describing: s.rear)) spare \(String(describing: s.spare))")
        #expect(s.front == .init(size: "LT245/75R17", pressure: 55))
        #expect(s.rear == .init(size: "LT235/80R17", pressure: 80))
        #expect(s.spare == .init(size: "T145/80D17", pressure: 60))
    }
    @Test(arguments: [0, 0.06, -0.08] as [CGFloat]) func spanning(tilt: CGFloat) async throws {
        let s = try await TireStickerReader.read(FakeSticker.image(tilt: tilt, spanning: true))
        Issue.record("DUMP tilt \(tilt) \(TireStickerReader.lastDump) END front \(String(describing: s.front)) rear \(String(describing: s.rear)) spare \(String(describing: s.spare))")
        #expect(s.front == .init(size: "LT245/75R17E", pressure: 55))
        #expect(s.rear == .init(size: "LT245/75R17E", pressure: 80))
    }
}
