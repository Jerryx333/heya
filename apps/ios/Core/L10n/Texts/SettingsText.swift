import Foundation

/// The settings pages' words.
protocol SettingsText {
    static func restartNote(running: Bool) -> String
    static var agents: String { get }
    static var devices: String { get }
    static var memory: String { get }
    static var mainTerminal: String { get }
    static var theme: String { get }
    static var places: String { get }
    static var alerts: String { get }
    static var alertVibrate: String { get }
    static var alertSound: String { get }
    static var alertsFooter: String { get }
    static var restart: String { get }
    static var sent: String { get }
    static var mainChat: String { get }
    static var version: String { get }
    static var title: String { get }
    static var restartPrompt: String { get }
    static var disconnected: String { get }
    static var appearance: String { get }
    static var appearanceFooter: String { get }
    static var warm: String { get }
    static var indigo: String { get }
    static var mist: String { get }
    static var slate: String { get }
    static var mono: String { get }
    static var orchestra: String { get }
    static var purplegold: String { get }
    static var pumpkin: String { get }
    static var potion: String { get }
    static var bloodmoon: String { get }
    static var abyss: String { get }
    static var christmas: String { get }
    static var darkOnlyFooter: String { get }
    static var light: String { get }
    static var dark: String { get }
    static var askAI: String { get }
    static var unused: String { get }
    static var none: String { get }
    static var recentWrite: String { get }
    static var recentReview: String { get }
    static var recentDraft: String { get }
    static func sources(_ n: Int, paused: Int) -> String
    static func modelUses(_ cost: String, uses: String) -> String
    static func ruleUses(_ order: String, count n: Int) -> String
    static func recentLane(_ name: String, verb: String) -> String
    static func recentReason(_ verb: String, reason: String) -> String
    static func recentReasons(_ line: String, reasons: [String]) -> String
    /// The row and the title of the language page.
    static var language: String { get }
    /// The choice that follows the phone's language.
    static var languageSystem: String { get }
    /// Under the choices: what following the phone means, and what does not change.
    static var languageFooter: String { get }
}

enum SettingsZh: SettingsText {
    static func restartNote(running: Bool) -> String { running ? "记下正在做的事，换个干净的会话接着聊。忙完这一轮再换。" : "记下正在做的事，换个干净的会话接着聊。" }
    static let agents = "Agent"
    static let devices = "设备"
    static let memory = "记忆"
    static let mainTerminal = "主聊天终端"
    static let theme = "主题"
    static let places = "地点"
    static let alerts = "新消息提醒"
    static let alertVibrate = "震动"
    static let alertSound = "声音"
    static let alertsFooter = "开着任务页时，来了新回复或做完一轮就提醒。手机静音时不响。"
    static let restart = "重新开始"
    static let sent = "已发送"
    static let mainChat = "主聊天"
    static let version = "版本"
    static let title = "设置"
    static let restartPrompt = "重新开始？"
    static let disconnected = "未连接"
    static let appearance = "外观"
    static let appearanceFooter = "跟随系统会随 iPhone 切换深浅色。"
    static let warm = "暖色"
    static let indigo = "靛蓝"
    static let mist = "雾色"
    static let slate = "岩灰"
    static let mono = "黑白"
    static let orchestra = "夜紫"
    static let purplegold = "紫金"
    static let pumpkin = "南瓜灯"
    static let potion = "魔药"
    static let bloodmoon = "血月"
    static let abyss = "深海"
    static let christmas = "圣诞"
    static let darkOnlyFooter = "后六套配色始终是深色；换回前五套就按下面的外观设置。"
    static let light = "浅色"
    static let dark = "深色"
    static let askAI = "这些都可以在任务里直接跟 Agent 说，比如「检查换一家 Agent」「帮我加个模型」，它会替你改好。"
    static let unused = "还没用在规则里"
    static let none = "不用"
    static let recentWrite = "做"
    static let recentReview = "检查"
    static let recentDraft = "起草"
    static func sources(_ n: Int, paused: Int) -> String { "\(n) 个来源\(paused > 0 ? " · \(paused) 个已暂停" : "")" }
    static func modelUses(_ cost: String, uses: String) -> String { "\(cost) · 用在：\(uses)" }
    static func ruleUses(_ order: String, count n: Int) -> String { "\(order) · 用过 \(n) 次" }
    static func recentLane(_ name: String, verb: String) -> String { "\(name) \(verb)" }
    static func recentReason(_ verb: String, reason: String) -> String { "\(verb)：\(reason)" }
    static func recentReasons(_ line: String, reasons: [String]) -> String { "\(line)（\(reasons.joined(separator: "；"))）" }
    static let language = "语言"
    static let languageSystem = "跟随系统"
    static let languageFooter = "跟随系统会用 iPhone 的语言。Agent 的回复、任务标题和你写的内容不会被翻译。"
}

enum SettingsEn: SettingsText {
    static func restartNote(running: Bool) -> String { running ? "Save what you’re working on and continue in a fresh session after this turn finishes." : "Save what you’re working on and continue in a fresh session." }
    static let agents = "Agents"
    static let devices = "Devices"
    static let memory = "Memory"
    static let mainTerminal = "Main chat terminal"
    static let theme = "Theme"
    static let places = "Places"
    static let alerts = "New message alerts"
    static let alertVibrate = "Vibrate"
    static let alertSound = "Sound"
    static let alertsFooter = "While a task is open, alerts you when a new reply comes in or a turn ends. No sound when your phone is silenced."
    static let restart = "Start over"
    static let sent = "Sent"
    static let mainChat = "Main chat"
    static let version = "Version"
    static let title = "Settings"
    static let restartPrompt = "Start over?"
    static let disconnected = "Not connected"
    static let appearance = "Appearance"
    static let appearanceFooter = "System switches between light and dark with your iPhone."
    static let warm = "Warm"
    static let indigo = "Indigo"
    static let mist = "Mist"
    static let slate = "Slate"
    static let mono = "Mono"
    static let orchestra = "Night Violet"
    static let purplegold = "Purple Gold"
    static let pumpkin = "Pumpkin"
    static let potion = "Potion"
    static let bloodmoon = "Blood Moon"
    static let abyss = "Abyss"
    static let christmas = "Christmas"
    static let darkOnlyFooter = "The last six themes are always dark; the first five follow Appearance below."
    static let light = "Light"
    static let dark = "Dark"
    static let askAI = "You can ask an agent to change any of these in a task. Try “Use a different agent for reviews” or “Add a model for me.”"
    static let unused = "Not used in any rules yet"
    static let none = "None"
    static let recentWrite = "Coding"
    static let recentReview = "Review"
    static let recentDraft = "Drafting"
    static func sources(_ n: Int, paused: Int) -> String { "\(n) \(n == 1 ? "source" : "sources")\(paused > 0 ? " · \(paused) paused" : "")" }
    static func modelUses(_ cost: String, uses: String) -> String { "\(cost) · Used in: \(uses)" }
    static func ruleUses(_ order: String, count n: Int) -> String { "\(order) · Used \(n) \(n == 1 ? "time" : "times")" }
    static func recentLane(_ name: String, verb: String) -> String { "\(name) \(verb)" }
    static func recentReason(_ verb: String, reason: String) -> String { "\(verb): \(reason)" }
    static func recentReasons(_ line: String, reasons: [String]) -> String { "\(line) (\(reasons.joined(separator: "; ")))" }
    static let language = "Language"
    static let languageSystem = "System"
    static let languageFooter = "System follows your iPhone’s language. Agent replies, task titles and what you write are never translated."
}
