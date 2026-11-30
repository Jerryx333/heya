import XCTest
@testable import Heya

final class TerminalEmulatorTests: XCTestCase {
    private func rows(_ t: TerminalEmulator) -> [String] { t.screen.map(TerminalEmulator.text) }

    func testPrintWrapAndScrollIntoHistory() {
        let t = TerminalEmulator(cols: 5, rows: 2)
        t.feed("abcdefg\r\nxy")
        XCTAssertEqual(rows(t), ["fg", "xy"])
        XCTAssertEqual(t.scrollback.map(TerminalEmulator.text), ["abcde"])
    }

    func testCursorMovesEraseAndSgr() {
        let t = TerminalEmulator(cols: 10, rows: 3)
        t.feed("hello\u{1b}[1;3H\u{1b}[31mX\u{1b}[0m\u{1b}[2;1Hline\u{1b}[1D\u{1b}[K")
        XCTAssertEqual(rows(t), ["heXlo", "lin", ""])
        XCTAssertEqual(t.screen[0][2].style.fg, TermColor(kind: .index(1)))
        XCTAssertNil(t.screen[0][3].style.fg)
        t.feed("\u{1b}[2J")
        XCTAssertEqual(rows(t), ["", "", ""])
    }

    func testWideCharactersAndUTF8SplitAcrossChunks() {
        let t = TerminalEmulator(cols: 6, rows: 1)
        let bytes = Array("中a".utf8)
        t.feed(Data(bytes[0..<2])); t.feed(Data(bytes[2...]))
        XCTAssertEqual(rows(t), ["中a"])
        XCTAssertTrue(t.screen[0][1].continuation)
        XCTAssertEqual(t.cursorX, 3)
    }

    func testAlternateScreenRestoresMain() {
        let t = TerminalEmulator(cols: 8, rows: 2)
        t.feed("shell")
        t.feed("\u{1b}[?1049h\u{1b}[Htui")
        XCTAssertEqual(rows(t), ["tui", ""])
        XCTAssertTrue(t.usingAlternate)
        t.feed("\u{1b}[?1049l")
        XCTAssertEqual(rows(t), ["shell", ""])
    }

    func testScrollRegionInsertDeleteLines() {
        let t = TerminalEmulator(cols: 4, rows: 4)
        t.feed("a\r\nb\r\nc\r\nd")
        t.feed("\u{1b}[2;3r\u{1b}[3;1H\n")
        XCTAssertEqual(rows(t), ["a", "c", "", "d"])
        t.feed("\u{1b}[r\u{1b}[1;1H\u{1b}[L")
        XCTAssertEqual(rows(t), ["", "a", "c", ""])
    }

    func testOscAndUnknownSequencesAreDropped() {
        let t = TerminalEmulator(cols: 10, rows: 1)
        t.feed("\u{1b}]0;title\u{07}\u{1b}[?2004h\u{1b}[>4;2m\u{1b}(Bok\u{1b}P+q\u{1b}\\")
        XCTAssertEqual(rows(t), ["ok"])
    }

    func testResizeKeepsCursorRowAndTruncates() {
        let t = TerminalEmulator(cols: 6, rows: 3)
        t.feed("one\r\ntwo\r\nthree")
        t.resize(cols: 3, rows: 2)
        XCTAssertEqual(rows(t), ["two", "thr"])
        XCTAssertEqual(t.scrollback.map(TerminalEmulator.text), ["one"])
        XCTAssertEqual(t.cursorY, 1)
    }

    func testHugeParametersAndRandomBytesNeverCrash() {
        let t = TerminalEmulator(cols: 20, rows: 5)
        t.feed("a\u{1b}[9223372036854775807C\u{1b}[99999999999999999999I\u{1b}[18446744073709551616;9223372036854775807H\u{1b}[9999999999L\u{1b}[9999999999@x")
        t.feed("\u{1b}[" + String(repeating: "9;", count: 5000) + "m")
        var generator = SystemRandomNumberGenerator()
        for _ in 0..<200 {
            let bytes = (0..<512).map { _ in UInt8.random(in: 0...255, using: &generator) }
            t.feed(Data(bytes))
            if Bool.random() { t.resize(cols: Int.random(in: 1...60), rows: Int.random(in: 1...20)) }
        }
        XCTAssertLessThanOrEqual(t.cursorX, t.cols - 1)
        XCTAssertLessThanOrEqual(t.cursorY, t.rows - 1)
        XCTAssertEqual(t.screen.count, t.rows)
        XCTAssertTrue(t.screen.allSatisfy { $0.count == t.cols })
    }
}
