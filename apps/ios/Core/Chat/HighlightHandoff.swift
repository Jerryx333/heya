import Foundation

/// What 要事's 回复 and 开新任务 hand to the box
/// they open, as the Mac App does: only the box is filled, nothing is sent.
enum HighlightHandoff: Equatable {
    /// 完整记录's box, the entry quoted at its top.
    case chat(String)
    /// The task the entry ran in, still on: its report answered over the box, as one in the timeline is.
    case task(Int, TaskReply)
    /// The new task form, the entry's text in its box, the owner's words to follow.
    case newTask(String)

    /// 回复: in its task while that task takes words, in 完整记录 otherwise.
    static func reply(_ entry: HighlightEntry, fallbackTitle: String, tasks: [TaskSummary]) -> HighlightHandoff {
        if let id = entry.task, let ref = entry.ref, tasks.first(where: { $0.id == id })?.canSend == true {
            return .task(id, TaskReply(ref: ref, kind: "report", at: entry.createdAt,
                                       text: entry.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")))
        }
        return .chat(quoted(source(entry, fallbackTitle: fallbackTitle)) + "\n\n")
    }

    /// 开新任务: the entry as data, then the owner's words.
    static func newTask(_ entry: HighlightEntry, fallbackTitle: String) -> HighlightHandoff {
        let body = entry.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return .newTask(L.highlights.newTaskQuote(String(entry.title ?? fallbackTitle), String(day(entry)), String(body.isEmpty ? entry.line : body)))
    }

    /// How much of an entry a reply quotes, as the Mac App's.
    static let quoteLimit = 600

    private static func source(_ entry: HighlightEntry, fallbackTitle: String) -> String {
        let body = entry.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return L.highlights.replyQuote(String(entry.title ?? fallbackTitle), String(day(entry)), String(body.isEmpty ? entry.line : body))
    }

    private static func quoted(_ text: String) -> String {
        var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.count > quoteLimit { text = String(text.prefix(quoteLimit)) + "…" }
        return text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { line in
                let quotedLine = "> " + line
                return String(quotedLine.reversed().drop(while: { $0 == " " }).reversed())
            }
            .joined(separator: "\n")
    }

    private static func day(_ entry: HighlightEntry) -> String {
        guard let date = entry.date else { return L.highlights.unknownTime }
        return ClockFormat.stamp(date, "M/d HH:mm")
    }
}
