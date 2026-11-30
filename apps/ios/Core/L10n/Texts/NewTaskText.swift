import Foundation

protocol NewTaskText {
    static var meteredConsent: String { get }
    static var effortDefault: String { get }
    static var folder: String { get }
    static var seat: String { get }
    /// The maker group of models that name no maker.
    static var otherMaker: String { get }
    static var dispatch: String { get }
    static var lock: String { get }
    static var effort: String { get }
    static var fullPath: String { get }
    static var clearPath: String { get }
    static var folderDefault: String { get }
    static var dispatchNote: String { get }
    static var notForTask: String { get }
    static var seats: String { get }
    static var off: String { get }
    static var fixedEffort: String { get }
    static var lockNote: String { get }
    static var lockLimits: String { get }
    static var lockSelected: String { get }
    static var pickBeforeLock: String { get }
    static func mainSeat(_ name: String) -> String
    static func lockTo(_ name: String) -> String
    static var title: String { get }
    static var startTask: String { get }
    static var prompt: String { get }
    static var addImages: String { get }
    static var clear: String { get }
    static var opensTask: String { get }
    static func started(_ id: Int) -> String
    static func defaultName(_ name: String) -> String
    static var computer: String { get }
    static var computerAuto: String { get }
    static var computerAutoNote: String { get }
    static var computerNote: String { get }
    static var computerHost: String { get }
    static var computerOffline: String { get }
    static var computerFull: String { get }
    static var computerPeerTooOld: String { get }
    static var computerLocalTooOld: String { get }
    /// A computer greyed out because the model picked runs only on the Mac Heya is connected to.
    static var computerModelHere: String { get }
    /// A model source greyed out because the computer picked cannot run it; the name is the Mac it runs on.
    static func modelHereOnly(_ name: String) -> String
    static func computerError(_ code: String) -> String?
    /// A model only a tool that takes handed jobs has: greyed, saying which tool.
    static func onlyIn(_ tool: String) -> String
}

enum NewTaskZh: NewTaskText {
    static let meteredConsent = "这台只能按量付费，确定吗？"
    static let effortDefault = "默认"
    static let folder = "目录"
    static let seat = "模型来源"
    static let otherMaker = "其他"
    static let dispatch = "委派"
    static let lock = "只用一家厂商"
    static let effort = "思考档位"
    static let fullPath = "Mac 上的完整路径"
    static let clearPath = "清空路径"
    static let folderDefault = "从你写的内容判断，否则放在 Heya 的任务目录"
    static let dispatchNote = "主模型可以把写代码、检查、起草交给别的模型做；这里的选择只用于这个任务。"
    static let notForTask = "这个任务不用"
    static let seats = "模型来源"
    static let off = "已停用"
    static let fixedEffort = "这个模型来源不能调整思考档位"
    static let lockNote = "打开后这一单只交给当前模型那一家的模型，不发给别家（比如不想让内容到别家）"
    static let lockLimits = "打开后也挡不住的事"
    static let lockSelected = "只用当前模型这一家"
    static let pickBeforeLock = "先选一个模型来源，才知道是哪一家"
    static func mainSeat(_ name: String) -> String { "主对话模型来源 · \(name)" }
    static func lockTo(_ name: String) -> String { "仅限 \(name)" }
    static let title = "新任务"
    static let startTask = "开始任务"
    static let prompt = "让 Heya 做什么？"
    static let addImages = "添加图片"
    static let clear = "清空"
    static let opensTask = "打开任务"
    static func started(_ id: Int) -> String { "任务 #\(id) 已开始" }
    static func defaultName(_ name: String) -> String { "默认 · \(name)" }
    static let computer = "电脑"
    static let computerAuto = "自动"
    static let computerAutoNote = "看哪台空闲就交给哪台"
    static let computerNote = "选了哪台就只在哪台做；那台开不了会直接告诉你，不换到别的电脑。"
    static let computerHost = "Heya 连着的这台"
    static let computerOffline = "离线"
    static let computerFull = "名额满了"
    static let computerPeerTooOld = "对方后台版本太旧，请更新这台电脑"
    static let computerLocalTooOld = "本机后台版本太旧，请更新本机"
    static let computerModelHere = "跑不了选的模型"
    static func modelHereOnly(_ name: String) -> String { "只能在 \(name) 跑" }
    static func onlyIn(_ tool: String) -> String { "只在 \(tool) 里能用，不能主导任务" }
    static func computerError(_ code: String) -> String? {
        switch code {
        case "unsupported-kind": return "这个模型只能在本机运行"
        case "computer-old": return "那台 Heya 版本旧，先升级"
        case "model-missing": return "没有这个模型或尚未登录"
        case "effort-unsupported": return "不支持这个强度"
        case "seat-private": return "该来源不接私密内容"
        case "lock-maker": return "模型不在锁定厂商内"
        case "cannot-lead": return "只接派出去的活，不能主导任务"
        case "paused": return "在设置里暂停了"
        case "computer": return "选的电脑不在了，重新选一下"
        case "computer-off": return "这台没开跨电脑做任务，只能选「自动」或这台"
        case "computer-offline": return "选的电脑离线了"
        case "computer-full": return "选的电脑名额满了"
        case "computer-agent": return "选的电脑上没有准备好的 Claude/Codex"
        case "computer-repo": return "选的电脑上没有这个项目"
        case "computer-dir": return "选的目录不是 ~/code 下的项目，那台电脑上不一定有"
        case "computer-key": return "这活要发版签名私钥，选的电脑上没有"
        case "computer-busy": return "选的电脑内存紧张，先换一台或等一会"
        case "computer-files": return "超过 6 MB 的文件只能在 Heya 连着的这台开任务"
        case "computer-lock": return "锁定的任务只能在 Heya 连着的这台开"
        case "machine-account": return "选的模型只能在 Heya 连着的这台用"
        default: return nil
        }
    }
}

