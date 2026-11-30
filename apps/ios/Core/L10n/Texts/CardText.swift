import Foundation

/// Words for card in the chat and home models.
protocol CardWords {
    static var reject: String { get }
    static var approve: String { get }
    static var otherAnswer: String { get }
    static var changes: String { get }
    static var revise: String { get }
    static var go: String { get }
    static var unsupportedQuestion: String { get }
    static var submit: String { get }
    static var sendAnswer: String { get }
    static var expanded: String { get }
    static var collapsed: String { get }
    static var collapseToLine: String { get }
    static var expandFull: String { get }
    static func command(_ command: String) -> String
    static var heyaApproval: String { get }
    static func taskTitle(_ p1: String, _ p2: String) -> String
    static func taskApproval(_ p1: String) -> String
    static var heyaPlan: String { get }
    static func taskQuestion(_ p1: String) -> String
    static var heyaQuestion: String { get }
    static func heyaQuestionHeader(_ p1: String) -> String
    static var endedNote: String { get }
    static var missed: String { get }
    static var allowCommand: String { get }
    static var allowEdit: String { get }
    static var allowRead: String { get }
    static var allowWeb: String { get }
    static var allowStep: String { get }
    static func allowTool(_ p1: String) -> String
    static var approved: String { get }
    static var rejected: String { get }
    static var answered: String { get }
    static var approvalExpired: String { get }
    static var questionExpired: String { get }
    static var approvalVoided: String { get }
    static var voided: String { get }
    static var gone: String { get }
    static var handled: String { get }
    static func argument(_ p1: String, _ p2: String) -> String
    static func moreArguments(_ p1: String) -> String
}

enum CardZh: CardWords {
    static let reject = "拒绝"
    static let approve = "批准"
    static let otherAnswer = "其他回答…"
    static let changes = "要改哪里…"
    static let revise = "修改"
    static let go = "开始"
    static let unsupportedQuestion = "这种提问 App 还不支持，请在 Discord 里回答"
    static let submit = "提交"
    static let sendAnswer = "发送回答"
    static let expanded = "已展开"
    static let collapsed = "已收起"
    static let collapseToLine = "收起成一行"
    static let expandFull = "展开全文"
    static func command(_ command: String) -> String { "命令：\(command)" }
    static let heyaApproval = "Heya 请你批准"
    static func taskTitle(_ p1: String, _ p2: String) -> String { "任务 #\(p1) · \(p2)" }
    static func taskApproval(_ p1: String) -> String { "任务 #\(p1) 请你批准" }
    static let heyaPlan = "Heya 请你确认计划"
    static func taskQuestion(_ p1: String) -> String { "任务 #\(p1) 问你" }
    static let heyaQuestion = "Heya 问你"
    static func heyaQuestionHeader(_ p1: String) -> String { "Heya 问你 · \(p1)" }
    static let endedNote = "这轮已经结束，现在回答会作为新消息发给 Heya"
    static let missed = "没回答"
    static let allowCommand = "允许执行这条命令？"
    static let allowEdit = "允许修改这个文件？"
    static let allowRead = "允许读取这个文件？"
    static let allowWeb = "允许打开这个网页？"
    static let allowStep = "允许这一步？"
    static func allowTool(_ p1: String) -> String { "允许使用 \(p1)？" }
    static let approved = "已批准"
    static let rejected = "已拒绝"
    static let answered = "已回答"
    static let approvalExpired = "过期没批，这条命令没有执行"
    static let questionExpired = "过期了，没有回答"
    static let approvalVoided = "没回答，这条命令没有执行"
    static let voided = "已作废"
    static let gone = "这件事已经不在了"
    static let handled = "已处理"
    static func argument(_ p1: String, _ p2: String) -> String { "\(p1)：\(p2)" }
    static func moreArguments(_ p1: String) -> String { "…另有 \(p1) 项" }
}

enum CardEn: CardWords {
    static let reject = "Reject"
    static let approve = "Approve"
    static let otherAnswer = "Other answer…"
    static let changes = "What to change…"
    static let revise = "Revise"
    static let go = "Go"
    static let unsupportedQuestion = "This question isn’t supported in the app yet. Answer it in Discord"
    static let submit = "Submit"
    static let sendAnswer = "Send answer"
    static let expanded = "Expanded"
    static let collapsed = "Collapsed"
    static let collapseToLine = "Collapse to one line"
    static let expandFull = "Show full text"
    static func command(_ command: String) -> String { "Command: \(command)" }
    static let heyaApproval = "Heya asks for approval"
    static func taskTitle(_ p1: String, _ p2: String) -> String { "Task #\(p1) · \(p2)" }
    static func taskApproval(_ p1: String) -> String { "Task #\(p1) asks for approval" }
    static let heyaPlan = "Heya asks you to confirm the plan"
    static func taskQuestion(_ p1: String) -> String { "Task #\(p1) has a question" }
    static let heyaQuestion = "Heya asks"
    static func heyaQuestionHeader(_ p1: String) -> String { "Heya asks · \(p1)" }
    static let endedNote = "This turn has ended. Your answer will be sent to Heya as a new message"
    static let missed = "Not answered"
    static let allowCommand = "Allow this command?"
    static let allowEdit = "Allow changes to this file?"
    static let allowRead = "Allow reading this file?"
    static let allowWeb = "Allow opening this webpage?"
    static let allowStep = "Allow this step?"
    static func allowTool(_ p1: String) -> String { "Allow \(p1)?" }
    static let approved = "Approved"
    static let rejected = "Denied"
    static let answered = "Answered"
    static let approvalExpired = "Expired without approval. The command did not run"
    static let questionExpired = "Expired without an answer"
    static let approvalVoided = "Not answered. The command did not run"
    static let voided = "Voided"
    static let gone = "This item is no longer available"
    static let handled = "Handled"
    static func argument(_ p1: String, _ p2: String) -> String { "\(p1): \(p2)" }
    static func moreArguments(_ p1: String) -> String { p1 == "1" ? "…\(p1) more item" : "…\(p1) more items" }
}
