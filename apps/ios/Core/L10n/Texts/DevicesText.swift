import Foundation

protocol DevicesText {
    static var accountTitle: String { get }
    static var unconfigured: String { get }
    static var loading: String { get }
    static var empty: String { get }
    static var manage: String { get }
    static var myDevices: String { get }
    static var currentHost: String { get }
    static var switchOnMac: String { get }
    static var hostSwitching: String { get }
    static var hostFooter: String { get }
    static var connectionStatus: String { get }
    static var connected: String { get }
    static var disconnected: String { get }
    static var connectionDetails: String { get }
    static var title: String { get }
    static func hostSummary(_ p0: String) -> String
}

enum DevicesZh: DevicesText {
    static let accountTitle = "Heya 账号"
    static let unconfigured = "此版本未配置 Heya 账号服务"
    static let loading = "正在读取设备…"
    static let empty = "还没有设备"
    static let manage = "管理设备"
    static let myDevices = "我的设备"
    static let currentHost = "当前主机"
    static let switchOnMac = "在 Mac 上切换"
    static let hostSwitching = "主机切换"
    static let hostFooter = "任务在主机上跑，主机需要手动切换。"
    static let connectionStatus = "连接状态"
    static let connected = "已连接"
    static let disconnected = "未连接"
    static let connectionDetails = "连接细节"
    static let title = "设备"
    static func hostSummary(_ p0: String) -> String { "主机：\(p0)" }
}

enum DevicesEn: DevicesText {
    static let accountTitle = "Heya account"
    static let unconfigured = "Heya account services aren’t configured in this version"
    static let loading = "Loading devices…"
    static let empty = "No devices yet"
    static let manage = "Manage devices"
    static let myDevices = "My devices"
    static let currentHost = "Current host"
    static let switchOnMac = "Switch on Mac"
    static let hostSwitching = "Switch hosts"
    static let hostFooter = "Tasks run on the host. Switch hosts manually."
    static let connectionStatus = "Connection status"
    static let connected = "Connected"
    static let disconnected = "Not connected"
    static let connectionDetails = "Connection details"
    static let title = "Devices"
    static func hostSummary(_ p0: String) -> String { "Host: \(p0)" }
}
