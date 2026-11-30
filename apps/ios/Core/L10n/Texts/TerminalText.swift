import Foundation

protocol TerminalWords {
    static var enterKey: String { get }
    static var tabKey: String { get }
    static var escapeKey: String { get }
    static var reconnect: String { get }
    static var openTaskTerminal: String { get }
    static var confirmInterrupt: String { get }
    static var interrupt: String { get }
    static var interruptNote: String { get }
    static var closeTerminal: String { get }
    static var takeControl: String { get }
    static var controlHint: String { get }
    static var watchOnly: String { get }
    static var connecting: String { get }
    static var notConnected: String { get }
    static var controlling: String { get }
    static var watching: String { get }
    static var output: String { get }
    static var upArrow: String { get }
    static var downArrow: String { get }
    static var left: String { get }
    static var right: String { get }
    static var interruptMenu: String { get }
    static var moreKeys: String { get }
    static var fillPlaceholder: String { get }
    static var messagePlaceholder: String { get }
    static var fillIn: String { get }
    static var controlNote: String { get }
    static var hideKeyboard: String { get }
    static var keyboard: String { get }
    static func taskTitle(_ id: Int) -> String
    static func waitingChoice(_ level: String) -> String
    static func option(_ number: String) -> String
    static var mainChat: String { get }
    static var taskTerminal: String { get }
}

enum TerminalZh: TerminalWords {
    static let enterKey = "回车键"
    static let tabKey = "制表键"
    static let escapeKey = "退出键"
    static let reconnect = "重连"
    static let openTaskTerminal = "打开任务终端"
    static let confirmInterrupt = "确定要中断任务吗？"
    static let interrupt = "中断（Ctrl+C）"
    static let interruptNote = "会给终端发一次 Ctrl+C，Claude 可能停下正在做的事。"
    static let closeTerminal = "关闭终端"
    static let takeControl = "接管"
    static let controlHint = "直接输入终端；两分钟不动自动退回只看"
    static let watchOnly = "退回只看"
    static let connecting = "连接中…"
    static let notConnected = "没连上"
    static let controlling = "接管中 · 键盘直通终端"
    static let watching = "只看"
    static let output = "终端输出"
    static let upArrow = "向上箭头"
    static let downArrow = "向下箭头"
    static let left = "← 左"
    static let right = "→ 右"
    static let interruptMenu = "Ctrl+C 中断…"
    static let moreKeys = "更多按键"
    static let fillPlaceholder = "填进终端，不按回车"
    static let messagePlaceholder = "给这个任务发话"
    static let fillIn = "填入"
    static let controlNote = "键盘直接打进终端；两分钟不动自动退回只看"
    static let hideKeyboard = "收起键盘"
    static let keyboard = "键盘"
    static func taskTitle(_ id: Int) -> String { "#\(id) 终端" }
    static func waitingChoice(_ level: String) -> String { "\(level) · 在等你选" }
    static func option(_ number: String) -> String { "选项 \(number)" }
    static let mainChat = "主聊天终端"
    static let taskTerminal = "任务终端"
}

enum TerminalEn: TerminalWords {
    static let enterKey = "Enter"
    static let tabKey = "Tab"
    static let escapeKey = "Escape"
    static let reconnect = "Reconnect"
    static let openTaskTerminal = "Open the task’s terminal"
    static let confirmInterrupt = "Interrupt this task?"
    static let interrupt = "Interrupt (Ctrl+C)"
    static let interruptNote = "Sends Ctrl+C to the terminal. Claude may stop what it’s doing."
    static let closeTerminal = "Close terminal"
    static let takeControl = "Take control"
    static let controlHint = "Type straight into the terminal; returns to watching after two quiet minutes"
    static let watchOnly = "View only"
    static let connecting = "Connecting…"
    static let notConnected = "Not connected"
    static let controlling = "In control · Typing into terminal"
    static let watching = "View only"
    static let output = "Terminal output"
    static let upArrow = "Up arrow"
    static let downArrow = "Down arrow"
    static let left = "← Left"
    static let right = "→ Right"
    static let interruptMenu = "Ctrl+C interrupt…"
    static let moreKeys = "More keys"
    static let fillPlaceholder = "Type in the terminal without pressing Return"
    static let messagePlaceholder = "Message this task"
    static let fillIn = "Fill in"
    static let controlNote = "Typing goes straight to the terminal. After two minutes of inactivity, it returns to view only"
    static let hideKeyboard = "Hide keyboard"
    static let keyboard = "Keyboard"
    static func taskTitle(_ id: Int) -> String { "Terminal #\(id)" }
    static func waitingChoice(_ level: String) -> String { "\(level) · Waiting for your choice" }
    static func option(_ number: String) -> String { "Option \(number)" }
    static let mainChat = "Main chat terminal"
    static let taskTerminal = "Task terminal"
}
