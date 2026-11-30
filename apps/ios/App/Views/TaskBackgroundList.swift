import SwiftUI

/// 「● 后台在跑 2 个」 and a line each: 子代理 / 命令 / 服务, what, how long (at most 6 lines, as the Mac).
/// A tap anywhere on it folds the lines away, leaving the count; another opens them.
struct TaskBackgroundList: View {
    let task: TaskSummary
    let now: Date
    @Binding var folded: Bool

    var body: some View {
        if !task.background.isEmpty {
            let shown = task.background.count > 6 ? Array(task.background.prefix(5)) : task.background
            let nowMs = Int64(now.timeIntervalSince1970 * 1000)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: L.task.backgroundCount(task.background.count)).font(.geist(13)).foregroundStyle(Palette.ink2)
                    Image(systemName: folded ? "chevron.right" : "chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(Palette.ink3)
                }
                if !folded {
                    ForEach(Array(shown.enumerated()), id: \.offset) { _, item in
                        HStack(spacing: 8) {
                            Text(verbatim: item.kind == "agent" ? L.task.subagent : item.service == true ? L.task.service : L.task.command).font(.geist(12)).foregroundStyle(Palette.ink2)
                                .frame(minWidth: 40, alignment: .leading)
                            Text(verbatim: item.label).font(.geist(13)).foregroundStyle(Palette.ink).lineLimit(1)
                            Spacer(minLength: 6)
                            Text(verbatim: TaskBackgroundText.elapsed(nowMs - item.startedAt)).font(.geist(12)).foregroundStyle(Palette.ink2)
                        }
                        .padding(.leading, 14)
                    }
                    if task.background.count > 6 {
                        Text(verbatim: L.task.moreBackground(task.background.count - 5)).font(.geist(12)).foregroundStyle(Palette.ink2).padding(.leading, 14)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { folded.toggle() }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint(folded ? L.task.showBackground : L.task.foldBackground)
        }
    }
}
