import XCTest
@testable import Heya

final class TaskUsageTests: XCTestCase {
    func testDecodesUsageAndWritesIt() throws {
        let json = """
        {"id":430,"title":"t","status":"idle","usage":{"tokens":3210000,"input":1200,"output":85000,"cacheRead":3000000,"cacheWrite":123800,
         "activeMs":3900000,"unknown":2,"context":272281,"parts":[
         {"kind":"task","seat":"claude-opus","model":"claude-opus-5-5","runs":1,"unknown":0,"tokens":3100000,"input":1,"output":2,"cacheRead":3,"cacheWrite":4,"activeMs":3600000},
         {"kind":"dispatch","seat":"codex-sol","model":null,"runs":2,"unknown":2,"tokens":null,"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"activeMs":300000},
         {"kind":"dispatch","seat":7}]}}
        """
        let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
        let usage = try XCTUnwrap(task.usage)
        XCTAssertEqual(usage.parts.count, 3)
        XCTAssertEqual(usage.contextShort, "上下文 272K")
        XCTAssertEqual(usage.summary, "累计 3.2M token · 运行 1小时 05分 · 另有 2 处未知")
        XCTAssertEqual(usage.contextLine, "当前上下文 272K")
        XCTAssertFalse(usage.contextOver)
        XCTAssertEqual(usage.parts[0].name, "任务 · claude-opus · Opus 5.5")
        XCTAssertEqual(usage.parts[0].total, "3.1M · 1小时 00分")
        XCTAssertEqual(usage.parts[1].name, "派单 · codex-sol（2 次）")
        XCTAssertEqual(usage.parts[1].total, "未知 · 5分")
        XCTAssertEqual(usage.parts[1].detail, "跑的地方没记 token")
    }

    func testCostAtListPrice() throws {
        let json = """
        {"tokens":3000,"activeMs":0,"unknown":0,"costUsd":12.3456,"unpriced":1500,"parts":[
         {"kind":"task","seat":"claude-opus","model":"claude-opus-5-5","runs":1,"tokens":1000,"activeMs":60000,"costUsd":12.3456,"costFrom":"model"},
         {"kind":"dispatch","seat":"codex-sol","model":null,"runs":1,"tokens":500,"activeMs":null,"costUsd":0.004,"costFrom":"seat"},
         {"kind":"dispatch","seat":"qoder","model":"qwen","runs":1,"tokens":1500,"activeMs":null,"costUsd":null,"costFrom":null}]}
        """
        let usage = try JSONDecoder().decode(TaskUsage.self, from: Data(json.utf8))
        XCTAssertEqual(usage.costLine, "按官方接口价折算约 $12.35 · 另有 1.5K token 没法折算")
        XCTAssertEqual(usage.parts[0].total, "1.0K · 1分 · $12.35")
        XCTAssertEqual(usage.parts[1].total, "500 · <$0.01")
        XCTAssertEqual(usage.parts[2].total, "1.5K")
        XCTAssertTrue(usage.costNote?.contains("座位配置的模型") == true)
        XCTAssertEqual(TaskUsage.usd(1234.4), "$1,234")
        let old = try JSONDecoder().decode(TaskUsage.self, from: Data(#"{"tokens":1,"parts":[]}"#.utf8))
        XCTAssertNil(old.costLine)
        XCTAssertNil(old.costNote)
    }

    func testUnknownIsNotZeroAndOlderServerHasNone() throws {
        let unknown = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":1,"usage":{"tokens":null,"activeMs":0,"unknown":1,"parts":[]}}"#.utf8))
        XCTAssertEqual(unknown.usage?.tokens, nil)
        XCTAssertEqual(unknown.usage?.summary, "token 未知")
        XCTAssertNil(unknown.usage?.contextLine)
        XCTAssertNil(unknown.usage?.contextShort)
        let old = try JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":1,"usage":"odd"}"#.utf8))
        XCTAssertNil(old.usage)
    }

    /// Red only past 300,000 (改); nothing before the session's first call.
    func testContextRedAbove() throws {
        func usage(_ context: String) throws -> TaskUsage {
            try XCTUnwrap(JSONDecoder().decode(TaskSummary.self, from: Data(#"{"id":1,"usage":{"tokens":1,"parts":[],"context":\#(context)}}"#.utf8)).usage)
        }
        XCTAssertFalse(try usage("300000").contextOver)
        XCTAssertEqual(try usage("300000").contextLine, "当前上下文 300K")
        XCTAssertEqual(try usage("57907").contextShort, "上下文 58K")
        XCTAssertTrue(try usage("300001").contextOver)
        XCTAssertFalse(try usage("272000").contextOver)
        XCTAssertNil(try usage("null").contextLine)
        XCTAssertNil(try usage("0").contextShort)
        XCTAssertFalse(try usage("null").contextOver)
    }


    func testCountsAndTimes() {
        XCTAssertEqual(TaskUsage.count(980), "980")
        XCTAssertEqual(TaskUsage.count(1234), "1.2K")
        XCTAssertEqual(TaskUsage.count(210_400_678), "210M")
        XCTAssertEqual(TaskUsage.time(35_000), "35秒")
        XCTAssertEqual(TaskUsage.time(2_520_000), "42分")
        XCTAssertEqual(TaskUsage.time(3_900_000), "1小时 05分")
        // English keeps the short units.
        L.with(.en) {
            XCTAssertEqual(TaskUsage.time(35_000), "35s")
            XCTAssertEqual(TaskUsage.time(2_520_000), "42m")
            XCTAssertEqual(TaskUsage.time(3_900_000), "1h 05m")
        }
    }
}
