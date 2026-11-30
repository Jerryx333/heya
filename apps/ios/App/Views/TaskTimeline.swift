import SwiftUI

/// A task's timeline. Equal while what it shows is: the page above it is drawn again for the keyboard, the fold, a
/// send under way and every reading of heya, and none of that touches these rows. What a row does is in
/// `Acts`, left out of the comparison: each reads the page's state when it runs, not when it was made.
struct TaskTimeline: View, Equatable {
    struct Acts {
        let showCause: (Int64) -> Void
        let edit: (TaskTimelineEntry) -> Void
        let jump: (String) -> Void
        let view: ([ChatPicture], Int) -> Void
        let send: (String) -> Void
        let answer: (TaskTimelineEntry, String?) -> Void
        let handoff: (TaskTimelineEntry) -> Void
    }

    let timeline: [TaskTimelineEntry]
    /// The queued words the queue bar shows, left out here.
    let waiting: Set<Int64>
    let canSend: Bool
    /// The task waits on the owner: its last reports offer their replies.
    let offers: Bool
    let busy: Bool
    let canEdit: Bool
    let lastOwnerAt: Int64?
    let handedOff: Set<String>
    let asked: Bool
    let lit: FindSpot?
    /// Today: heya's notes say when their cause was said by it (「你在聊天 14:16 说的」, a date once it is another day).
    let day: Date
    let cache: AttachmentCache
    let acts: Acts

    static func == (a: Self, b: Self) -> Bool {
        a.timeline == b.timeline && a.waiting == b.waiting && a.canSend == b.canSend && a.offers == b.offers
            && a.busy == b.busy && a.canEdit == b.canEdit && a.lastOwnerAt == b.lastOwnerAt && a.handedOff == b.handedOff
            && a.asked == b.asked && a.lit == b.lit && a.day == b.day
    }

    var body: some View {
        let _ = PerfLog.hit("timeline")
        let entries = Array(timeline.enumerated()).filter { !($0.element.status == "queued" && $0.element.id.map(waiting.contains) == true) }
        let took = TaskTurns.times(timeline).took
        let offerFrom = TaskTurns.offerFrom(timeline)
        // A stack of its own, spaced as the page's: under `.equatable()` the rows are not the page stack's own.
        VStack(alignment: .leading, spacing: 14) {
            if entries.isEmpty { Text(L.task.nothingYet).font(.geist(14)).foregroundStyle(Palette.ink2) }
            ForEach(entries, id: \.offset) { index, entry in
                Group {
                    if let line = entry.noteLine {
                        HeyaNoteLine(entry: entry, line: line, cause: entry.causeLine(), showCause: acts.showCause).equatable()
                    } else if entry.kind == "owner" {
                        OwnerEntry(entry: entry, cache: cache, canEdit: canSend && entry.at == lastOwnerAt && canEdit,
                                   edit: { acts.edit(entry) }, jump: acts.jump, open: acts.view).equatable()
                    } else {
                        let replies = offers && index >= offerFrom ? TaskTurns.replyChoices(entry.text) : []
                        SaidEntry(entry: entry, took: took[index], cache: cache, replies: replies,
                                  busy: busy && !replies.isEmpty, reply: acts.send,
                                  answer: entry.ref != nil && canSend ? { acts.answer(entry, $0) } : nil, open: acts.view).equatable()
                    }
                }
                .modifier(FoundRing(token: lit?.index == index ? lit?.token : nil))
                .id(TaskDetailView.anchor(entry, index))
                if entry.noteLine == nil, entry.kind != "owner", let ref = entry.ref, entry.handoff != nil {
                    if handedOff.contains(ref) {
                        Text(L.task.handedToHeya).font(.geist(13)).foregroundStyle(Palette.ink2)
                    } else {
                        Button(L.task.handToHeya) { acts.handoff(entry) }
                            .buttonStyle(CardButtonStyle(kind: .primary, haptic: true))
                            .disabled(busy)
                            .accessibilityHint(L.task.handoffHint)
                    }
                }
            }
            if asked {
                Button(L.task.followSuggestion) { acts.send(TaskTurns.suggestReply) }
                    .buttonStyle(CardButtonStyle(kind: .primary, haptic: true))
                    .disabled(busy)
            }
        }
    }
}

/// The ring a search result lights once on its entry, a little outside it.
private struct FoundRing: ViewModifier {
    let token: UUID?
    func body(content: Content) -> some View {
        content.modifier(JumpRing(shape: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).inset(by: -6), token: token))
    }
}

/// The owner's words, on the right: what the turn did with them and when above, copy (and edit, for the last
/// ones) under.
private struct OwnerEntry: View, Equatable {
    let entry: TaskTimelineEntry
    let cache: AttachmentCache
    let canEdit: Bool
    let edit: () -> Void
    /// Scrolls to the report these words answer.
    let jump: (String) -> Void
    let open: ([ChatPicture], Int) -> Void

