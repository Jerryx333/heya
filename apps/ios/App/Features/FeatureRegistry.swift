import SwiftUI

/// A feature module built into Heya (docs/design/app.md「功能模块」): its name in heya's `app.plugins`, its row on the
/// home page or its tab, and its page. Its code lives in `Features/<Name>/` and reaches the Mac only through the context.
struct HeyaFeature: Identifiable {
    /// Where the shell puts it: a row in the home page's Apps group, or a tab of
    /// its own in the bottom bar, after Home.
    enum Placement: Equatable { case apps, tab }

    let name: String
    var title: String { titleText() }
    private let titleText: () -> String
    let icon: String
    var detail: String { detailText() }
    private let detailText: () -> String
    var placement: Placement = .apps
    let page: (FeatureContext) -> AnyView
    /// Drawn over the whole App, whichever tab shows (: something thrown at me); hears FeatureFrames.
    var overlay: ((FeatureContext) -> AnyView)?

    init(name: String, title: @autoclosure @escaping () -> String, icon: String,
         detail: @autoclosure @escaping () -> String, placement: Placement = .apps,
         overlay: ((FeatureContext) -> AnyView)? = nil, page: @escaping (FeatureContext) -> AnyView) {
        self.name = name; titleText = title; self.icon = icon; detailText = detail
        self.placement = placement; self.overlay = overlay; self.page = page
    }

    var id: String { name }
}

/// The only place the shell names a feature; `scripts/feature-boundary.ts` keeps it that way.
enum FeatureRegistry {
    static let all: [HeyaFeature] = [EnglishFeature.feature]

    /// Built in and served by heya, in this order.
    static func shown(_ names: [String], in list: [HeyaFeature] = all) -> [HeyaFeature] { list.filter { names.contains($0.name) } }

    /// Those served that sit in the home page's Apps group.
    static func appsGroup(_ names: [String], in list: [HeyaFeature] = all) -> [HeyaFeature] {
        shown(names, in: list).filter { $0.placement == .apps }
    }

    /// Those served that have a tab: the bottom bar is Home, these, New task, Settings.
    static func tabs(_ names: [String], in list: [HeyaFeature] = all) -> [HeyaFeature] {
        shown(names, in: list).filter { $0.placement == .tab }
    }

    static func named(_ name: String) -> HeyaFeature? { all.first { $0.name == name } }
}
