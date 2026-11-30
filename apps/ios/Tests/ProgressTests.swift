import XCTest
@testable import Heya

/// The `progress` frame: reading it, the status line's text, and the stop button.
@MainActor
final class ProgressTests: XCTestCase {
    private let start: Int64 = 1_792_690_000_000

    private func parse(_ object: [String: Any]) -> RoundProgress? { RoundProgress.parse(jsonText(object)) }

    private func line(_ object: [String: Any], at seconds: Int64, stopped: Bool = false) -> ProgressDisplay? {
        parse(object).flatMap { ProgressDisplay.make($0, now: start + seconds * 1000, stopped: stopped) }
    }

    func testReadsAFullFrame() throws {
        let progress = try XCTUnwrap(parse([
            "outlet": "discord-dm", "startedAt": start, "phase": "working",
            "step": ["summary": "执行：npm test", "at": start + 5000],
            "waiting": ["summary": "等你批准：git push", "approvalId": hexId(1)],
            "relays": ["first": ["已转告任务 #13：先跑测试"], "total": 1], "interrupted": false, "unknown": [1, 2],
        ]))
        XCTAssertEqual(progress.phase, .working)
        XCTAssertEqual(progress.outlet, .discordDM)
        XCTAssertEqual(progress.startedAt, start)
        XCTAssertEqual(progress.step, RoundProgress.Step(summary: "执行：npm test", at: start + 5000))
        XCTAssertEqual(progress.waiting, "等你批准：git push")
        XCTAssertEqual(progress.waitingApprovalId, hexId(1))
        XCTAssertEqual(progress.relays, ["已转告任务 #13：先跑测试"])
        XCTAssertEqual(progress.relayTotal, 1)
        XCTAssertNil(progress.endedAt)
        XCTAssertFalse(progress.interrupted)
    }

