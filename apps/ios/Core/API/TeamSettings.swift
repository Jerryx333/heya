import Foundation

/// The /app routes deliberately keep their prefix when signed on the phone.
struct TeamPolicy: Decodable {
    let guards: [String: Bool]
    let rules: [TeamRule]
    let fallback: [String: [String]]
    let fallbackOwned: [String: Bool]
    let updatedAt: Int64
    let dispatchOn: Bool
    /// False when heya has no small model to write a rule draft; nil is a heya from before the field.
    let draftOn: Bool?
    var canDraft: Bool { draftOn != false }
    let dispatchNote: String
    let recent: [TeamRecent]

    var hasFallback: Bool { fallback.values.contains { !$0.isEmpty } || fallbackOwned.values.contains(true) }
}

struct TeamRule: Decodable, Identifiable {
    let id: Int
    let revision: Int
    let kind: String
    let lane: String
    let seats: [String]
    let uses: Int
}

struct TeamRecent: Decodable, Identifiable {
    struct Pick: Decodable {
        struct Lane: Decodable { let seat: String?; let reason: String; var byDefault: Bool? = nil }
        let by: String?
        let lanes: [String: Lane]
    }
    let taskId: Int
    let title: String
    let pick: Pick
    var id: Int { taskId }
}

struct AIRoster: Decodable { let sources: [AISource] }

struct AISource: Decodable, Identifiable {
    let id: String
    let label: String
    let kind: String
    let vendor: String
    let paused: Bool
    let trusted: Bool?
    let quota: [QuotaAccount.Window]?
    let quotaAt: Int64?
    let models: [AIModel]
}

struct AIModel: Decodable, Identifiable {
    let seat: String
    let label: String
    let cost: String?
    let state: String
    let paused: Bool
    // Older heya omits both; heya itself still refuses such a rule at save.
    let canWrite: Bool?
    let dispatchable: Bool?
    /// Whether a rule for this lane may name this AI.
    func takesWork(lane: String) -> Bool { dispatchable != false && (lane != "write" || canWrite != false) }
    let pauseReason: String?
    let usedBy: [String]
    let recent: Recent?
    struct Recent: Decodable {
        struct Dispatch: Decodable { let state: String }
        let id: Int?
        let title: String?
        let dispatch: Dispatch?
    }
    var recentText: String {
        if let title = recent?.title, !title.isEmpty, let id = recent?.id { return L.api.recentTask(title, id: id) }
        if let dispatch = recent?.dispatch {
            return L.api.recentDispatch(["running": L.api.working, "done": L.api.done, "error": L.api.error][dispatch.state] ?? L.api.takenOver)
        }
        return L.api.recentNone
    }
    var id: String { seat }
    var costText: String {
        switch cost {
        case "free": return L.api.free
        case "subscription": return L.api.subscriptionQuota
        case "credits": return L.api.credits
        case "metered": return L.api.metered
        default: return L.api.unverified
        }
    }
    func stateText(sourcePaused: Bool) -> String {
        if sourcePaused || paused { return L.api.paused }
        return ["idle": L.api.idle, "working": L.api.working, "error": L.api.error, "paused": L.api.unavailable][state] ?? L.api.unverified
    }
}

/// Capture the displayed version at the gesture (including before a delete confirmation).
/// Pause is an idempotent desired state: the existing API has no revision for it.
enum TeamChange {
    case guardrail(String, enabled: Bool, updatedAt: Int64)
    case removeRule(TeamRule)
    case saveRule(id: Int?, kind: String, lane: String, seats: [String], revision: Int?)

    var request: (method: String, path: String, body: [String: Any]) {
        switch self {
        case let .guardrail(key, enabled, stamp):
            return ("POST", "/app/team/guard", ["guard": key, "enabled": enabled, "expectedUpdatedAt": stamp])
        case let .removeRule(rule):
            return ("DELETE", "/app/team/rules/\(rule.id)", ["expectedRevision": rule.revision])
        case let .saveRule(id, kind, lane, seats, revision):
            return ("POST", "/app/team/rules" + (id.map { "/\($0)" } ?? ""),
                    ["kind": kind.trimmingCharacters(in: .whitespacesAndNewlines), "lane": lane,
                     "seats": seats, "expectedRevision": revision.map { $0 as Any } ?? NSNull()])
        }
    }
}

extension APIClient {
    func teamPolicy() async throws -> TeamPolicy {
        try Self.decode(TeamPolicy.self, try await perform(try makeRequest(method: "GET", path: "/app/team", body: nil)))
    }

    func aiRoster() async throws -> AIRoster {
        try Self.decode(AIRoster.self, try await perform(try makeRequest(method: "GET", path: "/app/ais", body: nil)))
    }

    func changeTeam(_ change: TeamChange) async throws {
        let request = change.request
        let body = try JSONSerialization.data(withJSONObject: request.body)
        _ = try await perform(try makeRequest(method: request.method, path: request.path, body: body))
    }
}
