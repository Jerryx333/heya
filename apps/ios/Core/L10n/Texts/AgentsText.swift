// Agent page wording follows apps/desktop/locales.
protocol AgentsText {
    static var main: String { get }
    static var change: String { get }
    static var check: String { get }
    static var research: String { get }
    static var division: String { get }
    static var divisionNote: String { get }
    static var mainNote: String { get }
    static var changeNote: String { get }
    static var checkNote: String { get }
    static var researchNote: String { get }
    static var selfChoice: String { get }
    static var selfNote: String { get }
    static var oldBackend: String { get }
    static var dispatchRules: String { get }
    static var conflict: String { get }
    static var readFailed: String { get }
    static var saveFailed: String { get }
    static var empty: String { get }
    static var addBackup: String { get }
    static var up: String { get }
    static var down: String { get }
    static var on: String { get }
    static var installed: String { get }
    static var notInstalled: String { get }
    static var signedIn: String { get }
    static var signedOut: String { get }
    static func toolToggle(_ name: String) -> String
    static func accountToggle(_ name: String) -> String
    static func modelToggle(_ name: String) -> String
    static func backups(_ count: Int) -> String
    static func statusShort(_ count: Int, _ state: String) -> String
    static func status(_ count: Int, _ state: String, _ installed: String, _ signedIn: String) -> String
    static func defaultModel(_ model: String) -> String
    static func choose(_ lane: String) -> String
    static func backupAction(_ lane: String, _ number: Int) -> String
}

enum AgentsZh: AgentsText {
    static var main: String { "主 Agent" }
    static var change: String { "改东西" }
    static var check: String { "做完把关" }
    static var research: String { "查资料" }
    static var division: String { "分工" }
    static var divisionNote: String { "你只管说要做什么。主 Agent 听懂以后，自己做或者交给别的 Agent，做完再找人把关。" }
    static var mainNote: String { "跟你对话、听懂意思、安排活、盯进度。没有特别交代的活都归它。" }
    static var changeNote: String { "改文件、跑命令、装软件这类要动手的活" }
    static var checkNote: String { "换一家再看一遍，只看不改" }
    static var researchNote: String { "查资料，只看不改" }
    static var selfChoice: String { "主 Agent 自己做" }
    static var selfNote: String { "自己做时不用备用；选择后会清空这项备用。" }
    static var oldBackend: String { "后台版本太旧，先更新 Heya 后台" }
    static var dispatchRules: String { "派单规则" }
    static var conflict: String { "别处刚改过，已刷新，请再改一次" }
    static var readFailed: String { "没能读取 Agent，请重试" }
    static var saveFailed: String { "没能保存分工，请重试" }
    static var empty: String { "还没有 Agent，先在下面添加来源。" }
    static var addBackup: String { "添加备用" }
    static var up: String { "上移" }
    static var down: String { "下移" }
    static var on: String { "已启用" }
    static var installed: String { "已装" }
    static var notInstalled: String { "未安装" }
    static var signedIn: String { "已登录" }
    static var signedOut: String { "未登录" }
    static func toolToggle(_ name: String) -> String { "开关 \(name)" }
    static func accountToggle(_ name: String) -> String { "开关 \(name)" }
    static func modelToggle(_ name: String) -> String { "开关 \(name)" }
    static func backups(_ count: Int) -> String { "备用 \(count) 个" }
    static func statusShort(_ count: Int, _ state: String) -> String { "\(count) 个账号 · \(state)" }
    static func status(_ count: Int, _ state: String, _ installed: String, _ signedIn: String) -> String { "\(statusShort(count, state)) · 安装：\(installed) · 登录：\(signedIn)" }
    static func defaultModel(_ model: String) -> String { "\(model) · 默认模型" }
    static func choose(_ lane: String) -> String { "更换\(lane)首选" }
    static func backupAction(_ lane: String, _ number: Int) -> String { "\(lane)备用 \(number)" }
}

enum AgentsEn: AgentsText {
    static var main: String { "Main agent" }
    static var change: String { "Make changes" }
    static var check: String { "Check the work" }
    static var research: String { "Look things up" }
    static var division: String { "Who does what" }
    static var divisionNote: String { "Say what you need. Your main agent works on it or hands it to another agent, then asks for a check." }
    static var mainNote: String { "Talks with you, understands what you need, assigns work and follows progress. Handles anything you have not assigned elsewhere." }
    static var changeNote: String { "Edits files, runs commands and installs software." }
    static var checkNote: String { "Another provider checks the work without making changes." }
    static var researchNote: String { "Looks things up without making changes." }
    static var selfChoice: String { "Main agent does it" }
    static var selfNote: String { "Doing it itself uses no backups; choosing this clears this lane’s backups." }
    static var oldBackend: String { "This backend is too old. Update the Heya backend first." }
    static var dispatchRules: String { "Dispatch rules" }
    static var conflict: String { "Changed elsewhere. Refreshed; please try again." }
    static var readFailed: String { "Could not load agents. Please retry." }
    static var saveFailed: String { "Could not save assignments. Please retry." }
    static var empty: String { "No agents yet. Add a source below." }
    static var addBackup: String { "Add backup" }
    static var up: String { "Move up" }
    static var down: String { "Move down" }
    static var on: String { "Enabled" }
    static var installed: String { "Installed" }
    static var notInstalled: String { "Not installed" }
    static var signedIn: String { "Signed in" }
    static var signedOut: String { "Signed out" }
    static func toolToggle(_ name: String) -> String { "Toggle \(name)" }
    static func accountToggle(_ name: String) -> String { "Toggle \(name)" }
    static func modelToggle(_ name: String) -> String { "Toggle \(name)" }
    static func backups(_ count: Int) -> String { "Backups: \(count) \(count == 1 ? "agent" : "agents")" }
    static func statusShort(_ count: Int, _ state: String) -> String { "\(count) \(count == 1 ? "account" : "accounts") · \(state)" }
    static func status(_ count: Int, _ state: String, _ installed: String, _ signedIn: String) -> String { "\(statusShort(count, state)) · Installation: \(installed) · Sign-in: \(signedIn)" }
    static func defaultModel(_ model: String) -> String { "\(model) · Default model" }
    static func choose(_ lane: String) -> String { "Change preferred agent for \(lane)" }
    static func backupAction(_ lane: String, _ number: Int) -> String { "\(lane) backup \(number)" }
}
