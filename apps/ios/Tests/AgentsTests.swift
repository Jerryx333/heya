import XCTest
@testable import Heya

@MainActor
final class AgentsTests: XCTestCase {
    private static let fixture = #"""
    {"rev":"0123456789abcdef","team":{"rev":"0123456789abcdef",
     "main":{"agent":"tool","account":"sub","model":"model","effort":"high"},
     "hand":{"change":{"primary":{"kind":"pick","pick":{"agent":"tool","account":"sub","model":"model","effort":"high"}},"backups":[{"agent":"lookup","account":"free","model":"lookup"},{"agent":"tool","account":"sub","model":"model","effort":"low"}]},
             "check":{"primary":{"kind":"pick","pick":{"agent":"lookup","account":"free","model":"lookup"}},"backups":[]},
             "research":{"primary":{"kind":"self"},"backups":[]}}},
     "agents":[{"id":"tool","label":"示例工具","installed":null,"signedIn":null,"on":true,
       "accounts":[{"id":"sub","label":"示例订阅","cost":"subscription","private":true,"trusted":true,"credential":"work","on":true,"freeOnly":false,"default":"model@high",
         "models":[{"id":"model","label":"示例模型","efforts":["low","high","max"],"defaultEffort":"high","on":true,"pausedPicks":["tool/sub:model@max"]},
                   {"id":"paused","label":"暂停模型","on":false,"pausedPicks":[]}]}]},
       {"id":"lookup","label":"资料工具","on":true,"accounts":[{"id":"free","label":"免费账号","cost":"free","private":false,"trusted":false,"on":true,"freeOnly":true,"default":"lookup","models":[{"id":"lookup","label":"资料模型","on":true,"pausedPicks":[]}]}]}],
     "labels":{"tool/sub:model":"接口工具 · 接口账号 · 接口模型","lookup/free:lookup":"资料工具 · 免费账号 · 资料模型"},"connectable":[],"future":true}
    """#
    private let low = AgentPick(agent: "tool", account: "sub", model: "model", effort: "low")
    private func server() -> StubServer { StubServer { _ in .json(Self.fixture) } }

    func testModelIncludesUnspecifiedEffort() throws {
        let data = Data(#"{"id":"model","label":"Model","efforts":["low"],"allowDefaultEffort":true,"on":true,"pausedPicks":[]}"#.utf8)
        let model = try JSONDecoder().decode(AgentModel.self, from: data)
        XCTAssertEqual(model.picks(agent: "tool", account: "sub"), [AgentPick(agent: "tool", account: "sub", model: "model"), low])
    }

    func testGETDecodesLabelsDefaultsPauseAndUnknownFields() async throws {
        let server = server()
        let page = try await server.client().agents()
        XCTAssertEqual(page.rev, page.team.rev)
        XCTAssertEqual(page.agents.count, 2)
        XCTAssertNil(page.agents[0].installed)
        XCTAssertNil(page.agents[0].signedIn)
        XCTAssertEqual(page.agents[0].accounts[0].default, "model@high")
        XCTAssertEqual(page.agents[0].accounts[0].credential, "work")
        XCTAssertNil(page.agents[1].accounts[0].credential, "a free account has no credential")
        XCTAssertEqual(page.team.hand["research"]?.primary.kind, "self")
        XCTAssertEqual(page.choices.map(\.id), [low.id, "tool/sub:model@high", "lookup/free:lookup"])
        XCTAssertEqual(page.label(low), "接口工具 · 接口账号 · 接口模型 · 低")
        XCTAssertEqual(AgentsPresentation.status(page.agents[0]), "1 个账号 · 已启用")
        let account = page.agents[0].accounts[0], model = account.models[0]
        XCTAssertEqual(AgentsPresentation.model(model, pick: page.team.main, agent: page.agents[0], account: account), "示例模型 · 高 · 默认模型")
        XCTAssertEqual(AgentsPresentation.account(account), "订阅额度")
        XCTAssertEqual(server.requests.first?.target, "/app/agents")
        XCTAssertTrue(server.requests[0].signatureValid(publicKey: Fixture.key().publicKeyX963))
        L.with(.en) {
            XCTAssertEqual(L.agents.main, "Main agent")
            XCTAssertEqual(L.agents.change, "Make changes")
            XCTAssertEqual(L.agents.check, "Check the work")
            XCTAssertEqual(L.agents.research, "Look things up")
            XCTAssertEqual(L.agents.selfChoice, "Main agent does it")
            XCTAssertEqual(L.agents.dispatchRules, "Dispatch rules")
        }
    }

    func testPrimaryPUTOnlyChangedLaneAndRevisionReplacesWholePage() async throws {
        let server = server()
        let state = AgentsModel(client: server.client())
        await state.load()
        let change = try XCTUnwrap(state.page?.selecting(low, for: "change"))
        server.setHandler { _ in .json(Self.fixture.replacingOccurrences(of: "0123456789abcdef", with: "returned-revision").replacingOccurrences(of: "示例工具", with: "返回工具")) }
        await state.change(change)
        let request = try XCTUnwrap(server.requests(to: "/app/agents/team").first)
        XCTAssertEqual(request.method, "PUT")
        let json = try XCTUnwrap(request.json)
        XCTAssertEqual(Set(json.keys), ["rev", "lanes"])
        XCTAssertEqual(json["rev"] as? String, "0123456789abcdef")
        let lanes = try XCTUnwrap(json["lanes"] as? [String: Any])
        XCTAssertEqual(Set(lanes.keys), ["change"])
        let lane = try XCTUnwrap(lanes["change"] as? [String: Any])
        let primary = lane["primary"] as? [String: Any]
        XCTAssertEqual((primary?["pick"] as? [String: String])?["effort"], "low")
        let backups = try XCTUnwrap(lane["backups"] as? [[String: String]])
        XCTAssertEqual(backups.count, 1)
        XCTAssertEqual(backups[0]["agent"], "lookup")
        XCTAssertEqual(state.page?.rev, "returned-revision")
        XCTAssertEqual(state.page?.agents[0].label, "返回工具")
        XCTAssertEqual(server.requests.count, 2, "success uses PUT response without another GET")
        XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
        XCTAssertFalse(String(decoding: request.body!, as: UTF8.self).contains(Fixture.privateKeyRaw.base64EncodedString()))
        XCTAssertFalse(state.busy)
    }

    func testMainAndSelfEncodeOnlyTheirChange() async throws {
        let server = server(), client = server.client()
        let page = try await client.agents()
        _ = try await client.changeAgents(XCTUnwrap(page.selecting(low, for: "main")))
        let main = try XCTUnwrap(server.requests.last?.json)
        XCTAssertEqual(Set(main.keys), ["rev", "main"])
        _ = try await client.changeAgents(XCTUnwrap(page.selecting(nil, for: "change")))
        let lanes = server.requests.last?.json?["lanes"] as? [String: [String: Any]]
        XCTAssertEqual((lanes?["change"]?["primary"] as? [String: String]), ["kind": "self"])
        XCTAssertEqual((lanes?["change"]?["backups"] as? [Any])?.count, 0)
        XCTAssertNil(page.selecting(nil, for: "main"))
        XCTAssertNil(page.selecting(page.team.main, for: "main"))
    }

    func test409RefreshesWithoutRetryingPUT() async throws {
        let server = server(), state = AgentsModel(client: server.client())
        await state.load()
        let change = try XCTUnwrap(state.page?.selecting(low, for: "main"))
        server.setHandler { request in
            request.method == "PUT" ? .error(409, "Conflict") : .json(Self.fixture.replacingOccurrences(of: "0123456789abcdef", with: "elsewhere"))
        }
        await state.change(change)
        XCTAssertEqual(server.requests.map(\.method), ["GET", "PUT", "GET"])
        XCTAssertEqual(state.page?.rev, "elsewhere")
        XCTAssertTrue(state.conflict)
        XCTAssertNil(state.message)
        XCTAssertFalse(state.busy)
    }

    func test409FailedRefreshKeepsSnapshotWithoutClaimingRefreshed() async throws {
        let server = server(), state = AgentsModel(client: server.client())
        await state.load()
        let change = try XCTUnwrap(state.page?.selecting(low, for: "main"))
        server.setHandler { request in request.method == "PUT" ? .error(409, "Conflict") : .offline() }
        await state.change(change)
        XCTAssertFalse(state.conflict)
        XCTAssertEqual(state.page?.rev, "0123456789abcdef")
        XCTAssertEqual(state.message, L.agents.readFailed)
        L.with(.en) { XCTAssertEqual(state.message, "Could not load agents. Please retry.") }
    }

    ///  review: a read asked while a save was in flight used to be dropped silently, leaving the
    /// old page after a rename or removal. It now reads again once the save ends.
    func testReloadWhileSavingRunsAfterTheSave() async throws {
        let server = server(), state = AgentsModel(client: server.client())
        await state.load()
        let change = try XCTUnwrap(state.page?.selecting(low, for: "main"))
        server.setHandler { request in
            request.method == "PUT"
                ? .json(Self.fixture.replacingOccurrences(of: "示例工具", with: "保存后的工具")).delayed(0.5)
                : .json(Self.fixture.replacingOccurrences(of: "0123456789abcdef", with: "reloaded"))
        }
        async let saving: Void = state.change(change)
        await eventually { server.requests(to: "/app/agents/team").count == 1 }
        await state.load()
        XCTAssertEqual(server.requests.map(\.method), ["GET", "PUT"], "a read during the save waits for it to end")
        await saving
        XCTAssertEqual(server.requests.map(\.method), ["GET", "PUT", "GET"])
        XCTAssertEqual(state.page?.rev, "reloaded")
        XCTAssertEqual(state.page?.agents[0].label, "示例工具", "the queued read replaced the PUT snapshot")
        XCTAssertFalse(state.busy)
    }

    func test422And400KeepBackendTextAndSnapshot() async throws {
        for code in [422, 400] {
            let server = server(), state = AgentsModel(client: server.client())
            await state.load()
            let change = try XCTUnwrap(state.page?.selecting(low, for: "main"))
            server.setHandler { _ in .error(code, "后台原文：这个组合还不能选") }
            await state.change(change)
            XCTAssertEqual(state.message, "后台原文：这个组合还不能选")
            L.with(.en) { XCTAssertEqual(state.message, "后台原文：这个组合还不能选") }
            XCTAssertEqual(state.page?.rev, "0123456789abcdef")
            XCTAssertEqual(server.requests.count, 2)
            XCTAssertFalse(state.busy)
        }
    }

    func test404ClearsPageAndUsesOldBackendPromptThenRecovers() async {
        let server = server(), state = AgentsModel(client: server.client())
        await state.load()
        server.setHandler { _ in .error(404, "not-found") }
        await state.load()
        XCTAssertTrue(state.oldBackend)
        XCTAssertNil(state.page)
        XCTAssertNil(state.message)
        XCTAssertEqual(L.agents.oldBackend, "后台版本太旧，先更新 Heya 后台")
        server.setHandler { _ in .json(Self.fixture) }
        await state.load()
        XCTAssertFalse(state.oldBackend)
        XCTAssertNotNil(state.page)
    }

    func testPartlyKnownInstallationMatchesMac() throws {
        let json = Self.fixture.replacingOccurrences(of: "\"installed\":null", with: "\"installed\":true")
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(json.utf8))
        XCTAssertEqual(AgentsPresentation.status(page.agents[0]), "1 个账号 · 已启用 · 安装：已装 · 登录：未核实")
    }

    func testModelHasOneTierLineAndAPausedTier() throws {
        let data = Data(#"{"id":"model","label":"Model","efforts":["low","high","max"],"defaultEffort":"high","on":true,"pausedPicks":["tool/sub:model@max"]}"#.utf8)
        let model = try JSONDecoder().decode(AgentModel.self, from: data)
        XCTAssertEqual(model.effortLevels, ["low", "high", "max"])
        XCTAssertTrue(model.tierPaused("max", agent: "tool", account: "sub"))
        XCTAssertFalse(model.tierPaused("low", agent: "tool", account: "sub"))
        let unspecified = try JSONDecoder().decode(AgentModel.self, from: Data(#"{"id":"model","label":"Model","efforts":["low"],"allowDefaultEffort":true,"on":true,"pausedPicks":[]}"#.utf8))
        XCTAssertEqual(unspecified.effortLevels, ["low"], "the unspecified pick stays in menus, not in the tier line")
    }

    func testPauseChangesEncodeOnlyTheirFields() throws {
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(Self.fixture.utf8))
        let pause = page.pausing(target: "agent:tool", paused: true)
        let pauseJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(pause)) as? [String: Any])
        XCTAssertEqual(Set(pauseJSON.keys), ["rev", "pauses"])
        let pauses = try XCTUnwrap(pauseJSON["pauses"] as? [[String: Any]])
        XCTAssertEqual(pauses.first?["target"] as? String, "agent:tool")
        XCTAssertEqual(pauses.first?["paused"] as? Bool, true)
    }

    func testPauseTargetsNameTheToolAndAccount() throws {
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(Self.fixture.utf8))
        func pauses(_ change: AgentsChange) throws -> [[String: Any]] {
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(change)) as? [String: Any])
            return try XCTUnwrap(object["pauses"] as? [[String: Any]])
        }
        XCTAssertEqual(try pauses(page.toolPause(agent: "tool", paused: true)).first?["target"] as? String, "agent:tool")
        XCTAssertEqual(try pauses(page.accountPause(agent: "tool", account: "sub", paused: true)).first?["target"] as? String, "account:tool/sub")
        let model = page.agents[0].accounts[0].models[0]
        XCTAssertEqual(try pauses(page.modelPause(agent: "tool", account: "sub", model: model, on: false)).map { $0["target"] as? String },
                       ["model:tool/sub:model"])
        // On clears the whole-model pause and the tier pauses under it.
        let resumed = try pauses(page.modelPause(agent: "tool", account: "sub", model: model, on: true))
        XCTAssertEqual(resumed.map { $0["target"] as? String }, ["model:tool/sub:model", "model:tool/sub:model@max"])
        XCTAssertEqual(resumed.map { $0["paused"] as? Bool }, [false, false])
    }

    func testToolAndAccountLeaveTheirChildrenToThem() throws {
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(Self.fixture.utf8))
        let agent = page.agents[0], account = agent.accounts[0]
        XCTAssertTrue(AgentsEnablement.account(agent))
        XCTAssertTrue(AgentsEnablement.details(agent, account))
        let toolOff = try JSONDecoder().decode(AgentRow.self, from: Data(#"{"id":"tool","label":"示例工具","on":false,"accounts":[]}"#.utf8))
        XCTAssertFalse(AgentsEnablement.account(toolOff))
        XCTAssertFalse(AgentsEnablement.details(toolOff, account))
        let accountOff = try JSONDecoder().decode(AgentAccount.self, from: Data(#"{"id":"sub","label":"示例订阅","cost":"subscription","private":true,"trusted":true,"on":false,"freeOnly":false,"default":"model@high","models":[]}"#.utf8))
        XCTAssertTrue(AgentsEnablement.account(agent), "an account's own switch stays usable")
        XCTAssertFalse(AgentsEnablement.details(agent, accountOff))
    }

    func testPickKeyMatchesURIComponentAndBasePauseCoversAllEfforts() throws {
        let pick = AgentPick(agent: "tool", account: "sub", model: "a/b @中!()'*", effort: "high")
        XCTAssertEqual(pick.id, "tool/sub:a%2Fb%20%40%E4%B8%AD!()'*@high")
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(Self.fixture.replacingOccurrences(of: "tool/sub:model@max", with: "tool/sub:model").utf8))
        XCTAssertEqual(page.choices.map(\.id), ["lookup/free:lookup"])
    }

    ///  review: account actions follow `credential`, never the catalog's account id, and a
    /// missing credential means no actions at all (no guessing from a name).
    func testAccountActionsPairByCredentialNotByCatalogID() throws {
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(#"""
        {"rev":"r","team":{"rev":"r","main":{"agent":"claude-code","account":"pro","model":"m"},"hand":{}},
         "agents":[
          {"id":"claude-code","label":"Claude Code","on":true,"accounts":[
            {"id":"claude","label":"本机登录","cost":"subscription","private":true,"trusted":false,"on":true,"freeOnly":false,"default":"m","models":[]},
            {"id":"claude-1a2b3c4d","label":"工作","cost":"subscription","private":true,"trusted":false,"on":true,"freeOnly":false,"default":"m","models":[],"credential":"work"},
            {"id":"pro","label":"专业","cost":"metered","private":true,"trusted":false,"on":true,"freeOnly":false,"default":"m","models":[],"credential":"work-plans"}]},
          {"id":"codex","label":"Codex","on":true,"accounts":[
            {"id":"pro","label":"专业","cost":"metered","private":true,"trusted":false,"on":true,"freeOnly":false,"default":"m","models":[],"credential":"home"}]}],
         "labels":{}}
        """#.utf8))
        let accounts = try JSONDecoder().decode(AIAccounts.self, from: Data(#"""
        {"accounts":[
          {"name":"claude","label":"本机登录","kind":"claude","main":false,"seats":[]},
          {"name":"work","label":"工作","kind":"api","main":false,"seats":[]},
          {"name":"work-plans","label":"专业","kind":"api","main":false,"seats":[]},
          {"name":"home","label":"家用","kind":"chatgpt","main":false,"seats":[]}],
         "local":[],"restarting":false}
        """#.utf8)).accounts
        let claude = page.agents[0].accounts
        XCTAssertEqual(AgentsPresentation.credentialAccount(accounts, credential: claude[1].credential)?.name, "work")
        XCTAssertEqual(AgentsPresentation.credentialAccount(accounts, credential: claude[2].credential)?.name, "work-plans")
        XCTAssertEqual(AgentsPresentation.credentialAccount(accounts, credential: page.agents[1].accounts[0].credential)?.name, "home",
                       "two tools may use the same account id; only the credential tells them apart")
        XCTAssertNil(AgentsPresentation.credentialAccount(accounts, credential: claude[0].credential),
                     "a local sign-in with no credential must not borrow the credential also named claude")
        XCTAssertNil(AgentsPresentation.credentialAccount(accounts, credential: "claude-1a2b3c4d"), "the catalog id is not a credential name")
        XCTAssertNil(AgentsPresentation.credentialAccount(accounts, credential: nil))
        XCTAssertNil(AgentsPresentation.credentialAccount(accounts, credential: ""))
    }

    /// The source's quota and credits stay on `agent/account`; a credential named like an account
    /// must not redirect them.
    func testSourceSettingsPairByAgentAndAccount() throws {
        let roster = try JSONDecoder().decode(AIRoster.self, from: Data(#"""
        {"sources":[
          {"id":"tool/sub","label":"工具 · 订阅","kind":"account","vendor":"示例","paused":false,"models":[]},
          {"id":"account:work","label":"工作","kind":"account","vendor":"示例","paused":false,"models":[]}]}
        """#.utf8))
        XCTAssertEqual(AgentsPresentation.source(roster.sources, agent: "tool", account: "sub")?.id, "tool/sub")
        XCTAssertNil(AgentsPresentation.source(roster.sources, agent: "tool", account: "work"))
        XCTAssertNil(AgentsPresentation.source(roster.sources, agent: "account", account: "work"))
    }
}
