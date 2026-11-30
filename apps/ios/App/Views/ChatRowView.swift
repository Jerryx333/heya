import SwiftUI

struct ChatRowView: View {
    let row: ChatRow
    let chat: ChatModel
    /// Lights the jump ring on this row's card, or on the owner's message (a task entry heya added because of it).
    var ring: UUID?
    /// A picture was tapped: the viewer opens on it.
    var onOpenPictures: (PictureViewing) -> Void = { _ in }
    /// The owner's last message: stop heya and write it again.
    var onEdit: ((String) -> Void)? = nil
    /// A message that did not go out was tapped: ask before deleting it.
    @State private var failed: FailedMessage?

    var body: some View {
        switch row {
        case let .day(_, label):
            Text(verbatim: label)
                .font(.geist(12))
                .foregroundStyle(Palette.ink2)
                .frame(maxWidth: .infinity)
                .padding(.top, 14)
                .padding(.bottom, 4)
        case let .event(event, display):
            switch display.side {
            case .owner:
                VStack(alignment: .trailing, spacing: 0) {
                    OwnerBubble(text: display.text, tags: display.tags, time: Clock.time(event.date), status: display.status,
                                quote: display.quote, pictures: pictures(display.pictures), ring: ring)
                    OwnerActions(text: display.text, onEdit: onEdit)
                }
            case .heya:
                HeyaMessage(display: display, time: Clock.time(event.date), pictures: pictures(display.pictures),
                           folded: display.excerpt != nil && !chat.unfolded.contains(event.id), ring: ring) { chat.toggleFold(event.id) }
            case .divider:
                RuleLabel(text: display.text)
                    .padding(.vertical, 16)
            }
        case let .outgoing(message, status):
            outgoing(message, status)
        case let .card(card):
            if card.state.phase.takesAnswers {
                CardView(card: card, chat: chat, ring: ring)
                    .padding(.vertical, 6)
            } else {
                // Settled, it asks nothing more.
                NoteLine(text: TaskLine.settled(card), time: Clock.time(card.date))
            }
        case let .command(_, line):
            CommandLineView(line: line, sendingStatus: chat.queuedMessageStatus) { failed = FailedMessage(clientId: $0, text: line.text) }
                .failedMessageDialog($failed) { chat.deleteFailed($0) }
        case let .taskBlock(_, lines):
            TaskBlock(lines: lines) { chat.openTask($0) }
                .padding(.vertical, 4)
        case let .note(_, text, date):
            NoteLine(text: text, time: Clock.time(date))
        case let .divider(_, text, busy):
            RuleLabel(text: text, busy: busy)
                .padding(.vertical, 16)
        }
    }

    private func pictures(_ list: [ChatPicture]) -> RowPictures? {
        guard !list.isEmpty else { return nil }
        return RowPictures(list: list, cache: chat.attachments) { index in
            onOpenPictures(PictureViewing(pictures: list, start: index))
        }
    }

    @ViewBuilder
    private func outgoing(_ message: OutgoingMessage, _ status: OutgoingStatus) -> some View {
        let split = message.quoted.flatMap { CardText.split(message.text, quoted: $0) }
        let text = split?.answer ?? message.text
        let pictures = pictures(ChatPicture.of(message, files: chat.queue.files))
        switch status {
        case .sending:
            OwnerBubble(text: text, tags: [], status: chat.queuedMessageStatus, quote: split?.quote, pictures: pictures)
        case .delivered:
            OwnerBubble(text: text, tags: [], time: Clock.time(message.createdAt), quote: split?.quote, pictures: pictures)
        case .held:
            OwnerBubble(text: text, tags: [], time: Clock.time(message.createdAt), status: EventDisplay.heldText, quote: split?.quote,
                        pictures: pictures)
        case .failed:
            OwnerBubble(text: text, tags: [],
                        status: L.chat.failedStatus(message.failure ?? L.chat.refused), statusColor: Palette.danger, quote: split?.quote,
                        pictures: pictures, selectable: false)
                .contentShape(Rectangle())
                .onTapGesture { failed = FailedMessage(clientId: message.clientId, text: text) }
                .accessibilityAddTraits(.isButton)
                .accessibilityHint(L.chat.failedHint)
                .failedMessageDialog($failed) { chat.deleteFailed($0) }
        }
    }
}

