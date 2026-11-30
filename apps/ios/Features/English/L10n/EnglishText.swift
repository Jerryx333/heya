import Foundation

/// Words owned by English; only the language selection comes from Core.
enum ET {
    static var t: any EnglishText.Type { LanguageStore.shared.effective == .en ? EnglishEn.self : EnglishZh.self }
}

protocol EnglishText {
    static var storeMore: String { get }
    static var storeTitle: String { get }
    static var storeEmpty: String { get }
    static var storeChoose: String { get }
    static var storeDownload: String { get }
    static var storeUpdate: String { get }
    static var storeRemove: String { get }
    static var storeConfirm: String { get }
    static var storeCancel: String { get }
    static var storeBusy: String { get }
    static var storeFailed: String { get }
    static var storeUnavailable: String { get }
    static var storeNone: String { get }
    static func storeInfo(_ lessons: Int, _ sentences: Int, _ bytes: Int64) -> String

    static var duang: String { get }
    static var close: String { get }
    static var retry: String { get }
    static var ok: String { get }
    static var confirm: String { get }
    static var read: String { get }
    static var previousQuestion: String { get }
    static var nextQuestion: String { get }
    static var leaveRound: String { get }
    static var practiceSettings: String { get }
    static var toggleAnswer: String { get }
    static var hideAnswer: String { get }
    static var showAnswer: String { get }
    static var reading: String { get }
    static var queued: String { get }
    static var splitting: String { get }
    static var preparing: String { get }
    static var aiUnavailable: String { get }
    static var aiBadOutput: String { get }
    static var tooLong: String { get }
    static var invalid: String { get }
    static var buildFailed: String { get }
    static var oneInput: String { get }
    static var packsUnavailable: String { get }
    static var progressUnavailable: String { get }
    static var pasteEnglish: String { get }
    static var sceneHint: String { get }
    static var sceneExample: String { get }
    static var writeScene: String { get }
    static var submitting: String { get }
    static var generate: String { get }
    static var buildUnsupported: String { get }
    static var newCourse: String { get }
    static var noOneOnline: String { get }
    static var invalidName: String { get }
    static var nameSaveFailed: String { get }
    static var circleUnavailable: String { get }
    static var companions: String { get }
    static var hiddenStatus: String { get }
    static var noPeers: String { get }
    static var online: String { get }
    static var offline: String { get }
    static var practicing: String { get }
    static var chooseName: String { get }
    static var myName: String { get }
    static var circlePrivacy: String { get }
    static var hideMe: String { get }
    static var notifyPractice: String { get }
    static var emptyPractice: String { get }
    static var outdated: String { get }
    static var tryAgain: String { get }
    static var entryDescription: String { get }
    static var freePractice: String { get }
    static var customMode: String { get }
    static var customDescription: String { get }
    static var ownCourses: String { get }
    static var roundSize: String { get }
    static var wholeLesson: String { get }
    static var customSizeHelp: String { get }
    static var lessonDone: String { get }
    static var stageWord: String { get }
    static var stagePhrase: String { get }
    static var stageSentence: String { get }
    static func lessonInfo(_ n: Int, _ percent: Int, _ studied: Int) -> String
    static func packProgress(_ title: String, _ percent: Int, _ studied: Int) -> String
    static var restart: String { get }
    static var startPractice: String { get }
    static var sentenceSource: String { get }
    static var roundComplete: String { get }
    static var firstTry: String { get }
    static var timeTaken: String { get }
    static var streak: String { get }
    static var anotherRound: String { get }
    static var backToStart: String { get }
    static var backHome: String { get }
    static var autoRead: String { get }
    static var speechRate: String { get }
    static var hints: String { get }
    static var answerHint: String { get }
    static var alwaysShow: String { get }
    static var hideAfterTyping: String { get }
    static var showIpa: String { get }
    static var showMeaning: String { get }
    static var feel: String { get }
    static var keySound: String { get }
    static var correctSound: String { get }
    static var wrongSound: String { get }
    static var combo: String { get }
    static var keyEffect: String { get }
    static var keyEffectNames: [String] { get }
    static var confetti: String { get }
    static var shake: String { get }
    static var typingCat: String { get }
    static var hardwareKeyboard: String { get }
    static var wordMode: String { get }
    static var mixedMode: String { get }
    static var sentenceMode: String { get }
    static var wordDescription: String { get }
    static var mixedDescription: String { get }
    static var sentenceDescription: String { get }
    static var firstHalf: String { get }
    static var secondHalf: String { get }
    static var voiceUnavailable: String { get }
    static var off: String { get }
    static var click: String { get }
    static var typewriter: String { get }
    static var bubble: String { get }
    static var tick: String { get }
    static var blueABS: String { get }
    static var bluePBT: String { get }
    static var blackABS: String { get }
    static var blackPBT: String { get }
    static var brownABS: String { get }
    static var brownPBT: String { get }
    static var redABS: String { get }
    static var redPBT: String { get }
    static var blueFull: String { get }
    static var blackFull: String { get }
    static var brownFull: String { get }
    static var creamFull: String { get }
    static var nkCream: String { get }
    static var holyPandas: String { get }
    static var toprePurple: String { get }
    static var crystalPurple: String { get }
    static var oreo: String { get }
    static var turquoise: String { get }
    static var buzzer: String { get }
    static var letters: String { get }
    static var digits: String { get }
    static var apostrophe: String { get }
    static var deleteKey: String { get }
    static var featureDetail: String { get }
    static var badResponse: String { get }
    static var serviceDown: String { get }
    static var serviceTimeout: String { get }
    static var notSetup: String { get }
    static var unreachable: String { get }
    static var unknownError: String { get }
    static func filling(_ done: Int, _ total: Int) -> String
    static func buildDone(_ title: String) -> String
    static func sentenceCount(_ n: Int) -> String
    static func peerStats(_ today: Int, _ streak: Int) -> String
    /// An away companion's row: how long since their page was last open, in minutes.
    static func seenAgo(minutes: Int) -> String
    /// An idle/locked companion's row: the word away plus when they were last seen.
    static func awaySeen(_ ago: String) -> String
    static func entryStats(_ typed: Int, _ minutes: Int, _ streak: Int) -> String
    static func roundDescription(_ n: Int) -> String
    static func resume() -> String
    static func packCount(_ title: String, _ n: Int) -> String
    static func sourceLabel(_ title: String) -> String
    static func days(_ n: Int) -> String
    static func resultStats(_ sentences: Int, _ screens: Int, _ first: Int) -> String
    static func seconds(_ n: Int) -> String
    static func readTimes(_ n: Int) -> String
    static func sentenceProgress(_ index: Int, _ count: Int) -> String
    static func sentenceAccessibility(_ index: Int, _ count: Int) -> String
    static func stepProgress(_ index: Int, _ count: Int) -> String
    static func stepAccessibility(_ sentence: Int, _ sentences: Int, _ step: Int, _ steps: Int, _ kind: String) -> String
    static var boxWord: String { get }
    static var boxPhrase: String { get }
    static var boxSentence: String { get }
    static var boxFirstHalf: String { get }
    static var boxSecondHalf: String { get }
    static var splitHelp: String { get }
    static var splitHelpOK: String { get }
    static func answerWords(_ n: Int) -> String
    static func wordWrong(_ index: Int, _ typed: String, _ answer: String?) -> String
    static func wordRight(_ index: Int, _ shown: String) -> String
    static func wordLetters(_ index: Int, _ n: Int) -> String
    static func stepTag(_ word: Bool, _ position: Int, _ count: Int) -> String
    static func comboAccessibility(_ count: Int, _ label: String) -> String
    static func macError(_ code: String) -> String
    static func notSaved(_ reason: String) -> String
    static func onlineSummary(_ names: [String]) -> String
    static func comboLevel(_ count: Int) -> String
}

