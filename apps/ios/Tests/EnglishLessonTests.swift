import XCTest
@testable import Heya

@MainActor
final class EnglishLessonTests: XCTestCase {
    private let catalog = #"{"version":2,"courses":[{"id":"xingrong","title":"星荣英语","lessons":[{"pack":"l1","lesson":1,"title":"第1课","count":3,"position":0,"studied":2},{"pack":"l3","lesson":3,"title":"第3课","count":3,"position":0,"studied":0},{"pack":"l2","lesson":2,"title":"第2课","count":3,"position":1,"studied":1}]}],"packs":[{"id":"own","title":"自己做的课","count":8,"position":2,"studied":1}],"current":"l2"}"#

    func testCatalogCurrentAndGroups() async {
        let catalog = catalog
        let server = StubServer { request in
            request.target.hasSuffix("/api/packs") ? StubResponse.json(catalog) : StubResponse.json(#"{"version":1}"#)
        }
        let m = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        m.source.value = "own"
        await m.loadEntry()
        XCTAssertEqual(m.source.value, "l2")
        XCTAssertEqual(m.courses.first?.lessons.map(\.pack), ["l2", "l1", "l3"])
        XCTAssertEqual(m.packs.map(\.id), ["own"])
        XCTAssertEqual(m.selectedPack?.position, 1)
        XCTAssertEqual(m.selectedPack?.studied, 1)
    }

    func testFourLevelsAndCustomStages() {
        let item = EnglishItem(id: "x", text: "A whole sentence", zh: "整句", steps: [
            .init(text: "word", kind: "word", zh: "词"), .init(text: "a phrase", kind: "phrase", zh: "短语")
        ])
        XCTAssertEqual(EnglishMode.allCases.count, 4)
        XCTAssertEqual(item.stages(EnglishMode.word).map(\.kind), ["word", "phrase", "sentence"])
        XCTAssertEqual(item.stages(EnglishMode.mixed).map(\.kind), ["phrase", "sentence"])
        XCTAssertEqual(item.stages(EnglishMode.sentence).map(\.kind), ["sentence"])
        XCTAssertEqual(item.stages(EnglishMode.custom, custom: EnglishStages(word: true, phrase: false, sentence: false)).map(\.kind), ["word"])
        XCTAssertEqual(item.stages(EnglishMode.custom, custom: EnglishStages(word: false, phrase: true, sentence: false)).map(\.kind), ["phrase"])
        XCTAssertEqual(item.stages(EnglishMode.custom, custom: EnglishStages(word: false, phrase: false, sentence: false)).map(\.kind), ["sentence"])
    }

    func testSizesAndPersistence() {
        var options = EnglishLessonOptions()
        for (choice, n) in [("5", 5), ("10", 10), ("20", 20), ("all", 0)] {
            options.size = choice
            XCTAssertEqual(options.limit(count: 61), n)
        }
        options.size = "custom"
        for n in [1, 61] { options.custom = String(n); XCTAssertEqual(options.limit(count: 61), n) }
        for n in ["0", "62", "bad"] { options.custom = n; XCTAssertNil(options.limit(count: 61)) }
        options.custom = "17"; options.save()
        XCTAssertEqual(EnglishLessonOptions().custom, "17")
        options.size = "5"; options.save()
    }

    func testInvalidCustomSizeReturnsToEntry() async {
        let catalog = catalog
        let server = StubServer { _ in StubResponse.json(catalog) }
        let m = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        m.lessonOptions.size = "custom"
        for value in ["0", "9", "bad"] {
            m.lessonOptions.custom = value
            await m.restart()
            XCTAssertEqual(m.phase, .entry)
        }
        XCTAssertTrue(server.requests(to: "/api/plugins/english/api/lesson").isEmpty)
    }

    func testTypingFailureStillSavesLesson() async {
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") {
                return StubResponse.json(#"{"version":2,"courses":[],"packs":[{"id":"lesson","title":"Lesson","count":2,"position":0,"studied":0}],"current":"lesson"}"#)
            }
            if request.target.contains("/api/practice?") {
                return StubResponse.json(#"{"version":1,"items":[{"id":"x","text":"Hi","zh":"你好"}]}"#)
            }
            if request.target.hasSuffix("/api/typing") { return StubResponse.json(#"{"error":"unavailable"}"#, status: 503) }
            return StubResponse.json(#"{"ok":true}"#)
        }
        let m = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        m.settings.autoRead = false; m.settings.rewardSound = false
        m.lessonOptions.size = "5"
        await m.start(.sentence)
        m.type("h"); m.type("i"); await m.settledSaves()
        let requests = server.requests(to: "/api/plugins/english/api/lesson")
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests.first?.json?["position"] as? Int, 1)
        XCTAssertNotNil(m.saveError)
        await m.close()
    }

    func testPositionDoneRestartAndAnotherRound() async throws {
        let position = LessonTestValue<Int>(1)
        let studied = LessonTestValue<Int>(0)
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") {
                return StubResponse.json("{\"version\":2,\"courses\":[],\"packs\":[{\"id\":\"lesson\",\"title\":\"Lesson\",\"count\":3,\"position\":\(position.value),\"studied\":\(studied.value)}],\"current\":\"lesson\"}")
            }
            if request.target.hasSuffix("/api/lesson") {
                if request.json?["done"] as? Bool == true { position.mutate { $0 = 0 }; studied.mutate { $0 += 1 } }
                else if request.json?["restart"] as? Bool == true { position.mutate { $0 = 0 } }
                else if let n = request.json?["position"] as? Int { position.mutate { $0 = n } }
                return StubResponse.json(#"{"ok":true}"#)
            }
            if request.target.contains("/api/practice?") { return StubResponse.json(#"{"version":1,"items":[{"id":"x","text":"Hi","zh":"你好"}]}"#) }
            return StubResponse.json(#"{"ok":true,"today":{"typed":1,"seconds":1,"streak":1}}"#)
        }
        let m = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        m.settings.autoRead = false; m.settings.rewardSound = false
        m.lessonOptions.size = "5"; m.mode.value = EnglishMode.sentence
        m.pace = (Duration.seconds(5), Duration.seconds(5))
        await m.resume()
        m.type("h"); m.type("i"); await m.settledSaves()
        XCTAssertEqual(position.value, 2)
        m.skip(); await m.again()
        m.type("h"); m.type("i"); await m.settledSaves()
        XCTAssertEqual(position.value, 0)
        XCTAssertEqual(studied.value, 1)
        XCTAssertTrue(m.lessonDone)
        m.skip(); await m.restart()
        XCTAssertEqual(studied.value, 1)
        let requests = server.requests(to: "/api/plugins/english/api/lesson")
        XCTAssertEqual(requests.count, 3)
        let restarted: Bool? = requests.last?.json?["restart"] as? Bool
        XCTAssertEqual(restarted, true)
        for n in [1, 2, 0] {
            let path: String = "/api/plugins/english/api/practice?pack=lesson&from=\(n)&limit=5"
            let practiceRequests: [RecordedRequest] = server.requests(to: path)
            XCTAssertFalse(practiceRequests.isEmpty)
        }
        await m.close()
    }
}

/// Mutable fake lesson state shared by the test and URLProtocol callbacks.
private final class LessonTestValue<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value { lock.withLock { stored } }
    func mutate(_ change: (inout Value) -> Void) { lock.withLock { change(&stored) } }
}
