import XCTest
@testable import Heya

@MainActor
final class AISettingsTests: XCTestCase {
    func testLocalCLIAdditionRenameAndRemovalBodiesAreSignedAndNeverContainAKey() async throws {
        let server = StubServer { _ in .json("{}") }, client = server.client()
        for kind in ["claude", "chatgpt"] { try await client.changeAccount(.addLocal(kind: kind)) }
        try await client.changeAccount(.rename(name: "work", label: "工作"))
        try await client.changeAccount(.remove(name: "work"))
        let additions = server.requests(to: "/api/accounts")
        XCTAssertEqual(additions.count, 2)
        for (index, kind) in ["claude", "chatgpt"].enumerated() {
            XCTAssertEqual(additions[index].method, "POST")
            XCTAssertEqual(additions[index].json?["kind"] as? String, kind)
            XCTAssertEqual(additions[index].json?["local"] as? Bool, true)
            XCTAssertEqual(Set(additions[index].json?.keys.map { $0 } ?? []), ["kind", "local"])
        }
        XCTAssertEqual(server.requests(to: "/api/accounts/work/rename").first?.json?["label"] as? String, "工作")
        XCTAssertEqual(server.requests(to: "/api/accounts/work").first?.method, "DELETE")
        for request in server.requests {
            XCTAssertNil(request.json?["key"], "Only API addition may carry a key")
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
        }
    }

    func testModelAndEffortUseTheSameSeatEndpointAsMac() async throws {
        let server = StubServer { _ in .json("{}") }
        try await server.client().setAIModel(name: "demo", model: "demo-model", effort: "high")
        let request = try XCTUnwrap(server.requests.first)
        XCTAssertEqual(request.target, "/api/seats/model")
        XCTAssertEqual(request.method, "PUT")
        XCTAssertEqual(request.json as? [String: String], ["name": "demo", "model": "demo-model", "effort": "high"])
    }

    func testDeletionFailureKeepsTheAccountAndExplainsWhy() async throws {
        let server = StubServer { request in
            request.method == "GET" ? .json(#"{"accounts":[{"name":"work","label":"工作","kind":"claude","main":false,"seats":[]}],"local":[],"restarting":false}"#)
                : .error(409, "in-use")
        }
        let model = AIAccountsModel(client: server.client())
        await model.load()
        let removed = await model.change(.remove(name: "work"))
        XCTAssertFalse(removed)
        XCTAssertEqual(model.list?.accounts.count, 1)
        XCTAssertEqual(model.message, "还有 Agent 在用这个来源，不能删除。")
        XCTAssertFalse(model.busy)
    }

    func testCLIReadinessAndRecentWork() throws {
        let json = #"{"kind":"chatgpt","cli":"Codex","found":true,"version":"99.0.0","signedIn":true,"tooOld":false,"added":false,"minVersion":"1.0.0"}"#
        let cli = try JSONDecoder().decode(LocalAICommand.self, from: Data(json.utf8))
        XCTAssertTrue(cli.ready)
        let unknown = try JSONDecoder().decode(LocalAICommand.self, from: Data(json.replacingOccurrences(of: "\"signedIn\":true", with: "\"signedIn\":null").utf8))
        XCTAssertFalse(unknown.ready)
        XCTAssertEqual(unknown.status, "登录状态未核实：先在终端里检查")
        let ai = #"{"seat":"demo","label":"Demo","state":"idle","paused":false,"usedBy":[],"recent":{"id":12,"title":"整理文档"}}"#
        XCTAssertEqual(try JSONDecoder().decode(AIModel.self, from: Data(ai.utf8)).recentText, "最近：整理文档")
    }
}
