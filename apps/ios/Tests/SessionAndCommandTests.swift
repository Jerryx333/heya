import XCTest
@testable import Heya

/// Session changes (the `session` frame and the rules), commands as muted lines, and unknown data.
@MainActor
final class SessionAndCommandTests: XCTestCase {
    private var models: [ChatModel] = []

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
    }

    private func makeModel(history: [String] = []) -> (ChatModel, StubServer) {
        let watermark = history.map { decodeEvent($0).id }.max() ?? 0
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON(history.reversed(), oldest: 1, watermark: watermark))
            case "/api/messages":
                let clientId = request.json?["clientId"] as? String ?? ""
                return .json("{\"requestId\":\"app:\(clientId)\"}")
            case "/api/pending": return .json(#"{"items":[]}"#)
            default: return .silent()
            }
        }
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep,
                              now: { Date(timeIntervalSince1970: 1_792_690_000) })
        models.append(model)
        return (model, server)
    }

    private func frame(_ event: String, _ data: String, id: String? = nil) -> SSEItem {
        .frame(SSEFrame(event: event, data: data, id: id))
    }

    private func ids(_ rows: [ChatRow]) -> [String] { rows.filter { !$0.isDay }.map(\.id) }

    private func rule(_ rows: [ChatRow], _ id: String) -> (text: String, busy: Bool)? {
        for row in rows {
            if case let .divider(rowId, text, busy) = row, rowId == id { return (text, busy) }
        }
        return nil
    }

    // MARK: Session

    func testSessionFrames() {
        XCTAssertEqual(SessionFrame.parse(#"{"state":"rotating","reason":"context"}"#), .rotating(reason: "context"))
        XCTAssertEqual(SessionFrame.parse(#"{"state":"rotating"}"#), .rotating(reason: nil))
        XCTAssertEqual(SessionFrame.parse(#"{"state":"rotating","reason":5}"#), .rotating(reason: nil))
        XCTAssertEqual(SessionFrame.parse(#"{"state":"ready"}"#), .ready)
        XCTAssertNil(SessionFrame.parse(#"{"state":"melting"}"#))
        XCTAssertNil(SessionFrame.parse("{}"))
        XCTAssertNil(SessionFrame.parse("[]"))
    }

    func testRuleWordingByReason() {
        XCTAssertEqual(EventDisplay.sessionText("new"), "Heya 重新开始了（之前在做的事已经记下）")
        XCTAssertEqual(EventDisplay.sessionText("context"), "聊得太长，Heya 换了个新会话（之前的事已经记下）")
        XCTAssertEqual(EventDisplay.sessionText("idle"), "Heya 换了个新会话（昨天聊的已经记下）")
        XCTAssertEqual(EventDisplay.sessionText(nil), "Heya 开了个新会话", "the first session, or one after a crash")
        XCTAssertEqual(EventDisplay.sessionText("asteroid"), "Heya 换了个新会话")
        let rows = ChatRow.build(timeline: timeline([sessionJSON(5, reason: "idle")]), queue: [], delivered: [])
        XCTAssertEqual(rule(rows, "event-5")?.text, "Heya 换了个新会话（昨天聊的已经记下）")
        XCTAssertEqual(rule(rows, "event-5")?.busy, false)
    }

    func testRulesSitInEventOrder() {
        // The server writes the rule the moment the old session ends, after the message that set the switch off and
        // those sent meanwhile; the rows keep that order.
        let events = [eventJSON(1, text: "上一轮的回复"), inEventJSON(2, text: "早"), inEventJSON(3, text: "还有一件事"),
                      sessionJSON(4, reason: "idle"), eventJSON(5, text: "新会话的回复")]
        XCTAssertEqual(ids(ChatRow.build(timeline: timeline(events), queue: [], delivered: [])),
                       ["event-1", "event-2", "event-3", "event-4", "event-5"])

        let restart = [eventJSON(1), inEventJSON(2, text: "/new", handled: "command"), inEventJSON(3, text: "换好了告诉我"),
                       sessionJSON(4, reason: "new"), eventJSON(5)]
        XCTAssertEqual(ids(ChatRow.build(timeline: timeline(restart), queue: [], delivered: [])),
                       ["event-1", "event-2", "event-3", "event-4", "event-5"])

        // While switching, the busy rule stands where the session event will appear: after what has arrived, before
        // what is still being sent.
        let rotation = RotationMark(reason: "new", afterEventId: 2, since: .distantPast)
        let queued = OutgoingMessage(clientId: "c-9", text: "还在路上", createdAt: Date(), failure: nil)
        XCTAssertEqual(ids(ChatRow.build(timeline: timeline(Array(restart.prefix(3))), queue: [queued], delivered: [], rotation: rotation)),
                       ["event-1", "event-2", "event-3", "rotating", "out-c-9"])
    }

    func testARuleKeepsItsOwnDay() {
        let dayOne: Int64 = 1_792_600_000_000
        let dayTwo: Int64 = dayOne + 86_400_000
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let events = [jsonText(["id": 1, "kind": "out", "outlet": "app", "type": "reply", "text": "晚安", "createdAt": dayOne] as [String: Any]),
                      sessionJSON(2, reason: "idle", createdAt: dayTwo), inEventJSON(3, text: "早", createdAt: dayTwo + 20_000)]
        let rows = ChatRow.build(timeline: timeline(events), queue: [], delivered: [], calendar: calendar,
                                 now: Date(timeIntervalSince1970: Double(dayTwo) / 1000))
        XCTAssertEqual(rows.map(\.id), ["day-2026-10-22", "event-1", "day-2026-10-23", "event-2", "event-3"])
    }

    func testRotationShowsBusyRuleHeldMessagesAndClears() async throws {
        let (model, _) = makeModel(history: [eventJSON(1, text: "回复"), inEventJSON(2, text: "触发换会话的消息")])
        model.start()
        await eventually { model.timeline.lastEventId == 2 }
        model.handle(frame("session", #"{"state":"rotating","reason":"context"}"#))
        XCTAssertEqual(model.rotation?.reason, "context")
        XCTAssertEqual(model.rotation?.afterEventId, 2)
        // The busy rule stands at the end, where the session event will come.
        XCTAssertEqual(ids(model.rows), ["event-1", "event-2", "rotating"])
        XCTAssertEqual(rule(model.rows, "rotating")?.text, "Heya 正在换新会话…")
        XCTAssertEqual(rule(model.rows, "rotating")?.busy, true)
        guard case let .event(_, trigger)? = model.rows.first(where: { $0.id == "event-2" }) else { return XCTFail() }
        XCTAssertNil(trigger.status, "sent before the switch began")

        // Sent meanwhile: marked as waiting for the new session, before and after its echo.
        XCTAssertTrue(model.send("换会话期间发的"))
        let clientId = try XCTUnwrap(model.queue.items.first?.clientId)
        await eventually { model.queue.items.isEmpty }
        guard case let .outgoing(_, status)? = model.rows.first(where: { $0.id == "out-" + clientId }) else { return XCTFail() }
        XCTAssertEqual(status, .held)
        model.handle(frame("event", inEventJSON(3, text: "换会话期间发的", clientId: clientId), id: "3"))
        guard case let .event(_, echoed)? = model.rows.first(where: { $0.id == "event-3" }) else { return XCTFail() }
        XCTAssertEqual(echoed.status, "等 Heya 换好再处理")
        // A reconnect repeats the snapshot; it is still the same switch.
        model.handle(frame("session", #"{"state":"rotating","reason":"context"}"#))
        XCTAssertEqual(model.rotation?.afterEventId, 2)

        // Done: the session event comes with the ready frame and takes the busy rule's place.
        model.handle(frame("event", sessionJSON(4, reason: "context"), id: "4"))
        XCTAssertEqual(ids(model.rows), ["event-1", "event-2", "event-3", "event-4"], "no busy rule once its event is here")
        model.handle(frame("session", #"{"state":"ready"}"#))
        XCTAssertNil(model.rotation)
        XCTAssertEqual(ids(model.rows), ["event-1", "event-2", "event-3", "event-4"])
        XCTAssertEqual(rule(model.rows, "event-4")?.text, "聊得太长，Heya 换了个新会话（之前的事已经记下）")
        guard case let .event(_, after)? = model.rows.first(where: { $0.id == "event-3" }) else { return XCTFail() }
        XCTAssertNil(after.status)

        // Unknown session states change nothing.
        model.handle(frame("session", #"{"state":"melting"}"#))
        XCTAssertNil(model.rotation)
    }

    func testRestartSendsNewAsACommand() async throws {
        let (model, server) = makeModel()
        model.start()
        model.restartSession()
        guard case let .command(_, line)? = model.rows.last else { return XCTFail("rows: \(model.rows)") }
        XCTAssertEqual(line.text, "/new")
        XCTAssertEqual(line.status, .sending)
        await eventually { server.requests(to: "/api/messages").count == 1 }
        XCTAssertEqual(server.requests(to: "/api/messages").first?.json?["text"] as? String, "/new")
    }

    // MARK: Commands

    func testHandledCommandsAreMutedLines() {
        let events = [inEventJSON(1, text: "/status", handled: "command"),
                      inEventJSON(2, text: "/stop", via: "discord", outlet: "discord-dm", handled: "command"),
                      inEventJSON(3, text: "允许", via: "discord", outlet: "discord-dm", handled: "approval"),
                      inEventJSON(4, text: "随便", handled: "something-new")]
        let rows = ChatRow.build(timeline: timeline(events), queue: [], delivered: [])
        guard case let .command(id, own)? = rows.first(where: { $0.id == "event-1" }),
              case let .command(_, discord)? = rows.first(where: { $0.id == "event-2" }) else {
            return XCTFail("rows: \(rows)")
        }
        XCTAssertEqual(id, "event-1")
        XCTAssertEqual(own, CommandLine(text: "/status", tags: [], date: decodeEvent(events[0]).date, status: .sent, clientId: nil))
        XCTAssertEqual(discord.tags, ["Discord 私聊"])
        // Answers typed in Discord, and kinds of handling this app does not know, stay the owner's bubbles.
        for id in ["event-3", "event-4"] {
            guard case let .event(_, display)? = rows.first(where: { $0.id == id }) else { return XCTFail(id) }
            XCTAssertEqual(display.side, .owner)
        }
    }

    func testTypedCommandsAreRecognisedLikeTheServerDoes() {
        for text in ["/new", "/status", "/tasks", "/stop", "/stop 12", "/stop #12", "/STOP", "/model opus", "/effort high", "/effort"] {
            XCTAssertTrue(ChatModel.isCommand(text), text)
        }
        for text in ["/stopx", "/stop 0", "/new now", "hi /new", "/model a b", "/", "/help"] {
            XCTAssertFalse(ChatModel.isCommand(text), text)
        }
    }

    func testAQueuedCommandIsAMutedLineAndAFailedOneCanBeDeleted() {
        let queue = SendQueue(store: MemoryOutboxStore())
        let sending = queue.enqueue("/status", command: true)
        let plain = queue.enqueue("/statusx")
        let rows = ChatRow.build(timeline: Timeline(), queue: queue.items, delivered: [])
        guard case let .command(id, line)? = rows.first(where: { $0.id == "out-" + sending.clientId }) else { return XCTFail() }
        XCTAssertEqual(id, "out-" + sending.clientId)
        XCTAssertEqual(line.status, .sending)
        XCTAssertEqual(line.clientId, sending.clientId)
        guard case .outgoing? = rows.first(where: { $0.id == "out-" + plain.clientId }) else { return XCTFail() }
    }

    func testOutboxesFromBeforePhaseTwoStillLoad() throws {
        let old = #"[{"clientId":"c1","text":"hi","createdAt":700000000}]"#
        let items = try JSONDecoder().decode([OutgoingMessage].self, from: Data(old.utf8))
        XCTAssertEqual(items.first?.isCommand, false)
        XCTAssertNil(items.first?.quote)
        let round = try JSONDecoder().decode([OutgoingMessage].self, from: JSONEncoder().encode([
            OutgoingMessage(clientId: "c2", text: "Q\nA", createdAt: Date(timeIntervalSince1970: 1), quote: MessageQuote(id: "q", index: 1),
                            quoted: "Q", command: nil),
        ]))
        XCTAssertEqual(round.first?.quote, MessageQuote(id: "q", index: 1))
        XCTAssertEqual(round.first?.quoted, "Q")
    }

    func testAPlainMessageBodyIsUnchanged() throws {
        let body = try APIClient.encode(MessageRequest(clientId: "c", text: "hi"))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: body) as? NSDictionary, ["clientId": "c", "text": "hi"] as NSDictionary,
                       "no quote key at all")
        let quoted = try APIClient.encode(MessageRequest(clientId: "c", text: "Q\nA", quote: MessageQuote(id: "q1", index: 0)))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: quoted) as? NSDictionary,
                       ["clientId": "c", "text": "Q\nA", "quote": ["target": "question", "id": "q1", "index": 0]] as NSDictionary)
        let handed = try APIClient.encode(MessageRequest(clientId: "c", text: "heya task list", handoff: MessageHandoff(task: 7, ref: "report:r1")))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: handed) as? NSDictionary,
                       ["clientId": "c", "text": "heya task list", "handoff": ["task": 7, "ref": "report:r1"]] as NSDictionary)
    }
}
