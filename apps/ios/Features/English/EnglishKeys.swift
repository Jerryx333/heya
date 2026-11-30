import SwiftUI
import UIKit

/// What the keyboard sends to the slots: a letter, digit, apostrophe, space, delete, return; and from a hardware keyboard example.invalid's
/// shortcuts: ⌘' read it, ⌘; hide or show the answer, ⌘→ next, ⌘← back, Esc out of the round.
enum EnglishKey: Hashable { case character(Character), space, delete, enter, read, hint, skip, back, close }

/// A hardware keyboard's keys straight to the slots, with no text field. A plain `UIKeyInput`
/// view has no marked text, so an input method can't put half-composed text in a slot; its input view is empty, so
/// the system keyboard stays down and the page's own (EnglishKeyboard) is the one on screen.
struct EnglishKeys: UIViewRepresentable {
    @Binding var focused: Bool
    let send: (EnglishKey) -> Void

    func makeUIView(context: Context) -> KeyView {
        let view = KeyView()
        view.isAccessibilityElement = false
        return view
    }

    func updateUIView(_ view: KeyView, context: Context) {
        view.send = send
        view.lost = { focused = false }
        DispatchQueue.main.async {
            if focused, view.window != nil, !view.isFirstResponder { view.becomeFirstResponder() }
            else if !focused, view.isFirstResponder { view.resignFirstResponder() }
        }
    }

    final class KeyView: UIView, UIKeyInput {
        var send: (EnglishKey) -> Void = { _ in }
        var lost: () -> Void = {}
        var autocapitalizationType = UITextAutocapitalizationType.none
        var autocorrectionType = UITextAutocorrectionType.no
        var spellCheckingType = UITextSpellCheckingType.no
        var smartQuotesType = UITextSmartQuotesType.no
        var smartDashesType = UITextSmartDashesType.no
        var smartInsertDeleteType = UITextSmartInsertDeleteType.no
        var keyboardType = UIKeyboardType.asciiCapable
        var returnKeyType = UIReturnKeyType.next
        override var canBecomeFirstResponder: Bool { true }
        override var inputView: UIView? { empty }
        private let empty = UIView(frame: .zero)
        var hasText: Bool { true }  // delete always reaches us, even on an empty slot

        func insertText(_ text: String) {
            for character in text {
                send(character == " " ? .space : character.isNewline ? .enter : .character(character))
            }
        }

        func deleteBackward() { send(.delete) }

        override var keyCommands: [UIKeyCommand]? {
            let commands: [(String, UIKeyModifierFlags, EnglishKey, String)] = [
                ("'", .command, .read, ET.t.read), (";", .command, .hint, ET.t.toggleAnswer),
                (UIKeyCommand.inputRightArrow, .command, .skip, ET.t.nextQuestion), (UIKeyCommand.inputLeftArrow, .command, .back, ET.t.previousQuestion),
                (UIKeyCommand.inputEscape, [], .close, ET.t.leaveRound)
            ]
            return commands.map { input, flags, key, title in
                let command = UIKeyCommand(title: title, action: #selector(shortcut(_:)), input: input, modifierFlags: flags,
                                           propertyList: Self.names[key])
                command.wantsPriorityOverSystemBehavior = true
                return command
            }
        }

        private static let names: [EnglishKey: String] = [.read: "read", .hint: "hint", .skip: "skip", .back: "back", .close: "close"]

        @objc private func shortcut(_ command: UIKeyCommand) {
            if let name = command.propertyList as? String, let key = Self.names.first(where: { $0.value == name })?.key { send(key) }
        }

        override func resignFirstResponder() -> Bool {
            let done = super.resignFirstResponder()
            if done { lost() }
            return done
        }
    }
}
