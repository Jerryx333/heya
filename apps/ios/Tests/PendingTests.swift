import XCTest
@testable import Heya

/// "N 件事等你回": the count (frames win over the fetched list) and the list that keeps answered cards.
@MainActor
final class PendingTests: XCTestCase {
    private var models: [ChatModel] = []
    private let a1 = hexId(1)
    private let q1 = hexId(2)
    private let q2 = hexId(3)

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
    }

    private func makeModel(_ server: StubServer) -> ChatModel {
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep,
                              now: { Date(timeIntervalSince1970: 1_792_690_000) })
        models.append(model)
        return model
    }

    private func frame(_ event: String, _ data: String) -> SSEItem {
        .frame(SSEFrame(event: event, data: data, id: nil))
    }

    // Static and nonisolated: the stub server calls them from URLSession's threads.
    private nonisolated static func approvalItem(_ id: String, eventId: Int64) -> [String: Any] {
        ["target": "approval", "id": id, "outlet": "discord-dm", "createdAt": 1_792_690_000_000, "expiresAt": 1_792_690_600_000,
         "eventId": eventId, "approval": ["id": id, "tool": "Bash", "preview": "git push", "expiresAt": 1_792_690_600_000]]
    }

    private nonisolated static func questionItem(_ id: String, index: Int, eventId: Int64, answered: Bool) -> [String: Any] {
        ["target": "question", "id": id, "index": index, "outlet": "app", "createdAt": 1_792_690_000_000, "eventId": eventId,
         "answered": answered,
         "question": ["id": id, "index": index, "kind": "ask",
                      "item": ["question": "第 \(index + 1) 题", "header": "", "options": [["label": "是"], ["label": "否"]],
                               "multiSelect": false]]]
    }

    private nonisolated static func list(_ items: [[String: Any]]) -> StubResponse { .json(jsonText(["items": items])) }

    /// A server whose stream says hello once (which fetches the list) and then stays quiet.
    private func makeServer(pending: @escaping (Int) -> StubResponse, other: @escaping (RecordedRequest) -> StubResponse = { _ in .error(404, "not-found") })
        -> StubServer {
        let fetches = Counter()
        let streams = Counter()
        return StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events":
                return streams.next() == 1 ? .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0,\"serverTime\":1792690000000}\n\n"]) : .silent()
            case "/api/pending": return pending(fetches.next())
            default: return other(request)
            }
        }
    }

    func testCountComesFromTheListUntilAFrameSaysOtherwise() async {
        let server = makeServer(pending: { [a1, q1] _ in
            Self.list([Self.approvalItem(a1, eventId: 10), Self.questionItem(q1, index: 0, eventId: 11, answered: true),
                       Self.questionItem(q1, index: 1, eventId: 12, answered: false)])
        })
        let model = makeModel(server)
        XCTAssertEqual(model.pendingCount, 0)
        model.start()
        await eventually { model.pendingItems.count == 3 }
        XCTAssertEqual(model.pendingCount, 2, "the answered sub-question does not count")
        XCTAssertEqual(server.requests(to: "/api/pending").count, 1)

        // The frame is what counts; a different number fetches the list again.
        model.handle(frame("pending", #"{"count":5}"#))
        XCTAssertEqual(model.pendingCount, 5)
        await eventually { server.requests(to: "/api/pending").count == 2 }
        // The same number, or one that matches the list, does not.
        model.handle(frame("pending", #"{"count":5}"#))
        model.handle(frame("pending", #"{"count":2}"#))
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(server.requests(to: "/api/pending").count, 2)
        XCTAssertEqual(model.pendingCount, 2)
        model.handle(frame("pending", #"{"count":0}"#))
        XCTAssertEqual(model.pendingCount, 0)
        await eventually { server.requests(to: "/api/pending").count == 3 }

        // A reconnect drops the old frame until the new snapshot comes, and fetches the list again.
        model.handle(frame("hello", #"{"watermark":0,"oldest":0}"#))
        XCTAssertNil(model.pendingFrameCount)
        XCTAssertEqual(model.pendingCount, 2)
        await eventually { server.requests(to: "/api/pending").count == 4 }
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(server.requests(to: "/api/pending").count, 4, "one fetch per reason")
    }

    func testPendingFrameIsReadLeniently() {
        XCTAssertEqual(PendingFrame.count(#"{"count":3}"#), 3)
        XCTAssertEqual(PendingFrame.count(#"{"count":3.0}"#), 3)
        XCTAssertEqual(PendingFrame.count(#"{"count":-2}"#), 0)
        XCTAssertNil(PendingFrame.count(#"{"count":"3"}"#))
        XCTAssertNil(PendingFrame.count(#"{"count":1.5}"#))
        XCTAssertNil(PendingFrame.count("{}"))
        XCTAssertNil(PendingFrame.count("not json"))
        XCTAssertNil(PendingFrame.count(#"{"count":1e300}"#))
    }

    func testTheListKeepsAnsweredCardsAndAddsNewOnes() async throws {
        let server = makeServer(pending: { [a1, q1, q2] n in
            switch n {
            case 1: return Self.list([Self.approvalItem(a1, eventId: 10), Self.questionItem(q1, index: 0, eventId: 11, answered: false)])
            case 2: return Self.list([Self.approvalItem(a1, eventId: 10), Self.questionItem(q1, index: 0, eventId: 11, answered: false)])
            default:
                // a1 is settled; heya asked something new.
                return Self.list([Self.questionItem(q1, index: 0, eventId: 11, answered: false),
                                  Self.questionItem(q2, index: 0, eventId: 14, answered: false)])
            }
        }, other: { request in
            request.target.hasPrefix("/api/approvals/") ? .json(#"{"status":"approved"}"#) : .json(#"{"status":"answered"}"#)
        })
        let model = makeModel(server)
        model.start()
        await eventually { model.pendingItems.count == 2 }

        model.openInbox()
        XCTAssertEqual(model.inbox?.loading, true)
        XCTAssertEqual(model.inboxCards.map(\.key), [.approval(a1), .question(q1, 0)], "shown at once from what is known")
        await eventually { model.inbox?.loading == false }

        let approval = try XCTUnwrap(model.inboxCards.first)
        XCTAssertEqual(approval.eventId, 10)
        XCTAssertEqual(approval.source, "Heya 请你批准")
        model.approve(approval, true)
        await eventually { model.inboxCards.first?.state.phase.isOpen == false }

        // The count changes and the list is fetched again: the approval stays, ticked; the new question is added.
        model.handle(frame("pending", #"{"count":2}"#))
        await eventually { model.inboxCards.count == 3 }
        let cards = model.inboxCards
        XCTAssertEqual(cards.map(\.key), [.approval(a1), .question(q1, 0), .question(q2, 0)])
        XCTAssertEqual(cards[0].state.phase, .decided(CardOutcome(status: "approved", text: "已批准", positive: true)))
        XCTAssertEqual(cards.filter { $0.state.phase.isOpen }.count, 2)

        // Answered in place, the same state shows in the list; all answered means the list can close.
        model.tapOption(cards[1], 0)
        model.tapOption(cards[2], 1)
        await eventually { model.inboxCards.allSatisfy { !$0.state.phase.isOpen && !$0.state.submitting } }
        XCTAssertEqual(server.requests(to: "/api/questions/" + q2).first?.json.map(jsonText), #"{"index":0,"selected":[1]}"#)

        model.closeInbox()
        XCTAssertNil(model.inbox)
        XCTAssertEqual(model.inboxCards, [])
    }

    func testAnItemSettledElsewhereShowsAsHandled() async {
        let server = makeServer(pending: { [a1] n in
            n == 1 ? Self.list([Self.approvalItem(a1, eventId: 10)]) : Self.list([])
        })
        let model = makeModel(server)
        model.start()
        await eventually { model.pendingItems.count == 1 }
        model.openInbox()
        await eventually { model.inbox?.loading == false && model.inboxCards.first?.state.phase.isOpen == false }
        XCTAssertEqual(model.inboxCards.first?.state.phase, .decided(CardOutcome(status: "handled", text: "已处理", positive: true)))
    }

    func testPendingItemsDecodeLeniently() throws {
        let json = jsonText(["items": [
            Self.approvalItem(a1, eventId: 10),
            Self.questionItem(q1, index: 1, eventId: 11, answered: true),
            ["target": "survey", "id": "x", "eventId": 12],
            ["target": "approval", "eventId": 13],
            ["target": "approval", "id": "no-payload"],
            ["target": "question", "id": q2, "index": 2, "question": ["id": q2, "index": 0, "kind": "ask", "item": ["question": "?"]]],
            "garbage",
        ] as [Any]])
        let list = try JSONDecoder().decode(PendingList.self, from: Data(json.utf8))
        XCTAssertEqual(list.items.map(\.id), [a1, q1, "x", "no-payload", q2], "an item without id is dropped")
        XCTAssertEqual(list.items.map { $0.card?.key }, [.approval(a1), .question(q1, 1), nil, nil, .question(q2, 2)],
                       "the item's index names the sub-question")
        XCTAssertEqual(list.items[1].answered, true)
        XCTAssertEqual(list.items[0].answered, false)
        XCTAssertEqual(list.items.waitingCount, 2, "unknown or empty items do not count")
        XCTAssertEqual(try JSONDecoder().decode(PendingList.self, from: Data("{}".utf8)).items, [])
    }

    func testAServerWithoutThePendingListIsFine() async {
        let server = makeServer(pending: { _ in .error(404, "not-found") })
        let model = makeModel(server)
        model.start()
        await eventually { server.requests(to: "/api/pending").count == 1 }
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(model.pendingCount, 0)
        XCTAssertEqual(model.pendingItems, [])
    }

    func testRevokedWhileFetchingTheListLeavesTheChat() async {
        let server = makeServer(pending: { _ in .error(403, "revoked") })
        let model = makeModel(server)
        var fatal: APIError?
        model.onFatal = { fatal = $0 }
        model.start()
        await eventually { fatal != nil }
        XCTAssertEqual(fatal?.isRevoked, true)
    }
}
