import Foundation

protocol ToolkitText {
    static var noPage: String { get }
    static var dateFormat: String { get }
    static func upgrades(_ n: Int) -> String
    static func forkBehind(_ n: Int?) -> String
    static func problem(_ name: String, code: String, tried: String?, checked: String?) -> String
    static var newer: String { get }
    static var pinned: String { get }
    static var manual: String { get }
    static var failed: String { get }
    static var unknown: String { get }
    static var loading: String { get }
    static var notChecked: String { get }
    static var footer: String { get }
    static var title: String { get }
    static func lastChecked(_ p0: String) -> String
    static var notInstalled: String { get }
}

enum ToolkitZh: ToolkitText {
    static let noPage = "Mac 上的 Heya 还没有工具箱页，更新一下。"
    static let dateFormat = "M月d日 HH:mm"
    static func upgrades(_ n: Int) -> String { n == 0 ? "都已是最新版" : "有 \(n) 项可升级" }
    static func forkBehind(_ n: Int?) -> String { n.map { "fork 落后 \($0) 次提交" } ?? "fork 落后了" }
    static func problem(_ name: String, code: String, tried: String?, checked: String?) -> String { "\(name)\(code == "unreachable" ? "没回应" : code == "no-use" ? "没有 use 命令" : "没查成")\(tried.map { "（\($0)）" } ?? "")；\(checked.map { "显示 \($0) 的结果" } ?? "还没查过")" }
    static let newer = "更新版"
    static let pinned = "固定 fork"
    static let manual = "手动"
    static let failed = "失败"
    static let unknown = "未知"
    static let loading = "读取中…"
    static let notChecked = "还没检查"
    static let footer = "每天 9:00 检查。不自动升级，想升级就跟 Heya 说。"
    static let title = "工具箱"
    static func lastChecked(_ p0: String) -> String { "上次检查 \(p0)" }
    static let notInstalled = "未安装"
}

enum ToolkitEn: ToolkitText {
    static let noPage = "Heya on your Mac doesn’t have Toolkit yet. Update it."
    static let dateFormat = "MMM d, HH:mm"
    static func upgrades(_ n: Int) -> String { n == 0 ? "All up to date" : "\(n) upgrade\(n == 1 ? "" : "s") available" }
    static func forkBehind(_ n: Int?) -> String { n.map { "fork \($0) behind" } ?? "fork behind" }
    static func problem(_ name: String, code: String, tried: String?, checked: String?) -> String { "\(name) \(code == "unreachable" ? "didn't answer" : code == "no-use" ? "has no use command" : "couldn't be checked")\(tried.map { " at \($0)" } ?? ""); \(checked.map { "showing \($0)" } ?? "never checked")" }
    static let newer = "newer"
    static let pinned = "Pinned fork"
    static let manual = "Manual"
    static let failed = "Failed"
    static let unknown = "Unknown"
    static let loading = "Loading…"
    static let notChecked = "Not checked yet"
    static let footer = "Checked daily at 9:00. Nothing is upgraded automatically — ask Heya to upgrade."
    static let title = "Toolkit"
    static func lastChecked(_ p0: String) -> String { "Last checked \(p0)" }
    static let notInstalled = "Not installed"
}
