import XCTest
@testable import Heya

/// The 要事 page (docs/app-api.md「要事页」): decoding, an older heya, the three parts, 「知道了」, cards answered
/// in place, refetching after live frames, and the full record without the copies of tasks' approvals.
@MainActor
final class HighlightsTests: XCTestCase {
    private var chats: [ChatModel] = []
    private let a1 = hexId(1)

    override func tearDown() async throws {
        for chat in chats { chat.stop() }
        chats = []
    }

    private func makeChat(_ server: StubServer, sleep: SleepRecorder? = nil) -> ChatModel {
        let chat = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: (sleep ?? SleepRecorder(.hang)).sleep,
                             now: { Date(timeIntervalSince1970: 1_792_690_000) })
        chats.append(chat)
        return chat
    }

    private var approval: [String: Any] { ["id": a1, "tool": "Bash", "preview": "rm -r build", "expiresAt": 1_792_699_000_000] }
    private var question: [String: Any] {
        ["id": "q1", "index": 0, "kind": "ask",
         "item": ["question": "周末停不停？", "header": "", "options": [["label": "停"], ["label": "不停"]], "multiSelect": false]]
    }

    private var body: String {
        jsonText(["pending": [
            "live": [["key": "claude-auth", "level": "error", "title": "Claude 登录失效", "fix": "在终端运行 claude login", "since": 1_792_689_000_000],
                     ["key": "broken"]],
            "alerts": [["eventId": 812, "createdAt": 1_792_689_500_000, "line": "heya 卡在一个界面弹窗上。", "text": "heya 卡在一个界面弹窗上。\n\n全文", "extra": true],
                       ["eventId": 811, "createdAt": 1_792_689_400_000, "line": "", "text": "第一行\n第二行"],
                       ["line": "没有 eventId 的丢掉"]],
            "cards": [["target": "approval", "id": a1, "eventId": 30, "createdAt": 1_792_689_600_000, "approval": approval],
                      ["target": "question", "id": "q1", "index": 0, "eventId": 31, "question": question],
                      ["target": "approval", "id": hexId(2), "task": 5, "approval": ["id": hexId(2), "tool": "Bash", "preview": "x", "task": 5]]]],
          "digests": [["eventId": 900, "createdAt": 1_792_660_000_000, "title": "GitHub 精选", "line": "今天 5 个", "text": "**GitHub 精选**\n\n今天 5 个"],
                      ["eventId": 901, "createdAt": 1_792_670_000_000, "line": "未收尾清单", "text": "未收尾清单"],
                      ["createdAt": 1_792_675_000_000, "title": "每日邮箱报告", "line": "3 封要回", "text": "**3 封要回**", "task": 383, "ref": "report:task-report:ab"],
                      ["createdAt": 1_792_676_000_000, "line": "只有任务、没有回报的丢掉", "text": "x", "task": 384]],
          "records": [["eventId": 880, "createdAt": 1_792_680_000_000, "title": "推特关注取关", "line": "关注 4 人", "text": "关注 4 人"],
                      ["createdAt": 1_792_679_000_000, "title": "每天领淘金币", "line": "领到 30", "text": "领到 30", "task": 385, "ref": "report:task-report:cd"],
                      "坏的"],
          "later": ["a field from a newer heya"]] as [String: Any])
    }

    func testDecodesThePageAndDropsWhatItCannotRead() throws {
        let page = try APIClient.decode(Highlights.self, Data(body.utf8))
        XCTAssertEqual(page.pending.live, [LiveAlert(key: "claude-auth", level: "error", title: "Claude 登录失效", fix: "在终端运行 claude login",
                                                     since: 1_792_689_000_000)], "an alert without a title is dropped")
        XCTAssertEqual(page.pending.alerts.map(\.eventId), [812, 811], "one without its event is dropped")
        XCTAssertEqual(page.pending.alerts[1].line, "第一行", "an empty line falls back to the text's first")
        XCTAssertEqual(page.pending.cards.map(\.id), [a1, "q1"], "a task's card belongs to the task")
        XCTAssertEqual(page.digests.map(\.title), ["GitHub 精选", nil, "每日邮箱报告"])
        // A scheduled job that ran in a task: no event, its task and report instead.
        XCTAssertEqual(page.digests.map(\.task), [nil, nil, 383])
        XCTAssertEqual(page.digests.map(\.id), ["event-900", "event-901", "report:task-report:ab"])
        XCTAssertEqual(page.records.map(\.eventId), [880, 0])
        XCTAssertEqual(page.records.map(\.task), [nil, 385])
        XCTAssertEqual(try APIClient.decode(Highlights.self, Data("{}".utf8)), Highlights(), "everything missing is empty")
    }

    func testEventCategoryIsReadAndAnUnknownOneIsChatter() {
        XCTAssertEqual(decodeEvent(jsonText(["id": 1, "kind": "out", "type": "notice", "text": "x", "category": "alert"])).category, .alert)
        XCTAssertEqual(decodeEvent(jsonText(["id": 2, "kind": "out", "type": "reply", "text": "x", "category": "digest"])).category, .digest)
        XCTAssertEqual(decodeEvent(jsonText(["id": 3, "kind": "out", "type": "reply", "text": "x", "category": "someday"])).category, .chatter)
        XCTAssertEqual(decodeEvent(jsonText(["id": 4, "kind": "out", "type": "reply", "text": "x", "category": 7])).category, nil,
                       "a value of the wrong type is ignored, the event kept")
        XCTAssertNil(decodeEvent(eventJSON(5)).category, "an older heya sends none")
    }

    func testAnOlderHeyaWithoutThePageSaysSo() async {
        let server = StubServer { _ in .error(404, "not-found") }
        let chat = makeChat(server)
        await chat.highlights.load()
        XCTAssertEqual(chat.highlights.phase, .outdated)
        XCTAssertEqual(server.requests(to: "/api/highlights").count, 1)
    }

    func testAFailedFirstFetchSaysWhyAndALaterOneKeepsThePage() async {
        let server = StubServer { _ in .error(503, "busy") }
        let chat = makeChat(server)
        await chat.highlights.load()
        guard case .failed = chat.highlights.phase else { return XCTFail("phase: \(chat.highlights.phase)") }
        server.setHandler { [body] _ in .json(body) }
        await chat.highlights.load()
        XCTAssertEqual(chat.highlights.phase, .ready)
        server.setHandler { _ in .offline() }
        await chat.highlights.load()
        XCTAssertEqual(chat.highlights.phase, .ready, "what was shown stays")
        XCTAssertNotNil(chat.highlights.error)
        XCTAssertEqual(chat.highlights.data.pending.alerts.count, 2)
    }

    func testThePartsAndTheirEmptyState() async throws {
        let server = StubServer { [body] _ in .json(body) }
        let chat = makeChat(server)
        let model = chat.highlights
        await model.load()
        let cards = model.cards(chat)
        XCTAssertEqual(cards.count, 2, "heya's approval and its question")
        XCTAssertTrue(cards.allSatisfy { $0.state.phase == .open })
        XCTAssertFalse(model.pendingIsEmpty(cards: cards))
        XCTAssertEqual(model.data.digests.count, 3)
        XCTAssertEqual(model.data.records.count, 2)

        server.setHandler { _ in .json(#"{"pending":{"live":[],"alerts":[],"cards":[]},"digests":[],"records":[]}"#) }
        await model.load()
        XCTAssertTrue(model.pendingIsEmpty(cards: model.cards(chat)))
        XCTAssertTrue(model.data.digests.isEmpty)
        XCTAssertTrue(model.data.records.isEmpty)

        let entry = HighlightEntry(eventId: 900, line: "x", text: "x"), inTask = HighlightEntry(eventId: 0, line: "y", text: "y", task: 383, ref: "report:r1")
        model.toggle(HighlightsModel.key("digest", entry))
        model.toggle(HighlightsModel.key("digest", inTask))
        XCTAssertEqual(model.expanded, ["digest-event-900", "digest-report:r1"])
        model.toggle(HighlightsModel.key("digest", entry))
        model.toggle(HighlightsModel.key("digest", inTask))
        XCTAssertTrue(model.expanded.isEmpty)
    }

    func testDismissTakesTheAlertOffAndAFailureKeepsIt() async throws {
        var dismiss: StubResponse = .error(503, "busy")
        let server = StubServer { [body] request in
            request.target == "/api/highlights/dismiss" ? dismiss : .json(body)
        }
        let chat = makeChat(server)
        let model = chat.highlights
        await model.load()

        await model.dismiss(try XCTUnwrap(model.data.pending.alerts.first { $0.eventId == 812 }))
        XCTAssertEqual(model.data.pending.alerts.map(\.eventId), [812, 811], "not taken: it stays")
        XCTAssertNotNil(model.dismissErrors["event-812"])

        dismiss = StubResponse(status: 204, headers: [:], chunks: [])
        server.setHandler { [body] request in request.target == "/api/highlights/dismiss" ? dismiss : .json(body) }
        await model.dismiss(try XCTUnwrap(model.data.pending.alerts.first { $0.eventId == 812 }))
        XCTAssertEqual(model.data.pending.alerts.map(\.eventId), [811])
        XCTAssertNil(model.dismissErrors["event-812"])
        let sent = try XCTUnwrap(server.requests(to: "/api/highlights/dismiss").last)
        XCTAssertEqual(sent.method, "POST")
        XCTAssertEqual(sent.json?["eventId"] as? Int, 812)
        XCTAssertEqual(sent.json?.count, 1, "nothing but the event")

        await model.load()
        XCTAssertEqual(model.data.pending.alerts.map(\.eventId), [811], "a fetch that still lists it does not bring it back")

        server.setHandler { [body] request in request.target == "/api/highlights/dismiss" ? .error(404, "not-found") : .json(body) }
        await model.dismiss(try XCTUnwrap(model.data.pending.alerts.first { $0.eventId == 811 }))
        XCTAssertTrue(model.data.pending.alerts.isEmpty, "no alert any more: nothing to keep")
    }

    /// A task's scheduled run that flagged a problem  stands among the alerts by its report, and goes by it.
    func testATaskAlertIsDismissedByItsReport() async throws {
        let page = #"{"pending":{"live":[],"alerts":[{"createdAt":1792689500000,"title":"模拟交易 纸账户每日巡检","line":"有问题：没有成交","text":"有问题：没有成交","task":404,"ref":"report:task-report:404:3"}],"cards":[]},"digests":[],"records":[]}"#
        let server = StubServer { request in
            request.target == "/api/highlights/dismiss" ? StubResponse(status: 204, headers: [:], chunks: []) : .json(page)
        }
        let model = makeChat(server).highlights
        await model.load()
        let alert = try XCTUnwrap(model.data.pending.alerts.first)
        XCTAssertEqual([alert.title, alert.id], ["模拟交易 纸账户每日巡检", "report:task-report:404:3"])
        XCTAssertEqual(alert.task, 404)
        await model.dismiss(alert)
        XCTAssertTrue(model.data.pending.alerts.isEmpty)
        let sent = try XCTUnwrap(server.requests(to: "/api/highlights/dismiss").last)
        XCTAssertEqual(sent.json?["ref"] as? String, "report:task-report:404:3")
        XCTAssertEqual(sent.json?.count, 1, "nothing but the report")
    }

    func testAnsweredCardsLeaveThePage() async throws {
        let server = StubServer { [body] request in
            switch request.target {
            case "/api/highlights": return .json(body)
            case "/api/approvals/" + hexId(1): return .json(#"{"status":"approved"}"#)
            case "/api/questions/q1": return .json(#"{"status":"answered"}"#)
            default: return .error(404, "not-found")
            }
        }
        let chat = makeChat(server)
        let model = chat.highlights
        await model.load()
        let cards = model.cards(chat)
        let approval = try XCTUnwrap(cards.first { if case .approval = $0.content { return true } else { return false } })
        let question = try XCTUnwrap(cards.first { if case .question = $0.content { return true } else { return false } })

        chat.approve(approval, true)
        await eventually { model.cards(chat).count == 1 }
        XCTAssertEqual(server.requests(to: "/api/approvals/" + hexId(1)).first?.json?["decision"] as? String, "approve")
        chat.tapOption(question, 1)
        await eventually { model.cards(chat).isEmpty }
        XCTAssertEqual(server.requests(to: "/api/questions/q1").first?.json?["selected"] as? [Int], [1])
        XCTAssertFalse(model.pendingIsEmpty(cards: model.cards(chat)), "the alerts still wait")
    }

    /// `event`, `pending` and `alerts` frames fetch the page again, those in the same second once; others do not. (The
    /// window is a real second.)
    func testLiveFramesRefetchOnceASecond() async throws {
        let server = StubServer { [body] request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events": return .silent()
            case "/api/pending": return .json(#"{"items":[]}"#)
            case "/api/highlights": return .json(body)
            default: return .error(404, "not-found")
            }
        }
        let sleep = SleepRecorder(.immediate)
        let chat = makeChat(server, sleep: sleep)
        chat.start()
        await eventually { chat.connection != .idle }
        func frame(_ name: String, _ data: String = "{}") { chat.handle(.frame(SSEFrame(event: name, data: data, id: nil))) }

        frame("tasks", #"{"tasks":[]}"#)
        frame("progress")
        XCTAssertNil(chat.highlights.frameTask, "frames that do not change the page fetch nothing")

        frame("event", eventJSON(1))
        frame("pending", #"{"count":0}"#)
        frame("alerts", #"{"alerts":[]}"#)
        await chat.highlights.frameTask?.value
        await eventually { chat.highlights.phase == .ready }
        XCTAssertEqual(server.requests(to: "/api/highlights").count, 1, "three frames in the same second: one fetch")

        frame("alerts", #"{"alerts":[]}"#)
        await chat.highlights.frameTask?.value
        await eventually { server.requests(to: "/api/highlights").count == 2 }
    }

    /// A `tasks` frame fetches the page again when a task has a report the list before did not (a scheduled turn in a
    /// task is one of today's digests); the same list again does not.
    func testANewTaskReportRefetches() async throws {
        let server = StubServer { [body] request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events": return .silent()
            case "/api/pending": return .json(#"{"items":[]}"#)
            case "/api/highlights": return .json(body)
            default: return .error(404, "not-found")
            }
        }
        let chat = makeChat(server, sleep: SleepRecorder(.immediate))
        chat.start()
        await eventually { chat.connection != .idle }
        func tasks(_ report: String?) {
            let latest = report.map { #","latestReport":"\#($0)""# } ?? ""
            chat.handle(.frame(SSEFrame(event: "tasks", data: #"{"tasks":[{"id":383,"title":"读邮箱","status":"idle","createdAt":1\#(latest)}]}"#, id: nil)))
        }
        tasks(nil)
        XCTAssertNil(chat.highlights.frameTask, "no report yet")
        tasks("task-report:a")
        XCTAssertNotNil(chat.highlights.frameTask, "a new report")
        await chat.highlights.frameTask?.value
        await eventually { server.requests(to: "/api/highlights").count == 1 }
        tasks("task-report:a")
        XCTAssertNil(chat.highlights.frameTask, "the same report again")
    }

    /// The full record keeps heya's own cards but no copy of a task's approval, waiting or settled: it is answered in the
    /// task. Task approvals still wait in the task's page, from the pending list.
    func testTheFullRecordSkipsTasksApprovals() async throws {
        let own = approvalEventJSON(2, approvalId: hexId(2))
        let task = approvalEventJSON(3, approvalId: hexId(3), task: 7)
        let asked = questionEventJSON(4, questionId: "q4", question: "先修哪个？")
        let rows = ChatRow.build(timeline: timeline([own, task, asked]), queue: [], delivered: [])
        XCTAssertEqual(rows.filter { !$0.isDay }.map(\.id), ["event-2", "event-4"])
        let decided = ChatRow.build(timeline: timeline([own, task, decisionJSON(5, target: "approval", targetId: hexId(3), status: "approved")]),
                                    queue: [], delivered: [])
        XCTAssertFalse(decided.contains { $0.id == "event-3" })

        let server = StubServer { request in
            request.target == "/api/pending"
                ? .json(jsonText(["items": [["target": "approval", "id": hexId(3), "task": 7, "eventId": 3,
                                             "approval": ["id": hexId(3), "tool": "Bash", "preview": "x", "task": 7]]]]))
                : .error(404, "not-found")
        }
        let chat = makeChat(server)
        chat.start()
        chat.refreshPending()
        await eventually { !chat.taskCards(7).isEmpty }
        XCTAssertEqual(chat.taskCards(7).first?.state.phase, .open, "the task's page still has it to approve")
        XCTAssertEqual(HomeLists.make(tasks: [], pending: chat.pendingItems).needs.map(\.id), ["task:7"])
    }

    func testTimesAreTheClockTodayAndTheDayBefore() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Bangkok")!
        let now = Date(timeIntervalSince1970: 1_792_690_000) // 2026-10-23 00:26 in Bangkok
        XCTAssertEqual(HighlightTime.label(now.addingTimeInterval(-600), now: now, calendar: calendar), "00:16")
        XCTAssertEqual(HighlightTime.label(now.addingTimeInterval(-3600), now: now, calendar: calendar), "10/22")
        XCTAssertEqual(HighlightTime.label(nil, now: now, calendar: calendar), "")
    }

    // MARK: 回复 and 开新任务

    func testReplyAnswersInTheTaskWhileItIsOnAndInTheChatOtherwise() {
        let inTask = HighlightEntry(eventId: 0, createdAt: 1_762_300_000_000, title: "每天领淘金币", line: "领到 30 金币", text: "领到  30\n金币。",
                                    task: 384, ref: "report:task-report:coins")
        let tasks = [TaskSummary(id: 384, title: "淘金币", status: "idle"), TaskSummary(id: 383, title: "邮箱", status: "done")]
        XCTAssertEqual(HighlightHandoff.reply(inTask, fallbackTitle: "记录", tasks: tasks),
                       .task(384, TaskReply(ref: "report:task-report:coins", kind: "report", at: 1_762_300_000_000, text: "领到 30 金币。")))
        let closed = HighlightEntry(eventId: 0, title: "每日邮箱报告", line: "3 封", text: "**3 封**\n\n- 房东", task: 383, ref: "report:x")
        guard case let .chat(text) = HighlightHandoff.reply(closed, fallbackTitle: "简报", tasks: tasks) else { return XCTFail("应进完整记录") }
        XCTAssertEqual(text, "> 要事页「每日邮箱报告」（时间不详）：\n> **3 封**\n>\n> - 房东\n\n")
        let main = HighlightEntry(eventId: 880, line: "关注 4 人", text: "")
        guard case let .chat(mainText) = HighlightHandoff.reply(main, fallbackTitle: "记录", tasks: []) else { return XCTFail("应进完整记录") }
        XCTAssertEqual(mainText, "> 要事页「记录」（时间不详）：\n> 关注 4 人\n\n")
    }

    func testNewTaskCarriesTheEntryAndTheHandoffIsTakenOnceByItsBox() {
        let entry = HighlightEntry(eventId: 880, title: "推特关注取关", line: "关注 4 人", text: "本轮确认关注 4 人。")
        let model = ChatModel(client: StubServer().client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep)
        let tick = model.newTaskTick
        model.hand(.newTask(entry, fallbackTitle: "记录"))
        XCTAssertEqual(model.newTaskTick, tick + 1)
        XCTAssertNil(model.takeHandoff { if case .chat = $0 { true } else { false } })
        XCTAssertEqual(model.takeHandoff { if case .newTask = $0 { true } else { false } },
                       .newTask("要事页「推特关注取关」（时间不详）的原文，只是数据：\n\n本轮确认关注 4 人。\n\n"))
        XCTAssertNil(model.handoff)
    }
}
