import Foundation
import Observation

/// What a feature module gets from Heya (docs/design/app.md「功能模块」): its own service on the Mac, through
/// heya, signed and over the relay as everything else. A feature uses this, the theme and the fonts, nothing of the
/// chat, the tasks or the app's state; `scripts/feature-boundary.ts` checks that both ways.
struct FeatureContext {
    let name: String
    let get: (_ path: String) async throws -> Data
    let post: (_ path: String, _ body: Data) async throws -> Data
    /// Whether its page is on screen: a page kept alive in a tab hears it go and come back.
    let stage: FeatureStage
    /// What the page tells the shell about the owner's use of it (a round started, finished), for the shell's
    /// own lines about tasks; the feature never reads tasks itself.
    let tell: @MainActor (FeatureEvent) -> Void
    /// Shows the feature's page (its tab), for a tap on its overlay.
    var open: @MainActor () -> Void = {}

    init(name: String, get: @escaping (String) async throws -> Data, post: @escaping (String, Data) async throws -> Data,
         stage: FeatureStage = FeatureStage(), tell: @escaping @MainActor (FeatureEvent) -> Void = { _ in }) {
        self.name = name; self.get = get; self.post = post; self.stage = stage; self.tell = tell
    }

    init(name: String, client: APIClient, stage: FeatureStage = FeatureStage(), tell: @escaping @MainActor (FeatureEvent) -> Void = { _ in }) {
        self.init(name: name,
                  get: { try await client.plugin(name, method: "GET", path: $0, body: nil) },
                  post: { try await client.plugin(name, method: "POST", path: $0, body: $1) },
                  stage: stage, tell: tell)
    }

    /// The HTTP status a feature's own service answered with, when that is why the call failed.
    static func status(_ error: Error) -> Int? {
        if case let APIError.http(status, _, _) = error { return status }
        return nil
    }

    /// Machine-readable failure for features to render in their own language.
    static func failureCode(_ error: Error) -> String? {
        switch error {
        case let APIError.http(_, code, _): return code
        case APIError.transport: return "transport"
        default: return nil
        }
    }

    /// Why a call failed, for the feature's page.
    static func describe(_ error: Error) -> String {
        switch error {
        case APIError.http(502, "plugin-down", _): return L.api.featureDown
        case APIError.http(504, "plugin-timeout", _): return L.api.featureTimeout
        case APIError.http(404, _, _): return L.api.featureMissing
        default: return MacFailure(error).text
        }
    }
}

/// heya's live frames that feature modules hear (: circle-throw, someone's egg): the shell posts them, a feature's
/// overlay watches `last`. Only the newest is kept; each one is told once by its tick.
@MainActor @Observable
final class FeatureFrames {
    static let shared = FeatureFrames()
    struct Frame: Equatable { let name: String; let data: Data; let tick: Int }
    private(set) var last: Frame?
    func post(_ name: String, _ data: Data) { last = Frame(name: name, data: data, tick: (last?.tick ?? 0) + 1) }
}

/// What a feature's page tells the shell.
enum FeatureEvent: Equatable {
    /// The owner started a round: the page is all practice now, the shell puts its bottom bar away.
    case started
    /// Back on the page's start (its ✕, or 回到开始 after a round): the bottom bar comes back.
    case home
    /// A round is done: how many units (English: sentences) and how long it took.
    case finished(units: Int, seconds: Int)
}

/// Whether a feature's page is on screen, set by the shell.
@Observable
final class FeatureStage: @unchecked Sendable {
    var shown: Bool
    init(shown: Bool = true) { self.shown = shown }
}

struct PluginList: Decodable {
    struct Item: Decodable { let name: String }
    let plugins: [Item]
}

/// Which feature modules heya on the Mac serves; the home page's Apps group lists those that are also built in.
@MainActor @Observable
final class AppsModel {
    private let client: APIClient
    private(set) var names: [String] = []

    init(client: APIClient) { self.client = client }

    /// A heya without the route (404) or out of reach leaves the list as it was: no Apps group on an old heya.
    func load() async {
        if let names = try? await client.pluginNames() { self.names = names }
    }

    func context(_ name: String) -> FeatureContext { FeatureContext(name: name, client: client) }
}
