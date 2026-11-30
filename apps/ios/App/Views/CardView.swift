import SwiftUI

/// An approval, question or plan to confirm: warm white, a 1pt hairline, 14pt corners, no side bar. The same
/// card shows in the chat and in the pending list; answers go only through its buttons and fields.
struct CardView: View {
    let card: CardItem
    let chat: ChatModel
    /// In the pending list: a check once answered, and a tap outside the controls jumps to the chat.
    var inSheet = false
    /// The first line, who asks and when. A task's own page leaves it out: its title is right above
    ///.
    var showsSource = true
    /// Set to a new value to light the thin terracotta ring once.
    var ring: UUID?
    var onJump: (() -> Void)?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var fieldFocused: Bool
    /// The control last tapped; it shows the spinner while the answer is on its way.
    @State private var pressed: String?
    /// Pictures for the answer in words, picked as the task page's are.
    @State private var images = ImageDraft()

    private var phase: CardPhase { card.state.phase }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            if showsSource {
                header
                    .padding(.bottom, 6)
            }
            content
            controls
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(Palette.card))
        // In the list, a tap anywhere on the card (its text included) jumps to it in the chat; buttons and
        // fields keep their own taps, since a child's gesture wins over this one.
        .modifier(JumpTap(shape: shape, action: onJump))
        .overlay(shape.strokeBorder(Palette.line, lineWidth: 1).allowsHitTesting(false))
        .modifier(JumpRing(shape: shape, token: ring))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: phase)
        .accessibilityElement(children: .contain)
    }

    // MARK: Parts

    private var header: some View {
        HStack(spacing: 6) {
            if inSheet, !phase.takesAnswers {
                Image(systemName: "checkmark")
                    .font(.geist(11, .semibold))
                    .foregroundStyle(Palette.ink2)
                    .accessibilityLabel(L.card.handled)
            }
            sourceText
                .lineLimit(2)
            Spacer(minLength: 6)
            // Where heya asked is left out, as on its messages.
            if let date = card.date {
                Text(verbatim: Clock.time(date))
                    .font(.geistMono(11.5))
                    .foregroundStyle(Palette.ink2)
            }
        }
    }

    /// " · …" with the number in Geist Mono.
    private var sourceText: Text {
        let source = card.source
        guard case let .approval(info) = card.content, let task = info.task,
              let range = source.range(of: "#\(task)") else {
            return Text(verbatim: source).font(.geist(12.5, .medium)).foregroundStyle(Palette.ink2)
        }
        return Text(verbatim: String(source[..<range.lowerBound])).font(.geist(12.5, .medium)).foregroundStyle(Palette.ink2)
            + Text(verbatim: String(source[range])).font(.geistMono(12, .medium)).foregroundStyle(Palette.ink2)
            + Text(verbatim: String(source[range.upperBound...])).font(.geist(12.5, .medium)).foregroundStyle(Palette.ink2)
    }

    @ViewBuilder
    private var content: some View {
        switch card.content {
        case let .approval(info):
            VStack(alignment: .leading, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: card.title)
                        .font(.geist(16, .semibold))
                        .foregroundStyle(Palette.inkStrong)
                        .fixedSize(horizontal: false, vertical: true)
                    // What the step is for, in heya's words (Bash's description), when the server sends it
                    // and it says more than the title.
                    if let summary = info.summary, summary != card.title {
                        Text(verbatim: summary)
                            .font(.geist(14))
                            .foregroundStyle(Palette.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    // What the step would do, the reason to ask; no 「为什么要批：」 in front (                    // 「车轱辘话，做小点」): the title names the rule, this line says what it costs.
                    if let why = info.why {
                        Text(verbatim: why)
                            .font(.geist(13))
                            .foregroundStyle(Palette.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                let body = ApprovalBody(info)
                // What it deletes and what it sends, the file, or the arguments, in plain lines; never JSON.
                // In full: the server keeps them short, and a post or a message is what is being approved.
                if !body.lines.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(body.lines.enumerated()), id: \.offset) { _, line in
                            Text(verbatim: line)
                                .font(.geist(14))
                                .foregroundStyle(Palette.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
                // Only older cards and light-mode calls carry one; a guarded step sends none since.
                if let command = body.command {
                    CommandBlock(command: command)
                }
            }
        case let .question(info):
            if info.kind == .plan {
                MarkdownText(source: info.item.question, selectable: false)
            } else {
                Text(MarkdownText.inline(info.item.question))
                    .font(.geist(16, .semibold))
                    .foregroundStyle(Palette.inkStrong)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder
    private var controls: some View {
        switch phase {
        case .open, .ended:
            VStack(alignment: .leading, spacing: 8) {
                if phase == .ended {
                    Text(verbatim: CardText.endedNote)
                        .font(.geist(12.5))
                        .foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                answerControls
                    .disabled(card.state.submitting)
                if let error = card.state.error {
                    Text(verbatim: error)
                        .font(.geist(12.5))
                        .foregroundStyle(Palette.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.top, 10)
        case let .decided(outcome):
            ResultLine(text: outcome.text, positive: outcome.positive)
                .transition(rise)
        case let .answeredLate(answer):
            ResultLine(text: L.chat.lateAnswer(answer), positive: true)
                .transition(rise)
        case .missed:
            ResultLine(text: CardText.missed, positive: false)
                .transition(rise)
        }
    }

    private var rise: AnyTransition {
        reduceMotion ? .identity : .asymmetric(insertion: .opacity.combined(with: .offset(y: 6)), removal: .opacity)
    }

    @ViewBuilder
    private var answerControls: some View {
        switch card.content {
        case .approval:
            HStack(spacing: 8) {
                cardButton("reject", L.card.reject, .secondary) { chat.approve(card, false) }
                cardButton("approve", L.card.approve, .primary) { chat.approve(card, true) }
            }
        case let .question(info):
            switch info.kind {
            case .ask:
                options(info)
                pictures
                HStack(alignment: .bottom, spacing: 4) {
                    attach
                    AnswerField(placeholder: L.card.otherAnswer, text: draft, focused: $fieldFocused, canSend: canSendDraft,
                                busy: busy("send")) {
                        pressed = "send"
                        chat.submitText(card, images: images.ready)
                    }
                }
            case .plan:
                pictures
                HStack(alignment: .bottom, spacing: 4) {
                    attach
                    AnswerField(placeholder: L.card.changes, text: draft, focused: $fieldFocused, canSend: canSendDraft,
                                showsSend: false) {
                        pressed = "revise"
                        chat.submitText(card, images: images.ready)
                    }
                }
                HStack(spacing: 8) {
                    cardButton("revise", L.card.revise, .secondary) {
                        if canSendDraft { chat.submitText(card, images: images.ready) } else { fieldFocused = true }
                    }
                    cardButton("go", L.card.go, phase == .ended ? .secondary : .primary) { chat.approvePlan(card) }
                }
            case .unknown:
                Text(L.card.unsupportedQuestion)
                    .font(.geist(12.5))
                    .foregroundStyle(Palette.ink2)
            }
        }
    }

    @ViewBuilder
    private func options(_ info: QuestionInfo) -> some View {
        let selected = chat.cardSelections[card.key] ?? []
        VStack(spacing: 8) {
            ForEach(Array(info.item.options.enumerated()), id: \.offset) { index, option in
                Button {
                    if !info.item.multiSelect { pressed = "option\(index)" }
                    chat.tapOption(card, index)
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        if info.item.multiSelect {
                            Image(systemName: selected.contains(index) ? "checkmark.square.fill" : "square")
                                .font(.geist(16))
                                .foregroundStyle(selected.contains(index) ? Palette.onAccent : Palette.ink2)
                                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: option.label)
                                .font(.geist(15, .medium))
                                .foregroundStyle(Palette.ink)
                            if !option.description.isEmpty {
                                Text(verbatim: option.description)
                                    .font(.geist(13))
                                    .foregroundStyle(Palette.ink2)
                            }
                        }
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        if busy("option\(index)") { Spinner() }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
                    .contentShape(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                }
                .buttonStyle(PressStyle())
                .accessibilityAddTraits(info.item.multiSelect && selected.contains(index) ? .isSelected : [])
            }
            if info.item.multiSelect {
                cardButton("submit", L.card.submit, phase == .ended ? .secondary : .primary) { chat.submitSelection(card) }
                    .disabled(selected.isEmpty)
            }
        }
    }

    /// A full-width card button that marks itself as the one pressed, for the spinner.
    private func cardButton(_ control: String, _ title: String, _ kind: CardButtonStyle.Kind, action: @escaping () -> Void) -> some View {
        Button {
            pressed = control
            action()
        } label: {
            ZStack {
                Text(verbatim: title).opacity(busy(control) ? 0 : 1)
                if busy(control) {
                    ProgressView().controlSize(.small).tint(kind == .primary ? Palette.onAccent : Palette.ink2)
                }
            }
        }
        .buttonStyle(CardButtonStyle(kind: kind, fill: true, haptic: kind == .primary))
        .accessibilityLabel(title)
    }

    private func busy(_ control: String) -> Bool {
        card.state.submitting && pressed == control
    }

    private var draft: Binding<String> {
        Binding(get: { chat.cardDrafts[card.key] ?? "" }, set: { chat.cardDrafts[card.key] = $0 })
    }

    /// Words, or pictures all ready; a card past its turn takes words only.
    private var canSendDraft: Bool {
        let text = (chat.cardDrafts[card.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.unicodeScalars.count <= ChatModel.maxAnswerLength, !images.preparing else { return false }
        if !images.images.isEmpty { return phase != .ended && images.ready.count == images.images.count }
        return !text.isEmpty
    }

    @ViewBuilder private var pictures: some View {
        if !images.images.isEmpty { DraftStrip(images: images.images) { images.remove($0) } }
    }

    /// The paperclip left of the field, as on the task page; not on a card past its turn.
    @ViewBuilder private var attach: some View {
        if phase != .ended {
            PhotoPickButton(limit: max(1, ImagePrep.maxCount - images.images.count), onPick: { loaders in loaders.forEach { images.add($0) } }) {
                Image(systemName: "paperclip").font(.geist(16)).foregroundStyle(Palette.ink2).frame(width: 30, height: 34)
                    .hitArea(width: 44, height: 44)
            }
            .disabled(images.images.count >= ImagePrep.maxCount)
            .accessibilityLabel(L.picture.attach)
        }
    }
}

private struct JumpTap<S: Shape>: ViewModifier {
    let shape: S
    let action: (() -> Void)?

    func body(content: Content) -> some View {
        if let action {
            content.contentShape(shape).onTapGesture(perform: action)
        } else {
            content
        }
    }
}

/// "其他回答…" / "要改什么…": a field with a thin outline and a small terracotta send button.
struct AnswerField: View {
    let placeholder: String
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let canSend: Bool
    var showsSend = true
    /// The answer is on its way: a spinner in place of the arrow.
    var busy = false
    let send: () -> Void

    var body: some View {
        HStack(alignment: .bottom, spacing: 6) {
            TextField(placeholder, text: $text, axis: .vertical)
                .font(.geist(14))
                .foregroundStyle(Palette.ink)
                .lineLimit(1...5)
                .focused(focused)
                .submitLabel(.send)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .frame(minHeight: 34)
                .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
            if showsSend {
                Button(action: send) {
                    ZStack {
                        if busy {
                            ProgressView().controlSize(.mini).tint(Palette.onAccent)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(canSend ? Palette.onAccent : Palette.ink3)
                        }
                    }
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(canSend || busy ? Palette.accent : Palette.card2))
                    .hitArea(width: 30, height: 30)
                    .padding(.bottom, 2)
                }
                .buttonStyle(PressStyle())
                .disabled(!canSend)
                .accessibilityLabel(L.card.sendAnswer)
            }
        }
    }
}

/// A settled card's one line: on the second card color, pale, with a check or a cross.
struct ResultLine: View {
    let text: String
    let positive: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: positive ? "checkmark" : "xmark")
                .font(.geist(11, .semibold))
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(.geist(13))
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Palette.ink2)
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).fill(Palette.card2))
        .padding(.top, 10)
    }
}

/// A command on one line in monospace; a long one opens to its full text on a tap.
struct CommandBlock: View {
    let command: String
    @State private var open = false

    var body: some View {
        if ApprovalBody.isLong(command) {
            Button {
                open.toggle()
            } label: {
                block(chevron: true)
            }
            .buttonStyle(PressStyle())
            // VoiceOver reads the whole command either way.
            .accessibilityLabel(Text(verbatim: L.card.command(command)))
            .accessibilityValue(Text(open ? L.card.expanded : L.card.collapsed))
            .accessibilityHint(Text(open ? L.card.collapseToLine : L.card.expandFull))
        } else {
            block(chevron: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: L.card.command(command)))
        }
    }

    private func block(chevron: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: open ? command : command.components(separatedBy: .newlines).joined(separator: " ⏎ "))
                .font(.geistMono(12.5))
                .foregroundStyle(Palette.ink)
                .lineSpacing(2)
                .lineLimit(open ? nil : 1)
                .truncationMode(.tail)
                .fixedSize(horizontal: false, vertical: open)
                .frame(maxWidth: .infinity, alignment: .leading)
            if chevron {
                Image(systemName: "chevron.down")
                    .font(.geist(11, .semibold))
                    .foregroundStyle(Palette.ink2)
                    .rotationEffect(.degrees(open ? 180 : 0))
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).fill(Palette.card2))
        .contentShape(Rectangle())
    }
}

/// The jump highlight on a card or a message: only a thin ring, no glow around it (the owner's eyes tire of halos).
/// On at once for each new `token`, held a moment, faded out within 1.8 s; with Reduce Motion, on and then off.
struct JumpRing<S: InsettableShape>: ViewModifier {
    let shape: S
    let token: UUID?
    @State private var opacity: Double = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .overlay(shape.strokeBorder(Palette.accent, lineWidth: 1.5).opacity(opacity).allowsHitTesting(false))
            .task(id: token) { await light() }
    }

    private func light() async {
        guard token != nil else { return }
        opacity = 1
        try? await Task.sleep(nanoseconds: 630_000_000)
        if reduceMotion {
            try? await Task.sleep(nanoseconds: 1_170_000_000)
            opacity = 0
        } else {
            withAnimation(.easeOut(duration: 1.17)) { opacity = 0 }
        }
    }
}
