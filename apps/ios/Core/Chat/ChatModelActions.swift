import Foundation

extension ChatModel {
    // MARK: Progress

    /// What the status line under the chat says at `date`; nil when there is nothing to show. A finished round
    /// stops showing once the owner has written again.
    func progressDisplay(at date: Date) -> ProgressDisplay? {
        guard let progress else { return nil }
        let serverNow = Int64(((date.timeIntervalSince1970 + serverOffset) * 1000).rounded())
        guard let display = ProgressDisplay.make(progress, now: serverNow, stopped: stoppedRounds.contains(progress.startedAt ?? 0))
        else { return nil }
        if !progress.phase.isRunning, ownerWroteAfter(progress.endedAt) { return nil }
        return display
    }

    /// Commands (`/stop`, `/status`) do not count: they are not the next thing for heya to do.
    private func ownerWroteAfter(_ endedAt: Int64?) -> Bool {
        if queue.items.contains(where: { $0.failure == nil && !$0.isCommand }) || queue.delivered.contains(where: { !$0.message.isCommand }) {
            return true
        }
        guard let endedAt, let last = timeline.events.last(where: { $0.kind == .incoming && $0.handled != "command" }) else { return false }
        return (last.createdAt ?? .min) > endedAt
    }

    // MARK: Cards

    func approve(_ card: CardItem, _ yes: Bool) {
        guard case let .approval(info) = card.content, card.state.phase.isOpen else { return }
        submit(card, expect: yes ? "approved" : "rejected", summary: "") { client in
            try await client.decideApproval(id: info.id, approve: yes)
        }
    }

    /// A tap on an option: for a single-choice question it is the answer; for multiple choice it ticks.
    func tapOption(_ card: CardItem, _ option: Int) {
        guard case let .question(info) = card.content, info.item.options.indices.contains(option) else { return }
        if info.item.multiSelect {
            var selected = cardSelections[card.key] ?? []
            if selected.contains(option) { selected.remove(option) } else { selected.insert(option) }
            cardSelections[card.key] = selected
            return
        }
        answer(card, selected: [option], summary: info.item.options[option].label)
    }

    /// Multiple choice, "提交".
    func submitSelection(_ card: CardItem) {
        guard case let .question(info) = card.content else { return }
        let selected = (cardSelections[card.key] ?? []).filter(info.item.options.indices.contains).sorted()
        guard !selected.isEmpty else { return }
        answer(card, selected: selected, summary: selected.map { info.item.options[$0].label }.joined(separator: "、"))
    }

    /// "其他回答…", or for a plan "要改什么…" (keep planning).
    func submitText(_ card: CardItem) {
        guard case let .question(info) = card.content else { return }
        let text = (cardDrafts[card.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.unicodeScalars.count <= Self.maxAnswerLength else { return }
        if card.state.phase == .ended {
            sendLate(card, info, answer: text)
            return
        }
        guard card.state.phase.isOpen else { return }
        let plan = info.kind == .plan
        submit(card, expect: "answered", summary: text, planning: plan) { client in
            try await client.answerQuestion(id: info.id, QuestionAnswer(index: info.index, text: text, approve: plan ? false : nil))
        }
    }

    /// 「Other answer…」 or 「What to change…」 with pictures: uploaded first, then sent
    /// with the words, which may be empty; uploaded again once if the server no longer takes them. A card past its turn
    /// takes words only (the late answer is a quote in the main chat).
    func submitText(_ card: CardItem, images: [PreparedImage]) {
        guard !images.isEmpty else { submitText(card); return }
        guard case let .question(info) = card.content, card.state.phase.isOpen, card.state.phase != .ended else { return }
        let text = (cardDrafts[card.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.unicodeScalars.count <= Self.maxAnswerLength else { return }
        let plan = info.kind == .plan, uploads = TaskImages()
        uploads.set(images)
        submit(card, expect: "answered", summary: text, planning: plan, imageCount: images.count) { client in
            let refused = APIError.http(status: 409, code: "attachment", retryAfter: nil)
            for _ in 0..<2 {
                let ids = try await uploads.upload(client: client)
                let result = try await client.answerQuestion(id: info.id, QuestionAnswer(index: info.index, text: text.isEmpty ? nil : text,
                                                                                         approve: plan ? false : nil, attachments: ids))
                // A 409 without a status is a picture the server no longer takes, not a decision.
                guard case .conflict(status: "", _) = result else { return result }
                guard await uploads.resetAfterConflict(refused) else { break }
            }
            throw refused
        }
    }

    /// A plan, "同意".
    func approvePlan(_ card: CardItem) {
        guard case let .question(info) = card.content, info.kind == .plan else { return }
        if card.state.phase == .ended {
            sendLate(card, info, answer: L.chat.agree)
            return
        }
        guard card.state.phase.isOpen else { return }
        submit(card, expect: "answered", summary: "", agreed: true) { client in
            try await client.answerQuestion(id: info.id, QuestionAnswer(index: info.index, approve: true))
        }
    }



}

extension ChatModel {
    /// A task's cards for a page that lists its subtasks: a listed subtask's are under its row, the rest by
    /// themselves, each card in one place.
    func taskCards(_ task: Int, listing children: [TaskChild]) -> (alone: [CardItem], under: [Int: [CardItem]]) {
        let parted = PendingItem.part(pendingItems.filter { $0.task == task }, listed: Set(children.map(\.id)))
        var row: [CardKey: Int] = [:]
        for (child, items) in parted.under { for item in items { if let key = item.card?.key { row[key] = child } } }
        var alone: [CardItem] = [], under: [Int: [CardItem]] = [:]
        for card in taskCards(task) {
            if let child = row[card.key] { under[child, default: []].append(card) } else { alone.append(card) }
        }
        return (alone, under)
    }
}
