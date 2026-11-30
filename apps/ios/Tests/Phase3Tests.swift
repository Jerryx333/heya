import XCTest
@testable import Heya

final class Phase3Tests: XCTestCase {
    private let taskJSON = #"{"task":{"id":3,"title":"任务","status":"running","createdAt":1000,"dir":"heya","kind":"claude","step":{"summary":"测试","at":2000}},"timeline":[{"kind":"heya","at":1000,"text":"开始"},{"kind":"owner","at":2000,"text":"继续"},{"kind":"report","at":3000,"text":"**完成**"}]}"#
    private let cardJSON = #"{"id":12,"kind":"fact","subject":"主题","content":"内容","when":null,"createdAt":1000,"hits":3,"lastHitAt":null,"archivedAt":1000,"purgeAt":86401000}"#

    func testTaskDetailDecoding() throws {
        let value = try APIClient.decode(TaskDetail.self, Data(taskJSON.utf8))
        XCTAssertEqual(value.task.createdAt, 1000)
        XCTAssertEqual(value.task.dir, "heya")
        XCTAssertEqual(value.task.kind, "claude")
        XCTAssertEqual(value.task.step?.summary, "测试")
        XCTAssertEqual(value.timeline.map(\.kind), ["heya", "owner", "report"])
        XCTAssertTrue(value.task.canSend)
        XCTAssertNil(value.task.actual, "an older server says nothing of it")
    }

    /// What heya added to a running task is a muted line, not a message: a relay with the owner's chat message
    /// behind it, a changed hand-off list without one; the brief and an older daemon's entries stay messages.
    func testHeyaNotesAndCauses() throws {
        let json = #"{"task":{"id":3,"title":"任务","status":"idle","createdAt":1000},"timeline":[{"kind":"heya","at":1000,"text":"开始"},{"kind":"heya","at":2000,"text":"按第二张图改，长回报收起。\n再截一张。","note":"relay","cause":{"eventId":812,"at":1792690000000}},{"kind":"heya","at":3000,"text":"写代码 不用；评审 codex-sol、qoder；起草不用。","note":"allow"},{"kind":"heya","at":4000,"text":"以后的","note":"later"},{"kind":"owner","at":5000,"text":"继续","note":"relay"}]}"#
        let timeline = try APIClient.decode(TaskDetail.self, Data(json.utf8)).timeline
        XCTAssertEqual(timeline.map(\.note), [nil, "relay", "allow", "later", "relay"])
        XCTAssertEqual(timeline[1].cause, TaskEntryCause(eventId: 812, at: 1792690000000))
        XCTAssertNil(timeline[2].cause)
        XCTAssertEqual(timeline.map(\.noteLine), [nil, "Heya 补充：按第二张图改，长回报收起。\n再截一张。",
                                                  "Heya 改了派单名单：写代码 不用；评审 codex-sol、qoder；起草不用。", nil, nil])

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Jakarta")!
        let at = Date(timeIntervalSince1970: 1792690000) // 2026-10-22 17:26:40 UTC, 00:26 the next day in Jakarta
        XCTAssertEqual(timeline[1].causeLine(now: at.addingTimeInterval(3600), calendar: calendar), "你在聊天 00:26 说的")
        XCTAssertEqual(timeline[1].causeLine(now: at.addingTimeInterval(86400), calendar: calendar), "你在聊天 10月23日 00:26 说的",
                       "the day too when it is not today")
        calendar.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        XCTAssertEqual(timeline[1].causeLine(now: at, calendar: calendar), "你在聊天 01:26 说的", "in local time")
        XCTAssertNil(timeline[2].causeLine(now: at, calendar: calendar))
        XCTAssertNil(timeline[4].causeLine(now: at, calendar: calendar), "only heya's entries")

        let old = try APIClient.decode(TaskDetail.self, Data(taskJSON.utf8)).timeline
        XCTAssertEqual(old.compactMap(\.noteLine), [], "an older daemon: every entry as before")
    }

