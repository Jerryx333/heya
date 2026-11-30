import XCTest
@testable import Heya

@MainActor
final class SettingsPresentationTests: XCTestCase {
    func testEnglishSummariesUsePluralCounts() throws {
        let source = try decode(AISource.self, ["id": "tool:test", "label": "Example", "kind": "tool", "vendor": "Example",
            "paused": false, "models": [], "quota": [["window": "5h", "used": 9], ["window": "week", "used": 42]]])
        L.with(.en) {
            XCTAssertEqual(L.team.ruleCount(0), "No rules yet")
            XCTAssertEqual(L.team.ruleCount(1), "1 rule")
            XCTAssertEqual(L.team.ruleCount(3), "3 rules")
            XCTAssertEqual(SettingsPresentation.sources(AIRoster(sources: [source]), accounts: nil), "1 source")
            XCTAssertEqual(SettingsPresentation.sources(AIRoster(sources: [source, source]), accounts: nil), "2 sources")
        }
        XCTAssertEqual(L.team.ruleCount(0), "还没有规则")
    }

    private func decode<T: Decodable>(_ type: T.Type, _ object: [String: Any]) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: object))
    }

    func testShortModelAndHomeSummaries() throws {
        let roster = try decode(AIRoster.self, DesignFixtures.aiSettings)
        let accounts = try decode(AIAccounts.self, DesignFixtures.aiAccounts)
        let ai = roster.sources[0].models[0]
        XCTAssertEqual(SettingsPresentation.model(ai), "订阅额度 · 用在：聊天、默认分工")
        XCTAssertEqual(ai.stateText(sourcePaused: false), "在干活")
        XCTAssertEqual(ai.stateText(sourcePaused: true), "已暂停")
        XCTAssertEqual(SettingsPresentation.sources(roster, accounts: accounts), "4 个来源")
        let policy = try decode(TeamPolicy.self, DesignFixtures.teamSettings)
        XCTAssertEqual(SettingsPresentation.rule(policy.rules[0], label: { $0 == "example/subscription:model@high" ? "订阅 AI" : "免费 AI" }),
                       "订阅 AI → 免费 AI · 用过 4 次")
    }

    ///  review: the demo /app/team and /app/ais are roster-shaped, so every seat the
    /// dispatch page names resolves through the demo catalog.
    func testDemoDispatchDataIsRosterShaped() throws {
        let policy = try decode(TeamPolicy.self, DesignFixtures.teamSettings)
        let fallback = policy.fallback.values.flatMap { $0 }
        XCTAssertFalse(fallback.isEmpty)
        XCTAssertTrue(fallback.allSatisfy { $0.contains("/") && $0.contains(":") }, "fallback names catalog seats, not short aliases")
        let roster = try decode(AIRoster.self, DesignFixtures.aiSettings)
        let catalog = Set(roster.sources.flatMap { $0.models.map(\.seat) })
        XCTAssertEqual(Set(fallback + policy.rules.flatMap(\.seats)), catalog,
                       "the fallback and rule seats are the demo catalog's own seat names")
        XCTAssertTrue(catalog.allSatisfy { $0.hasPrefix("example/") })
    }

    func testRecentPickIsOneLine() throws {
        let recent = try decode(TeamRecent.self, ["taskId": 3, "title": "修复派单问题", "pick": ["by": "auto", "lanes": [
            "write": ["seat": "codex", "reason": "没判出是什么活，用默认分工"],
            "review": ["seat": "sol", "reason": "沿用原有分工"],
            "draft": ["seat": "open", "reason": "找不到另一家能检查的 AI"]]]])
        let label = { (seat: String) in ["codex": "Codex", "sol": "Codex 只读", "open": "OpenCode"][seat] ?? seat }
        XCTAssertEqual(SettingsPresentation.recent(recent, label: label), "Codex 做｜Codex 只读 检查｜OpenCode 起草（起草：找不到另一家能检查的 AI）")
    }

    func testPausedSourcesAndErrorModels() throws {
        let source = try decode(AISource.self, ["id": "tool:test", "label": "工具", "kind": "tool", "vendor": "测试厂商", "paused": true, "models": []])
        XCTAssertEqual(SettingsPresentation.sources(AIRoster(sources: [source]), accounts: nil), "1 个来源 · 1 个已暂停")
        let ai = try decode(AIModel.self, ["seat": "test", "label": "测试", "state": "error", "paused": false, "usedBy": []])
        XCTAssertEqual(ai.stateText(sourcePaused: false), "出错")
        XCTAssertEqual(SettingsPresentation.uses(ai), "还没用在规则里")
    }

    func testDeletionReasonAppearsOnlyAfterTapAndFreeAccountRequiresConfirmation() throws {
        let accounts = try decode(AIAccounts.self, DesignFixtures.aiAccounts)
        var prompt = AccountRemovalPrompt()
        XCTAssertNil(prompt.reason)
        XCTAssertFalse(prompt.confirming)
        prompt.request(accounts.accounts[0])
        XCTAssertEqual(prompt.reason, "还有 Agent 在用这个来源，不能删除。")
        XCTAssertFalse(prompt.confirming)
        prompt.request(accounts.accounts[1])
        XCTAssertNil(prompt.reason)
        XCTAssertTrue(prompt.confirming)
    }

    func testMacClientUsesComputerIconAndPhoneAndTabletRemainDistinct() {
        XCTAssertEqual(SettingsPresentation.deviceIcon(kind: "client", name: "示例 MacBook Pro"), "laptopcomputer")
        XCTAssertEqual(SettingsPresentation.deviceIcon(kind: "host", name: "工作电脑"), "laptopcomputer")
        XCTAssertEqual(SettingsPresentation.deviceIcon(kind: "client", name: "示例 iPhone"), "iphone")
        XCTAssertEqual(SettingsPresentation.deviceIcon(kind: "client", name: "示例 iPad"), "ipad")
    }

    ///  review: a failed /app/team read shows why under the still-present dispatch-rules entry,
    /// rather than staying on "loading" forever.
    func testDispatchEntryShowsItsReadErrorAndStaysReachable() throws {
        let policy = try decode(TeamPolicy.self, ["guards": [:], "rules": [], "fallback": [:],
            "fallbackOwned": [:], "updatedAt": 1, "dispatchOn": true, "dispatchNote": "", "recent": []])
        XCTAssertEqual(AgentsPresentation.dispatchSubtitle(policy: nil, loadError: "读不到派单规则"), "读不到派单规则")
        XCTAssertEqual(AgentsPresentation.dispatchSubtitle(policy: nil, loadError: nil), L.common.loading)
        XCTAssertEqual(AgentsPresentation.dispatchSubtitle(policy: policy, loadError: "读不到派单规则"), "还没有规则",
                       "a loaded snapshot shows its rule count; the error stays beside it")
    }

    ///: picks that only followed the default split are not listed.
    func testRecentListsOnlyPicksThatDifferFromDefault() throws {
        func item(_ id: Int, by: String, reason: String) throws -> TeamRecent {
            try decode(TeamRecent.self, ["taskId": id, "title": "任务\(id)", "pick": ["by": by, "lanes": ["write": ["seat": "codex", "reason": reason]]]])
        }
        let recent = [try item(1, by: "auto", reason: "没判出是什么活，用默认分工"), try item(2, by: "auto", reason: "沿用原有分工"),
                      try item(3, by: "off", reason: "互相交活关着，点名仍可派"), try item(4, by: "named", reason: "按你点名的 AI"),
                      try item(5, by: "rule", reason: "按你的「写代码」规则"), try item(6, by: "auto", reason: "找不到另一家能检查的 AI")]
        XCTAssertEqual(SettingsPresentation.unusual(recent).map(\.taskId), [4, 5, 6])
        XCTAssertTrue(SettingsPresentation.unusual(Array(recent.prefix(3))).isEmpty)
    }

    ///: heya marks a lane that followed the default split, so its reason may be in any language.
    func testRecentTellsDefaultPicksByTheirMark() throws {
        func item(_ id: Int, reason: String, byDefault: Bool) throws -> TeamRecent {
            let lane: [String: Any] = byDefault ? ["seat": "codex", "reason": reason, "byDefault": true] : ["seat": "codex", "reason": reason]
            let pick: [String: Any] = ["by": "auto", "lanes": ["write": lane]]
            return try decode(TeamRecent.self, ["taskId": id, "title": "Task \(id)", "pick": pick])
        }
        let recent = [try item(1, reason: "Using Default roles", byDefault: true), try item(2, reason: "No other AI can review this", byDefault: false)]
        XCTAssertEqual(SettingsPresentation.unusual(recent).map(\.taskId), [2])
        XCTAssertEqual(SettingsPresentation.recent(recent[0], label: { $0 }), SettingsPresentation.recent(try item(1, reason: "", byDefault: false), label: { $0 }))
    }
}