/// Copy under each of the owner's messages, and a pencil under the last one: heya stops and the words come back to
/// the box, to send again changed; what was sent stays as it was.
struct OwnerActions: View {
    let text: String
    let onEdit: ((String) -> Void)?

    var body: some View {
        HStack(spacing: 0) {
            CopyButton(text: text, height: 34)
            if let onEdit {
                Button { onEdit(text) } label: {
                    Image(systemName: "pencil").font(.geist(15)).foregroundStyle(Palette.ink2).frame(width: 44, height: 34)
                }
                .accessibilityLabel(L.chat.stopAndEdit)
            }
        }
        .buttonStyle(PressStyle())
        .padding(.trailing, -10)
    }
}

/// Copies the words; the icon turns into a tick for a moment with a light tap, so the owner sees it worked.
struct CopyButton: View {
    let text: String
    let height: CGFloat
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            withAnimation(.easeOut(duration: 0.15)) { copied = true }
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                withAnimation(.easeOut(duration: 0.2)) { copied = false }
            }
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .font(.geist(14)).foregroundStyle(copied ? Palette.ink : Palette.ink2)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 44, height: height)
        }
        .accessibilityLabel(copied ? L.common.copied : L.common.copy)
    }
}

/// A message or command that did not go out, waiting for the owner to copy or delete it.
struct FailedMessage: Identifiable {
    let clientId: String
    let text: String

    var id: String { clientId }
}

extension View {
    /// "复制文字" / "删掉" for a message that did not go out; a stray tap no longer loses what was typed.
    func failedMessageDialog(_ item: Binding<FailedMessage?>, delete: @escaping (String) -> Void) -> some View {
        confirmationDialog(L.chat.unsent, isPresented: Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } }),
                           titleVisibility: .visible, presenting: item.wrappedValue) { message in
            Button(L.chat.copyText) { UIPasteboard.general.string = message.text }
            Button(L.chat.deleteMessage, role: .destructive) { delete(message.clientId) }
            Button(L.common.cancel, role: .cancel) {}
        }
    }
}

/// heya's replies about tasks in a row: a line per task, its numbers, what the reply said and the time; a tap opens the
/// first of its tasks.
struct TaskBlock: View {
    let lines: [TaskReplyLine]
    let onOpen: (Int) -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous)
        VStack(spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.element.id) { index, line in
                if index > 0 { Rectangle().fill(Palette.line).frame(height: 1) }
                Button { if let task = line.tasks.first { onOpen(task) } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(verbatim: line.numbers).font(.geistMono(12)).foregroundStyle(Palette.ink2)
                        Text(verbatim: line.sentence).font(.geist(14)).foregroundStyle(Palette.ink).lineLimit(3)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: Clock.time(line.date)).font(.geistMono(11.5)).foregroundStyle(Palette.ink2)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 10).frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityElement(children: .combine)
                .accessibilityHint(L.task.openTaskHint)
            }
        }
        .background(shape.fill(Palette.card))
        .overlay(shape.strokeBorder(Palette.line, lineWidth: 1))
    }
}

/// A scheduled job's run or a settled card: one muted centered line, "定时任务 · GitHub 每日精选 08:00".
struct NoteLine: View {
    let text: String
    let time: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: text).font(.geist(12.5)).foregroundStyle(Palette.ink2).lineLimit(2)
                .multilineTextAlignment(.center)
            if !time.isEmpty { Text(verbatim: time).font(.geistMono(11.5)).foregroundStyle(Palette.ink2) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }
}

/// A command the owner sent: one muted centered line, "命令 /stop · 10:32".
struct CommandLineView: View {
    let line: CommandLine
    let sendingStatus: String
    /// The line did not go out and was tapped.
    let onFailedTap: (String) -> Void

