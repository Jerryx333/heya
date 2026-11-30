import XCTest
@testable import Heya

/// The card state machine: pending → each kind of decision, results from answering here (200, 409, 404),
/// ended → late answer, and the late answer withdrawn once a new session starts.
final class CardStateTests: XCTestCase {
    private let a1 = hexId(1)
    private let q1 = hexId(2)

    private func state(_ events: [String], _ key: CardKey, context: CardContext = CardContext()) -> CardState {
        CardBook(timeline: timeline(events)).state(for: key, context: context)
    }

    private func phase(_ events: [String], _ key: CardKey, context: CardContext = CardContext()) -> CardPhase {
        state(events, key, context: context).phase
    }

    private func outcome(_ phase: CardPhase) -> CardOutcome? {
        if case let .decided(outcome) = phase { return outcome }
        return nil
    }

    func testApprovalIsOpenUntilADecisionAndTheLastDecisionWins() {
        let card = approvalEventJSON(10, approvalId: a1)
        XCTAssertEqual(phase([card], .approval(a1)), .open)

        let approved = decisionJSON(11, target: "approval", targetId: a1, status: "approved", text: "✅ 已批准")
        XCTAssertEqual(outcome(phase([card, approved], .approval(a1))), CardOutcome(status: "approved", text: "已批准", positive: true))

        // Approved, then voided: it was not run in time. The later one counts, whatever order they arrive in.
        let voided = decisionJSON(12, target: "approval", targetId: a1, status: "voided", text: "没来得及执行")
        XCTAssertEqual(outcome(phase([voided, card, approved], .approval(a1))),
                       CardOutcome(status: "voided", text: "没来得及执行", positive: false))

        let rejected = decisionJSON(11, target: "approval", targetId: a1, status: "rejected", text: "❌ 已拒绝：太危险")
        XCTAssertEqual(outcome(phase([card, rejected], .approval(a1)))?.text, "已拒绝：太危险")
        let expired = decisionJSON(11, target: "approval", targetId: a1, status: "expired", text: "⌛ 过期没批，这条命令没有执行")
        XCTAssertEqual(outcome(phase([card, expired], .approval(a1))),
                       CardOutcome(status: "expired", text: "过期没批，这条命令没有执行", positive: false))
    }

    func testUnknownStatusCountsAsHandledAndOtherCardsAreUntouched() {
        let card = approvalEventJSON(10, approvalId: a1)
        let other = approvalEventJSON(11, approvalId: hexId(3))
        let odd = decisionJSON(12, target: "approval", targetId: a1, status: "teleported")
        XCTAssertEqual(outcome(phase([card, other, odd], .approval(a1))), CardOutcome(status: "teleported", text: "已处理", positive: true))
        XCTAssertEqual(phase([card, other, odd], .approval(hexId(3))), .open)
        // A decision for a target this app does not know changes nothing.
        let alien = decisionJSON(13, target: "survey", targetId: a1, status: "approved")
        XCTAssertEqual(phase([card, alien], .approval(a1)), .open)
        // Empty text: the app's own words for the status.
        let quiet = decisionJSON(12, target: "approval", targetId: a1, status: "voided")
        XCTAssertEqual(outcome(phase([card, quiet], .approval(a1)))?.text, "没回答，这条命令没有执行")
    }

    func testSubQuestionsAndADecisionWithoutIndex() {
        let first = questionEventJSON(20, questionId: q1, index: 0)
        let second = questionEventJSON(21, questionId: q1, index: 1)
        let answered = decisionJSON(22, target: "question", targetId: q1, status: "answered", index: 0, text: "✅ 已回答：删掉")
        XCTAssertEqual(outcome(phase([first, second, answered], .question(q1, 0)))?.text, "已回答：删掉")
        XCTAssertEqual(phase([first, second, answered], .question(q1, 1)), .open)

        // The whole question expires: only the sub-question not answered yet.
        let expired = decisionJSON(23, target: "question", targetId: q1, status: "expired", text: "⌛ 过期了")
        let events = [first, second, answered, expired]
        XCTAssertEqual(outcome(phase(events, .question(q1, 0)))?.status, "answered")
        XCTAssertEqual(outcome(phase(events, .question(q1, 1))), CardOutcome(status: "expired", text: "过期了", positive: false))
    }

