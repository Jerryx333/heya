import XCTest
@testable import Heya

@MainActor
final class EnglishBuildTests: XCTestCase {
    private let path = "/api/plugins/english/api/packs/build"
    private let fixture = #"{"jobs":[{"id":"j1","packId":"p1","title":"出差点咖啡","kind":"scene","state":"filling","done":6,"total":10}]}"#
    func testSubmitRetryReusesRequestIDAndTextOmitsCount() async throws {
        let server = StubServer { _ in .offline() }
        let build = EnglishBuild(context: FeatureContext(name: "english", client: server.client()))
        build.scene = " 出差点咖啡 "
        await build.submit(); await build.submit()
        let requests = server.requests(to: path)
        XCTAssertEqual(requests.count, 2)
        let first = try XCTUnwrap(requests.first?.json)
        XCTAssertEqual(first["requestID"] as? String, requests.last?.json?["requestID"] as? String)
        XCTAssertNotNil(UUID(uuidString: first["requestID"] as? String ?? ""))
        XCTAssertEqual(first["kind"] as? String, "scene")
        XCTAssertEqual(first["value"] as? String, "出差点咖啡")
        XCTAssertEqual(first["count"] as? Int, 10)
        let fixture = fixture
        server.setHandler { request in
            if request.method == "POST" { return .json(#"{"job":{"id":"j1"}}"#, status: 202) }
            return .json(fixture)
        }
        await build.submit()
        XCTAssertTrue(build.scene.isEmpty)
        XCTAssertNil(build.error)
        XCTAssertEqual(build.jobs.first?.progress, "正在补材料 6/10")
        build.text = "Hello. Bye."
        await build.submit()
        let last = try XCTUnwrap(server.requests(to: path).filter { $0.method == "POST" }.last?.json)
        XCTAssertEqual(last["kind"] as? String, "text")
        XCTAssertNil(last["count"])
        XCTAssertNotEqual(last["requestID"] as? String, first["requestID"] as? String)
    }
    func testValidationAndErrorMessagesAndRetry() async throws {
        let server = StubServer { _ in .json("{}") }
        let build = EnglishBuild(context: FeatureContext(name: "english", client: server.client()))
        build.text = "text"; build.scene = "scene"
        await build.submit()
        XCTAssertEqual(build.error, "贴英文和写场景只用一个")
        XCTAssertTrue(server.requests(to: path).isEmpty)
        build.text = ""; build.scene = ""
        await build.submit()
        XCTAssertEqual(build.error, EnglishBuild.message("invalid"))
        build.text = String(repeating: "a", count: 4001)
        await build.submit()
        XCTAssertEqual(build.error, EnglishBuild.message("too-long"))
        build.text = ""; build.scene = "scene"
        let messages = [
            "ai-unavailable": "连不上你配的 AI，看看设置里的 AI 能不能用",
            "ai-bad-output": "AI 这次没按格式回，点重试再来一次",
            "too-long": "太长了，先贴一段 4000 字以内的",
            "invalid": "内容不对，换一段再试"
        ]
        for (code, message) in messages {
            XCTAssertEqual(EnglishBuild.message(code), message)
            let failed = fixture.replacingOccurrences(of: "filling", with: "failed")
                .replacingOccurrences(of: #""total":10"#, with: #""total":10,"error":"\#(code)""#)
            let data = Data(failed.utf8)
            struct Jobs: Decodable { let jobs: [EnglishBuildJob] }
            XCTAssertEqual(try JSONDecoder().decode(Jobs.self, from: data).jobs.first?.progress, message)
            server.setHandler { _ in .error(400, code) }
            await build.submit()
            XCTAssertEqual(build.error, message)
        }
        let fixture = fixture
        server.setHandler { request in
            if request.method == "POST" { return .json("{}", status: 202) }
            return .json(fixture)
        }
        await build.retry("j1")
        XCTAssertEqual(server.requests(to: path + "/j1/retry").count, 1)
    }
    func testCompletionRefreshesPacksAndRetriesRefresh() async throws {
        let done = fixture.replacingOccurrences(of: "filling", with: "done")
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .offline() }
            return .json(done)
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        await model.build.refresh()
        XCTAssertEqual(model.build.jobs.first?.progress, "做好了：出差点咖啡")
        XCTAssertNotNil(model.build.pollError)
        server.setHandler { request in
            if request.target.hasSuffix("/api/packs") { return .json(#"{"packs":[{"id":"p1","title":"出差点咖啡","count":10}]}"#) }
            return .json(done)
        }
        await model.build.refresh(); await model.build.refresh()
        XCTAssertEqual(model.packs.first?.id, "p1")
        XCTAssertEqual(server.requests(to: "/api/plugins/english/api/packs").count, 2)
    }
    func testUnsupportedAndHiddenDiscardsLateResponse() async throws {
        let fixture = fixture
        let server = StubServer { _ in .json(fixture) }
        let build = EnglishBuild(context: FeatureContext(name: "english", client: server.client()))
        await build.refresh()
        XCTAssertTrue(build.supported)
        server.setHandler { _ in .error(404, "not-found") }
        await build.refresh()
        XCTAssertFalse(build.supported)
        XCTAssertTrue(build.jobs.isEmpty)
        server.setHandler { _ in .json(fixture).delayed(0.1) }
        let fetch = Task { await build.refresh() }
        try await Task.sleep(for: .milliseconds(20))
        build.hidden()
        await fetch.value
        XCTAssertFalse(build.supported)
    }
    func testHiddenDiscardsLatePackRefresh() async throws {
        let done = fixture.replacingOccurrences(of: "filling", with: "done")
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") {
                return .json(#"{"packs":[{"id":"p1","title":"出差点咖啡","count":10}]}"#).delayed(0.2)
            }
            return .json(done)
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        let fetch = Task { await model.build.refresh() }
        for _ in 0..<50 {
            if !server.requests(to: "/api/plugins/english/api/packs").isEmpty { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(server.requests(to: "/api/plugins/english/api/packs").isEmpty)
        model.build.hidden()
        await fetch.value
        XCTAssertTrue(model.packs.isEmpty)
        await model.build.refresh()
        XCTAssertEqual(model.packs.first?.id, "p1")
    }
    func testUnsupportedStopsPolling() async throws {
        let server = StubServer { _ in .error(404, "not-found") }
        let build = EnglishBuild(context: FeatureContext(name: "english", client: server.client()))
        build.shown()
        defer { build.hidden() }
        try await Task.sleep(for: .milliseconds(3300))
        XCTAssertEqual(server.requests(to: path).count, 1)
        XCTAssertFalse(build.supported)
    }
    func testForegroundPollingStopsOnHide() async throws {
        let fixture = fixture
        let server = StubServer { _ in .json(fixture) }
        let build = EnglishBuild(context: FeatureContext(name: "english", client: server.client()))
        build.shown()
        defer { build.hidden() }
        try await Task.sleep(for: .milliseconds(3300))
        XCTAssertGreaterThanOrEqual(server.requests(to: path).count, 2)
        XCTAssertEqual(build.jobs.first?.progress, "正在补材料 6/10")
        build.hidden()
        let count = server.requests(to: path).count
        try await Task.sleep(for: .milliseconds(3200))
        XCTAssertEqual(server.requests(to: path).count, count)
    }
    func testBuildProgressAndKeptErrorsFollowLanguage() async throws {
        let server = StubServer { _ in .error(400, "ai-unavailable") }
        let build = EnglishBuild(context: FeatureContext(name: "english", client: server.client()))
        build.scene = "coffee"
        await build.submit()
        XCTAssertEqual(build.error, "连不上你配的 AI，看看设置里的 AI 能不能用")
        let job = EnglishBuildJob(id: "j", packId: "p", title: "课程原名", kind: "scene",
                                  state: "filling", done: 1, total: 10, error: nil)
        L.with(.en) {
            XCTAssertEqual(FeatureContext.failureCode(APIError.http(status: 400, code: "ai-unavailable", retryAfter: nil)), "ai-unavailable")
            XCTAssertEqual(build.error, "Can’t reach your AI. Check your AI settings.")
            XCTAssertEqual(job.progress, "Adding details 1/10")
            XCTAssertEqual(ET.t.newCourse, "New course")
            XCTAssertEqual(ET.t.sentenceCount(10), "Sentences: 10")
        }
        XCTAssertEqual(job.progress, "正在补材料 1/10")
        build.text = "hello"
        await build.submit()
        L.with(.en) {
            XCTAssertEqual(build.error, "Paste English text or describe a scenario, but not both.")
        }
        XCTAssertEqual(build.error, "贴英文和写场景只用一个")
    }

}
