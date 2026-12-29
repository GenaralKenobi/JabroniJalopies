import PDFKit
import UIKit

/// Builds the one PDF that's kept for a receipt, from scanned pages, photos and existing PDFs.
enum ReceiptPDF {
    static let maxPages = 20
    /// The security rules and the server allow just under 20 MB.
    static let maxBytes = 19 * 1024 * 1024
    /// Letter paper's long side in points.
    private static let longSide: CGFloat = 792

    struct Page: Identifiable {
        let id = UUID()
        let page: PDFPage
        let thumbnail: UIImage
    }

    /// A scanned page or photo. 2,000 pixels is what receipts are read at.
    static func page(from image: UIImage, maxDimension: CGFloat = 2000, quality: CGFloat = 0.8) -> Page? {
        guard let jpeg = ImageProcessing.jpeg(image, maxDimension: maxDimension, quality: quality),
              let picture = UIImage(data: jpeg) else { return nil }
        let scale = longSide / max(picture.size.width, picture.size.height)
        let bounds = CGRect(x: 0, y: 0, width: picture.size.width * scale, height: picture.size.height * scale)
        let data = UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            context.beginPage()
            picture.draw(in: bounds)
        }
        guard let page = PDFDocument(data: data)?.page(at: 0) else { return nil }
        return wrap(page)
    }

    /// The pages of an existing PDF.
    static func pages(fromPDF data: Data) throws -> [Page] {
        guard let document = PDFDocument(data: data) else {
            throw AppError("That PDF can't be opened. It may be damaged.")
        }
        guard !document.isLocked else {
            throw AppError("That PDF is protected with a password. Open it, take a screenshot of each page, then add those with Choose Photos.")
        }
        guard document.pageCount > 0 else { throw AppError("That PDF has no pages.") }
        return (0..<document.pageCount).compactMap { document.page(at: $0).map(wrap) }
    }

    private static func wrap(_ page: PDFPage) -> Page {
        Page(page: page, thumbnail: page.thumbnail(of: CGSize(width: 240, height: 320), for: .cropBox))
    }

    /// All the pages as one PDF. If that's too large to send, the pages are saved as smaller pictures.
    static func make(_ pages: [Page]) -> Data? {
        if let data = assemble(pages.map(\.page)), data.count <= maxBytes { return data }
        for (size, quality) in [(CGFloat(2000), CGFloat(0.6)), (1600, 0.5)] {
            let smaller = pages.compactMap { page in
                autoreleasepool { self.page(from: picture(of: page.page, longSide: size), maxDimension: size, quality: quality)?.page }
            }
            guard smaller.count == pages.count else { return nil }
            if let data = assemble(smaller), data.count <= maxBytes { return data }
        }
        return nil
    }

    private static func assemble(_ pages: [PDFPage]) -> Data? {
        let document = PDFDocument()
        for page in pages {
            guard let copy = page.copy() as? PDFPage else { return nil }
            document.insert(copy, at: document.pageCount)
        }
        return document.dataRepresentation()
    }

    private static func picture(of page: PDFPage, longSide: CGFloat) -> UIImage {
        let bounds = page.bounds(for: .cropBox)
        let sideways = page.rotation % 180 != 0
        let size = sideways ? CGSize(width: bounds.height, height: bounds.width) : bounds.size
        let scale = longSide / max(size.width, size.height, 1)
        return page.thumbnail(of: CGSize(width: size.width * scale, height: size.height * scale), for: .cropBox)
    }
}
