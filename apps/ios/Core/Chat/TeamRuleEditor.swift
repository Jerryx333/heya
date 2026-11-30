import Foundation
import Observation

/// The rules at opening time are the only revision source, including when a draft replaces a matching rule.
@MainActor @Observable
final class TeamRuleEditor {
    var text = ""
    var kind: String
    var lane: String
    var seats: [String]
    private(set) var ready: Bool
    private(set) var busy = false
    private var messageText: DeferredText?
    private(set) var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private let rule: TeamRule?
    private let baseRules: [TeamRule]

    init(rule: TeamRule?, rules: [TeamRule]) {
        self.rule = rule
        baseRules = rules
        kind = rule?.kind ?? ""
        lane = rule?.lane ?? "write"
        seats = rule?.seats ?? []
        ready = rule != nil
    }
    var change: TeamChange {
        let revision = rule?.revision ?? baseRules.first {
            $0.kind == kind.trimmingCharacters(in: .whitespacesAndNewlines) && $0.lane == lane
        }?.revision
        return .saveRule(id: rule?.id, kind: kind, lane: lane, seats: seats, revision: revision)
    }
    func draft(client: APIClient) async {
        guard !busy else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let draft = try await client.draftTeamRule(text)
            guard draft.error == nil, let kind = draft.kind, !kind.isEmpty,
                  let lane = draft.lane, ["write", "review", "draft"].contains(lane),
                  let seats = draft.seats, !seats.isEmpty else { throw APIError.badResponse }
            self.kind = kind
            self.lane = lane
            self.seats = seats
            ready = true
        } catch { messageText = DeferredText(L.team.draftFailed) }
    }
}

struct TeamRuleDraft: Decodable {
    let kind: String?
    let lane: String?
    let seats: [String]?
    let error: String?
}

extension APIClient {
    func draftTeamRule(_ text: String) async throws -> TeamRuleDraft {
        let body = try JSONSerialization.data(withJSONObject: ["text": text])
        return try Self.decode(TeamRuleDraft.self, try await perform(try makeRequest(method: "POST", path: "/app/team/rules/draft", body: body)))
    }
}
