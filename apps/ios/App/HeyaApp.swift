import SwiftUI
import WidgetKit

@main
struct HeyaApp: App {
    init() {
        // Never stop the owner's music on opening: the English tab lives from launch and its engine can wake the
        // session, which in iOS's default (solo ambient) silences other apps. Heya's own sounds mix in.
        SpeechAudio.idle()
        // Navigation titles and bar buttons are UIKit's; give them Geist too.
        UINavigationBar.appearance().titleTextAttributes = [.font: Typeface.uiFont(size: 17, weight: .semibold), .foregroundColor: Palette.inkUI]
        UIBarButtonItem.appearance().setTitleTextAttributes([.font: Typeface.uiFont(size: 17, weight: .regular)], for: .normal)
        let bar = UINavigationBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = Palette.groundUI
        bar.shadowColor = .clear
        bar.titleTextAttributes = [.font: Typeface.uiFont(size: 17, weight: .semibold), .foregroundColor: Palette.inkUI]
        bar.largeTitleTextAttributes = [.font: Typeface.uiFont(size: 30, weight: .semibold), .foregroundColor: Palette.inkUI]
        // The look before iOS 26 (`UIDesignRequiresCompatibility`) writes the back button as an arrow and
        // 返回 in the app's tint, the accent; iOS 26 drew a plain arrow. Kept so: the arrow alone, in the ink.
        let back = UIImage(systemName: "chevron.backward", withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold))?
            .withTintColor(Palette.inkUI, renderingMode: .alwaysOriginal)
        bar.setBackIndicatorImage(back, transitionMaskImage: back)
        // Each pushed page takes the title away (`pushedPage`); clear words cover one pushed without it.
        for state in [bar.backButtonAppearance.normal, bar.backButtonAppearance.highlighted] {
            state.titleTextAttributes = [.foregroundColor: UIColor.clear]
        }
        UINavigationBar.appearance().standardAppearance = bar
        UINavigationBar.appearance().scrollEdgeAppearance = bar
        UINavigationBar.appearance().compactAppearance = bar
        // iOS relaunches the app in the background when the phone crosses a home or office circle: the location
        // manager's delegate must be there from the start for the crossing to be delivered.
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil {
            let began = RelayTrace.now()
            PlaceFence.shared.activate()
            RelayTrace.log("launch place-fence ms=\(RelayTrace.ms(since: began))")
        }
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil {
                    Color.clear
                } else {
                    appContent
                }
            }
        }
    }
    @ViewBuilder private var appContent: some View {
        #if DEBUG
        if let page = DesignDemoView.page { DesignDemoView(page: page) }
        else { RootView() }
        #else
        RootView()
        #endif
    }
}

extension AppModel {
    /// The app's one model: made on first use and started at once. (Not from the view's `onAppear`: before the
    /// chat exists the view has nothing in it, and an empty view never appears.)
    static let shared: AppModel = {
        let model = AppModel()
        model.start()
        return model
    }()
}

struct RootView: View {
    /// Always the same model. SwiftUI may build `RootView` again and keep only the first `@State` value, but
    /// `AppModel()` written here would run each time. Extra models used to start chats of their own: the server,
    /// which keeps two event streams per device, cut them in turn every second, and the queue went out twice. Now
    /// a model talks to the server only once started, and only the shared one is.
    @State private var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(HeyaTheme.storageKey) private var theme = HeyaTheme.warm.rawValue
    @AppStorage(Appearance.storageKey) private var appearance = Appearance.system.rawValue

