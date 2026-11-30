import SwiftUI

/// The Mac’s three settings groups, with the phone’s existing utilities kept below.
struct SettingsView: View {
    let chat: ChatModel
    /// Nil only on design demo pages.
    var cloud: CloudModel? = nil

    @State private var settings: TeamSettingsModel
    @State private var accounts: AIAccountsModel

    init(chat: ChatModel, cloud: CloudModel? = nil) {
        self.chat = chat
        self.cloud = cloud
        _settings = State(initialValue: TeamSettingsModel(client: chat.client))
        _accounts = State(initialValue: AIAccountsModel(client: chat.client))
    }

    @State private var confirmRestart = false
    @State private var restartSent = false
    @AppStorage(HeyaTheme.storageKey) private var theme = HeyaTheme.warm.rawValue
    @AppStorage(Appearance.storageKey) private var appearance = Appearance.system.rawValue
    @AppStorage(TaskAlert.vibrateKey) private var alertVibrate = true
    @AppStorage(TaskAlert.soundKey) private var alertSound = true

    var body: some View {
        List {
            SwitchesSettingsView(client: chat.client)
            Section {
                NavigationLink { AgentsView(chat: chat).pushedPage() } label: {
                    SettingsRow(icon: "sparkles", title: L.settings.agents, subtitle: SettingsPresentation.sources(settings.roster, accounts: accounts.list)) { EmptyView() }
                }
                NavigationLink { DeviceSettingsView(chat: chat, cloud: cloud).pushedPage() } label: {
                    SettingsRow(icon: "laptopcomputer.and.iphone", title: L.settings.devices, subtitle: L.devices.hostSummary(currentHost)) { EmptyView() }
                }
            } footer: { SettingsFooter(text: SettingsPresentation.askAI) }
            .listRowBackground(Palette.card)

            Section {
                NavigationLink { PersonalSettingsView(client: chat.client).pushedPage() } label: {
                    SettingsRow(icon: "person.crop.circle", title: L.personal.title, subtitle: L.personal.habits) { EmptyView() }
                }
                NavigationLink { MemoryView(client: chat.client).pushedPage() } label: {
                    SettingsRow(icon: "brain", title: L.settings.memory) { EmptyView() }
                }
                NavigationLink { TerminalView(client: chat.client, session: "main").pushedPage() } label: {
                    SettingsRow(icon: "terminal", title: L.settings.mainTerminal) { EmptyView() }
                }
            }
            .listRowBackground(Palette.card)

            Section {
                NavigationLink { ThemeView().pushedPage() } label: {
                    SettingsRow(icon: "paintpalette", title: L.settings.theme) { Text(verbatim: themeWord) }
                }
                NavigationLink { LanguageView().pushedPage() } label: {
                    SettingsRow(icon: "globe", title: L.settings.language) { Text(verbatim: LanguageStore.shared.choice?.autonym ?? L.settings.languageSystem) }
                }
                NavigationLink { PlacesView().pushedPage() } label: {
                    SettingsRow(icon: "mappin.and.ellipse", title: L.settings.places) { Text(verbatim: PlacesView.word) }
                }
            }
            .listRowBackground(Palette.card)

            // New things on an open task page buzz and sound; either can be turned off.
            Section {
                SettingsSwitch(icon: "iphone.radiowaves.left.and.right", title: L.settings.alertVibrate, isOn: $alertVibrate)
                SettingsSwitch(icon: "speaker.wave.2", title: L.settings.alertSound, isOn: $alertSound)
            } header: {
                Text(L.settings.alerts).font(.geist(13)).foregroundStyle(Palette.ink2).textCase(nil)
            } footer: { SettingsFooter(text: L.settings.alertsFooter) }
            .listRowBackground(Palette.card)

            Section {
                Button { confirmRestart = true } label: {
                    HStack(spacing: 12) {
                        SettingsTile(icon: "arrow.clockwise")
                        Text(L.settings.restart).foregroundStyle(restartSent ? Palette.ink2 : Palette.accentInk)
                        Spacer(minLength: 8)
                        if restartSent { Text(L.settings.sent).foregroundStyle(Palette.ink2) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(restartSent)
            }
            .listRowBackground(Palette.card)

            Section {
                // The main chat, moved here when 要事 took its place on Home: read and write as before.
                NavigationLink(value: HomeRoute.chat) {
                    SettingsRow(icon: "bubble.left", title: L.find.fullHistory) { Text(verbatim: L.settings.mainChat) }
                }
                SettingsRow(icon: "info.circle", title: L.settings.version) {
                    Text(verbatim: AppVersion.version).textSelection(.enabled)
                }
            }
            .listRowBackground(Palette.card)
        }
        .font(.geist(16))
        .foregroundStyle(Palette.ink)
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        // No title of the bar's own: with one, iOS kept room for a large title under ours and the list sat low
        //.
        .navigationBarTitleDisplayMode(.inline)
        .contentMargins(.top, 4, for: .scrollContent)
        .tabTitle(L.settings.title)
        .task { await settings.load(); await accounts.load() }
        .confirmationDialog(L.settings.restartPrompt, isPresented: $confirmRestart, titleVisibility: .visible) {
            Button(L.settings.restart) {
                chat.restartSession()
                restartSent = true
            }
        } message: {
            Text(L.settings.restartNote(running: chat.progress?.phase.isRunning == true))
        }
    }

    private var currentHost: String {
        if let cloud, case let .ready(link) = cloud.stage { return link.hostName }
        return L.settings.disconnected
    }

    private var themeWord: String {
        let name = settingsThemeName(HeyaTheme(rawValue: theme) ?? .warm)
        let look = Appearance(rawValue: appearance) ?? .system
        return look == .system ? name : name + " · " + settingsAppearanceName(look)
    }
}

/// A settings row: its icon on a tile, the name, and what it is now on the right.
private struct SettingsRow<Value: View>: View {
    let icon: String
    let title: String
    var subtitle: String? = nil
    @ViewBuilder let value: () -> Value

    var body: some View {
        LabeledContent {
            value().font(.geist(13)).foregroundStyle(Palette.ink2).lineLimit(1)
        } label: {
            HStack(spacing: 12) {
                SettingsTile(icon: icon)
                if let subtitle { SettingsSummary(title: title, subtitle: subtitle) }
                else { Text(title) }
            }
        }
    }
}

/// A settings row that turns something on or off, its icon on a tile as the other rows have.
private struct SettingsSwitch: View {
    let icon: String
    let title: String
    @Binding var isOn: Bool

    var body: some View {
        Toggle(isOn: $isOn) {
            HStack(spacing: 12) {
                SettingsTile(icon: icon)
                Text(title)
            }
        }
        .tint(Palette.accentInk)
    }
}

/// A section's icon on a quiet tile in the theme's sand, as in the Mac's settings column.
private struct SettingsTile: View {
    let icon: String

    var body: some View {
        Image(systemName: icon)
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(Palette.ink2)
            .frame(width: 28, height: 28)
            .background(Palette.card2, in: RoundedRectangle(cornerRadius: 7.5, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// The five themes and light / dark / system (, as on the Mac).
struct ThemeView: View {
    @AppStorage(HeyaTheme.storageKey) private var theme = HeyaTheme.warm.rawValue
    @AppStorage(Appearance.storageKey) private var appearance = Appearance.system.rawValue

    var body: some View {
        List {
            Section {
                ForEach(HeyaTheme.allCases) { item in
                    Button { theme = item.rawValue } label: {
                        HStack(spacing: 12) {
                            Circle().fill(item.swatch).frame(width: 20, height: 20).accessibilityHidden(true)
                            Text(verbatim: settingsThemeName(item)).foregroundStyle(Palette.ink)
                            Spacer(minLength: 8)
                            PixelEmblem(theme: item)
                            if theme == item.rawValue {
                                Image(systemName: "checkmark").font(.geist(15, .semibold)).foregroundStyle(Palette.accentInk)
                            }
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityAddTraits(theme == item.rawValue ? .isSelected : [])
                }
            } footer: { SettingsFooter(text: L.settings.darkOnlyFooter) }
            .listRowBackground(Palette.card)
            Section {
                Picker(L.settings.appearance, selection: $appearance) {
                    ForEach(Appearance.allCases) { item in Text(verbatim: settingsAppearanceName(item)).tag(item.rawValue) }
                }
            } footer: { SettingsFooter(text: L.settings.appearanceFooter) }
            .listRowBackground(Palette.card)
        }
        .font(.geist(16)).foregroundStyle(Palette.ink).scrollContentBackground(.hidden).background(Palette.ground)
        .navigationTitle(L.settings.theme).navigationBarTitleDisplayMode(.inline)
    }
}

/// Settings → 语言: follow the phone, 简体中文 or English; a pick shows at once.
struct LanguageView: View {
    private var store: LanguageStore { .shared }

    var body: some View {
        List {
            Section {
                row(L.settings.languageSystem, nil)
                ForEach(Language.allCases, id: \.self) { item in row(item.autonym, item) }
            } footer: { SettingsFooter(text: L.settings.languageFooter) }
            .listRowBackground(Palette.card)
        }
        .font(.geist(16)).foregroundStyle(Palette.ink).scrollContentBackground(.hidden).background(Palette.ground)
        .navigationTitle(L.settings.language).navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ name: String, _ item: Language?) -> some View {
        Button { store.choose(item) } label: {
            HStack(spacing: 12) {
                Text(verbatim: name).foregroundStyle(Palette.ink)
                Spacer(minLength: 8)
                if store.choice == item {
                    Image(systemName: "checkmark").font(.geist(15, .semibold)).foregroundStyle(Palette.accentInk)
                }
            }
            .frame(minHeight: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityAddTraits(store.choice == item ? .isSelected : [])
    }
}

/// What build this is, so a fresh install tells itself apart.
enum AppVersion {
    static var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        // The commit and the time it was built, so a fresh install tells itself apart.
        // Built on the office Mac, whose clock is not the phone's: stamped in UTC, shown in the phone's time.
        let built = (info?["HeyaBuilt"] as? String).flatMap { ISO8601DateFormatter().date(from: $0) }
            .map { ClockFormat.stamp($0, "MM/dd HH:mm") }
        let stamp = [info?["HeyaCommit"] as? String, built].compactMap { $0 }
        return stamp.isEmpty ? short : "\(short) (\(stamp.joined(separator: ", ")))"
    }
}

private func settingsThemeName(_ theme: HeyaTheme) -> String {
    switch theme {
    case .warm: return L.settings.warm
    case .indigo: return L.settings.indigo
    case .mist: return L.settings.mist
    case .slate: return L.settings.slate
    case .mono: return L.settings.mono
    case .orchestra: return L.settings.orchestra
    case .purplegold: return L.settings.purplegold
    case .pumpkin: return L.settings.pumpkin
    case .potion: return L.settings.potion
    case .bloodmoon: return L.settings.bloodmoon
    case .abyss: return L.settings.abyss
    case .christmas: return L.settings.christmas
    }
}

/// A theme's pixel emblem in its own dark colors, one square per pixel; nothing for the first five.
private struct PixelEmblem: View {
    let theme: HeyaTheme

    var body: some View {
        let rows = theme.emblem
        if !rows.isEmpty {
            let c = theme.colors(dark: true)
            let ink: [Character: UInt32] = ["a": c.accent, "b": c.amber, "i": c.ink, "g": c.ground]
            Canvas { context, _ in
                for (y, row) in rows.enumerated() {
                    for (x, cell) in row.enumerated() {
                        guard let hex = ink[cell] else { continue }
                        context.fill(Path(CGRect(x: x * 3, y: y * 3, width: 3, height: 3)), with: .color(Color(uiColor: Palette.ui(hex))))
                    }
                }
            }
            .frame(width: 21, height: 18)
            .padding(4)
            .background(RoundedRectangle(cornerRadius: 4).fill(Color(uiColor: Palette.ui(c.ground))))
            .accessibilityHidden(true)
        }
    }
}

private func settingsAppearanceName(_ appearance: Appearance) -> String {
    switch appearance { case .system: return L.settings.languageSystem; case .light: return L.settings.light; case .dark: return L.settings.dark }
}