    func testOwnResultShowsUntilTheDecisionEventArrives() {
        let card = questionEventJSON(20, questionId: q1)
        var context = CardContext()
        context.local[.question(q1, 0)] = LocalCardResult(status: "answered", text: "已回答：删掉", decisionAnchor: nil, seenThrough: 20)
        XCTAssertEqual(outcome(phase([card], .question(q1, 0), context: context))?.text, "已回答：删掉")

        let decision = decisionJSON(21, target: "question", targetId: q1, status: "answered", index: 0, text: "✅ 已回答：删掉（在 App）")
        XCTAssertEqual(outcome(phase([card, decision], .question(q1, 0), context: context))?.text, "已回答：删掉（在 App）")

        // A result that came after decision 21 (anchored there) still wins over it.
        context.local[.question(q1, 0)] = LocalCardResult(status: "voided", text: nil, decisionAnchor: 21, seenThrough: 21)
        XCTAssertEqual(outcome(phase([card, decision], .question(q1, 0), context: context))?.status, "voided")
    }

    func testConflictStatusUpdatesTheCard() {
        let card = approvalEventJSON(10, approvalId: a1)
        for (status, text, positive) in [("approved", "已批准", true), ("rejected", "已拒绝", false),
                                          ("expired", "过期没批，这条命令没有执行", false), ("voided", "没回答，这条命令没有执行", false),
                                          ("", "已处理", true), ("gone", "这件事已经不在了", false)] {
            var context = CardContext()
            context.local[.approval(a1)] = LocalCardResult(status: status, text: nil, decisionAnchor: nil, seenThrough: 10)
            XCTAssertEqual(outcome(phase([card], .approval(a1), context: context)),
                           CardOutcome(status: status, text: text, positive: positive), status)
        }
        // A question that ended while the owner was answering it: now it takes a late answer.
        var context = CardContext()
        context.local[.question(q1, 0)] = LocalCardResult(status: "ended", text: nil, decisionAnchor: nil, seenThrough: 20)
        XCTAssertEqual(phase([questionEventJSON(20, questionId: q1)], .question(q1, 0), context: context), .ended)
    }

    func testEndedTakesALateAnswerUntilANewSession() {
        let card = questionEventJSON(20, questionId: q1)
        let ended = decisionJSON(21, target: "question", targetId: q1, status: "ended",
                                 text: "这轮已经结束，现在回答会作为新消息发给 Heya")
        XCTAssertEqual(phase([card, ended], .question(q1, 0)), .ended)
        XCTAssertTrue(CardPhase.ended.takesAnswers)

        var context = CardContext()
        context.late[.question(q1, 0)] = "删掉"
        XCTAssertEqual(phase([card, ended], .question(q1, 0), context: context), .answeredLate("删掉"))

        // heya started a new session: the late answer is withdrawn and the card says it was not answered.
        let session = sessionJSON(30, reason: "context")
        XCTAssertEqual(phase([card, ended, session], .question(q1, 0)), .missed)
        XCTAssertFalse(CardPhase.missed.takesAnswers)
        // One already sent stays as sent.
        XCTAssertEqual(phase([card, ended, session], .question(q1, 0), context: context), .answeredLate("删掉"))
        // A session before the end does not count.
        XCTAssertEqual(phase([sessionJSON(19, reason: "idle"), card, ended], .question(q1, 0)), .ended)

        // Ended through a 409: a session after what the app had seen then withdraws it too.
        var conflict = CardContext()
        conflict.local[.question(q1, 0)] = LocalCardResult(status: "ended", text: nil, decisionAnchor: nil, seenThrough: 22)
        XCTAssertEqual(phase([card], .question(q1, 0), context: conflict), .ended)
        XCTAssertEqual(phase([card, sessionJSON(23, reason: "new")], .question(q1, 0), context: conflict), .missed)
    }

