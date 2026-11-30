import SwiftUI
import UIKit

/// Words the owner can long-press to select a part of and copy, with handles to drag (老板 「要支持长按
/// 选择复制」). SwiftUI's `.textSelection(.enabled)` on iOS only offers 拷贝 / 分享 for the whole text, so this is a
/// read-only `UITextView` sized to its words. Inline Markdown keeps what `MarkdownText.inline` shows: links underlined,
/// code in Geist Mono on `card2`, strong in semibold. Fonts follow the reading size like `.geist()`.
struct SelectableText: View {
    let text: String
    var markdown = false
    var size: CGFloat = Metrics.bodySize
    var weight: Typeface.Weight = .regular
    var mono = false
    var color: Color = Palette.ink
    var lineSpacing: CGFloat = 0
    @Environment(\.textReply) private var reply
    @Environment(\.messageActions) private var messageActions

    var body: some View {
        TextViewBox(style: TextStyle(text: text, markdown: markdown, size: size, weight: weight, mono: mono,
                                     color: UIColor(color), lineSpacing: lineSpacing), reply: reply, messageActions: messageActions)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Answering what a text is part of (in place of a reply
/// arrow under each report): the menu a long press or a selection brings up leads with Reply, all of it, and Reply to
/// Selection, only the words selected (`quote`).
struct TextReply {
    let answer: (_ quote: String?) -> Void
}

private struct TextReplyKey: EnvironmentKey {
    static let defaultValue: TextReply? = nil
}

extension EnvironmentValues {
    var textReply: TextReply? {
        get { self[TextReplyKey.self] }
        set { self[TextReplyKey.self] = newValue }
    }
}

/// Full message, shared by every Markdown paragraph; copying never truncates to the tapped paragraph.
struct MessageActions {
    let text: String
    var answer: (() -> Void)? = nil
}

private struct MessageActionsKey: EnvironmentKey {
    static let defaultValue: MessageActions? = nil
}

extension EnvironmentValues {
    var messageActions: MessageActions? {
        get { self[MessageActionsKey.self] }
        set { self[MessageActionsKey.self] = newValue }
    }
}

struct TextStyle: Equatable {
    let text: String
    let markdown: Bool
    let size: CGFloat
    let weight: Typeface.Weight
    let mono: Bool
    let color: UIColor
    let lineSpacing: CGFloat

    /// The words as UIKit draws them, at the reading size `traits` asks for.
    func attributed(_ traits: UITraitCollection) -> NSAttributedString {
        let metrics = UIFontMetrics(forTextStyle: Self.textStyle(size))
        func font(_ weight: Typeface.Weight, mono: Bool, size: CGFloat) -> UIFont {
            metrics.scaledFont(for: Typeface.uiFont(size: size, weight: weight, mono: mono), compatibleWith: traits)
        }
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = lineSpacing
        let base: [NSAttributedString.Key: Any] = [.font: font(weight, mono: mono, size: size), .foregroundColor: color,
                                                   .paragraphStyle: paragraph]
        guard markdown else { return NSAttributedString(string: text, attributes: base) }
        let parsed = MarkdownText.parsed(text)
        let out = NSMutableAttributedString()
        for run in parsed.runs {
            var attributes = base
            let intent = run.inlinePresentationIntent ?? []
            if intent.contains(.code) {
                attributes[.font] = font(.regular, mono: true, size: 14)
                attributes[.backgroundColor] = UIColor(Palette.card2)
            } else if intent.contains(.stronglyEmphasized) {
                attributes[.font] = font(.semibold, mono: mono, size: size)
            }
            if intent.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if let link = run.link { attributes[.link] = link }
            out.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
        }
        return out
    }

    /// The UIKit twin of `Typeface.textStyle`, so a size grows along the same curve as SwiftUI text.
    static func textStyle(_ size: CGFloat) -> UIFont.TextStyle {
        switch Typeface.textStyle(size) {
        case .caption2: return .caption2
        case .caption: return .caption1
        case .footnote: return .footnote
        case .subheadline: return .subheadline
        case .callout: return .callout
        case .body: return .body
        case .title3: return .title3
        case .title2: return .title2
        default: return .title1
        }
    }
}

struct TextViewBox: UIViewRepresentable {
    let style: TextStyle
    var reply: TextReply?
    var messageActions: MessageActions? = nil

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.showMessageMenu(_:)))
        tap.delegate = context.coordinator
        tap.cancelsTouchesInView = false
        view.addGestureRecognizer(tap)
        view.addInteraction(context.coordinator.menu)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.linkTextAttributes = [.foregroundColor: Palette.ink2UI, .underlineStyle: NSUnderlineStyle.single.rawValue]
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultHigh, for: .vertical)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.reply = reply
        context.coordinator.messageActions = messageActions
        // The same words at the same reading size are neither built nor measured again: a page drawn again
        // for something else asked every text of a long task for both.
        let shown = Shown(style: style, category: UIContentSizeCategory(context.environment.dynamicTypeSize))
        guard context.coordinator.shown != shown else { return }
        PerfLog.time("text.update") {
            let text = style.attributed(UITraitCollection(preferredContentSizeCategory: shown.category))
            if view.attributedText != text { view.attributedText = text; PerfLog.hit("text.set") }
        }
        context.coordinator.shown = shown
        context.coordinator.sizes = [:]
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? .greatestFiniteMagnitude
        if let size = context.coordinator.sizes[width] { return size }
        let fitted = PerfLog.time("text.size") { view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)) }
        let size = CGSize(width: ceil(min(fitted.width, width)), height: ceil(fitted.height))
        context.coordinator.sizes[width] = size
        return size
    }

    /// What a text view shows: its words and style, at a reading size.
    struct Shown: Equatable {
        let style: TextStyle
        let category: UIContentSizeCategory
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
        var reply: TextReply?
        var messageActions: MessageActions?
        /// What the view shows now, and what it measured for each width proposed since.
        var shown: Shown?
        var sizes: [CGFloat: CGSize] = [:]
        lazy var menu = UIEditMenuInteraction(delegate: self)

        // Leave links, selection handles and long presses to UITextView.
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard messageActions != nil, let view = gestureRecognizer.view as? UITextView,
                  view.selectedRange.length == 0 else { return false }
            let point = gestureRecognizer.location(in: view)
            guard let position = view.closestPosition(to: point) else { return false }
            let index = view.offset(from: view.beginningOfDocument, to: position)
            if index < view.attributedText.length,
               view.attributedText.attribute(.link, at: index, effectiveRange: nil) != nil { return false }
            return true
        }

        @objc func showMessageMenu(_ tap: UITapGestureRecognizer) {
            guard tap.state == .ended, messageActions != nil else { return }
            menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: tap.location(in: tap.view)))
        }

        func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                                 suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let messageActions else { return nil }
            var actions: [UIMenuElement] = []
            if let answer = messageActions.answer {
                actions.append(UIAction(title: L.highlights.reply, image: UIImage(systemName: "arrowshape.turn.up.left")) { _ in answer() })
            }
            actions.append(UIAction(title: L.chat.copyMessage, image: UIImage(systemName: "doc.on.doc")) { _ in
                UIPasteboard.general.string = messageActions.text
            })
            return UIMenu(children: actions)
        }

        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let reply else { return nil }
            let selected = (textView.text as NSString).substring(with: range).trimmingCharacters(in: .whitespacesAndNewlines)
            let done = { textView.selectedTextRange = nil }
            var answers = [UIAction(title: L.highlights.reply, image: UIImage(systemName: "arrowshape.turn.up.left")) { _ in
                done(); reply.answer(nil)
            }]
            if !selected.isEmpty {
                answers.append(UIAction(title: L.chat.replyToSelection, image: UIImage(systemName: "text.quote")) { _ in
                    done(); reply.answer(selected)
                })
            }
            return UIMenu(children: [UIMenu(options: .displayInline, children: answers)] + suggestedActions)
        }
    }
}
