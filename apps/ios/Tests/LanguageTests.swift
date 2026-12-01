import XCTest
@testable import Heya

/// The language Heya shows: what the phone prefers, the choice kept, and the words in both.
final class LanguageTests: XCTestCase {
    func testSystemLanguageIsTheFirstHeyaIsWrittenIn() {
        XCTAssertEqual(Language.system(["zh-Hans-CN", "en-US"]), .zhHans)
        XCTAssertEqual(Language.system(["zh-Hant-TW"]), .zhHans)
        XCTAssertEqual(Language.system(["en-ID", "zh-Hans-ID"]), .en)
        XCTAssertEqual(Language.system(["id-ID", "ja-JP", "zh-Hans"]), .zhHans)
        XCTAssertEqual(Language.system(["id-ID"]), .en)
        XCTAssertEqual(Language.system([]), .en)
    }

    func testTheChoiceIsShownAtOnceAndKept() {
        let secrets = MemorySecretStore()
        let store = LanguageStore(secrets: secrets, preferred: { ["zh-Hans-CN"] }, testing: false)
        XCTAssertNil(store.choice)
        XCTAssertEqual(store.effective, .zhHans)
        store.choose(.en)
        XCTAssertEqual(store.effective, .en)
        XCTAssertEqual(try secrets.read(LanguageStore.account), Data("en".utf8))
        // The next start, and the share sheet and the widget, read the same item.
        let next = LanguageStore(secrets: secrets, preferred: { ["zh-Hans-CN"] }, testing: false)
        XCTAssertEqual(next.choice, .en)
        XCTAssertEqual(next.effective, .en)
        store.choose(nil)
        XCTAssertEqual(store.effective, .zhHans)
        XCTAssertNil(try secrets.read(LanguageStore.account))
        next.refresh()
        XCTAssertNil(next.choice)
        XCTAssertEqual(next.effective, .zhHans)
    }

    func testFollowingThePhoneFollowsItsLanguagesAsTheyChange() {
        var preferred = ["zh-Hans-CN"]
        let store = LanguageStore(secrets: MemorySecretStore(), preferred: { preferred }, testing: false)
        preferred = ["en-US"]
        store.refresh()
        XCTAssertEqual(store.effective, .en)
        store.choose(.zhHans)
        store.refresh()
        XCTAssertEqual(store.effective, .zhHans, "a chosen language does not follow the phone")
    }

    func testTestsReadChineseAndWithShowsTheOther() {
        XCTAssertEqual(L.language, .zhHans)
        XCTAssertEqual(L.settings.language, "语言")
        XCTAssertEqual(L.with(.en) { L.settings.language }, "Language")
        XCTAssertEqual(L.with(.en) { L.common.cancel }, "Cancel")
        XCTAssertEqual(L.common.cancel, "取消")
    }

