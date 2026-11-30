import Foundation

protocol TeamText {
    static var saving: String { get }
    static var ruleHelp: String { get }
    static var rulePlaceholder: String { get }
    static var oneLineRule: String { get }
    static var generateDraft: String { get }
    static var kindPlaceholder: String { get }
    static var kindName: String { get }
    static var roles: String { get }
    static var writeKind: String { get }
    static var moveUp: String { get }
    static func moveBackupUp(_ p0: Int) -> String
    static var addBackup: String { get }
    static var backupOrder: String { get }
    static func blockedModel(_ p0: String) -> String
    static var saveHelp: String { get }
    static var confirmSave: String { get }
    static var confirmRule: String { get }
    static var statusFailed: String { get }
    static var allowHandoff: String { get }
    static var offDuration: String { get }
    static var handoffTitle: String { get }
    static var handoffOff: String { get }
    static var pausedNoWork: String { get }
    static func ruleCount(_ n: Int) -> String
    static var crossVendor: String { get }
    static var crossVendorNote: String { get }
    static var guardrails: String { get }
    static var guardrailsFooter: String { get }
    static var noRules: String { get }
    static var deleteRule: String { get }
    static func removeRulePrompt(_ p0: String) -> String
    static var addRule: String { get }
    static var myRules: String { get }
    static var viewAll: String { get }
    static var unusualTitle: String { get }
    static var unusualFooter: String { get }
    static var handoffPrompt: String { get }
    static var recentRoles: String { get }
    static var loading: String { get }
    static func editRule(_ p0: String) -> String
    static func removeBackup(_ p0: String) -> String
    static func unavailableModel(_ p0: String) -> String
    static var draftFailed: String { get }
    static var loadFailed: String { get }
    static var changed: String { get }
    static var saveFailed: String { get }
    static var none: String { get }
    static func modelLabel(_ label: String, paused: Bool) -> String
    static func order(_ labels: [String]) -> String
}

enum TeamZh: TeamText {
    static let saving = "正在保存…"
    static let ruleHelp = "用一句话说你想怎么分，例如「调研先用免费的」。"
    static let rulePlaceholder = "写下你的要求"
    static let oneLineRule = "一句话规则"
    static let generateDraft = "生成草稿"
    static let kindPlaceholder = "这类活叫什么"
    static let kindName = "种类名"
    static let roles = "分工"
    static let writeKind = "做这类活"
    static let moveUp = "上移"
    static func moveBackupUp(_ p0: Int) -> String { "备选上移 \(p0)" }
    static let addBackup = "添加备选 Agent"
    static let backupOrder = "选择先用谁，不行再谁"
    static func blockedModel(_ p0: String) -> String { "「\(p0)」接不了这类活，先移除它" }
    static let saveHelp = "确认后才保存；同一类活已有规则时，会更新那条。"
    static let confirmSave = "确认保存"
    static let confirmRule = "确认分工规则"
    static let statusFailed = "没读到派单状态，下拉重试"
    static let allowHandoff = "允许 Agent 把活转给别的 Agent"
    static let offDuration = "关闭多久"
    static let handoffTitle = "Agent 之间转活"
    static let handoffOff = "Agent 不会自己转；你点名的照样转。"
    static let pausedNoWork = "已暂停的 Agent 不会接活。"
    static func ruleCount(_ n: Int) -> String { n == 0 ? "还没有规则" : "\(n) 条规则" }
    static let crossVendor = "写的代码换一家公司的 Agent 检查"
    static let crossVendorNote = "比如 GPT 写的交给 Claude 查。同一家换个账号不算换。"
    static let guardrails = "底线"
    static let guardrailsFooter = "勾上就一定照做，找不到合适的 Agent 时宁可不派。"
    static let noRules = "还没有规则，用一句话告诉 Heya 怎么分。"
    static let deleteRule = "删除规则"
    static func removeRulePrompt(_ p0: String) -> String { "删除「\(p0)」？" }
    static let addRule = "＋ 用一句话加规则"
    static let myRules = "我的规则"
    static let viewAll = "查看全部"
    static let unusualTitle = "最近分得不一样的单"
    static let unusualFooter = "按默认分工分的不列在这里。"
    static let handoffPrompt = "转活关多久？"
    static let recentRoles = "最近分工"
    static let loading = "正在读取…"
    static func editRule(_ p0: String) -> String { "改 \(p0)" }
    static func removeBackup(_ p0: String) -> String { "移除备选 \(p0)" }
    static func unavailableModel(_ p0: String) -> String { "\(p0)（接不了这类活）" }
    static let draftFailed = "没能写出规则，请换个说法再试"
    static let loadFailed = "没读到设置，请重试。"
    static let changed = "这条刚被改过"
    static let saveFailed = "没能保存，请重试。"
    static let none = "不用"
    static func modelLabel(_ label: String, paused: Bool) -> String { "\(label)\(paused ? " · 已暂停" : "")" }
    static func order(_ labels: [String]) -> String { "先用 \(labels.joined(separator: "，不行再用 "))" }
}

