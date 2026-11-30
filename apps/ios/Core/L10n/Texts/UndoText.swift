import Foundation

protocol UndoText {
    static func reason(_ code: String?) -> String
    static func wakeups(_ count: Int) -> String
    static var step: String { get }
    static var stepHint: String { get }
    static var turn: String { get }
    static var turnHint: String { get }
    static var title: String { get }
    static var unavailable: String { get }
    static var warning: String { get }
}
enum UndoZh: UndoText {
    static func reason(_ code: String?) -> String {
        switch code {
        case "task-missing": return "任务不存在。"
        case "task-inactive": return "任务已停止或关闭，暂不能撤销。"
        case "remote-unreachable": return "联系不上执行这项任务的电脑。"
        case "session-missing": return "找不到这项任务的会话。"
        case "not-claude": return "只有 Claude 任务支持撤销。"
        case "session-changing": return "会话正在切换，请稍后再试。"
        case "session-id-missing": return "会话尚未就绪，请稍后再试。"
        case "running-queued": return "有消息排队或正在送达，请稍后再撤销。"
        case "no-owner-message": return "没有可撤销的老板原话。"
        case "owner-prompt-missing": return "老板原话尚未定位到会话记录。"
        case "owner-hidden": return "最近一条老板原话已经撤销。"
        case "transcript-missing": return "会话记录缺失或无法读取。"
        case "merged-requests": return "多条消息合并送达，暂不能单独撤销。"
        case "owner-not-in-transcript": return "会话记录中找不到老板原话。"
        case "no-assistant-step": return "AI 还没有可撤销的回复。"
        case "step-time-missing": return "最后一步缺少时间记录，无法确定撤销范围。"
        case "undo-checking": return "正在向执行电脑查询撤销状态。"
        case "undo-timeout": return "查询执行电脑超时，请稍后再试。"
        case "undo-unavailable": return "执行电脑暂不支持撤销，请检查连接和版本。"
        case "draft-present": return "请先发出或清空草稿和附件。"
        case "busy": return "正在处理，请稍后再撤销。"
        default: return unavailable
        }
    }
    static func wakeups(_ count: Int) -> String { "还会撤掉这之后 \(count) 次自动叫醒的处理。" }

    static let step = "撤销上一步"
    static let stepHint = "只撤 AI 最后一步，原话回到输入框"
    static let turn = "撤销上一轮"
    static let turnHint = "撤掉这一轮，原话回到输入框"
    static let title = "撤销"
    static let unavailable = "暂时无法撤销，请刷新后再试。"
    static let warning = "被撤范围调用过以下工具。推送、发消息等外部效果及文件改动无法撤回，仍要撤销对话吗？"
}
enum UndoEn: UndoText {
    static func reason(_ code: String?) -> String {
        switch code {
        case "task-missing": return "This task no longer exists."
        case "task-inactive": return "This task is stopped or closed."
        case "remote-unreachable": return "The computer running this task cannot be reached."
        case "session-missing": return "The task conversation is missing."
        case "not-claude": return "Undo is available for Claude tasks only."
        case "session-changing": return "The conversation is switching. Try again shortly."
        case "session-id-missing": return "The conversation is not ready yet."
        case "running-queued": return "A message is queued or being delivered. Try again shortly."
        case "no-owner-message": return "There is no owner message to undo."
        case "owner-prompt-missing": return "The owner message has not been located in the conversation."
        case "owner-hidden": return "The latest owner message has already been undone."
        case "transcript-missing": return "The conversation record is missing or unreadable."
        case "merged-requests": return "Messages were delivered together and cannot be undone separately."
        case "owner-not-in-transcript": return "The owner message is missing from the conversation record."
        case "no-assistant-step": return "There is no AI response to undo yet."
        case "step-time-missing": return "The last step has no timestamp to determine the undo range."
        case "undo-checking": return "Checking undo availability with the execution computer."
        case "undo-timeout": return "The execution computer timed out. Try again shortly."
        case "undo-unavailable": return "Undo is unavailable on the execution computer. Check its connection and version."
        case "draft-present": return "Send or clear your draft and attachments first."
        case "busy": return "An operation is in progress. Try again shortly."
        default: return unavailable
        }
    }
    static func wakeups(_ count: Int) -> String { "This also undoes processing from \(count) automatic wakeups after that." }

    static let step = "Undo last step"
    static let stepHint = "Withdraw the AI's last step; your words return to the box"
    static let turn = "Undo last turn"
    static let turnHint = "Undo this turn and restore your words to the input"
    static let title = "Undo"
    static let unavailable = "Undo is unavailable. Refresh and try again."
    static let warning = "The part being undone called the tools below. External effects such as pushes and sent messages, and file changes, cannot be undone. Undo the conversation?"
}
