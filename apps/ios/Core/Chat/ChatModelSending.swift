import Foundation

/// What the send key checks before a message goes, apart from ChatModel to keep it under the line limit.
extension ChatModel {
    enum SendCheck: Equatable {
        case ok(String)
        case empty
        case tooLong
    }

    /// With pictures the text may be empty.
    static func check(_ draft: String, hasImages: Bool = false) -> SendCheck {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return hasImages ? .ok("") : .empty }
        if text.unicodeScalars.count > maxMessageLength { return .tooLong }
        return .ok(text)
    }

    /// Picked pictures that are ready to go.
    var readyImages: [PreparedImage] {
        draftImages.compactMap { if case let .ready(image) = $0.state { return image } else { return nil } }
    }

    /// Whether the send key works for this draft: text or ready pictures, none still being converted.
    func canSend(_ draft: String) -> Bool {
        guard !draftImages.contains(where: { $0.state == .preparing }) else { return false }
        if case .ok = Self.check(draft, hasImages: !readyImages.isEmpty) { return true }
        return false
    }

    /// The commands the server takes from a message (the router's own pattern): shown as a muted line.
    static func isCommand(_ text: String) -> Bool {
        let pattern = #"^/(?:new|status|tasks|stop(?:\s+#?[1-9][0-9]{0,8})?|(?:model|effort|seat)(?:\s+\S+)?)\s*$"#
        return text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }
}