    static func == (a: Self, b: Self) -> Bool { a.entry == b.entry && a.canEdit == b.canEdit }

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            HStack(spacing: 8) {
                if let word = entry.stateWord { Pill(text: word, accent: entry.status == "sending" || entry.status == "sent") }
                Text(clock(entry.at)).font(.geistMono(12)).foregroundStyle(Palette.ink2)
            }
            if let reply = entry.reply {
                // What they answer, muted over the bubble; a tap goes back to it.
                Button { jump(reply.ref) } label: {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "arrowshape.turn.up.left").font(.geist(12)).accessibilityHidden(true).padding(.top, 2)
                        Text(verbatim: reply.entryLine).font(.geist(13)).lineLimit(2).multilineTextAlignment(.leading)
                    }
                    .foregroundStyle(Palette.ink2)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 2) }
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityHint(L.task.showAnsweredReport)
            }
            let pictures = (entry.attachments ?? []).map { ChatPicture.attachment($0.id) }
            if !pictures.isEmpty { PictureGrid(pictures: pictures, cache: cache, alignment: .trailing) { open(pictures, $0) } }
            if !entry.text.isEmpty {
                SelectableText(text: entry.text, size: 15.5)
                    .environment(\.messageActions, MessageActions(text: entry.text))
                    .padding(.horizontal, 13).padding(.vertical, 9)
                    .background(Palette.sand, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            }
            HStack(spacing: 0) {
                CopyButton(text: entry.text, height: 36)
                if canEdit {
                    Button(action: edit) {
                        Image(systemName: "pencil").font(.geist(15)).foregroundStyle(Palette.ink2).frame(width: 44, height: 36)
                    }.accessibilityLabel(L.chat.stopAndEdit)
                }
            }
            .buttonStyle(PressStyle())
            .padding(.trailing, -10)
        }
        .padding(.leading, 40)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// A report, heya's words or heya's word on a report: label, how long the turn took, the time; the text; the replies
/// it offers as buttons (a tap sends them as if typed).
private struct SaidEntry: View, Equatable {
    let entry: TaskTimelineEntry
    let took: Int64?
    let cache: AttachmentCache
    let replies: [String]
    let busy: Bool
    let reply: (String) -> Void
    /// Reply to this one, or the part selected in it: the box says which, and the words go with its ref.
    /// Nil where it cannot be answered.
    let answer: ((_ quote: String?) -> Void)?
    let open: ([ChatPicture], Int) -> Void

    static func == (a: Self, b: Self) -> Bool {
        a.entry == b.entry && a.took == b.took && a.replies == b.replies && a.busy == b.busy && (a.answer == nil) == (b.answer == nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(verbatim: label).font(.geist(12.5, .medium)).foregroundStyle(Palette.ink2)
                if let took { Text(verbatim: L.task.duration(TaskTurns.tookText(took))).font(.geist(12)).foregroundStyle(Palette.ink2) }
                Text(clock(entry.at)).font(.geistMono(12)).foregroundStyle(Palette.ink2)
            }
            if entry.kind == "report" || entry.kind == "review" { MarkdownText(source: entry.text) }
            else { SelectableText(text: entry.text, size: 15.5) }
            let pictures = (entry.attachments ?? []).map { ChatPicture.attachment($0.id) }
            if !pictures.isEmpty { PictureGrid(pictures: pictures, cache: cache) { open(pictures, $0) } }
            if !replies.isEmpty {
                FlowLayout(spacing: 8) {
                    ForEach(replies, id: \.self) { words in
                        Button { reply(words) } label: { Text(verbatim: words).lineLimit(1) }
                            .buttonStyle(CardButtonStyle())
                            .disabled(busy)
                            .accessibilityHint(L.task.sends(words))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // Tap any paragraph for whole-message actions; long press still selects text.
        .environment(\.textReply, answer.map { TextReply(answer: $0) })
        .environment(\.messageActions, MessageActions(text: entry.text, answer: answer.map { action in { action(nil) } }))
        .accessibilityActions {
            if let answer { Button(L.task.replyToThis) { answer(nil) } }
        }
    }

    private var label: String {
        switch entry.kind {
        case "report": return L.task.report
        case "review": return L.task.heyaReview
        case "heya": return "Heya"
        default: return L.task.note
        }
    }
}

/// What heya added to the task, as a muted line: 「heya 补充：…」 with 「你在聊天 14:16 说的」, which opens that
/// message in the chat.
private struct HeyaNoteLine: View, Equatable {
    let entry: TaskTimelineEntry
    let line: String
    /// When what caused it was said, as of today.
    let cause: String?
    let showCause: (Int64) -> Void

    static func == (a: Self, b: Self) -> Bool { a.entry == b.entry && a.line == b.line && a.cause == b.cause }

    var body: some View {
        let label = HStack(alignment: .firstTextBaseline, spacing: 10) {
            (Text(verbatim: line).foregroundStyle(Palette.ink2)
                + Text(verbatim: cause.map { " · " + $0 } ?? "").foregroundStyle(Palette.ink).underline())
                .font(.geist(13))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(clock(entry.at)).font(.geistMono(12)).foregroundStyle(Palette.ink2)
        }
        .padding(.vertical, 8)
        .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 1) }
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.line).frame(height: 1) }
        if let eventId = entry.cause?.eventId {
            Button { showCause(eventId) } label: { label.contentShape(Rectangle()) }
                .buttonStyle(PressStyle())
                .accessibilityHint(L.task.showInMain)
        } else {
            label.accessibilityElement(children: .combine)
        }
    }
}

private func clock(_ at: Int64) -> String {
    ClockFormat.time(Date(timeIntervalSince1970: Double(at) / 1000))
}

