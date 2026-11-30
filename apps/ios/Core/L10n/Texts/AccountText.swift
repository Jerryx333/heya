import Foundation

protocol AccountText {
    static func recentTask(_ title: String, id: Int) -> String
    static func recentDispatch(_ state: String) -> String
    static var rename: String { get }
    static var sourceName: String { get }
    static var cannotDelete: String { get }
    static var gotIt: String { get }
    static var deleteSourceTitle: String { get }
    static var deleteNote: String { get }
    static var savedPending: String { get }
    static var addAPI: String { get }
    static var subscriptionLogin: String { get }
    static var addSource: String { get }
    static var localCLITitle: String { get }
    static var noModels: String { get }
    static var onlyModel: String { get }
    static var effort: String { get }
    static var modelAndEffort: String { get }
    static var chooseModel: String { get }
    static var saving: String { get }
    static var ultra: String { get }
    static var agent: String { get }
    static var address: String { get }
    static var addressPlaceholder: String { get }
    static var key: String { get }
    static var apiKey: String { get }
    static var smallModel: String { get }
    static var optional: String { get }
    static var requiredModel: String { get }
    static var label: String { get }
    static var labelPlaceholder: String { get }
    static var optionalLabel: String { get }
    static var keyFooter: String { get }
    static var adding: String { get }
    static var source: String { get }
    static var loadingSaving: String { get }
    static var sourceSettings: String { get }
    static var freeOnly: String { get }
    static var sourcePaused: String { get }
    static var usedFor: String { get }
    static func renameSource(_ p0: String) -> String
    static func deleteSource(_ p0: String) -> String
    static func addCLI(_ p0: String) -> String
    static func localCLI(_ p0: String) -> String
    static var versionUnverified: String { get }
    static func terminalLogin(_ p0: String) -> String
    static var claudeSubscription: String { get }
    static var chatGPTSubscription: String { get }
    static var proxy: String { get }
    static var unverified: String { get }
    static var claudeDescription: String { get }
    static var chatGPTUnknown: String { get }
    static var chatGPTSignedIn: String { get }
    static var chatGPTSignedOut: String { get }
    static var added: String { get }
    static var loginUnknown: String { get }
    static var signedIn: String { get }
    static var loginRequired: String { get }
    static var loadFailed: String { get }
    static var inUse: String { get }
    static var busy: String { get }
    static var addOnMac: String { get }
    static var loginOnMac: String { get }
    static var cliMissing: String { get }
    static var versionUnknown: String { get }
    static var tooOld: String { get }
    static var saveFailed: String { get }
    static var savedLoadFailed: String { get }
    static var addFailed: String { get }
    static func apiDescription(_ agent: String, host: String) -> String
    static func versionMissing(_ version: String) -> String
    static func versionOld(_ version: String) -> String
}

enum AccountZh: AccountText {
    static func recentTask(_ title: String, id: Int) -> String { "\(title)（#\(id)）" }
    static func recentDispatch(_ state: String) -> String { "交来的活 · \(state)" }
    static let rename = "改名"
    static let sourceName = "来源名字"
    static let cannotDelete = "不能删除来源"
    static let gotIt = "知道了"
    static let deleteSourceTitle = "删除来源"
    static let deleteNote = "会删除 Heya 为这个来源保存的登录信息或密钥文件。"
    static let savedPending = "来源已保存，等当前工作结束后生效。"
    static let addAPI = "填 API 密钥添加中转站"
    static let subscriptionLogin = "ChatGPT / Claude 订阅：在 Mac 上登录"
    static let addSource = "添加来源"
    static let localCLITitle = "本机 CLI"
    static let noModels = "尚未配置可用模型"
    static let onlyModel = "当前接入仅支持此模型"
    static let effort = "思考强度"
    static let modelAndEffort = "模型和思考强度"
    static let chooseModel = "选择模型"
    static let saving = "正在保存…"
    static let ultra = "极高"
    static let agent = "给谁用"
    static let address = "地址"
    static let addressPlaceholder = "中转服务的 API 地址，https://…"
    static let key = "密钥"
    static let apiKey = "API 密钥"
    static let smallModel = "模型"
    static let optional = "可不填"
    static let requiredModel = "请填写模型名"
    static let label = "叫法"
    static let labelPlaceholder = "可不填，例如检查用的 Kimi"
    static let optionalLabel = "可选叫法"
    static let keyFooter = "密钥保存在这台 Mac 仅你能读的文件里。"
    static let adding = "正在添加…"
    static let source = "来源"
    static let loadingSaving = "正在读取或保存…"
    static let sourceSettings = "来源设置"
    static let freeOnly = "只用免费"
    static let sourcePaused = "来源已暂停，先恢复来源"
    static let usedFor = "用在"
    static func renameSource(_ p0: String) -> String { "改名 \(p0)" }
    static func deleteSource(_ p0: String) -> String { "删除 \(p0)" }
    static func addCLI(_ p0: String) -> String { "加入 \(p0)" }
    static func localCLI(_ p0: String) -> String { "这台 Mac 的 CLI · \(p0)" }
    static let versionUnverified = "版本未核实"
    static func terminalLogin(_ p0: String) -> String { "登录、登出在终端里用 \(p0)" }
    static let claudeSubscription = "Claude 订阅"
    static let chatGPTSubscription = "ChatGPT 订阅"
    static let proxy = "中转站"
    static let unverified = "未核实"
    static let claudeDescription = "Claude 订阅 · 这台 Mac 的 Claude Code 登录"
    static let chatGPTUnknown = "ChatGPT 订阅 · 登录状态未核实"
    static let chatGPTSignedIn = "ChatGPT 订阅 · 已登录"
    static let chatGPTSignedOut = "ChatGPT 订阅 · 未登录"
    static let added = "已加入"
    static let loginUnknown = "登录状态未核实：先在终端里检查"
    static let signedIn = "已登录"
    static let loginRequired = "没登录：先在终端里登录"
    static let loadFailed = "没读到设置，请重试。"
    static let inUse = "还有 Agent 在用这个来源，不能删除。"
    static let busy = "来源正在使用，请稍后重试。"
    static let addOnMac = "在 Mac 上添加"
    static let loginOnMac = "在 Mac 上登录"
    static let cliMissing = "这台 Mac 上没找到 CLI"
    static let versionUnknown = "查不到 CLI 版本，先在终端里检查或升级"
    static let tooOld = "版本太低，请先在 Mac 上升级。"
    static let saveFailed = "没能保存，请重试。"
    static let savedLoadFailed = "来源已保存，没读到设置，请重试。"
    static let addFailed = "没能添加，请检查地址和填写内容，重新输入密钥后重试。"
    static func apiDescription(_ agent: String, host: String) -> String { "API · 用于 \(agent) · \(host)" }
    static func versionMissing(_ version: String) -> String { "查不到版本（要 \(version) 以上）" }
    static func versionOld(_ version: String) -> String { "版本太低（要 \(version) 以上）" }
}