enum EnglishZh: EnglishText {
    static var storeMore: String { "更多课程…" }
    static var storeTitle: String { "课程商店" }
    static var storeEmpty: String { "还没有课程，先挑一门开始练吧。" }
    static var storeChoose: String { "去挑一门课" }
    static var storeDownload: String { "下载" }
    static var storeUpdate: String { "更新" }
    static var storeRemove: String { "删除" }
    static var storeConfirm: String { "删除这门课？进度会保留，重新下载能接着练。" }
    static var storeCancel: String { "取消" }
    static var storeBusy: String { "正在处理…" }
    static var storeFailed: String { "没能完成，请重试。" }
    static var storeUnavailable: String { "暂时读不到最新课程，请重试。" }
    static var storeNone: String { "暂时没有可下载的课程。" }
    static func storeInfo(_ lessons: Int, _ sentences: Int, _ bytes: Int64) -> String { String(format: "%d 课 · %d 句 · %.1f MB", lessons, sentences, Double(bytes) / 1_000_000) }

    static let duang = "Duang"
    static let close = "关闭"
    static let retry = "重试"
    static let ok = "好"
    static let confirm = "确定"
    static let read = "朗读"
    static let previousQuestion = "上一题"
    static let nextQuestion = "下一题"
    static let leaveRound = "退出这组"
    static let practiceSettings = "练习设置"
    static let toggleAnswer = "藏起或显示答案"
    static let hideAnswer = "藏起答案"
    static let showAnswer = "显示答案"
    static let reading = "在读"
    static let queued = "正在排队…"
    static let splitting = "正在拆句…"
    static let preparing = "正在准备…"
    static let aiUnavailable = "连不上你配的 AI，看看设置里的 AI 能不能用"
    static let aiBadOutput = "AI 这次没按格式回，点重试再来一次"
    static let tooLong = "太长了，先贴一段 4000 字以内的"
    static let invalid = "内容不对，换一段再试"
    static let buildFailed = "暂时连不上，点重试再试一次"
    static let oneInput = "贴英文和写场景只用一个"
    static let packsUnavailable = "课程列表暂时连不上，稍后再试"
    static let progressUnavailable = "课程进度暂时连不上，稍后再试"
    static let pasteEnglish = "贴一段英文"
    static let sceneHint = "或者写个场景，比如：出差点咖啡"
    static let sceneExample = "出差点咖啡"
    static let writeScene = "写个场景"
    static let submitting = "正在提交"
    static let generate = "开始生成"
    static let buildUnsupported = "这台 Mac 暂不支持新建课程"
    static let newCourse = "新建课程"
    static let noOneOnline = "现在没人在线"
    static let invalidName = "名字请填 1 到 20 个字，不要换行"
    static let nameSaveFailed = "没保存成功，请再试一次"
    static let circleUnavailable = "同伴暂时连不上"
    static let companions = "一起练"
    static let hiddenStatus = "你现在对别人隐身"
    static let noPeers = "还没有其他人"
    static let online = "在线"
    static let offline = "离线"
    static let practicing = "正在练"
    static let chooseName = "起个名字，让一起练的人认出你"
    static let myName = "我的名字"
    static let circlePrivacy = "邀请码用户能看到你的练习数字和在线状态，课程内容不会给别人看"
    static let hideMe = "不让别人看到我"
    static let notifyPractice = "别人开始练时提醒我"
    static let emptyPractice = "还没有课程，请先添加一课。"
    static let outdated = "Mac 上的 English 比这个 Heya 新，先更新 Heya。"
    static let tryAgain = "再试一次"
    static let entryDescription = "看中文，按课练英语"
    static let freePractice = "自由练"
    static let customMode = "自定义"
    static let customDescription = "选择单词、短语、整句，至少一样"
    static let ownCourses = "自己做的"
    static let roundSize = "一组几句"
    static let wholeLesson = "整课"
    static let customSizeHelp = "填 1 到本课句数"
    static let lessonDone = "这课学完一次"
    static let stageWord = "单词"
    static let stagePhrase = "短语"
    static let stageSentence = "整句"
    static func lessonInfo(_ n: Int, _ percent: Int, _ studied: Int) -> String { "第\(n)课 · \(percent)% · 已学\(studied)次" }
    static func packProgress(_ title: String, _ percent: Int, _ studied: Int) -> String { "\(title) · \(percent)% · 已学\(studied)次" }
    static let restart = "重新开始"
    static let startPractice = "开始练习"
    static let sentenceSource = "课程"
    static let roundComplete = "这组完成"
    static let firstTry = "一次打对"
    static let timeTaken = "用时"
    static let streak = "连续"
    static let anotherRound = "再来一组"
    static let backToStart = "回到开始"
    static let backHome = "回到首页"
    static let autoRead = "每题自动朗读"
    static let speechRate = "语速"
    static let hints = "提示"
    static let answerHint = "答案提示"
    static let alwaysShow = "一直显示"
    static let hideAfterTyping = "打字后藏起"
    static let showIpa = "显示音标"
    static let showMeaning = "单词下显示中文"
    static let feel = "手感"
    static let keySound = "按键音"
    static let correctSound = "答对音效"
    static let wrongSound = "打错音效"
    static let combo = "连击"
    static let keyEffect = "按键特效"
    static let keyEffectNames = ["冲击波粒子", "经典 POWER MODE", "小彩纸", "小烟花", "关"]
    static let confetti = "彩纸"
    static let shake = "打错轻晃"
    static let typingCat = "打字小猫"
    static let hardwareKeyboard = "实体键盘"
    static let wordMode = "初级"
    static let mixedMode = "中级"
    static let sentenceMode = "高级"
    static let wordDescription = "先打词，再打短语，最后整句"
    static let mixedDescription = "短语和整句混着练"
    static let sentenceDescription = "只打整句"
    static let firstHalf = "整句 前半"
    static let secondHalf = "整句 后半"
    static let voiceUnavailable = "Mac 上的朗读暂时拿不到"
    static let off = "关"
    static let click = "咔嗒"
    static let typewriter = "打字机"
    static let bubble = "气泡"
    static let tick = "轻点"
    static let blueABS = "Cherry 青轴 (ABS)"
    static let bluePBT = "Cherry 青轴 (PBT)"
    static let blackABS = "Cherry 黑轴 (ABS)"
    static let blackPBT = "Cherry 黑轴 (PBT)"
    static let brownABS = "Cherry 茶轴 (ABS)"
    static let brownPBT = "Cherry 茶轴 (PBT)"
    static let redABS = "Cherry 红轴 (ABS)"
    static let redPBT = "Cherry 红轴 (PBT)"
    static let blueFull = "Cherry 青轴 (完整版)"
    static let blackFull = "Cherry 黑轴 (完整版)"
    static let brownFull = "Cherry 茶轴 (完整版)"
    static let creamFull = "奶油轴 (完整版)"
    static let nkCream = "NK 奶油轴"
    static let holyPandas = "圣熊猫轴"
    static let toprePurple = "Topre 静电容紫轴 (PBT)"
    static let crystalPurple = "EG 水晶紫轴"
    static let oreo = "EG 奥利奥轴"
    static let turquoise = "蒂芙尼轴 (绿松石)"
    static let buzzer = "蜂鸣"
    static let letters = "字母"
    static let digits = "数字"
    static let apostrophe = "撇号"
    static let deleteKey = "删除"
    static let featureDetail = "来玩啊"
    static let badResponse = "Mac 返回的内容格式不对，Heya 读不了。"
    static let serviceDown = "Mac 上的服务没在运行。"
    static let serviceTimeout = "Mac 上的服务迟迟没有回应。"
    static let notSetup = "Mac 上的 Heya 还没配置这个功能。"
    static let unreachable = "连不上 Mac。"
    static let unknownError = "出了点问题。"
    static func filling(_ done: Int, _ total: Int) -> String { "正在补材料 \(done)/\(total)" }
    static func buildDone(_ title: String) -> String { "做好了：\(title)" }
    static func sentenceCount(_ n: Int) -> String { "句数：\(n)" }
    static func peerStats(_ today: Int, _ streak: Int) -> String { "今天 \(today) 句 · 连续 \(streak) 天" }
    static func seenAgo(minutes m: Int) -> String {
        m < 1 ? "刚刚在线" : m < 60 ? "\(m) 分钟前在线" : m < 1440 ? "\(m / 60) 小时前在线" : "\(m / 1440) 天前在线"
    }
    static func awaySeen(_ ago: String) -> String { "离开 · \(ago)" }
    static func entryStats(_ typed: Int, _ minutes: Int, _ streak: Int) -> String { "今天 \(typed) 句 · \(minutes) 分钟\(streak > 0 ? " · 连续 \(streak) 天" : "")" }
    static func roundDescription(_ n: Int) -> String { "一组 \(n) 句，按本课顺序练。" }
    static func resume() -> String { "接着练" }
    static func packCount(_ title: String, _ n: Int) -> String { "\(title) · \(n) 句" }
    static func sourceLabel(_ title: String) -> String { "课程/课：\(title)" }
    static func days(_ n: Int) -> String { "\(n) 天" }
    static func resultStats(_ sentences: Int, _ screens: Int, _ first: Int) -> String { "\(sentences) 句 · \(screens) 步里 \(first) 步一次打对" }
    static func seconds(_ n: Int) -> String { "\(n) 秒" }
    static func readTimes(_ n: Int) -> String { "每次读 \(n) 遍" }
    static func sentenceProgress(_ index: Int, _ count: Int) -> String { "第 \(index)/\(count) 句" }
    static func sentenceAccessibility(_ index: Int, _ count: Int) -> String { "第 \(index) 句，共 \(count) 句" }
    static func stepProgress(_ index: Int, _ count: Int) -> String { "这句第 \(index)/\(count) 步" }
    static func stepAccessibility(_ sentence: Int, _ sentences: Int, _ step: Int, _ steps: Int, _ kind: String) -> String {
        "第 \(sentence) 句，共 \(sentences) 句；这句第 \(step) 步，共 \(steps) 步，现在打\(kind)"
    }
    static let boxWord = "单词"
    static let boxPhrase = "短语"
    static let boxSentence = "整句"
    static let boxFirstHalf = "前半句"
    static let boxSecondHalf = "后半句"
    static let splitHelp = "每句拆成几步来练：先打句里的单词，再打短语，最后打整句。顶上「这句第几步」是现在练到哪一步。"
    static let splitHelpOK = "知道了"
    static func answerWords(_ n: Int) -> String { "你的答案，\(n) 个单词" }
    static func wordWrong(_ index: Int, _ typed: String, _ answer: String?) -> String { "第 \(index) 个词，\(typed)，错了\(answer.map { "，应为 \($0)" } ?? "")" }
    static func wordRight(_ index: Int, _ shown: String) -> String { "第 \(index) 个词，\(shown)" }
    static func wordLetters(_ index: Int, _ n: Int) -> String { "第 \(index) 个词，\(n) 个字母" }
    static func stepTag(_ word: Bool, _ position: Int, _ count: Int) -> String { "\(word ? "单词" : "短语") \(position)/\(count)" }
    static func comboAccessibility(_ count: Int, _ label: String) -> String { "连对 \(count) 次，\(label)" }
    static func macError(_ code: String) -> String { "Mac 返回：\(code)。" }
    static func notSaved(_ reason: String) -> String { "没存到 Mac：\(reason)" }
    static func onlineSummary(_ names: [String]) -> String {
        guard !names.isEmpty else { return noOneOnline }
        let joined = names.joined(separator: "、")
        let line = joined.count > 20 ? String(joined.prefix(16)) + "…等 \(names.count) 人" : joined
        return "\(names.count) 人在线：\(line)"
    }
    static func comboLevel(_ count: Int) -> String {
        switch count {
        // 连击词照 example.invalid 保持英文，中文界面也不译
        case ..<5: return "GREAT"
        case ..<10: return "AMAZING"
        case ..<20: return "UNSTOPPABLE"
        case ..<35: return "PERFECT"
        default: return "LEGENDARY"
       }
    }
}

