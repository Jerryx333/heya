import Foundation

/// A small VT/xterm screen for a task's live terminal. herdr-core sends a full paint first, then the
/// program's raw output, and answers terminal queries itself, so this only has to draw: printing with wide characters,
/// cursor moves, erasing, scroll regions, the alternate screen and SGR colours. Anything else is read and dropped.
/// The repo adds no third-party packages (apps/ios/AGENTS.md), hence our own instead of SwiftTerm.
struct TermColor: Equatable, Hashable {
    enum Kind: Equatable, Hashable { case index(UInt8), rgb(UInt8, UInt8, UInt8) }
    let kind: Kind
}

struct TermStyle: Equatable, Hashable {
    var fg: TermColor?
    var bg: TermColor?
    var bold = false, dim = false, italic = false, underline = false, inverse = false
}

struct TermCell: Equatable {
    var text: String = " "
    var style = TermStyle()
    /// The right half of a wide character: drawn by the cell to its left.
    var continuation = false
    static let blank = TermCell()
}

final class TerminalEmulator {
    private(set) var cols: Int
    private(set) var rows: Int
    private var main: [[TermCell]]
    private var alternate: [[TermCell]]
    private(set) var usingAlternate = false
    private(set) var scrollback: [[TermCell]] = []
    let scrollbackLimit: Int
    private(set) var cursorX = 0, cursorY = 0
    private(set) var cursorVisible = true
    private var wrapPending = false
    private var style = TermStyle()
    private var saved: (x: Int, y: Int, style: TermStyle) = (0, 0, TermStyle())
    private var top = 0, bottom: Int

    private enum State { case ground, escape, csi, osc, oscEscape, string, stringEscape, charset }
    private var state = State.ground
    private var params = "", intermediates = "", privateMarker: Character?
    private var utf8: [UInt8] = []
    private var utf8Need = 0

    init(cols: Int = 80, rows: Int = 24, scrollbackLimit: Int = 500) {
        self.cols = max(1, cols); self.rows = max(1, rows); self.scrollbackLimit = scrollbackLimit
        main = Self.grid(self.cols, self.rows); alternate = Self.grid(self.cols, self.rows); bottom = self.rows - 1
    }
    private static func grid(_ cols: Int, _ rows: Int) -> [[TermCell]] { Array(repeating: Array(repeating: .blank, count: cols), count: rows) }

    /// The rows on screen now.
    var screen: [[TermCell]] { usingAlternate ? alternate : main }
    /// What to show: history above the screen, except on the alternate screen, which has none.
    var lines: [[TermCell]] { usingAlternate ? alternate : scrollback + main }
    /// One row as plain text, trailing blanks dropped (tests and accessibility).
    static func text(_ row: [TermCell]) -> String {
        var out = ""
        for cell in row where !cell.continuation { out += cell.text }
        while out.hasSuffix(" ") { out.removeLast() }
        return out
    }

    // MARK: Input

    func feed(_ data: Data) { for byte in data { feedByte(byte) } }
    func feed(_ string: String) { feed(Data(string.utf8)) }

    private func feedByte(_ byte: UInt8) {
        if utf8Need > 0 {
            if byte & 0xC0 == 0x80 {
                utf8.append(byte); utf8Need -= 1
                if utf8Need == 0 { if let s = String(bytes: utf8, encoding: .utf8) { for scalar in s.unicodeScalars { handle(scalar) } }; utf8 = [] }
                return
            }
            utf8 = []; utf8Need = 0
            handle("\u{FFFD}")
        }
        switch byte {
        case 0x00..<0x80: handle(Unicode.Scalar(byte))
        case 0xC2...0xDF: utf8 = [byte]; utf8Need = 1
        case 0xE0...0xEF: utf8 = [byte]; utf8Need = 2
        case 0xF0...0xF4: utf8 = [byte]; utf8Need = 3
        default: handle("\u{FFFD}")
        }
    }

    private func handle(_ scalar: Unicode.Scalar) {
        let v = scalar.value
        switch state {
        case .ground:
            if v < 0x20 || v == 0x7F { control(v) } else { print(scalar) }
        case .escape: escape(scalar)
        case .csi:
            if v == 0x1B { state = .escape; return }
            if v < 0x20 { control(v); return }
            let c = Character(scalar)
            if (0x30...0x3F).contains(v) {
                if params.isEmpty, intermediates.isEmpty, privateMarker == nil, "?<=>".contains(c) { privateMarker = c } else if params.count < 256 { params.append(c) }
            } else if (0x20...0x2F).contains(v) { intermediates.append(c) }
            else if (0x40...0x7E).contains(v) { state = .ground; csi(c) }
            else { state = .ground }
        case .osc:
            if v == 0x07 { state = .ground } else if v == 0x1B { state = .oscEscape }
        case .oscEscape: state = v == 0x5C ? .ground : .osc
        case .string: if v == 0x1B { state = .stringEscape } else if v == 0x07 { state = .ground }
        case .stringEscape: state = v == 0x5C ? .ground : .string
        case .charset: state = .ground
        }
    }

