import Foundation

// Moved out of TasksView.swift to keep it under 800 lines.
extension TaskReply {
    /// Over the box: which one the words will answer.
    var boxLine: String {
        let when = at.map { " · " + clock($0) } ?? ""
        return L.task.replyingTo(review: ref.hasPrefix("review:"), part: quote != nil) + when + (words.map { $0.isEmpty ? "" : "：" + $0 } ?? "")
    }

    /// Over the owner's words: the start of what they answered, or only that it was a report once it left the page.
    var entryLine: String {
        guard let words, !words.isEmpty else { return ref.hasPrefix("review:") ? L.task.aHeyaReply : L.task.anEarlierReport }
        return (at.map { clock($0) + " " } ?? "") + words
    }

    /// What the owner answered on one line: the part selected, or the start of the report.
    private var words: String? {
        quote.map { "“" + $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") + "”" } ?? text
    }
}


private func clock(_ at: Int64) -> String {
    ClockFormat.time(Date(timeIntervalSince1970: Double(at) / 1000))
}
