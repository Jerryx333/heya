import Foundation

protocol ReviewText {
    static var otherGroup: String { get }
    static var noFolder: String { get }
    static var starting: String { get }
    static var savingSite: String { get }
    static var saving: String { get }
    static var unchanged: String { get }
    static var savedSite: String { get }
    static var saved: String { get }
    static var publishing: String { get }
    static var publishedLive: String { get }
    static var publishedPending: String { get }
    static var unpublishing: String { get }
    static var unpublished: String { get }
    static var deletingSite: String { get }
    static var deleting: String { get }
    static var deletedSite: String { get }
    static var deleted: String { get }
    static var stateChanged: String { get }
    static var reportGone: String { get }
    static var deployFailed: String { get }
    static var researchTimeout: String { get }
    static var stillWorking: String { get }
    static var researchFailed: String { get }
    static var notReady: String { get }
    static func takedownStillUp(_ done: String) -> String
    static func takedownCached(_ done: String, until: String?) -> String
    static func takedownUnchecked(_ done: String) -> String
    static var defaultNote: String { get }
    static var nothingOpen: String { get }
    static var hideDetail: String { get }
    static var showDetail: String { get }
    static var doneAction: String { get }
    static var markDone: String { get }
    static var note: String { get }
    static var whyDone: String { get }
    static var noReports: String { get }
    static var nothingMatches: String { get }
    static var find: String { get }
    static var newResearch: String { get }
    static var published: String { get }
    static var draft: String { get }
    static var unpublish: String { get }
    static var publish: String { get }
    static var openSite: String { get }
    static var readFailed: String { get }
    static var publishTitle: String { get }
    static var unpublishTitle: String { get }
    static var deleteTitle: String { get }
    static var researchQuestion: String { get }
    static var questionPrompt: String { get }
    static var researchNote: String { get }
    static var start: String { get }
    static var editReport: String { get }
    static var saveUpdate: String { get }
    static var title: String { get }
    static var question: String { get }
    static var questionAnswered: String { get }
    static var publishedNote: String { get }
    static var markdownReport: String { get }
    static func doneNote(_ note: String) -> String
    static func researching(_ task: Int) -> String
    static func reportCounts(_ count: Int, _ published: Int) -> String
    static func confirmPublish(_ title: String) -> String
    static func confirmUnpublish(_ title: String) -> String
    static func confirmDelete(_ title: String, published: Bool) -> String
}