    private func control(_ v: UInt32) {
        switch v {
        case 0x08: wrapPending = false; cursorX = max(0, cursorX - 1)
        case 0x09: wrapPending = false; cursorX = min(cols - 1, (cursorX / 8 + 1) * 8)
        case 0x0A, 0x0B, 0x0C: lineFeed()
        case 0x0D: wrapPending = false; cursorX = 0
        case 0x1B: state = .escape; params = ""; intermediates = ""; privateMarker = nil
        default: break
        }
    }

    private func escape(_ scalar: Unicode.Scalar) {
        state = .ground
        switch scalar {
        case "[": state = .csi; params = ""; intermediates = ""; privateMarker = nil
        case "]": state = .osc
        case "P", "X", "^", "_": state = .string
        case "(", ")", "*", "+", "-", ".", "/", "#", "%": state = .charset
        case "7": saved = (cursorX, cursorY, style)
        case "8": cursorX = min(saved.x, cols - 1); cursorY = min(saved.y, rows - 1); style = saved.style; wrapPending = false
        case "D": lineFeed()
        case "E": cursorX = 0; lineFeed()
        case "M": reverseIndex()
        case "c": reset()
        default: break
        }
    }

    // MARK: Printing

    static func width(_ scalar: Unicode.Scalar) -> Int {
        let v = scalar.value
        if v == 0x200B || (0x200C...0x200F).contains(v) || (0xFE00...0xFE0F).contains(v) || (0x0300...0x036F).contains(v)
            || (0x1AB0...0x1AFF).contains(v) || (0x20D0...0x20FF).contains(v) || v == 0x200D { return 0 }
        if (0x1100...0x115F).contains(v) || (0x2E80...0x303E).contains(v) || (0x3041...0x33FF).contains(v)
            || (0x3400...0x4DBF).contains(v) || (0x4E00...0x9FFF).contains(v) || (0xA000...0xA4CF).contains(v)
            || (0xAC00...0xD7A3).contains(v) || (0xF900...0xFAFF).contains(v) || (0xFE30...0xFE4F).contains(v)
            || (0xFF00...0xFF60).contains(v) || (0xFFE0...0xFFE6).contains(v) || (0x1F300...0x1F64F).contains(v)
            || (0x1F900...0x1F9FF).contains(v) || (0x20000...0x3FFFD).contains(v) { return 2 }
        return 1
    }

    private func print(_ scalar: Unicode.Scalar) {
        let w = Self.width(scalar)
        if w == 0 {
            // A combining mark joins the character before it.
            let x = wrapPending ? cursorX : max(0, cursorX - 1)
            mutate { $0[cursorY][x].text.unicodeScalars.append(scalar) }
            return
        }
        if wrapPending { wrapPending = false; cursorX = 0; lineFeed() }
        if w == 2, cursorX == cols - 1 { mutate { $0[cursorY][cursorX] = blankCell() }; cursorX = 0; lineFeed() }
        let x = cursorX, y = cursorY, cell = TermCell(text: String(scalar), style: style)
        mutate { grid in
            // Overwriting half of a wide character clears the other half.
            if grid[y][x].continuation, x > 0 { grid[y][x - 1] = .blank }
            if x + 1 < self.cols, grid[y][x + 1].continuation { grid[y][x + 1] = .blank }
            grid[y][x] = cell
            if w == 2, x + 1 < self.cols { grid[y][x + 1] = TermCell(text: "", style: cell.style, continuation: true) }
        }
        if x + w >= cols { cursorX = cols - 1; wrapPending = true } else { cursorX = x + w }
    }

    private func mutate(_ change: (inout [[TermCell]]) -> Void) {
        if usingAlternate { change(&alternate) } else { change(&main) }
    }
    private func blankCell() -> TermCell { TermCell(text: " ", style: TermStyle(bg: style.bg)) }
    private func blankRow() -> [TermCell] { Array(repeating: blankCell(), count: cols) }

    // MARK: Scrolling

    private func lineFeed() {
        wrapPending = false
        if cursorY == bottom { scrollUp(1) } else if cursorY < rows - 1 { cursorY += 1 }
    }
    private func reverseIndex() {
        wrapPending = false
        if cursorY == top { scrollDown(1) } else if cursorY > 0 { cursorY -= 1 }
    }
    private func scrollUp(_ n: Int, from start: Int? = nil) {
        let first = start ?? top
        guard first <= bottom else { return }
        for _ in 0..<min(n, bottom - first + 1) {
            let removed = screen[first]
            if !usingAlternate, first == 0 {
                scrollback.append(removed)
                if scrollback.count > scrollbackLimit { scrollback.removeFirst(scrollback.count - scrollbackLimit) }
            }
            let blank = blankRow(), last = bottom
            mutate { $0.remove(at: first); $0.insert(blank, at: last) }
        }
    }
    private func scrollDown(_ n: Int, from start: Int? = nil) {
        let first = start ?? top
        guard first <= bottom else { return }
        for _ in 0..<min(n, bottom - first + 1) {
            let blank = blankRow(), last = bottom
            mutate { $0.remove(at: last); $0.insert(blank, at: first) }
        }
    }

