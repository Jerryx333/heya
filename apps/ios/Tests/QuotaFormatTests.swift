import XCTest
@testable import Heya

final class QuotaFormatTests: XCTestCase {
    private var calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        return c
    }()
    // 2026-11-08 Sunday 12:00 in Shanghai.
    private let now = Date(timeIntervalSince1970: 1_794_110_400)
    private func ms(_ hours: Double) -> Int64 { Int64((now.timeIntervalSince1970 + hours * 3600) * 1000) }

    func testEnglishQuotaAndRetainedLineFollowLanguage() {
        let quota = [QuotaAccount(name: "claude", at: ms(-2), windows: [.init(window: "week", used: 42, resetsAt: ms(3))])]
        let line = QuotaFormat.lines(quota, now: now, calendar: calendar)[0]
        XCTAssertEqual(line.title, "Claude 本周")
        L.with(.en) {
            XCTAssertEqual(QuotaFormat.short(quota, provider: "claude", now: now)?.text, "Quota 42%")
            XCTAssertEqual(line.title, "Claude This week")
            XCTAssertEqual(line.used, "42% used")
            XCTAssertEqual(line.reset, "Resets today at 15:00")
            XCTAssertEqual(line.age, "Reading from 10:00")
            XCTAssertEqual(QuotaFormat.when(ms(24 * 4 - 9), now: now, calendar: calendar), "Thursday at 03:00")
        }
        XCTAssertEqual(line.used, "已用 42%")
    }

    func testDecodesQuotaFromSeatStatus() throws {
        let json = #"{"seats":[],"quota":[{"name":"claude","at":1794110400000,"windows":[{"window":"week","used":42.4,"resetsAt":1794200000000}]},{"name":"codex","at":1,"windows":[{"window":"week","used":"x"}]},{"at":2}]}"#
        let list = try JSONDecoder().decode(SeatStatusList.self, from: Data(json.utf8))
        XCTAssertEqual(list.quota.count, 2)
        XCTAssertEqual(list.quota[0].windows, [QuotaAccount.Window(window: "week", used: 42, resetsAt: 1_794_200_000_000)])
        XCTAssertEqual(list.quota[1].windows, [])
        let old = try JSONDecoder().decode(SeatStatusList.self, from: Data(#"{"seats":[]}"#.utf8))
        XCTAssertEqual(old.quota, [])
    }

    func testProvider() {
        XCTAssertEqual(QuotaFormat.provider(model: "claude-opus-5-5", seat: "codex"), "claude")
        XCTAssertEqual(QuotaFormat.provider(model: "gpt-6.1-sol", seat: nil), "codex")
        XCTAssertEqual(QuotaFormat.provider(model: nil, seat: "codex-sol"), "codex")
        XCTAssertEqual(QuotaFormat.provider(model: nil, seat: "claude-opus"), "claude")
        XCTAssertEqual(QuotaFormat.provider(model: nil, seat: nil), "claude")
        XCTAssertNil(QuotaFormat.provider(model: "deepseek-v4", seat: "dsh"))
    }

    func testShortWarnsFromEighty() {
        let quota = [QuotaAccount(name: "claude", at: ms(0), windows: [.init(window: "week", used: 85, resetsAt: ms(30))]),
                     QuotaAccount(name: "codex", at: ms(0), windows: [.init(window: "week", used: 16, resetsAt: ms(-1))])]
        XCTAssertEqual(QuotaFormat.short(quota, provider: "claude", now: now)?.text, "额度 85%")
        XCTAssertEqual(QuotaFormat.short(quota, provider: "claude", now: now)?.warn, true)
        // Its reset has passed: back to nothing.
        XCTAssertEqual(QuotaFormat.short(quota, provider: "codex", now: now)?.text, "额度 0%")
        XCTAssertNil(QuotaFormat.short(quota, provider: nil, now: now))
    }

    func testLinesOwnAccountFirstWithResetAndAge() {
        let quota = [QuotaAccount(name: "claude", at: ms(-2), windows: [.init(window: "week", used: 42, resetsAt: ms(3))]),
                     QuotaAccount(name: "codex", at: ms(0), windows: [.init(window: "week", used: 16, resetsAt: ms(24 * 4 - 9))])]
        let lines = QuotaFormat.lines(quota, first: "codex", now: now, calendar: calendar)
        XCTAssertEqual(lines.map(\.title), ["Codex 本周", "Claude 本周"])
        XCTAssertEqual(lines[0].used, "已用 16%")
        XCTAssertEqual(lines[0].reset, "周四 03:00 重置")
        XCTAssertEqual(lines[0].age, "")
        XCTAssertEqual(lines[1].reset, "今天 15:00 重置")
        XCTAssertEqual(lines[1].age, "10:00 的数")
    }

    func testOldReadingSaysItsDay() {
        let quota = [QuotaAccount(name: "claude", at: ms(-14), windows: [.init(window: "week", used: 9, resetsAt: ms(100))]),
                     QuotaAccount(name: "codex", at: ms(-40), windows: [.init(window: "week", used: 9, resetsAt: ms(100))])]
        let lines = QuotaFormat.lines(quota, now: now, calendar: calendar)
        XCTAssertEqual(lines.map(\.age), ["昨天 22:00 的数", "11月6日 20:00 的数"])
    }

    func testWhen() {
        XCTAssertEqual(QuotaFormat.when(ms(15), now: now, calendar: calendar), "明天 03:00")
        XCTAssertEqual(QuotaFormat.when(ms(24 * 9), now: now, calendar: calendar), "11月17日 12:00")
    }
}
