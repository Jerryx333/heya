import SwiftUI

struct TaskDraftContext: View {
    @Bindable var held: TaskDraft

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let editing = held.editing {
                HStack(spacing: 8) {
                    Image(systemName: "pencil").foregroundStyle(Palette.ink2).accessibilityHidden(true)
                    Text(verbatim: L.task.editingMessage(HomeTime.short(Date(timeIntervalSince1970: Double(editing) / 1000), now: .now)))
                        .font(.geist(13)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 6)
                    Button(L.common.cancel) { held.editing = nil; held.text = ""; held.images.clear(); held.replying = nil }.buttonStyle(CardButtonStyle(compact: true))
                }
                .padding(.leading, 8).padding(.top, 4)
                Rectangle().fill(Palette.line).frame(height: 1)
            }
            if let replying = held.replying {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "arrowshape.turn.up.left").font(.geist(13)).foregroundStyle(Palette.ink2)
                        .padding(.top, 2).accessibilityHidden(true)
                    Text(verbatim: replying.boxLine).font(.geist(13)).foregroundStyle(Palette.ink2)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button { held.replying = nil } label: {
                        Image(systemName: "xmark").font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
                            .frame(width: 32, height: 28).hitArea(width: 60, height: 12)
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(L.task.cancelReply)
                }
                .padding(.leading, 8).padding(.top, 4)
                Rectangle().fill(Palette.line).frame(height: 1)
            }
            if !held.images.images.isEmpty { DraftStrip(images: held.images.images) { held.images.remove($0) }.padding(.leading, 8).padding(.top, 4) }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Read the words here so typing doesn't invalidate the task timeline.
struct TaskTextField: View {
    @Bindable var held: TaskDraft
    var focused: FocusState<Bool>.Binding
    let disabled: Bool
    let expand: () -> Void
    @State private var twoLineHeight: CGFloat = 0
    @State private var threeLineHeight: CGFloat = 0

    private var canExpand: Bool { !disabled && !held.blank && twoLineHeight > 0 && threeLineHeight > twoLineHeight }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            TextField(L.task.messageTask, text: $held.text, axis: .vertical)
                .foregroundStyle(Palette.ink)
                .lineLimit(1...6)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .focused(focused)
                .disabled(disabled)
                .padding(.vertical, 7)
            if canExpand {
                TaskEditorIcon("arrow.up.left.and.arrow.down.right", label: L.task.expandEditor, action: expand)
            }
        }
        .background(alignment: .topLeading) {
            // Measure at the original width so the appearance of the button can't change its own threshold.
            measured(2) { twoLineHeight = $0 }
                .overlay(alignment: .topLeading) { measured(3) { threeLineHeight = $0 } }
                .hidden()
                .accessibilityHidden(true)
        }
        .font(.geist(Metrics.bodySize))
    }

    private func measured(_ lines: Int, report: @escaping (CGFloat) -> Void) -> some View {
        Text(verbatim: held.text + "\u{200B}")
            .lineLimit(lines)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { report($0) }
    }
}

struct TaskExpandedEditor<Controls: View, Notice: View>: View {
    @Bindable var held: TaskDraft
    @ViewBuilder var controls: () -> Controls
    @ViewBuilder var notice: () -> Notice
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                TaskEditorIcon("arrow.down.right.and.arrow.up.left", label: L.task.collapseEditor) { dismiss() }
                controls()
            }
            TaskDraftContext(held: held)
            notice()
            TextEditor(text: $held.text)
                .font(.geist(Metrics.bodySize))
                .foregroundStyle(Palette.ink)
                .scrollContentBackground(.hidden)
                .focused($focused)
                .accessibilityLabel(L.task.messageTask)
                .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.ground.ignoresSafeArea())
        .task { focused = true }
        .accessibilityAction(.escape) { dismiss() }
    }
}

private struct TaskEditorIcon: View {
    let symbol: String
    let label: String
    let action: () -> Void

    init(_ symbol: String, label: String, action: @escaping () -> Void) {
        self.symbol = symbol
        self.label = label
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.geist(15, .semibold))
                .foregroundStyle(Palette.ink2)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(label)
    }
}

/// Icon and title close together, for the small facts under the box.
struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.icon; configuration.title }
    }
}
