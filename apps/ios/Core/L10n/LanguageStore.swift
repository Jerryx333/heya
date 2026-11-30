import Foundation
import Observation

/// The language Heya shows, and the choice behind it: one of `Language`, or nil to follow the phone. The one
/// source of it in a process; `L` reads `effective`, so a view that says a word through `L` is drawn again when
/// it changes (Observation), with no rebuilding of the root view: drafts, navigation and scroll positions stay.
///
/// The choice is a small item in the keychain the app shares with its share sheet and widget (no App Group
/// here), nothing secret: each of the three reads it as it starts.
@Observable
final class LanguageStore: @unchecked Sendable {
    static let shared = LanguageStore()
    static let account = "language"

    private(set) var choice: Language?
    private(set) var effective: Language
    @ObservationIgnored private let secrets: SecretStore
    @ObservationIgnored private let preferred: () -> [String]

    /// Under XCTest the app says 简体中文 whatever the simulator reads: the tests' words are Chinese.
    init(secrets: SecretStore = KeychainStore(), preferred: @escaping () -> [String] = { Locale.preferredLanguages },
         testing: Bool = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil) {
        self.secrets = secrets
        self.preferred = preferred
        if testing {
            choice = nil
            effective = .zhHans
            return
        }
        let saved = (try? secrets.read(Self.account)).flatMap { $0 }.flatMap { String(data: $0, encoding: .utf8) }.flatMap(Language.init(rawValue:))
        choice = saved
        effective = saved ?? Language.system(preferred())
    }

    /// Shows `language` at once, nil for the phone's, and keeps the choice. A failed save only means the next
    /// start follows the phone.
    func choose(_ language: Language?) {
        if let language { try? secrets.write(Data(language.rawValue.utf8), account: Self.account) }
        else { try? secrets.delete(Self.account) }
        choice = language
        show(language ?? Language.system(preferred()))
    }

    /// The phone's languages may have changed while Heya was away: follow them when no language is chosen, and
    /// in the share sheet and the widget read the app's choice again.
    func refresh() {
        let saved = (try? secrets.read(Self.account)).flatMap { $0 }.flatMap { String(data: $0, encoding: .utf8) }.flatMap(Language.init(rawValue:))
        if saved != choice { choice = saved }
        show(saved ?? Language.system(preferred()))
    }

    /// For `L.with`: shows `language` without keeping it.
    func show(_ language: Language) {
        if language != effective { effective = language }
    }
}