enum NewTaskEn: NewTaskText {
    static let meteredConsent = "This computer requires metered billing. Continue?"
    static let effortDefault = "Default"
    static let folder = "Folder"
    static let seat = "Model source"
    static let otherMaker = "Other"
    static let dispatch = "Delegation"
    static let lock = "One provider only"
    static let effort = "Effort"
    static let fullPath = "Full path on the Mac"
    static let clearPath = "Clear the path"
    static let folderDefault = "From what you write, else Heya’s task folder"
    static let dispatchNote = "The lead model can hand coding, checking and drafting to other models. Picks here are for this task only."
    static let notForTask = "Not for this task"
    static let seats = "Model sources"
    static let off = "Off"
    static let fixedEffort = "Not adjustable for this model source"
    static let lockNote = "Turn on to keep this task with the current model’s provider; nothing goes to other providers (say, to keep your content from them)"
    static let lockLimits = "What this cannot stop"
    static let lockSelected = "Only the current model’s provider"
    static let pickBeforeLock = "Choose a model source first to know which provider"
    static func mainSeat(_ name: String) -> String { "Main chat’s model source · \(name)" }
    static func lockTo(_ name: String) -> String { "\(name) only" }
    static let title = "New task"
    static let startTask = "Start task"
    static let prompt = "What should Heya do?"
    static let addImages = "Add images"
    static let clear = "Clear"
    static let opensTask = "Opens the task"
    static func started(_ id: Int) -> String { "Task #\(id) started" }
    static func defaultName(_ name: String) -> String { "Default · \(name)" }
    static let computer = "Computer"
    static let computerAuto = "Auto"
    static let computerAutoNote = "Whichever is idle"
    static let computerNote = "The task runs only on the computer you pick. If it can’t, you’re told, and it doesn’t move to another."
    static let computerHost = "The one Heya is connected to"
    static let computerOffline = "Offline"
    static let computerFull = "No free slot"
    static let computerPeerTooOld = "The other backend is too old. Update that computer."
    static let computerLocalTooOld = "The local backend is too old. Update this computer."
    static let computerModelHere = "Can’t run the picked model"
    static func modelHereOnly(_ name: String) -> String { "Runs only on \(name)" }
    static func onlyIn(_ tool: String) -> String { "Only works in \(tool), cannot lead a task" }
    static func computerError(_ code: String) -> String? {
        switch code {
        case "unsupported-kind": return "This model can only run on its own computer"
        case "computer-old": return "Update Heya on that computer"
        case "model-missing": return "Model missing or not signed in"
        case "effort-unsupported": return "Effort unsupported"
        case "seat-private": return "Source cannot accept private content"
        case "lock-maker": return "Model maker is outside the lock"
        case "cannot-lead": return "Only takes handed jobs, cannot lead a task"
        case "paused": return "Paused in Settings"
        case "computer": return "That computer is gone. Pick again"
        case "computer-off": return "This computer doesn’t hand tasks to others. Pick Auto or this one"
        case "computer-offline": return "That computer is offline"
        case "computer-full": return "That computer has no free slot"
        case "computer-agent": return "That computer has no Claude or Codex ready"
        case "computer-repo": return "That computer doesn’t have this project"
        case "computer-dir": return "The folder isn’t a project under ~/code, so that computer may not have it"
        case "computer-key": return "This needs the release signing key, which that computer doesn’t have"
        case "computer-busy": return "That computer is short of memory. Pick another or wait"
        case "computer-files": return "Files over 6 MB can only start a task on the computer Heya is connected to"
        case "computer-lock": return "A locked task starts only on the computer Heya is connected to"
        case "machine-account": return "The picked model works only on the computer Heya is connected to"
        default: return nil
        }
    }
}
