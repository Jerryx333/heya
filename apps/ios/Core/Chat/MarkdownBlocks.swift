import Foundation

/// heya writes Discord-style Markdown. `AttributedString(markdown:)` renders the inline part (bold, italics,
/// code, links); this splits off what it cannot show as blocks: fenced code, headings, lists, tables, quotes and rules.
enum MarkdownBlock: Equatable {
    /// Inline Markdown; newlines are kept.
    case text(String)
    case code(String)
    case heading(String)
    case list([MarkdownListItem])
    /// A pipe table; every row has as many cells as the header.
    case table(header: [String], rows: [[String]])
    case quote(String)
    case rule
}

struct MarkdownListItem: Equatable {
    /// 0 at the margin, one more per two spaces of indent.
    let level: Int
    /// "•" or the item's number with its dot, "1.".
    let marker: String
    /// Inline Markdown; a wrapped continuation line joins with a newline.
    var text: String
}

enum MarkdownBlocks {
    static func parse(_ source: String) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var text: [Substring] = []
        var code: [Substring]?
        var items: [MarkdownListItem] = []
        var quote: [Substring] = []
        let lines = source.split(separator: "\n", omittingEmptySubsequences: false)

        func flushText() {
            // Blank lines at the edges of a text block are just spacing between blocks.
            while let first = text.first, first.trimmingCharacters(in: .whitespaces).isEmpty { text.removeFirst() }
            while let last = text.last, last.trimmingCharacters(in: .whitespaces).isEmpty { text.removeLast() }
            if !text.isEmpty { blocks.append(.text(text.joined(separator: "\n"))) }
            text = []
        }
        func flushList() {
            if !items.isEmpty { blocks.append(.list(items)) }
            items = []
        }
        func flushQuote() {
            if !quote.isEmpty { blocks.append(.quote(quote.joined(separator: "\n"))) }
            quote = []
        }
        func flush() {
            flushText()
            flushList()
            flushQuote()
        }

        var index = 0
        while index < lines.count {
            let line = lines[index]
            index += 1
            let trimmed = line.drop { $0 == " " }
            if trimmed.hasPrefix("```") {
                if let lines = code {
                    blocks.append(.code(lines.joined(separator: "\n")))
                    code = nil
                } else {
                    flush()
                    code = []
                }
                continue
            }
            if code != nil {
                code?.append(line)
                continue
            }
            let blank = trimmed.trimmingCharacters(in: .whitespaces).isEmpty
            if let heading = headingText(trimmed) {
                flush()
                blocks.append(.heading(heading))
                continue
            }
            if isRule(trimmed) {
                flush()
                blocks.append(.rule)
                continue
            }
            if trimmed.hasPrefix(">") {
                flushText()
                flushList()
                quote.append(trimmed.dropFirst().drop { $0 == " " })
                continue
            }
            flushQuote()
            if trimmed.hasPrefix("|"), index < lines.count, isDelimiterRow(lines[index]) {
                flush()
                let header = cells(trimmed)
                var rows: [[String]] = []
                index += 1
                while index < lines.count {
                    let row = lines[index].drop { $0 == " " }
                    guard row.hasPrefix("|") else { break }
                    var cells = cells(row)
                    cells = Array((cells + Array(repeating: "", count: header.count)).prefix(header.count))
                    rows.append(cells)
                    index += 1
                }
                blocks.append(.table(header: header, rows: rows))
                continue
            }
            if let item = listItem(line) {
                flushText()
                items.append(item)
                continue
            }
            if !items.isEmpty {
                // A blank line between items keeps the list; an indented line continues the item above.
                if blank, let next = lines[index...].first(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }),
                   listItem(next) != nil {
                    continue
                }
                if !blank, line.hasPrefix("  ") {
                    items[items.count - 1].text += "\n" + trimmed
                    continue
                }
                flushList()
            }
            text.append(line)
        }
        if let lines = code {
            // An unclosed fence: still show it as code.
            blocks.append(.code(lines.joined(separator: "\n")))
        }
        flush()
        return blocks
    }

    /// `# Title` … `###### Title` (a space after the hashes, as in CommonMark).
    private static func headingText(_ line: Substring) -> String? {
        let hashes = line.prefix { $0 == "#" }
        guard (1...6).contains(hashes.count) else { return nil }
        let rest = line.dropFirst(hashes.count)
        guard rest.first == " " else { return nil }
        let title = rest.trimmingCharacters(in: .whitespaces)
        return title.isEmpty ? nil : title
    }

    /// `---`, `***` or `___`, three or more.
    private static func isRule(_ line: Substring) -> Bool {
        let chars = line.filter { $0 != " " }
        guard chars.count >= 3, let first = chars.first, "-*_".contains(first) else { return false }
        return chars.allSatisfy { $0 == first }
    }

    /// `|---|:--:|`: the line under a table's header.
    private static func isDelimiterRow(_ line: Substring) -> Bool {
        let cells = cells(line.drop { $0 == " " })
        return !cells.isEmpty && cells.allSatisfy { cell in
            cell.contains("-") && cell.allSatisfy { "-: ".contains($0) }
        }
    }

    /// A table row's cells: split on pipes outside inline code, `\|` kept as a pipe.
    private static func cells(_ row: Substring) -> [String] {
        var cells: [String] = []
        var cell = ""
        var inCode = false
        var escaped = false
        for char in row.trimmingCharacters(in: .whitespaces) {
            if escaped {
                cell.append(char)
                escaped = false
            } else if char == "\\" {
                escaped = true
            } else if char == "`" {
                inCode.toggle()
                cell.append(char)
            } else if char == "|", !inCode {
                cells.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                cell.append(char)
            }
        }
        cells.append(cell.trimmingCharacters(in: .whitespaces))
        // The pipes at the row's edges leave an empty cell before the first and after the last.
        if cells.first == "" { cells.removeFirst() }
        if cells.last == "" { cells.removeLast() }
        return cells
    }

    /// `- item`, `* item`, `+ item` or `1. item`, its level from the indent.
    private static func listItem(_ line: Substring) -> MarkdownListItem? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        if let first = rest.first, "-*+".contains(first), rest.dropFirst().first == " " {
            let text = rest.dropFirst(2).trimmingCharacters(in: .whitespaces)
            return MarkdownListItem(level: indent / 2, marker: "•", text: text)
        }
        let digits = rest.prefix { $0.isNumber }
        guard (1...3).contains(digits.count) else { return nil }
        let after = rest.dropFirst(digits.count)
        guard let dot = after.first, dot == "." || dot == ")", after.dropFirst().first == " " else { return nil }
        let text = after.dropFirst(2).trimmingCharacters(in: .whitespaces)
        return MarkdownListItem(level: indent / 2, marker: digits + ".", text: text)
    }
}