    // MARK: CSI

    /// Every number capped at 9999 before any arithmetic (an output line can say `CSI 9223372036854775807 C`).
    private func numbers() -> [Int] {
        params.split(separator: ";", omittingEmptySubsequences: false).prefix(32).map { part in
            let digits = (part.split(separator: ":").first ?? "").prefix(5)
            return min(9999, Int(digits) ?? 0)
        }
    }
    private func arg(_ list: [Int], _ i: Int, _ fallback: Int = 1) -> Int { i < list.count && list[i] > 0 ? list[i] : fallback }

    private func csi(_ final: Character) {
        let p = numbers()
        if let marker = privateMarker {
            if marker == "?", final == "h" || final == "l" { modes(p, on: final == "h") }
            return
        }
        guard intermediates.isEmpty else { return }
        let n = arg(p, 0)
        switch final {
        case "A": cursorY = max(cursorY >= top ? top : 0, cursorY - n); wrapPending = false
        case "B": cursorY = min(cursorY <= bottom ? bottom : rows - 1, cursorY + n); wrapPending = false
        case "C", "a": cursorX = min(cols - 1, cursorX + n); wrapPending = false
        case "D": cursorX = max(0, cursorX - n); wrapPending = false
        case "E": cursorY = min(rows - 1, cursorY + n); cursorX = 0; wrapPending = false
        case "F": cursorY = max(0, cursorY - n); cursorX = 0; wrapPending = false
        case "G", "`": cursorX = min(cols - 1, n - 1); wrapPending = false
        case "H", "f": cursorY = min(rows - 1, arg(p, 0) - 1); cursorX = min(cols - 1, arg(p, 1) - 1); wrapPending = false
        case "d": cursorY = min(rows - 1, n - 1); wrapPending = false
        case "e": cursorY = min(rows - 1, cursorY + n); wrapPending = false
        case "I": cursorX = min(cols - 1, (cursorX / 8 + n) * 8); wrapPending = false
        case "Z": cursorX = max(0, ((cursorX - 1) / 8 - (n - 1)) * 8); wrapPending = false
        case "J": eraseDisplay(p.first ?? 0)
        case "K": eraseLine(p.first ?? 0)
        case "X": let x = cursorX, y = cursorY, blank = blankCell(); mutate { for i in x..<min(self.cols, x + n) { $0[y][i] = blank } }
        case "@": let x = cursorX, y = cursorY, blank = blankCell()
            mutate { for _ in 0..<min(n, self.cols - x) { $0[y].insert(blank, at: x); $0[y].removeLast() } }
        case "P": let x = cursorX, y = cursorY, blank = blankCell()
            mutate { for _ in 0..<min(n, self.cols - x) { $0[y].remove(at: x); $0[y].append(blank) } }
        case "L": if (top...bottom).contains(cursorY) { scrollDown(n, from: cursorY); cursorX = 0 }
        case "M": if (top...bottom).contains(cursorY) { scrollUp(n, from: cursorY); cursorX = 0 }
        case "S": scrollUp(n)
        case "T": scrollDown(n)
        case "m": sgr(p)
        case "r":
            let t = arg(p, 0) - 1, b = arg(p, 1, rows) - 1
            if t < b, b < rows { top = t; bottom = b } else { top = 0; bottom = rows - 1 }
            cursorX = 0; cursorY = 0; wrapPending = false
        case "s": saved = (cursorX, cursorY, style)
        case "u": cursorX = min(saved.x, cols - 1); cursorY = min(saved.y, rows - 1); wrapPending = false
        default: break
        }
    }

    private func modes(_ p: [Int], on: Bool) {
        for mode in p {
            switch mode {
            case 25: cursorVisible = on
            case 47, 1047, 1049:
                guard on != usingAlternate else { continue }
                if on {
                    if mode == 1049 { saved = (cursorX, cursorY, style) }
                    alternate = Self.grid(cols, rows); usingAlternate = true
                } else {
                    usingAlternate = false
                    if mode == 1049 { cursorX = min(saved.x, cols - 1); cursorY = min(saved.y, rows - 1); style = saved.style }
                }
                wrapPending = false
            default: break
            }
        }
    }

