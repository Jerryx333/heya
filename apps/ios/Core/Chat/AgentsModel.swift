import Foundation
import Observation

@MainActor @Observable
final class AgentsModel {
    private(set) var page: AgentsPage?
    private(set) var loading = false
    private(set) var saving = false
    private(set) var oldBackend = false
    private(set) var conflict = false
    private var notice: DeferredText?
    var message: String? { notice?.value }
    var busy: Bool { loading || saving }
    @ObservationIgnored private let client: APIClient
    /// A read asked while a save or another read was in flight: rather than drop it,
    /// run it as soon as that one ends, so a rename or removal does not leave the old page behind.
    @ObservationIgnored private var reloadPending = false

    init(client: APIClient) { self.client = client }

    func load() async {
        guard !busy else {
            reloadPending = true
            return
        }
        loading = true
        repeat {
            reloadPending = false
            conflict = false
            _ = await refresh()
        } while reloadPending
        loading = false
    }

    private func refresh() async -> Bool {
        do {
            let next = try await client.agents()
            guard !Task.isCancelled else { return false }
            page = next
            oldBackend = false
            notice = nil
            return true
        } catch {
            guard !Task.isCancelled else { return false }
            oldBackend = (error as? APIError)?.status == 404
            if oldBackend { page = nil; notice = nil }
            else { notice = DeferredText(L.agents.readFailed) }
            return false
        }
    }

    func change(_ change: AgentsChange) async {
        guard !busy else { return }
        saving = true
        conflict = false
        notice = nil
        await save(change)
        saving = false
        if reloadPending { await load() }
    }

    private func save(_ change: AgentsChange) async {
        do {
            let next = try await client.changeAgents(change)
            guard !Task.isCancelled else { return }
            page = next
            oldBackend = false
        } catch let error as APIError where error.status == 409 {
            // No automatic write retry. Only claim a refresh when the GET actually succeeded.
            conflict = await refresh()
        } catch {
            guard !Task.isCancelled else { return }
            if let api = error as? APIError, [400, 422].contains(api.status ?? 0), let code = api.code {
                notice = DeferredText(verbatim: code)
            } else { notice = DeferredText(L.agents.saveFailed) }
        }
    }
}

/// Shared by the list and the read-only account page; no guessed installation/login facts.
enum AgentsPresentation {
    static func status(_ agent: AgentRow) -> String {
        let state = agent.on ? L.agents.on : L.api.paused
        guard agent.installed != nil || agent.signedIn != nil else {
            return L.agents.statusShort(agent.accounts.count, state)
        }
        // Match Mac: omit both unknown facts; if just one is known, mark the other unverified.
        let installed = agent.installed.map { $0 ? L.agents.installed : L.agents.notInstalled } ?? L.api.unverified
        let signedIn = agent.signedIn.map { $0 ? L.agents.signedIn : L.agents.signedOut } ?? L.api.unverified
        return L.agents.status(agent.accounts.count, state, installed, signedIn)
    }
    static func account(_ account: AgentAccount) -> String {
        let cost: String
        switch account.cost {
        case "free": cost = L.api.free
        case "subscription": cost = L.api.subscriptionQuota
        case "credits": cost = L.api.credits
        case "metered": cost = L.api.metered
        default: cost = L.api.unverified
        }
        var parts = [cost]
        if account.freeOnly { parts.append(L.account.freeOnly) }
        if !account.on { parts.append(L.api.paused) }
        return parts.joined(separator: " · ")
    }
    static func model(_ model: AgentModel, pick: AgentPick, agent: AgentRow, account: AgentAccount) -> String {
        var text = model.label
        if let effort = pick.effort { text += " · " + SeatEffort.label(effort) }
        if !model.available(pick, agent: agent, account: account) { text = L.team.modelLabel(text, paused: true) }
        if pick.modelKey == account.default { text = L.agents.defaultModel(text) }
        return text
    }
    /// The catalog names a source `agent/account`; the quota and credits settings follow those ids exactly.
    static func source(_ sources: [AISource], agent: String, account: String) -> AISource? {
        sources.first { $0.id == agent + "/" + account }
    }
    /// `/api/accounts` has no catalog ids: only the account's `credential` names the same credential row.
    /// Both sides must be non-empty; without one there is nothing to rename, delete or describe.
    static func credentialAccount(_ accounts: [AIAccount], credential: String?) -> AIAccount? {
        guard let credential, !credential.isEmpty else { return nil }
        return accounts.first { !$0.name.isEmpty && $0.name == credential }
    }
    /// The dispatch-rules row's subtitle: how many rules, or why they could not be read.
    static func dispatchSubtitle(policy: TeamPolicy?, loadError: String?) -> String {
        policy.map { L.team.ruleCount($0.rules.count) } ?? loadError ?? L.common.loading
    }
}
