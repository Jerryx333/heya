import SwiftUI
import WidgetKit

/// The home-screen widget: how many things need the owner, new reports and
/// running tasks, and the first few of them; a row opens its task. Signed as this phone, through `MacLink` (the
/// Heya account's relay to the Mac the app used last; the old pairing before signing in), as the share extension.
@main
struct HeyaWidgets: WidgetBundle {
    var body: some Widget {
        HomeWidget()
    }
}

struct HomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "home", provider: HomeProvider()) { entry in
            HomeWidgetView(entry: entry)
                .containerBackground(Palette.ground, for: .widget)
        }
        .configurationDisplayName("Heya")
        .description(L.widget.description)
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct HomeEntry: TimelineEntry {
    enum State {
        case snapshot(WidgetSnapshot, stale: Bool)
        case notPaired
        case failed(DeferredText)
    }

    let date: Date
    let state: State
}

struct HomeProvider: TimelineProvider {
    /// iOS spaces refreshes out by its own budget; the app also asks for one each time it goes to the background.
    static let refresh: TimeInterval = 15 * 60
    static let cacheKey = "widget.snapshot"

    func placeholder(in context: Context) -> HomeEntry {
        LanguageStore.shared.refresh()
        return HomeEntry(date: Date(), state: .snapshot(WidgetSnapshot(needs: 0, reports: 0, running: 0, rows: [], at: Date()), stale: false))
    }

    func getSnapshot(in context: Context, completion: @escaping (HomeEntry) -> Void) {
        LanguageStore.shared.refresh()
        if context.isPreview, let cached = Self.cached() {
            completion(HomeEntry(date: Date(), state: .snapshot(cached, stale: false)))
            return
        }
        Task { completion(await Self.load()) }
    }

    func getTimeline(in context: Context, completion: @escaping (WidgetKit.Timeline<HomeEntry>) -> Void) {
        LanguageStore.shared.refresh()
        Task {
            let entry = await Self.load()
            completion(WidgetKit.Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(Self.refresh))))
        }
    }

    static func load() async -> HomeEntry {
        let now = Date()
        // Through the account's relay when signed in, else the old pairing.
        guard case let .success(link) = MacLink.open() else {
            return HomeEntry(date: now, state: .notPaired)
        }
        let client = link.client
        defer { Task { await link.close() } }
        do {
            async let pending = client.pending()
            async let tasks = client.tasks()
            let snapshot = WidgetSnapshot.make(tasks: try await tasks, pending: try await pending.items, now: now)
            if let data = try? JSONEncoder().encode(snapshot) { UserDefaults.standard.set(data, forKey: cacheKey) }
            return HomeEntry(date: now, state: .snapshot(snapshot, stale: false))
        } catch where MacLink.isOut(error) {
            return HomeEntry(date: now, state: .notPaired)
        } catch {
            // Out of reach for now: the last good one, marked with its time.
            if let cached = cached() { return HomeEntry(date: now, state: .snapshot(cached, stale: true)) }
            return HomeEntry(date: now, state: .failed(DeferredText(ShareSender.reason(error))))
        }
    }

    static func cached() -> WidgetSnapshot? {
        UserDefaults.standard.data(forKey: cacheKey).flatMap { try? JSONDecoder().decode(WidgetSnapshot.self, from: $0) }
    }
}
