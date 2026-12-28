import UIKit
enum FakeSticker {
    static func image(tilt: CGFloat = 0.06, spanning: Bool = false) -> UIImage {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 1500), format: format).image { c in
            UIColor.darkGray.setFill(); c.fill(CGRect(x: 0, y: 0, width: 2400, height: 1500))
            c.cgContext.translateBy(x: 1200, y: 750); c.cgContext.rotate(by: tilt); c.cgContext.translateBy(x: -1000, y: -550)
            UIColor.white.setFill(); c.fill(CGRect(x: 0, y: 0, width: 2000, height: 1100))
            func t(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat = 52) {
                (s as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [.font: UIFont.systemFont(ofSize: size, weight: .semibold), .foregroundColor: UIColor.black])
            }
            t("TIRE AND LOADING INFORMATION", 500, 40, 64)
            t("SEATING CAPACITY   TOTAL 5   FRONT 2   REAR 3", 120, 180)
            t("The combined weight of occupants and cargo should never exceed 500 kg or 1102 lbs.", 120, 300, 40)
            if spanning {
                t("FRONT", 800, 440); t("REAR", 1450, 440)
                t("TIRE SIZE", 120, 580); t("LT245/75R17E", 1030, 580)
                t("COLD KPA", 120, 710); t("380", 830, 710); t("550", 1470, 710)
                t("COLD PSI", 120, 840); t("55", 840, 840); t("80", 1480, 840)
            } else {
                t("FRT", 650, 440); t("RR", 1150, 440); t("SPARE", 1600, 440)
                t("SIZE", 120, 580); t("LT245/75R17", 530, 580, 46); t("LT235/80R17", 1010, 580, 46); t("T145/80D17", 1520, 580, 46)
                t("PRESSURE", 120, 710); t("55 PSI", 620, 710); t("80 PSI", 1100, 710); t("60 PSI", 1600, 710)
            }
            t("SEE OWNER'S MANUAL FOR ADDITIONAL INFORMATION", 120, 1000, 40)
        }
    }
}
