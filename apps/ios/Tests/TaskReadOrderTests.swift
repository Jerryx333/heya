import XCTest
@testable import Heya

/// A read asked while the task ran that comes back after one asked once it went idle does not put Running back:
/// the page would hide「按建议做」until the owner spoke.
@MainActor
final class TaskReadOrderTests: XCTestCase {
    private func detail(_ status: String) -> String {
        #"{"task":{"id":3,"title":"任务 3","status":"\#(status)","createdAt":1000},"timeline":[{"kind":"report","at":2000,"text":"要你定：做不做？","ref":"report:2000"}]}"#
    }

    func testALateReadDoesNotPutBackAnOlderRecord() async throws {
        var asked = 0
        let lock = NSLock()
        let server = StubServer { _ in
            lock.lock(); asked += 1; let n = asked; lock.unlock()
            return n == 1 ? StubResponse.json(self.detail("running")).delayed(0.5) : .json(self.detail("idle"))
        }
        let model = TaskPanelModel(client: server.client(), id: 3)
        let early = Task { await model.refresh() }
        for _ in 0..<200 where server.requests(to: "/api/tasks/3").isEmpty { try? await Task.sleep(nanoseconds: 5_000_000) }
        await model.refresh()
        XCTAssertEqual(model.detail?.task.status, "idle")
        await early.value
        XCTAssertEqual(model.detail?.task.status, "idle", "the earlier read answered late put Running back")
    }

    /// The latest answer wins, a failure too: the task gone (404) is not put back by a read asked before (codex-sol 评审).
    func testALateReadDoesNotUndoALaterNotFound() async throws {
        var asked = 0
        let lock = NSLock()
        let server = StubServer { _ in
            lock.lock(); asked += 1; let n = asked; lock.unlock()
            return n == 1 ? StubResponse.json(self.detail("running")).delayed(0.5) : .error(404, "not-found")
        }
        let model = TaskPanelModel(client: server.client(), id: 3)
        let early = Task { await model.refresh() }
        for _ in 0..<200 where server.requests(to: "/api/tasks/3").isEmpty { try? await Task.sleep(nanoseconds: 5_000_000) }
        await model.refresh()
        XCTAssertNil(model.detail)
        await early.value
        XCTAssertNil(model.detail, "the earlier read answered late put a gone task back")
    }
}
