import XCTest
@testable import Heya

@MainActor
final class DispatchActivityTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func at(_ minutes: Int) -> Int64 { Int64(now.timeIntervalSince1970 * 1000) + Int64(minutes) * 60_000 }
    private func dispatch(start: Int = -12, last: Int? = -1, seat: String = "") -> SeatDispatch {
        SeatDispatch(owner: .init(kind: "task", task: 912), state: "running", startedAt: at(start), seat: seat,
                     activity: last.map { .init(steps: [.init(text: "读 guard.ts", at: at($0))], lastAt: at($0)) })
    }

    func testLenientDispatchDecoding() throws {
        let data = Data(#"{"seats":[],"dispatches":[{"owner":{"kind":"task","task":912},"state":"running","startedAt":1000,"seat":"private-worker","repo":"private-repo","activity":{"steps":[{"text":"读 guard.ts","at":2000}],"lastAt":2000}},{"owner":{"kind":"main"},"state":"running","startedAt":3000},{"owner":{"kind":"session","session":"s"},"state":"done","startedAt":4000,"endedAt":5000,"activity":"unknown"},{"broken":true}]}"#.utf8)
        let decoded = try JSONDecoder().decode(SeatStatusList.self, from: data)
        XCTAssertEqual(decoded.dispatches.count, 3)
        XCTAssertEqual(decoded.dispatches[0].activity?.steps.first?.text, "读 guard.ts")
        XCTAssertEqual(decoded.dispatches[0].activity?.lastAt, 2000)
        XCTAssertNil(decoded.dispatches[1].activity)
        XCTAssertNil(decoded.dispatches[2].activity)
        XCTAssertEqual(decoded.dispatches[2].owner.session, "s")
        XCTAssertEqual(decoded.dispatches[2].endedAt, 5000)
        XCTAssertEqual(decoded.dispatches[0].seat, "private-worker")
        XCTAssertEqual(decoded.dispatches[1].seat, "")
        XCTAssertFalse(String(reflecting: decoded.dispatches).contains("private-repo"))
        for json in [#"{"seats":[]}"#, #"{"dispatches":null}"#, #"{"dispatches":"unknown"}"#] {
            XCTAssertTrue(try JSONDecoder().decode(SeatStatusList.self, from: Data(json.utf8)).dispatches.isEmpty)
        }
    }

    func testSeatsModelRefreshReplacesDispatchSnapshot() async {
        var status = #"{"dispatches":[{"owner":{"kind":"task","task":912},"state":"running","startedAt":1000}]}"#
        let server = StubServer { request in
            XCTAssertEqual(request.target, "/api/seats/status")
            return .json(status)
        }
        let model = SeatsModel(client: server.client())
        await model.loadStatus()
        XCTAssertEqual(model.dispatches.count, 1)
        XCTAssertEqual(TaskDispatchActivity.running(model.dispatches, task: 912).first?.startedAt, 1000)
        status = #"{"seats":[]}"#
        await model.loadStatus()
        XCTAssertTrue(model.dispatches.isEmpty)
    }

    func testActivityLineMatchesMac() {
        for (start, last, alongside, expected, quiet) in [
            (-12, Optional(-1), false, "正在：读 guard.ts · 已跑 12 分钟", false),
            (-12, nil, false, "已跑 12 分钟", false),
            (0, nil, false, "刚开始", false),
            (1, nil, false, "刚开始", false),
            (-125, nil, false, "已跑 2 小时", false),
            (-12, -4, false, "正在：读 guard.ts · 已跑 12 分钟", false),
            (-12, -5, false, "正在：读 guard.ts · 5 分钟没动静", true),
            (-125, -65, false, "正在：读 guard.ts · 1 小时没动静", true),
            (-12, -1, true, "派出的单：读 guard.ts · 已跑 12 分钟", false)
        ] {
            let line = TaskDispatchActivity.line(dispatch(start: start, last: last), alongside: alongside, now: now)
            XCTAssertEqual(line.text, expected)
            XCTAssertEqual(line.quiet, quiet)
        }
    }

    func testRunningDispatchesSortByStartAndSeat() {
        let old = dispatch(last: -4, seat: "review")
        let recent = dispatch(start: -20, seat: "write")
        let unknown = dispatch(start: -1, last: nil)
        let tied = dispatch(last: -5, seat: "draft")
        var done = dispatch(last: 0); done.state = "done"
        let other = SeatDispatch(owner: .init(kind: "task", task: 913), state: "running", startedAt: at(0))
        XCTAssertEqual(TaskDispatchActivity.running([old, unknown, done, other, recent, tied], task: 912),
                       [recent, tied, old, unknown])
        XCTAssertEqual(TaskDispatchActivity.running([unknown, dispatch(last: nil)], task: 912), [dispatch(last: nil), unknown])
        XCTAssertEqual(TaskDispatchActivity.running([recent, dispatch()], task: 912), [recent, dispatch()])
        XCTAssertTrue(TaskDispatchActivity.running([done, other], task: 912).isEmpty)
        XCTAssertNotEqual(old.id, tied.id)
        XCTAssertNotEqual(old.id, dispatch(start: -2, seat: old.seat).id)
        XCTAssertEqual(old.id, dispatch(last: -8, seat: old.seat).id)
    }

    func testSeatRowsAndCardLimit() {
        let work = dispatch(seat: "write")
        let review = dispatch(start: -10, last: -8, seat: "review")
        let seat = Seat(name: "write", label: "Runner · Work · Model", adapter: "aiw", model: nil, effort: nil,
                        cost: "", private: false, canMain: false, canLead: false, local: false)
        let active = TaskDispatchActivity.seatRow(work, seat: seat, alongside: true, now: now)
        let quiet = TaskDispatchActivity.seatRow(review, seat: nil, now: now)
        XCTAssertEqual(active.text, "Model · Work — 派出的单：读 guard.ts · 已跑 12 分钟")
        XCTAssertFalse(active.quiet)
        XCTAssertEqual(quiet.text, "review — 正在：读 guard.ts · 8 分钟没动静")
        XCTAssertTrue(quiet.quiet)
        XCTAssertEqual(TaskDispatchActivity.seatRow(dispatch(last: nil), seat: nil, now: now).text, "未知 — 已跑 12 分钟")
        let draft = dispatch(start: -8, seat: "draft")
        let fourth = dispatch(start: -5, seat: "fourth")
        let running = TaskDispatchActivity.running([fourth, draft, review, work], task: 912)
        XCTAssertEqual(Array(running.prefix(TaskDispatchActivity.cardLimit)), [work, review, draft])
        XCTAssertEqual(L.dispatchActivity.moreSeats(running.count - TaskDispatchActivity.cardLimit), "还有 1 个座位在做")
    }

    func testEnglishAndLastFiveSteps() {
        L.with(.en) {
            XCTAssertEqual(TaskDispatchActivity.line(dispatch(), now: now).text, "Now: 读 guard.ts · running 12 min")
            XCTAssertEqual(TaskDispatchActivity.line(dispatch(), alongside: true, now: now).text, "Dispatched: 读 guard.ts · running 12 min")
            XCTAssertEqual(TaskDispatchActivity.line(dispatch(last: -5), now: now).text, "Now: 读 guard.ts · 5 min quiet")
            XCTAssertEqual(TaskDispatchActivity.seatRow(dispatch(seat: "review"), seat: nil, now: now).text,
                           "review — Now: 读 guard.ts · running 12 min")
            XCTAssertEqual(L.dispatchActivity.moreSeats(1), "1 more seat working")
            XCTAssertEqual(L.dispatchActivity.moreSeats(2), "2 more seats working")
            XCTAssertEqual(L.dispatchActivity.steps, "Last 5 steps")
            XCTAssertEqual(TaskDispatchActivity.steps(dispatch(), now: now), ["读 guard.ts · 1 min ago"])
        }
        var many = dispatch()
        many.activity = .init(steps: (1...6).map { .init(text: "步骤 \($0)", at: at(-$0)) }, lastAt: at(-1))
        XCTAssertEqual(TaskDispatchActivity.steps(many, now: now), (1...5).map { "步骤 \($0) · \($0) 分钟前" })
        XCTAssertEqual(DispatchActivityZh.step("读 guard.ts", minutes: 0), "读 guard.ts · 刚刚")
        XCTAssertEqual(TaskDispatchActivity.steps(dispatch(last: nil), now: now), [])
    }
}
