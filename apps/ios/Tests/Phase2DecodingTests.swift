import XCTest
@testable import Heya

/// Phase 2 fields on events, and data this app does not expect: nothing may crash or break a page.
final class Phase2DecodingTests: XCTestCase {
    private func decode(_ json: String) throws -> ChatEvent {
        try JSONDecoder().decode(ChatEvent.self, from: Data(json.utf8))
    }

    func testWaitReasonFallsBackWithoutDroppingTasks() throws {
        let invalid = ["", #","waitReason":null"#, #","waitReason":[]"#,
                       #","waitReason":{}"#, #","waitReason":{"kind":"future"}"#,
                       #","waitReason":{"kind":"auth"}"#, #","waitReason":{"kind":"auth","machineName":" "}"#,
                       #","waitReason":{"kind":"question","stale":"yes"}"#]
        for reason in invalid {
            let json = """
            {"tasks":[{"id":1,"column":"you","columnReason":"stuck"\(reason)},
                      {"id":2,"waitReason":{"kind":"auth","machineName":"B","stale":true}}]}
            """
            let tasks = try JSONDecoder().decode(TaskList.self, from: Data(json.utf8)).tasks
            XCTAssertEqual(tasks.map(\.id), [1, 2])
            XCTAssertNil(tasks.first?.waitReason)
            XCTAssertEqual(tasks.first?.youWord, "卡住")
            XCTAssertEqual(tasks.last?.waitWord, "要去 B 登录 · 状态可能过时")
        }
    }

    func testDecisionEvent() throws {
        let event = try decode(#"{"id":130,"kind":"decision","outlet":"discord-dm","createdAt":1792690000000,"target":"question","targetId":"abc","status":"answered","via":"app","text":"✅ 已回答：删掉","index":1,"answer":"删掉"}"#)
        XCTAssertEqual(event.kind, .decision)
        XCTAssertEqual(event.decision, Decision(target: .question, targetId: "abc", status: "answered", index: 1, answer: "删掉"))
        XCTAssertEqual(event.via, "app")
        XCTAssertNil(EventDisplay.of(event), "a decision is not a row of its own")

        let bare = try decode(#"{"id":131,"kind":"decision","targetId":"x"}"#)
        XCTAssertEqual(bare.decision, Decision(target: .unknown(""), targetId: "x", status: "", index: nil, answer: nil))
        XCTAssertNil(try decode(#"{"id":132,"kind":"decision","target":"approval","status":"approved"}"#).decision, "no target ID")
        XCTAssertNil(try decode(#"{"id":133,"kind":"decision","target":"approval","targetId":7,"index":"0"}"#).decision)
        XCTAssertNil(try decode(#"{"id":134,"kind":"out","targetId":"x","status":"approved"}"#).decision, "only on decision events")
    }

    func testCardPayloads() throws {
        let approval = try decode(#"{"id":120,"kind":"out","outlet":"app","type":"approval","text":"…","approval":{"id":"a","tool":"Bash","preview":"rm -rf x","expiresAt":1792690600000,"task":13,"extra":true}}"#)
        XCTAssertEqual(approval.approval, ApprovalInfo(id: "a", tool: "Bash", preview: "rm -rf x", expiresAt: 1_792_690_600_000, task: 13))

        let question = try decode(#"{"id":121,"kind":"out","type":"question","question":{"id":"q","index":2,"kind":"ask","item":{"question":"选哪个？","header":"方式","options":[{"label":"甲","description":"说明"},{"label":"乙"},"丙",7],"multiSelect":true},"expiresAt":1}}"#)
        XCTAssertEqual(question.question?.id, "q")
        XCTAssertEqual(question.question?.index, 2)
        XCTAssertEqual(question.question?.kind, .ask)
        XCTAssertEqual(question.question?.item.options, [QuestionOption(label: "甲", description: "说明"), QuestionOption(label: "乙")],
                       "options that are not objects are skipped")
        XCTAssertEqual(question.question?.item.multiSelect, true)

        let plan = try decode(###"{"id":122,"kind":"out","type":"question","question":{"id":"p","index":0,"kind":"plan","item":{"question":"## 计划","options":[]}}}"###)
        XCTAssertEqual(plan.question?.kind, .plan)
        XCTAssertEqual(plan.question?.item, QuestionItem(question: "## 计划"))
    }

    func testOddPayloadsFallBackToText() throws {
        // No id: not a card, the text shows instead.
        let noId = try decode(#"{"id":120,"kind":"out","type":"approval","text":"rm?","approval":{"tool":"Bash"}}"#)
        XCTAssertNil(noId.approval)
        XCTAssertEqual(EventDisplay.of(noId)?.note, "审批")
        XCTAssertNil(ChatRow.card(for: noId, book: CardBook(timeline: Timeline()), context: CardContext()))

        // Wrong types inside count as missing; the card still works.
        let odd = try decode(#"{"id":121,"kind":"out","type":"question","question":{"id":"q","index":"two","kind":5,"item":"?","expiresAt":"never"}}"#)
        XCTAssertEqual(odd.question, QuestionInfo(id: "q", index: 0, kind: .ask, item: QuestionItem(question: "")))

        // A kind of question from a later version: a card that only shows the question.
        let later = try decode(#"{"id":122,"kind":"out","type":"question","question":{"id":"q","kind":"poll","item":{"question":"?"}}}"#)
        XCTAssertEqual(later.question?.kind, .unknown("poll"))
        XCTAssertNotNil(ChatRow.card(for: later, book: CardBook(timeline: Timeline()), context: CardContext()))

        // A payload on the wrong type of event is ignored for cards.
        let reply = try decode(#"{"id":123,"kind":"out","type":"reply","text":"hi","approval":{"id":"a"}}"#)
        XCTAssertNil(ChatRow.card(for: reply, book: CardBook(timeline: Timeline()), context: CardContext()))
        XCTAssertEqual(EventDisplay.of(reply)?.text, "hi")
    }

    func testNewFieldsOnInAndSessionEvents() throws {
        let command = try decode(#"{"id":1,"kind":"in","outlet":"app","text":"/new","via":"app","clientId":"c","handled":"command"}"#)
        XCTAssertEqual(command.handled, "command")
        let late = try decode(#"{"id":2,"kind":"in","outlet":"app","text":"Q\nA","quote":{"target":"question","id":"q","index":0}}"#)
        XCTAssertEqual(late.quote, MessageQuote(id: "q", index: 0))
        XCTAssertNil(try decode(#"{"id":3,"kind":"in","quote":{"target":"question"}}"#).quote)
        let session = try decode(#"{"id":4,"kind":"session","text":"","reason":"context"}"#)
        XCTAssertEqual(session.reason, "context")
        XCTAssertNil(try decode(#"{"id":5,"kind":"session","reason":["new"]}"#).reason)
    }

    func testNumbersOutOfRangeDoNotCrash() throws {
        XCTAssertNil(try decode(#"{"id":1,"kind":"in","createdAt":1e300}"#).createdAt)
        XCTAssertNil(try decode(#"{"id":1,"kind":"in","createdAt":-1e300}"#).createdAt)
        let approval = try decode(#"{"id":2,"kind":"out","type":"approval","approval":{"id":"a","expiresAt":1e300,"task":1e300}}"#)
        XCTAssertEqual(approval.approval, ApprovalInfo(id: "a"))
        XCTAssertNil(try JSONDecoder().decode(StreamHello.self, from: Data(#"{"watermark":1,"oldest":0,"serverTime":1e300}"#.utf8)).serverTime)
        XCTAssertEqual(try decode(#"{"id":3,"kind":"decision","targetId":"x","index":1e300}"#).decision?.index, nil)
    }

    func testAHistoryPageWithEveryKindOfOddity() throws {
        let page = historyJSON([
            decisionJSON(9, target: "approval", targetId: "a", status: "approved"),
            #"{"id":8,"kind":"out","type":"approval","approval":"yes"}"#,
            #"{"id":7,"kind":"out","type":"question","question":null}"#,
            #"{"id":6,"kind":"wormhole","text":"?"}"#,
            #"{"id":5,"kind":"in","handled":3}"#,
            approvalEventJSON(4, approvalId: "a"),
        ], oldest: 1, watermark: 9)
        let parsed = try JSONDecoder().decode(HistoryPage.self, from: Data(page.utf8))
        XCTAssertEqual(parsed.events.map(\.id), [9, 8, 7, 6, 5, 4])
        var timeline = Timeline()
        timeline.mergePage(parsed, requestedBefore: nil)
        let rows = ChatRow.build(timeline: timeline, queue: [], delivered: [])
        XCTAssertEqual(rows.filter { !$0.isDay }.map(\.id), ["event-4", "event-5", "event-7", "event-8"])
        guard case let .card(card)? = rows.first(where: { $0.id == "event-4" }) else { return XCTFail() }
        XCTAssertEqual(card.state.phase, .decided(CardOutcome(status: "approved", text: "已批准", positive: true)))
    }
}
