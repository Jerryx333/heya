import XCTest
@testable import Heya

/// "状态": `GET /api/status` is the router's `statusData()`, laid out like the Discord `/status`; anything else
/// must still lay out without crashing.
final class StatusFormatTests: XCTestCase {
    private var calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        return calendar
    }()
    private let now = Date(timeIntervalSince1970: 1_792_690_000)

    private func sections(_ json: String) throws -> [StatusFormat.Section] {
        StatusFormat.sections(try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)), calendar: calendar, now: now)
    }

    private func report(_ json: String) throws -> StatusReport { try StatusReport.parse(Data(json.utf8)) }

    private func values(_ section: StatusFormat.Section?) -> [String: String] {
        Dictionary((section?.rows ?? []).map { ($0.label, $0.value) }, uniquingKeysWith: { a, _ in a })
    }

    func testTheRoutersStatus() throws {
        let parsed = try report(#"""
        {"session":{"kind":"claude","model":null,"effort":"high","modelIsDefault":true,"effortIsDefault":false,
          "contextTokens":84213,"windowTokens":200000,"contextRatio":0.8,"status":"active","createdAt":1792689000000,
          "lastTurnAt":1792600000000,"pendingAction":"restart"},
         "turn":{"inFlight":1,"queued":2,"approvals":1,"questions":0},
         "tasks":{"running":2,"idle":1,"total":3}}
        """#)
        guard case let .agent(status) = parsed else { return XCTFail("not read as the router's status: \(parsed)") }
        let result = StatusFormat.sections(parsed, calendar: calendar, now: now)
        XCTAssertEqual(result.map(\.title), ["会话", "这一轮", "任务会话"])
        let session = values(result.first)
        XCTAssertEqual(result[0].rows.map(\.label), ["状态", "模型", "思考档位", "上下文", "开始于", "上一轮结束于", "等着执行"])
        XCTAssertEqual(session["状态"], "运行中")
        XCTAssertEqual(result[0].rows[0].dot, .online)
        XCTAssertEqual(session["模型"], "Claude 默认")
        XCTAssertEqual(session["思考档位"], "high")
        XCTAssertEqual(session["上下文"], "约 84k / 200k（42%）")
        XCTAssertEqual(session["开始于"], "01:10", "today: the time only")
        XCTAssertEqual(session["上一轮结束于"], "10月22日 00:26")
        XCTAssertEqual(session["等着执行"], "重启 Heya（换模型或档位）")
        let context = try XCTUnwrap(result[0].rows.first { $0.label == "上下文" })
        XCTAssertEqual(context.meter?.fraction ?? 0, 0.421, accuracy: 0.001)
        XCTAssertEqual(context.meter?.mark, 0.8)
        XCTAssertEqual(context.note, "超过 80% 会在下一条消息前换新会话")
        XCTAssertEqual(values(result[1]), ["状态": "在跑（1 条消息）", "排队": "2 条", "待批审批": "1 个", "待答提问": "0 个"])
        XCTAssertEqual(values(result[2]), ["在做": "2 个", "待命": "1 个", "一共": "3 个"])
        XCTAssertEqual(status.session?.kind, "claude")
    }

    func testNoSessionYetAndQuietCounts() throws {
        let result = StatusFormat.sections(try report(#"""
        {"session":null,"turn":{"inFlight":0,"queued":0,"approvals":0,"questions":0},"tasks":{"running":0,"idle":0,"total":0}}
        """#), calendar: calendar, now: now)
        XCTAssertEqual(values(result[0]), ["会话": "还没有，发一条消息就会开一个"])
        XCTAssertEqual(values(result[1])["状态"], "空闲")
        XCTAssertEqual(result[1].rows.first?.dot, .quiet)
        XCTAssertEqual(values(result[2]), ["任务会话": "没有"])

        // A codex session before its first answer, starting up.
        let codex = StatusFormat.sections(try report(#"""
        {"session":{"kind":"codex","model":"gpt-5","effort":null,"contextTokens":null,"windowTokens":272000,"contextRatio":0.8,
          "status":"starting","createdAt":1792689000000,"lastTurnAt":null,"pendingAction":null},
         "turn":{"inFlight":0,"queued":1,"approvals":0,"questions":0},"tasks":{"running":0,"idle":0,"total":0}}
        """#), calendar: calendar, now: now)
        let session = values(codex[0])
        XCTAssertEqual(session["状态"], "启动中")
        XCTAssertEqual(session["模型"], "gpt-5")
        XCTAssertEqual(session["思考档位"], "codex 默认")
        XCTAssertEqual(session["上下文"], "还没统计")
        XCTAssertEqual(session["上一轮结束于"], "—")
        XCTAssertNil(session["等着执行"])
        XCTAssertNil(codex[0].rows.first { $0.label == "上下文" }?.meter)
    }

    func testOtherShapesFallBackToTheGenericLayout() throws {
        // Counts that are not numbers, or a part missing: not the router's shape.
        XCTAssertEqual(try report(#"{"session":null,"turn":{"inFlight":"1"},"tasks":{"running":0,"idle":0,"total":0}}"#).isAgent, false)
        XCTAssertEqual(try report(#"{"turn":{"inFlight":0,"queued":0,"approvals":0,"questions":0},"tasks":{"running":0,"idle":0,"total":0}}"#).isAgent, false)
        XCTAssertEqual(try report(#"[1]"#).isAgent, false)
        XCTAssertThrowsError(try report("not json"))
        // Odd values inside the session do not spoil the rest.
        let odd = try report(#"""
        {"session":{"kind":7,"contextTokens":-5,"windowTokens":0,"contextRatio":3,"status":null},
         "turn":{"inFlight":0,"queued":0,"approvals":0,"questions":0},"tasks":{"running":0,"idle":0,"total":0}}
        """#)
        XCTAssertEqual(odd.isAgent, true)
        let session = values(StatusFormat.sections(odd, calendar: calendar, now: now).first)
        XCTAssertEqual(session["上下文"], "还没统计")
        XCTAssertEqual(session["状态"], "启动中")
        XCTAssertEqual(session["模型"], "Claude 默认")
    }

    func testAPlausibleShape() throws {
        let result = try sections(#"""
        {"session":{"kind":"claude","model":"opus","effort":null,"status":"active","contextTokens":84000,"windowTokens":200000,
          "contextRatio":0.6,"createdAt":1792689000000,"lastTurnAt":1792600000000,"pendingAction":"new"},
         "turn":{"inFlight":1,"queued":0,"approvals":2,"questions":0},
         "tasks":[{"id":13,"title":"修串号","status":"running"}],
         "busy":true}
        """#)
        XCTAssertEqual(result.map(\.title), [nil, "会话", "这一轮", "任务会话 1"])
        XCTAssertEqual(result[0].rows, [StatusFormat.Row(label: "busy", value: "是", mono: false)], "unknown keys show as they are")
        let session = Dictionary(uniqueKeysWithValues: result[1].rows.map { ($0.label, $0.value) })
        XCTAssertEqual(session["模型"], "opus")
        XCTAssertEqual(session["思考档位"], "—")
        XCTAssertEqual(session["类型"], "Claude")
        XCTAssertEqual(session["状态"], "运行中")
        XCTAssertEqual(session["上下文"], "约 84k")
        XCTAssertEqual(session["上下文窗口"], "约 200k")
        XCTAssertEqual(session["换会话阈值"], "60%")
        XCTAssertEqual(session["开始于"], "01:10", "today: the time only")
        XCTAssertEqual(session["上一轮结束于"], "10月22日 00:26")
        XCTAssertEqual(session["等着执行"], "换新会话")
        XCTAssertEqual(result[1].rows.first?.label, "模型", "known keys in a fixed order")
        XCTAssertEqual(result[2].rows.map(\.value), ["1", "0", "2", "0"])
        XCTAssertEqual(result[3].rows.map(\.label), ["状态", "编号", "标题"])
    }

    func testAnyShapeLaysOut() throws {
        XCTAssertEqual(try sections(#""ok""#), [StatusFormat.Section(title: nil, rows: [StatusFormat.Row(label: "状态", value: "ok", mono: false)])])
        XCTAssertEqual(try sections("[1,2]").first?.rows.first?.value, "1、2")
        XCTAssertEqual(try sections("{}"), [])
        XCTAssertEqual(try sections("null").first?.rows.first?.value, "—")
        let nested = try sections(#"{"a":{"b":{"c":1.5}},"list":[],"mixed":[1,{"x":true}]}"#)
        XCTAssertEqual(nested.first?.rows, [StatusFormat.Row(label: "list", value: "无", mono: false)])
        XCTAssertEqual(nested.first(where: { $0.title == "a" })?.rows, [StatusFormat.Row(label: "b · c", value: "1.50", mono: true)])
        XCTAssertEqual(nested.filter { $0.title?.hasPrefix("mixed") == true }.count, 2)
        XCTAssertEqual(StatusFormat.text(.number(1e300), key: "createdAt"), "1e+300", "not a time, and not 300 digits")
        XCTAssertEqual(StatusFormat.text(.number(-3), key: "queued"), "-3")
    }
}

private extension StatusReport {
    var isAgent: Bool { if case .agent = self { return true } else { return false } }
}
