import XCTest
@testable import Heya

final class FenceOutboxTests: XCTestCase {
    private var suite: UserDefaults!

    override func setUp() {
        suite = UserDefaults(suiteName: "FenceOutboxTests-\(UUID().uuidString)")
        FenceOutbox.defaults = suite
    }
    override func tearDown() { FenceOutbox.defaults = .standard }

    func testCrossingsGoOutInOrderAndOnlyTheSentAreForgotten() async throws {
        var calls = 0
        let server = StubServer { request in
            calls += 1
            // The second crossing fails once: it and what follows stay for next time.
            return calls == 2 ? .error(503, "busy") : .json("{}")
        }
        FenceOutbox.add(FenceCrossing(kind: "home", event: "exit", at: 1))
        FenceOutbox.add(FenceCrossing(kind: "office", event: "enter", at: 2))
        FenceOutbox.add(FenceCrossing(kind: "office", event: "exit", at: 3))
        await FenceOutbox.flush(using: server.client())?.value
        XCTAssertEqual(FenceOutbox.pending.map(\.at), [2, 3])
        let first = try XCTUnwrap(server.requests.first)
        XCTAssertEqual(first.target, "/api/presence")
        XCTAssertEqual(first.json?["kind"] as? String, "home")
        XCTAssertEqual(first.json?["event"] as? String, "exit")
        XCTAssertNil(first.json?["lat"], "never a coordinate")

        await FenceOutbox.flush(using: server.client())?.value
        XCTAssertEqual(FenceOutbox.pending, [])
        XCTAssertNil(FenceOutbox.flush(using: server.client()), "nothing left, nothing sent")
    }

    func testASecondCallerWaitsOnTheRoundUnderWay() async {
        let server = StubServer { _ in .json("{}") }
        FenceOutbox.add(FenceCrossing(kind: "home", event: "enter", at: 1))
        let client = server.client()
        let first = FenceOutbox.flush(using: client), second = FenceOutbox.flush(using: client)
        XCTAssertNotNil(second, "not nil while a round runs: the caller can wait for it")
        await first?.value
        await second?.value
        XCTAssertEqual(FenceOutbox.pending, [])
        XCTAssertEqual(server.requests.count, 1)
    }

    func testARefusedCrossingIsDroppedAndAtMostTwentyAreKept() async {
        let server = StubServer { _ in .error(400, "invalid") }
        for at in 1...25 { FenceOutbox.add(FenceCrossing(kind: "home", event: "enter", at: Int64(at))) }
        XCTAssertEqual(FenceOutbox.pending.map(\.at), Array(6...25).map(Int64.init))
        await FenceOutbox.flush(using: server.client())?.value
        XCTAssertEqual(FenceOutbox.pending, [])
    }
}