enum TeamEn: TeamText {
    static let saving = "Saving…"
    static let ruleHelp = "Describe how you want work assigned, for example, “Use free agents for research first”."
    static let rulePlaceholder = "Describe what you want"
    static let oneLineRule = "Rule in one sentence"
    static let generateDraft = "Generate draft"
    static let kindPlaceholder = "Name this kind of work"
    static let kindName = "Work type"
    static let roles = "Roles"
    static let writeKind = "Do this work"
    static let moveUp = "Move up"
    static func moveBackupUp(_ p0: Int) -> String { "Move backup \(p0) up" }
    static let addBackup = "Add a backup agent"
    static let backupOrder = "Choose who goes first, then who to try next"
    static func blockedModel(_ p0: String) -> String { "“\(p0)” can’t take this kind of work. Remove it first" }
    static let saveHelp = "Saved only after confirmation. If a rule for this kind of work exists, it will be updated."
    static let confirmSave = "Save rule"
    static let confirmRule = "Confirm role rule"
    static let statusFailed = "Couldn’t load handoff status. Pull to try again"
    static let allowHandoff = "Allow agents to hand off work to other agents"
    static let offDuration = "Turn off for"
    static let handoffTitle = "Agent handoffs"
    static let handoffOff = "Agents won’t hand off automatically. Handoffs you request still work."
    static let pausedNoWork = "Paused agents won’t take work."
    static func ruleCount(_ n: Int) -> String { n == 0 ? "No rules yet" : "\(n) \(n == 1 ? "rule" : "rules")" }
    static let crossVendor = "Have another company’s agent review code"
    static let crossVendorNote = "For example, have Claude review code written by GPT. A different account at the same company doesn’t count."
    static let guardrails = "Ground rules"
    static let guardrailsFooter = "Always follow these rules. Leave work unassigned if no suitable agent is available."
    static let noRules = "No rules yet. Tell Heya how to assign work in one sentence."
    static let deleteRule = "Delete rule"
    static func removeRulePrompt(_ p0: String) -> String { "Delete “\(p0)”?" }
    static let addRule = "＋ Add a rule in one sentence"
    static let myRules = "My rules"
    static let viewAll = "View all"
    static let unusualTitle = "Recent exceptions"
    static let unusualFooter = "Work assigned using default roles isn’t listed here."
    static let handoffPrompt = "How long should handoffs be off?"
    static let recentRoles = "Recent assignments"
    static let loading = "Loading…"
    static func editRule(_ p0: String) -> String { "Edit \(p0)" }
    static func removeBackup(_ p0: String) -> String { "Remove backup \(p0)" }
    static func unavailableModel(_ p0: String) -> String { "\(p0) (unavailable for this work)" }
    static let draftFailed = "Couldn’t draft a rule. Try rephrasing your request"
    static let loadFailed = "Couldn’t load settings. Try again."
    static let changed = "This was just changed"
    static let saveFailed = "Couldn’t save. Try again."
    static let none = "None"
    static func modelLabel(_ label: String, paused: Bool) -> String { "\(label)\(paused ? " · Paused" : "")" }
    static func order(_ labels: [String]) -> String { "Try \(labels.joined(separator: ", then "))" }
}