    func testEndedIsOnlyForQuestions() {
        let card = approvalEventJSON(10, approvalId: a1)
        let ended = decisionJSON(11, target: "approval", targetId: a1, status: "ended")
        XCTAssertEqual(outcome(phase([card, ended], .approval(a1)))?.status, "ended")
    }

    func testSubmittingAndErrorsComeFromTheContext() {
        let card = approvalEventJSON(10, approvalId: a1)
        var context = CardContext()
        context.submitting = [.approval(a1)]
        context.errors[.approval(a1)] = "没发出去：网络断了"
        let open = state([card], .approval(a1), context: context)
        XCTAssertTrue(open.submitting)
        XCTAssertEqual(open.error, "没发出去：网络断了")
        // A settled card shows no stale error.
        let settled = state([card, decisionJSON(11, target: "approval", targetId: a1, status: "approved")], .approval(a1), context: context)
        XCTAssertNil(settled.error)
    }

    func testPendingListFlagsFillInWhatTheTimelineLacks() {
        let book = CardBook(timeline: Timeline())
        XCTAssertEqual(book.state(for: .question(q1, 0), context: CardContext(), serverAnswered: true).phase,
                       .decided(CardOutcome(status: "answered", text: "已回答", positive: true)))
        XCTAssertEqual(book.state(for: .approval(a1), context: CardContext(), gone: true).phase,
                       .decided(CardOutcome(status: "handled", text: "已处理", positive: true)))
        XCTAssertEqual(book.state(for: .approval(a1), context: CardContext()).phase, .open)
    }

    func testResultWordingDropsTheServersEmoji() {
        XCTAssertEqual(CardText.stripLeadingSymbols("✅ 已批准"), "已批准")
        XCTAssertEqual(CardText.stripLeadingSymbols("❌已拒绝：<理由>"), "已拒绝：<理由>")
        XCTAssertEqual(CardText.stripLeadingSymbols("⚠️ 没执行"), "没执行")
        XCTAssertEqual(CardText.stripLeadingSymbols("没回答，这条命令没有执行"), "没回答，这条命令没有执行")
        XCTAssertEqual(CardText.stripLeadingSymbols("3 个文件"), "3 个文件", "digits stay")
        XCTAssertEqual(CardText.outcome(status: "approved", text: "✅", target: .approval).text, "已批准", "nothing left: own words")
    }

    func testLateAnswerTextQuotesTheQuestion() {
        let late = CardText.lateAnswer(question: "要把 /ask 删掉吗？", answer: "删掉")
        XCTAssertEqual(late.text, "要把 /ask 删掉吗？\n删掉")
        XCTAssertEqual(late.quoted, "要把 /ask 删掉吗？")
        XCTAssertEqual(CardText.split(late.text, quoted: late.quoted)?.answer, "删掉")
        XCTAssertNil(CardText.split("别的消息", quoted: late.quoted))

        // A long question is quoted up to 300 characters and "…"; the answer is kept whole.
        let plan = String(repeating: "步骤", count: 6000)
        let long = CardText.lateAnswer(question: plan, answer: "同意")
        XCTAssertEqual(long.quoted, String(repeating: "步骤", count: 150) + "…")
        XCTAssertEqual(long.text, long.quoted + "\n同意")
        XCTAssertEqual(CardText.split(long.text, quoted: long.quoted)?.answer, "同意")
        let exact = String(repeating: "问", count: 300)
        XCTAssertEqual(CardText.quoted(exact), exact, "300 fits")
        XCTAssertEqual(CardText.quoted(exact + "？"), exact + "…")
        XCTAssertEqual(CardText.quoted(String(repeating: "a", count: 299) + "   tail"), String(repeating: "a", count: 299) + "…",
                       "no blank before the dots")
        XCTAssertEqual(CardText.quoted("  短问题\n "), "短问题")
    }