enum AccountEn: AccountText {
    static func recentTask(_ title: String, id: Int) -> String { "\(title) (#\(id))" }
    static func recentDispatch(_ state: String) -> String { "Handed-off work · \(state)" }
    static let rename = "Rename"
    static let sourceName = "Source name"
    static let cannotDelete = "Can’t delete source"
    static let gotIt = "Got it"
    static let deleteSourceTitle = "Delete source"
    static let deleteNote = "This deletes the sign-in details or key file Heya saved for this source."
    static let savedPending = "Source saved. It will take effect when the current work finishes."
    static let addAPI = "Add a relay with an API key"
    static let subscriptionLogin = "ChatGPT / Claude subscriptions: sign in on your Mac"
    static let addSource = "Add source"
    static let localCLITitle = "Local CLI"
    static let noModels = "No models configured"
    static let onlyModel = "This connection only supports this model"
    static let effort = "Thinking effort"
    static let modelAndEffort = "Model and thinking effort"
    static let chooseModel = "Choose model"
    static let saving = "Saving…"
    static let ultra = "Ultra"
    static let agent = "Use with"
    static let address = "Address"
    static let addressPlaceholder = "Relay service API address, https://…"
    static let key = "Key"
    static let apiKey = "API key"
    static let smallModel = "Model"
    static let optional = "Optional"
    static let requiredModel = "Enter a model name"
    static let label = "Name"
    static let labelPlaceholder = "Optional, e.g. Kimi for review"
    static let optionalLabel = "Optional name"
    static let keyFooter = "The key is saved on this Mac in a file only you can read."
    static let adding = "Adding…"
    static let source = "Source"
    static let loadingSaving = "Loading or saving…"
    static let sourceSettings = "Source settings"
    static let freeOnly = "Free only"
    static let sourcePaused = "This source is paused. Resume it first."
    static let usedFor = "Used for"
    static func renameSource(_ p0: String) -> String { "Rename \(p0)" }
    static func deleteSource(_ p0: String) -> String { "Delete \(p0)" }
    static func addCLI(_ p0: String) -> String { "Add \(p0)" }
    static func localCLI(_ p0: String) -> String { "CLI on this Mac · \(p0)" }
    static let versionUnverified = "Version unverified"
    static func terminalLogin(_ p0: String) -> String { "Sign in and out in Terminal using \(p0)" }
    static let claudeSubscription = "Claude subscription"
    static let chatGPTSubscription = "ChatGPT subscription"
    static let proxy = "Relay"
    static let unverified = "Unverified"
    static let claudeDescription = "Claude subscription · Claude Code signed in on this Mac"
    static let chatGPTUnknown = "ChatGPT subscription · Sign-in status unverified"
    static let chatGPTSignedIn = "ChatGPT subscription · Signed in"
    static let chatGPTSignedOut = "ChatGPT subscription · Signed out"
    static let added = "Added"
    static let loginUnknown = "Sign-in status unverified: check in Terminal first"
    static let signedIn = "Signed in"
    static let loginRequired = "Signed out: sign in using Terminal first"
    static let loadFailed = "Couldn’t load settings. Try again."
    static let inUse = "This source is still used by an agent and can’t be deleted."
    static let busy = "This source is in use. Try again later."
    static let addOnMac = "Add on Mac"
    static let loginOnMac = "Sign in on Mac"
    static let cliMissing = "The CLI wasn’t found on this Mac"
    static let versionUnknown = "Can’t determine the CLI version. Check or update it in Terminal first"
    static let tooOld = "This version is too old. Update it on your Mac first."
    static let saveFailed = "Couldn’t save. Try again."
    static let savedLoadFailed = "Source saved, but settings couldn’t be loaded. Try again."
    static let addFailed = "Couldn’t add this source. Check the address and details, then reenter the key and try again."
    static func apiDescription(_ agent: String, host: String) -> String { "API · For \(agent) · \(host)" }
    static func versionMissing(_ version: String) -> String { "Version unknown (requires \(version) or later)" }
    static func versionOld(_ version: String) -> String { "Version too old (requires \(version) or later)" }
}
