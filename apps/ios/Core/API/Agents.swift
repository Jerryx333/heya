import Foundation

/// The transition API's revision is an opaque string, not the old team's timestamp.
struct AgentPick: Codable, Hashable, Identifiable {
    let agent: String
    let account: String
    let model: String
    var effort: String? = nil

    var modelKey: String {
        // Match JavaScript encodeURIComponent, including /, @, spaces and Unicode.
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        let encoded = model.addingPercentEncoding(withAllowedCharacters: allowed) ?? model
        return encoded + (effort.flatMap { $0.isEmpty ? nil : "@" + $0 } ?? "")
    }
    var id: String { agent + "/" + account + ":" + modelKey }
    var base: AgentPick { AgentPick(agent: agent, account: account, model: model) }
}

struct AgentAssignment: Codable {
    let kind: String
    var pick: AgentPick? = nil
}
struct AgentLane: Codable {
    var primary: AgentAssignment
    var backups: [AgentPick]
}
struct AgentPause: Codable, Equatable {
    let target: String
    let paused: Bool
}
struct AgentTeam: Decodable {
    let main: AgentPick
    let hand: [String: AgentLane]
    let rev: String
}
struct AgentModel: Decodable, Identifiable {
    let id: String
    let label: String
    let efforts: [String]?
    let defaultEffort: String?
    var allowDefaultEffort: Bool? = nil
    let on: Bool
    let pausedPicks: [String]

    func picks(agent: String, account: String) -> [AgentPick] {
        var levels: [String?]
        if let efforts, !efforts.isEmpty { levels = efforts.map { Optional($0) } }
        else { levels = [defaultEffort] }
        if allowDefaultEffort == true && !levels.contains(where: { $0 == nil || $0 == "" }) { levels.insert(nil, at: 0) }
        return levels.map { AgentPick(agent: agent, account: account, model: id, effort: $0?.isEmpty == false ? $0 : nil) }
    }
    /// The one row's tiers. allowDefaultEffort keeps the unspecified pick in menus; it is not a listed tier.
    var effortLevels: [String] {
        if let efforts, !efforts.isEmpty { return efforts }
        if let defaultEffort, !defaultEffort.isEmpty { return [defaultEffort] }
        return []
    }
    func tierPaused(_ effort: String, agent: String, account: String) -> Bool {
        let base = AgentPick(agent: agent, account: account, model: id)
        return pausedPicks.contains(base.id) || pausedPicks.contains(AgentPick(agent: agent, account: account, model: id, effort: effort).id)
    }
    /// The model switch's write. Off pauses the whole model; on also clears every tier pause
    /// under this model, so the page reads back the same as the backend.
    func pauses(agent: String, account: String, on: Bool) -> [AgentPause] {
        let base = AgentPick(agent: agent, account: account, model: id)
        if !on { return [AgentPause(target: "model:\(base.id)", paused: true)] }
        var out = [AgentPause(target: "model:\(base.id)", paused: false)]
        for pick in pausedPicks where pick != base.id && pick.hasPrefix(base.id + "@") {
            out.append(AgentPause(target: "model:\(pick)", paused: false))
        }
        return out
    }
    func available(_ pick: AgentPick, agent: AgentRow, account: AgentAccount) -> Bool {
        agent.on && account.on && on && !pausedPicks.contains(pick.id) && !pausedPicks.contains(pick.base.id)
    }
}
struct AgentAccount: Decodable, Identifiable {
    var identity: String? = nil
    let id: String
    let label: String
    /// The credential-table name this account stands for (`/api/accounts` `name`). Local sign-ins and
    /// free accounts have none; older servers omit it. The catalog's `id` is not that name.
    let credential: String?
    let cost: String
    let `private`: Bool
    let trusted: Bool
    let on: Bool
    let freeOnly: Bool
    let `default`: String
    let models: [AgentModel]
}
struct AgentRow: Decodable, Identifiable {
    let id: String
    let label: String
    let installed: Bool?
    let signedIn: Bool?
    let on: Bool
    let accounts: [AgentAccount]
}
struct AgentsPage: Decodable {
    let team: AgentTeam
    let agents: [AgentRow]
    let labels: [String: String]
    let rev: String

    var choices: [AgentPick] {
        agents.flatMap { agent in agent.accounts.flatMap { account in account.models.flatMap { model in
            model.picks(agent: agent.id, account: account.id).filter { model.available($0, agent: agent, account: account) }
        } } }
    }

    func label(_ pick: AgentPick) -> String {
        if let exact = labels[pick.id], !exact.isEmpty { return exact }
        let base = labels[pick.base.id].flatMap { $0.isEmpty ? nil : $0 }
            ?? [pick.agent, pick.account, pick.model].joined(separator: " · ")
        return pick.effort.map { base + " · " + SeatEffort.label($0) } ?? base
    }

    /// Capture the displayed revision. Promoting a backup keeps the other backups in order.
    func selecting(_ pick: AgentPick?, for lane: String) -> AgentsChange? {
        if lane == "main" {
            guard let pick, pick != team.main else { return nil }
            return AgentsChange(rev: rev, main: pick)
        }
        guard var plan = team.hand[lane] else { return nil }
        if let pick {
            guard pick != plan.primary.pick else { return nil }
            plan.primary = AgentAssignment(kind: "pick", pick: pick)
            plan.backups.removeAll { $0 == pick }
        } else {
            plan = AgentLane(primary: AgentAssignment(kind: "self"), backups: [])
        }
        return changing(plan, for: lane)
    }
    func changing(_ plan: AgentLane, for lane: String) -> AgentsChange {
        AgentsChange(rev: rev, lanes: [lane: plan])
    }
    func pausing(target: String, paused: Bool) -> AgentsChange {
        AgentsChange(rev: rev, pauses: [AgentPause(target: target, paused: paused)])
    }
    func toolPause(agent: String, paused: Bool) -> AgentsChange {
        pausing(target: "agent:\(agent)", paused: paused)
    }
    func accountPause(agent: String, account: String, paused: Bool) -> AgentsChange {
        pausing(target: "account:\(agent)/\(account)", paused: paused)
    }
    func modelPause(agent: String, account: String, model: AgentModel, on: Bool) -> AgentsChange {
        AgentsChange(rev: rev, pauses: model.pauses(agent: agent, account: account, on: on))
    }
}
/// A tool leaving its accounts alone disables them; an account leaving its details alone
/// disables the private-data box and the models.
enum AgentsEnablement {
    static func account(_ agent: AgentRow) -> Bool { agent.on }
    static func details(_ agent: AgentRow, _ account: AgentAccount) -> Bool { agent.on && account.on }
}

struct AgentsChange: Encodable {
    let rev: String
    var main: AgentPick? = nil
    var lanes: [String: AgentLane]? = nil
    var pauses: [AgentPause]? = nil
}

extension APIClient {
    func agents() async throws -> AgentsPage {
        try Self.decode(AgentsPage.self, try await perform(try makeRequest(method: "GET", path: "/app/agents", body: nil)))
    }
    func changeAgents(_ change: AgentsChange) async throws -> AgentsPage {
        try Self.decode(AgentsPage.self, try await perform(try makeRequest(method: "PUT", path: "/app/agents/team", body: Self.encode(change))))
    }
}