enum EnglishEn: EnglishText {
    static var storeMore: String { "More courses…" }
    static var storeTitle: String { "Course store" }
    static var storeEmpty: String { "Choose a course to start practicing." }
    static var storeChoose: String { "Choose a course" }
    static var storeDownload: String { "Download" }
    static var storeUpdate: String { "Update" }
    static var storeRemove: String { "Delete" }
    static var storeConfirm: String { "Delete this course? Your progress is kept, so you can resume after downloading it again." }
    static var storeCancel: String { "Cancel" }
    static var storeBusy: String { "Working…" }
    static var storeFailed: String { "Couldn’t finish. Please try again." }
    static var storeUnavailable: String { "Couldn’t load the latest courses. Please try again." }
    static var storeNone: String { "No courses available yet." }
    static func storeInfo(_ lessons: Int, _ sentences: Int, _ bytes: Int64) -> String { String(format: "%d lessons · %d sentences · %.1f MB", lessons, sentences, Double(bytes) / 1_000_000) }

    static let duang = "Duang"
    static let close = "Close"
    static let retry = "Retry"
    static let ok = "OK"
    static let confirm = "OK"
    static let read = "Read aloud"
    static let previousQuestion = "Previous question"
    static let nextQuestion = "Next question"
    static let leaveRound = "Leave this round"
    static let practiceSettings = "Practice settings"
    static let toggleAnswer = "Hide or show answer"
    static let hideAnswer = "Hide answer"
    static let showAnswer = "Show answer"
    static let reading = "Reading"
    static let queued = "Queued…"
    static let splitting = "Splitting sentences…"
    static let preparing = "Preparing…"
    static let aiUnavailable = "Can’t reach your AI. Check your AI settings."
    static let aiBadOutput = "The AI’s response wasn’t in the right format. Try again."
    static let tooLong = "That’s too long. Paste up to 4,000 characters."
    static let invalid = "This content couldn’t be used. Try something else."
    static let buildFailed = "Can’t connect right now. Try again."
    static let oneInput = "Paste English text or describe a scenario, but not both."
    static let packsUnavailable = "Can’t load courses right now. Try again later."
    static let progressUnavailable = "Can’t load course progress right now. Try again later."
    static let pasteEnglish = "Paste English text"
    static let sceneHint = "Or describe a scenario, like ordering coffee on a business trip."
    static let sceneExample = "Ordering coffee on a business trip"
    static let writeScene = "Describe a scenario"
    static let submitting = "Submitting"
    static let generate = "Generate"
    static let buildUnsupported = "This Mac doesn’t support creating courses yet."
    static let newCourse = "New course"
    static let noOneOnline = "No one is online right now"
    static let invalidName = "Enter a name with 1–20 characters and no line breaks."
    static let nameSaveFailed = "Couldn’t save. Try again."
    static let circleUnavailable = "Can’t reach your practice group right now"
    static let companions = "Practice together"
    static let hiddenStatus = "You’re hidden from others"
    static let noPeers = "No one else has joined yet"
    static let online = "Online"
    static let offline = "Offline"
    static let practicing = "Practicing"
    static let chooseName = "Choose a name so others can recognize you"
    static let myName = "My name"
    static let circlePrivacy = "People in your invite group can see your practice stats and online status. Your course content stays private."
    static let hideMe = "Hide me from others"
    static let notifyPractice = "Notify me when others start practicing"
    static let emptyPractice = "No lessons yet. Add a lesson to begin."
    static let outdated = "English on your Mac is newer than this version of Heya. Update Heya first."
    static let tryAgain = "Try again"
    static let entryDescription = "Practice your lesson from Chinese prompts"
    static let freePractice = "Free practice"
    static let customMode = "Custom"
    static let customDescription = "Choose at least one: words, phrases, sentences"
    static let ownCourses = "Made by you"
    static let roundSize = "Sentences per round"
    static let wholeLesson = "Whole lesson"
    static let customSizeHelp = "Enter 1 to the lesson's sentence count"
    static let lessonDone = "Lesson completed once"
    static let stageWord = "Words"
    static let stagePhrase = "Phrases"
    static let stageSentence = "Full sentence"
    static func lessonInfo(_ n: Int, _ percent: Int, _ studied: Int) -> String { "Lesson \(n) · \(percent)% · Studied \(studied) times" }
    static func packProgress(_ title: String, _ percent: Int, _ studied: Int) -> String { "\(title) · \(percent)% · Studied \(studied) times" }
    static let restart = "Start over"
    static let startPractice = "Start practicing"
    static let sentenceSource = "Course"
    static let roundComplete = "Round complete"
    static let firstTry = "First-try accuracy"
    static let timeTaken = "Time"
    static let streak = "Streak"
    static let anotherRound = "Another round"
    static let backToStart = "Back to start"
    static let backHome = "Back to Home"
    static let autoRead = "Read each question automatically"
    static let speechRate = "Speech rate"
    static let hints = "Hints"
    static let answerHint = "Answer hint"
    static let alwaysShow = "Always show"
    static let hideAfterTyping = "Hide when typing"
    static let showIpa = "Show pronunciation"
    static let showMeaning = "Show Chinese below words"
    static let feel = "Typing experience"
    static let keySound = "Key sound"
    static let correctSound = "Correct answer sound"
    static let wrongSound = "Wrong answer sound"
    static let combo = "Streak counter"
    static let keyEffect = "Key effect"
    static let keyEffectNames = ["Shockwave particles", "Classic POWER MODE", "Mini confetti", "Mini fireworks", "Off"]
    static let confetti = "Confetti"
    static let shake = "Shake on mistakes"
    static let typingCat = "Typing cat"
    static let hardwareKeyboard = "Hardware keyboard"
    static let wordMode = "Beginner"
    static let mixedMode = "Intermediate"
    static let sentenceMode = "Advanced"
    static let wordDescription = "Type words first, then phrases, then the full sentence"
    static let mixedDescription = "Practice a mix of phrases and full sentences"
    static let sentenceDescription = "Type full sentences only"
    static let firstHalf = "Full sentence · First half"
    static let secondHalf = "Full sentence · Second half"
    static let voiceUnavailable = "Audio from your Mac is unavailable right now"
    static let off = "Off"
    static let click = "Click"
    static let typewriter = "Typewriter"
    static let bubble = "Bubble"
    static let tick = "Tick"
    static let blueABS = "Cherry Blue (ABS)"
    static let bluePBT = "Cherry Blue (PBT)"
    static let blackABS = "Cherry Black (ABS)"
    static let blackPBT = "Cherry Black (PBT)"
    static let brownABS = "Cherry Brown (ABS)"
    static let brownPBT = "Cherry Brown (PBT)"
    static let redABS = "Cherry Red (ABS)"
    static let redPBT = "Cherry Red (PBT)"
    static let blueFull = "Cherry Blue (Full)"
    static let blackFull = "Cherry Black (Full)"
    static let brownFull = "Cherry Brown (Full)"
    static let creamFull = "Cream (Full)"
    static let nkCream = "NK Cream"
    static let holyPandas = "Holy Pandas"
    static let toprePurple = "Topre Purple Hybrid (PBT)"
    static let crystalPurple = "EG Crystal Purple"
    static let oreo = "EG Oreo"
    static let turquoise = "Turquoise"
    static let buzzer = "Buzzer"
    static let letters = "Letters"
    static let digits = "Digits"
    static let apostrophe = "Apostrophe"
    static let deleteKey = "Delete"
    static let featureDetail = "Come play"
    static let badResponse = "The Mac’s answer wasn’t in a shape Heya knows."
    static let serviceDown = "Its service on the Mac isn’t running."
    static let serviceTimeout = "Its service on the Mac took too long to answer."
    static let notSetup = "Heya on the Mac doesn’t have this one set up."
    static let unreachable = "Can’t reach the Mac."
    static let unknownError = "Something went wrong."
    static func filling(_ done: Int, _ total: Int) -> String { "Adding details \(done)/\(total)" }
    static func buildDone(_ title: String) -> String { "Ready: \(title)" }
    static func sentenceCount(_ n: Int) -> String { "Sentences: \(n)" }
    static func peerStats(_ today: Int, _ streak: Int) -> String { "\(today) \(today == 1 ? "sentence" : "sentences") today · \(streak)-day streak" }
    static func seenAgo(minutes m: Int) -> String {
        m < 1 ? "Seen just now" : m < 60 ? "Seen \(m)m ago" : m < 1440 ? "Seen \(m / 60)h ago" : "Seen \(m / 1440) \(m / 1440 == 1 ? "day" : "days") ago"
    }
    static func awaySeen(_ ago: String) -> String { "Away · \(ago)" }
    static func entryStats(_ typed: Int, _ minutes: Int, _ streak: Int) -> String { "\(typed) \(typed == 1 ? "sentence" : "sentences") today · \(minutes) min\(streak > 0 ? " · \(streak)-day streak" : "")" }
    static func roundDescription(_ n: Int) -> String { "\(n) \(n == 1 ? "sentence" : "sentences") per round, in lesson order." }
    static func resume() -> String { "Continue" }
    static func packCount(_ title: String, _ n: Int) -> String { "\(title) · \(n) \(n == 1 ? "sentence" : "sentences")" }
    static func sourceLabel(_ title: String) -> String { "Course/lesson: \(title)" }
    static func days(_ n: Int) -> String { "\(n) \(n == 1 ? "day" : "days")" }
    static func resultStats(_ sentences: Int, _ screens: Int, _ first: Int) -> String { "\(sentences) \(sentences == 1 ? "sentence" : "sentences") · \(first) of \(screens) \(screens == 1 ? "step" : "steps") right on the first try" }
    static func seconds(_ n: Int) -> String { "\(n) sec" }
    static func readTimes(_ n: Int) -> String { "Read \(n) \(n == 1 ? "Time" : "Times")" }
    static func sentenceProgress(_ index: Int, _ count: Int) -> String { "Sentence \(index)/\(count)" }
    static func sentenceAccessibility(_ index: Int, _ count: Int) -> String { "Sentence \(index) of \(count)" }
    static func stepProgress(_ index: Int, _ count: Int) -> String { "Step \(index)/\(count)" }
    static func stepAccessibility(_ sentence: Int, _ sentences: Int, _ step: Int, _ steps: Int, _ kind: String) -> String {
        "Sentence \(sentence) of \(sentences); step \(step) of \(steps), \(kind)"
    }
    static let boxWord = "Word"
    static let boxPhrase = "Phrase"
    static let boxSentence = "Sentence"
    static let boxFirstHalf = "1st half"
    static let boxSecondHalf = "2nd half"
    static let splitHelp = "Each sentence comes in steps: its words first, then its phrases, then the whole sentence. “Step” at the top says which one you are on."
    static let splitHelpOK = "Got it"
    static func answerWords(_ n: Int) -> String { n == 1 ? "Your answer, 1 word" : "Your answer, \(n) words" }
    static func wordWrong(_ index: Int, _ typed: String, _ answer: String?) -> String { "word \(index), \(typed), wrong\(answer.map { ", it's \($0)" } ?? "")" }
    static func wordRight(_ index: Int, _ shown: String) -> String { "word \(index), \(shown)" }
    static func wordLetters(_ index: Int, _ n: Int) -> String { "word \(index), \(n) \(n == 1 ? "letter" : "letters")" }
    static func stepTag(_ word: Bool, _ position: Int, _ count: Int) -> String { "\(word ? "Word" : "Phrase") \(position)/\(count)" }
    static func comboAccessibility(_ count: Int, _ label: String) -> String { "\(count) correct in a row, \(label)" }
    static func macError(_ code: String) -> String { "The Mac said \(code)." }
    static func notSaved(_ reason: String) -> String { "Not saved on the Mac: \(reason)" }
    static func onlineSummary(_ names: [String]) -> String {
        guard !names.isEmpty else { return noOneOnline }
        let joined = names.joined(separator: ", ")
        let line = joined.count > 20 ? String(joined.prefix(16)) + "…" : joined
        return "\(names.count) online: \(line)"
    }
    static func comboLevel(_ count: Int) -> String {
        switch count {
        case ..<5: return "GREAT"
        case ..<10: return "AMAZING"
        case ..<20: return "UNSTOPPABLE"
        case ..<35: return "PERFECT"
        default: return "LEGENDARY"
       }
    }
}
