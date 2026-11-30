import XCTest
@testable import Heya

/// The words in the boxes stay when their page goes and when the App does (老板 「我打的字返回就没了，
/// 需要跟 Mac app 一样，不要没掉」).
@MainActor
final class DraftsTests: XCTestCase {
    private func folder() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("drafts-tests-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    /// Leaving a task's page and coming back: the page asks for its box again and gets the same one, words, pictures,
    /// the report answered and the message being written again in it; another task's box is its own.
    func testATaskBoxIsTheSameWhenItsPageComesBack() {
        let drafts = Drafts()
        let box = drafts.task(7)
        box.text = "先别动线上的配置"
        box.images.add { Data() }
        box.replying = TaskReply(ref: "task:7:2", kind: "report")
        box.editing = 1_792_690_000_000

        let again = drafts.task(7)
        XCTAssertTrue(again === box)
        XCTAssertEqual(again.text, "先别动线上的配置")
        XCTAssertEqual(again.images.images.count, 1)
        XCTAssertEqual(again.replying?.ref, "task:7:2")
        XCTAssertEqual(again.editing, 1_792_690_000_000)
        XCTAssertEqual(drafts.task(8).text, "", "each task has a box of its own")
    }

    /// What every box holds comes back in a new App: the words only, and only boxes with words in them.
    func testWordsOutliveTheApp() throws {
        let store = FileDraftStore(url: try folder().appendingPathComponent("heya/drafts.json"))
        let drafts = Drafts(store: store)
        drafts.chat = "写到一半，还没想好"
        drafts.newTask = "整理本周提交\n第二行"
        drafts.task(7).text = "先别动线上的配置"
        drafts.task(7).replying = TaskReply(ref: "task:7:2")
        drafts.task(8).text = "  \n "
        drafts.cards[.question("plan-1", 0)] = "换个目录"
        drafts.cards[.approval("ap-2")] = "只改测试"
        drafts.flush()

        let saved = store.load()
        XCTAssertEqual(saved.chat, "写到一半，还没想好")
        XCTAssertEqual(saved.newTask, "整理本周提交\n第二行")
        XCTAssertEqual(saved.tasks, ["7": "先别动线上的配置"], "a box of spaces is not kept")
        XCTAssertEqual(saved.cards, ["q-plan-1-0": "换个目录", "a-ap-2-0": "只改测试"])

        let next = Drafts(store: store)
        XCTAssertEqual(next.chat, "写到一半，还没想好")
        XCTAssertEqual(next.newTask, "整理本周提交\n第二行")
        XCTAssertEqual(next.task(7).text, "先别动线上的配置")
        XCTAssertNil(next.task(7).replying, "the report answered stays only while the App runs, as on the Mac")
        XCTAssertEqual(next.cards, [.question("plan-1", 0): "换个目录", .approval("ap-2"): "只改测试"])
        // Typing goes on from those words.
        next.task(7).text += "，等我回来"
        next.flush()
        XCTAssertEqual(store.load().tasks?["7"], "先别动线上的配置，等我回来")
    }

    /// Typing is written a moment later without anything else asking for it.
    func testAChangeIsWrittenOnItsOwn() async {
        let store = MemoryDraftStore()
        let drafts = Drafts(store: store, delay: .milliseconds(20))
        drafts.task(3).text = "一"
        drafts.task(3).text = "一二"
        await eventually { store.saved.tasks?["3"] == "一二" }
        drafts.chat = "聊天框"
        await eventually { store.saved.chat == "聊天框" }
    }

    /// Emptied boxes are dropped from the file, and with nothing left the file goes.
    func testEmptiedBoxesLeaveTheFile() throws {
        let url = try folder().appendingPathComponent("drafts.json")
        let store = FileDraftStore(url: url)
        let drafts = Drafts(store: store)
        drafts.task(7).text = "发出去之前"
        drafts.flush()
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
        drafts.task(7).text = ""
        drafts.flush()
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    /// Unpairing forgets the words with the rest of the conversation, and a write on its way does not bring them back.
    func testClearForgetsEverything() async {
        let store = MemoryDraftStore()
        let drafts = Drafts(store: store, delay: .milliseconds(20))
        drafts.chat = "聊天框"
        drafts.task(7).text = "任务框"
        drafts.flush()
        drafts.newTask = "还在等着写下去"
        drafts.clear()
        XCTAssertEqual(store.saved, SavedDrafts())
        XCTAssertEqual(drafts.task(7).text, "")
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(store.saved, SavedDrafts())
    }

    func testAFileThatCannotBeReadIsEmptyBoxes() throws {
        let url = try folder().appendingPathComponent("drafts.json")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: url)
        let drafts = Drafts(store: FileDraftStore(url: url))
        XCTAssertEqual(drafts.chat, "")
        XCTAssertEqual(drafts.task(1).text, "")
    }

    func testCardKeysComeBackFromTheirStrings() {
        for key in [CardKey.approval("ap-1"), .question("q-2-x", 3), .question("plain", 0)] {
            XCTAssertEqual(CardKey(stringValue: key.stringValue), key)
        }
        for bad in ["", "x-1-0", "a-", "a--0", "q-id", "q-id-x", "a-x-y"] {
            XCTAssertNil(CardKey(stringValue: bad), bad)
        }
    }

    /// The chat keeps the cards' words in its drafts, and going to the background writes them at once.
    func testTheChatWritesTheBoxesWhenItGoesToTheBackground() {
        let store = MemoryDraftStore()
        let model = ChatModel(client: StubServer().client(), queue: SendQueue(store: MemoryOutboxStore()),
                              sleep: SleepRecorder(.hang).sleep, drafts: store)
        model.cardDrafts[.question("plan-1", 0)] = "换个目录"
        model.drafts.task(5).text = "回来再写"
        model.background()
        XCTAssertEqual(store.saved.cards, ["q-plan-1-0": "换个目录"])
        XCTAssertEqual(store.saved.tasks, ["5": "回来再写"])

        let again = ChatModel(client: StubServer().client(), queue: SendQueue(store: MemoryOutboxStore()),
                              sleep: SleepRecorder(.hang).sleep, drafts: store)
        XCTAssertEqual(again.cardDrafts[.question("plan-1", 0)], "换个目录")
        XCTAssertEqual(again.drafts.task(5).text, "回来再写")
    }

    /// The task page reads only whether the box is blank, so a key that keeps it written in does not redraw the
    /// page and its timeline.
    func testTypingOnlyTellsThePageWhenTheBoxEmptiesOrFills() {
        let box = Drafts().task(7)
        XCTAssertTrue(box.blank)
        func tells(_ change: () -> Void) -> Bool {
            var told = false
            withObservationTracking { _ = box.blank } onChange: { told = true }
            change()
            return told
        }
        XCTAssertFalse(tells { box.text = "  " }, "spaces are still blank")
        XCTAssertTrue(tells { box.text = "  a" })
        XCTAssertFalse(box.blank)
        XCTAssertFalse(tells { box.text = "  ab" }, "a key in a written box must not reach the page")
        XCTAssertFalse(tells { box.text = "  abc" })
        XCTAssertTrue(tells { box.text = "" })
        XCTAssertTrue(box.blank)
        XCTAssertFalse(Drafts(store: MemoryDraftStore(SavedDrafts(tasks: ["3": "留着的字"]))).task(3).blank)
    }
}
