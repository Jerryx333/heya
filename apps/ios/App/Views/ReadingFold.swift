import SwiftUI

/// Tells when the owner scrolls back to read (main chat): moving up, well clear of the end, sets
/// `folded`; back near the end clears it. Only the owner's own drag sets it, so layout changes, new messages, a page
/// of older ones or the room a fold gives back cannot. Needs iOS 18's scroll phases; on 17 nothing changes.
struct ReadingFold: ViewModifier {
    let folded: Bool
    let set: (Bool) -> Void
    /// Where the owner's scroll began, while one is under way.
    @State private var startY: CGFloat?
    @State private var y: CGFloat = 0

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .onScrollPhaseChange { old, phase in
                    if phase == .interacting, old == .idle { startY = y }
                    if phase == .idle { startY = nil }
                }
                .onScrollGeometryChange(for: [CGFloat].self) { geo in
                    [geo.contentOffset.y, geo.contentSize.height - geo.contentOffset.y - geo.containerSize.height + geo.contentInsets.bottom]
                } action: { _, now in
                    y = now[0]
                    let below = now[1]
                    if below < 60 { if folded { set(true) } }
                    else if let startY, !folded, below > 160, y < startY - 40 { set(false) }
                }
        } else {
            content
        }
    }
}

/// Keeps the latest in view when the timeline's room shrinks under an owner who is at the end: the keyboard coming
/// up, the footer growing (: the rows no longer lay out again for the
/// keyboard, which was what had kept the end in view). Needs iOS 18's scroll geometry; on 17 nothing changes.
struct StayAtEnd: ViewModifier {
    let atEnd: Bool
    let toEnd: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.height - $0.contentInsets.bottom } action: { old, now in
                if atEnd, now < old - 1 { toEnd() }
            }
        } else {
            content
        }
    }
}
