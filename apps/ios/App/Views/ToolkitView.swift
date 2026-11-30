import SwiftUI

/// The tool family on the owner's Macs side by side: one card per tool, a line per Mac, upgrades
/// first. Only shows the daily check; upgrading is asked of heya.
struct ToolkitView: View {
    let model: ToolkitModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let message = model.message {
                    Text(verbatim: message).font(.geist(14)).foregroundStyle(Palette.danger)
                }
                if let toolkit = model.toolkit, let checked = toolkit.checkedAt {
                    header(toolkit, checked: checked)
                    ForEach(ToolkitSummary.ordered(toolkit.tools)) { tool in
                        ToolkitCard(tool: tool, machines: toolkit.machines.map(\.name))
                    }
                } else if model.message == nil {
                    Text(model.toolkit == nil ? L.toolkit.loading : L.toolkit.notChecked)
                        .font(.geist(15)).foregroundStyle(Palette.ink2).padding(.top, 8)
                }
                Text(verbatim: L.toolkit.footer)
                    .font(.geist(13)).foregroundStyle(Palette.ink2).padding(.top, 4).padding(.leading, 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
        }
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle(L.toolkit.title).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .refreshable { await model.load() }
        .task { await model.load() }
    }

    private func header(_ toolkit: Toolkit, checked: Int64) -> some View {
        let upgrades = ToolkitSummary.upgrades(toolkit)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 7) {
                Image(systemName: upgrades == 0 ? "checkmark.circle" : "arrow.up.circle")
                    .font(.geist(15)).foregroundStyle(upgrades == 0 ? Palette.ink2 : Palette.danger).accessibilityHidden(true)
                Text(verbatim: L.toolkit.upgrades(ToolkitSummary.upgrades(toolkit))).font(.geist(16, .semibold))
                    .foregroundStyle(upgrades == 0 ? Palette.inkStrong : Palette.danger)
            }
            Text(verbatim: L.toolkit.lastChecked(ToolkitPresentation.time(checked))).font(.geist(13)).foregroundStyle(Palette.ink2)
            ForEach(ToolkitPresentation.problems(toolkit), id: \.self) { line in
                Text(verbatim: line).font(.geist(13)).foregroundStyle(Palette.danger)
            }
        }
        .padding(.leading, 4)
        .accessibilityElement(children: .combine)
    }
}

/// One tool: its name, then each Mac's version.
struct ToolkitCard: View {
    let tool: ToolkitTool
    let machines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: tool.name).font(.geistMono(15, .semibold)).foregroundStyle(Palette.inkStrong)
                .accessibilityAddTraits(.isHeader)
            ForEach(machines, id: \.self) { machine in
                row(machine, tool.cells[machine])
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
    }

    private func row(_ machine: String, _ cell: ToolkitCell?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 8) { name(machine); Spacer(minLength: 8); value(cell) }
                VStack(alignment: .leading, spacing: 2) { name(machine); value(cell) }
            }
            if let detail = cell?.detail {
                Text(verbatim: detail).font(.geist(12.5)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func name(_ machine: String) -> some View {
        Text(verbatim: machine).font(.geist(14)).foregroundStyle(Palette.ink2)
    }

    @ViewBuilder private func value(_ cell: ToolkitCell?) -> some View {
        if let cell {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if cell.isBehind {
                    Image(systemName: "arrow.up.circle").font(.geist(13)).foregroundStyle(Palette.danger).accessibilityHidden(true)
                }
                Text(verbatim: ToolkitPresentation.version(cell)).font(.geistMono(14))
                    .foregroundStyle(cell.isBehind ? Palette.danger : Palette.ink)
                if let label = ToolkitPresentation.label(cell) { ToolkitTag(text: label) }
                if let fork = ToolkitPresentation.fork(cell) { ToolkitTag(text: fork, warn: true) }
            }
        } else {
            Text(verbatim: "—").font(.geistMono(14)).foregroundStyle(Palette.ink2).accessibilityLabel(L.toolkit.notInstalled)
        }
    }
}

/// A small outlined word next to a version: "Pinned fork", "Manual", "fork 3 behind".
struct ToolkitTag: View {
    let text: String
    var warn = false

    var body: some View {
        Text(verbatim: text).font(.geist(12, .medium)).foregroundStyle(warn ? Palette.danger : Palette.ink2)
            .lineLimit(1).fixedSize()
            .padding(.horizontal, 7).padding(.vertical, 2)
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(warn ? Palette.danger : Palette.line2, lineWidth: 1))
    }
}

/// Render status codes at display time; server notes remain content.
enum ToolkitPresentation {
    static func version(_ cell: ToolkitCell) -> String {
        let have = cell.version ?? "?"
        return cell.isBehind ? "\(have) → \(cell.latest ?? L.toolkit.newer)" : have
    }
    static func label(_ cell: ToolkitCell) -> String? {
        switch cell.state {
        case "pinned": return L.toolkit.pinned
        case "manual": return L.toolkit.manual
        case "failed": return L.toolkit.failed
        case "current", "behind": return nil
        default: return L.toolkit.unknown
        }
    }
    static func fork(_ cell: ToolkitCell) -> String? {
        guard let fork = cell.fork, fork.state == "behind" else { return nil }
        return L.toolkit.forkBehind(fork.behind)
    }
    static func problems(_ toolkit: Toolkit) -> [String] {
        toolkit.machines.compactMap { machine in
            guard let code = machine.error else { return nil }
            return L.toolkit.problem(machine.name, code: code, tried: machine.triedAt.map { time($0) },
                                     checked: machine.checkedAt.map { time($0) })
        }
    }
    static func time(_ millis: Int64) -> String {
        return ClockFormat.stamp(Date(timeIntervalSince1970: Double(millis) / 1000), L.toolkit.dateFormat)
    }
}
