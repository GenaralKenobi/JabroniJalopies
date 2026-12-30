import SwiftUI

/// An icon right beside its text, both in the text's color. For badges, captions, banners and
/// buttons: in a list, the standard style leaves room for a column of icons, which looks like a gap,
/// and tints the icon orange, which hides it on an orange button.
struct TightLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            configuration.icon
            configuration.title
        }
    }
}

extension LabelStyle where Self == TightLabelStyle {
    static var tight: TightLabelStyle { TightLabelStyle() }
}
