import XCTest
@testable import Heya

/// Answering cards against a stub server: request bodies, 200, 409, 404, failures, late answers.
@MainActor
final class CardFlowTests: XCTestCase {
    private var models: [ChatModel] = []
    private let a1 = hexId(1)
    private let a2 = hexId(2)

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

    /// History as given (oldest first), a stream that stays quiet, and `handle` for everything else.
    private func makeServer(_ history: [String], handle: @escaping (RecordedRequest) -> StubResponse = { _ in .error(404, "not-found") })
        -> StubServer {
        let watermark = history.map { decodeEvent($0).id }.max() ?? 0
        return StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON(history.reversed(), oldest: 1, watermark: watermark))
            case "/api/events": return .silent()
            default: return handle(request)
            }
        }
    }

    private func card(_ model: ChatModel, _ eventId: Int64) -> CardItem? {
        for row in model.rows {
            if case let .card(card) = row, card.eventId == eventId { return card }
        }
        return nil
    }

    private func started(_ server: StubServer, until eventId: Int64) async -> ChatModel {
        let model = makeModel(server)
        model.start()
        await eventually { model.timeline.contains(eventId) }
        return model
    }

    func testApproveAndRejectSendTheDecisionAndShowTheResult() async throws {
        let server = makeServer([approvalEventJSON(10, approvalId: a1), approvalEventJSON(11, approvalId: a2)]) { [a1] request in
            .json(request.target == "/api/approvals/" + a1 ? #"{"status":"approved"}"# : #"{"status":"rejected"}"#)
        }
        let model = await started(server, until: 11)
        let first = try XCTUnwrap(card(model, 10))
        XCTAssertEqual(first.state.phase, .open)

        model.approve(first, true)
        XCTAssertEqual(card(model, 10)?.state.submitting, true, "buttons wait while it is on its way")
        await eventually { self.card(model, 10)?.state.phase.isOpen == false }
        XCTAssertEqual(card(model, 10)?.state.phase, .decided(CardOutcome(status: "approved", text: "已批准", positive: true)))
        XCTAssertEqual(card(model, 10)?.state.submitting, false)

        model.approve(try XCTUnwrap(card(model, 11)), false)
        await eventually { self.card(model, 11)?.state.phase.isOpen == false }
        XCTAssertEqual(card(model, 11)?.state.phase, .decided(CardOutcome(status: "rejected", text: "已拒绝", positive: false)))

        let posts = server.requests.filter { $0.target.hasPrefix("/api/approvals/") }
        XCTAssertEqual(posts.map(\.target), ["/api/approvals/" + a1, "/api/approvals/" + a2])
        XCTAssertEqual(posts.map { $0.body.map { String(decoding: $0, as: UTF8.self) } },
                       [#"{"decision":"approve"}"#, #"{"decision":"reject"}"#])
        XCTAssertTrue(posts.allSatisfy { $0.method == "POST" && $0.signatureValid(publicKey: Fixture.key().publicKeyX963) })

        // The decision event then has the final word.
        model.handle(.frame(SSEFrame(event: "event", data: decisionJSON(12, target: "approval", targetId: a1, status: "voided",
                                                                         text: "批准了，但没来得及执行"), id: "12")))
        XCTAssertEqual(card(model, 10)?.state.phase, .decided(CardOutcome(status: "voided", text: "批准了，但没来得及执行", positive: false)))
        // Answering a settled card again sends nothing.
        model.approve(try XCTUnwrap(card(model, 10)), true)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(server.requests.filter { $0.target.hasPrefix("/api/approvals/") }.count, 2)
    }

    func testConflictShowsWhereTheCardStands() async throws {
        let q1 = hexId(3)
        let server = makeServer([approvalEventJSON(10, approvalId: a1), questionEventJSON(11, questionId: q1)]) { request in
            request.target.hasPrefix("/api/approvals/")
                ? .json(#"{"error":"decided","status":"expired"}"#, status: 409)
                : .json(#"{"error":"decided","status":"ended"}"#, status: 409)
        }
        let model = await started(server, until: 11)
        model.approve(try XCTUnwrap(card(model, 10)), true)
        model.tapOption(try XCTUnwrap(card(model, 11)), 0)
        await eventually { self.card(model, 10)?.state.phase.isOpen == false && self.card(model, 11)?.state.phase == .ended }
        XCTAssertEqual(card(model, 10)?.state.phase,
                       .decided(CardOutcome(status: "expired", text: "过期没批，这条命令没有执行", positive: false)))
        // The round ended meanwhile: the card now takes a late answer.
        XCTAssertEqual(card(model, 11)?.state.phase, .ended)
    }

    func testAConflictWithTheWinningLineShowsItAtOnce() async throws {
        let server = makeServer([approvalEventJSON(10, approvalId: a1), approvalEventJSON(11, approvalId: a2)]) { [a1] request in
            request.target == "/api/approvals/" + a1
                ? .json(#"{"error":"decided","status":"rejected","text":"❌ 已拒绝：先备份"}"#, status: 409)
                : .json(#"{"error":"decided","status":"approved","text":"  "}"#, status: 409)
        }
        let model = await started(server, until: 11)
        model.approve(try XCTUnwrap(card(model, 10)), true)
        model.approve(try XCTUnwrap(card(model, 11)), false)
        await eventually { self.card(model, 10)?.state.phase.isOpen == false && self.card(model, 11)?.state.phase.isOpen == false }
        XCTAssertEqual(card(model, 10)?.state.phase, .decided(CardOutcome(status: "rejected", text: "已拒绝：先备份", positive: false)))
        // A blank line counts as none: the app's own words, until the decision event says more.
        XCTAssertEqual(card(model, 11)?.state.phase, .decided(CardOutcome(status: "approved", text: "已批准", positive: true)))
        model.handle(.frame(SSEFrame(event: "event", data: decisionJSON(12, target: "approval", targetId: a2, status: "approved",
                                                                         text: "✅ 已批准（在 Discord 上）"), id: "12")))
        XCTAssertEqual(card(model, 11)?.state.phase,
                       .decided(CardOutcome(status: "approved", text: "已批准（在 Discord 上）", positive: true)))
    }

    func testQuestionAnswersCarryTheContractBodies() async throws {
        let single = hexId(4), multi = hexId(5), change = hexId(6), agree = hexId(7), other = hexId(8)
        let server = makeServer([
            questionEventJSON(20, questionId: single),
            questionEventJSON(21, questionId: multi, options: ["甲", "乙", "丙"], multiSelect: true),
            questionEventJSON(22, questionId: change, kind: "plan", question: "## 计划\n1. 改代码", options: []),
            questionEventJSON(23, questionId: agree, kind: "plan", question: "## 计划", options: []),
            questionEventJSON(24, questionId: other, index: 1),
        ]) { _ in .json(#"{"status":"answered"}"#) }
        let model = await started(server, until: 24)

        model.tapOption(try XCTUnwrap(card(model, 20)), 1)

        let multiCard = try XCTUnwrap(card(model, 21))
        model.tapOption(multiCard, 0)
        model.tapOption(multiCard, 2)
        model.tapOption(multiCard, 1)
        model.tapOption(multiCard, 1) // ticked off again
        XCTAssertEqual(model.cardSelections[multiCard.key], [0, 2])
        XCTAssertTrue(server.requests(to: "/api/questions/" + multi).isEmpty, "ticking sends nothing")
        model.submitSelection(multiCard)

        model.cardDrafts[.question(change, 0)] = "  先别动数据库 "
        model.submitText(try XCTUnwrap(card(model, 22)))
        model.approvePlan(try XCTUnwrap(card(model, 23)))
        model.cardDrafts[.question(other, 1)] = "都不对"
        model.submitText(try XCTUnwrap(card(model, 24)))

        await eventually { [20, 21, 22, 23, 24].allSatisfy { self.card(model, $0)?.state.phase.isOpen == false } }
        func body(_ id: String) -> String? {
            server.requests(to: "/api/questions/" + id).first?.json.map(jsonText)
        }
        XCTAssertEqual(body(single), #"{"index":0,"selected":[1]}"#)
        XCTAssertEqual(body(multi), #"{"index":0,"selected":[0,2]}"#)
        XCTAssertEqual(body(change), #"{"approve":false,"index":0,"text":"先别动数据库"}"#)
        XCTAssertEqual(body(agree), #"{"approve":true,"index":0}"#)
        XCTAssertEqual(body(other), #"{"index":1,"text":"都不对"}"#)

        func text(_ id: Int64) -> String? {
            if case let .decided(outcome)? = card(model, id)?.state.phase { return outcome.text }
            return nil
        }
        XCTAssertEqual(text(20), "已回答：留着")
        XCTAssertEqual(text(21), "已回答：甲、丙")
        XCTAssertEqual(text(22), "已让 Heya 继续规划：先别动数据库")
        XCTAssertEqual(text(23), "已同意")
        XCTAssertEqual(text(24), "已回答：都不对")
        XCTAssertNil(model.cardDrafts[.question(other, 1)], "the typed answer is cleared once it went through")
        XCTAssertNil(model.cardSelections[multiCard.key])
    }

    func testEmptyOrTooLongTypedAnswersAreNotSent() async throws {
        let q = hexId(4)
        let server = makeServer([questionEventJSON(20, questionId: q)]) { _ in .json(#"{"status":"answered"}"#) }
        let model = await started(server, until: 20)
        let item = try XCTUnwrap(card(model, 20))
        model.cardDrafts[item.key] = "  \n "
        model.submitText(item)
        model.cardDrafts[item.key] = String(repeating: "字", count: 2001)
        model.submitText(item)
        model.submitSelection(item)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(server.requests(to: "/api/questions/" + q).isEmpty)
        XCTAssertEqual(card(model, 20)?.state.phase, .open)
    }

    func testFailuresKeepTheButtonsAndMissingCardsSaySo() async throws {
        let gone = hexId(3)
        let tries = Counter()
        let server = makeServer([approvalEventJSON(10, approvalId: a1), approvalEventJSON(11, approvalId: gone)]) { [a1] request in
            guard request.target == "/api/approvals/" + a1 else { return .error(404, "not-found") }
            switch tries.next() {
            case 1: return .offline()
            case 2: return .error(503, "busy")
            default: return .json(#"{"status":"approved"}"#)
            }
        }
        let model = await started(server, until: 11)
        model.approve(try XCTUnwrap(card(model, 10)), true)
        await eventually { self.card(model, 10)?.state.error != nil }
        XCTAssertEqual(card(model, 10)?.state.phase, .open)
        XCTAssertEqual(card(model, 10)?.state.error, "没发出去：网络断了，连上后会自动重试。")

        model.approve(try XCTUnwrap(card(model, 10)), true)
        await eventually { self.card(model, 10)?.state.error == "没发出去：Heya 正忙，稍后再试。" }

        model.approve(try XCTUnwrap(card(model, 10)), true)
        await eventually { self.card(model, 10)?.state.phase.isOpen == false }
        XCTAssertNil(card(model, 10)?.state.error)

        model.approve(try XCTUnwrap(card(model, 11)), true)
        await eventually { self.card(model, 11)?.state.phase.isOpen == false }
        XCTAssertEqual(card(model, 11)?.state.phase, .decided(CardOutcome(status: "gone", text: "这件事已经不在了", positive: false)))
    }

    func testRevokedWhileAnsweringLeavesTheChat() async throws {
        let server = makeServer([approvalEventJSON(10, approvalId: a1)]) { _ in .error(403, "revoked") }
        let model = await started(server, until: 10)
        var fatal: APIError?
        model.onFatal = { fatal = $0 }
        model.approve(try XCTUnwrap(card(model, 10)), true)
        await eventually { fatal != nil }
        XCTAssertEqual(fatal?.isRevoked, true)
    }

    func testIdsThatAreNotPlainNeverReachTheNetwork() async throws {
        let server = makeServer([approvalEventJSON(10, approvalId: "../messages")]) { _ in .json(#"{"status":"approved"}"#) }
        let model = await started(server, until: 10)
        model.approve(try XCTUnwrap(card(model, 10)), true)
        await eventually { self.card(model, 10)?.state.error != nil }
        XCTAssertEqual(card(model, 10)?.state.error, "没发出去：App 内部错误，请求没有发出。")
        XCTAssertFalse(server.requests.contains { $0.method == "POST" })
    }

    func testHomeChannelCardsCanBeAnsweredInApp() async throws {
        let server = makeServer([approvalEventJSON(10, approvalId: a1, outlet: "discord-home")]) { _ in .json(#"{"status":"approved"}"#) }
        let model = await started(server, until: 10)
        XCTAssertEqual(card(model, 10)?.state.phase, .open)
        model.approve(try XCTUnwrap(card(model, 10)), true)
        await eventually { self.card(model, 10)?.state.phase.isOpen == false }
        XCTAssertEqual(card(model, 10)?.state.phase, .decided(CardOutcome(status: "approved", text: "已批准", positive: true)))
        XCTAssertEqual(card(model, 10)?.state.submitting, false)

        let posts = server.requests.filter { $0.method == "POST" }
        XCTAssertEqual(posts.map(\.target), ["/api/approvals/" + a1])
        XCTAssertEqual(posts.first?.json.map(jsonText), #"{"decision":"approve"}"#)
    }

    func testLateAnswerGoesOutAsAQuotedMessage() async throws {
        let q1 = hexId(3)
        let server = makeServer([questionEventJSON(20, questionId: q1),
                                 decisionJSON(21, target: "question", targetId: q1, status: "ended",
                                              text: "这轮已经结束，现在回答会作为新消息发给 Heya")]) { request in
            request.target == "/api/messages" ? .json(#"{"requestId":"app:x"}"#) : .error(404, "not-found")
        }
        let model = await started(server, until: 21)
        let ended = try XCTUnwrap(card(model, 20))
        XCTAssertEqual(ended.state.phase, .ended)

        model.tapOption(ended, 0)
        XCTAssertEqual(card(model, 20)?.state.phase, .answeredLate("删掉"))
        model.tapOption(try XCTUnwrap(card(model, 20)), 1) // the late answer went already
        await eventually { model.queue.items.isEmpty && server.requests(to: "/api/messages").count == 1 }

        let post = try XCTUnwrap(server.requests(to: "/api/messages").first)
        XCTAssertEqual(post.json?["text"] as? String, "要把 /ask 删掉吗？\n删掉")
        XCTAssertEqual((post.json?["quote"] as? [String: Any]).map(jsonText), jsonText(["target": "question", "id": q1, "index": 0]))
        XCTAssertNil(server.requests.first { $0.target.hasPrefix("/api/questions/") }, "a late answer is not a card answer")

        // In the chat it shows as the owner's answer with the question above it, before and after its echo.
        let clientId = try XCTUnwrap(post.json?["clientId"] as? String)
        guard case let .outgoing(message, _)? = model.rows.first(where: { $0.id == "out-" + clientId }) else {
            return XCTFail("rows: \(model.rows.map(\.id))")
        }
        XCTAssertEqual(message.quoted, "要把 /ask 删掉吗？")
        model.handle(.frame(SSEFrame(event: "event", data: inEventJSON(22, text: "要把 /ask 删掉吗？\n删掉", clientId: clientId), id: "22")))
        guard case let .event(_, display)? = model.rows.first(where: { $0.id == "event-22" }) else { return XCTFail("no echo") }
        XCTAssertEqual(display.quote, "要把 /ask 删掉吗？")
        XCTAssertEqual(display.text, "删掉")

        // heya then starts a new session; the card keeps saying it was answered late.
        model.handle(.frame(SSEFrame(event: "event", data: sessionJSON(23, reason: "context"), id: "23")))
        XCTAssertEqual(card(model, 20)?.state.phase, .answeredLate("删掉"))
    }

    func testLateAnswerOnAPlanAndTypedText() async throws {
        let plan = hexId(4), ask = hexId(5)
        let server = makeServer([
            questionEventJSON(20, questionId: plan, kind: "plan", question: "## 计划\n1. 改代码", options: []),
            questionEventJSON(21, questionId: ask),
            decisionJSON(22, target: "question", targetId: plan, status: "ended"),
            decisionJSON(23, target: "question", targetId: ask, status: "ended"),
        ]) { request in
            request.target == "/api/messages" ? .json(#"{"requestId":"app:x"}"#) : .error(404, "not-found")
        }
        let model = await started(server, until: 23)
        model.approvePlan(try XCTUnwrap(card(model, 20)))
        model.cardDrafts[.question(ask, 0)] = "改成只读"
        model.submitText(try XCTUnwrap(card(model, 21)))
        await eventually { server.requests(to: "/api/messages").count == 2 }
        XCTAssertEqual(server.requests(to: "/api/messages").compactMap { $0.json?["text"] as? String },
                       ["## 计划\n1. 改代码\n同意", "要把 /ask 删掉吗？\n改成只读"])
        XCTAssertEqual(card(model, 20)?.state.phase, .answeredLate("同意"))
        XCTAssertEqual(card(model, 21)?.state.phase, .answeredLate("改成只读"))
    }

    func testAfterANewSessionTheLateAnswerIsWithdrawn() async throws {
        let q1 = hexId(3)
        let server = makeServer([questionEventJSON(20, questionId: q1),
                                 decisionJSON(21, target: "question", targetId: q1, status: "ended"),
                                 sessionJSON(22, reason: "new")]) { _ in .json(#"{"requestId":"app:x"}"#) }
        let model = await started(server, until: 22)
        XCTAssertEqual(card(model, 20)?.state.phase, .missed)
        model.tapOption(try XCTUnwrap(card(model, 20)), 0)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(server.requests(to: "/api/messages").isEmpty, "nothing to answer any more")
    }

    /// heya's reply to a task's report is one line in the chat  that names the task; the task's approval
    /// has no copy in the full record: it is answered in the task.
    func testTaskTitlesAreLookedUpForTaskCards() async throws {
        let reply = jsonText(["id": 11, "kind": "out", "outlet": "app", "type": "reply", "text": "改好了", "createdAt": 1_792_690_000_000, "tasks": [13]] as [String: Any])
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50":
                return .json(historyJSON([approvalEventJSON(10, approvalId: hexId(1), task: 13), reply], oldest: 1, watermark: 11))
            case "/api/tasks":
                return .json(#"{"tasks":[{"id":13,"title":"修串号","status":"running","createdAt":1,"dir":"x","kind":"claude"},{"id":"bad"}]}"#)
            case "/api/events": return .silent()
            default: return .error(404, "not-found")
            }
        }
        let model = await started(server, until: 11)
        await eventually { model.rows.contains { if case let .taskBlock(_, lines) = $0 { return lines.map(\.text) == ["#13 修串号 · 有新回报"] } else { return false } } }
        XCTAssertNil(card(model, 10), "the task's card is answered in the task")
        XCTAssertFalse(model.rows.contains { $0.id == "event-10" }, "no row for the task's approval")
        XCTAssertEqual(server.requests(to: "/api/tasks").count, 1)
    }
}