enum ReviewZh: ReviewText {
    static let otherGroup = "其他"
    static let noFolder = "Mac 上还没有设置调研目录。"
    static let starting = "正在开始…"
    static let savingSite = "正在保存并更新网站…"
    static let saving = "保存中…"
    static let unchanged = "没有改动"
    static let savedSite = "已保存，网站已更新到新版本"
    static let saved = "已保存"
    static let publishing = "正在发布并核对网站…"
    static let publishedLive = "已发布，网站上能看到了"
    static let publishedPending = "已发布，但 90 秒后网站上还没看到页面，过一分钟再打开"
    static let unpublishing = "正在从网站撤下…"
    static let unpublished = "已从网站撤下，改回草稿"
    static let deletingSite = "正在删除并从网站撤下…"
    static let deleting = "删除中…"
    static let deletedSite = "已删除并从网站撤下"
    static let deleted = "已删除"
    static let stateChanged = "Mac 上先有了改动，现在显示的是最新的。"
    static let reportGone = "这份报告已经不在了。"
    static let deployFailed = "网站部署失败，报告没有变。"
    static let researchTimeout = "用时太久，可能只做了一半；在列表下拉刷新，看看现在的情况。"
    static let stillWorking = "Mac 还在处理（部署要一两分钟）。过一会儿在列表下拉刷新看结果。"
    static let researchFailed = "Mac 上的 research-use 运行失败。"
    static let notReady = "Heya 还没准备好开任务，稍后再试。"
    static func takedownStillUp(_ done: String) -> String { "\(done)，但部署 90 秒后网站上还能看到，过几分钟再看看" }
    static func takedownCached(_ done: String, until: String?) -> String { "\(done)；你的 Mac 附近的 Cloudflare \(until.map { "在 \($0) 前" } ?? "最多一周内")可能还显示旧页面（pages.dev 的缓存清不掉）" }
    static func takedownUnchecked(_ done: String) -> String { "\(done)；没能核对 Cloudflare 是否还留着旧页面" }
    static let defaultNote = "在 App 里标记做完"
    static let nothingOpen = "没有未完成的事。"
    static let hideDetail = "收起详情"
    static let showDetail = "展开详情"
    static let doneAction = "完成…"
    static let markDone = "标为完成？"
    static let note = "备注"
    static let whyDone = "为什么完成了"
    static let noReports = "没有报告"
    static let nothingMatches = "没有匹配结果"
    static let find = "查找"
    static let newResearch = "新调研"
    static let published = "已发布"
    static let draft = "草稿"
    static let unpublish = "撤下"
    static let publish = "发布"
    static let openSite = "在网站打开"
    static let readFailed = "没能读取报告。"
    static let publishTitle = "发布调研报告"
    static let unpublishTitle = "撤下调研报告"
    static let deleteTitle = "删除调研报告"
    static let researchQuestion = "让 Heya 查什么？"
    static let questionPrompt = "像聊天一样提一个问题"
    static let researchNote = "后台任务会做调研，通常要一个小时以上，用掉本周 Claude 额度的几个百分点。报告会出现在这里，不会发布。"
    static let start = "开始"
    static let editReport = "编辑报告"
    static let saveUpdate = "保存并更新"
    static let title = "标题"
    static let question = "问题"
    static let questionAnswered = "这份报告回答的问题"
    static let publishedNote = "报告已发布：保存会把新版本更新到网站，要一两分钟。"
    static let markdownReport = "报告（Markdown）"
    static func doneNote(_ note: String) -> String { "已完成 · \(note)" }
    static func researching(_ task: Int) -> String { "任务 #\(task) 正在调研，回报后报告会显示在这里。" }
    static func reportCounts(_ count: Int, _ published: Int) -> String { "\(count) 份报告 · \(published) 份已发布" }
    static func confirmPublish(_ title: String) -> String { "把「\(title)」发布到 Research 站？发布后所有人都能在站上看到。不发推：要发推在会话里让 Heya 起草，审批卡上单独点。部署完再确认页面上线，要一两分钟。" }
    static func confirmUnpublish(_ title: String) -> String { "把「\(title)」从 Research 站撤下？报告改回草稿、留在 Mac 上，随时能再发布。撤下后会核对站点，要一两分钟；Cloudflare 的缓存清不掉，个别地方最多还会显示一周，以前部署的专属地址也还能打开。" }
    static func confirmDelete(_ title: String, published: Bool) -> String { "删除「\(title)」？报告和 notes/ 里的证据一起删。\(published ? "它已经发布：会同时从 Research 站撤下，再核对站点，要一两分钟；Cloudflare 的缓存清不掉，个别地方最多还会显示一周，以前部署的专属地址也还能打开。" : "")提交过 git 的能从 research-use 的历史里找回，没提交过的草稿删了就没了。" }
}

