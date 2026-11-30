import Foundation

/// Heya's words (docs/design/i18n.md): `L.settings.language`, `L.common.cancel`. Each group is a protocol
/// in `Texts/` with a Chinese and an English type, so a word missing in one language does not compile. A view
/// or a `Core` function says its words through here and never spells them out; `scripts/ui-text.ts` checks.
///
/// To add a word: add it to the group's protocol and to both of its types, in the group's one file. A new group
/// is a new file in `Texts/` and one line here.
enum L {
    static var language: Language { LanguageStore.shared.effective }
    /// Dates and numbers in the language shown.
    static var locale: Locale { language.locale() }

    static var autopilot: any AutopilotText.Type { language == .en ? AutopilotEn.self : AutopilotZh.self }
    static var switches: any SwitchesText.Type { language == .en ? SwitchesEn.self : SwitchesZh.self }
    static var undo: any UndoText.Type { language == .en ? UndoEn.self : UndoZh.self }
    static var personal: any PersonalText.Type { language == .en ? PersonalEn.self : PersonalZh.self }
    static var memory: any MemoryText.Type { language == .en ? MemoryEn.self : MemoryZh.self }
    static var places: any PlacesText.Type { language == .en ? PlacesEn.self : PlacesZh.self }
    static var devices: any DevicesText.Type { language == .en ? DevicesEn.self : DevicesZh.self }
    static var toolkit: any ToolkitText.Type { language == .en ? ToolkitEn.self : ToolkitZh.self }
    static var review: any ReviewText.Type { language == .en ? ReviewEn.self : ReviewZh.self }
    static var terminal: any TerminalWords.Type { language == .en ? TerminalEn.self : TerminalZh.self }
    static var picture: any PictureText.Type { language == .en ? PictureEn.self : PictureZh.self }
    static var newTask: any NewTaskText.Type { language == .en ? NewTaskEn.self : NewTaskZh.self }
    static var widget: any WidgetText.Type { language == .en ? WidgetEn.self : WidgetZh.self }
    static var common: any CommonText.Type { language == .en ? CommonEn.self : CommonZh.self }
    static var settings: any SettingsText.Type { language == .en ? SettingsEn.self : SettingsZh.self }

    static var card: any CardWords.Type { language == .en ? CardEn.self : CardZh.self }
    static var chat: any ChatText.Type { language == .en ? ChatEn.self : ChatZh.self }
    static var home: any HomeText.Type { language == .en ? HomeEn.self : HomeZh.self }
    static var find: any FindText.Type { language == .en ? FindEn.self : FindZh.self }
    static var highlights: any HighlightsText.Type { language == .en ? HighlightsEn.self : HighlightsZh.self }
    static var dispatchActivity: any DispatchActivityText.Type { language == .en ? DispatchActivityEn.self : DispatchActivityZh.self }
    static var task: any TaskText.Type { language == .en ? TaskEn.self : TaskZh.self }
    static var status: any StatusText.Type { language == .en ? StatusEn.self : StatusZh.self }
    static var account: any AccountText.Type { language == .en ? AccountEn.self : AccountZh.self }
    static var api: any ApiText.Type { language == .en ? ApiEn.self : ApiZh.self }
    static var agents: any AgentsText.Type { language == .en ? AgentsEn.self : AgentsZh.self }
    static var team: any TeamText.Type { language == .en ? TeamEn.self : TeamZh.self }
    static var seats: any SeatsText.Type { language == .en ? SeatsEn.self : SeatsZh.self }
    static var cloud: any CloudText.Type { language == .en ? CloudEn.self : CloudZh.self }
    static var share: any ShareWords.Type { language == .en ? ShareEn.self : ShareZh.self }
    static var connection: any ConnectionText.Type { language == .en ? ConnectionEn.self : ConnectionZh.self }
    static var quota: any QuotaText.Type { language == .en ? QuotaEn.self : QuotaZh.self }

    /// Runs `body` with `language` shown, then shows what was shown before: for tests of the other language.
    static func with<T>(_ language: Language, _ body: () throws -> T) rethrows -> T {
        let before = LanguageStore.shared.effective
        LanguageStore.shared.show(language)
        defer { LanguageStore.shared.show(before) }
        return try body()
    }
}

/// A transient notice keeps the error code or parameters captured by its renderer, not translated words.
/// Reading it observes L in the current language. Never capture the owning model in the renderer.
struct DeferredText {
    private let render: () -> String
    init(_ render: @autoclosure @escaping () -> String) { self.render = render }
    /// User/server/demo content is shown exactly as received.
    init(verbatim: String) { render = { verbatim } }
    var value: String { render() }
}
