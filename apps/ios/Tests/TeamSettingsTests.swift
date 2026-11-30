import XCTest
@testable import Heya

@MainActor
final class TeamSettingsTests: XCTestCase {
    private static let team = #"{"guards":{"cross-vendor-review":true,"private-to-trusted":false},"rules":[{"id":12,"revision":3,"kind":"写文档","lane":"draft","seats":["demo"],"uses":4}],"fallback":{"write":["demo"],"review":[],"draft":[]},"fallbackOwned":{"write":true},"updatedAt":7,"dispatchOn":true,"dispatchNote":"提示","recent":[{"taskId":21,"title":"文档","pick":{"by":"auto","lanes":{"write":{"seat":"demo","reason":"适合"},"review":{"seat":null,"reason":"无"}}}}],"future":true}"#
    private static let ais = #"{"sources":[{"id":"example/subscription","label":"示例订阅","kind":"account","vendor":"demo","paused":true,"quotaAt":1234,"quota":[{"window":"week","used":42}],"models":[{"seat":"example-model","label":"示例 AI","cost":"subscription","state":"idle","paused":false,"pauseReason":"来源已暂停，先恢复来源","usedBy":["写文档"]}]},{"id":"example/api","label":"示例按量账号","kind":"account","vendor":"unknown","paused":false,"models":[] }]}"#

    private func server() -> StubServer {
        StubServer { request in
            switch request.target {
            case "/app/team": return .json(Self.team)
            case "/app/ais": return .json(Self.ais)
            default: return .json("{}")
            }
        }
    }

    func testReadsTeamAndSourcesOverSignedAppPaths() async throws {
        let server = server(), client = server.client()
        let policy = try await client.teamPolicy(), roster = try await client.aiRoster()
        XCTAssertEqual(policy.rules.first?.revision, 3)
        XCTAssertEqual(policy.updatedAt, 7)
        XCTAssertTrue(policy.hasFallback)
        XCTAssertEqual(policy.guards["cross-vendor-review"], true)
        XCTAssertEqual(policy.recent.first?.pick.lanes["write"]?.reason, "适合")
        XCTAssertNil(policy.recent.first?.pick.lanes["review"]?.seat)
        XCTAssertEqual(roster.sources[0].quota?.first?.used, 42)
        XCTAssertNil(roster.sources[1].quota, "unknown quota is absent, not zero")
        let ai = roster.sources[0].models[0]
        XCTAssertEqual(ai.costText, "订阅额度")
        XCTAssertEqual(ai.stateText(sourcePaused: true), "已暂停")
        XCTAssertEqual(ai.stateText(sourcePaused: false), "空闲")
        for request in server.requests {
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
        }
    }

    func testCapturedRevisions() async throws {
        let server = server(), client = server.client()
        let policy = try await client.teamPolicy()
        try await client.changeTeam(.removeRule(policy.rules[0]))
        try await client.changeTeam(.guardrail("cross-vendor-review", enabled: true, updatedAt: policy.updatedAt))
        let deletion = try XCTUnwrap(server.requests(to: "/app/team/rules/12").first)
        XCTAssertEqual(deletion.method, "DELETE")
        XCTAssertEqual(deletion.json?["expectedRevision"] as? Int, 3)
        XCTAssertEqual(server.requests(to: "/app/team/guard").first?.json?["expectedUpdatedAt"] as? Int, 7)
        for request in server.requests {
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
            XCTAssertFalse(String(data: request.body ?? Data(), encoding: .utf8)!.contains(Fixture.privateKeyRaw.base64EncodedString()))
        }
    }

