import XCTest
@testable import Heya

@MainActor
final class EnglishStoreTests: XCTestCase {
    private let fixture = #"{"courses":[{"id":"a","title":"A","description":"First","version":2,"lessons":1,"sentences":5,"size":1200,"installed":0,"update":false},{"id":"b","title":"B","description":"Second","version":2,"lessons":2,"sentences":10,"size":2400,"installed":1,"update":true},{"id":"c","title":"C","description":"Third","version":1,"lessons":3,"sentences":15,"size":3600,"installed":1,"update":false}]}"#
    func testActionsFailureRetryAndConfirmation() async {
        var fail = true
        var posts: [String] = []
        let fixture = fixture
        let store = EnglishStore(context: FeatureContext(name: "english", get: { path in
            Data((path == "/api/store" ? fixture : #"{"courses":[],"packs":[]}"#).utf8)
        }, post: { path, body in
            XCTAssertEqual(try JSONSerialization.jsonObject(with: body) as? [String: String], ["id": path.hasSuffix("remove") ? "c" : "a"])
            posts.append(path)
            if fail { throw URLError(.notConnectedToInternet) }
            return Data(#"{"ok":true}"#.utf8)
        }))
        await store.refresh()
        XCTAssertEqual(store.courses.map(\.action), [.install, .update, .remove])
        await store.change("a")
        XCTAssertEqual(store.failedID, "a")
        fail = false
        await store.retry()
        XCTAssertNil(store.failedID)
        store.removal = store.courses[2]
        XCTAssertEqual(posts.count, 2)
        store.removal = nil
        await store.confirmRemoval()
        XCTAssertEqual(posts.count, 2)
        store.removal = store.courses[2]
        await store.confirmRemoval()
        XCTAssertEqual(posts.last, "/api/store/remove")
        XCTAssertNil(store.removal)
        let count = posts.count
        await store.confirmRemoval()
        XCTAssertEqual(posts.count, count)
    }
    func testRefreshRetryAndSelectionAfterRemoval() async {
        var broken = false
        var removed = false
        var mutations = 0
        let fixture = fixture
        let model = EnglishModel(context: FeatureContext(name: "english", get: { path in
            if path == "/api/store" { return Data(fixture.utf8) }
            if path == "/api/packs" {
                if broken { throw URLError(.notConnectedToInternet) }
                return Data((removed ? #"{"courses":[{"id":"b","title":"B","lessons":[{"pack":"left","lesson":1,"title":"Left","count":2,"position":1,"studied":0}]}],"packs":[],"current":null}"# : #"{"courses":[],"packs":[{"id":"gone","title":"Gone","count":2}],"current":"gone"}"#).utf8)
            }
            return Data(#"{"version":1}"#.utf8)
        }, post: { _, _ in
            mutations += 1; removed = true; broken = true
            return Data(#"{"ok":true}"#.utf8)
        }))
        await model.loadEntry()
        XCTAssertEqual(model.source.value, "gone")
        await model.store.change("a", remove: true)
        XCTAssertTrue(model.store.needsCatalog)
        broken = false
        await model.store.retry()
        XCTAssertEqual(mutations, 1)
        XCTAssertEqual(model.source.value, "left")
        XCTAssertEqual(model.selectedPack?.position, 1)
    }
    func testEmptyAndUnavailableStore() async {
        let store = EnglishStore(context: FeatureContext(name: "english", get: { _ in Data(#"{"courses":[],"source":"cache","error":"offline"}"#.utf8) }, post: { _, _ in Data() }))
        await store.refresh()
        XCTAssertTrue(store.unavailable)
        XCTAssertTrue(store.courses.isEmpty)
        XCTAssertFalse(ET.t.storeChoose.isEmpty)
    }
    func testFailedMutationsRefreshListAndKeepRetry() async {
        for remove in [false, true] {
            var reads = 0
            let fixture = fixture
            let store = EnglishStore(context: FeatureContext(name: "english", get: { path in
                XCTAssertEqual(path, "/api/store")
                reads += 1
                return Data(fixture.utf8)
            }, post: { _, _ in throw URLError(.timedOut) }))
            await store.change("a", remove: remove)
            XCTAssertEqual(reads, 1)
            XCTAssertEqual(store.courses.count, 3)
            XCTAssertEqual(store.failedID, "a")
            XCTAssertFalse(store.needsCatalog)
        }
    }

    func testCatalogFailureIsNotEmptyAndRetryRecovers() async {
        for malformed in [false, true] {
            var broken = true
            let model = EnglishModel(context: FeatureContext(name: "english", get: { path in
                if path == "/api/packs" {
                    if broken {
                        if malformed { return Data("invalid".utf8) }
                        throw URLError(.notConnectedToInternet)
                    }
                    return Data(#"{"courses":[],"packs":[]}"#.utf8)
                }
                return Data(#"{"version":1}"#.utf8)
            }, post: { _, _ in Data() }))
            XCTAssertFalse(model.entryLoaded)
            await model.loadEntry()
            XCTAssertFalse(model.entryLoaded)
            if case .failed = model.phase {} else { XCTFail("catalog failure must be visible") }
            broken = false
            await model.loadEntry()
            XCTAssertTrue(model.entryLoaded)
            XCTAssertTrue(model.packs.isEmpty && model.courses.isEmpty)
            XCTAssertEqual(model.phase, .entry)
            broken = true
            await model.loadEntry()
            XCTAssertFalse(model.entryLoaded)
        }
    }

    func testRemovalFallsBackToOwnPackAndThenEmpty() async {
        var empty = false
        let fixture = fixture
        let model = EnglishModel(context: FeatureContext(name: "english", get: { path in
            if path == "/api/store" { return Data(fixture.utf8) }
            return Data((empty ? #"{"courses":[],"packs":[]}"# : #"{"courses":[],"packs":[{"id":"own","title":"Own","count":2}],"current":"gone"}"#).utf8)
        }, post: { _, _ in Data(#"{"ok":true}"#.utf8) }))
        model.source.value = "gone"
        await model.store.change("a", remove: true)
        XCTAssertTrue(model.entryLoaded)
        XCTAssertEqual(model.source.value, "own")
        XCTAssertEqual(model.selectedPack?.id, "own")
        empty = true
        await model.store.change("b", remove: true)
        XCTAssertEqual(model.source.value, "")
        XCTAssertNil(model.selectedPack)
    }

}