    var body: some View {
        Group {
            switch model.phase {
            case .cloud:
                CloudFlowView(model: model)
            case .cloudChat:
                if let chat = model.chat { HeyaTabs(chat: chat, cloud: model.cloud) }
            }
        }
        // Two accounts of one person: asked wherever the app is.
        .modifier(CloudMergeAlert(cloud: model.cloud))
        // A new theme draws everything again: the palette's colors read it when they resolve.
        .id(theme)
        .onChange(of: theme) { _, key in Palette.theme = HeyaTheme(rawValue: key) ?? .warm }
        .preferredColorScheme((HeyaTheme(rawValue: theme)?.darkOnly ?? false) ? .dark : Appearance(rawValue: appearance)?.scheme)
        .tint(Palette.accentInk)
        // Text follows the reading size set in iOS, up to the second accessibility size; past that the cards
        // and the header no longer fit a phone.
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .onOpenURL { model.open($0) }
        // The language: the system's own controls take its formats, and the widget says its words again.
        // The phone's languages may have changed while Heya was away.
        .environment(\.locale, L.locale)
        .onChange(of: L.language) { _, _ in WidgetCenter.shared.reloadAllTimelines() }
        .onChange(of: scenePhase) { _, phase in
            // `.inactive` (Control Center, app switcher peek) keeps the connection; only leaving for real closes it.
            if phase == .active { LanguageStore.shared.refresh() }
            if phase == .active { model.scenePhaseChanged(active: true) }
            if phase == .background {
                model.scenePhaseChanged(active: false)
                // What was answered or opened here shows on the home-screen widget without waiting for its timer.
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
    }
}

/// Three tabs, Home, New task and Settings, and after Home a tab
/// for each feature the registry puts there that heya serves (: English); the home
/// page is the Mac's left column, a row pushes its page and the tab bar steps aside there.
/// The bar is drawn here, not by `TabView`: on iOS 26 the system one floats as a glass capsule over the list, and
/// 老板  wants it fixed to the bottom, as in `docs/app-design/phone.html`.
struct HeyaTabs: View {
    let chat: ChatModel
    /// The account page's model; nil only on design demo pages.
    let cloud: CloudModel?

    enum Tab: Hashable {
        case home, feature(String), new, settings
        var feature: String? { if case let .feature(name) = self { name } else { nil } }
    }
    @State private var selectedTab: Tab
    @State private var features: FeatureTabsModel
    @State private var homePath: [HomeRoute]
    /// Settings' pages pushed by value: only 完整记录 (the main chat).
    @State private var settingsPath: [HomeRoute] = []
    @State private var keyboardShown = false
    #if DEBUG
    /// Design demo only: drives the feature tab for the screenshots (`-HeyaDesignDemo english…`).
    var demo: ((FeatureTabsModel, @escaping (Tab) -> Void) async -> Void)?
    #endif

    init(chat: ChatModel, cloud: CloudModel? = nil, tab: Tab = .home, path: [HomeRoute] = []) {
        self.chat = chat
        self.cloud = cloud
        _selectedTab = State(initialValue: tab)
        _homePath = State(initialValue: path)
        _features = State(initialValue: FeatureTabsModel(client: chat.client))
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                // All three stay alive, so each keeps its place and scroll when you come back to it.
                NavigationStack(path: $homePath) {
                    HomeView(chat: chat, path: $homePath, apps: features.apps, visible: selectedTab == .home)
                        .navigationDestination(for: HomeRoute.self) { route in
                            Group { switch route {
                            case let .task(id): TaskDetailView(chat: chat, id: id, path: $homePath)
                            case .highlights: HighlightsView(chat: chat, path: $homePath)
                            case .chat: ChatView(chat: chat)
                            case .closed: ClosedTasksView(chat: chat, path: $homePath)
                            case .todos: TodoView(model: chat.review)
                            case .research: ResearchListView(model: chat.review, path: $homePath)
                            case let .report(report): ResearchReportView(model: chat.review, report: report)
                            case let .feature(name):
                                if let feature = FeatureRegistry.named(name) { feature.page(FeatureContext(name: name, client: chat.client)) }
                            case .toolkit: ToolkitView(model: chat.review.toolkit)
                            } }
                            .pushedPage()
                        }
                }
                .tabPage(selectedTab == .home)
                ForEach(FeatureRegistry.tabs(features.apps.names)) { feature in
                    if let context = features.contexts[feature.name] {
                        FeatureTab(feature: feature, context: context, chat: chat, watch: features.watches[feature.name]) {
                            openNeeds(leaving: feature.name)
                        }
                        .tabPage(selectedTab == .feature(feature.name))
                    }
                }
                NavigationStack {
                    NewTaskView(model: chat.seats, onOpen: { id in
                        // Started stays on the form; its toast opens the task, on Home.
                        selectedTab = .home
                        homePath = [.task(id)]
                    }, chat: chat)
                }
                .tabPage(selectedTab == .new)
                NavigationStack(path: $settingsPath) {
                    SettingsView(chat: chat, cloud: cloud)
                        .navigationDestination(for: HomeRoute.self) { route in
                            if route == .chat { ChatView(chat: chat).pushedPage() }
                        }
                }
                .tabPage(selectedTab == .settings)
            }
            // Below the pages, not a safe-area inset over them: the pages' own bottom insets (Start task) sat under it.
            // A pushed task or chat has its own composer at the bottom; the keyboard covers the bar, as the system one did.
            if !(selectedTab == .home && !homePath.isEmpty) && !(selectedTab == .settings && settingsPath.contains(.chat)) && !keyboardShown
                && !features.hidesBar(on: selectedTab.feature) {
                VStack(spacing: 0) {
                    if let note = features.leaveNote {
                        FeatureLeaveNote(text: note) { features.leaveNote = nil; openNeeds(leaving: nil) }
                            .transition(.opacity)
                    }
                    HeyaTabBar(selected: $selectedTab, features: FeatureRegistry.tabs(features.apps.names).map { ($0.name, $0.title, $0.icon) },
                               homeBadge: HomeLists.make(tasks: chat.taskSnapshot, pending: chat.pendingItems).needs.count)
                }
            }
        }
        .overlay {
            // Features' overlays over every tab: a tap on one opens its tab.
            ForEach(FeatureRegistry.shown(features.apps.names).filter { $0.overlay != nil }) { feature in
                feature.overlay?(overlayContext(feature.name))
            }
        }
        // Once the keyboard has said it is going, its strip no longer counts: on the phone a strip left behind
        // after typing lifted the bar about 48pt off the bottom.
        .ignoresSafeArea(keyboardShown ? [] : .keyboard, edges: .bottom)
        .animation(.easeInOut(duration: 0.2), value: features.hidesBar(on: selectedTab.feature))
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardShown = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardShown = false }
        #if DEBUG
        .task { await demo?(features, { selectedTab = $0 }) }
        #endif
        .onChange(of: features.apps.names, initial: true) { _, names in
            features.prepare(FeatureRegistry.tabs(names).map(\.name))
            // A tab whose feature heya no longer serves goes away; Home in its place.
            if case let .feature(name) = selectedTab, !FeatureRegistry.tabs(names).contains(where: { $0.name == name }) { selectedTab = .home }
        }
        .onChange(of: selectedTab) { old, new in
            if case let .feature(name) = old { features.leave(name, lists: lists, tasks: chat.taskSnapshot) }
            if case let .feature(name) = new { features.enter(name, lists: lists, tasks: chat.taskSnapshot) }
        }
        .onChange(of: selectedTab) {
            // A field on the tab left behind keeps its focus (the pages stay alive), so its keyboard hung over Home
            // after Start task or a tab tap, with nothing there to put it away.
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .onChange(of: chat.newTaskTick) { selectedTab = .new }
        .onChange(of: chat.openTaskTick, initial: true) {
            // A chat line about a task: its page, over the chat.
            guard let id = chat.taskToOpen else { return }
            selectedTab = .home
            if homePath.last != .task(id) { homePath.append(.task(id)) }
        }
        .onChange(of: chat.notificationPage, initial: true) {
            guard let page = chat.notificationPage?.page else { return }
            let route: HomeRoute
            switch page {
            case .highlights: route = .highlights
            case .toolkit: route = .toolkit
            case .circle: route = .feature("english")
            }
            selectedTab = .home
            if homePath.last != route { homePath.append(route) }
        }
        .onChange(of: chat.showChatTick, initial: true) {
            guard chat.showChatTick > 0 else { return }
            // Reminders, links and a task's 「你在聊天 14:16 说的」 bring the main chat to the front, over what was open;
            // open in Settings' 完整记录, it is already there. One chat page at a time: two would both present its sheets.
            if selectedTab == .settings && settingsPath.last == .chat { return }
            settingsPath.removeAll { $0 == .chat }
            selectedTab = .home
            if homePath.last != .chat { homePath.append(.chat) }
        }
        .onChange(of: settingsPath) { _, now in
            if now.contains(.chat), let at = homePath.firstIndex(of: .chat) { homePath.removeSubrange(at...) }
        }
    }
}

