import XCTest
@testable import Heya

@MainActor
final class SendQueueTests: XCTestCase {
    private func inEvent(_ id: Int64, clientId: String) -> ChatEvent {
        ChatEvent(id: id, kind: .incoming, outlet: .app, text: "x", createdAt: 1_792_690_000_000, via: "app", clientId: clientId)
    }

    func testEnqueueUsesLowercaseUUIDAndPersists() {
        let store = MemoryOutboxStore()
        let queue = SendQueue(store: store)
        let message = queue.enqueue("你好")
        XCTAssertNotNil(message.clientId.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", options: .regularExpression),
                        message.clientId)
        XCTAssertEqual(store.items, [message])
        XCTAssertEqual(queue.items, [message])
    }

    func testAcceptedLeavesTheQueueAndWaitsForItsEvent() async {
        let store = MemoryOutboxStore()
        let queue = SendQueue(store: store)
        let message = queue.enqueue("hi", clientId: "c1")
        let outcome = await queue.drain(send: { _ in .accepted }, anchor: { 41 })
        XCTAssertEqual(outcome, .idle)
        XCTAssertEqual(queue.items, [])
        XCTAssertEqual(store.items, [], "dequeued on 200")
        XCTAssertEqual(queue.delivered, [DeliveredMessage(message: message, afterEventId: 41)])

        queue.acknowledge([inEvent(42, clientId: "c1")])
        XCTAssertEqual(queue.delivered, [], "the event replaces the local bubble")
    }

    func testRetryKeepsOrderAndClientId() async {
        let queue = SendQueue(store: MemoryOutboxStore())
        queue.enqueue("first", clientId: "c1")
        queue.enqueue("second", clientId: "c2")
        var attempts: [String] = []
        var answers: [SendResult] = [.retry(after: nil), .retry(after: nil), .retry(after: nil), .accepted, .accepted]

        var delays: [TimeInterval] = []
        for _ in 0..<4 {
            let outcome = await queue.drain(send: { message in
                attempts.append(message.clientId)
                return answers.removeFirst()
            }, anchor: { nil })
            if case let .retry(after) = outcome { delays.append(after) } else { break }
        }
        XCTAssertEqual(attempts, ["c1", "c1", "c1", "c1", "c2"], "the second waits until the first is accepted")
        XCTAssertEqual(delays, [1, 2, 4], "back-off 1, 2, 4…")
        XCTAssertEqual(queue.items, [])
        XCTAssertEqual(queue.failures, 0)
    }

    func testRetryAfterIsRespected() async {
        let queue = SendQueue(store: MemoryOutboxStore())
        queue.enqueue("x")
        let outcome = await queue.drain(send: { _ in .retry(after: 60) }, anchor: { nil })
        XCTAssertEqual(outcome, .retry(after: 60))
    }

    func testRejectedIsMarkedFailedAndDoesNotBlock() async {
        let store = MemoryOutboxStore()
        let queue = SendQueue(store: store)
        queue.enqueue("too long", clientId: "c1")
        queue.enqueue("fine", clientId: "c2")
        var attempts: [String] = []
        let outcome = await queue.drain(send: { message in
            attempts.append(message.clientId)
            return message.clientId == "c1" ? .rejected(reason: "内容太长") : .accepted
        }, anchor: { nil })
        XCTAssertEqual(outcome, .idle)
        XCTAssertEqual(attempts, ["c1", "c2"])
        XCTAssertEqual(queue.items.map(\.clientId), ["c1"])
        XCTAssertEqual(queue.items.first?.failure, "内容太长")
        XCTAssertEqual(store.items.first?.failure, "内容太长", "the failure survives a restart")

        // Failed messages are not retried.
        attempts = []
        _ = await queue.drain(send: { attempts.append($0.clientId); return .accepted }, anchor: { nil })
        XCTAssertEqual(attempts, [])

        queue.remove(clientId: "c1")
        XCTAssertEqual(queue.items, [])
        XCTAssertEqual(store.items, [])
    }

    func testClassifyingServerAnswers() {
        XCTAssertEqual(SendResult.classify(APIError.http(status: 503, code: "busy", retryAfter: nil)), .retry(after: nil))
        XCTAssertEqual(SendResult.classify(APIError.http(status: 503, code: "starting", retryAfter: 42)), .retry(after: 42))
        XCTAssertEqual(SendResult.classify(APIError.transport(.notConnectedToInternet)), .retry(after: nil))
        XCTAssertEqual(SendResult.classify(APIError.transport(.timedOut)), .retry(after: nil))
        XCTAssertEqual(SendResult.classify(APIError.http(status: 400, code: "invalid", retryAfter: nil)), .rejected(reason: "l10n:invalidContent"))
        XCTAssertEqual(SendResult.classify(APIError.http(status: 413, code: "too-large", retryAfter: nil)), .rejected(reason: "l10n:contentTooLong"))
        let revoked = APIError.http(status: 403, code: "revoked", retryAfter: nil)
        XCTAssertEqual(SendResult.classify(revoked), .stop(revoked))
    }