    func testALateAnswerFromHistorySplitsOffTheCutQuestion() {
        let qid = hexId(9)
        let question = String(repeating: "长", count: 400)
        let quoted = CardText.quoted(question)
        let late = jsonText(["id": 3, "kind": "in", "outlet": "app", "via": "app", "clientId": "c-1", "createdAt": 1_792_690_000_000,
                             "text": quoted + "\n留着", "quote": ["target": "question", "id": qid, "index": 0]] as [String: Any])
        let rows = ChatRow.build(timeline: timeline([questionEventJSON(2, questionId: qid, question: question), late]), queue: [], delivered: [])
        guard case let .event(_, display)? = rows.first(where: { $0.id == "event-3" }) else { return XCTFail("rows: \(rows.map(\.id))") }
        XCTAssertEqual(display.quote, quoted)
        XCTAssertEqual(display.text, "留着")
    }

    /// heya's reply to task reports is a line per task saying what it said, the lines in a row one block, each task only
    /// at its newest reply (2026-10-31「主会话现在我都不想看了」); a task's approval
    /// is not in the full record at all, waiting or settled. heya's own card and an ordinary reply stay; settled, a
    /// card is a quiet line.
    func testTaskRepliesAndCardsAreOneLineInTheChat() {
        let reply = jsonText(["id": 5, "kind": "out", "outlet": "app", "type": "reply", "text": "**部署好了**", "createdAt": 1_792_690_000_000,
                              "tasks": [70, "x", -1]] as [String: Any])
        let pair = jsonText(["id": 6, "kind": "out", "outlet": "app", "type": "reply", "text": "两份都核对了。", "createdAt": 1_792_690_000_000,
                             "tasks": [70, 71], "taskLines": [["task": 70, "line": "两份都核对了。"], ["task": 71, "line": "两份都核对了。"],
                                                               ["task": "x", "line": "坏的"]]] as [String: Any])
        let titled = jsonText(["id": 7, "kind": "out", "outlet": "app", "type": "reply", "text": "改好了", "createdAt": 1_792_690_000_000,
                               "tasks": [72]] as [String: Any])
        let chat = jsonText(["id": 8, "kind": "out", "outlet": "app", "type": "reply", "text": "聊天里的话", "createdAt": 1_792_690_000_000] as [String: Any])
        XCTAssertEqual(decodeEvent(reply).tasks, [70], "a malformed number is dropped")
        XCTAssertEqual(decodeEvent(pair).taskLines, [70: "两份都核对了。", 71: "两份都核对了。"], "a malformed line is dropped")
        var context = CardContext()
        context.taskTitles = [70: "仿做网站", 72: "修登录"]
        let events = [approvalEventJSON(2, approvalId: a1, task: 70), approvalEventJSON(3, approvalId: hexId(3)), reply, pair, titled, chat,
                      decisionJSON(9, target: "approval", targetId: a1, status: "approved", text: "✅ 已批准"),
                      decisionJSON(10, target: "approval", targetId: hexId(3), status: "expired")]
        let rows = ChatRow.build(timeline: timeline(Array(events.prefix(6))), queue: [], delivered: [], cards: context)
        XCTAssertFalse(rows.contains { $0.id == "event-2" }, "the task's approval waits in the task, not here")
        let blocks = rows.compactMap { row -> [String]? in
            if case let .taskBlock(_, lines) = row { return lines.map { $0.numbers + " " + $0.sentence } } else { return nil }
        }
        XCTAssertEqual(blocks, [["#70 #71 两份都核对了。", "#72 修登录 · 有新回报"]], "#70's earlier reply leaves the chat")
        XCTAssertTrue(rows.contains { if case let .card(card) = $0 { return card.task == nil } else { return false } }, "heya's own card stays")
        XCTAssertTrue(rows.contains { if case let .event(event, _) = $0 { return event.id == 8 } else { return false } })
        let decided = ChatRow.build(timeline: timeline(events), queue: [], delivered: [], cards: context)
        let lines = decided.compactMap { row -> String? in
            switch row {
            case let .note(id, text, _): return "\(id) \(text)"
            case let .card(card) where !card.state.phase.takesAnswers: return "\(row.id) " + TaskLine.settled(card)
            default: return nil
            }
        }
        XCTAssertEqual(lines, ["event-3 Heya 的审批 · 过期没批，这条命令没有执行"])
        XCTAssertFalse(decided.contains { $0.id == "event-2" }, "settled, the task's approval stays out too")
    }