    var body: some View {
        HStack(spacing: 6) {
            ForEach(line.tags, id: \.self) { Tag(text: $0) }
            Text(commandText)
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
                .truncationMode(.middle)
            switch line.status {
            case .sent:
                if let date = line.date {
                    Text(verbatim: "· " + Clock.time(date)).font(.geistMono(11.5)).foregroundStyle(Palette.ink2)
                }
            case .sending:
                Text(verbatim: L.chat.sendingSuffix(sendingStatus)).font(.geist(12)).foregroundStyle(Palette.ink2)
            case let .failed(reason):
                Text(verbatim: L.chat.failedSuffix(reason)).font(.geist(12)).foregroundStyle(Palette.danger)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .onTapGesture {
            if case .failed = line.status, let clientId = line.clientId { onFailedTap(clientId) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isFailed ? .isButton : [])
    }

    private var commandText: AttributedString {
        var text = AttributedString(L.chat.commandLine(line.text))
        text.font = .geist(12.5)
        if let range = text.range(of: line.text, options: .backwards) { text[range].font = .geistMono(12) }
        return text
    }

    private var isFailed: Bool {
        if case .failed = line.status { return true }
        return false
    }
}

/// The pictures of one row, with what drawing them needs.
struct RowPictures {
    let list: [ChatPicture]
    let cache: AttachmentCache
    let onOpen: (Int) -> Void
}

/// The owner's message: a light-sand bubble on the right, its pictures above it.
struct OwnerBubble: View {
    let text: String
    let tags: [String]
    /// "HH:mm", in Geist Mono.
    var time: String?
    /// "发送中…" and the like, after the time.
    var status: String?
    var statusColor: Color = Palette.ink2
    /// A late answer's question, above the answer.
    var quote: String?
    var pictures: RowPictures?
    /// Set to a new value to light the jump ring on the bubble once.
    var ring: UUID?
    /// Off where a tap on the bubble does something (a message that did not go out).
    var selectable = true

    var body: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 56)
            VStack(alignment: .trailing, spacing: 4) {
                HStack(spacing: 6) {
                    ForEach(tags, id: \.self) { Tag(text: $0) }
                    if let time, !time.isEmpty {
                        Text(verbatim: time)
                            .font(.geistMono(11.5))
                            .foregroundStyle(Palette.ink2)
                    }
                    if let status {
                        Text(verbatim: status)
                            .font(.geist(11.5))
                            .foregroundStyle(statusColor)
                    }
                }
                if let pictures {
                    PictureGrid(pictures: pictures.list, cache: pictures.cache, alignment: .trailing, onOpen: pictures.onOpen)
                }
                // Pictures alone: no empty bubble under them.
                if !text.isEmpty || quote != nil || pictures == nil {
                    VStack(alignment: .leading, spacing: 6) {
                        if let quote {
                            Text(verbatim: quote)
                                .font(.geist(13))
                                .foregroundStyle(Palette.ink)
                                .lineLimit(3)
                            Rectangle().fill(Palette.line).frame(height: 1)
                        }
                        if selectable {
                            SelectableText(text: text)
                        } else {
                            Text(verbatim: text)
                                .font(.geist(Metrics.bodySize))
                                .foregroundStyle(Palette.ink)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.sand))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                    .modifier(JumpRing(shape: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous), token: ring))
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.vertical, 6)
    }
}

/// heya's message: no bubble, Markdown straight on the page, then its pictures. A long reply to scheduled jobs shows
/// its start until opened.
struct HeyaMessage: View {
    let display: EventDisplay
    let time: String
    var pictures: RowPictures?
    var folded = false
    /// Set to a new value to light the jump ring once (a search result).
    var ring: UUID?
    var onFold: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                ForEach(display.tags, id: \.self) { Tag(text: $0) }
                Text(verbatim: time)
                    .font(.geistMono(11.5))
                    .foregroundStyle(Palette.ink2)
            }
            if let note = display.note {
                Text(verbatim: note)
                    .font(.geist(12))
                    .foregroundStyle(Palette.ink2)
            }
            if !display.text.isEmpty || pictures == nil {
                MarkdownText(source: folded ? display.excerpt ?? display.text : display.text)
            }
            if display.excerpt != nil {
                Button(folded ? L.chat.expandFull : L.chat.collapse, action: onFold)
                    .buttonStyle(CardButtonStyle(compact: true))
                    .accessibilityHint(folded ? L.chat.showReply : L.chat.showStart)
                    .padding(.top, 2)
            }
            if let pictures {
                PictureGrid(pictures: pictures.list, cache: pictures.cache, onOpen: pictures.onOpen)
                    .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 8)
        // A little outside the words, which run to the row's edges.
        .modifier(JumpRing(shape: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).inset(by: -6), token: ring))
    }
}

