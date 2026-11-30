import XCTest
@testable import Heya

/// Counts calls from URLSession threads.
final class Counter {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int {
        lock.lock()
        defer { lock.unlock() }
        value += 1
        return value
    }
}

/// Each reading is `step` seconds after the one before, as if that much time passed between them.
@MainActor
final class StepClock {
    private var current = Date(timeIntervalSince1970: 1_792_690_000)
    private let step: TimeInterval

    init(step: TimeInterval) { self.step = step }

    func now() -> Date {
        current = current.addingTimeInterval(step)
        return current
    }
}

@MainActor
final class ChatModelTests: XCTestCase {
    private var models: [ChatModel] = []

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
    }

    func testTasksFrameReplacesWaitReasonAndToleratesUnknownKinds() {
        let model = makeModel(StubServer { _ in .error(404, "not-found") }, sleep: SleepRecorder())
        model.handle(frame("tasks", #"{"tasks":[{"id":1,"waitReason":{"kind":"question"}},{"id":2,"waitReason":{"kind":"future"}}]}"#))
        XCTAssertEqual(model.taskSnapshot.map(\.id), [1, 2])
        XCTAssertEqual(model.taskSnapshot.first?.waitWord, "要回答")
        XCTAssertNil(model.taskSnapshot.last?.waitWord)
        model.handle(frame("tasks", #"{"tasks":[{"id":1},{"id":2}]}"#))
        XCTAssertEqual(model.taskSnapshot.map(\.id), [1, 2])
        XCTAssertNil(model.taskSnapshot.first?.waitWord)
    }

    /// The clock stands still unless a test passes another: every stream ends the moment it got `hello`.
    private func makeModel(_ server: StubServer, sleep: SleepRecorder, store: OutboxStore = MemoryOutboxStore(),
                           now: @escaping () -> Date = { Date(timeIntervalSince1970: 1_792_690_000) }) -> ChatModel {
        let model = ChatModel(client: server.client(), queue: SendQueue(store: store), sleep: sleep.sleep, now: now)
        models.append(model)
        return model
    }

    private func frame(_ event: String, _ data: String, id: String? = nil) -> SSEItem {
        .frame(SSEFrame(event: event, data: data, id: id))
    }

    func testStartLoadsTheLatestPageAndMergesLiveEventsWithoutDuplicates() async {
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                return .json(historyJSON([eventJSON(3), eventJSON(2, kind: "in", via: "discord"), eventJSON(1, kind: "session", outlet: nil, text: "")],
                                         oldest: 1, watermark: 3))
            case "/api/events":
                return .sse([
                    "event: hello\ndata: {\"watermark\":3,\"oldest\":1,\"serverTime\":1792690000000}\n\n",
                    "id: 3\nevent: event\ndata: \(eventJSON(3))\n\n",
                    ": ping\n\n",
                    "id: 4\nevent: event\ndata: \(eventJSON(4, text: "**新的**"))\n\n",
                    "event: progress\ndata: {\"step\":\"future frame\"}\n\n",
                ])
            default:
                return .error(404, "not-found")
            }
        }
        let sleep = SleepRecorder(.hang)
        let model = makeModel(server, sleep: sleep)
        model.start()
        await eventually { model.timeline.events.map(\.id) == [1, 2, 3, 4] && model.timeline.serverOldest == 1 }
        XCTAssertFalse(model.timeline.hasOlder)
        // The session event is a rule; the others are messages.
        XCTAssertEqual(model.rows.filter { !$0.isDay }.map(\.id), ["event-1", "event-2", "event-3", "event-4"])
        guard case .divider? = model.rows.first(where: { $0.id == "event-1" }) else { return XCTFail("no rule") }
        // The stream ended, so it waits 1 second (attempt reset by hello) before reconnecting.
        await eventually { sleep.delays == [1] }
    }

    func testReconnectSendsLastEventIdAndBacksOff() async {
        let connections = Counter()
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events":
                switch connections.next() {
                case 1: return .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0}\n\nid: 5\nevent: event\ndata: \(eventJSON(5))\n\n"])
                case 2, 3: return .error(503, "starting", headers: ["Retry-After": "3"])
                case 4: return .offline()
                default: return .silent()
                }
            default:
                return .error(404, "not-found")
            }
        }
        let sleep = SleepRecorder(.immediate)
        let model = makeModel(server, sleep: sleep)
        model.start()
        await eventually { server.requests(to: "/api/events").count == 5 }
        let streams = server.requests(to: "/api/events")
        XCTAssertEqual(streams.dropFirst().map { $0.header("Last-Event-ID") }, ["5", "5", "5", "5"])
        // After hello: 1 s; then 503 with Retry-After 3 twice (back-off 2 < 3 < 4); then offline (back-off 8).
        XCTAssertEqual(sleep.delays, [1, 3, 4, 8])
        if case let .waiting(_, error) = model.connection { XCTFail("still waiting: \(String(describing: error))") }
    }

    func testRevokeThatCutsAStreamReachesTheAppAtOnce() async {
        let connections = Counter()
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events":
                // The server closes a revoked device's stream; the next try gets the 403.
                return connections.next() == 1
                    ? .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0}\n\nid: 5\nevent: event\ndata: \(eventJSON(5))\n\n"])
                    : .error(403, "revoked")
            default:
                return .error(404, "not-found")
            }
        }
        let sleep = SleepRecorder(.immediate)
        let model = makeModel(server, sleep: sleep, now: StepClock(step: 10).now)
        var fatal: APIError?
        model.onFatal = { fatal = $0 }
        model.start()
        await eventually { fatal != nil }
        XCTAssertEqual(fatal?.isRevoked, true)
        // The stream was live for 10 s, so its end is retried without the 1-second wait.
        XCTAssertEqual(sleep.delays, [])
        XCTAssertEqual(server.requests(to: "/api/events").map { $0.header("Last-Event-ID") }, [nil, "5"])
    }

    func testOnlyTheFirstTryAfterASteadyStreamSkipsTheWait() async {
        let connections = Counter()
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events":
                switch connections.next() {
                case 1: return .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0}\n\nid: 5\nevent: event\ndata: \(eventJSON(5))\n\n"])
                case 2, 3: return .offline()
                default: return .silent()
                }
            default:
                return .error(404, "not-found")
            }
        }
        let sleep = SleepRecorder(.immediate)
        let model = makeModel(server, sleep: sleep, now: StepClock(step: 10).now)
        model.start()
        await eventually { server.requests(to: "/api/events").count == 4 }
        // Straight back after the steady stream; the server is gone, so the back-off starts over at 1 s.
        XCTAssertEqual(sleep.delays, [1, 2])
        XCTAssertEqual(server.requests(to: "/api/events").dropFirst().map { $0.header("Last-Event-ID") }, ["5", "5", "5"])
    }

    func testResetDropsEverythingAndRefetches() async {
        let pages = Counter()
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                if pages.next() == 1 {
                    return .json(historyJSON([eventJSON(2), eventJSON(1)], oldest: 1, watermark: 2))
                }
                return .json(historyJSON([eventJSON(900), eventJSON(899)], oldest: 600, watermark: 900))
            case "/api/events":
                return .silent()
            default:
                return .error(404, "not-found")
            }
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        model.start()
        await eventually { model.timeline.events.map(\.id) == [1, 2] }
        model.handle(frame("reset", "{}"))
        XCTAssertEqual(model.timeline.events, [], "the local cache goes at once")
        await eventually { model.timeline.events.map(\.id) == [899, 900] }
        XCTAssertTrue(model.timeline.hasOlder)
        XCTAssertEqual(server.requests(to: "/api/history").count, 2)
    }

    func testHelloBelowOurCursorMeansTheServerStartedOver() async {
        let pages = Counter()
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                if pages.next() == 1 { return .json(historyJSON([eventJSON(8), eventJSON(7)], oldest: 7, watermark: 8)) }
                return .json(historyJSON([eventJSON(2), eventJSON(1)], oldest: 1, watermark: 2))
            case "/api/events":
                return .silent()
            default:
                return .error(404, "not-found")
            }
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        model.start()
        await eventually { model.timeline.lastEventId == 8 }
        model.handle(frame("hello", "{\"watermark\":2,\"oldest\":1,\"serverTime\":0}"))
        await eventually { model.timeline.events.map(\.id) == [1, 2] }
    }

    func testDuplicateAndUnknownFramesAreHarmless() async {
        let server = StubServer { request in
            request.target.hasPrefix("/api/history") ? .json(historyJSON([], oldest: 0, watermark: 0)) : .silent()
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        model.start()
        model.handle(frame("event", eventJSON(10), id: "10"))
        let tick = model.appendTick
        model.handle(frame("event", eventJSON(10), id: "10"))
        model.handle(frame("event", "{not json", id: "11"))
        model.handle(frame("event", eventJSON(12, kind: "hologram"), id: "12"))
        model.handle(frame("task", "{}"))
        model.handle(.comment("ping"))
        XCTAssertEqual(model.timeline.events.map(\.id), [10, 12], "unknown kinds are kept for the cursor")
        let shown: [Int64] = model.rows.compactMap { if case let .event(e, _) = $0 { return e.id } else { return nil } }
        XCTAssertEqual(shown, [10], "but not shown")
        XCTAssertEqual(model.appendTick, tick + 1)
    }

    func testRevokedStreamLeavesTheChat() async {
        let server = StubServer { request in
            request.target == "/api/events" ? .error(403, "revoked") : .json(historyJSON([], oldest: 0, watermark: 0))
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        var fatal: APIError?
        model.onFatal = { fatal = $0 }
        model.start()
        await eventually { fatal != nil }
        XCTAssertEqual(fatal?.isRevoked, true)
        XCTAssertEqual(model.connection, .idle)
    }

    func testSendIsShownAtOnceAndReplacedByItsEvent() async throws {
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([eventJSON(4)], oldest: 1, watermark: 4))
            case "/api/messages":
                let clientId = request.json?["clientId"] as? String ?? ""
                return .json("{\"requestId\":\"app:\(clientId)\"}")
            default: return .silent()
            }
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        model.start()
        await eventually { model.timeline.lastEventId == 4 }

        XCTAssertFalse(model.send("   \n "), "whitespace only is not sent")
        XCTAssertTrue(model.send("  帮我看看今天的日程\n"))
        let pending = try XCTUnwrap(model.queue.items.first)
        XCTAssertEqual(pending.text, "帮我看看今天的日程")
        XCTAssertTrue(model.rows.contains { $0.id == "out-" + pending.clientId }, "shown before any answer")

        await eventually { model.queue.items.isEmpty && model.queue.delivered.count == 1 }
        let post = try XCTUnwrap(server.requests(to: "/api/messages").first)
        XCTAssertEqual(post.json?["clientId"] as? String, pending.clientId)
        XCTAssertEqual(post.json?["text"] as? String, "帮我看看今天的日程")

        model.handle(frame("event", eventJSON(5, kind: "in", outlet: "app", text: "帮我看看今天的日程", via: "app", clientId: pending.clientId), id: "5"))
        XCTAssertEqual(model.queue.delivered, [])
        XCTAssertFalse(model.rows.contains { $0.id == "out-" + pending.clientId })
        XCTAssertTrue(model.rows.contains { $0.id == "event-5" })
    }

    func testBusyIsRetriedWithTheSameClientId() async throws {
        let posts = Counter()
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/messages":
                switch posts.next() {
                case 1: return .error(503, "busy")
                case 2: return .offline()
                default: return .json("{\"requestId\":\"app:x\"}")
                }
            default: return .silent()
            }
        }
        let sleep = SleepRecorder(.immediate)
        let model = makeModel(server, sleep: sleep)
        model.start()
        model.send("第一条")
        model.send("第二条")
        await eventually { model.queue.items.isEmpty }
        let bodies = server.requests(to: "/api/messages").compactMap(\.json)
        XCTAssertEqual(bodies.map { $0["text"] as? String }, ["第一条", "第一条", "第一条", "第二条"])
        let ids = bodies.compactMap { $0["clientId"] as? String }
        XCTAssertEqual(Set(ids.prefix(3)).count, 1, "retries reuse the clientId")
        XCTAssertNotEqual(ids[0], ids[3])
        XCTAssertEqual(sleep.delays.prefix(2), [1, 2])
    }

    func testRejectedMessageIsMarkedAndCanBeDeleted() async throws {
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/messages": return .error(413, "too-large")
            default: return .silent()
            }
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        model.start()
        model.send("x")
        await eventually { model.queue.items.first?.failure != nil }
        let failed = try XCTUnwrap(model.queue.items.first)
        XCTAssertEqual(failed.failure, "内容太长")
        guard case let .outgoing(_, status)? = model.rows.first(where: { $0.id == "out-" + failed.clientId }) else {
            return XCTFail("missing row")
        }
        XCTAssertEqual(status, .failed)
        model.deleteFailed(failed.clientId)
        XCTAssertEqual(model.queue.items, [])
    }

    func testOlderPagesUntilTheOldestEvent() async {
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([eventJSON(12), eventJSON(11)], oldest: 1, watermark: 12))
            case "/api/history?before=11&limit=50": return .json(historyJSON([eventJSON(10), eventJSON(3), eventJSON(1)], oldest: 1, watermark: 12))
            default: return .silent()
            }
        }
        let model = makeModel(server, sleep: SleepRecorder(.hang))
        model.start()
        await eventually { model.timeline.events.count == 2 }
        XCTAssertTrue(model.timeline.hasOlder)
        await model.loadOlder()
        XCTAssertEqual(model.timeline.events.map(\.id), [1, 3, 10, 11, 12])
        XCTAssertFalse(model.timeline.hasOlder, "reached the server's oldest")
        await model.loadOlder()
        XCTAssertEqual(server.requests(to: "/api/history").count, 2, "no request past the oldest")
    }

    func testEmptyOlderPageStopsPaging() {
        var timeline = Timeline()
        timeline.mergePage(HistoryPage(events: [ChatEvent(id: 20, kind: .outgoing)], oldest: 1, watermark: 20), requestedBefore: nil)
        XCTAssertTrue(timeline.hasOlder)
        timeline.mergePage(HistoryPage(events: [], oldest: 1, watermark: 20), requestedBefore: 20)
        XCTAssertFalse(timeline.hasOlder)
    }

    func testTimelineKeepsIdOrderWhateverTheArrivalOrder() {
        var timeline = Timeline()
        timeline.merge([ChatEvent(id: 5, kind: .outgoing), ChatEvent(id: 9, kind: .outgoing)])
        timeline.merge([ChatEvent(id: 7, kind: .outgoing), ChatEvent(id: 5, kind: .outgoing), ChatEvent(id: 1, kind: .outgoing)])
        XCTAssertEqual(timeline.events.map(\.id), [1, 5, 7, 9])
        XCTAssertEqual(timeline.lastEventId, 9)
        XCTAssertEqual(timeline.merge([ChatEvent(id: 9, kind: .outgoing)]), [])
        timeline.reset()
        XCTAssertNil(timeline.lastEventId)
        XCTAssertFalse(timeline.contains(5))
    }

    func testMessageLengthLimitIsTenThousandCodePoints() async {
        XCTAssertEqual(ChatModel.maxMessageLength, 10000)
        XCTAssertEqual(ChatModel.check(String(repeating: "字", count: 10000)), .ok(String(repeating: "字", count: 10000)))
        XCTAssertEqual(ChatModel.check(String(repeating: "字", count: 10001)), .tooLong)
        // Counted in code points: an emoji outside the BMP is one, though it is two UTF-16 units.
        let emoji = String(repeating: "😀", count: 10000)
        XCTAssertEqual(emoji.utf16.count, 20000)
        XCTAssertEqual(ChatModel.check(emoji), .ok(emoji))
        XCTAssertEqual(ChatModel.check(emoji + "😀"), .tooLong)
        // A flag is one character on screen but two code points.
        XCTAssertEqual(ChatModel.check(String(repeating: "🇨🇳", count: 5000)), .ok(String(repeating: "🇨🇳", count: 5000)))
        XCTAssertEqual(ChatModel.check(String(repeating: "🇨🇳", count: 5000) + "a"), .tooLong)
        // Whitespace around the text is trimmed before counting, and is not sent.
        XCTAssertEqual(ChatModel.check("  " + String(repeating: "a", count: 10000) + "\n"), .ok(String(repeating: "a", count: 10000)))
        XCTAssertEqual(ChatModel.check(" \n\t"), .empty)

        // Too long is not sent at all: nothing queued, no request.
        let server = StubServer()
        let model = ChatModel(client: server.client(key: Fixture.key(), deviceId: "dev-1"),
                              queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep)
        XCTAssertFalse(model.send(String(repeating: "字", count: 10001)))
        XCTAssertEqual(model.queue.items, [])
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(server.requests(to: "/api/messages").count, 0)
    }
}