    func testConflictRefreshesWithoutRetryingStaleChange() async throws {
        let server = server(), model = TeamSettingsModel(client: server.client())
        await model.load()
        let rule = try XCTUnwrap(model.policy?.rules.first)
        server.setHandler { request in
            if request.method == "DELETE" { return .json(#"{"conflict":{"revision":4}}"#, status: 409) }
            if request.target == "/app/team" { return .json(Self.team.replacingOccurrences(of: "\"revision\":3", with: "\"revision\":4")) }
            return .json(Self.ais)
        }
        await model.change(.removeRule(rule))
        XCTAssertEqual(model.message, "这条刚被改过")
        XCTAssertTrue(model.changeConflict)
        L.with(.en) { XCTAssertEqual(model.message, "This was just changed") }
        XCTAssertEqual(model.policy?.rules.first?.revision, 4)
        XCTAssertEqual(server.requests.filter { $0.method == "DELETE" }.count, 1)
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.loadError)
    }

    func testConflictStillVisibleWhenRefreshFailsAndRetryRecovers() async {
        let server = server(), model = TeamSettingsModel(client: server.client())
        await model.load()
        server.setHandler { request in request.method == "POST" ? .error(409, "source-paused") : .offline() }
        await model.change(.guardrail("cross-vendor-review", enabled: true, updatedAt: 7))
        XCTAssertEqual(model.message, "这条刚被改过")
        XCTAssertTrue(model.changeConflict)
        L.with(.en) { XCTAssertEqual(model.message, "This was just changed") }
        XCTAssertNotNil(model.loadError)
        XCTAssertEqual(model.roster?.sources.first?.paused, true)
        server.setHandler { request in .json(request.target == "/app/team" ? Self.team : Self.ais) }
        await model.load()
        XCTAssertNil(model.loadError)
        XCTAssertEqual(server.requests.filter { $0.method == "POST" }.count, 1)
    }

    func testFailedMutationDoesNotPretendItWasSaved() async {
        let server = server(), model = TeamSettingsModel(client: server.client())
        await model.load()
        server.setHandler { _ in .offline() }
        await model.change(.guardrail("cross-vendor-review", enabled: true, updatedAt: 7))
        XCTAssertEqual(model.policy?.guards["cross-vendor-review"], true, "the snapshot still says what it read")
        XCTAssertNotNil(model.message)
        XCTAssertFalse(model.saving)
    }

    func testChangeReloadsRoster() async {
        let server = server(), model = TeamSettingsModel(client: server.client())
        await model.load()
        server.setHandler { request in
            if request.method == "POST" { return .json("{\"changed\":true}") }
            if request.target == "/app/team" { return .json(Self.team) }
            return .json(Self.ais.replacingOccurrences(of: "\"paused\":true", with: "\"paused\":false"))
        }
        await model.change(.saveRule(id: nil, kind: "写文档", lane: "draft", seats: ["example/subscription:model@high"], revision: nil))
        XCTAssertEqual(model.roster?.sources.first?.paused, false)
        XCTAssertEqual(model.roster?.sources.first?.models.first?.paused, false)
        XCTAssertNil(model.message)
        XCTAssertEqual(server.requests(to: "/app/ais").count, 2)
    }

    func testUnknownAIValuesAndEmptyPolicy() throws {
        let unknown = Self.ais.replacingOccurrences(of: "subscription", with: "future-cost").replacingOccurrences(of: "idle", with: "future-state")
        let ai = try JSONDecoder().decode(AIRoster.self, from: Data(unknown.utf8)).sources[0].models[0]
        XCTAssertEqual(ai.costText, "未核实")
        XCTAssertEqual(ai.stateText(sourcePaused: false), "未核实")
        let empty = Self.team.replacingOccurrences(of: "\"write\":[\"demo\"]", with: "\"write\":[]").replacingOccurrences(of: "\"write\":true", with: "\"write\":false")
        XCTAssertFalse(try JSONDecoder().decode(TeamPolicy.self, from: Data(empty.utf8)).hasFallback)
    }
    func testDraftNeverSavesUntilConfirmedAndReplacementUsesOpeningRevision() async throws {
        let server = server(), client = server.client()
        let policy = try await client.teamPolicy()
        let editor = TeamRuleEditor(rule: nil, rules: policy.rules)
        editor.text = "写文档先用 demo"
        server.setHandler { _ in .json(#"{"kind":"写文档","lane":"draft","seats":["demo"],"revision":1}"#) }
        await editor.draft(client: client)
        XCTAssertTrue(editor.ready)
        XCTAssertEqual(server.requests.filter { $0.method == "POST" }.map(\.target), ["/app/team/rules/draft"])
        XCTAssertEqual(server.requests.last?.json?["text"] as? String, editor.text)
        try await client.changeTeam(editor.change)
        XCTAssertEqual(server.requests.last?.target, "/app/team/rules")
        XCTAssertEqual(server.requests.last?.json?["expectedRevision"] as? Int, 3)
        editor.kind = "新种类"
        try await client.changeTeam(editor.change)
        XCTAssertTrue(server.requests.last?.json?["expectedRevision"] is NSNull)
    }

    func testRuleEditKeepsCapturedRevisionAndConflictRefreshesWithoutRetry() async throws {
        let server = server(), model = TeamSettingsModel(client: server.client())
        await model.load()
        let rule = try XCTUnwrap(model.policy?.rules.first)
        let editor = TeamRuleEditor(rule: rule, rules: model.policy!.rules)
        editor.kind = "新名字"
        editor.lane = "review"
        editor.seats = ["second", "demo"]
        server.setHandler { request in
            if request.method == "POST" { return .json(#"{"conflict":{"revision":4}}"#, status: 409) }
            return .json(request.target == "/app/team" ? Self.team.replacingOccurrences(of: "\"revision\":3", with: "\"revision\":4") : Self.ais)
        }
        await model.change(editor.change)
        let request = try XCTUnwrap(server.requests(to: "/app/team/rules/12").first)
        XCTAssertEqual(request.json?["expectedRevision"] as? Int, 3)
        XCTAssertEqual(request.json?["kind"] as? String, "新名字")
        XCTAssertEqual(request.json?["lane"] as? String, "review")
        XCTAssertEqual(request.json?["seats"] as? [String], ["second", "demo"])
        XCTAssertEqual(model.message, "这条刚被改过")
        XCTAssertTrue(model.changeConflict)
        L.with(.en) { XCTAssertEqual(model.message, "This was just changed") }
        XCTAssertEqual(model.policy?.rules.first?.revision, 4)
        XCTAssertEqual(server.requests(to: "/app/team/rules/12").count, 1)
    }

    func testDraftFailureLeavesEditorUnsaved() async {
        let server = StubServer { _ in .json(#"{"error":"没有信得过的分类来源"}"#) }
        let editor = TeamRuleEditor(rule: nil, rules: [])
        editor.text = "要求"
        await editor.draft(client: server.client())
        XCTAssertFalse(editor.ready)
        XCTAssertEqual(editor.message, "没能写出规则，请换个说法再试")
        XCTAssertEqual(server.requests.count, 1)
    }

}
