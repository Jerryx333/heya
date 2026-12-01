import XCTest
@testable import Heya

/// The phone version of the Mac app: the home lists, the task page's reading of its timeline
/// (as `apps/desktop/ui_tasks.go` and `ui_replies.go`), the queue frame.
final class RedesignTests: XCTestCase {
    private func detail(_ json: String) throws -> TaskDetail {
        try APIClient.decode(TaskDetail.self, Data(json.utf8))
    }

    /// The same cases as the Mac's `TestReplyChoices`.
    func testReplyChoicesMatchTheMac() {
        let cases: [(String, [String])] = [
            ("可以上线了。\n\n你两分钟内能做的：回「上线」", ["上线"]),
            ("要拍板的有一件：回「只拦密钥」或「保持现状」。", ["只拦密钥", "保持现状"]),
            ("可以直接回：「同意，重启时重复记休眠这事另开一个小单修。」", ["同意，重启时重复记休眠这事另开一个小单修。"]),
            ("回『按推荐来』我就开始建表", ["按推荐来"]),
            ("确认就回「发」；只想先盯着，回「先盯着」", ["发", "先盯着"]),
            ("完全退出，再正常打开。打开后回「Chrome 重启了」", ["Chrome 重启了"]),
            ("你两分钟内能做的：在 #137 回「排复查」", ["排复查"]),
            ("请到 Main chat 回「改 9334 守护」", ["改 9334 守护"]),
            ("- **#83：** 回「**重发 #83**」", ["重发 #83"]),
            ("- 回「关 #95」\n- 也可以回「关 #95」", ["关 #95"]),
            ("回「一」或「二」、「三」/「四」或「五」", ["一", "二", "三", "四"]),
            ("回「改」，「改」指的是改人设", ["改"]),
            ("sample-social 返回「结果未知」", []),
            ("已改回「mac-a 工作记录」", []),
            ("老板还没回「#142 补发推文」", []),
            ("#131 你已回「按你的建议做」", []),
            ("你之前回「按推荐来」，所以这样做了", []),
            ("不要回「好的」这种", []),
            ("终端其实早就关了，Alex 回「找不到这个终端」", []),
            ("#65 的 pane 我看过：老板 01:55 回「继续」", []),
            ("拟的回复一条一个，写成「回「……」」", []),
            ("> 回「引用里的」", []),
            ("```\n回「代码里的」\n```\n回「代码外的」", ["代码外的"]),
            ("做完了，没有要你做的。", []),
            ("- **还没发出去就断了**：回「没执行」（守卫不可用）。手机上什么都没发生", []),
            ("判定途中连接断了，命令会明确回「没执行」，不再回「结果未知」。", []),
            ("- **已经发出去才断**：仍回「结果未知」，照原规矩先读屏", []),
            ("可以上线了：回「上线」就行", ["上线"]),
            ("你两分钟内能做的：回「推送 main」（按你的意思改）", ["推送 main"]),
            ("- **#84：** 回「重发」，我马上补", ["重发"]),
            ("回「上线」（推荐）", ["上线"]),
            ("我推荐让它来开，你回一句「它来开」就行，我转过去。", ["它来开"]),
            ("直接回个「好」", ["好"]),
            ("老板回一句「不行」就走了", []),
            ("他回了一句「不行」", []),
        ]
        for (text, want) in cases {
            XCTAssertEqual(TaskTurns.replyChoices(text), want, text)
        }
    }

