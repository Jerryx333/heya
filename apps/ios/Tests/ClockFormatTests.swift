import XCTest
@testable import Heya

/// A time of day is 24-hour in both languages (the owner asked for 24-hour in English too).
final class ClockFormatTests: XCTestCase {
    func testClockFollowsLanguage() {
        let utc = TimeZone(identifier: "UTC")!
        let afternoon = Date(timeIntervalSince1970: 1_793_800_000) // 2026-11-04 13:46 UTC
        XCTAssertEqual(ClockFormat.time(afternoon, timeZone: utc), "13:46")
        XCTAssertEqual(ClockFormat.stamp(afternoon, "M/d HH:mm", timeZone: utc), "11/4 13:46")
        XCTAssertEqual(ClockFormat.time(hour: 9, minute: 5), "09:05")
        XCTAssertEqual(ClockFormat.time(hour: 0, minute: 0), "00:00")
        L.with(.en) {
            XCTAssertEqual(ClockFormat.time(afternoon, timeZone: utc), "13:46")
            XCTAssertEqual(ClockFormat.stamp(afternoon, "M/d HH:mm", timeZone: utc), "11/4 13:46")
            XCTAssertEqual(ClockFormat.stamp(afternoon, "yyyy-MM-dd", timeZone: utc), "2026-11-04")
            XCTAssertEqual(ClockFormat.time(hour: 9, minute: 5), "09:05")
            XCTAssertEqual(ClockFormat.time(hour: 0, minute: 0), "00:00")
            XCTAssertEqual(ClockFormat.time(hour: 12, minute: 30), "12:30")
            XCTAssertEqual(ClockFormat.time(hour: 15, minute: 4), "15:04")
        }
    }
}
