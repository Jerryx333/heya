import XCTest
@testable import Heya

/// The Toolkit page: the tool family on each Mac side by side, from `GET /api/toolkit`.
final class ToolkitTests: XCTestCase {
    /// Trimmed from what heya kept after checking example-mac-a and example-mac-b on 2026-11-04.
    static let sample = #"""
    {"checkedAt":1793800000000,
     "machines":[{"name":"example-mac-a","checkedAt":1793800000000,"manager":"0.15.5"},
                 {"name":"example-mac-b","checkedAt":1793700000000,"manager":"0.15.5","triedAt":1793800000000,"error":"unreachable"}],
     "tools":[
      {"name":"use","cells":{"example-mac-a":{"version":"0.15.5","state":"current","latest":"0.15.5"},"example-mac-b":{"version":"0.15.5","state":"current"}}},
      {"name":"chrome-use","cells":{"example-mac-a":{"version":"1.5.280","state":"behind","latest":"1.5.281"},"example-mac-b":{"version":"1.5.281","state":"current"}}},
      {"name":"sample-device","cells":{"example-mac-a":{"version":"0.27.39","state":"pinned","pinned":"fork 构建：从源码部署","fork":{"state":"behind","behind":3,"latest":"aaaa"}},
                                    "example-mac-b":{"version":"0.27.39","state":"pinned","pinned":"fork"}}},
      {"name":"sample-profile","cells":{"example-mac-a":{"version":null,"state":"manual","note":"installed version has no upgrade command"}}},
      {"name":"sample-messenger","cells":{"example-mac-a":{"version":"1.19.17","state":"new-state-later"}}},
      {"name":"broken","cells":"x"},
      {"cells":{}}
     ],
     "alerted":["ignored"]}
    """#

    func testPageRendersCodesInBothLanguages() throws {
        let toolkit = try APIClient.decode(Toolkit.self, Data(Self.sample.utf8))
        let cell = try XCTUnwrap(toolkit.tools[2].cells["example-mac-a"])
        XCTAssertEqual(ToolkitPresentation.label(cell), "固定 fork")
        XCTAssertEqual(ToolkitPresentation.fork(cell), "fork 落后 3 次提交")
        L.with(.en) {
            XCTAssertEqual(ToolkitPresentation.label(cell), "Pinned fork")
            XCTAssertEqual(ToolkitPresentation.fork(cell), "fork 3 behind")
            XCTAssertEqual(ToolkitPresentation.version(cell), "0.27.39")
            XCTAssertEqual(ToolkitPresentation.problems(toolkit).count, 1)
        }
        XCTAssertEqual(cell.detail, "fork 构建：从源码部署", "server content stays verbatim")
    }

    func testDecodeAndSummary() throws {
        let toolkit = try APIClient.decode(Toolkit.self, Data(Self.sample.utf8))
        XCTAssertEqual(toolkit.checkedAt, 1_793_800_000_000)
        XCTAssertEqual(toolkit.machines.map(\.name), ["example-mac-a", "example-mac-b"])
        // A tool without a name is dropped; one with bad cells keeps its row, empty.
        XCTAssertEqual(toolkit.tools.map(\.name), ["use", "chrome-use", "sample-device", "sample-profile", "sample-messenger", "broken"])
        XCTAssertEqual(toolkit.tools[5].cells, [:])

        let chrome = toolkit.tools[1].cells["example-mac-a"]!
        XCTAssertTrue(chrome.isBehind)
        XCTAssertEqual(chrome.versionText, "1.5.280 → 1.5.281")
        XCTAssertNil(chrome.label)
        XCTAssertEqual(toolkit.tools[1].cells["example-mac-b"]?.versionText, "1.5.281")

        let iphone = toolkit.tools[2].cells["example-mac-a"]!
        XCTAssertEqual(iphone.label, "固定 fork")
        XCTAssertEqual(iphone.detail, "fork 构建：从源码部署")
        XCTAssertEqual(iphone.forkText, "fork 落后 3 次提交")
        XCTAssertEqual(iphone.versionText, "0.27.39")

        let profile = toolkit.tools[3].cells["example-mac-a"]!
        XCTAssertEqual(profile.versionText, "?")
        XCTAssertEqual(profile.label, "手动")
        XCTAssertEqual(profile.detail, "installed version has no upgrade command")
        XCTAssertNil(toolkit.tools[3].cells["example-mac-b"])
        XCTAssertEqual(toolkit.tools[4].cells["example-mac-a"]?.label, "未知")

        // chrome-use on example-mac-a and sample-device's fork.
        XCTAssertEqual(ToolkitSummary.upgrades(toolkit), 2)
        XCTAssertEqual(ToolkitSummary.headline(toolkit), "有 2 项可升级")
        XCTAssertEqual(ToolkitSummary.ordered(toolkit.tools).map(\.name), ["chrome-use", "sample-device", "use", "sample-profile", "sample-messenger", "broken"])
        XCTAssertEqual(ToolkitSummary.problems(toolkit) { "t\($0 / 100_000_000_000)" }, ["example-mac-b没回应（t17）；显示 t17 的结果"])
        L.with(.en) {
            XCTAssertEqual(iphone.label, "Pinned fork")
            XCTAssertEqual(iphone.forkText, "fork 3 behind")
            XCTAssertEqual(ToolkitSummary.headline(toolkit), "2 upgrades available")
            XCTAssertEqual(ToolkitSummary.problems(toolkit) { "t\($0 / 100_000_000_000)" }, ["example-mac-b didn't answer at t17; showing t17"])
        }
    }

    func testHeadlinesAndTimes() {
        let none = Toolkit(checkedAt: 1, machines: [ToolkitMachine(name: "a", checkedAt: nil, triedAt: 5, error: "no-use")],
                           tools: [ToolkitTool(name: "x", cells: ["a": ToolkitCell(version: "1", state: "current")])])
        let one = Toolkit(checkedAt: 1, machines: [], tools: [ToolkitTool(name: "x", cells: ["a": ToolkitCell(version: "1", state: "behind")])])
        XCTAssertEqual(ToolkitSummary.headline(none), "都已是最新版")
        XCTAssertEqual(ToolkitSummary.problems(none) { "\($0)" }, ["a没有 use 命令（5）；还没查过"])
        XCTAssertEqual(ToolkitSummary.headline(one), "有 1 项可升级")
        XCTAssertEqual(one.tools[0].cells["a"]?.versionText, "1 → 更新版")
        XCTAssertEqual(ToolkitSummary.time(1_793_800_000_000, zone: TimeZone(identifier: "UTC")!), "11月4日 13:46")
        L.with(.en) {
            XCTAssertEqual(ToolkitSummary.headline(none), "All up to date")
            XCTAssertEqual(ToolkitSummary.problems(none) { "\($0)" }, ["a has no use command at 5; never checked"])
            XCTAssertEqual(ToolkitSummary.headline(one), "1 upgrade available")
            XCTAssertEqual(one.tools[0].cells["a"]?.versionText, "1 → newer")
            XCTAssertEqual(ToolkitSummary.time(1_793_800_000_000, zone: TimeZone(identifier: "UTC")!), "Nov 4, 13:46")
        }
    }

    /// Reads on load; a heya without the page says so; an empty record decodes.
    @MainActor func testLoad() async throws {
        let server = StubServer { request in
            request.target == "/api/toolkit" ? .json(Self.sample) : .json(#"{"error":"not-found"}"#, status: 404)
        }
        let model = ToolkitModel(client: server.client())
        await model.load()
        XCTAssertEqual(model.toolkit?.tools.count, 6)
        XCTAssertNil(model.message)
        XCTAssertEqual(server.requests.last?.method, "GET")

        let old = StubServer { _ in .json(#"{"error":"not-found"}"#, status: 404) }
        let missing = ToolkitModel(client: old.client())
        await missing.load()
        XCTAssertNil(missing.toolkit)
        XCTAssertEqual(missing.message, "Mac 上的 Heya 还没有工具箱页，更新一下。")
        // Kept as a code: the words follow the language shown.
        L.with(.en) { XCTAssertEqual(missing.message, "Heya on your Mac doesn’t have Toolkit yet. Update it.") }

        let empty = StubServer { _ in .json(#"{"checkedAt":null,"machines":[],"tools":[]}"#) }
        let fresh = ToolkitModel(client: empty.client())
        await fresh.load()
        XCTAssertNil(fresh.toolkit?.checkedAt)
        XCTAssertNotNil(fresh.toolkit)
    }
}
