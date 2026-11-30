import SwiftUI

/// Work orders fold in two steps: the block is one summary line; opening it shows one short row per
/// order; opening a row shows that order's exported instructions as Markdown, so headings read as headings
/// rather than literal # / ## marks, and the text stays selectable.
struct TaskOrdersView: View {
    let task: TaskSummary
    @State private var listOpen = false
    @State private var bodyOpen: Set<Int> = []

    private var summary: String {
        var counts: [String: Int] = [:]
        for order in task.orders { counts[order.status ?? "", default: 0] += 1 }
        var parts = [L.task.ordersSummary(task.orders.count)]
        if let n = counts["pass"], n > 0 { parts.append(L.task.ordersPassed(n)) }
        if let n = counts["fail"], n > 0 { parts.append(L.task.ordersFailed(n)) }
        if let n = counts["running"], n > 0 { parts.append(L.task.ordersRunning(n)) }
        if let n = counts["waiting"], n > 0 { parts.append(L.task.ordersWaiting(n)) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        if task.orders.isEmpty {
            handsoffLine
        } else {
            Button { listOpen.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: listOpen ? "chevron.down" : "chevron.right")
                        .accessibilityHidden(true)
                    Text(verbatim: summary).lineLimit(1)
                }
                .font(.geist(12.5)).foregroundStyle(Palette.ink2)
                .frame(minHeight: 32)
            }
            .buttonStyle(.plain)
            if listOpen {
                ForEach(task.orders) { order in
                    VStack(alignment: .leading, spacing: 8) {
                        Button { toggle(order) } label: {
                            HStack(spacing: 6) {
                                Image(systemName: bodyOpen.contains(order.id) ? "chevron.down" : "chevron.right")
                                    .accessibilityHidden(true)
                                Text(verbatim: orderLine(order)).lineLimit(1)
                            }
                            .font(.geist(12.5))
                            .foregroundStyle(order.status == "fail" || order.review == "fail" ? Palette.danger : Palette.ink2)
                            .frame(minHeight: 32)
                        }
                        .buttonStyle(.plain)
                        if bodyOpen.contains(order.id) {
                            MarkdownText(source: order.body ?? "")
                            ForEach(order.runs ?? []) { run in
                                if let line = run.line {
                                    Text(verbatim: line).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                                }
                            }
                        }
                    }
                }
                handsoffLine
            }
        }
    }

    @ViewBuilder
    private var handsoffLine: some View {
        if let event = task.handsoff.last, !event.isHidden {
            Text(verbatim: event.detail.isEmpty ? event.label : "\(event.label) · \(event.detail)")
                .font(.geist(12.5)).foregroundStyle(Palette.ink2)
        }
    }

    private func toggle(_ order: TaskOrder) {
        if bodyOpen.contains(order.id) { bodyOpen.remove(order.id) } else { bodyOpen.insert(order.id) }
    }

    private func orderLine(_ order: TaskOrder) -> String {
        var parts = ["#\(order.id)", order.statusLabel]
        if let review = order.reviewLabel { parts.append(review) }
        if let seat = order.seat, !seat.isEmpty { parts.append(seat) }
        parts.append(order.riskLabel)
        parts.append(Self.brief(order.doing))
        return parts.joined(separator: " · ")
    }

    /// The first sentence of what to do: up to a full stop, colon or line break, at most ~30 characters.
    private static func brief(_ doing: String) -> String {
        let flat = doing.replacingOccurrences(of: "\n", with: " ")
        let marks = CharacterSet(charactersIn: "。.：:")
        let cut = flat.components(separatedBy: marks).first ?? flat
        let text = cut.trimmingCharacters(in: .whitespaces)
        return text.count > 30 ? String(text.prefix(30)) + "…" : text
    }
}