    ///  ran on Opus 4.8 at low after Opus's safeguards flagged it, and the page said only "claude".
    func testTaskActualModel() throws {
        let json = #"{"task":{"id":123,"title":"研究","status":"idle","kind":"claude","seat":null,"actual":{"model":"claude-opus-4-8","effort":"low","switched":{"from":"claude-opus-5-5"}}},"timeline":[]}"#
        let actual = try XCTUnwrap(try APIClient.decode(TaskDetail.self, Data(json.utf8)).task.actual)
        XCTAssertEqual(actual, TaskActual(model: "claude-opus-4-8", effort: "low", switchedFrom: "claude-opus-5-5"))
        XCTAssertEqual(actual.label, "Opus 4.8（被安全机制换的）· low")
        XCTAssertEqual(TaskActual(model: "claude-opus-5-5", effort: "max").label, "Opus 5.5 · max")
        XCTAssertEqual(TaskActual(model: "gpt-6.1-sol").label, "GPT-6.1-Sol")
        XCTAssertEqual(TaskActual(model: "qwen36-heretic-heya").label, "qwen36-heretic-heya")
        let plain = #"{"task":{"id":1,"title":"T","status":"idle","actual":{"model":"claude-opus-5-5","effort":null}},"timeline":[]}"#
        XCTAssertEqual(try APIClient.decode(TaskDetail.self, Data(plain.utf8)).task.actual, TaskActual(model: "claude-opus-5-5"))
    }

    func testTaskStateLabels() {
        XCTAssertEqual(["running", "idle", "closing", "stopping", "closed", "stopped"].map(TaskSummary.label),
                       ["在做", "待命", "关闭中", "停止中", "已关闭", "已停止"])
        XCTAssertEqual(TaskSummary.label("future"), "未知状态")
    }

    func testMemoryDecodingAndCeilingDays() throws {
        let card = try APIClient.decode(MemoryCard.self, Data(cardJSON.utf8))
        XCTAssertNil(card.when)
        XCTAssertNil(card.lastHitAt)
        XCTAssertEqual(card.hits, 3)
        XCTAssertEqual(card.remainingDays(now: Date(timeIntervalSince1970: 0)), 2)
        XCTAssertEqual(card.remainingDays(now: Date(timeIntervalSince1970: 1)), 1)
        XCTAssertEqual(card.remainingDays(now: Date(timeIntervalSince1970: 86401)), 0)
        XCTAssertEqual(card.remainingDays(now: Date(timeIntervalSince1970: 99999)), 0)
    }

    func testTaskAttentionReplyKeepsReportReference() async throws {
        let detail = #"{"task":{"id":3,"title":"任务","status":"idle","activity":{"kind":"you","actions":[{"id":"reply-item","label":"回复","method":"client","path":"/api/tasks/3","messageId":"report:sample"}]}},"timeline":[]}"#
        let server = StubServer { _ in .json(detail) }
        let value = try await server.client().task(id: 3)
        XCTAssertEqual(server.requests.first?.header("X-Heya-Task-Actions"), "ios")
        XCTAssertEqual(value.task.activity?.actions.first?.messageId, "report:sample")
    }