extension HeyaTabs {
    private var lists: HomeLists { HomeLists.make(tasks: chat.taskSnapshot, pending: chat.pendingItems) }

    private func overlayContext(_ name: String) -> FeatureContext {
        var context = FeatureContext(name: name, client: chat.client)
        context.open = {
            if FeatureRegistry.tabs(features.apps.names).contains(where: { $0.name == name }) { selectedTab = .feature(name) }
            else { selectedTab = .home; homePath = [.feature(name)] }
        }
        return context
    }

    /// From a feature's tab, to what waits: the one need itself, or Home with Needs you and New reports on top. The
    /// feature's page stays as it is, to carry on with after.
    private func openNeeds(leaving name: String?) {
        if let name { features.quietLeave(name) }
        let needs = lists.needs
        selectedTab = .home
        if needs.count == 1, let need = needs.first {
            homePath = [need.task.map { .task($0) } ?? .highlights]
        } else {
            homePath = []
        }
    }
}

/// The features with tabs: their contexts, made once so their pages live on, whether each is on screen, and what the
/// shell watches while the owner is in one.
@MainActor @Observable
final class FeatureTabsModel {
    let apps: AppsModel
    private let client: APIClient
    private(set) var contexts: [String: FeatureContext] = [:]
    private(set) var watches: [String: FeatureWatch] = [:]
    /// The features whose page is in a round, from its start to its way back home: on their tab the bottom bar is put
    /// away, as on an open task. Kept across leaving the tab, as the page keeps its round.
    private(set) var practising: Set<String> = []
    var leaveNote: String?
    private var quiet: Set<String> = []
    private var noteTask: Task<Void, Never>?