    /// A settled card says what it was about and how it ended; a task's approval is
    /// not in the full record.
    func testCardLinesSayWhatTheCardWasAbout() {
        func approval(_ id: Int64, _ approvalId: String, summary: String, task: Int? = nil) -> String {
            var info: [String: Any] = ["id": approvalId, "tool": "Bash", "preview": "x", "expiresAt": 1_792_690_600_000, "summary": summary]
            if let task { info["task"] = task }
            return jsonText(["id": id, "kind": "out", "outlet": "app", "type": "approval", "text": "", "createdAt": 1_792_690_000_000,
                             "approval": info] as [String: Any])
        }
        let events = [approval(1, a1, summary: "执行：Reshoot four after-shots", task: 50),
                      approval(2, hexId(3), summary: "关掉任务 #111"),
                      questionEventJSON(3, questionId: q1, question: "先修哪个？\n登录还是支付"),
                      decisionJSON(4, target: "approval", targetId: hexId(3), status: "expired", text: "⌛ 过期没批，这条命令没有执行"),
                      decisionJSON(5, target: "question", targetId: q1, status: "answered", index: 0, text: "✅ 已回答：登录")]
        let rows = ChatRow.build(timeline: timeline(events), queue: [], delivered: [])
        let lines = rows.compactMap { row -> String? in
            switch row {
            case let .note(_, text, _): return text
            case let .card(card) where !card.state.phase.takesAnswers: return TaskLine.settled(card)
            default: return nil
            }
        }
        XCTAssertEqual(lines, ["关掉任务 #111 · 过期没批，这条命令没有执行",
                               "先修哪个？ 登录还是支付 · 已回答：登录"])
    }

    /// A scheduled job's run is a quiet line with its name, not its prompt in a bubble as if the owner had typed it
    ///.
    func testAScheduledJobIsALineWithItsName() {
        let named = jsonText(["id": 1, "kind": "in", "outlet": "discord-home", "via": "schedule", "schedule": " GitHub 每日精选 ",
                              "text": "[定时任务 github_daily] 本条是老板在配置里排好的定时任务。\n1）取当天热门：curl -sL …", "createdAt": 1_792_690_000_000] as [String: Any])
        let bare = inEventJSON(2, text: "[定时任务 x] 跑一下", via: "schedule", outlet: "discord-home")
        let rows = ChatRow.build(timeline: timeline([named, bare]), queue: [], delivered: [])
        XCTAssertEqual(rows.compactMap { row -> String? in if case let .note(_, text, _) = row { return text } else { return nil } },
                       ["定时任务 · GitHub 每日精选", "定时任务"])
        XCTAssertFalse(rows.contains { if case .event = $0 { return true } else { return false } }, "the prompt is not shown as the owner's")
    }

