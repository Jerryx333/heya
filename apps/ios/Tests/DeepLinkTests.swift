import XCTest
@testable import Heya

/// `heya://approval/<id>` and `heya://question/<id>` from Bark reminders: which links count, and where they lead.
@MainActor
final class DeepLinkTests: XCTestCase {
    private var models: [ChatModel] = []
    private let a1 = hexId(1)
    private let q1 = hexId(2)

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
    }

    func testWhichLinksCount() {
        func parse(_ text: String) -> DeepLink? { URL(string: text).flatMap(DeepLink.parse) }
        XCTAssertEqual(parse("heya://approval/" + a1), .approval(a1))
        XCTAssertEqual(parse("heya://question/" + q1), .question(q1))
        XCTAssertEqual(parse("HEYA://Approval/" + a1), .approval(a1), "scheme and host in any case")
        XCTAssertEqual(parse("heya://question/" + q1 + "/"), .question(q1), "one trailing slash")
        for odd in ["heya://approval/", "heya://approval", "heya://task/13", "https://approval/" + a1, "heya://approval/a/b",
                    "heya://approval/" + a1 + "?x=1", "heya://approval/" + a1 + "#top", "heya://approval/%2E%2E", "heya://approval/a%20b",
                    "heya://user@approval/" + a1, "heya://approval:80/" + a1, "heya:approval/" + a1] {
            XCTAssertNil(parse(odd), odd)
        }
    }

    func testBarkPagesUseOnlyKnownRoutes() {
        XCTAssertEqual(DeepLink.page(URL(string: "heya://highlights")!), .highlights)
        XCTAssertEqual(DeepLink.page(URL(string: "heya://toolkit")!), .toolkit)
        XCTAssertEqual(DeepLink.page(URL(string: "heya://circle")!), .circle)
        XCTAssertEqual(WidgetLink.task(URL(string: "heya://task/217")!), 217)
        for odd in ["heya://toolkit/settings", "heya://circle?x=1", "https://highlights", "heya://home"] {
            XCTAssertNil(DeepLink.page(URL(string: odd)!), odd)
        }
    }

    private func makeModel(history: [String], pending: String, sleep: SleepRecorder? = nil) -> (ChatModel, StubServer) {
        let watermark = history.map { decodeEvent($0).id }.max() ?? 0
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON(history.reversed(), oldest: 1, watermark: watermark))
            case "/api/pending": return .json(pending)
            default: return .silent()
            }
        }
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()),
                              sleep: (sleep ?? SleepRecorder(.hang)).sleep)
        models.append(model)
        return (model, server)
    }

    private func pendingJSON(_ items: [[String: Any]]) -> String { jsonText(["items": items]) }

    func testALinkToAWaitingApprovalJumpsToItsCard() async {
        let (model, server) = makeModel(history: [eventJSON(1), approvalEventJSON(12, approvalId: a1)],
                                        pending: pendingJSON([["target": "approval", "id": a1, "outlet": "app", "eventId": 12,
                                                               "createdAt": 1_792_690_000_000]]))
        model.start()
        model.openInbox()
        // Opened at once after launch: the link waits for the newest page, then asks for the pending list.
        model.open(.approval(a1))
        XCTAssertNil(model.inbox, "the pending list closes")
        XCTAssertEqual(model.showChatTick, 1)
        await eventually { model.jumpRequest != nil }
        XCTAssertEqual(model.jumpRequest?.eventId, 12)
        XCTAssertEqual(model.jumpRequest?.rowId, "event-12")
        XCTAssertTrue(model.timeline.contains(12))
        XCTAssertFalse(server.requests(to: "/api/pending").isEmpty)

        // The same link again lights it again.
        let first = model.jumpRequest
        model.open(.approval(a1))
        await eventually { model.jumpRequest != first }
        XCTAssertEqual(model.jumpRequest?.eventId, 12)
    }

    /// A task entry heya added because of something the owner said: the chat comes up and goes to that message.
    func testShowMessageJumpsToTheOwnersMessage() async {
        let (model, _) = makeModel(history: [eventJSON(1), eventJSON(7, kind: "in", text: "按第二张图改", via: "app")],
                                   pending: pendingJSON([]), sleep: SleepRecorder(.immediate))
        model.start()
        await eventually { model.timeline.contains(7) }
        model.openInbox()
        model.showMessage(7)
        XCTAssertNil(model.inbox, "the pending list closes")
        XCTAssertEqual(model.showChatTick, 1)
        await eventually { model.jumpRequest != nil }
        XCTAssertEqual(model.jumpRequest?.rowId, "event-7")
        XCTAssertTrue(model.rows.contains { $0.id == "event-7" }, "the owner's message is a row the chat can go to")
    }

    func testAQuestionLinkGoesToItsFirstUnansweredPart() async {
        let item: (Int, Int64, Bool) -> [String: Any] = { index, eventId, answered in
            ["target": "question", "id": self.q1, "index": index, "outlet": "app", "eventId": eventId, "answered": answered]
        }
        let (model, _) = makeModel(history: [questionEventJSON(20, questionId: q1), questionEventJSON(21, questionId: q1, index: 1)],
                                   pending: pendingJSON([item(1, 21, false), item(0, 20, true)]))
        model.start()
        model.open(.question(q1))
        await eventually { model.jumpRequest != nil }
        XCTAssertEqual(model.jumpRequest?.eventId, 21)
    }

    func testALinkWaitsForACardTheStreamHasNotBroughtYet() async throws {
        // Woken by the reminder: the server already lists the card while the stream is still bringing the backlog.
        let (model, server) = makeModel(history: [eventJSON(1)],
                                        pending: pendingJSON([["target": "approval", "id": a1, "outlet": "app", "eventId": 12]]))
        model.start()
        model.open(.approval(a1))
        await eventually { !server.requests(to: "/api/pending").isEmpty }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(model.jumpRequest, "not before the card is there")
        model.handle(.frame(SSEFrame(event: "event", data: approvalEventJSON(12, approvalId: a1), id: "12")))
        await eventually { model.jumpRequest != nil }
        XCTAssertEqual(model.jumpRequest?.eventId, 12)
    }

    func testAJumpGivesUpWhenTheCardDoesNotCome() async throws {
        let sleeps = SleepRecorder(.immediate)
        let (model, server) = makeModel(history: [eventJSON(1)],
                                        pending: pendingJSON([["target": "approval", "id": a1, "outlet": "app", "eventId": 12]]),
                                        sleep: sleeps)
        model.start()
        model.open(.approval(a1))
        await eventually { !server.requests(to: "/api/pending").isEmpty }
        await eventually { sleeps.delays.contains(ChatModel.jumpWait) }
        try await Task.sleep(nanoseconds: 100_000_000)
        model.handle(.frame(SSEFrame(event: "event", data: approvalEventJSON(12, approvalId: a1), id: "12")))
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(model.jumpRequest, "too late: only the chat opened")
    }

    func testACardNoLongerWaitingOnlyOpensTheChat() async throws {
        let (model, server) = makeModel(history: [approvalEventJSON(12, approvalId: a1)],
                                        pending: pendingJSON([["target": "approval", "id": hexId(7), "outlet": "app", "eventId": 30]]))
        model.start()
        model.open(.approval(a1))
        XCTAssertEqual(model.showChatTick, 1)
        await eventually { !server.requests(to: "/api/pending").isEmpty }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(model.jumpRequest, "answered or expired meanwhile: just the chat")
        // A question link with the same ID does not match an approval.
        model.open(.question(hexId(7)))
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertNil(model.jumpRequest)
    }

}
