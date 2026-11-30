import Foundation

/// The muted status line under the chat for heya's current round (SSE `progress`), with the relays to tasks.
struct ProgressDisplay: Equatable {
    enum Indicator: Equatable {
        /// Working: a spinner.
        case spinner
        /// Waiting for the owner: the amber dot.
        case waiting
        /// Finished: a pale check.
        case done
        /// Cut short (a new message, or the owner's stop): a pale square.
        case stopped
        /// Paused with messages still queued.
        case paused
        /// Did not end properly: the dark red dot.
        case failed
    }

    /// A run of text; times and task numbers go in Geist Mono, the latest step is fainter.
    struct Span: Equatable {
        let text: String
        var mono = false
        var faint = false
    }

    let indicator: Indicator
    let line: [Span]
    let relays: [[Span]]
    /// Offer the stop button.
    let canStop: Bool
    /// The owner pressed stop for this round while it ran: the button reads "已停下".
    let stopSent: Bool
    let tags: [String]
    /// Changes when a new step comes in, so the view can fade it in.
    let stepKey: String?

    var text: String { line.map(\.text).joined() }

    static let relaysShown = 5

    /// `now` is the server's clock in milliseconds. nil when nothing should show (an unknown phase).
    static func make(_ progress: RoundProgress, now: Int64, stopped: Bool) -> ProgressDisplay? {
        let elapsed = progress.startedAt.map { max(0, now - $0) }
        let spent = progress.startedAt.flatMap { start in progress.endedAt.map { max(0, $0 - start) } }
        let indicator: Indicator
        var line: [Span]
        switch progress.phase {
        case .working:
            indicator = .spinner
            line = [Span(text: L.task.stillWorking)] + since(elapsed)
            // After "（已 3 分）" the full-width bracket already leaves room; after a bare "还在做" it does not.
            if let step = progress.step { line.append(Span(text: (elapsed == nil ? " · " : "· ") + L.task.latest(String(step.summary)), faint: true)) }
        case .waiting:
            indicator = .waiting
            let what = progress.waiting.flatMap { $0.isEmpty ? nil : $0 } ?? L.task.waitingAnswer
            line = [Span(text: what)] + since(elapsed)
        case .done, .paused, .uncertain:
            // Only a finished round says how long it took (design.md, and the same words as on Discord).
            if progress.interrupted {
                indicator = .stopped
                line = [Span(text: L.task.interrupted)]
            } else if stopped {
                indicator = .stopped
                line = [Span(text: L.task.stopped)]
            } else if progress.phase == .done {
                indicator = .done
                line = [Span(text: L.task.done)] + took(spent)
            } else if progress.phase == .paused {
                indicator = .paused
                line = [Span(text: L.task.pausedQueue)]
            } else {
                indicator = .failed
                line = [Span(text: L.task.uncertainTurn)]
            }
        case .unknown:
            return nil
        }
        let running = progress.phase.isRunning
        return ProgressDisplay(indicator: indicator, line: line, relays: relayLines(progress), canStop: running && !stopped,
                               stopSent: running && stopped, tags: EventDisplay.outletTags(progress.outlet),
                               stepKey: progress.phase == .working ? progress.step?.summary : nil)
    }

    /// "（已 3 分）"
    private static func since(_ ms: Int64?) -> [Span] {
        guard let ms else { return [] }
        return parameterSpans(L.task.elapsed(coarse(ms)), value: coarse(ms))
    }

    /// "，用时 2 分 5 秒"
    private static func took(_ ms: Int64?) -> [Span] {
        guard let ms else { return [] }
        return parameterSpans(L.task.took(fine(ms)), value: fine(ms))
    }

    /// At most five relays, then "…另有 N 条转告".
    static func relayLines(_ progress: RoundProgress) -> [[Span]] {
        let shown = Array(progress.relays.prefix(relaysShown))
        var lines = shown.map(taskNumbersInMono)
        if progress.relayTotal > shown.count {
            lines.append(parameterSpans(L.task.moreRelays(String(progress.relayTotal - shown.count)), value: String(progress.relayTotal - shown.count)))
        }
        return lines
    }

    /// Keep the time/count in mono while translating the complete phrase.
    private static func parameterSpans(_ phrase: String, value: String) -> [Span] {
        guard let range = phrase.range(of: value) else { return [Span(text: phrase)] }
        var spans = [Span(text: String(phrase[..<range.lowerBound])), Span(text: value, mono: true)]
        if range.upperBound != phrase.endIndex { spans.append(Span(text: String(phrase[range.upperBound...]))) }
        return spans
    }

    /// "已转告：…" with "" in Geist Mono.
    static func taskNumbersInMono(_ text: String) -> [Span] {
        var spans: [Span] = []
        var plain = ""
        var rest = Substring(text)
        while let hash = rest.firstIndex(of: "#") {
            let digits = rest[rest.index(after: hash)...].prefix { $0.isASCII && $0.isNumber }
            plain += rest[..<hash]
            if digits.isEmpty {
                plain += "#"
                rest = rest[rest.index(after: hash)...]
                continue
            }
            if !plain.isEmpty { spans.append(Span(text: plain)) }
            plain = ""
            spans.append(Span(text: "#" + digits, mono: true))
            rest = rest[digits.endIndex...]
        }
        plain += rest
        if !plain.isEmpty { spans.append(Span(text: plain)) }
        return spans
    }

    /// For a running round: seconds in the first minute, then whole minutes.
    static func coarse(_ ms: Int64) -> String {
        let s = max(0, ms / 1000)
        if s < 60 { return L.task.seconds(String(s)) }
        if s < 3600 { return L.task.minutes(String(s / 60)) }
        let m = (s % 3600) / 60
        return m == 0 ? L.task.hours(String(s / 3600)) : L.task.hoursMinutes(String(s / 3600), String(m))
    }

    /// For a finished round: minutes and seconds.
    static func fine(_ ms: Int64) -> String {
        let s = max(0, ms / 1000)
        if s < 60 { return L.task.seconds(String(s)) }
        if s < 3600 { return s % 60 == 0 ? L.task.minutes(String(s / 60)) : L.task.minutesSeconds(String(s / 60), String(s % 60)) }
        return coarse(ms)
    }
}
