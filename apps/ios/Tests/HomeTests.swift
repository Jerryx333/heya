import XCTest
@testable import Heya

/// The home page, the task list and a task's page: new fields, grouping, the one sentence, seat states.
@MainActor
final class HomeTests: XCTestCase {
    func testWaitingRowUsesClockAndNoOwnerBadge() throws {
        for state in ["waiting", "done"] {
            let task = try JSONDecoder().decode(TaskSummary.self, from: Data("""
                {"id":42,"status":"running","column":"waiting","displayState":"\(state)","asks":true,"decide":true,
                 "waitingFor":{"title":"Heya 正在问它停在哪"}}
                """.utf8))
            let row = TaskRow(task: task, pill: nil, grouped: true)
            XCTAssertEqual(row.icon, "clock")
            XCTAssertNil(row.rowPill)
            XCTAssertEqual(task.rowDetail(now: .now, grouped: true), "Heya 正在问它停在哪")
        }
    }

    func testTaskRowPrefersServerIconOverColumnFallback() throws {
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":42,"status":"idle","column":"waiting","icon":"spinner"}
            """#.utf8))
        XCTAssertEqual(TaskRow(task: task, pill: nil, grouped: true).icon, "circle.dotted")
    }

    func testUnknownTaskIconFallsBackToColumn() throws {
        for (column, symbol) in [("you", "hand.raised"), ("running", "circle.dotted"), ("waiting", "clock"),
                                 ("done", "checkmark.circle.fill"), ("closed", "stop.circle"),
                                 ("future", "questionmark"), ("", "questionmark")] {
            let task = try JSONDecoder().decode(TaskSummary.self, from: Data("""
                {"id":42,"status":"idle","column":"\(column)","icon":"future"}
                """.utf8))
            XCTAssertEqual(task.rowSymbol, symbol, column)
        }
    }

    func testNeedsCardKeepsHandAndBadge() throws {
        for column in ["running", "waiting", "you"] {
            let task = try JSONDecoder().decode(TaskSummary.self, from: Data("""
                {"id":42,"status":"running","column":"\(column)","icon":"spinner"}
                """.utf8))
            let card = PendingItem(target: .question, id: "q", task: task.id)
            let need = try XCTUnwrap(HomeLists.make(tasks: [task], pending: [card]).needs.first)
            XCTAssertEqual(need.rowSymbol, "hand.raised")
            XCTAssertFalse(need.rowSpinning)
            XCTAssertEqual(need.rowPill, L.home.needsYouStatus)
        }
    }

    func testWaitReasonOnlyChangesRowCopy() throws {
        let payload = Data(#"""
            {"tasks":[
              {"id":1,"column":"running","columnReason":"running","waitReason":{"kind":"auth","machineName":"B"}},
              {"id":2,"column":"you","columnReason":"stuck","waitReason":{"kind":"auth","machineName":"B","stale":true},"activity":{"kind":"you","why":"要去 B 登录 · 状态可能过时"}},
              {"id":3,"column":"waiting","waitReason":{"kind":"external"}},
              {"id":4,"column":"you","columnReason":"card","waitReason":{"kind":"approval"},"activity":{"kind":"you","why":"2 张卡等你批"}}
            ]}
            """#.utf8)
        let tasks = try JSONDecoder().decode(TaskList.self, from: payload).tasks
        let card = PendingItem(target: .approval, id: "4", task: 4)
        let lists = HomeLists.make(tasks: tasks, pending: [card, card])
        XCTAssertEqual(lists.needs.compactMap(\.task).sorted(), [2, 4])
        XCTAssertEqual(lists.needs.first?.word, "2 张卡等你批")
        XCTAssertEqual(lists.needs.last?.word, "要去 B 登录 · 状态可能过时")
        XCTAssertEqual(lists.running.map(\.id), [1])
        XCTAssertEqual(lists.running.first?.waitWord, "要去 B 登录")
        XCTAssertEqual(lists.waiting.first?.waitWord, "等外部")
    }

    func testDeliveryActionsDecodeBothBodyShapes() throws {
        let activity = try JSONDecoder().decode(TaskActivity.self, from: Data(#"""
        {"kind":"you","reason":"undelivered","actions":[
          {"id":"resend","label":"重发","method":"POST","path":"/api/outbox/resolve","messageId":"abcdefghijklmno1","body":{"id":"abcdefghijklmno1","action":"retry"}},
          {"id":"withdraw","label":"撤回","method":"POST","path":"/api/outbox/resolve","messageId":"abcdefghijklmno1","body":{"id":"abcdefghijklmno1","action":"drop"}},
          {"id":"progress","label":"问问进度","method":"POST","path":"/api/tasks/1/messages","body":{"text":"现在进度怎样？"}}
        ]}
        """#.utf8))
        XCTAssertEqual(activity.actions.map(\.id), ["resend", "withdraw", "progress"])
        XCTAssertEqual(activity.actions.first?.body?.id, "abcdefghijklmno1")
        XCTAssertEqual(activity.actions.first { $0.id == "withdraw" }?.body?.action, "drop")
        XCTAssertEqual(activity.actions.last?.body?.text, "现在进度怎样？")
    }

    func testChildUndeliveredStateFollowsColumn() {
        XCTAssertEqual(TaskChild(id: 1, title: "", column: "waiting", reason: "undelivered").state, L.task.childWaiting)
        XCTAssertEqual(TaskChild(id: 1, title: "", column: "you", reason: "undelivered").state, L.task.childUndelivered)
    }

    func testClosedParentUsesColumn() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
        {"tasks":[
          {"id":1,"title":"needs","status":"closed","column":"you"},
          {"id":2,"title":"working","status":"stopped","column":"running"},
          {"id":3,"title":"done","status":"closed","column":"closed"},
          {"id":4,"title":"legacy","status":"closed"}
        ]}
        """#.utf8)).tasks
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(lists.needs.compactMap(\.task), [1])
        XCTAssertEqual(lists.running.map(\.id), [2])
        XCTAssertEqual(Set(lists.closed.map(\.id)), [3, 4])
    }