enum ReviewEn: ReviewText {
    static let otherGroup = "Other"
    static let noFolder = "No research folder is set up on the Mac."
    static let starting = "Starting…"
    static let savingSite = "Saving and updating the site…"
    static let saving = "Saving…"
    static let unchanged = "Nothing changed"
    static let savedSite = "Saved, and the site has the new version"
    static let saved = "Saved"
    static let publishing = "Publishing and checking the site…"
    static let publishedLive = "Published; it is on the site"
    static let publishedPending = "Published, but its page had not shown up on the site 90 seconds later; open it in a minute"
    static let unpublishing = "Taking it off the site…"
    static let unpublished = "Taken off the site; it is a draft again"
    static let deletingSite = "Deleting and taking it off the site…"
    static let deleting = "Deleting…"
    static let deletedSite = "Deleted and taken off the site"
    static let deleted = "Deleted"
    static let stateChanged = "It changed on the Mac first; this is how it is now."
    static let reportGone = "This report is no longer there."
    static let deployFailed = "The site deploy failed; the report is as it was."
    static let researchTimeout = "It took too long and may be half done; pull down on the list to see where it stands."
    static let stillWorking = "The Mac is still working on it (a deploy takes a minute or two). Pull down on the list in a little while to see how it went."
    static let researchFailed = "research-use failed on the Mac."
    static let notReady = "Heya isn’t ready to start tasks yet; try again shortly."
    static func takedownStillUp(_ done: String) -> String { "\(done), but the site still showed it 90 seconds after the deploy; look again in a few minutes" }
    static func takedownCached(_ done: String, until: String?) -> String { "\(done); Cloudflare near your Mac may show the old page \(until.map { "until \($0)" } ?? "for up to a week") (a pages.dev cache cannot be cleared)" }
    static func takedownUnchecked(_ done: String) -> String { "\(done); whether Cloudflare still has the old page could not be checked" }
    static let defaultNote = "Marked as done in the app"
    static let nothingOpen = "Nothing left open."
    static let hideDetail = "Hides the detail"
    static let showDetail = "Shows the detail"
    static let doneAction = "Done…"
    static let markDone = "Mark as done?"
    static let note = "Note"
    static let whyDone = "Why it’s done"
    static let noReports = "No reports"
    static let nothingMatches = "Nothing matches"
    static let find = "Find"
    static let newResearch = "New research"
    static let published = "Published"
    static let draft = "Draft"
    static let unpublish = "Unpublish"
    static let publish = "Publish"
    static let openSite = "Open on site"
    static let readFailed = "Couldn’t read the report."
    static let publishTitle = "Publish research report"
    static let unpublishTitle = "Unpublish research report"
    static let deleteTitle = "Delete research report"
    static let researchQuestion = "What should Heya find out?"
    static let questionPrompt = "One question, as you would ask it in chat"
    static let researchNote = "A background task researches it, often for an hour or more and a few percent of the week’s Claude quota. The report shows up here; nothing is published."
    static let start = "Start"
    static let editReport = "Edit report"
    static let saveUpdate = "Save & update"
    static let title = "Title"
    static let question = "Question"
    static let questionAnswered = "The question it answers"
    static let publishedNote = "It is published: Save puts the new version up on the site, which takes a minute or two."
    static let markdownReport = "Report (Markdown)"
    static func doneNote(_ note: String) -> String { "Done · \(note)" }
    static func researching(_ task: Int) -> String { "Task #\(task) is researching; its report shows up here once the task reports." }
    static func reportCounts(_ count: Int, _ published: Int) -> String { "\(count) \(count == 1 ? "report" : "reports") · \(published) published" }
    static func confirmPublish(_ title: String) -> String { "Publish “\(title)” to the Research site? Everyone will be able to read it. This won’t post a tweet. To do that, ask Heya to draft one in chat and approve it separately. Publishing and checking the page takes a minute or two." }
    static func confirmUnpublish(_ title: String) -> String { "Remove “\(title)” from the Research site? It will stay on your Mac as a draft that you can publish again. Removal and checking takes a minute or two. Cloudflare’s cache can’t be cleared, so some copies may remain visible for up to a week. Previous deployment URLs will still work." }
    static func confirmDelete(_ title: String, published: Bool) -> String { "Delete “\(title)” and its evidence in notes/? \(published ? "It will also be removed from the Research site. Removal and checking takes a minute or two. Cloudflare’s cache can’t be cleared, so some copies may remain visible for up to a week. Previous deployment URLs will still work. " : "")Committed versions can be recovered from research-use history. Uncommitted drafts will be gone permanently." }
}
