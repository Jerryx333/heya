import XCTest
@testable import Heya

/// To-do and Research on the iPhone.
final class ReviewTests: XCTestCase {
    /// By the origin's first word, Other (none, or a date first) last; open first in each, then by number.
    func testTodoGroups() throws {
        let items = try APIClient.decode(TodoList.self, Data(#"""
        {"items":[
          {"id":1,"title":"a","detail":"","origin":"mac-a 2026-10-20 14:32","createdAt":1,"closedAt":5,"closeNote":"done"},
          {"id":2,"title":"b","detail":"x","origin":null,"createdAt":2,"closedAt":null,"closeNote":null},
          {"id":3,"title":"c","detail":"","origin":"mac-b 2026-10-21","createdAt":3,"closedAt":null,"closeNote":null},
          {"id":4,"title":"d","detail":"","origin":"mac-a 2026-10-22","createdAt":4,"closedAt":null,"closeNote":null},
          {"id":5,"title":"e","detail":"","origin":"2026-10-23 手记","createdAt":5,"closedAt":null,"closeNote":null}]}
        """#.utf8)).items
        let groups = TodoGroups.make(items)
        XCTAssertEqual(groups.map(\.name), ["mac-a", "mac-b", "其他"])
        L.with(.en) { XCTAssertEqual(TodoGroups.make(items).map(\.name), ["mac-a", "mac-b", "Other"]) }
        XCTAssertEqual(groups[0].items.map(\.id), [4, 1])
        XCTAssertEqual(groups[2].items.map(\.id), [2, 5])
        XCTAssertFalse(items[0].isOpen)
    }

    /// Every word must match the title, question or slug.
    func testResearchFind() throws {
        let reports = try APIClient.decode(ResearchList.self, Data(#"""
        {"reports":[
          {"slug":"agent-memory","title":"编程代理怎么记住上下文","question":"跨会话记事？","status":"published","created":"2026-10-30","published":"2026-10-31","tweet":"","url":"https://x"},
          {"slug":"ios-input","title":"输入框","question":"聊天 App","status":"draft","created":"2026-11-02","published":"","tweet":"","url":""}]}
        """#.utf8)).reports
        XCTAssertEqual(ResearchListView.filter(reports, "").map(\.slug), ["agent-memory", "ios-input"])
        XCTAssertEqual(ResearchListView.filter(reports, "memory 上下文").map(\.slug), ["agent-memory"])
        XCTAssertEqual(ResearchListView.filter(reports, "App 输入").map(\.slug), ["ios-input"])
        XCTAssertTrue(reports[0].isPublished)
        XCTAssertNil(reports[0].body)
    }

    /// The to-dos load and close; a heya that keeps them to the Mac hides the group; 409 closed reads them again.
    @MainActor func testTodosLoadCloseAndHide() async throws {
        let item = #"{"id":3,"title":"t","detail":"","origin":null,"createdAt":1,"closedAt":null,"closeNote":null}"#
        let closed = #"{"id":3,"title":"t","detail":"","origin":null,"createdAt":1,"closedAt":9,"closeNote":"老板在 App 里标记做完"}"#
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("GET", "/api/todos"): return .json(#"{"items":[\#(item)]}"#)
            case ("POST", "/api/todos/3/close"): return .json(#"{"item":\#(closed)}"#)
            default: return .json(#"{"error":"not-found"}"#, status: 404)
            }
        }
        let model = ReviewModel(client: server.client())
        await model.loadTodos()
        XCTAssertTrue(model.ready)
        XCTAssertEqual(model.openCount, 1)
        let ok = await model.close(model.todos[0], note: "老板在 App 里标记做完")
        XCTAssertTrue(ok)
        XCTAssertEqual(model.openCount, 0)
        XCTAssertEqual(model.todos[0].closeNote, "老板在 App 里标记做完")

        let old = StubServer { _ in .json(#"{"error":"local-only"}"#, status: 403) }
        let hidden = ReviewModel(client: old.client())
        await hidden.loadTodos()
        XCTAssertTrue(hidden.hidden)
        XCTAssertFalse(hidden.ready)
    }

    /// Research and Toolkit show only where heya lists them in `pages` (a friend's heya: `[]`); an old heya without the
    /// field has them all (as the Mac App).
    @MainActor func testReviewPagesFollowHeya() async throws {
        for (body, research, toolkit) in [(#"{"items":[],"pages":[]}"#, false, false),
                                          (#"{"items":[],"pages":["toolkit","outputs"]}"#, false, true),
                                          (#"{"items":[]}"#, true, true)] {
            let server = StubServer { _ in .json(body) }
            let model = ReviewModel(client: server.client())
            await model.loadTodos()
            XCTAssertTrue(model.ready, body)
            XCTAssertEqual(model.hasResearch, research, body)
            XCTAssertEqual(model.hasToolkit, toolkit, body)
        }
    }

    /// A report's tables, lists, quotes and rules come out as blocks the phone lays out.
    func testReportMarkdownBlocks() {
        let source = """
        | 项目 | 内容 |
        |---|---|
        | 对象 | `a|b` 0.14.0 \\| 修复 |
        | 依据 | CVE |

        ## 摘要

        - **一。** 第一条
          接着第一条
        - 二

          1. 嵌套
        2) 三

        > 引一句
        ---
        正文
        """
        XCTAssertEqual(MarkdownBlocks.parse(source), [
            .table(header: ["项目", "内容"], rows: [["对象", "`a|b` 0.14.0 | 修复"], ["依据", "CVE"]]),
            .heading("摘要"),
            .list([
                MarkdownListItem(level: 0, marker: "•", text: "**一。** 第一条\n接着第一条"),
                MarkdownListItem(level: 0, marker: "•", text: "二"),
                MarkdownListItem(level: 1, marker: "1.", text: "嵌套"),
                MarkdownListItem(level: 0, marker: "2.", text: "三"),
            ]),
            .quote("引一句"),
            .rule,
            .text("正文"),
        ])
    }

    /// A short row is padded to the header; bold text and a pipe line with no delimiter under it stay text.
    func testMarkdownNotTables() {
        XCTAssertEqual(MarkdownBlocks.parse("| a | b | c |\n|:-|-:|---|\n| x |"),
                       [.table(header: ["a", "b", "c"], rows: [["x", "", ""]])])
        XCTAssertEqual(MarkdownBlocks.parse("| 不是表 |\n**粗体**\n-1 度"), [.text("| 不是表 |\n**粗体**\n-1 度")])
    }

    /// What a takedown left on the site, in the Mac's words; a write past Cloudflare's wait says it still runs.
    @MainActor func testResearchWriteNotes() throws {
        let cached = try APIClient.decode(ResearchTakedown.self, Data(#"{"ok":true,"deployed":true,"site":"cached","expires":"2026-11-09T10:00:00Z"}"#.utf8))
        XCTAssertTrue(cached.note("已删除").hasPrefix("已删除；你的 Mac 附近的 Cloudflare 在 2026-11-09 "))
        XCTAssertEqual(ReviewModel.describeResearch(APIError.http(status: 502, code: "deploy-failed", retryAfter: nil)), "网站部署失败，报告没有变。")
        XCTAssertEqual(ReviewModel.describeResearch(APIError.transport(.cannotConnectToHost)), "连不上 Mac。")
        L.with(.en) {
            XCTAssertTrue(cached.note("Deleted").hasPrefix("Deleted; Cloudflare near your Mac may show the old page until 2026-11-09 "))
            XCTAssertEqual(ResearchTakedown(deployed: false).note("Deleted"), "Deleted")
            XCTAssertEqual(ResearchTakedown(deployed: true, site: "gone").note("Taken off"), "Taken off")
            XCTAssertTrue(ResearchTakedown(deployed: true, site: "still-up").note("Taken off").contains("look again"))
            XCTAssertTrue(ReviewModel.describeResearch(APIError.http(status: 524, code: nil, retryAfter: nil)).hasPrefix("The Mac is still working"))
            XCTAssertTrue(ReviewModel.describeResearch(APIError.transport(.timedOut)).hasPrefix("The Mac is still working"))
            XCTAssertEqual(ReviewModel.describeResearch(APIError.http(status: 502, code: "deploy-failed", retryAfter: nil)),
                           "The site deploy failed; the report is as it was.")
        }
    }
}