    func testTaskRequestsAreSigned() async throws {
        let detail = taskJSON
        let server = StubServer { request in
            if request.method == "GET" { return .json(detail) }
            if request.target.hasSuffix("messages") { return .json(#"{"requestId":"app:uuid"}"#) }
            return .json(#"{"status":"stopped"}"#)
        }
        let client = server.client()
        _ = try await client.task(id: 3)
        _ = try await client.sendTaskMessage(id: 3, clientId: "uuid", text: "继续")
        _ = try await client.taskAction(id: 3, action: .stop)
        _ = try await client.taskAction(id: 3, action: .close)
        XCTAssertEqual(server.requests.map(\.target), ["/api/tasks/3", "/api/tasks/3/messages", "/api/tasks/3/stop", "/api/tasks/3/close"])
        XCTAssertEqual(server.requests.map(\.method), ["GET", "POST", "POST", "POST"])
        XCTAssertEqual(server.requests[1].json?["clientId"] as? String, "uuid")
        XCTAssertEqual(server.requests[1].json?["text"] as? String, "继续")
        XCTAssertEqual(server.requests[2].json?.count, 0)
        XCTAssertEqual(server.requests[3].json?.count, 0)
        checkSignatures(server)
    }

    func testMemoryRequestsAreSignedAndEncoded() async throws {
        let card = cardJSON
        let server = StubServer { request in
            .json(request.method == "GET" ? "{\"cards\":[\(card)]}" : "{\"card\":\(card)}")
        }
        let client = server.client()
        _ = try await client.memory()
        _ = try await client.memory(q: "中文 & ?+#")
        _ = try await client.memory(archived: true)
        _ = try await client.editMemory(id: 12, patch: MemoryPatch(kind: "fact", subject: "主题", content: "内容", when: ""))
        _ = try await client.archiveMemory(id: 12)
        _ = try await client.restoreMemory(id: 12)
        XCTAssertEqual(server.requests.map(\.method), ["GET", "GET", "GET", "PATCH", "DELETE", "POST"])
        XCTAssertEqual(server.requests[0].target, "/api/memory")
        let parts = URLComponents(url: server.requests[1].request.url!, resolvingAgainstBaseURL: false)
        XCTAssertEqual(parts?.queryItems?.first?.value, "中文 & ?+#")
        XCTAssertEqual(server.requests[2].target, "/api/memory?archived=1")
        XCTAssertEqual(server.requests[3].target, "/api/memory/12")
        XCTAssertEqual(server.requests[3].json?["kind"] as? String, "fact")
        XCTAssertEqual(server.requests[3].json?["subject"] as? String, "主题")
        XCTAssertEqual(server.requests[3].json?["content"] as? String, "内容")
        XCTAssertEqual(server.requests[3].json?["when"] as? String, "")
        XCTAssertEqual(server.requests[3].json?.count, 4)
        XCTAssertNil(server.requests[4].body)
        XCTAssertEqual(server.requests[5].target, "/api/memory/12/restore")
        XCTAssertEqual(server.requests[5].json?.count, 0)
        checkSignatures(server)
    }

    func testTaskConflictAndNotFound() async throws {
        let server = StubServer { _ in .json(#"{"error":"task-state","status":"closing"}"#, status: 409) }
        let client = server.client()
        let result = try await client.taskAction(id: 3, action: .stop)
        XCTAssertTrue(result.isConflict)
        XCTAssertEqual(result.status, "closing")
        server.setHandler { _ in .error(404, "not-found") }
        do { _ = try await client.task(id: 3); XCTFail("expected 404") }
        catch let error as APIError { XCTAssertEqual(error.status, 404) }
    }

    func testMemoryInvalidArchivedAndGone() async throws {
        let server = StubServer { _ in .error(400, "invalid") }
        let client = server.client()
        do { _ = try await client.editMemory(id: 12, patch: MemoryPatch(subject: "")); XCTFail("expected invalid") }
        catch let error as APIError { XCTAssertEqual(error.code, "invalid") }
        server.setHandler { _ in .error(409, "archived") }
        do { _ = try await client.editMemory(id: 12, patch: MemoryPatch(subject: "x")); XCTFail("expected archived") }
        catch let error as APIError { XCTAssertEqual(error.code, "archived") }
        server.setHandler { _ in .error(404, "not-found") }
        do { _ = try await client.restoreMemory(id: 12); XCTFail("expected gone") }
        catch let error as APIError { XCTAssertEqual(error.status, 404) }
    }

    @MainActor func testFailedTaskMessageRetriesOriginalClientIdAndText() async throws {
        let detail = taskJSON
        let server = StubServer { request in request.method == "GET" ? .json(detail) : .offline() }
        let model = TaskPanelModel(client: server.client(), id: 3)
        await model.refresh()
        let first = await model.send("原话")
        XCTAssertFalse(first)
        let id = try XCTUnwrap(model.pending?.clientId)
        XCTAssertEqual(id, id.lowercased())
        XCTAssertNotNil(UUID(uuidString: id))
        server.setHandler { request in request.method == "GET" ? .json(detail) : .json(#"{"requestId":"app:accepted"}"#) }
        let second = await model.send("改过的话")
        XCTAssertTrue(second)
        XCTAssertNil(model.pending)
        let sends = server.requests(to: "/api/tasks/3/messages")
        XCTAssertEqual(sends.count, 2)
        XCTAssertEqual(sends[0].body, sends[1].body)
        XCTAssertEqual(sends[1].json?["text"] as? String, "原话")
    }

    /// Answering one report: its ref goes with the words; the owner's entry names what it answered; a report
    /// gone from the page is refused and the words stay to send again without it.
    @MainActor func testReplyToOneReport() async throws {
        let detail = #"{"task":{"id":3,"title":"任务","status":"idle","createdAt":1000},"timeline":[{"kind":"report","ref":"report:task-r1","at":3000,"text":"改好了"},{"kind":"review","ref":"review:9","at":3100,"text":"heya 看过"},{"kind":"owner","at":4000,"text":"发布吧","reply":{"ref":"report:task-r1","kind":"report","at":3000,"text":"改好了"}},{"kind":"owner","at":5000,"text":"旧的","reply":{"ref":"review:1"}}]}"#
        let server = StubServer { request in request.method == "GET" ? .json(detail) : .json(#"{"requestId":"app:a"}"#) }
        let model = TaskPanelModel(client: server.client(), id: 3)
        await model.refresh()
        let timeline = try XCTUnwrap(model.detail?.timeline)
        XCTAssertEqual(timeline.map(\.ref), ["report:task-r1", "review:9", nil, nil])
        XCTAssertEqual(timeline[2].reply, TaskReply(ref: "report:task-r1", kind: "report", at: 3000, text: "改好了"))
        XCTAssertEqual(timeline[3].reply, TaskReply(ref: "review:1"))
        XCTAssertEqual(timeline[3].reply?.entryLine, "Heya 的一条回复")
        XCTAssertTrue(TaskReply(timeline[0]).boxLine.hasPrefix("正在回复回报 · "))
        XCTAssertTrue(TaskReply(timeline[0]).boxLine.hasSuffix("：改好了"))

        let sent = await model.send("好", reply: TaskReply(timeline[0]))
        XCTAssertTrue(sent)
        XCTAssertEqual(server.requests(to: "/api/tasks/3/messages").last?.json?["reply"] as? String, "report:task-r1")
        _ = await model.send("不带引用")
        XCTAssertNil(server.requests(to: "/api/tasks/3/messages").last?.json?["reply"])

        // Only the part selected: it goes as `quote`, and says so over the box.
        let part = TaskReply(timeline[0], quote: "  改好 \n")
        XCTAssertEqual(part.quote, "改好")
        XCTAssertTrue(part.boxLine.hasPrefix("正在回复回报里的一段 · "))
        L.with(.en) { XCTAssertTrue(part.boxLine.hasPrefix("Replying to part of report · ")) }
        XCTAssertTrue(part.boxLine.hasSuffix("：“改好”"))
        XCTAssertNil(TaskReply(timeline[0], quote: " ").quote)
        _ = await model.send("这句", reply: part)
        XCTAssertEqual(server.requests(to: "/api/tasks/3/messages").last?.json?["quote"] as? String, "改好")
        XCTAssertNil(server.requests(to: "/api/tasks/3/messages").first?.json?["quote"])

        server.setHandler { request in request.method == "GET" ? .json(detail) : .json(#"{"error":"reply"}"#, status: 409) }
        let refused = await model.send("晚了", reply: TaskReply(timeline[1]))
        XCTAssertFalse(refused)
        XCTAssertEqual(model.message, "回复的那条已经不在了，去掉引用再发。")
        XCTAssertNil(model.pending, "a new try is a new message, without the reply")
    }

    @MainActor func testTaskConflictRefreshesAndDisplaysCurrentState() async {
        let detail = taskJSON.replacingOccurrences(of: "running", with: "closing")
        let server = StubServer { request in
            request.method == "GET" ? .json(detail) : .json(#"{"error":"task-state","status":"closing"}"#, status: 409)
        }
        let model = TaskPanelModel(client: server.client(), id: 3)
        await model.act(.stop)
        XCTAssertEqual(model.message, "任务当前状态：关闭中")
        XCTAssertEqual(model.detail?.task.status, "closing")
        XCTAssertEqual(server.requests(to: "/api/tasks/3").count, 1)
    }

    func testTerminalSignedStream() async throws {
        let server = StubServer { _ in .sse(["event: ended\ndata: {\"reason\":\"gone\"}\n\n"]) }
        let bytes = try await server.client().openTerminal(session: "task:3")
        for try await _ in bytes {}
        XCTAssertEqual(server.requests.first?.target, "/api/terminal?session=task:3")
        XCTAssertEqual(server.requests.first?.header("Accept"), "text/event-stream")
        XCTAssertNil(server.requests.first?.header("Last-Event-ID"))
        checkSignatures(server)
    }

    @MainActor func testTerminalEndedReasonsAndIgnoresLaterScreen() async {
        for (reason, message) in [("replaced", "在别处打开了终端"), ("gone", "这个会话已经结束"), ("closed", "Heya 关闭了")] {
            let server = StubServer { _ in .sse(["event: screen\ndata: {\"session\":\"main\",\"text\":\"画面\",\"at\":1}\n\nevent: ended\ndata: {\"reason\":\"\(reason)\"}\n\nevent: screen\ndata: {\"session\":\"main\",\"text\":\"过时\",\"at\":2}\n\n"]) }
            let model = TerminalModel(client: server.client(), session: "main")
            await model.connect()
            XCTAssertEqual(model.screen, "画面")
            XCTAssertEqual(model.message, message)
            XCTAssertTrue(model.ended)
            XCTAssertFalse(model.connected)
        }
    }

    @MainActor func testTerminal404() async {
        let server = StubServer { _ in .error(404, "not-found") }
        let model = TerminalModel(client: server.client(), session: "main")
        await model.connect()
        XCTAssertEqual(model.message, "这个会话已经结束")
    }

    @MainActor func testTerminalUnknownFramesAreIgnored() {
        let model = TerminalModel(client: StubServer().client(), session: "main")
        model.handle(.frame(SSEFrame(event: "future", data: "{}")))
        model.handle(.frame(SSEFrame(event: "ended", data: "broken")))
        XCTAssertNil(model.message)
        XCTAssertFalse(model.ended)
    }

    @MainActor func testTasksFrameUpdatesSnapshotAndCardTitles() {
        let server = StubServer()
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder().sleep)
        model.handle(.frame(SSEFrame(event: "tasks", data: #"{"tasks":[{"id":3,"title":"新标题","status":"idle","createdAt":1000,"dir":"heya","kind":"codex"}]}"#)))
        XCTAssertEqual(model.tasksTick, 1)
        XCTAssertEqual(model.taskSnapshot.first?.statusLabel, "待命")
        XCTAssertEqual(model.cards.taskTitles[3], "新标题")
        XCTAssertNil(model.timeline.lastEventId)
        model.handle(.frame(SSEFrame(event: "tasks", data: "broken")))
        XCTAssertEqual(model.tasksTick, 1)
    }

    private func checkSignatures(_ server: StubServer, file: StaticString = #filePath, line: UInt = #line) {
        for request in server.requests {
            XCTAssertEqual(request.header("X-Heya-Device"), "dev-1", file: file, line: line)
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963), file: file, line: line)
            XCTAssertFalse(String(decoding: request.body ?? Data(), as: UTF8.self).contains(Fixture.privateKeyRaw.base64EncodedString()), file: file, line: line)
        }
    }
}

extension Phase3Tests {
    func testUndoReasonsAndWakeupCountDecode() throws {
        let offer = try APIClient.decode(TaskUndoOffer.self, Data(#"{"supported":false,"reason":"running-queued","tools":[],"step":{"supported":false,"reason":"not-claude","tools":[]},"turn":{"supported":true,"autoWakeups":5,"tools":["Bash"]}}"#.utf8))
        XCTAssertEqual(offer.reason, "running-queued")
        XCTAssertEqual(offer.step?.reason, "not-claude")
        XCTAssertEqual(offer.turnOffer.autoWakeups, 5)
        XCTAssertNotEqual(L.undo.reason("not-claude"), L.undo.unavailable)
        XCTAssertTrue(L.undo.wakeups(5).contains("5"))
    }

    func testUndoOfferAndReturnedDraftDecodeWithoutLosingWords() throws {
        let json = #"{"task":{"id":3,"title":"Task","status":"idle","createdAt":1000},"timeline":[],"undo":{"supported":true,"request":"app:one","revision":"rev","tools":["Bash"],"step":{"supported":true,"request":"app:one","revision":"step-rev","tools":[]},"turn":{"supported":true,"request":"app:one","revision":"rev","tools":["Bash"]}}}"#
        let detail = try APIClient.decode(TaskDetail.self, Data(json.utf8))
        XCTAssertEqual(detail.undo?.request, "app:one")
        XCTAssertEqual(detail.undo?.tools, ["Bash"])
        XCTAssertEqual(detail.undo?.step?.revision, "step-rev")
        XCTAssertEqual(detail.undo?.turnOffer.revision, "rev")
        let result = try APIClient.decode(TaskMutation.self, Data(#"{"status":"idle","text":"原话\n第二行"}"#.utf8))
        XCTAssertEqual(result.text, "原话\n第二行")
    }
}