/// Inline Markdown through `AttributedString`, plus fenced code, headings, lists, tables, quotes and rules as blocks.
struct MarkdownText: View {
    let source: String
    /// Off where a tap on the text does something (a card that jumps to its message).
    var selectable = true

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(PerfLog.time("md.parse") { MarkdownBlocks.parse(source) }.enumerated()), id: \.offset) { _, block in
                switch block {
                case let .text(text):
                    Self.paragraph(text, selectable: selectable)
                case let .list(items):
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text(verbatim: item.marker)
                                    .font(.geist(Metrics.bodySize))
                                    .foregroundStyle(Palette.ink2)
                                    .frame(minWidth: 12, alignment: .leading)
                                Self.paragraph(item.text, selectable: selectable)
                            }
                            .padding(.leading, CGFloat(min(item.level, 3)) * 16)
                        }
                    }
                case let .table(header, rows):
                    MarkdownTable(header: header, rows: rows)
                case let .quote(text):
                    Self.paragraph(text, color: Palette.ink2, selectable: selectable)
                        .padding(.leading, 12)
                        .overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 3) }
                case .rule:
                    Rectangle().fill(Palette.line).frame(height: 1).padding(.vertical, 6)
                case let .heading(text):
                    if selectable {
                        SelectableText(text: text, markdown: true, size: 17, weight: .semibold, color: Palette.inkStrong)
                    } else {
                        Text(Self.inline(text))
                            .font(.geist(17, .semibold))
                            .foregroundStyle(Palette.inkStrong)
                    }
                case let .code(text):
                    ScrollView(.horizontal, showsIndicators: false) {
                        Group {
                            if selectable {
                                SelectableText(text: text, size: 13, mono: true)
                            } else {
                                Text(verbatim: text)
                                    .font(.geistMono(13))
                                    .foregroundStyle(Palette.ink)
                            }
                        }
                        .padding(10)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).fill(Palette.card2))
                }
            }
        }
    }

    @ViewBuilder
    static func paragraph(_ text: String, color: Color = Palette.ink, size: CGFloat = Metrics.bodySize,
                          selectable: Bool = true) -> some View {
        if selectable {
            SelectableText(text: text, markdown: true, size: size, color: color, lineSpacing: 3)
        } else {
            Text(inline(text))
                .font(.geist(size))
                .foregroundStyle(color)
                .tint(Palette.ink2)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The inline Markdown of a line, links and code marked but not yet styled.
    static func parsed(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible
        )
        return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
    }

    static func inline(_ text: String) -> AttributedString {
        var attributed = parsed(text)
        let links = attributed.runs.filter { $0.link != nil }.map(\.range)
        let code = attributed.runs.filter { $0.inlinePresentationIntent?.contains(.code) == true }.map(\.range)
        for range in links {
            attributed[range].underlineStyle = .single
        }
        for range in code {
            attributed[range].font = .geistMono(14)
            attributed[range].backgroundColor = Palette.card2
        }
        return attributed
    }
}

/// A table read on a phone: a card per row instead of columns too narrow to read. The first cell heads the row; with
/// two columns the second follows under it, with more each cell sits under its column's name.
struct MarkdownTable: View {
    let header: [String]
    let rows: [[String]]

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                if index > 0 { Rectangle().fill(Palette.line).frame(height: 1) }
                VStack(alignment: .leading, spacing: 6) {
                    if let first = row.first, !first.isEmpty {
                        SelectableText(text: first, markdown: true, size: 14, weight: .semibold, color: Palette.inkStrong)
                    }
                    ForEach(Array(row.dropFirst().enumerated()), id: \.offset) { column, cell in
                        if !cell.isEmpty {
                            VStack(alignment: .leading, spacing: 2) {
                                if header.count > 2, column + 1 < header.count, !header[column + 1].isEmpty {
                                    Text(MarkdownText.inline(header[column + 1]))
                                        .font(.geist(12))
                                        .foregroundStyle(Palette.ink2)
                                }
                                MarkdownText.paragraph(cell, size: 15)
                            }
                        }
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(shape.fill(Palette.card))
        .overlay(shape.strokeBorder(Palette.line, lineWidth: 1))
    }
}

enum Clock {
    /// "15:04" (`ClockFormat`); "" for no date.
    static func time(_ date: Date?) -> String {
        date.map { ClockFormat.time($0) } ?? ""
    }
}
