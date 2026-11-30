import SwiftUI

struct Composer: View {
    @Binding var draft: String
    var focused: FocusState<Bool>.Binding
    var images: [DraftImage]
    var canSend: Bool
    var busy = false
    var enabled = true
    var placeholder: String? = nil
    var imageNote: String? = nil
    /// Set while the owner reads back with the box empty: the send key becomes ↓ to the latest (as on a task).
    var toLatest: (() -> Void)? = nil
    let addImage: (@escaping () async throws -> Data) -> Void
    let removeImage: (UUID) -> Void
    let send: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !images.isEmpty {
                DraftStrip(images: images) { removeImage($0) }
            }
            if let failed = images.compactMap({ image -> String? in if case let .failed(reason) = image.state { return reason }; return nil }).first {
                Text(verbatim: failed).font(.geist(12)).foregroundStyle(Palette.danger)
            }
            if let imageNote {
                Text(verbatim: imageNote)
                    .font(.geist(12))
                    .foregroundStyle(Palette.danger)
                    .padding(.horizontal, 4)
            }
            if draft.unicodeScalars.count > ChatModel.maxMessageLength {
                Text(verbatim: L.chat.maxLength(ChatModel.maxMessageLength))
                    .font(.geist(12))
                    .foregroundStyle(Palette.danger)
                    .padding(.horizontal, 4)
            }
            let canAdd = enabled && !busy && images.count < ImagePrep.maxCount
            HStack(alignment: .bottom, spacing: 8) {
                // Picks pictures for the next message; they wait above the field until it is sent.
                PhotoPickButton(limit: max(ImagePrep.maxCount - images.count, 1), onPick: { loaders in loaders.forEach { addImage($0) } }) {
                    Image(systemName: "plus")
                        .font(.geist(17, .medium))
                        .foregroundStyle(canAdd ? Palette.ink2 : Palette.ink3)
                        .frame(width: 38, height: 38)
                        .background(Circle().fill(Palette.card))
                        .overlay(Circle().strokeBorder(Palette.buttonLine, lineWidth: 1))
                        .hitArea(width: 38, height: 38)
                }
                .buttonStyle(PressStyle())
                .disabled(!canAdd)
                .accessibilityLabel(L.picture.attach)
                .accessibilityHint(canAdd ? L.picture.maxImages(ImagePrep.maxCount) : L.picture.selectedImages(ImagePrep.maxCount))
                TextField(placeholder ?? L.chat.messageHeya, text: $draft, axis: .vertical)
                    .font(.geist(Metrics.bodySize))
                    .foregroundStyle(Palette.ink)
                    .lineLimit(1...6)
                    .focused(focused)
                    .disabled(!enabled || busy)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .frame(minHeight: 38)
                    .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
                if let toLatest {
                    Button(action: toLatest) {
                        Image(systemName: "arrow.down")
                            .font(.geist(16, .semibold))
                            .foregroundStyle(Palette.onAccent)
                            .frame(width: 38, height: 38)
                            .background(Circle().fill(Palette.accent))
                            .overlay(Circle().strokeBorder(Palette.accentLine, lineWidth: 1))
                            .hitArea(width: 38, height: 38)
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(L.chat.toLatest)
                } else {
                    Button {
                        send(draft)
                    } label: {
                        if busy { ProgressView().tint(Palette.onAccent).frame(width: 38, height: 38) }
                        else { Image(systemName: "arrow.up")
                            .font(.geist(16, .semibold))
                            .foregroundStyle(canSend ? Palette.onAccent : Palette.ink3)
                            .frame(width: 38, height: 38)
                            .background(Circle().fill(canSend ? Palette.accent : Palette.card2))
                            .overlay(Circle().strokeBorder(canSend ? Palette.accentLine : Palette.line, lineWidth: 1))
                            .hitArea(width: 38, height: 38)
                        }
                    }
                    .buttonStyle(PressStyle())
                    .disabled(!canSend || busy)
                    .accessibilityLabel(L.chat.send)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.ground)
        .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 1) }
    }
}
