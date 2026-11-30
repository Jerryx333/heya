import XCTest
@testable import Heya

@MainActor
final class APIVersionTests: XCTestCase {
    func testQueuedMessageCopyForAppUpgradeAndOrdinaryNetworkWait() async {
        let server = StubServer { request in
            request.target == "/api/status" ? .json(#"{"apiMajor":2}"#) : .error(404, "not-found")
        }
        let client = server.client(checksAPIVersion: true)
        let model = ChatModel(client: client, queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep, drafts: MemoryDraftStore())
        XCTAssertEqual(model.queuedMessageStatus, "发送中…")
        await expect(.incompatible(.appTooOld)) { try await client.checkAPIVersion() }
        XCTAssertTrue(model.send("queued"))
        XCTAssertEqual(model.queuedMessageStatus, "等手机上的 Heya 升级后发送")
        XCTAssertEqual(model.queue.items.count, 1)
        XCTAssertTrue(server.requests(to: "/api/messages").isEmpty)
    }

    func testMissingNullLowAndMalformedVersionsRequireMacUpgrade() async {
        for body in ["{}", #"{"apiMajor":null}"#, #"{"apiMajor":0}"#, #"{"apiMajor":"1"}"#,
                     #"{"apiMajor":1.5}"#, #"{"apiMajor":1.0}"#, #"{"apiMajor":true}"#,
                     #"{"apiMajor":[]}"#, #"{"apiMajor":{}}"#, "broken JSON", "[]"] {
            let server = StubServer { _ in .json(body) }
            let client = server.client(checksAPIVersion: true)
            await expect(.incompatible(.backendTooOld)) { try await client.checkAPIVersion() }
            XCTAssertEqual(client.versionGate?.refusal, .backendTooOld, body)
        }
    }

    func testMissingEndpointAndNewerVersionBlockBusinessRequests() async {
        for (reply, reason) in [(StubResponse.error(404, "not-found"), APIIncompatibility.backendTooOld),
                                (.json(#"{"apiMajor":2}"#), .appTooOld)] {
            let server = StubServer { _ in reply }
            let client = server.client(checksAPIVersion: true)
            let error = APIError.incompatible(reason)
            // The first business request must check, even without the chat connection.
            await expect(error) { _ = try await client.tasks() }
            await expect(error) { _ = try await client.sendMessage(clientId: "c", text: "hello") }
            await expect(error) { _ = try await client.uploadAttachment(Data([1]), mime: "image/jpeg") }
            await expect(error) { _ = try await client.decideApproval(id: "a1", approve: true) }
            await expect(error) { _ = try await client.answerQuestion(id: "q1", QuestionAnswer(index: 0, text: "yes")) }
            await expect(error) { _ = try await client.openTerminal(session: "main") }
            await expect(error) { _ = try await client.openEvents(lastEventId: nil) }
            XCTAssertEqual(server.requests.filter { $0.target != "/api/status" }.count, 0)
            XCTAssertEqual(SendResult.classify(error), .retry(after: nil))
            XCTAssertEqual(SendResult.classifyUpload(error), .retry(after: nil))
        }
    }

    func testEachEventConnectionRechecksAndUpgradeRestoresBusinessRequests() async throws {
        let status = LockedBox(1)
        let server = StubServer { request in
            switch request.target {
            case "/api/status": .json("{\"apiMajor\":\(status.value)}")
            case "/api/tasks": .json(#"{"tasks":[]}"#)
            default: .sse([])
            }
        }
        let client = server.client(checksAPIVersion: true)
        _ = try await client.tasks()
        _ = try await client.openEvents(lastEventId: nil)
        status.set(0)
        await expect(.incompatible(.backendTooOld)) { _ = try await client.openEvents(lastEventId: 7) }
        await expect(.incompatible(.backendTooOld)) { _ = try await client.tasks() }
        status.set(1)
        _ = try await client.openEvents(lastEventId: 7)
        _ = try await client.tasks()
        XCTAssertNil(client.versionGate?.refusal)
        XCTAssertEqual(server.requests.map(\.target), [
            "/api/status", "/api/tasks", "/api/status", "/api/events", "/api/status", "/api/status", "/api/events", "/api/tasks",
        ])
        XCTAssertEqual(server.requests(to: "/api/events").last?.header("Last-Event-ID"), "7")
    }

    func testTemporaryAndAuthenticationErrorsPreserveTheirMeaningAndVerdict() async throws {
        let server = StubServer { _ in .json(#"{"apiMajor":1}"#) }
        let client = server.client(checksAPIVersion: true)
        try await client.checkAPIVersion()
        let errors: [(StubResponse, APIError)] = [
            (.offline(), .transport(.notConnectedToInternet)),
            (StubResponse(transportError: URLError(.timedOut)), .transport(.timedOut)),
            (.error(500, "busy"), .http(status: 500, code: "busy", retryAfter: nil)),
            (.error(503, "starting", headers: ["Retry-After": "1"]), .http(status: 503, code: "starting", retryAfter: 1)),
            (.error(401, "unauthorized"), .http(status: 401, code: "unauthorized", retryAfter: nil)),
            (.error(403, "account-locked"), .http(status: 403, code: "account-locked", retryAfter: nil)),
        ]
        for (reply, error) in errors {
            server.setHandler { _ in reply }
            await expect(error) { try await client.checkAPIVersion() }
            XCTAssertNil(client.versionGate?.refusal)
        }
        server.setHandler { _ in .json(#"{"apiMajor":0}"#) }
        await expect(.incompatible(.backendTooOld)) { try await client.checkAPIVersion() }
        for (reply, error) in errors {
            server.setHandler { _ in reply }
            await expect(error) { try await client.checkAPIVersion() }
            await expect(.incompatible(.backendTooOld)) { _ = try await client.tasks() }
        }
        XCTAssertEqual(server.requests(to: "/api/tasks").count, 0)
    }

    func testIncompatibleStateStaysVisibleUntilForegroundRecheckSucceeds() async {
        let reply = LockedBox(StubResponse.json(#"{"apiMajor":2}"#))
        let server = StubServer { request in
            if request.target == "/api/status" { return reply.value }
            return .sse(["event: hello\ndata: {}\n\n"])
        }
        let waits = LockedBox(0)
        let live = LiveConnection(client: server.client(checksAPIVersion: true), sleep: { _ in
            waits.mutate { $0 += 1 }
            try await Task.sleep(for: .seconds(60))
        })
        defer { live.stop() }
        live.start()
        await eventually { live.state == .incompatible(.appTooOld) && waits.value == 1 }
        var states: [LiveConnection.State] = []
        live.onState = { states.append($0) }
        reply.set(.error(503, "starting"))
        live.reconnectNow()
        await eventually { waits.value == 2 }
        XCTAssertEqual(server.requests(to: "/api/status").count, 2)
        XCTAssertEqual(live.state, .incompatible(.appTooOld))
        XCTAssertTrue(states.isEmpty)
        reply.set(.json(#"{"apiMajor":1}"#))
        live.reconnectNow()
        await eventually { server.requests(to: "/api/events").count == 1 }
        XCTAssertNil(live.state.incompatibility)
    }

    func testQueuedMessageIsSentOnlyAfterForegroundRecheck() async {
        let status = LockedBox(0)
        let server = StubServer { request in
            switch request.target {
            case "/api/status": .json("{\"apiMajor\":\(status.value)}")
            case "/api/events": .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0}\n\n"])
            case "/api/messages": .json(#"{"requestId":"app:c1"}"#)
            case let path where path.hasPrefix("/api/history"): .json(historyJSON([], oldest: 0, watermark: 0))
            default: .error(404, "not-found")
            }
        }
        let store = MemoryOutboxStore([OutgoingMessage(clientId: "c1", text: "queued", createdAt: Date())])
        let model = ChatModel(client: server.client(checksAPIVersion: true), queue: SendQueue(store: store), sleep: { _ in
            try await Task.sleep(for: .seconds(60))
        }, drafts: MemoryDraftStore())
        defer { model.stop() }
        model.start()
        await eventually { model.connection == .incompatible(.backendTooOld) }
        XCTAssertEqual(store.items.map(\.clientId), ["c1"])
        XCTAssertTrue(server.requests(to: "/api/messages").isEmpty)
        model.background()
        XCTAssertEqual(model.connection, .incompatible(.backendTooOld))
        status.set(1)
        model.foreground()
        await eventually { server.requests(to: "/api/messages").count == 1 }
        XCTAssertEqual(server.requests(to: "/api/messages").first?.json?["clientId"] as? String, "c1")
    }

    /// Review: staying in the foreground, the event stream's own retry passes the recheck once the Mac is
    /// upgraded, and its hello sends what was queued, once.
    func testQueuedMessageIsSentOnceAfterAutomaticReconnect() async {
        let status = LockedBox(0)
        let server = StubServer { request in
            switch request.target {
            case "/api/status": .json("{\"apiMajor\":\(status.value)}")
            case "/api/events": .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0}\n\n"])
            case "/api/messages": .json(#"{"requestId":"app:c1"}"#)
            case let path where path.hasPrefix("/api/history"): .json(historyJSON([], oldest: 0, watermark: 0))
            default: .error(404, "not-found")
            }
        }
        let store = MemoryOutboxStore([OutgoingMessage(clientId: "c1", text: "queued", createdAt: Date())])
        // Back-offs pass only once the Mac is upgraded, so the stream retries on its own then.
        let model = ChatModel(client: server.client(checksAPIVersion: true), queue: SendQueue(store: store), sleep: { _ in
            while status.value == 0 { try await Task.sleep(for: .milliseconds(20)) }
            try await Task.sleep(for: .milliseconds(20))
        }, drafts: MemoryDraftStore())
        defer { model.stop() }
        model.start()
        await eventually { model.connection == .incompatible(.backendTooOld) }
        XCTAssertEqual(model.queuedMessageStatus, "等 Mac 升级后发送")
        XCTAssertTrue(server.requests(to: "/api/messages").isEmpty)
        status.set(1)
        await eventually { server.requests(to: "/api/messages").count == 1 }
        await eventually { store.items.isEmpty }
        XCTAssertNil(model.connection.incompatibility)
        XCTAssertEqual(model.queuedMessageStatus, "发送中…")
        XCTAssertEqual(server.requests(to: "/api/messages").count, 1)
        XCTAssertEqual(server.requests(to: "/api/messages").first?.json?["clientId"] as? String, "c1")
    }

    private func expect(_ expected: APIError, file: StaticString = #filePath, line: UInt = #line,
                        _ action: () async throws -> Void) async {
        do {
            try await action()
            XCTFail("Expected \(expected)", file: file, line: line)
        } catch {
            XCTAssertEqual(error as? APIError, expected, file: file, line: line)
        }
    }
}