    /// heya's long reply to scheduled jobs shows the start the server picked until the owner opens it; heya's rows carry
    /// no tag of where they went.
    func testALongScheduledReplyShowsItsStart() {
        let digest = jsonText(["id": 1, "kind": "out", "outlet": "discord-home", "type": "reply", "text": "**GitHub 精选**\n\n第一个\n\n第二个",
                               "excerpt": "**GitHub 精选**\n\n第一个", "createdAt": 1_792_690_000_000] as [String: Any])
        let display = EventDisplay.of(decodeEvent(digest))
        XCTAssertEqual(display?.excerpt, "**GitHub 精选**\n\n第一个")
        XCTAssertEqual(display?.text, "**GitHub 精选**\n\n第一个\n\n第二个")
        XCTAssertEqual(display?.tags, [])
        let notice = jsonText(["id": 2, "kind": "out", "outlet": "app", "type": "notice", "text": "x", "excerpt": "y"] as [String: Any])
        XCTAssertNil(EventDisplay.of(decodeEvent(notice))?.excerpt, "only a reply folds")
        XCTAssertNil(decodeEvent(jsonText(["id": 3, "kind": "out", "type": "reply", "text": "x", "excerpt": " "] as [String: Any])).excerpt)
    }

    /// A day starts a new block: the lines under 「今天」 are today's.
    func testTaskBlocksDoNotCrossADay() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Jakarta")!
        // 10-22 23:30 and 10-23 08:00 in Jakarta.
        let night = jsonText(["id": 1, "kind": "out", "type": "reply", "text": "a", "tasks": [1], "createdAt": 1_792_686_600_000] as [String: Any])
        let morning = jsonText(["id": 2, "kind": "out", "type": "reply", "text": "b", "tasks": [2], "createdAt": 1_792_717_200_000] as [String: Any])
        let rows = ChatRow.build(timeline: timeline([night, morning]), queue: [], delivered: [], calendar: calendar,
                                 now: Date(timeIntervalSince1970: 1_792_730_000))
        XCTAssertEqual(rows.map { row -> String in
            switch row {
            case .day: return "day"
            case let .taskBlock(_, lines): return lines.map(\.numbers).joined(separator: ",")
            default: return "?"
            }
        }, ["day", "#1", "day", "#2"])
    }

    func testUsedCountsAsApprovedAndASummaryIsRead() {
        XCTAssertEqual(CardText.outcome(status: "used", text: nil, target: .approval), CardOutcome(status: "used", text: "已批准", positive: true))
        let withSummary = decodeEvent(jsonText(["id": 1, "kind": "out", "outlet": "app", "type": "approval", "text": "",
                                                "approval": ["id": a1, "tool": "Bash", "preview": "npm test",
                                                             "summary": " 运行单元测试 "]] as [String: Any]))
        XCTAssertEqual(withSummary.approval?.summary, "运行单元测试")
        XCTAssertNil(decodeEvent(approvalEventJSON(1, approvalId: a1)).approval?.summary)
        let blank = decodeEvent(jsonText(["id": 1, "kind": "out", "type": "approval", "approval": ["id": a1, "summary": 5]] as [String: Any]))
        XCTAssertNil(blank.approval?.summary, "a summary of the wrong type is ignored")
        XCTAssertEqual(blank.approval?.id, a1)
    }

    func testAnApprovalSaysWhyWhenTheServerDoes() {
        let withWhy = decodeEvent(jsonText(["id": 1, "kind": "out", "outlet": "app", "type": "approval", "text": "",
                                            "approval": ["id": a1, "tool": "Bash", "preview": "rm -rf x", "label": "递归删除",
                                                         "why": " 命中「递归删除」，会把目录连同里面的文件一起删掉 "]] as [String: Any]))
        XCTAssertEqual(withWhy.approval?.why, "命中「递归删除」，会把目录连同里面的文件一起删掉")
        XCTAssertNil(decodeEvent(approvalEventJSON(1, approvalId: a1)).approval?.why, "older servers send none")
        let wrong = decodeEvent(jsonText(["id": 1, "kind": "out", "type": "approval", "approval": ["id": a1, "why": ["x"]]] as [String: Any]))
        XCTAssertNil(wrong.approval?.why, "a why of the wrong type is ignored")
        XCTAssertEqual(wrong.approval?.id, a1)
    }

    func testAGuardRulesNameHeadsItsApproval() {
        func approval(_ extra: [String: Any]) -> [String: Any] {
            ["id": 1, "kind": "out", "outlet": "app", "type": "approval", "text": "",
             "approval": ["id": a1, "tool": "Bash", "preview": "rm -rf build", "expiresAt": 1].merging(extra) { $1 }]
        }
        func item(_ extra: [String: Any]) -> CardItem? {
            ChatRow.card(for: decodeEvent(jsonText(approval(extra))), book: CardBook(timeline: Timeline()), context: CardContext())
        }
        let labelled = item(["label": " 递归删除 ", "summary": "清掉构建目录"])
        XCTAssertEqual(labelled?.title, "递归删除")
        guard case let .approval(info)? = labelled?.content else { return XCTFail("not an approval") }
        XCTAssertEqual(info.label, "递归删除")
        XCTAssertEqual(info.summary, "清掉构建目录")
        XCTAssertEqual(item(["summary": "清掉构建目录"])?.title, "允许执行这条命令？", "no rule: the tool's question")
        XCTAssertEqual(item(["label": "  "])?.title, "允许执行这条命令？", "a blank name counts as none")
        XCTAssertEqual(item(["label": 7])?.title, "允许执行这条命令？", "a name of the wrong type is ignored")
    }

    func testSourceLinesAndTitles() {
        func item(_ json: String, titles: [Int: String] = [:]) -> CardItem? {
            var context = CardContext()
            context.taskTitles = titles
            return ChatRow.card(for: decodeEvent(json), book: CardBook(timeline: Timeline()), context: context)
        }
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1))?.source, "Heya 请你批准")
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1))?.title, "允许执行这条命令？")
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1, tool: "Write"))?.title, "允许修改这个文件？")
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1, tool: "mcp__x"))?.title, "允许使用 mcp__x？")
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1, task: 13))?.source, "任务 #13 请你批准")
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1, task: 13), titles: [13: "修串号"])?.source, "任务 #13 · 修串号")
        XCTAssertEqual(item(questionEventJSON(2, questionId: q1))?.source, "Heya 问你 · 删除")
        XCTAssertEqual(item(questionEventJSON(2, questionId: q1, header: " "))?.source, "Heya 问你")
        XCTAssertEqual(item(questionEventJSON(2, questionId: q1, kind: "plan", question: "## 计划", options: []))?.source, "Heya 请你确认计划")
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1, outlet: "discord-home"))?.state.phase, .open)
        XCTAssertEqual(item(approvalEventJSON(1, approvalId: a1, outlet: "discord-dm"))?.state.phase, .open)
    }

    func testCardsSitWhereTheirEventIsAndOlderEventsStayText() {
        let events = [eventJSON(1), approvalEventJSON(2, approvalId: a1), questionEventJSON(3, questionId: q1),
                      eventJSON(4, text: "rm?", type: "approval"), decisionJSON(5, target: "approval", targetId: a1, status: "approved")]
        let rows = ChatRow.build(timeline: timeline(events), queue: [], delivered: [])
        XCTAssertEqual(rows.filter { !$0.isDay }.map(\.id), ["event-1", "event-2", "event-3", "event-4"], "the decision is not a row")
        guard case let .card(approval) = rows.first(where: { $0.id == "event-2" }),
              case let .card(question) = rows.first(where: { $0.id == "event-3" }),
              case let .event(_, text) = rows.first(where: { $0.id == "event-4" }) else {
            return XCTFail("rows: \(rows.map(\.id))")
        }
        XCTAssertEqual(approval.state.phase, .decided(CardOutcome(status: "approved", text: "已批准", positive: true)))
        XCTAssertEqual(question.state.phase, .open)
        XCTAssertEqual(question.eventId, 3)
        XCTAssertEqual(text.note, "审批", "no structured fields: shown as text")
    }
}