    func testClosedOrderUsesClosureAndFallsBackForOldTasks() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
        {"tasks":[
          {"id":1,"title":"a","status":"closed","createdAt":100,"reportedAt":500,"closedAt":600},
          {"id":2,"title":"b","status":"stopped","createdAt":200,"reportedAt":300,"closedAt":600},
          {"id":3,"title":"c","status":"closed","createdAt":400,"reportedAt":700},
          {"id":4,"title":"d","status":"closed","createdAt":550,"reportedAt":400,"closedAt":null},
          {"id":5,"title":"e","status":"idle","createdAt":800,"reportedAt":900,"closedAt":600}
        ]}
        """#.utf8)).tasks
        XCTAssertEqual(HomeLists.make(tasks: tasks, pending: []).closed.map(\.id), [3, 2, 1, 4])
        XCTAssertEqual(HomeLists.make(tasks: tasks, pending: [], sort: .created).closed.map(\.id), [4, 3, 2, 1])
        XCTAssertEqual(tasks.map(\.rowAt), [600, 600, 700, 550, 900])
        var later = [TaskSummary(id: 6, title: "later", status: "closed", reportedAt: 100, closedAt: 900),
                     TaskSummary(id: 7, title: "later", status: "closed", reportedAt: 200, closedAt: 800)]
        later[0].later = true; later[1].later = true
        XCTAssertEqual(HomeLists.make(tasks: later, pending: []).later.map(\.id), [7, 6])
        XCTAssertEqual(later[0].rowAt, 100)
    }

    private var models: [ChatModel] = []

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
    }

    /// An idle task that left a build running reads as still running, not standing by.
    func testIdleTaskWithBackgroundCommandsStillRuns() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":3,"title":"t","status":"idle","background":[{"label":"heya-aiw","startedAt":1000},{"label":7},"x",{"label":"tsc","startedAt":"y"}]},
                      {"id":2,"title":"done","status":"idle"},
                      {"id":1,"title":"old","status":"idle","background":"x"}]}
            """#.utf8))
        XCTAssertEqual(tasks.tasks[0].background, [TaskBackground(label: "heya-aiw", startedAt: 1000)], "a malformed entry is dropped")
        XCTAssertTrue(tasks.tasks[0].stillRunning && tasks.tasks[0].looksWorking)
        XCTAssertEqual(tasks.tasks[0].statusLabel, "后台在跑")
        XCTAssertEqual(tasks.tasks[1].background, [], "an older server sends none")
        XCTAssertEqual(tasks.tasks[1].statusLabel, "待命")
        XCTAssertFalse(tasks.tasks[1].looksWorking || tasks.tasks[2].stillRunning)
        let served = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":5,"title":"s","status":"idle","background":[{"kind":"command","label":"开发服务","startedAt":1000,"service":true}]},
                      {"id":4,"title":"b","status":"idle","background":[{"kind":"command","label":"开发服务","startedAt":1000,"service":true},{"label":"tsc","startedAt":2000}]}]}
            """#.utf8))
        XCTAssertFalse(served.tasks[0].stillRunning, "a server it left up is no work under way ")
        XCTAssertTrue(served.tasks[1].stillRunning)

        let now = Date(timeIntervalSince1970: 1 + 31 * 60)
        XCTAssertEqual(TaskBackgroundText.make(tasks.tasks[0], now: now), "后台在跑 1 个：heya-aiw 31 分")
        XCTAssertNil(TaskBackgroundText.make(tasks.tasks[1], now: now))
        XCTAssertEqual(TaskBackgroundText.elapsed(9_000), "9 秒")
        XCTAssertEqual(TaskBackgroundText.elapsed(7_200_000), "2 小时")
        XCTAssertEqual(TaskBackgroundText.elapsed(7_500_000), "2 小时 5 分")
    }

    /// What waits on the owner or failed, then what runs or has a new report, then what stands by, then the rest
    ///.
    func testTasksNeedingTheOwnerComeFirst() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":1,"title":"a","status":"closed","dir":"x","displayState":"done"},
                      {"id":2,"title":"b","status":"idle","dir":"x","displayState":"done"},
                      {"id":3,"title":"c","status":"running","dir":"x","displayState":"working"},
                      {"id":4,"title":"d","status":"idle","dir":"x","displayState":"done","background":[{"label":"tsc","startedAt":1}]},
                      {"id":5,"title":"e","status":"idle","dir":"x","displayState":"done","latestReport":"task:5:2","unseen":true},
                      {"id":6,"title":"f","status":"running","dir":"y","displayState":"waiting"},
                      {"id":7,"title":"g","status":"idle","dir":"x","displayState":"error","unseen":"x"},
                      {"id":8,"title":"h","status":"idle","dir":"z"}]}
            """#.utf8))
        XCTAssertEqual(tasks.tasks[4].latestReportId, "task:5:2")
        XCTAssertFalse(tasks.tasks[6].unseen, "a malformed flag reads as seen")
        XCTAssertEqual(tasks.tasks.map(\.attention), [nil, nil, nil, nil, "新回报", "需要你", "出错", nil])
    }

    /// An idle task whose plan is not all ticked reads waiting  but asks nothing of the owner: not in Needs
    /// you, not on the badge, its row says Waiting as the Mac's group; one that also asks to decide still needs you.
    func testAnUnfinishedPlanIsNotNeedsYou() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":1,"title":"a","status":"idle","dir":"x","displayState":"waiting","incomplete":true},
                      {"id":2,"title":"b","status":"running","dir":"x","displayState":"waiting"},
                      {"id":3,"title":"c","status":"idle","dir":"x","displayState":"waiting","incomplete":true,"decide":true},
                      {"id":4,"title":"d","status":"idle","dir":"x","displayState":"waiting","incomplete":"x"}]}
            """#.utf8)).tasks
        XCTAssertEqual(tasks.map(\.incomplete), [true, false, true, false], "a malformed flag reads as false")
        XCTAssertEqual(tasks.map(\.needsOwner), [false, true, true, true])
        XCTAssertTrue(tasks[0].planUnfinished)
        XCTAssertEqual(tasks[0].statusWord, "等待中")
        XCTAssertNil(tasks[0].attention)
        XCTAssertEqual(HomeLists.make(tasks: tasks, pending: []).needs.compactMap(\.task).sorted(), [2, 3, 4])
    }

    ///: a child's row opens in place on its parent's page to how far it got, what it does, where it is stuck
    /// and on which computer; with none of those, its word. A malformed plan is left out, not the child.
    func testAChildRowOpensToItsDetail() throws {
        let children = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":893,"title":"p","status":"idle","children":[
              {"id":909,"title":"上线验收","column":"you","reason":"card","plan":{"done":1,"total":4},"step":"等你批一条命令","stuck":"卡在审批卡上","machine":"example-mac-b"},
              {"id":905,"title":"写测试","column":"done","reason":"done"},
              {"id":912,"title":"整理文档","column":"running","reason":"running","plan":{"done":"x"},"step":""}]}
            """#.utf8)).children
        XCTAssertEqual(children.map(\.id), [909, 905, 912])
        XCTAssertEqual(children[0].detail, ["做到第 1/4 步", "等你批一条命令", "卡在审批卡上", "在 example-mac-b 上"])
        XCTAssertEqual(children[1].detail, ["做完了"])
        XCTAssertNil(children[2].plan)
        XCTAssertEqual(children[2].detail, ["进行中"])
    }

    ///: a row says how far its plan got; a listed subtask's card goes under its row, the task's own and an
    /// unlisted subtask's stay by themselves, and each card is in one place only.
    func testAChildsCardIsUnderItsRow() throws {
        let children = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":893,"title":"p","status":"idle","children":[
              {"id":909,"title":"上线验收","column":"you","reason":"card","plan":{"done":4,"total":6}},
              {"id":905,"title":"写测试","column":"done","reason":"done"}]}
            """#.utf8)).children
        XCTAssertEqual(children.map(\.progress), ["4/6", nil])
        let items = try JSONDecoder().decode(PendingList.self, from: Data(#"""
            {"items":[
              {"target":"approval","id":"own","task":893,"approval":{"id":"own","tool":"Bash","summary":"x","task":893}},
              {"target":"approval","id":"listed","task":893,"child":909,"approval":{"id":"listed","tool":"Bash","summary":"x","task":909}},
              {"target":"approval","id":"old","task":893,"approval":{"id":"old","tool":"Bash","summary":"x","task":909}},
              {"target":"question","id":"q","index":0,"task":893,"child":915,"question":{"id":"q","questions":[]}}]}
            """#.utf8)).items
        XCTAssertEqual(items.map(\.child), [nil, 909, 909, 915], "an approval names its subtask when the item does not")
        let parted = PendingItem.part(items, listed: Set(children.map(\.id)))
        XCTAssertEqual(parted.alone.map(\.id), ["own", "q"], "an unlisted subtask's card is not lost")
        XCTAssertEqual(parted.under.mapValues { $0.map(\.id) }, [909: ["listed", "old"]])
        XCTAssertEqual(parted.alone.count + parted.under.values.joined().count, items.count, "each card once")
        XCTAssertTrue(PendingItem.part(items, listed: []).under.isEmpty, "no subtasks: every card by itself")
    }

    ///,,: the board has four fixed groups; a closed child is in 做完了; a card says why it is in
    /// 轮到你 and ages from 15 minutes (gray) and 30 (the accent), only while 在做 with nothing running; a card in 轮到你
    /// with nothing more to say says 等你批, as the Mac's. Background work says what runs instead (    ///).
    func testTheBoardGroupsAndAgesChildren() throws {
        let now = 1_800_000_000_000 as Int64
        func ago(_ minutes: Int) -> Int64 { now - Int64(minutes) * 60_000 }
        let children = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":893,"title":"p","status":"idle","children":[
              {"id":909,"title":"上线验收","column":"you","reason":"card","machine":"example-mac-b","lastActionAt":\#(ago(5))},
              {"id":912,"title":"整理文档","column":"running","reason":"asking","machine":"example-mac-a","lastActionAt":\#(ago(18))},
              {"id":915,"title":"对账脚本","column":"waiting","reason":"scheduled","machine":"example-mac-a","lastActionAt":\#(ago(32))},
              {"id":905,"title":"写测试","column":"done","reason":"done"},
              {"id":916,"title":"旧子任务","column":"closed","reason":"closed"}]}
            """#.utf8)).children
        XCTAssertEqual(children.map(\.boardLane), ["you", "running", "waiting", "done", "done"], "a closed child is done")
        XCTAssertEqual(children.map(\.boardWord), ["等你批", "在做", "在等别的", "做完了", "做完了"])
        let counts = TaskBoardCounts(children: children)
        XCTAssertEqual(counts, TaskBoardCounts(you: 1, running: 1, waiting: 1, done: 2))
        XCTAssertEqual(counts.total, 5)
        let nowDate = Date(timeIntervalSince1970: Double(now) / 1000)
        XCTAssertNil(children[0].boardQuiet(now: nowDate), "轮到你 says no quiet time")
        XCTAssertEqual(children[1].boardQuiet(now: nowDate)?.text, "18 分钟没动静")
        XCTAssertEqual(children[1].boardQuiet(now: nowDate)?.stuck, false)
        XCTAssertNil(children[2].boardQuiet(now: nowDate), "在等别的 says no quiet time")
        XCTAssertNil(children[3].boardQuiet(now: nowDate), "做完了 says none")
        XCTAssertNil(children[4].boardQuiet(now: nowDate), "no time from an older heya")
        let young = try JSONDecoder().decode(TaskChild.self, from: Data(#"""
            {"id":1,"title":"a","column":"running","reason":"asking","lastActionAt":\#(ago(14))}
            """#.utf8))
        XCTAssertNil(young.boardQuiet(now: nowDate), "under 15 minutes says nothing")
        let old = try JSONDecoder().decode(TaskChild.self, from: Data(#"""
            {"id":1,"title":"a","column":"running","reason":"asking","lastActionAt":\#(ago(125))}
            """#.utf8))
        XCTAssertEqual(old.boardQuiet(now: nowDate)?.text, "卡住 2 小时", "an hour or more reads in hours")
        XCTAssertEqual(old.boardQuiet(now: nowDate)?.stuck, true)
        // Nothing running: a turn under way is not quiet, and background work says what runs.
        let working = try JSONDecoder().decode(TaskChild.self, from: Data(#"""
            {"id":1,"title":"a","column":"running","reason":"running","lastActionAt":\#(ago(125))}
            """#.utf8))
        XCTAssertNil(working.boardQuiet(now: nowDate), "a turn under way is not quiet")
        let background = try JSONDecoder().decode(TaskChild.self, from: Data(#"""
            {"id":1,"title":"a","column":"running","reason":"background","lastActionAt":\#(ago(125)),
             "background":[{"kind":"agent","label":"codex 复审","startedAt":\#(ago(3))}]}
            """#.utf8))
        XCTAssertNil(background.boardQuiet(now: nowDate), "background says what runs, not quiet")
        XCTAssertEqual(background.boardBackground(now: nowDate), "后台在跑：codex 复审 · 3 分")
    }

    ///  review: whether a task moves is the server's own fact, not inferred from the now line: a turn under way
    /// that also waits on a card still marks its plan 进行中. An older server without moving (with or without
    /// activity) goes by its status and background, never the now line's kind.
    func testMovingIsTheServersOwnFact() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[
              {"id":1,"title":"a","status":"idle","activity":{"kind":"you","reason":"card","moving":true}},
              {"id":2,"title":"b","status":"idle","activity":{"kind":"child","moving":false}},
              {"id":3,"title":"c","status":"idle","activity":{"kind":"quiet","minutes":5,"stuck":false,"moving":false}},
              {"id":4,"title":"d","status":"running","background":[{"label":"tsc","startedAt":1}]},
              {"id":5,"title":"e","status":"idle","activity":{"kind":"working"}},
              {"id":6,"title":"f","status":"running","activity":{"kind":"you","reason":"card"}}]}
            """#.utf8)).tasks
        XCTAssertEqual(tasks.map(\.moving), [true, false, false, true, false, true],
                       "the server's moving first, then status and background")
    }

    ///  review: nothing running, no background work, not done, under 15 minutes: it stopped, it is not working.
    func testTheNowLineSaysStoppedUnderFifteenMinutes() throws {
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":1,"title":"a","status":"idle","activity":{"kind":"quiet","minutes":5,"stuck":false}}
            """#.utf8))
        XCTAssertEqual(TaskNowText.make(task, now: Date()), "停下 5 分")
        let stuck = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":1,"title":"a","status":"idle","activity":{"kind":"quiet","minutes":35,"stuck":true}}
            """#.utf8))
        XCTAssertEqual(TaskNowText.make(stuck, now: Date()), "卡住 35 分")
    }

    ///: a child's 要你定 / 要你做 goes to its parent first, so it is in 在等别的 but its card
    /// still says 在问主任务; another child there says the group's name.
    func testChildOwnerQuestionState() {
        for (reason, word) in [("decide", "要你定"), ("do", "要你做"), ("reopened", "重新打开了")] {
            let child = TaskChild(id: 1, title: "a", column: "you", reason: reason)
            XCTAssertEqual(child.state, word)
            XCTAssertEqual(child.boardWord, word)
            XCTAssertTrue(child.needsOwner)
        }
        XCTAssertEqual(TaskChild(id: 1, title: "a", reason: "decide").state, "在问主任务")
        XCTAssertEqual(TaskChild(id: 1, title: "a", reason: "reopened").state, "做完了")
    }

    func testAChildAskingItsParentWaitsInTheWaitingGroup() throws {
        func child(_ json: String) throws -> TaskChild {
            try JSONDecoder().decode(TaskChild.self, from: Data(json.utf8))
        }
        let decide = try child(#"{"id":1,"title":"a","column":"waiting","reason":"decide"}"#)
        let does = try child(#"{"id":2,"title":"b","column":"waiting","reason":"do"}"#)
        let scheduled = try child(#"{"id":3,"title":"c","column":"waiting","reason":"scheduled"}"#)
        XCTAssertEqual([decide, does, scheduled].map(\.boardLane), ["waiting", "waiting", "waiting"])
        XCTAssertEqual([decide, does, scheduled].map(\.boardWord), ["在问主任务", "在问主任务", "在等别的"])
        XCTAssertEqual([decide, does, scheduled].map(\.state), ["在问主任务", "在问主任务", "在等别的"])
        XCTAssertFalse(decide.needsOwner, "asking its parent is not asking the owner")
        XCTAssertFalse(does.needsOwner)
    }

    ///: the folded line names the groups that have any, in board order; a listed parent's row counts its
    /// direct children, done including closed.
    func testTheBoardFoldedLineAndACountedRow() throws {
        XCTAssertEqual(TaskBoard.foldedParts(TaskBoardCounts(you: 1, running: 2, waiting: 0, done: 1)),
                       ["轮到你 1", "在做 2", "做完了 1"])
        XCTAssertEqual(TaskBoard.foldedParts(TaskBoardCounts()), [])
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(#"""
            {"id":20,"title":"p","status":"idle","childCounts":{"you":1,"running":1,"waiting":1,"done":2,"total":5}}
            """#.utf8))
        XCTAssertEqual(task.childCounts, TaskChildCounts(you: 1, running: 1, waiting: 1, done: 2, total: 5))
        XCTAssertEqual(TaskBoardCounts(task.childCounts!).done, 2)
        let total = try JSONDecoder().decode(TaskChildCounts.self, from: Data(#"{"you":1,"running":0,"waiting":0,"done":1}"#.utf8))
        XCTAssertEqual(total.total, 2, "total is the four groups when the server leaves it out")
        let malformed = try? JSONDecoder().decode(TaskChildCounts.self, from: Data(#"{"you":1,"running":"x","waiting":0,"done":1}"#.utf8))
        XCTAssertNil(malformed, "a malformed count is left out, not the task")
    }

    ///: a child opened from anywhere is its parent's page; Back never shows that page twice.
    func testAChildsPageIsItsParents() {
        XCTAssertEqual(HomeRoute.toParent([.task(909)], child: 909, parent: 893), [.task(893)])
        XCTAssertEqual(HomeRoute.toParent([.highlights, .task(909)], child: 909, parent: 893), [.highlights, .task(893)])
        XCTAssertEqual(HomeRoute.toParent([.task(893), .task(909)], child: 909, parent: 893), [.task(893)], "the parent's page right under it")
        XCTAssertEqual(HomeRoute.toParent([.task(1)], child: 909, parent: 893), [.task(1)], "not in the path: nothing moves")
        let once = HomeRoute.toParent([.task(909)], child: 909, parent: 893)
        XCTAssertEqual(HomeRoute.toParent(once, child: 909, parent: 893), once, "firing again changes nothing")
    }

    ///,,: with the server's column the four groups are its; only 需要你 counts; a finished report
    /// not opened is under New reports below it until read, one still 进行中 stays there; without a column the old rules hold.
    /// 在等别的 says when it looks again, then what for.
    func testAWaitingRowSaysWhenItLooksAgain() throws {
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(identifier: "UTC")!
        let now = Date(timeIntervalSince1970: 1_794_744_000) // 2026-11-15 12:00 UTC
        let ms = { (hours: Double) in Int64((now.timeIntervalSince1970 + hours * 3600) * 1000) }
        func line(_ wait: String) throws -> String? {
            let json = #"{"id":4,"title":"t","status":"idle","column":"waiting","columnReason":"scheduled","waitingFor":\#(wait)}"#
            return try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8)).waitingLine(now: now, calendar: calendar)
        }
        XCTAssertEqual(try line(#"{"title":"看回信","at":\#(ms(8))}"#), "今天 20:00 再看 · 看回信")
        XCTAssertEqual(try line(#"{"title":"看回信","at":\#(ms(32))}"#), "明天 20:00 再看 · 看回信")
        XCTAssertEqual(try line(#"{"title":"看回信","at":\#(ms(9 * 24 + 2))}"#), "11-24 14:00 再看 · 看回信")
        XCTAssertEqual(try line(#"{"title":"看回信","after":876}"#), "等 #876 做完 · 看回信")
        XCTAssertNil(try line("null"))
    }

    func testWaitingRowPrefersScheduleToExternalReason() throws {
        let json = #"{"id":4,"column":"waiting","columnReason":"scheduled","waitReason":{"kind":"external"},"waitingFor":{"title":"看回信","after":876}}"#
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
        for grouped in [true, false] {
            XCTAssertEqual(task.rowDetail(now: Date(), grouped: grouped), "等 #876 做完 · 看回信")
        }
        let unscheduled = try JSONDecoder().decode(TaskSummary.self, from: Data(
            #"{"id":4,"column":"waiting","waitReason":{"kind":"external"}}"#.utf8))
        XCTAssertEqual(unscheduled.rowDetail(now: Date(), grouped: true), L.home.waitExternal)
    }

    func testRunningParentNamesTheFailedChild() throws {
        let json = #"{"id":893,"title":"跨机派单","status":"running","displayState":"waiting","column":"you","columnReason":"error","activity":{"kind":"you","reason":"error","why":"子任务 #909 出错了","who":{"id":909,"title":"上线验收"}}}"#
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
        let need = try XCTUnwrap(HomeLists.make(tasks: [task], pending: []).needs.first)
        XCTAssertFalse(need.failed)
        XCTAssertEqual(need.word, "子任务 #909 出错了")
        XCTAssertEqual(need.detail, "上线验收")
    }

    func testTheServersColumnsGroupTheTasks() throws {
        func decode(_ json: String) throws -> [TaskSummary] { try JSONDecoder().decode(TaskList.self, from: Data(json.utf8)).tasks }
        let row = { (id: Int, column: String, reason: String, unseen: Bool) in
            #"{"id":\#(id),"title":"t\#(id)","status":"idle","dir":"x","displayState":"\#(reason == "error" ? "error" : "done")","unseen":\#(unseen),"latestReport":"r\#(id)","reportedAt":\#(id),"column":"\#(column)","columnReason":"\#(reason)"}"#
        }
        let tasks = try decode(#"{"tasks":["# + [row(1, "you", "halfway", true), row(2, "you", "error", false), row(3, "running", "asking", true),
                                                   row(4, "waiting", "scheduled", false), row(5, "done", "done", false), row(6, "done", "done", true),
                                                   row(7, "waiting", "scheduled", true)]
            .joined(separator: ",") + "]}")
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(lists.needs.compactMap(\.task).sorted(), [1, 2], "the badge is Needs you's count")
        XCTAssertEqual(lists.needs.first { $0.task == 1 }?.word, "停了没说原因")
        XCTAssertEqual(lists.needs.first { $0.task == 2 }?.failed, true)
        XCTAssertEqual(lists.needs.first { $0.task == 1 }?.unread, true)
        XCTAssertEqual(lists.reports.map(\.id), [7, 6], "the finished unread, out of the badge")
        XCTAssertEqual(lists.running.map(\.id), [3])
        XCTAssertEqual(tasks[2].underwayLine(now: .now), "Heya 在问它停在哪")
        XCTAssertEqual(lists.waiting.map(\.id), [4])
        XCTAssertEqual(lists.done.map(\.id), [5])
        // Read: the finished one goes down to 做完了, 需要你 keeps what waits on the owner.
        let read = try decode(#"{"tasks":["# + [row(1, "you", "halfway", false), row(6, "done", "done", false)].joined(separator: ",") + "]}")
        let after = HomeLists.make(tasks: read, pending: [])
        XCTAssertEqual(after.needs.compactMap(\.task), [1])
        XCTAssertEqual(after.done.map(\.id), [6])
        XCTAssertTrue(after.reports.isEmpty)
        // An older server: as before, the unread under New reports and the waiting one in Needs you.
        let old = try decode(#"{"tasks":[{"id":7,"title":"a","status":"idle","dir":"x","displayState":"done","unseen":true,"latestReport":"r"},{"id":8,"title":"b","status":"idle","dir":"x","displayState":"waiting"}]}"#)
        let before = HomeLists.make(tasks: old, pending: [])
        XCTAssertEqual(before.reports.map(\.id), [7])
        XCTAssertEqual(before.needs.compactMap(\.task), [8])
        XCTAssertTrue(before.waiting.isEmpty)
    }

    ///: a parent whose own turn ended but whose child is still at work reads 进行中, and its row says which
    /// child and what that child is doing, not its own 做完了.
    func testAChildAtWorkSaysSoInItsParentsRow() throws {
        func decode(_ json: String) throws -> TaskSummary {
            try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
        }
        let withStep = try decode(#"{"id":1042,"title":"P","status":"idle","displayState":"done","column":"running","columnReason":"child","childRunning":{"id":1041,"title":"改 iPhone 任务行","step":"跑测试"}}"#)
        XCTAssertEqual(withStep.underwayLine(now: .now), "子任务在跑 · 改 iPhone 任务行 · 跑测试")
        let withoutStep = try decode(#"{"id":1042,"title":"P","status":"idle","column":"running","columnReason":"child","childRunning":{"id":1041,"title":"改 iPhone 任务行"}}"#)
        XCTAssertEqual(withoutStep.underwayLine(now: .now), "子任务在跑 · 改 iPhone 任务行")
        let waiting = try decode(#"{"id":1042,"title":"P","status":"idle","column":"running","columnReason":"child","childRunning":{"id":1041,"title":"评审","column":"waiting","step":"旧步骤"}}"#)
        XCTAssertEqual(waiting.underwayLine(now: .now), "子任务在等别的 · 评审")
        L.with(.en) { XCTAssertEqual(withoutStep.underwayLine(now: .now), "Subtask running · 改 iPhone 任务行") }
        // No child with it: its own word stands, as before.
        let alone = try decode(#"{"id":1043,"title":"Q","status":"idle","column":"done","columnReason":"done"}"#)
        XCTAssertEqual(alone.underwayLine(now: .now), "已完成")
    }

    func testOwnerItemAppearsInNeedsYouCardDetail() throws {
        let json = #"{"id":893,"title":"账户授权","status":"idle","displayState":"waiting","column":"you","columnReason":"do","activity":{"kind":"you","reason":"do","why":"子任务 #909 请打开手机扫码登录。","who":{"id":909,"title":"设备登录"}}}"#
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
        let need = HomeLists.make(tasks: [task], pending: []).needs.first
        XCTAssertEqual(need?.detail, "子任务 #909 请打开手机扫码登录。")
        XCTAssertEqual(need?.word, L.home.doStatus)
    }

    ///: a parent a child waits on is in Needs you saying which child and why; its page lists its children,
    /// a child's names its parent; a malformed child is dropped, not the task.
    func testAChildPutsItsParentInNeedsYou() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":893,"title":"a","status":"idle","dir":"x","displayState":"waiting","childNeeds":[{"id":909,"title":"b","reason":"card"},{"id":"x"}]},
                      {"id":894,"title":"c","status":"idle","dir":"x","displayState":"waiting","parent":893,
                       "children":[{"id":1,"title":"d","column":"done","reason":"done"},{"id":2,"title":"e","column":"waiting","reason":"decide"},{"id":3,"title":"f","column":"you","reason":"error"},{"id":4,"title":"g","column":"you","reason":"decide"}]}]}
            """#.utf8)).tasks
        XCTAssertEqual(tasks[0].childNeeds, [TaskChild(id: 909, title: "b", reason: "card")])
        XCTAssertEqual(tasks[1].parent, 893)
        XCTAssertEqual(tasks[1].children.map(\.state), ["做完了", "在问主任务", "出错", "要你定"])
        XCTAssertEqual(tasks[1].children.map(\.needsOwner), [false, false, true, true])
        let need = HomeLists.make(tasks: tasks, pending: []).needs.first { $0.task == 893 }
        XCTAssertEqual(need?.detail, "子任务 #909：等你批")
    }

    /// A report said on the way, with an agent the turn started still running and nothing asked, is no new report
    /// yet: the task stays in Running until that ends.
    func testAnInterimReportIsNotANewReport() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":1,"title":"a","status":"idle","dir":"x","displayState":"done","latestReport":"task:1:1","unseen":true,
                       "background":[{"kind":"agent","label":"查代码","startedAt":1}]},
                      {"id":2,"title":"b","status":"idle","dir":"x","displayState":"done","latestReport":"task:2:1","unseen":true,"decide":true,
                       "background":[{"kind":"agent","label":"查代码","startedAt":1}]},
                      {"id":3,"title":"c","status":"idle","dir":"x","displayState":"done","latestReport":"task:3:1","unseen":true,
                       "background":[{"label":"dev server","startedAt":1,"service":true}]},
                      {"id":4,"title":"d","status":"idle","dir":"x","displayState":"done","latestReport":"task:4:1","unseen":true}]}
            """#.utf8)).tasks
        XCTAssertEqual(tasks.map(\.interim), [true, false, false, false])
        XCTAssertEqual(tasks.map(\.unread), [false, true, true, true])
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(Set(lists.reports.map(\.id)), [3, 4], "the interim one is not under New reports")
        XCTAssertEqual(lists.needs.compactMap(\.task), [2], "one that asks is in Needs you whatever still runs")
        XCTAssertNil(tasks[0].attention)
        XCTAssertTrue(tasks[0].underway)
    }

    /// Within a rank, the task that moved last comes first: by its latest report, else its start, the time its row
    /// shows.:, just started, sat under last night's reports, whose rows
    /// read as their start time.
    func testTheListGoesByWhenEachTaskLastMoved() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":131,"title":"a","status":"running","dir":"tasks","createdAt":1100},
                      {"id":130,"title":"b","status":"idle","dir":"tasks","createdAt":200,"reportedAt":1000,"unseen":true},
                      {"id":127,"title":"c","status":"idle","dir":"tasks","createdAt":150,"reportedAt":700,"unseen":true},
                      {"id":123,"title":"d","status":"idle","dir":"tasks","createdAt":140,"reportedAt":400},
                      {"id":111,"title":"e","status":"idle","dir":"tasks","createdAt":100,"reportedAt":500,"unseen":true},
                      {"id":97,"title":"f","status":"idle","dir":"tasks","createdAt":50,"reportedAt":600},
                      {"id":96,"title":"g","status":"running","dir":"tasks","createdAt":40,"reportedAt":null},
                      {"id":95,"title":"h","status":"closed","dir":"tasks","createdAt":30,"reportedAt":300},
                      {"id":94,"title":"i","status":"closed","dir":"tasks","createdAt":160,"reportedAt":"x"},
                      {"id":93,"title":"j","status":"closed","dir":"tasks","createdAt":160}]}
            """#.utf8))
        XCTAssertEqual(tasks.tasks[1].reportedAt, 1000)
        XCTAssertNil(tasks.tasks[8].reportedAt, "a malformed time reads as none")
        XCTAssertEqual(tasks.tasks.map(\.lastAt), [1100, 1000, 700, 400, 500, 600, 40, 300, 160, 160])
        XCTAssertNil(TaskSummary(id: 1, title: "old server").lastAt)
    }

    func testDecodingTheNewFieldsLeniently() throws {
        let status = try JSONDecoder().decode(SeatStatusList.self, from: Data(#"""
            {"seats":[{"name":"codex","state":"working","working":2,"error":null,"errorAt":null,"until":null,"future":1},
                      {"name":"qoder","state":"error","working":0,"error":"503","errorAt":1792690000000,"until":null},
                      {"name":"doubao","state":"paused","working":"x","until":1792693600000},
                      {"name":"next","state":"sleeping"},{"state":"working"}],"dispatch":{"off":false,"until":null}}
            """#.utf8))
        XCTAssertEqual(status.seats.map(\.name), ["codex", "qoder", "doubao", "next"], "an entry without a name is dropped")
        XCTAssertEqual(status.seats[0], SeatStatus(name: "codex", state: .working, working: 2))
        XCTAssertEqual(status.seats[1].error, "503")
        XCTAssertEqual(status.seats[2].working, 0)
        XCTAssertEqual(status.seats[2].until, 1_792_693_600_000)
        XCTAssertEqual(status.seats[3].state, .idle, "a state from a later server reads as idle")
        XCTAssertFalse(status.seats[0].disabled || status.seats[0].switchable, "an older server: on, not switchable")
        let switched = try JSONDecoder().decode(SeatStatusList.self, from: Data(#"{"seats":[{"name":"codex","state":"idle","disabled":true,"switchable":true},{"name":"opus","state":"idle","disabled":"x","switchable":null}]}"#.utf8))
        XCTAssertEqual(switched.seats[0], SeatStatus(name: "codex", state: .idle, disabled: true, switchable: true))
        XCTAssertEqual(switched.seats[1], SeatStatus(name: "opus", state: .idle))

        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":3,"title":"t","status":"running","dir":"heya","kind":"codex","seat":"codex","step":{"summary":"运行 npm test","at":1}},
                      {"id":2,"title":"old","status":"closed","kind":"claude","seat":null,"step":null}]}
            """#.utf8))
        XCTAssertEqual(tasks.tasks[0].seat, "codex")
        XCTAssertEqual(tasks.tasks[0].step?.summary, "运行 npm test")
        XCTAssertNil(tasks.tasks[1].seat)
        XCTAssertEqual(tasks.tasks[1].seatKey, "claude", "a task from before seats goes by its kind")

        let pending = try JSONDecoder().decode(PendingList.self, from: Data(#"""
            {"items":[{"target":"question","id":"q","index":0,"task":7,"question":{"id":"q","index":0,"kind":"ask","item":{"question":"选哪个？","options":[]}}},
                      {"target":"approval","id":"a","approval":{"id":"a","tool":"Bash","preview":"rm","task":9}},
                      {"target":"approval","id":"b","approval":{"id":"b","tool":"Bash","preview":"ls"}}]}
            """#.utf8))
        XCTAssertEqual(pending.items.map(\.task), [7, 9, nil], "an older server's approval still names its task")

        let detail = try JSONDecoder().decode(TaskDetail.self, from: Data(#"""
            {"task":{"id":1,"title":"t","status":"idle"},"timeline":[{"kind":"heya","at":1,"text":"做吧"},
             {"kind":"report","at":2,"text":"第一版","changes":"heya 核对的改动（heya）：1 个文件，+1 −0\n- a.ts +1 −0"},
             {"kind":"report","at":3,"text":"第二版"}]}
            """#.utf8))
        XCTAssertNil(detail.timeline[0].changes)
        XCTAssertEqual(detail.latestReport?.text, "第二版")
    }

    func testSeatAvatarFallbacks() {
        XCTAssertEqual(SeatAvatar.label(for: "claude", table: []), "Claude")
        XCTAssertEqual(SeatAvatar.letter("opus"), "O")
        XCTAssertEqual(SeatAvatar.letter("豆包"), "豆")
        XCTAssertEqual(SeatAvatar.letter("  "), "?")
    }

    func testSeatShortNames() throws {
        let list = try JSONDecoder().decode(SeatsResponse.self, from: Data(#"""
            {"seats":[{"name":"codex","label":"Codex · gpt-6.1-sol","short":"Codex","adapter":"codex","model":"gpt-6.1-sol","effort":null,
                       "cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},
                      {"name":"codex-sol","label":"Codex 只读 · gpt-6.1-sol","short":null,"adapter":"codex","model":null,"effort":null,
                       "cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},
                      {"name":"doubao","label":"豆包","adapter":"aiw","model":null,"effort":null,
                       "cost":"free","private":false,"canMain":false,"canLead":false,"local":false}],
             "main":null,"roles":{"write":[],"review":[],"draft":[]}}
            """#.utf8))
        XCTAssertEqual(list.seats.map(\.shortName), ["Codex", "Codex 只读", "豆包"], "the short name, else the label before its model")
        XCTAssertEqual(SeatAvatar.label(for: "codex-sol", table: list.seats), "Codex 只读")
    }

    func testApprovalCardsShowTheCommandOrPlainLinesNeverJSON() throws {
        let event = try JSONDecoder().decode(ApprovalInfo.self, from: Data(#"""
            {"id":"a","tool":"Bash","preview":"要删除（删了找不回来）：\n- /tmp/x\nrm -rf /tmp/x","expiresAt":1,
             "command":"rm -rf /tmp/x","detail":"要删除（删了找不回来）：\n- /tmp/x"}
            """#.utf8))
        XCTAssertEqual(ApprovalBody(event), ApprovalBody(command: "rm -rf /tmp/x", lines: ["要删除（删了找不回来）：", "- /tmp/x"]))
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "w", tool: "Write", preview: "写入 /a（共 2 行）\na\nb", detail: "写入 /a（共 2 行）")),
                       ApprovalBody(lines: ["写入 /a（共 2 行）"]))
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "c", tool: "Bash", preview: "ls", command: "ls", detail: "")),
                       ApprovalBody(command: "ls"), "an empty detail means nothing more to say")
        // What a step sends keeps a line's leading spaces; trailing ones and blank lines go.
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "s", tool: "Bash", preview: "x", detail: "内容：第一行\n  缩进的一行  \n\n")),
                       ApprovalBody(lines: ["内容：第一行", "  缩进的一行"]))

        // Older servers: JSON from light mode becomes the command or one line per argument.
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "j", tool: "Bash", preview: #"{"command":" git push origin ios-home ","description":"推"}"#)),
                       ApprovalBody(command: "git push origin ios-home"))
        let args = ApprovalBody(ApprovalInfo(id: "k", tool: "send", preview: #"{"to":"a@b","body":"你好\n  再见","n":3,"ok":true,"o":{"x":1},"a":"1","b":"2","c":"3"}"#))
        XCTAssertEqual(args.command, nil)
        XCTAssertEqual(args.lines, ["a：1", "b：2", "body：你好 再见", "c：3", "n：3", "o：{\"x\":1}", "…另有 2 项"])
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "t", tool: "send", preview: #"{"to":"a@b","body":"cut off"#)), ApprovalBody(),
                       "JSON cut at 500 characters shows nothing; the summary says what the step is")
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "p", tool: "Bash", preview: "\ngit status\n")), ApprovalBody(command: "git status"),
                       "an older laid-out text stays as it was, in the command block")
        XCTAssertEqual(ApprovalBody(ApprovalInfo(id: "e", tool: "Read")), ApprovalBody())

        XCTAssertFalse(ApprovalBody.isLong("git status"))
        XCTAssertTrue(ApprovalBody.isLong("git push origin ios-home --force-with-lease"))
        XCTAssertTrue(ApprovalBody.isLong("a\nb"))
    }

    func testSeatStateWords() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Bangkok")!
        let now = Date(timeIntervalSince1970: 1_792_670_400) // 2026-10-22 19:00 +07
        let at = { (hours: Double) in Int64((now.timeIntervalSince1970 + hours * 3600) * 1000) }
        XCTAssertEqual(SeatStatus(name: "a", state: .working, working: 3).stateText, "干活中 · 3 件")
        XCTAssertEqual(SeatStatus(name: "a", state: .working, working: 1, error: "超时").detail(now: now, calendar: calendar), "上一单出错 · 超时")
        XCTAssertEqual(SeatStatus(name: "a", state: .error, error: "503").stateText, "出错 · 503")
        XCTAssertNil(SeatStatus(name: "a", state: .error, error: "503").detail(now: now, calendar: calendar))
        XCTAssertEqual(SeatStatus(name: "a", state: .paused).detail(now: now, calendar: calendar), "等手动恢复")
        let today = SeatStatus(name: "a", state: .paused, until: at(2)).detail(now: now, calendar: calendar)!
        XCTAssertTrue(today.hasPrefix("恢复 ") && !today.contains("明天"), today)
        XCTAssertTrue(SeatStatus(name: "a", state: .paused, until: at(14)).detail(now: now, calendar: calendar)!.hasPrefix("恢复 明天 "))
        XCTAssertTrue(SeatStatus(name: "a", state: .paused, until: at(72)).detail(now: now, calendar: calendar)!.hasPrefix("恢复 10月25日 "))
        XCTAssertNil(SeatStatus(name: "a", state: .idle).detail(now: now, calendar: calendar))
        // Switched off: the word says so, whatever the state; and how to switch it back.
        XCTAssertEqual(SeatStatus(name: "a", state: .error, error: "503", disabled: true, switchable: true).stateText, "已停用")
        XCTAssertEqual(SeatStatus(name: "a", state: .idle, disabled: true, switchable: true).detail(now: now, calendar: calendar), "长按可重新启用")
        XCTAssertEqual(SeatStatus(name: "a", state: .working, working: 2, disabled: true, switchable: true).detail(now: now, calendar: calendar), "手上还有 2 件")
        XCTAssertNil(SeatStatus(name: "a", state: .idle, disabled: true).detail(now: now, calendar: calendar))
    }

    func testHomeLinesForPendingItems() {
        let task = PendingItem(target: .question, id: "q", index: 0,
                               question: QuestionInfo(id: "q", index: 0, kind: .ask, item: QuestionItem(question: "用哪个方案？"), expiresAt: nil),
                               task: 7)
        XCTAssertEqual(task.source(taskTitles: [7: "修登录"]), "任务 #7 · 修登录")
        XCTAssertEqual(task.source(taskTitles: [:]), "任务 #7")
        XCTAssertEqual(task.headline, "用哪个方案？")
        let own = PendingItem(target: .approval, id: "a", approval: ApprovalInfo(id: "a", tool: "Bash", summary: "推送到 GitHub"))
        XCTAssertEqual(own.source(taskTitles: [:]), "Heya 请你批准")
        XCTAssertEqual(own.headline, "推送到 GitHub")
        XCTAssertEqual(PendingItem(target: .approval, id: "task-approval", task: 7).headline, "任务 #7")
        XCTAssertEqual(PendingItem(target: .approval, id: "main-approval").headline, "Heya 请你批准")
        XCTAssertEqual(PendingItem(target: .approval, id: "b", approval: ApprovalInfo(id: "b", tool: "Bash", summary: "x", label: "递归删除")).headline,
                       "递归删除", "a guard rule's name heads it, as on the card")
    }

    func testSeatStatusFetchAndATasksCardsFromThePendingList() async {
        let server = StubServer { request in
            switch request.target {
            case "/api/seats/status": return .json(#"{"seats":[{"name":"codex","state":"paused","until":1792693600000}],"dispatch":{"off":true,"until":null}}"#)
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/events": return .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0,\"serverTime\":1792690000000}\n\n"])
            case "/api/pending":
                return .json(#"""
                    {"items":[{"target":"question","id":"\#(hexId(5))","index":0,"task":7,"answered":false,"eventId":3,
                               "question":{"id":"\#(hexId(5))","index":0,"kind":"ask","item":{"question":"选哪个？","options":[{"label":"甲"},{"label":"乙"}]}}},
                              {"target":"approval","id":"\#(hexId(6))","eventId":4,"approval":{"id":"\#(hexId(6))","tool":"Bash","preview":"ls"}}]}
                    """#)
            default: return .error(404, "not-found")
            }
        }
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep,
                              now: { Date(timeIntervalSince1970: 1_792_690_000) })
        models.append(model)
        await model.seats.loadStatus()
        XCTAssertEqual(model.seats.statuses["codex"]?.state, .paused)
        XCTAssertFalse(model.seats.statusFailed)

        model.start()
        await eventually { model.pendingItems.count == 2 }
        let cards = model.taskCards(7)
        XCTAssertEqual(cards.map(\.title), ["选哪个？"], "only the task's own card")
        XCTAssertEqual(cards[0].source, "任务 #7 问你", "a task's question says which task asks")
        XCTAssertTrue(cards[0].state.phase.isOpen)
        XCTAssertEqual(model.taskCards(8), [])

    }

    func testAnOlderServerWithoutSeatStatus() async {
        let server = StubServer { _ in .error(404, "not-found") }
        let seats = SeatsModel(client: server.client())
        await seats.loadStatus()
        XCTAssertEqual(seats.statuses, [:])
        XCTAssertFalse(seats.statusFailed, "no state to show is not a failure")
        let broken = SeatsModel(client: StubServer { _ in .error(500, "internal") }.client())
        await broken.loadStatus()
        XCTAssertTrue(broken.statusFailed)
    }
}