    init(client: APIClient) {
        self.client = client
        apps = AppsModel(client: client)
    }

    func prepare(_ names: [String]) {
        for name in names where contexts[name] == nil {
            contexts[name] = FeatureContext(name: name, client: client, stage: FeatureStage(shown: false)) { [weak self] event in
                self?.hear(event, from: name)
            }
        }
    }

    func hear(_ event: FeatureEvent, from name: String) {
        watches[name]?.hear(event)
        switch event {
        case .started: practising.insert(name)
        case .home: practising.remove(name)
        case .finished: break
        }
    }

    /// Whether the bottom bar is put away: the tab on screen is a feature in a round.
    func hidesBar(on feature: String?) -> Bool { feature.map(practising.contains) ?? false }

    func enter(_ name: String, lists: HomeLists, tasks: [TaskSummary], now: Date = Date()) {
        contexts[name]?.stage.shown = true
        watches[name] = FeatureWatch(since: now, lists: lists, tasks: tasks)
        quiet.remove(name)
        noteTask?.cancel()
        leaveNote = nil
    }

    /// Leaving to look at what waits: no note on the way, the owner is going there.
    func quietLeave(_ name: String) { quiet.insert(name) }

    /// Leaving the tab: a few seconds of what came meanwhile, after a minute of practice or when there is news.
    func leave(_ name: String, lists: HomeLists, tasks: [TaskSummary], now: Date = Date()) {
        contexts[name]?.stage.shown = false
        guard let watch = watches.removeValue(forKey: name), !quiet.contains(name) else { return }
        guard now.timeIntervalSince(watch.since) >= 60 || watch.hasNews(lists: lists, tasks: tasks) else { return }
        leaveNote = watch.summary(now: now, lists: lists, tasks: tasks)
        noteTask?.cancel()
        noteTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            guard !Task.isCancelled else { return }
            self?.leaveNote = nil
        }
    }
}

/// The bottom bar: fixed, full width, a hairline on top, the nav colour down into the home indicator's strip.
private struct HeyaTabBar: View {
    @Binding var selected: HeyaTabs.Tab
    /// The features with a tab: name, title, symbol.
    var features: [(String, String, String)] = []
    let homeBadge: Int

    var body: some View {
        HStack(spacing: 0) {
            item(.home, L.home.tabTitle, "house", badge: homeBadge)
            ForEach(features, id: \.0) { feature in item(.feature(feature.0), feature.1, feature.2, badge: 0) }
            item(.new, L.newTask.title, "plus", badge: 0)
            item(.settings, L.settings.title, "gearshape", badge: 0)
        }
        .padding(.top, 6)
        .background(Palette.nav.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 1 / UIScreen.main.scale) }
    }

    private func item(_ tab: HeyaTabs.Tab, _ title: String, _ symbol: String, badge: Int) -> some View {
        let on = selected == tab
        return Button { selected = tab } label: {
            VStack(spacing: 3) {
                Image(systemName: symbol).font(.system(size: 22, weight: on ? .semibold : .regular))
                    .frame(height: 26)
                    .overlay(alignment: .topTrailing) {
                        if badge > 0 {
                            Text(verbatim: "\(badge)").font(.geist(11, .semibold)).foregroundStyle(Palette.onAccent)
                                .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
                                .background(Palette.accent, in: Capsule())
                                .offset(x: 12, y: -4)
                        }
                    }
                    .accessibilityHidden(true)
                Text(title).font(.geist(11, on ? .semibold : .medium))
            }
            .foregroundStyle(on ? Palette.accentInk : Palette.ink2)
            .frame(maxWidth: .infinity, minHeight: 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(badge > 0 ? "\(title), \(badge)" : title)
        .accessibilityAddTraits(on ? [.isSelected] : [])
    }
}

private extension View {
    /// One tab's page in the stack: shown when it is the selected one, otherwise kept but out of sight and reach.
    func tabPage(_ shown: Bool) -> some View {
        opacity(shown ? 1 : 0).allowsHitTesting(shown).accessibilityHidden(!shown)
    }
}