    /// A turn starts with the earliest words it took in, not before the report ahead of it; the turn under way
    /// starts with the words it has now.
    func testTurnTimes() throws {
        let value = try detail(#"""
        {"task":{"id":3,"title":"t","status":"running"},"timeline":[
          {"kind":"owner","at":1000,"text":"a","status":"answered","id":1},
          {"kind":"report","at":57000,"text":"r1"},
          {"kind":"heya","at":60000,"text":"b","note":"relay","status":"answered","id":2},
          {"kind":"report","at":90000,"text":"r2"},
          {"kind":"owner","at":95000,"text":"c","status":"sent","id":3}]}
        """#)
        let times = TaskTurns.times(value.timeline)
        XCTAssertEqual(times.took, [1: 56000, 3: 30000])
        XCTAssertEqual(times.current, 95000)
        XCTAssertEqual(TaskTurns.tookText(56000), "56 秒")
        XCTAssertEqual(TaskTurns.tookText(252000), "4 分 12 秒")
        XCTAssertEqual(TaskTurns.stepText(value, now: Date(timeIntervalSince1970: 155)), "还在做（已 1 分）")
        XCTAssertEqual(value.timeline[4].stateWord, "正在处理这条")
        XCTAssertEqual(TaskTurns.offerFrom(value.timeline), 5)
    }

    /// 「按建议做」 under a report that asks the owner to decide, while the task is idle and nothing waits; the box's
    /// 「Do as suggested」 otherwise, once there is a report.
    func testAskedToDecide() throws {
        let asks = try detail(#"{"task":{"id":3,"title":"t","status":"idle","decide":true,"advice":true},"timeline":[{"kind":"owner","at":1,"text":"a"},{"kind":"report","at":2,"text":"要你定：合不合？"}]}"#)
        XCTAssertTrue(TaskTurns.askedToDecide(asks, queued: 0))
        XCTAssertFalse(TaskTurns.askedToDecide(asks, queued: 1))
        XCTAssertFalse(TaskTurns.offersSuggestion(asks, queued: 0))
        let done = try detail(#"{"task":{"id":3,"title":"t","status":"idle","decide":true},"timeline":[{"kind":"report","at":2,"text":"做完了\n\n要你定：合不合？"}]}"#) // the words alone: only the server reads them
        XCTAssertFalse(TaskTurns.askedToDecide(done, queued: 0))
        XCTAssertTrue(TaskTurns.offersSuggestion(done, queued: 0))
    }

    ///,: the button follows the server's advice alone, under any configured name.
    func testAdviceComesFromTheServer() throws {
        for advice in [false, true] {
            let value = try detail("{\"task\":{\"id\":3,\"title\":\"t\",\"status\":\"idle\",\"decide\":true,\"advice\":\(advice)},\"timeline\":[{\"kind\":\"report\",\"at\":2,\"text\":\"要老板决定：继续？\"}]}")
            XCTAssertEqual(TaskTurns.askedToDecide(value, queued: 0), advice)
            XCTAssertFalse(TaskTurns.askedToDecide(value, queued: 1))
        }
    }

    /// Cards waiting come first (a task once), then tasks waiting, asking to decide or failed; new reports leave out what is above;
    /// open tasks in one list; the rest is Closed.
    func testHomeLists() throws {
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[
          {"id":1,"title":"a","status":"running","dir":"heya","createdAt":10},
          {"id":2,"title":"b","status":"idle","dir":"heya","unseen":true,"reportedAt":30,"createdAt":5},
          {"id":3,"title":"c","status":"idle","dir":"aiw","displayState":"error","createdAt":20},
          {"id":4,"title":"d","status":"closed","dir":"heya","createdAt":1},
          {"id":5,"title":"e","status":"idle","dir":"heya","unseen":true,"createdAt":2},
          {"id":6,"title":"f","status":"idle","dir":"aiw","unseen":true,"displayState":"done","decide":true,"createdAt":25},
          {"id":7,"title":"g","status":"closed","dir":"heya","displayState":"error","createdAt":3}]}
        """#.utf8)).tasks
        let pending = try APIClient.decode(PendingList.self, Data(#"""
        {"items":[
          {"target":"approval","id":"a1","task":5,"approval":{"tool":"Bash","summary":"Run: npm test"}},
          {"target":"approval","id":"a2","task":5,"approval":{"tool":"Bash","summary":"Run: tsc"}},
          {"target":"question","id":"q1","question":{"id":"q1","kind":"ask","item":{"question":"锁不锁？","header":"","options":[],"multiSelect":false}}}]}
        """#.utf8)).items
        let lists = HomeLists.make(tasks: tasks, pending: pending)
        XCTAssertEqual(lists.needs.map(\.id), ["task:5", "chat", "task:6", "task:3"])
        XCTAssertEqual(lists.needs[2].detail, "回报有事要你定")
        XCTAssertEqual(lists.needs.map(\.failed), [false, false, false, true], "a failure shows as Error, not Needs you")
        XCTAssertEqual(tasks[5].statusWord, "需要你")
        XCTAssertEqual(tasks[5].attention, "需要你")
        XCTAssertFalse(tasks[0].decide, "an older server says nothing: not waiting")
        XCTAssertEqual(lists.needs[1].detail, "Heya 问你：锁不锁？")
        XCTAssertEqual(lists.reports.map(\.id), [2])
        XCTAssertEqual(lists.open.map(\.id), [6, 3, 2, 1, 5], "one list, no folder headings")
        XCTAssertEqual(lists.closed.map(\.id), [7, 4], "closed when it failed: under Closed, not Needs you")
        XCTAssertEqual(lists.done.map(\.id), [6, 2, 5], "a failed open task is in Needs you, not Done ")
        XCTAssertEqual(lists.needs[3].detail, "出错", "an older server gives no reason: the word")
        let stuck = TaskSummary(id: 8, title: "h", status: "idle", displayState: "error", stuck: "会话没起来，多半卡在确认框上，发一句话会重开")
        XCTAssertEqual(HomeLists.make(tasks: [stuck], pending: []).needs.map(\.detail), ["会话没起来，多半卡在确认框上，发一句话会重开"])
        XCTAssertEqual(HomeLists.make(tasks: [stuck], pending: []).done.map(\.id), [])
        XCTAssertEqual(try APIClient.decode(TaskList.self, Data(#"{"tasks":[{"id":8,"stuck":"x"}]}"#.utf8)).tasks[0].stuck, "x")
        XCTAssertEqual(tasks[2].statusWord, "出错")
        XCTAssertEqual(tasks[3].statusWord, "已关闭")
        XCTAssertEqual(RelativeTime.short(0, now: Date(timeIntervalSince1970: 150)), "2 分钟前")
    }

    /// The open tasks in two groups, Running then Done, each keeping the list's order with the pinned first; a running
    /// row says its step, and once nothing new happened for half an hour, how long first, from the step or, when a
    /// restart forgot the steps, from `turnAt` (, as the Mac).
    func testRunningAndDoneGroups() throws {
        let minute: Int64 = 60_000, now = Date(timeIntervalSince1970: 1_000_000)
        let ms = Int64(now.timeIntervalSince1970 * 1000)
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[
          {"id":1,"title":"在跑","status":"running","createdAt":\#(ms - 14 * minute),"turnAt":\#(ms - 14 * minute),"step":{"summary":"跑 Mac 端测试","at":\#(ms - 2 * minute)}},
          {"id":2,"title":"做完","status":"idle","displayState":"done","createdAt":\#(ms - 120 * minute),"reportedAt":\#(ms - 12 * minute)},
          {"id":3,"title":"置顶","status":"idle","displayState":"done","pinned":true,"createdAt":\#(ms - 600 * minute)},
          {"id":4,"title":"卡住","status":"running","createdAt":\#(ms - 1080 * minute),"turnAt":\#(ms - 600 * minute),"step":{"summary":"丢掉工作区改动","at":\#(ms - 590 * minute)}},
          {"id":5,"title":"后台","status":"idle","displayState":"done","createdAt":\#(ms - 30 * minute),"background":[{"label":"xcodebuild","startedAt":\#(ms - 5 * minute)}]},
          {"id":6,"title":"重启后","status":"running","createdAt":\#(ms - 50 * minute),"turnAt":\#(ms - 40 * minute)},
          {"id":7,"title":"关了","status":"closed","createdAt":\#(ms - minute)},
          {"id":8,"title":"等目录","status":"idle","displayState":"working","createdAt":\#(ms - 3 * minute),"dirWait":{"dir":"/srv/code/heya","since":\#(ms - 2 * minute),"holder":{"kind":"task","task":4,"title":"卡住"}}},
          {"id":9,"title":"旧的","status":"idle","displayState":"done","createdAt":\#(ms - 200 * minute),"dirWait":null}]}
        """#.utf8)).tasks
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(lists.running.map(\.id), [1, 5, 6, 4, 8], "what is under way, idle with a build left running or waiting for its directory too, in the list's order")
        XCTAssertEqual(lists.done.map(\.id), [3, 2, 9], "the pinned first in Done; closed stays under Closed")
        XCTAssertTrue(tasks[7].dirWait)
        XCTAssertFalse(tasks[8].dirWait, "null is not waiting")
        XCTAssertEqual(tasks[7].underwayLine(now: now), "等目录")
        XCTAssertFalse(tasks[7].stale(now: now), "waiting for its directory is not going quiet")
        let closing = TaskSummary(id: 10, title: "关闭中", status: "closing", displayState: "working")
        XCTAssertTrue(closing.underway)
        XCTAssertEqual(closing.underwayLine(now: now), "关闭中")
        XCTAssertEqual(TaskRow(task: closing, pill: nil, grouped: true).icon, "circle.dotted", "closing spins, as the Mac's, not a check that reads as done")
        XCTAssertEqual(TaskRow(task: tasks[7], pill: nil, grouped: true).icon, "circle.dotted", "waiting for its directory too")
        XCTAssertEqual(TaskRow(task: tasks[1], pill: nil, grouped: true).icon, "checkmark.circle.fill")
        XCTAssertTrue(tasks[4].underway, "what it started still runs")
        XCTAssertEqual(tasks[0].turnAt, ms - 14 * minute)

        XCTAssertEqual(tasks[0].underwayLine(now: now), "跑 Mac 端测试")
        XCTAssertFalse(tasks[0].stale(now: now))
        XCTAssertEqual(tasks[3].underwayLine(now: now), "9 小时 50 分没新动作 · 丢掉工作区改动")
        XCTAssertTrue(tasks[3].stale(now: now))
        XCTAssertEqual(tasks[5].underwayLine(now: now), "40 分没新动作", "a restart forgot the step; the turn's start is kept")
        XCTAssertTrue(tasks[5].stale(now: now))
        XCTAssertEqual(tasks[4].underwayLine(now: now), "后台在跑 1 个：xcodebuild 5 分")
        XCTAssertFalse(tasks[4].stale(now: now), "only a running turn goes quiet")
        let older = TaskSummary(id: 8, title: "旧服务端", status: "running")
        XCTAssertEqual(older.underwayLine(now: now), "还在做")
        XCTAssertFalse(older.stale(now: now), "an older server says nothing: never stale")
    }

    /// The queue frame by conversation; unknown fields and a bad item are skipped.
    func testQueueFrame() throws {
        let frame = try JSONDecoder().decode(QueueFrame.self, from: Data(#"""
        {"main":{"paused":false,"items":[]},"tasks":{"7":{"paused":true,"items":[
          {"id":41,"from":"owner","outlet":"app","text":"顺便截夜间","attachments":[],"createdAt":5,"new":1},
          {"from":"owner","text":"no id"},
          {"id":42,"from":"heya","text":"补充"}]}}}
        """#.utf8))
        let queue = frame.task(7)
        XCTAssertTrue(queue.paused)
        XCTAssertEqual(queue.items.map(\.id), [41, 42])
        XCTAssertEqual(queue.items.map(\.canWithdraw), [true, false])
        XCTAssertEqual(frame.task(8), QueueView())
    }

    /// The bar says what the queue waits on, the daemon's word first, then the old guess from the timeline.
    func testQueueBarWaits() throws {
        let frame = try JSONDecoder().decode(QueueFrame.self, from: Data(#"""
        {"main":{"paused":false,"waiting":"turn","items":[]},"tasks":{"7":{"paused":false,"waiting":"waking","items":[]},
          "8":{"paused":false,"waiting":"step","items":[]},"9":{"paused":true,"waiting":"paused","items":[]}}}
        """#.utf8))
        XCTAssertEqual(frame.task(7).waits(turnOpen: true), "waking", "the daemon knows no turn is open")
        XCTAssertEqual(frame.task(8).waits(turnOpen: false), "step")
        XCTAssertEqual(frame.task(9).waits(turnOpen: false), "paused")
        XCTAssertEqual(frame.main.waits(turnOpen: false), "turn")
        XCTAssertEqual(QueueView().waits(turnOpen: false), "waking", "an older daemon: no turn in the timeline")
        XCTAssertEqual(QueueView().waits(turnOpen: true), "turn")
    }

    /// ■ goes to the task's interrupt; Edit takes the queued words back; 409 says they went in.
    @MainActor func testInterruptAndWithdraw() async throws {
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("POST", "/api/tasks/7/interrupt"): return .json(#"{"status":"idle"}"#)
            case ("DELETE", "/api/queue/41"): return .json(#"{"status":"withdrawn","text":"顺便截夜间","attachments":["img-1"]}"#)
            case ("POST", "/api/tasks/7/undo"): return .json(#"{"status":"idle","text":"撤回的原话","attachments":["img-2"],"files":[{"id":"doc","name":"a.pdf","size":3}]}"#)
            case ("DELETE", "/api/queue/42"): return .json(#"{"error":"sent"}"#, status: 409)
            default: return .json(#"{"task":{"id":7,"title":"t","status":"idle"},"timeline":[{"kind":"owner","at":1,"text":"原话","status":"interrupted","id":40}]}"#)
            }
        }
        let model = TaskPanelModel(client: server.client(), id: 7)
        let interrupted = await model.interrupt()
        XCTAssertTrue(interrupted)
        XCTAssertEqual(model.lastOwnerEntry?.text, "原话")
        XCTAssertEqual(model.lastOwnerEntry?.stateWord, "已中断")
        let back = await model.withdraw(QueueItem(id: 41, text: "顺便截夜间"))
        XCTAssertEqual(back, Withdrawn(text: "顺便截夜间", attachments: ["img-1"]))
        // An undone turn gives its images back too.
        let undone = await model.undo(TaskUndo(supported: true, request: "app:1", revision: "r", tools: []))
        XCTAssertEqual(undone, Withdrawn(text: "撤回的原话", attachments: ["img-2"]))
        let gone = await model.withdraw(QueueItem(id: 42, text: "x"))
        XCTAssertNil(gone)
        XCTAssertEqual(model.message, "这句已经送进任务了。")
    }

    /// Going into the box wakes a task asleep: one POST warm, not again within the minute.
    @MainActor func testWarmOncePerMinute() async throws {
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("POST", "/api/tasks/7/warm"): return .json(#"{"status":"idle","waking":true}"#)
            default: return .json(#"{"task":{"id":7,"title":"t","status":"idle"},"timeline":[]}"#)
            }
        }
        let model = TaskPanelModel(client: server.client(), id: 7)
        let start = Date().addingTimeInterval(3600)
        await model.warm(now: start)
        await model.warm(now: start.addingTimeInterval(30))
        // Leaving the task and coming back makes a new model: still the same minute.
        await TaskPanelModel(client: server.client(), id: 7).warm(now: start.addingTimeInterval(40))
        XCTAssertEqual(server.requests(to: "/api/tasks/7/warm").count, 1)
        await model.warm(now: start.addingTimeInterval(61))
        XCTAssertEqual(server.requests(to: "/api/tasks/7/warm").count, 2)
        XCTAssertEqual(server.requests(to: "/api/tasks/7/warm").first?.method, "POST")
    }

    /// The model in the box's line switches the task: PUT seat, then the detail shows the new seat and tier.
    @MainActor func testSwitchSeat() async throws {
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("PUT", "/api/tasks/7/seat"):
                return .json(#"{"seat":"claude-opus","kind":"claude","model":"claude-opus-5-5","effort":"max","changed":true,"resume":false}"#)
            case ("PUT", "/api/tasks/9/seat"): return .json(#"{"error":"lock-seat"}"#, status: 400)
            case ("PUT", "/api/tasks/8/seat"): return .json(#"{"error":"seat-disabled"}"#, status: 400)
            default: return .json(#"{"task":{"id":7,"title":"t","status":"idle","seat":"claude-opus","effort":"max","actual":null},"timeline":[]}"#)
            }
        }
        let model = TaskPanelModel(client: server.client(), id: 7)
        await model.switchSeat("claude-opus", effort: "max")
        let body = try XCTUnwrap(server.requests.first { $0.method == "PUT" }?.json)
        XCTAssertEqual(body["seat"] as? String, "claude-opus")
        XCTAssertEqual(body["effort"] as? String, "max")
        XCTAssertEqual(model.detail?.task.seat, "claude-opus")
        XCTAssertEqual(model.detail?.task.effort, "max")
        XCTAssertEqual(model.message, "下一轮起换成新模型；换的是另一类模型，会开新会话，Heya 会把任务说明和之前的经过交给它。")
        let refused = TaskPanelModel(client: server.client(), id: 8)
        await refused.switchSeat("codex", effort: nil)
        XCTAssertEqual(refused.message, "这个座位停用了，换不过去。")
        let locked = TaskPanelModel(client: server.client(), id: 9)
        await locked.switchSeat("codex", effort: nil)
        XCTAssertEqual(locked.message, "这单锁定了，只能换到锁内厂商的座位。")
        XCTAssertNil(body["model"], "no model said: the seat's own, as an older heya takes it")
    }

    /// The task page picks a model of its seat and a tier, as New task: the PUT names the model; the task
    /// says which it is on.
    @MainActor func testSwitchTaskModel() async throws {
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("PUT", "/api/tasks/7/seat"):
                return .json(#"{"seat":"claude-opus","kind":"claude","model":"claude-sonnet-5-5","effort":"high","changed":true,"resume":true}"#)
            default: return .json(#"{"task":{"id":7,"title":"t","status":"idle","seat":"claude-opus","model":"claude-sonnet-5-5","effort":"high"},"timeline":[]}"#)
            }
        }
        let model = TaskPanelModel(client: server.client(), id: 7)
        await model.switchSeat("claude-opus", effort: "high", model: "claude-sonnet-5-5")
        let body = try XCTUnwrap(server.requests.first { $0.method == "PUT" }?.json)
        XCTAssertEqual(body["model"] as? String, "claude-sonnet-5-5")
        XCTAssertEqual(body["effort"] as? String, "high")
        XCTAssertEqual(model.detail?.task.model, "claude-sonnet-5-5")
    }
    func testLockedTaskDecodingAndSeatCandidates() throws {
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":7,"locked":{"makers":["anthropic"]}}"#.utf8))
        XCTAssertEqual(task.locked?.makers, ["anthropic"])
        let older = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":8}"#.utf8))
        XCTAssertNil(older.locked)
        let seats = try JSONDecoder().decode([Seat].self, from: Data(#"""
        [{"name":"claude","label":"Claude","adapter":"claude","cost":"subscription","private":true,"canMain":true,"canLead":true,"local":true},
         {"name":"codex","label":"Codex","adapter":"codex","cost":"subscription","private":true,"canMain":true,"canLead":true,"local":true},
         {"name":"unknown","label":"Unknown","adapter":"codex","cost":"subscription","private":true,"canMain":true,"canLead":true,"local":true}]
        """#.utf8))
        let options = TaskLockOptions(makers: [TaskLockChoice(maker: "anthropic", label: "Anthropic", lead: ["claude"], dispatch: ["claude-api"]),
                                               TaskLockChoice(maker: "openai", label: "OpenAI", lead: ["codex"], dispatch: [])], notice: [])
        XCTAssertEqual(task.switchSeats(from: seats, lock: options).map(\.name), ["claude"])
        XCTAssertEqual(task.switchSeats(from: seats, lock: nil), [], "nothing offered until the lock's seats are known")
        XCTAssertEqual(older.switchSeats(from: seats, lock: options), seats)
        XCTAssertEqual(TaskSummary(id: 9, title: "empty", locked: TaskLock(makers: [])).switchSeats(from: seats, lock: options), [])
    }

    /// Another computer runs the task exactly: the model and tier go as a selection on the same route,
    /// never as a seat of this Mac; the page then says the model that computer will run.
    @MainActor func testSwitchTaskSelection() async throws {
        let selection = #"{"model":{"ns":"openai","id":"gpt-6.1-sol"},"effort":null}"#
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("PUT", "/api/tasks/7/seat"):
                return .json(#"{"selection":\#(selection),"changed":true}"#)
            case ("PUT", "/api/tasks/8/seat"):
                return .json(#"{"error":"model-missing"}"#, status: 400)
            default:
                return .json(#"{"task":{"id":7,"title":"t","status":"idle","machine":"peer:B","seat":null,"selection":\#(selection)},"timeline":[]}"#)
            }
        }
        let model = TaskPanelModel(client: server.client(), id: 7)
        await model.switchSelection(TaskSelection(model: TaskModelRef(ns: "openai", id: "gpt-6.1-sol"), effort: nil))
        let body = try XCTUnwrap(server.requests.first { $0.method == "PUT" }?.json)
        let sent = try XCTUnwrap(body["selection"] as? [String: Any])
        XCTAssertEqual((sent["model"] as? [String: Any])?["id"] as? String, "gpt-6.1-sol")
        XCTAssertTrue(sent["effort"] is NSNull, "no tier is sent as null, not as an empty seat tier")
        XCTAssertNil(body["seat"], "a task of another computer's names no seat here")
        XCTAssertEqual(model.detail?.task.selection?.model.id, "gpt-6.1-sol")
        XCTAssertEqual(model.detail?.task.seat, nil)
        XCTAssertEqual(model.message, "下一轮起那台用新模型；要换会话的话，Heya 会把任务说明和之前的经过交给它。")

        let refused = TaskPanelModel(client: server.client(), id: 8)
        await refused.switchSelection(TaskSelection(model: TaskModelRef(ns: "openai", id: "gpt-6.1-sol"), effort: nil))
        XCTAssertEqual(refused.message, "那台跑不了这个模型或强度，换一个再试。")
        XCTAssertNil(body["meteredOk"], "no yes unless the owner gave one ")
    }

    /// A switch to a model billed by use: the owner's yes goes with that PUT only, as `meteredOk:true`; any
    /// other switch leaves the field out, as an older server refuses it.
    @MainActor func testMeteredSwitchSendsYesOnlyWhenConfirmed() async throws {
        let flash = #"{"model":{"ns":"deepseek","id":"deepseek-v4-1-flash-1017"},"effort":"low"}"#
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("PUT", "/api/tasks/7/seat"): return .json(#"{"selection":\#(flash),"changed":true}"#)
            case ("PUT", "/api/tasks/8/seat"):
                return .json(#"{"seat":"claude-code/deepseek:deepseek-flash@low","kind":"claude","model":"deepseek-flash","effort":"low","changed":true,"resume":true}"#)
            default: return .json(#"{"task":{"id":7,"title":"t","status":"idle"},"timeline":[]}"#)
            }
        }
        let next = TaskSelection(model: TaskModelRef(ns: "deepseek", id: "deepseek-v4-1-flash-1017"), effort: "low")
        let peer = TaskPanelModel(client: server.client(), id: 7)
        await peer.switchSelection(next, meteredOk: true)
        await peer.switchSelection(next)
        let local = TaskPanelModel(client: server.client(), id: 8)
        await local.switchSeat("claude-code/deepseek:deepseek-flash@low", effort: "low", meteredOk: true)
        await local.switchSeat("claude-code/deepseek:deepseek-flash@low", effort: "low")
        let bodies = server.requests.filter { $0.method == "PUT" }.compactMap(\.json)
        XCTAssertEqual(bodies.count, 4)
        XCTAssertEqual(bodies[0]["meteredOk"] as? Bool, true)
        XCTAssertNil(bodies[1]["meteredOk"])
        XCTAssertEqual(bodies[2]["meteredOk"] as? Bool, true)
        XCTAssertNil(bodies[3]["meteredOk"])
    }

    /// A Mac's heya from before  refuses `meteredOk` with 400 `invalid` (工作单 228 C): said as an old version to
    /// update, only for a switch that sent it; the same answer to a switch without it keeps the words it had.
    @MainActor func testMeteredSwitchOnOldBackendSaysUpdate() async {
        let server = StubServer { _ in .error(400, "invalid") }
        let next = TaskSelection(model: TaskModelRef(ns: "deepseek", id: "deepseek-v4-1-flash-1017"), effort: "low")
        let model = TaskPanelModel(client: server.client(), id: 7)
        await model.switchSelection(next, meteredOk: true)
        XCTAssertEqual(model.message, L.task.switchOldBackend)
        await model.switchSelection(next)
        XCTAssertEqual(model.message, L.task.switchSelectionRefused)
        await model.switchSeat("claude-code/deepseek:deepseek-flash@low", effort: "low", meteredOk: true)
        XCTAssertEqual(model.message, L.task.switchOldBackend)
        XCTAssertFalse(TaskPanelModel.oldBackend(APIError.http(status: 400, code: "invalid", retryAfter: nil), meteredOk: false))
        XCTAssertFalse(TaskPanelModel.oldBackend(APIError.http(status: 400, code: "metered-consent", retryAfter: nil), meteredOk: true))
    }

    /// The switch menu's tiers on the computer running the task: ready ones as before, metered ones offered and
    /// marked (no longer left out), blocked ones not offered; a seat says how its account bills.
    func testSwitchTiersOfferMeteredAndSeatBilling() throws {
        let options = try JSONDecoder().decode(TaskOptions.self, from: Data(#"""
        {"models":[{"choice":"anthropic/claude-opus-5-5","selection":{"ns":"anthropic","id":"claude-opus-5-5"},"label":"Opus 5.5","maker":"anthropic","efforts":["medium","high"],"local":null},
                   {"choice":"deepseek/flash","selection":{"ns":"deepseek","id":"flash"},"label":"Flash","maker":"deepseek","efforts":["low","max"],"local":null},
                   {"choice":"x/gone","selection":{"ns":"x","id":"gone"},"label":"Gone","maker":null,"efforts":[null],"local":null}],
         "computers":[{"id":"B","name":"Studio","self":false}],
         "cells":[{"choice":"anthropic/claude-opus-5-5","effort":"medium","computer":"B","state":"ready"},
                  {"choice":"anthropic/claude-opus-5-5","effort":"high","computer":"B","state":"metered-consent"},
                  {"choice":"deepseek/flash","effort":"low","computer":"B","state":"metered-consent"},
                  {"choice":"deepseek/flash","effort":"max","computer":"B","state":"blocked","why":"effort-unsupported"},
                  {"choice":"x/gone","effort":null,"computer":"B","state":"blocked","why":"model-missing"}]}
        """#.utf8))
        XCTAssertEqual(options.switchTiers(options.models[0], on: "B"), [.init(tier: "medium", metered: false), .init(tier: "high", metered: true)])
        XCTAssertEqual(options.switchTiers(options.models[1], on: "B"), [.init(tier: "low", metered: true)])
        XCTAssertEqual(options.switchTiers(options.models[2], on: "B"), [])
        let seats = try JSONDecoder().decode([Seat].self, from: Data(#"""
        [{"name":"api","label":"API","adapter":"claude","cost":"paid","billing":"metered","private":true,"canMain":true,"canLead":true,"local":false},
         {"name":"sub","label":"Sub","adapter":"claude","cost":"paid","billing":"subscription","private":true,"canMain":true,"canLead":true,"local":false},
         {"name":"old","label":"Old","adapter":"claude","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false}]
        """#.utf8))
        XCTAssertEqual(seats.map(\.metered), [true, false, false])
    }

    /// The custom TaskSummary decoder reads a cross-computer exact task's selection, in the list and the
    /// detail alike: a field it drops leaves Heya saying 「默认」 with no model menu to open.
    func testTaskSelectionDecodesFromListAndDetail() throws {
        let task = #"{"id":7,"title":"t","status":"idle","machine":"peer:B","kind":"codex","seat":null,"selection":{"model":{"ns":"openai","id":"gpt-6.1-sol"},"effort":"high"}}"#
        let want = TaskSelection(model: TaskModelRef(ns: "openai", id: "gpt-6.1-sol"), effort: "high")
        let list = try APIClient.decode(TaskList.self, Data(#"{"tasks":[\#(task)]}"#.utf8))
        XCTAssertNil(list.tasks.first?.seat)
        XCTAssertEqual(list.tasks.first?.selection, want)
        let detail = try APIClient.decode(TaskDetail.self, Data(#"{"task":\#(task),"timeline":[]}"#.utf8))
        XCTAssertEqual(detail.task.selection, want)
    }

}