    @MainActor
    func testErrorsAndNoticesFollowLanguageWithoutReloading() throws {
        let client = APIClient(baseURL: URL(string: "https://example.invalid")!,
                               signer: RequestSigner(key: try DeviceKeys.generate(secureEnclave: false)), deviceId: nil)
        let terminal = TerminalModel(client: client, session: "main")
        terminal.handle(.frame(SSEFrame(event: "ended", data: #"{"reason":"gone"}"#, id: nil)))
        let live = LiveTerminalModel(client: client, task: 1)
        _ = live.handle(.frame(SSEFrame(event: "ended", data: #"{"reason":"idle"}"#, id: nil)))
        XCTAssertEqual(terminal.message, "这个会话已经结束")
        XCTAssertEqual(live.message, "两分钟没操作，已退回只看")
        L.with(.en) {
            XCTAssertEqual(terminal.message, "This session has ended")
            XCTAssertEqual(live.message, "No input for two minutes. Switched back to view only")
            XCTAssertEqual(APIError.http(status: 503, code: "starting", retryAfter: nil).userMessage,
                           "Heya just started. Try again in a minute.")
            XCTAssertEqual(ShareSender.reason(APIError.transport(.notConnectedToInternet)), "You’re offline")
            XCTAssertEqual(CloudError.describe(CloudError(status: 400, code: "bad-code")), "That code isn’t right. Check your email again.")
            XCTAssertEqual(CloudError.describe(CloudError(status: 403, code: "invite-required")),
                           "There is no Heya account for this sign-in yet. Create one in Heya on your Mac first, then sign in here with the same email, GitHub, or Google account. The official cloud relay offers a free trial. An activation code is optional at registration. After the trial, activate with a free code.")
        }
        // Signing up needs the Mac's invite field: say so instead of 「服务器拒绝了（403）」.
        XCTAssertEqual(CloudError.describe(CloudError(status: 403, code: "invite-required")),
                       "这个登录方式还没有 Heya 账号。先在 Mac 上注册 Heya 账号，再在手机上用同一个邮箱、GitHub 或 Google 登录。官方云中转可免费试用，注册时激活码可选，试用结束后需用免费的激活码激活。")
        XCTAssertEqual(CloudError.describe(CloudError(status: 403, code: "account-disabled")), "这个账号已被停用，用不了 Heya 了。")
        XCTAssertEqual(terminal.message, "这个会话已经结束")
    }

    func testLocaleKeepsTheRegionsFormats() {
        let region = Locale.Region("ID")
        XCTAssertEqual(Language.en.locale(region: region).language.languageCode, .english)
        XCTAssertEqual(Language.en.locale(region: region).region, region)
        XCTAssertEqual(Language.zhHans.locale(region: region).language.script, .hanSimplified)
    }
    func testChatCardsAndTaskProgressInEnglish() {
        L.with(.en) {
            XCTAssertEqual(CardText.approvalTitle(tool: "Bash"), "Allow this command?")
            XCTAssertEqual(CardText.outcome(status: "approved", text: nil, target: .approval).text, "Approved")
            XCTAssertEqual(EventDisplay.sessionText(nil), "Heya started a new session")
            XCTAssertEqual(TaskTurns.tookText(72000), "1 min 12 sec")
            XCTAssertEqual(TaskTurns.quickAsks.first?.label, "Continue")
            XCTAssertEqual(TaskTurns.quickAsks.last?.label, "How’s it going?")
            XCTAssertEqual(L.task.moreRelays("1"), "…1 more relay")
        }
        XCTAssertEqual(CardText.endedNote, "这轮已经结束，现在回答会作为新消息发给 Heya")
    }

    func testStatusLabelsAndUnknownContentInEnglish() {
        L.with(.en) {
            XCTAssertEqual(StatusFormat.label("contextTokens"), "Context")
            XCTAssertEqual(StatusFormat.label("custom-key"), "custom-key")
            XCTAssertEqual(StatusFormat.text(.string("custom value"), key: "custom-key"), "custom value")
            XCTAssertEqual(StatusFormat.text(.string("waiting"), key: "status"), "Needs you")
            XCTAssertEqual(L.status.inFlight("1"), "Running (1 message)")
            XCTAssertEqual(L.status.inFlight("2"), "Running (2 messages)")
        }
        XCTAssertEqual(StatusFormat.label("contextTokens"), "上下文")
    }

    func testHomeAndWidgetRenderTheirKeptStateInTheCurrentLanguage() throws {
        let waiting = TaskSummary(id: 1, title: "", status: "running", displayState: "waiting")
        let working = TaskSummary(id: 2, title: "", status: "running", displayState: "working")
        let now = Date(timeIntervalSince1970: 150)
        let lists = HomeLists.make(tasks: [waiting, working], pending: [])
        let snapshot = WidgetSnapshot.make(tasks: [waiting, working], pending: [], now: now)
        let cache = try JSONEncoder().encode(snapshot)
        XCTAssertFalse(String(decoding: cache, as: UTF8.self).contains("需要你"))
        let restored = try JSONDecoder().decode(WidgetSnapshot.self, from: cache)
        L.with(.en) {
            XCTAssertEqual(waiting.statusWord, "Needs you")
            XCTAssertEqual(working.statusWord, "Running")
            XCTAssertEqual(lists.needs.first?.detail, "Waiting for you")
            XCTAssertEqual(restored.rows.first?.title, "Task #1")
            XCTAssertEqual(restored.rows.first?.detail, "Waiting for you")
            XCTAssertEqual(RelativeTime.short(0, now: now), "2m ago")
            XCTAssertEqual(WidgetSnapshot.make(tasks: [working], pending: [], now: now).running, 1)
        }
        XCTAssertEqual(restored.rows.first?.title, "任务 #1")
        XCTAssertEqual(restored.rows.first?.detail, "等你处理")
        XCTAssertEqual(waiting.statusWord, "需要你")
        XCTAssertEqual(WidgetSnapshot.make(tasks: [working], pending: [], now: now).running, 1)
        let old = Data(#"{"needs":0,"reports":0,"running":0,"rows":[{"kind":"needs","title":"Old","detail":"old phrase"}],"at":0}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(WidgetSnapshot.self, from: old))
    }

    func testLocalReceiptsAndOutboxFailuresFollowLanguageWithoutChangingContent() throws {
        let receipt = LocalCardResult(status: "answered", text: nil, answer: "keep this", planning: false,
                                      imageCount: 1, decisionAnchor: nil, seenThrough: nil)
        let message = OutgoingMessage(clientId: "test", text: "my words", createdAt: Date(timeIntervalSince1970: 0),
                                      failure: "l10n:contentTooLong")
        let data = try JSONEncoder().encode(message)
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("内容太长"))
        let restored = try JSONDecoder().decode(OutgoingMessage.self, from: data)
        L.with(.en) {
            XCTAssertEqual(receipt.renderedText, "Answered: keep this (1 image attached)")
            XCTAssertEqual(restored.failure, "Content is too long")
            XCTAssertEqual(restored.text, "my words")
        }
        XCTAssertEqual(receipt.renderedText, "已回答：keep this （附 1 张图）")
        XCTAssertEqual(restored.failure, "内容太长")
    }

    func testSettingsAndSourcePagesInEnglish() {
        L.with(.en) {
            XCTAssertEqual(L.agents.dispatchRules, "Dispatch rules")
            XCTAssertEqual(L.account.addAPI, "Add a relay with an API key")
            XCTAssertEqual(L.account.localCLI("1.2"), "CLI on this Mac · 1.2")
            XCTAssertEqual(L.account.recentTask("My words 最近：", id: 12), "My words 最近： (#12)")
            XCTAssertEqual(L.seats.switchAI("Codex"), "Switch to Codex")
            XCTAssertEqual(L.team.removeRulePrompt("My rule"), "Delete “My rule”?")
            XCTAssertEqual(L.settings.restartNote(running: true),
                           "Save what you’re working on and continue in a fresh session after this turn finishes.")
        }
        XCTAssertEqual(L.account.recentTask("My words 最近：", id: 12), "My words 最近：（#12）")
        XCTAssertEqual(L.settings.restartNote(running: true), "记下正在做的事，换个干净的会话接着聊。忙完这一轮再换。")
    }

    func testMemoryAndPlacesPagesInBothLanguages() {
        let note = DeferredText(L.memory.gone)
        L.with(.en) {
            XCTAssertEqual(L.memory.title, "Memory")
            XCTAssertEqual(L.memory.remainingDays(1), "1 day left")
            XCTAssertEqual(L.memory.remainingDays(2), "2 days left")
            XCTAssertEqual(note.value, "This card no longer exists.")
            XCTAssertEqual(L.places.inaccurate(250), "Location is too imprecise (±250 m). Try again near a window or outdoors.")
            XCTAssertEqual(L.devices.hostSummary("My Mac"), "Host: My Mac")
            XCTAssertEqual(L.toolkit.lastChecked("09:00"), "Last checked 09:00")
            XCTAssertEqual(L.toolkit.notInstalled, "Not installed")
            XCTAssertEqual(L.toolkit.upgrades(1), "1 upgrade available")
            XCTAssertEqual(L.toolkit.upgrades(2), "2 upgrades available")
            XCTAssertEqual(L.toolkit.forkBehind(3), "fork 3 behind")
        }
        XCTAssertEqual(note.value, "这张卡片已经不存在。")
        XCTAssertEqual(L.memory.remainingDays(1), "还剩 1 天")
        XCTAssertEqual(L.places.inaccurate(250), "位置太粗（±250 米），到窗边或室外再试。")
        XCTAssertEqual(L.toolkit.notInstalled, "未安装")
    }

    func testAccountApprovalStoresCodesAndRendersInTheCurrentLanguage() throws {
        let key = try DeviceKeys.generate(secureEnclave: false)
        let secrets = MemorySecretStore()
        let store = CloudStore(secrets: secrets)
        let old = CloudSession(account: "a", device: "d", name: "My phone", who: "Mac 批准", key: key.stored)
        try secrets.write(JSONEncoder().encode(old), account: CloudStore.sessionAccount)
        let restored = try XCTUnwrap(store.loadSession()?.0)
        XCTAssertEqual(restored.who, "mac-approval")
        XCTAssertEqual(restored.signInLabel, "Mac 批准")
        L.with(.en) {
            XCTAssertEqual(restored.signInLabel, "Mac approval")
            XCTAssertEqual(old.signInLabel, "Mac approval")
            XCTAssertEqual(L.cloud.thisDevice("My phone"), "My phone (this device)")
            XCTAssertEqual(L.cloud.approvedDevice("My phone"), "“My phone” is approved and ready to use.")
        }
        try store.saveSession(restored)
        let data = try XCTUnwrap(secrets.read(CloudStore.sessionAccount))
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("Mac 批准"))
        XCTAssertEqual(CloudSession.signInCode("a***@example.com"), "a***@example.com")
    }

    @MainActor
    func testNewTaskDefaultsAndHomeStatusInBothLanguages() {
        let waiting = TaskSummary(id: 1, title: "Keep my title", status: "running", displayState: "waiting")
        let failed = TaskSummary(id: 2, title: "Error", status: "idle", displayState: "error")
        let running = TaskSummary(id: 3, title: "Needs you", status: "running")
        XCTAssertEqual(NewTaskView.defaulted("Codex"), "默认 · Codex")
        XCTAssertEqual(NewTaskView.defaulted(nil), "默认")
        L.with(.en) {
            XCTAssertEqual(NewTaskView.defaulted("Codex"), "Default · Codex")
            XCTAssertEqual(NewTaskView.defaulted(nil), "Default")
            XCTAssertEqual(L.newTask.started(12), "Task #12 started")
            XCTAssertEqual(L.home.needsYouStatus, "Needs you")
            XCTAssertEqual(TaskRow.tone(waiting), .filled)
            XCTAssertEqual(TaskRow.tone(failed), .danger)
            XCTAssertEqual(TaskRow.tone(running), .quiet)
            XCTAssertEqual(waiting.title, "Keep my title")
        }
        XCTAssertEqual(TaskRow.tone(waiting), .filled)
        XCTAssertEqual(TaskRow.tone(failed), .danger)
        XCTAssertEqual(TaskRow.tone(running), .quiet)
        XCTAssertEqual(L.home.needsYouStatus, "需要你")
    }

    @MainActor
    func testResearchActionsRenderAgainWithoutTranslatingTheReport() throws {
        let report = try APIClient.decode(ResearchReport.self, Data(#"{"slug":"test","title":"原文标题","status":"published"}"#.utf8))
        let action = ResearchAction.delete
        XCTAssertEqual(TodoView.defaultNote, "在 App 里标记做完")
        XCTAssertEqual(action.title, "删除调研报告")
        XCTAssertTrue(action.message(report).hasPrefix("删除「原文标题」？报告和 notes/ 里的证据一起删。它已经发布："))
        L.with(.en) {
            XCTAssertEqual(TodoView.defaultNote, "Marked as done in the app")
            XCTAssertEqual(action.title, "Delete research report")
            XCTAssertEqual(action.yes, "Delete")
            XCTAssertTrue(action.message(report).hasPrefix("Delete “原文标题” and its evidence in notes/? It will also be removed"))
            XCTAssertTrue(ResearchAction.publish.message(report).hasPrefix("Publish “原文标题” to the Research site?"))
            XCTAssertTrue(ResearchAction.unpublish.message(report).hasPrefix("Remove “原文标题” from the Research site?"))
            XCTAssertEqual(L.review.reportCounts(1, 0), "1 report · 0 published")
            XCTAssertEqual(L.review.reportCounts(2, 1), "2 reports · 1 published")
        }
        XCTAssertEqual(action.title, "删除调研报告")
        XCTAssertEqual(report.title, "原文标题")
    }

    func testTaskAndExtensionTextWithCountsAndDeferredNotices() {
        let notice = DeferredText(L.task.clearBoxFirst)
        XCTAssertEqual(notice.value, "先发送或清空输入框")
        XCTAssertEqual(L.task.pinActionFailure(pin: true), "连不上，或 Mac 上的 Heya 还不支持置顶。稍后再试。")
        XCTAssertEqual(L.task.pinActionFailure(pin: false), "连不上，或 Mac 上的 Heya 还不支持稍后看。稍后再试。")
        L.with(.en) {
            XCTAssertEqual(notice.value, "Send or clear the box first")
            XCTAssertEqual(L.task.planProgress(1, 3), "Plan, 1 of 3 steps done")
            XCTAssertEqual(L.task.thenTask(12, "Original title"), "Then · #12 Original title runs once this is done")
            XCTAssertEqual(L.chat.commandLine("/stop"), "Command /stop")
            XCTAssertEqual(L.task.imageCount(1), "[1 image]")
            XCTAssertEqual(L.task.imageCount(2), "[2 images]")
            XCTAssertEqual(L.widget.needsCount(1), "1 item needs you")
            XCTAssertEqual(L.widget.needsCount(2), "2 items need you")
            XCTAssertEqual(L.share.skippedItems(1, 20), "1 item wasn’t included. You can send up to 20 images at a time. Videos and files aren’t supported.")
            XCTAssertEqual(ImagePrepError.unreadable.errorDescription, "This image couldn’t be read and wasn’t sent.")
            XCTAssertEqual(L.terminal.waitingChoice(L.terminal.watching), "View only · Waiting for your choice")
        }
        XCTAssertEqual(notice.value, "先发送或清空输入框")
        XCTAssertEqual(L.chat.commandLine("/stop"), "命令 /stop")
        XCTAssertEqual(L.share.skippedItems(2, 20), "有 2 项没带上：一次最多 20 张图，视频和文件不支持。")
        XCTAssertEqual(L.terminal.waitingChoice(L.terminal.watching), "只看 · 在等你选")
    }

}
