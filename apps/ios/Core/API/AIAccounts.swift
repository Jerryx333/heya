import Foundation

struct AIAccounts: Decodable {
    let accounts: [AIAccount]
    let local: [LocalAICommand]
    let restarting: Bool
}

struct AIAccount: Decodable, Identifiable {
    struct Use: Decodable { let name: String; let label: String }
    let name: String
    let label: String
    let kind: String
    var local: Bool? = nil
    let signedIn: Bool?
    let agent: String?
    let baseUrl: String?
    let seats: [Use]
    let main: Bool
    var id: String { name }
    var canRemove: Bool { !main && seats.isEmpty }
    var kindName: String { ["claude": L.account.claudeSubscription, "chatgpt": L.account.chatGPTSubscription, "api": L.account.proxy ][kind] ?? L.account.unverified }
    var terminalLogin: String? {
        kind == "claude" ? "claude" : (local == true ? "codex" : nil)
    }
    var description: String {
        if kind == "claude" { return L.account.claudeDescription }
        if kind == "chatgpt" {
            guard let signedIn else { return L.account.chatGPTUnknown }
            return signedIn ? L.account.chatGPTSignedIn : L.account.chatGPTSignedOut
        }
        return L.account.apiDescription(agent == "codex" ? "Codex" : "Claude Code", host: baseUrl.flatMap { URL(string: $0)?.host } ?? "")
    }
}

struct LocalAICommand: Decodable, Identifiable {
    let kind: String
    let cli: String
    let found: Bool
    let version: String?
    let signedIn: Bool?
    let tooOld: Bool
    let added: Bool
    let minVersion: String
    var id: String { kind }
    var ready: Bool { found && !added && version?.isEmpty == false && !tooOld && signedIn == true }
    var status: String {
        if added { return L.account.added }
        if version?.isEmpty != false { return L.account.versionMissing(minVersion) }
        if tooOld { return L.account.versionOld(minVersion) }
        guard let signedIn else { return L.account.loginUnknown }
        return signedIn ? L.account.signedIn : L.account.loginRequired
    }
}

enum AIAccountChange {
    case rename(name: String, label: String)
    case remove(name: String)
    case addLocal(kind: String)
    case addAPI(agent: String, baseUrl: String, smallModel: String, key: String, label: String)

    var request: (method: String, path: String, body: [String: Any]) {
        get throws {
            switch self {
            case let .rename(name, label):
                return ("POST", "/api/accounts/" + (try APIClient.pathSegment(name)) + "/rename", ["label": label])
            case let .remove(name):
                return ("DELETE", "/api/accounts/" + (try APIClient.pathSegment(name)), [:])
            case let .addAPI(agent, baseUrl, smallModel, key, label):
                var body = ["kind": "api", "agent": agent, "baseUrl": baseUrl, "key": key]
                if !smallModel.isEmpty { body["smallModel"] = smallModel }
                if !label.isEmpty { body["label"] = label }
                return ("POST", "/api/accounts", body)
            case let .addLocal(kind):
                return ("POST", "/api/accounts", ["kind": kind, "local": true])
            }
        }
    }
}

extension APIClient {
    func aiAccounts() async throws -> AIAccounts {
        try Self.decode(AIAccounts.self, try await perform(try makeRequest(method: "GET", path: "/api/accounts", body: nil)))
    }
    func changeAccount(_ change: AIAccountChange) async throws {
        let request = try change.request
        _ = try await perform(try makeRequest(method: request.method, path: request.path,
                                              body: JSONSerialization.data(withJSONObject: request.body)))
    }
    func setAIModel(name: String, model: String, effort: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["name": name, "model": model, "effort": effort])
        _ = try await perform(try makeRequest(method: "PUT", path: "/api/seats/model", body: body))
    }
}