    func testNoRoundAndBadDataShowNothing() {
        XCTAssertNil(RoundProgress.parse("{}"), "no round running")
        XCTAssertNil(RoundProgress.parse("null"))
        XCTAssertNil(RoundProgress.parse("[1]"))
        XCTAssertNil(RoundProgress.parse(#"{"step":"future frame"}"#), "no phase")
        // A phase from a later version is read, but not shown.
        let later = parse(["phase": "teleporting", "startedAt": start])
        XCTAssertEqual(later?.phase, .unknown("teleporting"))
        XCTAssertNil(later.flatMap { ProgressDisplay.make($0, now: start, stopped: false) })
        // Wrong types count as missing.
        let odd = parse(["phase": "working", "startedAt": "soon", "step": "x", "relays": ["first": "x", "total": "many"],
                         "interrupted": "yes", "endedAt": 1e300])
        XCTAssertEqual(odd?.phase, .working)
        XCTAssertNil(odd?.startedAt)
        XCTAssertNil(odd?.step)
        XCTAssertEqual(odd?.relays, [])
        XCTAssertEqual(odd?.interrupted, false)
        XCTAssertNil(odd?.endedAt)
        XCTAssertEqual(odd.flatMap { ProgressDisplay.make($0, now: start, stopped: false) }?.text, "还在做")
        // A total below what is listed is raised to the list.
        XCTAssertEqual(parse(["phase": "working", "relays": ["first": ["a", "b"], "total": 1]])?.relayTotal, 2)
    }

    func testWorkingLine() throws {
        let working: [String: Any] = ["phase": "working", "startedAt": start, "step": ["summary": "执行：npm test", "at": start]]
        XCTAssertEqual(line(working, at: 42)?.text, "还在做（已 42 秒）· 最近：执行：npm test")
        let display = try XCTUnwrap(line(working, at: 3 * 60 + 20))
        XCTAssertEqual(display.text, "还在做（已 3 分）· 最近：执行：npm test")
        XCTAssertEqual(display.indicator, .spinner)
        XCTAssertTrue(display.canStop)
        XCTAssertFalse(display.stopSent)
        XCTAssertEqual(display.stepKey, "执行：npm test")
        XCTAssertEqual(display.line.filter(\.mono).map(\.text), ["3 分"], "the time is in Geist Mono")
        XCTAssertEqual(display.line.last?.faint, true, "the step is fainter")
        XCTAssertEqual(line(working, at: 2 * 3600 + 5 * 60)?.text, "还在做（已 2 小时 5 分）· 最近：执行：npm test")
        XCTAssertEqual(line(["phase": "working", "startedAt": start], at: 60)?.text, "还在做（已 1 分）")
        XCTAssertEqual(line(["phase": "working", "step": ["summary": "读文件"]], at: 0)?.text, "还在做 · 最近：读文件", "no start time known")
        // A server clock a little behind ours never shows a negative time.
        XCTAssertEqual(line(["phase": "working", "startedAt": start], at: -5)?.text, "还在做（已 0 秒）")
    }

    func testWaitingLine() throws {
        let waiting: [String: Any] = ["phase": "waiting", "startedAt": start, "waiting": ["summary": "等你批准：git push", "approvalId": "x"]]
        let display = try XCTUnwrap(line(waiting, at: 90))
        XCTAssertEqual(display.text, "等你批准：git push（已 1 分）")
        XCTAssertEqual(display.indicator, .waiting, "the amber dot")
        XCTAssertTrue(display.canStop)
        XCTAssertEqual(line(["phase": "waiting", "startedAt": start], at: 5)?.text, "等你回答（已 5 秒）")
    }

    func testEndedLines() {
        let base: [String: Any] = ["startedAt": start, "endedAt": start + 125_000]
        func ended(_ phase: String, interrupted: Bool = false, stopped: Bool = false) -> ProgressDisplay? {
            var object = base
            object["phase"] = phase
            object["interrupted"] = interrupted
            return line(object, at: 400, stopped: stopped)
        }
        XCTAssertEqual(ended("done")?.text, "完成，用时 2 分 5 秒")
        XCTAssertEqual(ended("done")?.indicator, .done)
        XCTAssertEqual(ended("done")?.canStop, false)
        XCTAssertEqual(ended("done", interrupted: true)?.text, "被新消息打断", "not 完成")
        XCTAssertEqual(ended("done", interrupted: true)?.indicator, .stopped)
        XCTAssertEqual(ended("done", stopped: true)?.text, "已停下")
        XCTAssertEqual(ended("uncertain", stopped: true)?.text, "已停下")
        XCTAssertEqual(ended("paused")?.text, "暂停了，消息还排着")
        XCTAssertEqual(ended("paused")?.indicator, .paused)
        XCTAssertEqual(ended("uncertain")?.text, "这一轮没有正常结束")
        XCTAssertEqual(ended("uncertain")?.indicator, .failed)
        XCTAssertEqual(line(["phase": "done", "startedAt": start, "endedAt": start + 7_000], at: 9)?.text, "完成，用时 7 秒")
        XCTAssertEqual(line(["phase": "done", "startedAt": start, "endedAt": start + 120_000], at: 900)?.text, "完成，用时 2 分")
        XCTAssertEqual(line(["phase": "done"], at: 0)?.text, "完成")
    }

    func testRelaysShowFiveThenACount() throws {
        let many = (1...5).map { "已转告任务 #\($0)：第 \($0) 条" }
        let display = try XCTUnwrap(line(["phase": "working", "startedAt": start, "relays": ["first": many, "total": 8]], at: 1))
        XCTAssertEqual(display.relays.map { $0.map(\.text).joined() }, many + ["…另有 3 条转告"])
        XCTAssertEqual(display.relays[0].map(\.text), ["已转告任务 ", "#1", "：第 1 条"])
        XCTAssertEqual(display.relays[0].map(\.mono), [false, true, false], "task numbers in Geist Mono")
        XCTAssertEqual(line(["phase": "done", "relays": ["first": ["a"], "total": 1]], at: 0)?.relays.map { $0.map(\.text).joined() }, ["a"])
        // More than five listed: only five are shown.
        let seven = (1...7).map { "r\($0)" }
        XCTAssertEqual(line(["phase": "working", "relays": ["first": seven, "total": 7]], at: 0)?.relays.map { $0.map(\.text).joined() },
                       Array(seven.prefix(5)) + ["…另有 2 条转告"])
        XCTAssertEqual(ProgressDisplay.taskNumbersInMono("# 与 #x 与 #12").map(\.text), ["# 与 #x 与 ", "#12"])
    }

    func testDurations() {
        XCTAssertEqual(ProgressDisplay.coarse(59_999), "59 秒")
        XCTAssertEqual(ProgressDisplay.coarse(60_000), "1 分")
        XCTAssertEqual(ProgressDisplay.coarse(3_600_000), "1 小时")
        XCTAssertEqual(ProgressDisplay.fine(61_000), "1 分 1 秒")
        XCTAssertEqual(ProgressDisplay.fine(3_660_000), "1 小时 1 分")
    }

    // MARK: In the model

    private var models: [ChatModel] = []

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
    }

    private func makeModel() -> (ChatModel, StubServer) {
        let server = StubServer { request in
            switch request.target {
            case "/api/history?limit=50": return .json(historyJSON([], oldest: 0, watermark: 0))
            case "/api/messages": return .json(#"{"requestId":"app:x"}"#)
            case "/api/pending": return .json(#"{"items":[]}"#)
            default: return .silent()
            }
        }
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep,
                              now: { Date(timeIntervalSince1970: 1_792_690_000) })
        models.append(model)
        return (model, server)
    }

    private func frame(_ event: String, _ data: String) -> SSEItem { .frame(SSEFrame(event: event, data: data, id: nil)) }

    func testFramesSetTheLineAndTheServerClockIsUsed() {
        let (model, _) = makeModel()
        model.start()
        // The server's clock is 2 minutes ahead of ours.
        model.handle(frame("hello", #"{"watermark":0,"oldest":0,"serverTime":1792690120000}"#))
        XCTAssertEqual(model.serverOffset, 120, accuracy: 0.001)
        let tick = model.progressTick
        model.handle(frame("progress", jsonText(["phase": "working", "startedAt": start])))
        XCTAssertEqual(model.progressTick, tick + 1)
        XCTAssertEqual(model.progressDisplay(at: Date(timeIntervalSince1970: 1_792_690_060))?.text, "还在做（已 3 分）")

        model.handle(frame("progress", "{}"))
        XCTAssertNil(model.progress)
        XCTAssertNil(model.progressDisplay(at: Date()))
        model.handle(frame("progress", "not json"))
        XCTAssertNil(model.progress)

        // A new connection forgets the old round until its snapshot comes.
        model.handle(frame("progress", jsonText(["phase": "working", "startedAt": start])))
        model.handle(frame("hello", #"{"watermark":0,"oldest":0}"#))
        XCTAssertNil(model.progress)
    }

    func testAFinishedRoundStepsAsideOnceTheOwnerWritesAgain() async {
        let (model, _) = makeModel()
        model.start()
        model.handle(frame("progress", jsonText(["phase": "done", "startedAt": start, "endedAt": start + 5000])))
        XCTAssertEqual(model.progressDisplay(at: Date())?.text, "完成，用时 5 秒")
        model.send("下一件事")
        XCTAssertNil(model.progressDisplay(at: Date()), "the new message is waiting; the old round's line goes")
        await eventually { model.queue.items.isEmpty }
        XCTAssertNil(model.progressDisplay(at: Date()))
        model.handle(frame("event", inEventJSON(3, text: "下一件事", clientId: model.queue.delivered.first?.message.clientId,
                                               createdAt: start + 9000)))
        XCTAssertNil(model.progressDisplay(at: Date()))
        // A running round always shows.
        model.handle(frame("progress", jsonText(["phase": "working", "startedAt": start + 9500])))
        XCTAssertNotNil(model.progressDisplay(at: Date()))
    }

    func testStopSendsTheCommandAndTheRoundSaysStopped() async throws {
        let (model, server) = makeModel()
        model.start()
        model.stopRound()
        XCTAssertEqual(model.queue.items, [], "nothing to stop")
        model.handle(frame("progress", jsonText(["phase": "working", "startedAt": start])))
        model.stopRound()
        let display = try XCTUnwrap(model.progressDisplay(at: Date(timeIntervalSince1970: 1_792_690_010)))
        XCTAssertFalse(display.canStop)
        XCTAssertTrue(display.stopSent, "the button reads 已停下")
        await eventually { server.requests(to: "/api/messages").count == 1 }
        XCTAssertEqual(server.requests(to: "/api/messages").first?.json?["text"] as? String, "/stop")
        XCTAssertNil(server.requests(to: "/api/messages").first?.json?["quote"], "a plain message")
        // The command shows as a muted line, not a bubble.
        XCTAssertTrue(model.rows.contains { if case .command = $0 { return true } else { return false } })

        model.handle(frame("progress", jsonText(["phase": "done", "startedAt": start, "endedAt": start + 12_000])))
        XCTAssertEqual(model.progressDisplay(at: Date())?.text, "已停下")
        // The next round is not stopped.
        model.handle(frame("progress", jsonText(["phase": "working", "startedAt": start + 60_000])))
        XCTAssertEqual(model.progressDisplay(at: Date(timeIntervalSince1970: 1_792_690_070))?.canStop, true)
    }
}
