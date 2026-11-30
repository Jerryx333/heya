import Foundation

protocol ConnectionText {
    static var terminalDisconnected: String { get }
    static var noTaskTerminal: String { get }
    static var controlIdle: String { get }
    static var controlReplaced: String { get }
    static var terminalReplaced: String { get }
    static var taskTerminalEnded: String { get }
    static var keysFailed: String { get }
    static var terminalChanged: String { get }
    static var sendFailed: String { get }
}

enum ConnectionZh: ConnectionText {
    static let terminalDisconnected = "终端连接断开了"
    static let noTaskTerminal = "这个任务现在没有在跑的终端"
    static let controlIdle = "两分钟没操作，已退回只看"
    static let controlReplaced = "别的设备接管了这个终端"
    static let terminalReplaced = "终端在别处打开了"
    static let taskTerminalEnded = "任务的终端已经结束"
    static let keysFailed = "有按键没发出去，已停下；看一眼终端再继续"
    static let terminalChanged = "终端连接已经换了，稍等它重连"
    static let sendFailed = "没发出去"
}

enum ConnectionEn: ConnectionText {
    static let terminalDisconnected = "The terminal disconnected"
    static let noTaskTerminal = "This task has no running terminal"
    static let controlIdle = "No input for two minutes. Switched back to view only"
    static let controlReplaced = "Another device took control of this terminal"
    static let terminalReplaced = "The terminal was opened elsewhere"
    static let taskTerminalEnded = "The task’s terminal has ended"
    static let keysFailed = "Some keystrokes weren’t sent. Input stopped; check the terminal before continuing"
    static let terminalChanged = "The terminal connection changed. Wait for it to reconnect"
    static let sendFailed = "Couldn’t send"
}