    func testEventForAQueuedMessageMeansItNeedNotBeSentAgain() async {
        let queue = SendQueue(store: MemoryOutboxStore())
        queue.enqueue("one", clientId: "c1")
        queue.enqueue("two", clientId: "c2")
        // The 200 was lost, but history or the stream shows the server has it.
        queue.acknowledge([inEvent(50, clientId: "c1")])
        XCTAssertEqual(queue.items.map(\.clientId), ["c2"])
        var attempts: [String] = []
        _ = await queue.drain(send: { attempts.append($0.clientId); return .accepted }, anchor: { 50 })
        XCTAssertEqual(attempts, ["c2"])
    }

    func testEventArrivingWhileInFlightWinsOverALostResponse() async {
        let queue = SendQueue(store: MemoryOutboxStore())
        queue.enqueue("one", clientId: "c1")
        let outcome = await queue.drain(send: { message in
            // The SSE echo lands before the HTTP response, which then fails.
            queue.acknowledge([self.inEvent(60, clientId: message.clientId)])
            return .retry(after: nil)
        }, anchor: { 60 })
        XCTAssertEqual(outcome, .idle)
        XCTAssertEqual(queue.items, [])
        XCTAssertEqual(queue.delivered, [], "already replaced by its event")
        XCTAssertEqual(queue.failures, 0)
    }

    func testRevokedStopsSending() async {
        let queue = SendQueue(store: MemoryOutboxStore())
        queue.enqueue("one", clientId: "c1")
        let revoked = APIError.http(status: 403, code: "revoked", retryAfter: nil)
        let outcome = await queue.drain(send: { _ in .stop(revoked) }, anchor: { nil })
        XCTAssertEqual(outcome, .stopped(revoked))
        XCTAssertEqual(queue.items.map(\.clientId), ["c1"])
    }

    func testFileStoreKeepsOrderAcrossRestarts() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FileOutboxStore(url: dir.appendingPathComponent("outbox.json"))
        let first = SendQueue(store: store)
        first.enqueue("一", clientId: "c1")
        first.enqueue("二", clientId: "c2")
        first.enqueue("三", clientId: "c3")
        first.remove(clientId: "c2")

        let second = SendQueue(store: FileOutboxStore(url: dir.appendingPathComponent("outbox.json")))
        XCTAssertEqual(second.items.map(\.clientId), ["c1", "c3"])
        XCTAssertEqual(second.items.map(\.text), ["一", "三"])

        second.clear()
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("outbox.json").path))
    }

    func testBackoffSchedule() {
        XCTAssertEqual((0..<8).map(Backoff.delay(attempt:)), [1, 2, 4, 8, 16, 30, 30, 30])
    }

    func testRowsShowQueuedFailedAndDeliveredMessages() async {
        var timeline = Timeline()
        timeline.merge([
            ChatEvent(id: 1, kind: .outgoing, outlet: .app, text: "a", createdAt: 1_792_690_000_000, type: .reply),
            ChatEvent(id: 2, kind: .outgoing, outlet: .app, text: "b", createdAt: 1_792_690_000_000, type: .reply),
        ])
        let queue = SendQueue(store: MemoryOutboxStore())
        let now = Date(timeIntervalSince1970: 1_792_690_000)
        queue.enqueue("delivered", now: now, clientId: "d")
        _ = await queue.drain(send: { _ in .accepted }, anchor: { 1 })
        queue.enqueue("failed", now: now, clientId: "f")
        _ = await queue.drain(send: { _ in .rejected(reason: "内容太长") }, anchor: { 2 })
        queue.enqueue("sending", now: now, clientId: "s")

        let rows = ChatRow.build(timeline: timeline, queue: queue.items, delivered: queue.delivered, now: now)
        XCTAssertEqual(rows.map(\.id), ["day-" + ChatRow.dayKey(now, calendar: .current), "event-1", "out-d", "event-2", "out-f", "out-s"])
        guard case let .outgoing(_, failedStatus) = rows[4], case let .outgoing(_, sendingStatus) = rows[5],
              case let .outgoing(_, deliveredStatus) = rows[2] else {
            return XCTFail("unexpected rows")
        }
        XCTAssertEqual(failedStatus, .failed)
        XCTAssertEqual(sendingStatus, .sending)
        XCTAssertEqual(deliveredStatus, .delivered)
    }
}