    private func eraseDisplay(_ mode: Int) {
        let x = cursorX, y = cursorY, blank = blankCell(), width = cols, height = rows
        switch mode {
        case 0: mutate { for i in x..<width { $0[y][i] = blank }; for r in (y + 1)..<max(y + 1, height) { $0[r] = Array(repeating: blank, count: width) } }
        case 1: mutate { for r in 0..<y { $0[r] = Array(repeating: blank, count: width) }; for i in 0...min(x, width - 1) { $0[y][i] = blank } }
        case 2: mutate { for r in 0..<height { $0[r] = Array(repeating: blank, count: width) } }
        case 3: scrollback = []
        default: break
        }
    }
    private func eraseLine(_ mode: Int) {
        let x = cursorX, y = cursorY, blank = blankCell(), width = cols
        switch mode {
        case 0: mutate { for i in x..<width { $0[y][i] = blank } }
        case 1: mutate { for i in 0...min(x, width - 1) { $0[y][i] = blank } }
        case 2: mutate { $0[y] = Array(repeating: blank, count: width) }
        default: break
        }
    }

    private func sgr(_ p: [Int]) {
        var list = p.isEmpty ? [0] : p
        var i = 0
        func color(_ base: Int) -> TermColor? {
            guard i + 1 < list.count else { return nil }
            if list[i + 1] == 5, i + 2 < list.count { defer { i += 2 }; return TermColor(kind: .index(UInt8(clamping: list[i + 2]))) }
            if list[i + 1] == 2, i + 4 < list.count {
                defer { i += 4 }
                return TermColor(kind: .rgb(UInt8(clamping: list[i + 2]), UInt8(clamping: list[i + 3]), UInt8(clamping: list[i + 4])))
            }
            return nil
        }
        if list.count > 64 { list = Array(list.prefix(64)) }
        while i < list.count {
            let code = list[i]
            switch code {
            case 0: style = TermStyle()
            case 1: style.bold = true
            case 2: style.dim = true
            case 3: style.italic = true
            case 4: style.underline = true
            case 7: style.inverse = true
            case 22: style.bold = false; style.dim = false
            case 23: style.italic = false
            case 24: style.underline = false
            case 27: style.inverse = false
            case 30...37: style.fg = TermColor(kind: .index(UInt8(code - 30)))
            case 38: style.fg = color(38)
            case 39: style.fg = nil
            case 40...47: style.bg = TermColor(kind: .index(UInt8(code - 40)))
            case 48: style.bg = color(48)
            case 49: style.bg = nil
            case 90...97: style.fg = TermColor(kind: .index(UInt8(code - 90 + 8)))
            case 100...107: style.bg = TermColor(kind: .index(UInt8(code - 100 + 8)))
            default: break
            }
            i += 1
        }
    }

    // MARK: Size

    func resize(cols newCols: Int, rows newRows: Int) {
        let c = max(1, min(newCols, 1000)), r = max(1, min(newRows, 500))
        guard c != cols || r != rows else { return }
        func fit(_ grid: [[TermCell]], keepHistory: Bool) -> [[TermCell]] {
            var rowsOut = grid.map { row -> [TermCell] in
                var line = Array(row.prefix(c))
                if line.last?.text == "" && line.last?.continuation == false { line[line.count - 1] = .blank }
                if line.count < c { line += Array(repeating: .blank, count: c - line.count) }
                return line
            }
            if rowsOut.count > r {
                // Keep the cursor's row on screen: rows above it go into history, the rest come off the bottom.
                let dropTop = max(0, cursorY - (r - 1))
                if keepHistory { scrollback += rowsOut.prefix(dropTop) }
                rowsOut.removeFirst(dropTop)
                rowsOut.removeLast(rowsOut.count - r)
                cursorY -= dropTop
            } else if rowsOut.count < r { rowsOut += Array(repeating: Array(repeating: .blank, count: c), count: r - rowsOut.count) }
            return rowsOut
        }
        let y = cursorY
        main = fit(main, keepHistory: true)
        let mainY = cursorY
        cursorY = y
        alternate = fit(alternate, keepHistory: false)
        if !usingAlternate { cursorY = mainY }
        if scrollback.count > scrollbackLimit { scrollback.removeFirst(scrollback.count - scrollbackLimit) }
        scrollback = scrollback.map { row in Array(row.prefix(c)) + Array(repeating: .blank, count: max(0, c - row.count)) }
        cols = c; rows = r; top = 0; bottom = r - 1
        cursorX = min(cursorX, c - 1); cursorY = max(0, min(cursorY, r - 1)); wrapPending = false
    }

    func reset() {
        main = Self.grid(cols, rows); alternate = Self.grid(cols, rows); usingAlternate = false; scrollback = []
        cursorX = 0; cursorY = 0; style = TermStyle(); top = 0; bottom = rows - 1; wrapPending = false; cursorVisible = true; state = .ground
    }
}
