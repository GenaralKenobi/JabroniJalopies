import UIKit
import Vision

/// Reads the tire sticker in a photo, on the phone. The photo isn't kept or sent anywhere.
enum TireStickerReader {
    nonisolated(unsafe) static var lastDump = ""
    static func read(_ image: UIImage) async throws -> TireSticker {
        // Drawing it upright first means the text's positions match what's seen.
        guard let upright = image.preparingThumbnail(of: fitted(image.size, within: 3000))?.uprightCGImage else {
            throw AppError("Couldn't open that photo. Try another one.")
        }
        return try await Task.detached(priority: .userInitiated) {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.recognitionLanguages = ["en-US"]
            // Sizes and pressures aren't words, so don't "correct" them into some.
            request.usesLanguageCorrection = false
            try VNImageRequestHandler(cgImage: upright).perform([request])
            let size = CGSize(width: upright.width, height: upright.height)
            let found = pieces(from: request.results ?? [], imageSize: size)
            lastDump = found.map { "\($0.text)|\(Int($0.center.x))|\(Int($0.center.y))|\(Int($0.width))|\(Int($0.height))" }.joined(separator: "~")
            return TireSticker(pieces: found)
        }.value
    }

    private static func fitted(_ size: CGSize, within limit: CGFloat) -> CGSize {
        let scale = min(1, limit / max(size.width, size.height, 1))
        return CGSize(width: size.width * scale, height: size.height * scale)
    }

    private static func pieces(from results: [VNRecognizedTextObservation], imageSize: CGSize) -> [TireSticker.Piece] {
        // Vision's positions run from 0 to 1 with y going up.
        func point(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x * imageSize.width, y: (1 - p.y) * imageSize.height) }
        // Straighten a tilted photo, going by the slope of the text, so each row lines up.
        let slopes = results.map { result -> CGFloat in
            let left = point(result.bottomLeft), right = point(result.bottomRight)
            return atan2(right.y - left.y, right.x - left.x)
        }.sorted()
        let angle = slopes.isEmpty ? 0 : slopes[slopes.count / 2]
        let straighten = CGAffineTransform(rotationAngle: -angle)
        return results.compactMap { result in
            guard let text = result.topCandidates(1).first?.string else { return nil }
            let top = point(result.topLeft), bottom = point(result.bottomLeft), opposite = point(result.bottomRight)
            let center = CGPoint(x: (top.x + opposite.x) / 2, y: (top.y + opposite.y) / 2)
            return TireSticker.Piece(text: text, center: center.applying(straighten),
                                     height: hypot(top.x - bottom.x, top.y - bottom.y),
                                     width: hypot(opposite.x - bottom.x, opposite.y - bottom.y))
        }
    }
}

private extension UIImage {
    var uprightCGImage: CGImage? {
        if imageOrientation == .up, let cgImage { return cgImage }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let pixels = CGSize(width: size.width * scale, height: size.height * scale)
        return UIGraphicsImageRenderer(size: pixels, format: format).image { _ in
            draw(in: CGRect(origin: .zero, size: pixels))
        }.cgImage
    }
}
