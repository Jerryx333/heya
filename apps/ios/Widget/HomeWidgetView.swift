import SwiftUI
import WidgetKit

/// Small: the number that needs the owner. Medium and large: the three counts and the first rows, each opening its
/// task. Words as on the home page; the accent only on what needs the owner.
struct HomeWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: HomeEntry

    var body: some View {
        switch entry.state {
        case let .snapshot(snapshot, stale):
            if family == .systemSmall {
                small(snapshot, stale: stale)
            } else {
                list(snapshot, stale: stale)
            }
        case .notPaired:
            message(icon: "link", L.widget.notConnected, L.widget.connectHint)
        case let .failed(reason):
            message(icon: "wifi.slash", L.widget.unreachable, reason.value)
        }
    }

    private func small(_ snapshot: WidgetSnapshot, stale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(snapshot, stale: stale)
            Spacer(minLength: 4)
            Text(verbatim: "\(snapshot.needs)")
                .font(.geistMono(34, .medium))
                .foregroundStyle(snapshot.needs > 0 ? Palette.accentInk : Palette.inkStrong)
            Text(snapshot.needs > 0 ? L.widget.needsYou : L.widget.allClear)
                .font(.geist(13, .medium))
                .foregroundStyle(Palette.ink)
            Spacer(minLength: 4)
            Text(L.widget.summary(snapshot.running, snapshot.reports))
                .font(.geist(11))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(snapshot.rows.first { $0.kind == .needs }?.task.map { WidgetLink.url(task: $0) })
    }

    private func list(_ snapshot: WidgetSnapshot, stale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            // The counts take the header's line, so medium keeps room for three rows.
            // At large reading sizes the time gives way rather than the words.
            ViewThatFits(in: .horizontal) {
                counts(snapshot, stale: stale, time: true)
                counts(snapshot, stale: stale, time: false)
            }
            if snapshot.rows.isEmpty {
                Spacer(minLength: 0)
                Text(L.widget.nothingWaiting)
                    .font(.geist(13))
                    .foregroundStyle(Palette.ink2)
                Spacer(minLength: 0)
            } else {
                // As many rows as the widget has room for.
                FitRows(spacing: 8) {
                    ForEach(Array(snapshot.rows.enumerated()), id: \.offset) { _, row in
                        rowView(row)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func header(_ snapshot: WidgetSnapshot, stale: Bool) -> some View {
        HStack(spacing: 4) {
            Text("Heya")
                .font(.geist(13, .semibold))
                .foregroundStyle(Palette.ink)
            Spacer(minLength: 4)
            updated(snapshot, stale: stale)
        }
    }

    private func updated(_ snapshot: WidgetSnapshot, stale: Bool) -> some View {
        HStack(spacing: 4) {
            if stale {
                Image(systemName: "wifi.slash")
                    .font(.system(size: 10))
                    .foregroundStyle(Palette.ink2)
                    .accessibilityLabel(L.widget.stale)
            }
            Text(verbatim: ClockFormat.time(snapshot.at))
                .font(.geistMono(11))
                .foregroundStyle(Palette.ink2)
        }
    }

    private func counts(_ snapshot: WidgetSnapshot, stale: Bool, time: Bool) -> some View {
        HStack(spacing: 12) {
            count(snapshot.needs, L.widget.needYouCount, spoken: L.widget.needsCount(snapshot.needs), accent: snapshot.needs > 0)
            count(snapshot.reports, L.widget.newCount, spoken: L.widget.reportsCount(snapshot.reports), accent: false)
            count(snapshot.running, L.widget.runningCount, spoken: L.widget.runningTasksCount(snapshot.running), accent: false)
            if time {
                Spacer(minLength: 4)
                updated(snapshot, stale: stale)
            }
        }
    }

    private func count(_ value: Int, _ label: String, spoken: String, accent: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(verbatim: "\(value)")
                .font(.geistMono(15, .medium))
                .foregroundStyle(accent ? Palette.accentInk : Palette.inkStrong)
            Text(label)
                .font(.geist(11))
                .foregroundStyle(Palette.ink2)
        }
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    @ViewBuilder
    private func rowView(_ row: WidgetSnapshot.Row) -> some View {
        let content = HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon(row.kind))
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(row.kind == .needs ? Palette.accentInk : Palette.ink2)
                .frame(width: 14)
                .padding(.top, 2)
                .accessibilityLabel(word(row.kind))
            Text(row.title)
                .font(.geist(13, .medium))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
        }
        if let task = row.task {
            Link(destination: WidgetLink.url(task: task)) { content }
        } else {
            content
        }
    }

    private func icon(_ kind: WidgetSnapshot.Row.Kind) -> String {
        switch kind {
        case .needs: return "tray.fill"
        case .report: return "book.closed"
        case .running: return "arrow.triangle.2.circlepath"
        }
    }

    private func word(_ kind: WidgetSnapshot.Row.Kind) -> String {
        switch kind {
        case .needs: return L.widget.needsYou
        case .report: return L.widget.newReport
        case .running: return L.widget.running
        }
    }

    private func message(icon: String, _ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 15))
                .foregroundStyle(Palette.ink2)
                .accessibilityHidden(true)
            Text(title)
                .font(.geist(13, .semibold))
                .foregroundStyle(Palette.ink)
            Text(detail)
                .font(.geist(11))
                .foregroundStyle(Palette.ink2)
                .lineLimit(4)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// Stacks rows from the top and leaves out each row that would not fit whole, so none shows cut in half.
private struct FitRows: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        var full = false
        for subview in subviews {
            let height = subview.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil)).height
            if !full && y + height <= bounds.maxY + 0.5 {
                subview.place(at: CGPoint(x: bounds.minX, y: y), proposal: ProposedViewSize(width: bounds.width, height: height))
                y += height + spacing
            } else {
                // Out of the widget's bounds, where it is clipped away.
                full = true
                subview.place(at: CGPoint(x: bounds.minX, y: bounds.maxY + 10_000), proposal: ProposedViewSize(width: bounds.width, height: nil))
            }
        }
    }
}
