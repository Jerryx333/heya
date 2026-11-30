import SwiftUI

/// "N 件事等你回" at the top of the chat.
struct PendingBar: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                // Amber is "waiting for you" (docs/design.md, 视觉); terracotta stays on buttons.
                Image(systemName: "bell.fill")
                    .font(.geist(13))
                    .foregroundStyle(Palette.amber)
                Text(verbatim: L.home.waitingReplies(count))
                    .font(.geist(14, .medium))
                    .foregroundStyle(Palette.inkStrong)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.geist(12, .semibold))
                    .foregroundStyle(Palette.ink2)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        }
        .buttonStyle(PressStyle())
        .accessibilityHint(L.home.openList)
    }
}

/// The pending list: a system sheet sliding up from the bottom; every entry is the card itself, answered in
/// place. Answered ones stay with a check; once all are answered it closes by itself.
struct PendingSheet: View {
    let chat: ChatModel
    let onClose: () -> Void
    /// A tap on a card outside its controls: back to that card in the chat.
    let onJump: (Int64) -> Void

    var body: some View {
        let cards = chat.inboxCards
        let loading = chat.inbox?.loading ?? false
        let waiting = cards.filter { $0.state.phase.isOpen }.count
        let allDone = !loading && cards.allSatisfy { !$0.state.phase.isOpen && !$0.state.submitting }
        VStack(spacing: 0) {
            titleBar(waiting: waiting, loading: loading)
            ScrollView { list(cards, loading: loading) }
                .scrollDismissesKeyboard(.interactively)
        }
        .padding(.top, 8)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .panelGround()
        .task(id: allDone) {
            // Everything answered: close after a short look at the checks.
            guard allDone else { return }
            try? await Task.sleep(nanoseconds: 900_000_000)
            if !Task.isCancelled { onClose() }
        }
    }

    private func titleBar(waiting: Int, loading: Bool) -> some View {
        ZStack {
            Text(verbatim: waiting > 0 ? L.home.waitingReplies(waiting) : loading ? L.highlights.loading : L.home.allAnswered)
                .font(.geist(17, .semibold))
                .foregroundStyle(Palette.inkStrong)
                .accessibilityAddTraits(.isHeader)
            HStack {
                Spacer()
                Button(L.common.done, action: onClose)
                    .font(.geist(16, .medium))
                    .foregroundStyle(Palette.ink)
                    .frame(minWidth: 44, minHeight: 44)
                    .buttonStyle(PressStyle())
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 4)
    }

    private func list(_ cards: [CardItem], loading: Bool) -> some View {
        VStack(spacing: 10) {
            if cards.isEmpty {
                if loading { Spinner().padding(.vertical, 24) }
            }
            ForEach(cards) { card in
                CardView(card: card, chat: chat, inSheet: true, onJump: jump(card))
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 2)
        .padding(.bottom, 16)
    }

    /// Back to the card in the chat; a task's approval has no copy there, so its task opens instead.
    private func jump(_ card: CardItem) -> (() -> Void)? {
        if case .approval = card.content, let task = card.task { return { onClose(); chat.openTask(task) } }
        return card.eventId.map { id in { onJump(id) } }
    }
}
